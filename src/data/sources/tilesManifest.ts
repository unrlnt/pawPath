/**
 * Finds the current PawPath tiles.
 *
 * The build writes `manifest.json` next to an immutable, date-stamped
 * `.pmtiles` (CLAUDE.md §8). The manifest is the only thing that must not be
 * cached for long; everything it points at can be cached forever.
 */

import { MANIFEST_FORMAT, TILES_MANIFEST_URL } from '../../config';
import { isBox, type Box } from '../../lib/mirrors';

export interface TilesManifest {
  /**
   * Where the tiles are, absolute: a per-tile URL template
   * (`…/v/<build>/{z}/{x}/{y}.pbf`, since 2026-11-30) or a `.pmtiles` file
   * (earlier builds and local development).
   */
  readonly url: string;
  readonly builtAt: string | undefined;
  /** Schema id the tiles were built with (see `src/data/schemaId.ts`); absent on old builds. */
  readonly schema: string | undefined;
  /** Where the build has data, one [west, south, east, north] box per region; absent on old builds. */
  readonly areas: readonly Box[] | undefined;
}

/**
 * Whether the manifest is in a format newer than this app knows — i.e. the
 * app is an old copy (kept by the service worker) and the server moved on.
 * Pure. Manifests before 2026-12-01 carry no `format` (format 1).
 */
export const isNewerManifestFormat = (raw: unknown): boolean => {
  const format = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)['format'] : undefined;
  return typeof format === 'number' && format > MANIFEST_FORMAT;
};

/** Reads a manifest; `undefined` when it does not say where the tiles are, or is newer than this app. Pure. */
export function parseManifest(raw: unknown, manifestUrl: string): TilesManifest | undefined {
  if (isNewerManifestFormat(raw)) return undefined;
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const where = typeof record['tiles'] === 'string' && record['tiles'] !== '' ? record['tiles'] : record['url'];
  if (typeof where !== 'string' || where === '') return undefined;
  let url: string;
  try {
    // Relative to the manifest, so tiles can live on any host or path. The
    // template's braces must survive URL parsing, which escapes them.
    url = new URL(where, manifestUrl).toString().replace(/%7B/gi, '{').replace(/%7D/gi, '}');
  } catch {
    return undefined;
  }
  return {
    url,
    builtAt: typeof record['builtAt'] === 'string' ? record['builtAt'] : undefined,
    schema: typeof record['schema'] === 'string' ? record['schema'] : undefined,
    areas: Array.isArray(record['areas']) && record['areas'].every(isBox) && record['areas'].length > 0 ? record['areas'] : undefined,
  };
}

export type ManifestOutcome =
  | { readonly ok: true; readonly manifest: TilesManifest }
  /** `outdated`: the server's manifest is one this copy of the app cannot read — a reload fixes it. */
  | { readonly ok: false; readonly message: string; readonly outdated?: boolean };

export const OUTDATED_MESSAGE = 'PawPath has been updated. Reload to get the new version.';

export async function loadTilesManifest(signal?: AbortSignal): Promise<ManifestOutcome> {
  const manifestUrl = new URL(TILES_MANIFEST_URL, window.location.href);
  try {
    const response = await fetch(manifestUrl, {
      cache: 'no-cache',
      credentials: 'omit',
      ...(signal === undefined ? {} : { signal }),
    });
    if (response.status === 404) {
      // A fresh server: the tiles container is still on its first build.
      return {
        ok: false,
        message: 'The map data is still being prepared. The basemap works already; dog-walk details appear once the first build is done.',
      };
    }
    if (!response.ok) {
      return { ok: false, message: `Map data is unavailable right now (HTTP ${response.status}). Try again in a little while.` };
    }
    const manifest = parseManifest(await response.json(), manifestUrl.toString());
    // A manifest this app cannot read is almost always a newer one than the
    // app (an old copy from the offline cache, 2026-12-01): say so, and let
    // the page reload itself instead of calling the server's data broken.
    if (manifest === undefined) return { ok: false, message: OUTDATED_MESSAGE, outdated: true };
    return { ok: true, manifest };
  } catch (cause) {
    if (signal?.aborted === true) return { ok: false, message: 'Cancelled.' };
    console.warn('[tiles] manifest failed', cause);
    return { ok: false, message: 'Map data could not be loaded. Check your connection.' };
  }
}
