/**
 * Which server the map reads its tiles from (Phase 10, community mirrors).
 *
 * - The main server's manifest is loaded first, as before.
 * - Mirrors whose registered area covers the map are probed (manifest, timed)
 *   and the fastest usable one is chosen when it is not clearly slower than
 *   the main server — or when the main server has no data there.
 * - When the map moves somewhere the current server does not cover, or into
 *   a mirror's area, the choice is made again (probes are reused a while).
 * - A mirror that keeps failing tiles is dropped for the session; the map
 *   moves to the next-fastest covering mirror, or back to the main server.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { MIRROR_FAILURES_TO_LEAVE, MIRROR_FAILURE_WINDOW_MS, MIRROR_PROBE_REUSE_MS } from '../../config';
import { onTileFailure } from '../../data/sources/tileFiles';
import { MIRRORS, probeServer } from '../../data/sources/tileServers';
import { loadTilesManifest } from '../../data/sources/tilesManifest';
import { chooseServer, coveredAt, inAreas, usableMirror, type Probe } from '../../lib/mirrors';
import type { LngLat } from '../../lib/routing/route';

export interface TileServerState {
  /** Tiles URL (template or .pmtiles) for the map, planner and Find nearby. */
  readonly url: string | undefined;
  /** "Tiles hosted by …" when a mirror serves them. */
  readonly credit: string | undefined;
  /** `main` or a mirror id. */
  readonly server: string;
  /** Main server problem, shown when no mirror stands in. */
  readonly error: string | undefined;
  /** The server's manifest is newer than this copy of the app: reload. */
  readonly outdated: boolean;
  /** No server (main or mirror) has map data at the map's centre. */
  readonly outside: boolean;
}

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url.replace(/[{}]/g, '')).host;
  } catch {
    return undefined;
  }
};

export function useTileServer(point: LngLat | undefined): TileServerState {
  const [state, setState] = useState<Omit<TileServerState, 'outside'>>({
    url: undefined,
    credit: undefined,
    server: 'main',
    error: undefined,
    outdated: false,
  });
  const main = useRef<Probe | undefined>(undefined);
  const mainError = useRef<string | undefined>(undefined);
  const mainOutdated = useRef(false);
  const mainLoaded = useRef<Promise<void> | undefined>(undefined);
  const probes = useRef(new Map<string, { probe: Probe | undefined; at: number }>());
  const dropped = useRef(new Set<string>());
  const failures = useRef(new Map<string, number[]>());
  const current = useRef<{ server: string; host: string | undefined }>({ server: 'main', host: undefined });
  const run = useRef(0);
  const lastSignature = useRef<string | undefined>(undefined);
  const lastPoint = useRef<LngLat | undefined>(undefined);

  const apply = useCallback((server: string) => {
    const probe = server === 'main' ? main.current : probes.current.get(server)?.probe;
    const mirror = MIRRORS.find((m) => m.id === server);
    if (probe === undefined) {
      current.current = { server: 'main', host: undefined };
      setState({ url: undefined, credit: undefined, server: 'main', error: mainError.current, outdated: mainOutdated.current });
      return;
    }
    current.current = { server, host: hostOf(probe.manifest.url) };
    setState({
      url: probe.manifest.url,
      credit: server === 'main' ? undefined : mirror?.name,
      server,
      error: undefined,
      outdated: false,
    });
  }, []);

  const select = useCallback(
    async (at: LngLat) => {
      const id = (run.current += 1);
      await mainLoaded.current;
      const candidates = MIRRORS.filter((m) => !dropped.current.has(m.id) && inAreas(at, m.areas));
      const now = Date.now();
      const measured = await Promise.all(
        candidates.map(async (m): Promise<Probe | undefined> => {
          const cached = probes.current.get(m.id);
          if (cached !== undefined && now - cached.at < MIRROR_PROBE_REUSE_MS) return cached.probe;
          const result = await probeServer(m.manifest);
          const probe: Probe | undefined =
            result === undefined || !usableMirror(result.manifest, Date.now())
              ? undefined
              : { id: m.id, ms: result.ms, manifest: result.manifest, areas: m.areas };
          probes.current.set(m.id, { probe, at: Date.now() });
          return probe;
        }),
      );
      if (id !== run.current) return; // the map moved on meanwhile
      const usable = measured.filter((p): p is Probe => p !== undefined);
      apply(chooseServer(at, main.current, usable));
    },
    [apply],
  );

  // The main server, once — as before the mirrors existed.
  useEffect(() => {
    const started = performance.now();
    mainLoaded.current = loadTilesManifest().then((outcome) => {
      if (outcome.ok) main.current = { id: 'main', ms: performance.now() - started, manifest: outcome.manifest };
      else {
        mainError.current = outcome.message;
        mainOutdated.current = outcome.outdated === true;
      }
    });
  }, []);

  // Choose again when the map moves into a different set of mirrors, or out
  // of the current server's area.
  useEffect(() => {
    if (point === undefined) return;
    lastPoint.current = point;
    const covering = MIRRORS.filter((m) => !dropped.current.has(m.id) && inAreas(point, m.areas)).map((m) => m.id);
    const cur = current.current.server;
    const curMirror = MIRRORS.find((m) => m.id === cur);
    const stillCovered = curMirror === undefined || inAreas(point, curMirror.areas);
    const signature = `${covering.join(',')}|${stillCovered ? cur : 'out'}`;
    if (signature === lastSignature.current) return;
    lastSignature.current = signature;
    if (covering.length === 0 && cur === 'main') {
      // No mirror here: the main server, as soon as its manifest is in.
      void mainLoaded.current?.then(() => {
        if (current.current.server === 'main') apply('main');
      });
      return;
    }
    void select(point);
  }, [point?.[0], point?.[1], select, apply]); // eslint-disable-line react-hooks/exhaustive-deps

  // A mirror that keeps failing tiles is left for the rest of the session.
  useEffect(
    () =>
      onTileFailure((host) => {
        const { server, host: currentHost } = current.current;
        if (server === 'main' || host !== currentHost) return;
        const now = Date.now();
        const recent = [...(failures.current.get(server) ?? []), now].filter((t) => now - t < MIRROR_FAILURE_WINDOW_MS);
        failures.current.set(server, recent);
        if (recent.length >= MIRROR_FAILURES_TO_LEAVE) {
          console.warn(`[mirrors] leaving ${server}: ${recent.length} failed tiles`);
          dropped.current.add(server);
          lastSignature.current = undefined;
          // The next-fastest mirror for this area if there is one, else the main server.
          if (lastPoint.current === undefined) apply('main');
          else void select(lastPoint.current);
        }
      }),
    [apply, select],
  );

  // Mirrors left this session, or probed and found unusable, have no data to offer.
  const unavailable = new Set(dropped.current);
  for (const [id, entry] of probes.current) if (entry.probe === undefined) unavailable.add(id);
  const outside = point !== undefined && coveredAt(point, main.current, MIRRORS, unavailable) === false;
  return { ...state, outside };
}
