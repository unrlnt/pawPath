# Deployment

PawPath deploys as **two containers from one repository** (CLAUDE.md §3):

| Service | Image target | Does |
|---|---|---|
| `web` | `Dockerfile` → `web` | Caddy serving the app and `/tiles/` from a shared volume. Nothing per request. |
| `tiles` | `Dockerfile` → `tiles` | Builds the map data from OpenStreetMap on first start, then rebuilds when it is older than 7 days. |

They share the `tiles` volume: `tiles` writes, `web` reads.

## Coolify (recommended)

Everything is in this repository; Coolify builds both images from the
`Dockerfile` and wires them with `docker-compose.yml`. No registry, no
secrets, no API keys.

### First deploy, step by step

1. **Choose the branch.** Coolify deploys one branch. Use `main` once the
   work is merged there (or point it at the development branch to try it).
2. **Coolify → Projects → your project → + New → Resource.** Pick
   **Public Repository** (works while the repo is public) or **Private
   Repository (with GitHub App)** — the GitHub App also gives you automatic
   deploys on every push.
3. Repository `unrlnt/pawPath`, the branch from step 1.
   **Build Pack: Docker Compose**, Docker Compose location
   `/docker-compose.yml`. Continue.
4. **Domains:** Coolify lists the two services. Set your domain on **`web`**
   (e.g. `https://pawpath.example`), port 80 is implied. Leave `tiles`
   without a domain — it serves nothing.
