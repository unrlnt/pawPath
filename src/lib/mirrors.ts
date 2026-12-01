/**
 * Community mirrors (Phase 10, owner 2026-11-30): volunteers host the PawPath
 * tiles for a region on their own server, registered by pull request in
 * `src/data/mirrors.json`. Everything here is pure: validating the registry,
 * telling whether a server covers the walker, and choosing a server from
 * measured manifest response times (distance and load both show up there).
 */

import { MIRROR_MAX_AGE_DAYS, MIRROR_PREFERENCE_MS } from '../config';
import { TILE_SCHEMA_ID } from '../data/schemaId';
import type { TilesManifest } from '../data/sources/tilesManifest';

/** [west, south, east, north] in degrees. */
export type Box = readonly [number, number, number, number];

export interface MirrorEntry {
  /** Stable id, lowercase: `de-hamburg-example`. */
  readonly id: string;
  /** Shown in the map's attribution: "Tiles hosted by …". */
  readonly name: string;
  /** Absolute https URL of the mirror's manifest.json. */
  readonly manifest: string;
  /** Where the mirror has data — only mirrors covering the walker are probed. */
  readonly areas: readonly Box[];
  /** How the owner can reach the volunteer (a URL or GitHub handle). */
  readonly contact: string;
}

export const isBox = (v: unknown): v is Box =>
  Array.isArray(v) &&
  v.length === 4 &&
  v.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
  v[0] >= -180 && v[2] <= 180 && v[1] >= -90 && v[3] <= 90 && v[0] < v[2] && v[1] < v[3];

/** Checks the registry file; invalid entries are dropped and named in `errors`. */
export function parseMirrorRegistry(raw: unknown): { mirrors: MirrorEntry[]; errors: string[] } {
  const errors: string[] = [];
  const list = typeof raw === 'object' && raw !== null ? (raw as { mirrors?: unknown }).mirrors : undefined;
  if (!Array.isArray(list)) return { mirrors: [], errors: ['"mirrors" must be a list'] };
  const seen = new Set<string>();
  const mirrors: MirrorEntry[] = [];
  list.forEach((entry: unknown, i) => {
    const e = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    const where = `mirror ${i + 1}${typeof e['id'] === 'string' ? ` (${e['id']})` : ''}`;
    const problems: string[] = [];
    if (typeof e['id'] !== 'string' || !/^[a-z0-9-]{2,40}$/.test(e['id'])) problems.push('id: 2–40 of a–z, 0–9, -');
    else if (seen.has(e['id'])) problems.push('id is used twice');
    if (typeof e['name'] !== 'string' || e['name'].trim() === '' || e['name'].length > 60) problems.push('name: 1–60 characters');
    let manifestOk = false;
    if (typeof e['manifest'] === 'string') {
      try {
        const url = new URL(e['manifest']);
        manifestOk = url.protocol === 'https:' && url.pathname.endsWith('/manifest.json');
      } catch {
        manifestOk = false;
      }
    }
    if (!manifestOk) problems.push('manifest: an https URL ending in /manifest.json');
    if (!Array.isArray(e['areas']) || e['areas'].length === 0 || !e['areas'].every(isBox)) {
      problems.push('areas: at least one [west, south, east, north] box');
    }
    if (typeof e['contact'] !== 'string' || e['contact'].trim() === '' || e['contact'].length > 200) {
      problems.push('contact: a URL or GitHub handle');
    }
    if (problems.length > 0) {
      errors.push(`${where}: ${problems.join('; ')}`);
      return;
    }
    seen.add(e['id'] as string);
    mirrors.push(e as unknown as MirrorEntry);
  });
  return { mirrors, errors };
}

export const inBox = ([lng, lat]: readonly [number, number], [w, s, e, n]: Box): boolean =>
  lng >= w && lng <= e && lat >= s && lat <= n;

export const inAreas = (point: readonly [number, number], areas: readonly Box[]): boolean =>
  areas.some((box) => inBox(point, box));

/** A measured server: its manifest and how long the manifest took. */
export interface Probe {
  /** `main`, or the mirror's id. */
  readonly id: string;
  readonly ms: number;
  readonly manifest: TilesManifest;
  /** For mirrors: the areas from the registry (the manifest's own win when present). */
  readonly areas?: readonly Box[];
}

/**
 * Whether a mirror's manifest may be used: per-tile files, the app's own
 * schema (a mirror on an older PawPath would serve layers the app does not
 * know), and a build that is still being refreshed.
 */
export function usableMirror(manifest: TilesManifest, now: number): boolean {
  if (!manifest.url.includes('{z}')) return false;
  if (manifest.schema !== TILE_SCHEMA_ID) return false;
  const built = manifest.builtAt === undefined ? NaN : Date.parse(manifest.builtAt);
  return Number.isFinite(built) && now - built <= MIRROR_MAX_AGE_DAYS * 86_400_000;
}

const covers = (probe: Probe, point: readonly [number, number]): boolean => {
  const areas = probe.manifest.areas ?? probe.areas;
  // The main server's coverage is unknown on older builds: assume it covers.
  return areas === undefined ? probe.id === 'main' : inAreas(point, areas);
};

/**
 * Which server to read tiles from at `point`: a mirror that covers it when
 * the main server does not; otherwise the fastest covering mirror if it is at
 * most `MIRROR_PREFERENCE_MS` slower than the main server; else the main one.
 */
export function chooseServer(point: readonly [number, number], main: Probe | undefined, mirrors: readonly Probe[]): string {
  const covering = mirrors.filter((m) => covers(m, point)).sort((a, b) => a.ms - b.ms);
  const best = covering[0];
  if (best === undefined) return 'main';
  if (main === undefined || !covers(main, point)) return best.id;
  return best.ms <= main.ms + MIRROR_PREFERENCE_MS ? best.id : 'main';
}

/**
 * Whether any server can have map data at `point`: the main server's areas,
 * or a registered mirror's areas — unless that mirror was left this session
 * or its probe showed it unusable. `undefined` while the main server's
 * manifest is not in (nothing is said before it is known). A main server
 * without `areas` (older builds) counts as covering everywhere.
 */
export function coveredAt(
  point: readonly [number, number],
  main: Probe | undefined,
  mirrors: readonly MirrorEntry[],
  unavailable: ReadonlySet<string>,
): boolean | undefined {
  if (main === undefined) return undefined;
  if (covers(main, point)) return true;
  return mirrors.some((m) => !unavailable.has(m.id) && inAreas(point, m.areas));
}
