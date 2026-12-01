# PawPath 🐾

**A free map for planning today's dog walk** — which paths are kind to paws
right now, where it's shady, where your dog may run off-leash, where to find
a bin, a bag dispenser, a bench or water, and a walk planned around all of
it.

**Try it: [pawpath.unrulent.com](https://pawpath.unrulent.com)** — no
account, no app store, nothing tracked. Works on any phone browser and can be
installed like an app.

> **Coverage today: the Netherlands and Germany.** Elsewhere you'll see the
> base map and live conditions, but not the dog-walk details yet (the app
> tells you when you're outside the mapped area) — that's where
> [volunteer mirrors](#host-a-mirror--volunteers-welcome-) come in.

## What it does

**On the map**
- **Paws, path by path.** Every path is coloured by how hot its own surface
  gets for paws *right now* — asphalt in the sun can be too hot while the
  grass path next to it is fine. Paths under trees count as cooler.
- **Shade.** Woods, scrub and tree rows, hatched so you can see them at a
  glance.
- **Off-leash areas and dog rules.** Off-leash areas, fenced dog parks,
  leash-required and no-dogs places — each with its own colour *and* icon.
  "Dogs allowed" without a leash rule is never shown as off-leash.
- **Official bathing spots** (EU bathing-water sites) with their latest
  classification — never a "safe to swim" promise.
- **Benches, waste bins, dog-waste bins, poop-bag dispensers, drinking water
  and public toilets**, each switchable. Tap anything for the details.
- **Your position follows you** while you walk; tap ◎ to keep the map
  centred on you.

**Today's conditions** (one line at the top, tap for more)
- "Good to walk" or not, from paw temperature, UV, rain and air quality.
- An estimated paw-temperature range per surface, the next good walk window,
  rain in the next hours, sunset, heat-stress advice for dogs.
- Seasonal reminders: ticks, grass seeds, processionary caterpillars, the
  breeding-season leash rule, frost and road salt.

**Plan a walk**
- Tap to add stops; the route prefers paths, cool surfaces and shade when
  it's hot, and avoids places dogs aren't allowed.
- Drag the line or stops, undo, make it a round trip.
- See how much of it is too hot, paved or shaded.
- **Add a stop on the way**: the nearest water, bag dispenser, bin or bench.
- **Walk it**: follow your position along the route.
- Save walks on your phone, back them up to a file, share as a link, export
  GPX.

**Find nearby**
- The three closest bins, dog-waste bins, bag dispensers, benches, water
  taps, toilets or off-leash areas — with distance and direction, and "walk
  there".

**Help improve the map**
- **Report something missing or gone** — a bench, bin, bag dispenser, tap or
  toilet. Without an account it becomes an anonymous OpenStreetMap note that
  volunteer mappers check.
- **Have an OpenStreetMap account?** Sign in and add or remove these things
  on the map directly, from your phone.

**Works offline** for areas you've already looked at.

## Privacy

No accounts, no tracking, no ads. Your saved walks, filters and settings stay
in your browser. Your location is used on your device only. Weather is asked
for by your browser directly (rounded to about 10 km); place search goes to
Photon. An OpenStreetMap sign-in is optional and stays on your device.

## Contributing

- **Map data**: everything comes from [OpenStreetMap](https://www.openstreetmap.org).
  Adding a bin or an off-leash area there — or through the report button in
  the app — improves PawPath for everyone with the next weekly update.
- **Host a mirror**: carry part of the load for your region — see below.
- **Code**: issues and pull requests welcome. Read `CLAUDE.md` first; it is
  the spec and the record of every design decision.

## How it works

The map data is **OpenStreetMap**, pre-processed once a week into our own
vector tiles — one small static file per map tile — and served by a plain web
server behind a CDN. The browser loads only the tiles it looks at. There is no
backend, no database and no API key.

```
src/data/layers.ts          the ONE definition of every layer, tag and level
  └─ tools/tiles/generateSchema.ts → pawpath.schema.yml (Planetiler)
       └─ tools/tiles/build.sh     → tiles/v/<build>/{z}/{x}/{y}.pbf + manifest.json
```

## Host a mirror — volunteers welcome 🐾

Because the map is just static files, anyone with a small server can help
carry the load: you build and serve the tiles for **a region you choose**,
and walkers in that region get their map from you. No accounts, no database,
no data copied from us — your server builds its own tiles from
OpenStreetMap every week, with the same two Docker containers we run.

**How walkers end up on your server**

1. The app knows every mirror from [`src/data/mirrors.json`](src/data/mirrors.json).
2. When someone opens the map, it asks each mirror whose area covers the map
   for its small `manifest.json`, and times the answer — that reflects both
   distance and how busy the server is.
3. It uses the **fastest** mirror that is up to date (build < 14 days old)
   and runs the same map format as the app, unless the main server is
   clearly faster. **Several mirrors for the same region are welcome:** the
   fastest one serves each walker, so the load spreads by itself.
4. If a mirror stops answering, the app moves to the next-fastest one, or
   back to the main server — walkers never see a broken map.
5. While your server is in use, the map credits you: *"Tiles hosted by
   <your name>"*.

**Pick your region** — any [Geofabrik](https://download.geofabrik.de) extract,
as small or large as your server allows, and several at once:

| You want to cover | `TILE_REGIONS` | Roughly needs |
|---|---|---|
| A province or state | `europe/netherlands/utrecht`, `europe/germany/bayern`, `north-america/us/oregon` | < 1 GB disk, 2–4 GB RAM, minutes |
| A country | `europe/belgium` | ~1–3 GB disk (+ ~10 GB while building), 4 GB RAM, < 1 h |
| A few countries | `europe/belgium,europe/luxembourg,europe/france` | add them up |
| A continent | `europe` | ~5–10 GB disk (+ ~70 GB while building), 8–16 GB RAM, hours |

**Join in four steps**

1. Run `docker compose up -d` from this repository on a server with an
   **https** domain, with `TILE_REGIONS` set to your region (Coolify works
   too). The first build starts at once, then it rebuilds weekly at night.
2. Check `https://your.domain/tiles/manifest.json` — it lists your build,
   its areas and its schema.
3. Add yourself to [`src/data/mirrors.json`](src/data/mirrors.json) and open a
   pull request:
   ```json
   { "id": "be-yourname", "name": "Your name", "manifest": "https://your.domain/tiles/manifest.json",
     "areas": [[2.5, 49.4, 6.5, 51.6]], "contact": "@your-github" }
   ```
   `areas` are `[west, south, east, north]` boxes around your region (your
   manifest lists them too). Name and contact are public.
4. Keep your copy of this repository up to date. A mirror on an older map
   format is simply skipped until it updates.

Everything in detail — testing your mirror before the pull request, other
static hosts, removal — is in **[docs/mirrors.md](docs/mirrors.md)**.

## Running locally (development)

```bash
npm install
# Build a small tile set once (needs java 21 + osmium-tool), e.g. Flevoland:
curl -o data/flevoland.osm.pbf https://download.geofabrik.de/europe/netherlands/flevoland-latest.osm.pbf
# One .pmtiles archive for local work (servers write one file per tile instead):
TILE_FORMAT=pmtiles npm run tiles:build -- public/tiles data/flevoland.osm.pbf
npm run dev          # http://localhost:5173
```

```bash
npm run typecheck    # tsc --noEmit, strict (app + tools)
npm test             # vitest — includes the shared layer examples
npm run tiles:verify # the same examples, run by Planetiler against the schema
npm run tiles:coverage -- public/tiles/pawpath-YYYYMMDD-HHMM.pmtiles 52.3508 5.2647
npm run build        # static bundle into dist/
```

Changing a layer: edit `src/data/layers.ts`, add a case to
`src/data/layerExamples.ts`, run `npm run tiles:schema`, rebuild the tiles.
A test fails if the schema is stale.

Deployment: two containers via `docker-compose.yml` — made for Coolify, works
with plain Docker. See [docs/deployment.md](docs/deployment.md).

## Attribution

Map data © OpenStreetMap contributors, ODbL. Basemap © OpenFreeMap /
OpenMapTiles. Bathing sites © European Environment Agency. Weather data by
Open-Meteo.com (CC BY 4.0). Place search by
Photon. Attribution is a licence requirement and
stays visible on the map.