5. **Environment variables** — none are required. The useful ones:

   | Variable | Default | Meaning |
   |---|---|---|
   | `TILE_REGIONS` | `nl-de` | A preset (`nl-de`, `planet`, `flevoland`) **or** any comma-separated list of [Geofabrik](https://download.geofabrik.de) region ids, e.g. `europe/netherlands,europe/germany,europe/belgium`. Changing it triggers a rebuild — this is the "which countries" switch. |
   | `JAVA_XMX` | `4g` | Planetiler heap. 4g is fine for NL+DE; use 8g–16g for the planet. |
   | `REBUILD_AFTER_DAYS` | `7` | Rebuild interval |
   | `VITE_MAP_STYLE_URL` | OpenFreeMap | Build-time basemap override (public value) |
   | `VITE_PHOTON_URL` | photon.komoot.io | Build-time search override, e.g. a self-hosted Photon |

6. **Deploy.** The images build in a few minutes. `web` is healthy within a
   minute and shows the basemap with the note *"The map data is still being
   prepared"*; `tiles` starts downloading right away.
7. **Watch the first build:** `tiles` service → **Logs**. For NL+DE expect
   `downloading` (two files, ~5.5 GB), `filtering`, `building`, `done` —
   typically 20–60 minutes, depending on the connection and CPU. Reload the
   site afterwards: shade, paths, benches and the route planner appear.

### Updates

Push to the deployed branch → Coolify rebuilds and restarts (automatic with
the GitHub App, otherwise press **Redeploy** or add Coolify's webhook to the
repo). The map data lives in the `tiles` volume and survives redeploys, so an
app update never triggers a tile rebuild. The tile file name changes with
every build and the app chunks are hashed, so visitors never mix old and new.

### Disk and memory

| | NL+DE (default) | Planet |
|---|---|---|
| `tiles-work`, while building | ~10 GB (largest download is Germany, ~4.3 GB) | ~70 GB (Europe download + filtered parts + Planetiler temp) |
| `tiles`, permanently | ~1–2 GB (two builds kept for a week) | ~10–15 GB per build, ×2 for a week |
| RAM | ~6 GB free (4 GB heap) | 16 GB+ recommended |

These are estimates scaled from the Flevoland test build (the routing layer
is most of the size); the first real build will tell. `tiles-work` is emptied
after each build. If the server cannot hold a planet build, build elsewhere
with `tools/tiles/build.sh` and copy the `.pmtiles` and `manifest.json` into
the `tiles` volume.

### Bathing sites

Each tile build also downloads the official EU bathing sites from the EEA
(`water.discomap.eea.europa.eu`, a few seconds, ~11 MB). The service is
intermittent; when it fails, the build uses the previous download in
`tiles-work`, else the copy bundled in the repo
(`tools/tiles/data/bathing-waters.geojson.gz`), and never fails over it.

### Installing on a phone (PWA)

Open the site, then **iPhone (Safari):** Share → *Add to Home Screen*;
**Android (Chrome):** menu → *Install app*. The app opens full screen and
keeps working offline in areas already viewed (map, our layers; weather and
search need a connection). Updates arrive on the next launch with a
connection.

### Sign in with OpenStreetMap (optional)

Walkers with an OSM account can add and remove benches, bins, bag
dispensers, taps and toilets directly from the report sheet. Everyone else
keeps the anonymous notes. It runs entirely in the browser (OAuth 2.0 with
PKCE): no server, no accounts of ours, the token stays on the phone.

1. On openstreetmap.org: **My settings → OAuth 2 applications → Register
   new application**.
   - Name: `PawPath`
   - Redirect URIs: `https://pawpath.unrulent.com/` (the app root, with the
     trailing slash, exactly)
   - **Confidential application: unticked** (a browser app has no secret)
   - Permissions: **Read user preferences** and **Modify the map**. Nothing else.
2. Copy the **Client ID** (the secret it may show is not needed).
3. In Coolify, add the environment variable `VITE_OSM_OAUTH_CLIENT_ID` with
   that id and redeploy. It is a build argument, and public by design.

Without the variable, the sign-in link simply does not appear.

To test without touching the real map, register a second app on
`https://master.apis.dev.openstreetmap.org` (a separate account there) and
build with `VITE_OSM_WEBSITE_URL` and `VITE_OSM_API_URL` set to that host.

### When the builder rebuilds

A rebuild is **due** when the tiles are older than `REBUILD_AFTER_DAYS`
(default 7), or when the build recipe changed since the last build:
`TILE_REGIONS`, the schema, the osmium filter or the bundled data. An app-only
deploy changes none of these.

A due rebuild **starts only inside `BUILD_WINDOW`** (default `00-05`: hours in
UTC, i.e. 01:00–06:00 in Dutch winter time and 02:00–07:00 in summer), so the
heavy work happens at night. Builds run at the lowest CPU and disk priority
(`nice 19`, `ionice` idle). Exceptions:

- a server **without tiles** builds at once (first deploy);
- **force a build now**: open Coolify's terminal for the `tiles` container
  and run `touch /srv/tiles/.build-now`. It is picked up within 30 minutes
  (`CHECK_INTERVAL`);
- `BUILD_WINDOW=` (empty) allows any time, as before.

New OSM edits reach the Geofabrik extracts the next day, and PawPath with
the next build after that.

### Watching the builder

Coolify → `tiles` service → Logs. A build logs `[tiles …] downloading`,
`filtering`, `building`, `done`. A failed build logs
`build FAILED — keeping the previous tiles` and retries at the next check
(every 6 h); the site keeps serving the last good build meanwhile. While no
tiles exist yet (a fresh server), a failed build is retried after 30 minutes
(`RETRY_EMPTY`).

**Download mirrors.** Every Geofabrik extract is also tried on
`download.openstreetmap.fr/extracts/<same region path>` when Geofabrik fails
(`failed: …` then `downloading https://download.openstreetmap.fr/…` in the
log). On the first real deploy Geofabrik answered 404 for the whole-Netherlands
file; the mirror has it. `MIRROR_EXTRACTS` overrides the mirror base URL.

## Plain Docker Compose

```bash
docker compose up -d --build        # NL+DE by default
docker compose logs -f tiles
# app on http://localhost (map data appears when the first build is done)
```

Publish port 80 of `web` (e.g. add `ports: ["80:80"]`) or put your own reverse
proxy in front.

## Cloudflare (free plan) in front

- Proxy the DNS record (orange cloud), SSL **Full (strict)**.
- Static assets are cached at the edge by default (`/assets/*` is marked
  immutable by Caddy).
- **Let Cloudflare cache the map tiles (one Cache Rule, free plan).** Since
  2026-11-30 the build writes one small file per tile
  (`/tiles/v/<build>/z/x/y.pbf`, each immutable). Cloudflare does not cache
  `.pbf` by default, so add once:
  1. Dashboard → your domain → **Caching → Cache Rules → Create rule**.
  2. Name: `PawPath tiles`. **Custom filter expression**: field *URI Path*,
     operator *starts with*, value `/tiles/v/`.
  3. **Cache eligibility: Eligible for cache.** Edge TTL: *Use cache-control
     header if present* (Caddy sends one year, immutable). Browser TTL: *Respect
     origin*.
  4. Deploy. Check: a tile URL answers `cf-cache-status: HIT` from the second
     request on (e.g. `curl -sI https://your.domain/tiles/v/…/14/8429/5384.pbf`).

  Then your server sends each tile about once per Cloudflare location per
  build. Do **not** add `/tiles/manifest.json` to the rule: it must stay fresh
  (5 minutes) so a new build is picked up.
- **Browser Cache TTL: "Respect Existing Headers"** (Caching → Configuration).
  Otherwise Cloudflare tells browsers to keep `sw.js` for 4 hours although
  Caddy sends `no-cache`, and phones pick up app updates later.
- *Before 2026-11-30* the tiles were one large `.pmtiles`; Cloudflare's free
  plan caches no file over 512 MB, so every request reached the server. The app
  still reads that format (local development uses it: `TILE_FORMAT=pmtiles`).

## What the web server sends

| Path | Cache-Control | Notes |
|---|---|---|
| `/assets/*` | 1 year, immutable | hashed file names |
| `/`, `/index.html` | 5 minutes | |
| `/tiles/v/<build>/z/x/y.pbf` | 1 year, immutable | one file per tile, stored gzip-compressed and sent as-is (the app unpacks); a tile the build did not write is answered with the 0-byte `empty.pbf`; `Access-Control-Allow-Origin: *` |
| `/tiles/pawpath-YYYYMMDD-HHMM.pmtiles` | 1 year, immutable | older builds and `TILE_FORMAT=pmtiles`; range requests; never re-compressed |
| `/tiles/manifest.json` | 5 minutes | names the current build, its schema id and the areas it covers; `Access-Control-Allow-Origin: *` (mirrors) |
| `/tiles/water-warnings.json` | 5 minutes | empty `{"warnings": []}` written by the `tiles` container; no live source yet (`docs/water-warnings.md`) |
| `/tiles/.*` | 404 | in-progress builds and markers are hidden |
| `/healthz` | — | `ok`, used by the container health check |

Every response also carries `Content-Security-Policy` (scripts only from this
origin; connections and images to any https host, so basemap and search
overrides keep working), `Permissions-Policy` (location for this site only),
`X-Content-Type-Options` and `Referrer-Policy`.

## Community mirrors

Volunteers can host the tiles for a region and take load off this server:
[mirrors.md](mirrors.md). Their entries live in `src/data/mirrors.json`
(pull requests you review); nothing to configure on your server.

## Without Docker

The build script needs only Java 21, `osmium-tool` and `curl`:

```bash
tools/tiles/build.sh /srv/pawpath/tiles $(grep -v '^#' tools/tiles/sources-nl-de.txt)
npm ci && npm run build   # → dist/, serve with deploy/Caddyfile (adjust paths)
```

## Verifying a build

```bash
npm run tiles:coverage -- path/to/pawpath-YYYYMMDD-HHMM.pmtiles 52.3508 5.2647
```

prints features per layer and level around a point.
