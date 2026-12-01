/**
 * Getting off an outdated copy of the app (2026-12-01).
 *
 * The service worker serves the saved page when the network fails on
 * opening — good offline, but after a release that copy can be older than
 * the server's map data. When the app notices (a manifest it cannot read),
 * it drops the saved page, asks the service worker to update and reloads, so
 * the next page comes from the network. At most once per 10 minutes on its
 * own; after that the walker gets a button, never a reload loop.
 */

const RELOADED_AT = 'pawpath.reloadedForUpdate.v1';
const AUTO_RELOAD_GAP_MS = 10 * 60_000;

/** Drops the saved app page, updates the service worker, reloads. */
export async function reloadToLatest(): Promise<void> {
  try {
    for (const key of await caches.keys()) {
      if (key.startsWith('pawpath-shell-')) await caches.delete(key);
    }
    await (await navigator.serviceWorker?.getRegistration())?.update();
  } catch {
    // No Cache API or service worker (private mode, old browser): a plain reload still helps.
  }
  window.location.reload();
}

/** Reloads to the latest version unless that already happened in the last 10 minutes. Returns whether it reloads. */
export function autoReloadOnce(now = Date.now()): boolean {
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
    if (now - last < AUTO_RELOAD_GAP_MS) return false;
    sessionStorage.setItem(RELOADED_AT, String(now));
  } catch {
    return false; // can't remember it: don't risk a loop, show the button
  }
  void reloadToLatest();
  return true;
}
