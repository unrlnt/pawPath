/**
 * Map tiles as one small file per tile (`…/v/<build>/{z}/{x}/{y}.pbf`), the
 * format the server and community mirrors serve (2026-11-30). Each tile URL
 * is cacheable on its own — Cloudflare, the browser and the service worker
 * all keep tiles, which one 1.3 GB archive never allowed.
 *
 * The files hold gzip-compressed vector tiles and are served as plain bytes
 * (no `Content-Encoding`), so ANY static host can serve a copy unchanged;
 * this module unpacks them. A missing tile (404, or the 0-byte `empty.pbf`
 * the server answers for sea and empty land) is simply an empty tile.
 *
 * MapLibre reads them through the `pawfiles://` protocol (registered in MapView);
 * the route planner and Find nearby use `fetchTile` directly.
 */

/** Where the tiles are: a `.pmtiles` URL, or a template with `{z}/{x}/{y}`. */
export const isTileTemplate = (url: string): boolean => url.includes('{z}') && url.includes('{x}') && url.includes('{y}');

export const tileUrl = (template: string, z: number, x: number, y: number): string =>
  template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));

const isGzip = (bytes: Uint8Array): boolean => bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

/** Unpacks gzip if the bytes are gzip; a host that already unpacked them is fine too. */
export async function unpackTile(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(buffer);
  if (!isGzip(bytes)) return buffer;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

/* ------------------------------------------------------------------ *
 * Failure reporting — lets the app leave a mirror that stops answering.
 * ------------------------------------------------------------------ */

type FailureListener = (host: string) => void;
const failureListeners = new Set<FailureListener>();

export function onTileFailure(listener: FailureListener): () => void {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

function reportFailure(url: string): void {
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    return;
  }
  for (const listener of failureListeners) listener(host);
}

/**
 * One tile's vector data, unpacked; `undefined` for an empty tile. Throws on
 * network errors and server errors (and reports them), never on a 404.
 */
export async function fetchTile(template: string, z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | undefined> {
  const url = tileUrl(template, z, x, y);
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'omit', ...(signal === undefined ? {} : { signal }) });
  } catch (cause) {
    if (signal?.aborted !== true) reportFailure(url);
    throw cause;
  }
  if (response.status === 404) return undefined;
  if (!response.ok) {
    reportFailure(url);
    throw new Error(`tile HTTP ${response.status}`);
  }
  const data = await unpackTile(await response.arrayBuffer());
  return data.byteLength === 0 ? undefined : data;
}

/** The URL part of a `pawfiles://` request (MapLibre has filled in z/x/y). */
export const fromProtocolUrl = (url: string): string | undefined => /^pawfiles:\/\/(.+)$/.exec(url)?.[1];
