# Hosting a PawPath mirror

PawPath's map data is plain static files, so anyone with a server can host
a copy for a region and take load off the main server. The app picks the
fastest server that covers the map, so walkers near your server get the
tiles from you. No accounts, no database: you run the same two containers
as the main site.

## What a mirror is

- **Your own build of a region** (for example `europe/belgium`), made weekly
  by the same `tiles` container the main server uses, from the same
  OpenStreetMap extracts. Nothing is copied from the main server, so hosting
  a mirror puts no load on it.
- **Served as one small file per map tile** (`/tiles/v/<build>/z/x/y.pbf`)
  plus a `manifest.json`, by the same Caddy `web` container (or any static
  host, see below).
- **Listed in [`src/data/mirrors.json`](../src/data/mirrors.json)** in this
  repository. You add your entry with a pull request; the owner reviews it.
  Once merged and deployed, the app starts using your server.

## How the app chooses a server

1. Only mirrors whose `areas` contain the map's centre are considered.
2. The app fetches each one's `manifest.json` and times it: the response
   time reflects distance and how busy the server is.
3. A mirror is used only if its build is **recent** (under 14 days),
   uses **the same tile schema as the app** (the `schema` id in the
   manifest), and serves **per-tile files**. A mirror on an older PawPath
   version is skipped, never half-used.
4. The fastest covering mirror wins if it is not clearly slower than the
   main server (up to 150 ms slower is fine: mirrors exist to take load off
   it). Where the main server has no data at all, a covering mirror is used
   however slow it is.
5. If your server starts failing tiles (3 within a minute), the app leaves
   it for that session: to the next-fastest covering mirror, or back to the
   main server.
6. Walkers see "Tiles hosted by <your name>" in the map's attribution while
   your server is in use.

## Choosing your region

`TILE_REGIONS` takes [Geofabrik](https://download.geofabrik.de) extract ids,
comma-separated — use the path of the download page without
`-latest.osm.pbf`:

| Cover | `TILE_REGIONS` | Disk (tiles) | While building | RAM | Build time |
|---|---|---|---|---|---|
| A province / state | `europe/netherlands/utrecht`, `europe/germany/bayern`, `europe/france/bretagne`, `north-america/us/oregon` | < 1 GB | a few GB | 2–4 GB (`JAVA_XMX=2g`) | minutes |
| A country | `europe/belgium`, `europe/austria` | ~1–3 GB | ~10 GB | 4 GB | < 1 h |
| Several countries | `europe/belgium,europe/luxembourg` | sum of them | largest + parts | 4–8 GB | sum of them |
| A continent | `europe`, `south-america` | ~5–10 GB | ~70 GB | 8–16 GB (`JAVA_XMX=12g`) | hours |

Numbers are estimates scaled from the main server's measured NL+DE build
(≈ 6 GB of extracts → 1.3 GB of tiles in ~40 min); tiles on disk as single
files take some extra room. Builds run at night at the lowest priority, so
they don't get in the way of other things on your server.

Your manifest lists the **areas** it covers automatically (one box per
extract). Copy them into your registry entry — or a looser box around your
region; the app only probes mirrors whose registered areas contain the map.

**Small regions work best for walkers inside them.** The app picks a server
by the centre of the map, and region boxes are rectangles: near the edge of a
province, part of the map can fall outside your data. A country or larger
avoids that almost entirely.

## Several mirrors for one region

Welcome — that is how the load spreads. Every walker's app times the
covering mirrors and uses the fastest, so walkers end up on whichever mirror
is closest and least busy. If one stops answering, its walkers move to the
next-fastest mirror, then to the main server. There is nothing to
coordinate between volunteers: register your own entry with your own `id`.

## Run it

Requirements: Docker, a domain with **https** (browsers refuse mixed
content), ~2 GB of disk per country-sized region plus ~10 GB while
building, 4 GB of RAM for the build.

1. Clone this repository on your server.
2. Set the region and start it (Coolify works exactly like for the main
   site; see [deployment.md](deployment.md)):

   ```sh
   TILE_REGIONS=europe/belgium docker compose up -d
   ```

   `TILE_REGIONS` takes Geofabrik ids, comma-separated
   (`europe/belgium,europe/luxembourg`). The first build starts at once;
   after that it rebuilds weekly in the night window (`BUILD_WINDOW`).
3. Check: `https://your.domain/tiles/manifest.json` shows a `tiles`
   template, a `schema` id, `areas` and a recent `builtAt`, and is served with
   `Access-Control-Allow-Origin: *` (our Caddyfile does this).
4. Keep it up to date with this repository's `main` branch. A mirror whose
   schema id differs from the app's is skipped until you update.

**Another static host?** Any host works if it serves the `tiles/` folder
over https with `Access-Control-Allow-Origin: *` — tile files are served as
stored (no special headers needed). Build the folder with
`tools/tiles/build.sh` and upload it after each build.

## Try it before the pull request

Build the app locally with your mirror added:

```sh
VITE_EXTRA_MIRRORS='[{"id":"be-yourname","name":"Your name","manifest":"https://your.domain/tiles/manifest.json","areas":[[2.5,49.4,6.5,51.6]],"contact":"@your-github"}]' npm run dev
```

Open the map over your region: the attribution should say "Tiles hosted by
Your name".

## Register: the pull request

Add one entry to `mirrors` in [`src/data/mirrors.json`](../src/data/mirrors.json):

```json
{
  "id": "be-yourname",
  "name": "Your name or organisation",
  "manifest": "https://your.domain/tiles/manifest.json",
  "areas": [[2.5, 49.4, 6.5, 51.6]],
  "contact": "@your-github"
}
```

- `id`: 2–40 characters, a–z, 0–9 and `-`; unique.
- `name`: shown to walkers (max 60 characters). It is public.
- `manifest`: https, ending in `/manifest.json`.
- `areas`: one or more `[west, south, east, north]` boxes in degrees where
  you have data — roughly your `TILE_REGIONS`. Only walkers inside them are
  sent to you.
- `contact`: how the owner reaches you if something is wrong. It is public
  too — a GitHub handle is enough; don't put a private e-mail address here.

`npm test` checks the file; the pull request's checks must pass.

## Trust and removal

The app cannot verify every tile, so mirrors are trusted people: the owner
reviews each pull request and can remove an entry at any time (another pull
request). Please only serve tiles built by the unchanged `tiles` container.
To stop hosting, open a pull request removing your entry — or just switch
your server off: the app falls back to the main server by itself.
