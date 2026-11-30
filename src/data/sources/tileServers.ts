/**
 * The servers that can serve PawPath tiles: the main one (this site) and the
 * community mirrors registered in `src/data/mirrors.json` (Phase 10). A probe
 * fetches a server's small manifest and times it — the response time is the
 * app's measure of "close and not busy".
 */

import { EXTRA_MIRRORS_JSON, MIRROR_PROBE_TIMEOUT_MS } from '../../config';
import { parseMirrorRegistry, type MirrorEntry } from '../../lib/mirrors';
import registry from '../mirrors.json';
import { parseManifest, type TilesManifest } from './tilesManifest';

/**
 * The registered mirrors (the file is checked by tests; broken entries are
 * dropped here too), plus `VITE_EXTRA_MIRRORS` — the same list as JSON — so
 * a volunteer can try their mirror in a local build before the pull request.
 */
export const MIRRORS: readonly MirrorEntry[] = (() => {
  let extra: unknown[] = [];
  if (EXTRA_MIRRORS_JSON !== undefined) {
    try {
      const parsed: unknown = JSON.parse(EXTRA_MIRRORS_JSON);
      if (Array.isArray(parsed)) extra = parsed;
    } catch {
      console.warn('[mirrors] VITE_EXTRA_MIRRORS is not a JSON list');
    }
  }
  const { mirrors, errors } = parseMirrorRegistry({ mirrors: [...registry.mirrors, ...extra] });
  if (errors.length > 0) console.warn('[mirrors] ignored registry entries:', errors);
  return mirrors;
})();

/** A server's manifest and how long it took; `undefined` if it did not answer properly in time. */
export async function probeServer(
  manifestUrl: string,
  signal?: AbortSignal,
): Promise<{ ms: number; manifest: TilesManifest } | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MIRROR_PROBE_TIMEOUT_MS);
  signal?.addEventListener('abort', () => controller.abort(), { once: true });
  const started = performance.now();
  try {
    const response = await fetch(manifestUrl, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
    if (!response.ok) return undefined;
    const manifest = parseManifest(await response.json(), manifestUrl);
    return manifest === undefined ? undefined : { ms: performance.now() - started, manifest };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
