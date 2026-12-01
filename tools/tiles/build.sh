#!/usr/bin/env bash
# Builds pawpath-YYYYMMDD-HHMM.pmtiles from one or more OSM extracts.
#
#   tools/tiles/build.sh OUT_DIR SOURCE [SOURCE ...]
#
# SOURCE is a local .osm.pbf path or an https:// URL. Sources are processed ONE
# AT A TIME — download, filter to our tags, delete the original — so peak disk
# use is the largest single extract plus the small filtered files, not the
# whole planet. Overlapping extracts (neighbouring continents) are fine:
# `osmium merge` drops the duplicate objects.
#
# Examples:
#   tools/tiles/build.sh public/tiles data/flevoland.osm.pbf
#   tools/tiles/build.sh /srv/tiles $(grep -v '^#' tools/tiles/sources-planet.txt)
#
# Needs: java 21+, osmium-tool, curl, jq. No Node: the schema and the osmium filter
# are generated from src/data/layers.ts and committed (npm run tiles:schema).
# In Docker this runs inside the `tiles` image; see docs/deployment.md.
set -euo pipefail

if [[ $# -lt 2 ]]; then
  sed -n '2,18p' "$0"
  exit 64
fi

OUT_DIR=$1
shift
TILES_DIR=$(cd "$(dirname "$0")" && pwd)
WORK_DIR=${WORK_DIR:-"$TILES_DIR/../../.tiles-work"}
PLANETILER_VERSION=${PLANETILER_VERSION:-0.10.2}
PLANETILER_JAR=${PLANETILER_JAR:-"$WORK_DIR/planetiler-$PLANETILER_VERSION.jar"}
JAVA_XMX=${JAVA_XMX:-4g}
# files (default; servers and mirrors) or pmtiles (one archive; local `npm run dev`).
TILE_FORMAT=${TILE_FORMAT:-files}
# Date AND time: the file is served as immutable, so a second build on the
# same day must never reuse a name browsers (and the offline cache) hold.
STAMP=$(date -u +%Y%m%d-%H%M)
OUT_NAME="pawpath-$STAMP.pmtiles"

mkdir -p "$WORK_DIR/filtered" "$OUT_DIR"

log() { printf '[tiles %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

# Download an extract, trying mirrors in turn. A Geofabrik URL also tries the
# same region on download.openstreetmap.fr, which uses the same region paths
# (europe/netherlands, europe/germany, …): Geofabrik answered 404 for the
# whole-Netherlands file on the first real deploy (2026-11-23).
MIRROR_EXTRACTS=${MIRROR_EXTRACTS:-https://download.openstreetmap.fr/extracts}
download_extract() {
  local url=$1 out=$2 candidates=("$1")
  if [[ "$url" =~ ^https://download\.geofabrik\.de/(.+-latest\.osm\.pbf)$ ]]; then
    candidates+=("$MIRROR_EXTRACTS/${BASH_REMATCH[1]}")
  fi
  for candidate in "${candidates[@]}"; do
    log "downloading $candidate"
    if curl -fsSL --show-error --retry 3 --retry-delay 30 -o "$out" "$candidate"; then
      return 0
    fi
    log "  failed: $candidate"
    rm -f "$out"
  done
  return 1
}

if [[ ! -s "$PLANETILER_JAR" ]]; then
  log "fetching planetiler $PLANETILER_VERSION"
  curl -fsSL -o "$PLANETILER_JAR" \
    "https://github.com/onthegomap/planetiler/releases/download/v$PLANETILER_VERSION/planetiler.jar"
fi

rm -f "$WORK_DIR"/filtered/part-*.osm.pbf
i=0
# Where this build has data, one box per region ([west, south, east, north]):
# the app uses it to pick a server that covers the walker (mirrors).
areas_json=
for source in "$@"; do
  i=$((i + 1))
  filtered="$WORK_DIR/filtered/part-$i.osm.pbf"
  if [[ "$source" == https://* ]]; then
    input="$WORK_DIR/download-$i.osm.pbf"
    download_extract "$source" "$input" || { log "no mirror had $source"; exit 1; }
    delete_after=1
  else
    input=$source
    delete_after=0
  fi
  log "filtering $(basename "$input") ($(du -h "$input" | cut -f1))"
  # Comment lines in the expressions file are ignored by osmium.
  osmium tags-filter --overwrite -e "$TILES_DIR/osmium-filters.txt" -o "$filtered" "$input"
  log "  → $(du -h "$filtered" | cut -f1)"
  box=$(osmium fileinfo -e -g data.bbox "$filtered" 2>/dev/null | tr -d '() ')
  if [[ "$box" =~ ^-?[0-9.]+,-?[0-9.]+,-?[0-9.]+,-?[0-9.]+$ ]]; then areas_json+="[$box],"; fi
  if [[ $delete_after == 1 ]]; then rm -f "$input"; fi
done

# Official EU bathing sites (EEA). Never fails the build: on error the last
# good copy is kept, or an empty collection is used.
bathing="$WORK_DIR/bathing-waters.geojson"
"$TILES_DIR/fetch-bathing-waters.sh" "$bathing"

merged="$WORK_DIR/merged.osm.pbf"
if [[ $i -eq 1 ]]; then
  mv "$WORK_DIR/filtered/part-1.osm.pbf" "$merged"
else
  log "merging $i parts"
  osmium merge --overwrite -o "$merged" "$WORK_DIR"/filtered/part-*.osm.pbf
  rm -f "$WORK_DIR"/filtered/part-*.osm.pbf
fi

# Schema id: the app only uses tiles built with its own schema (mirrors too).
SCHEMA_ID=$(sha256sum "$TILES_DIR/pawpath.schema.yml" | cut -c1-12)
sources_json=$(for s in "$@"; do printf '"%s",' "${s##*/}"; done)

write_manifest() { # $1 = the JSON fields that say where the tiles are
  cat > "$OUT_DIR/.manifest.json.tmp" <<JSON
{
  $1,
  "format": 2,
  "areas": [${areas_json%,}],
  "version": "$STAMP",
  "schema": "$SCHEMA_ID",
  "builtAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "sources": [${sources_json%,}]
}
JSON
  mv -f "$OUT_DIR/.manifest.json.tmp" "$OUT_DIR/manifest.json"
}

planetiler() { # $1 = output
  java -Xmx"$JAVA_XMX" -jar "$PLANETILER_JAR" generate-custom \
    --schema="$TILES_DIR/pawpath.schema.yml" \
    --osm_path="$merged" \
    --bathing_path="$bathing" \
    --output="$1" \
    --tmpdir="$WORK_DIR/tmp" \
    --force
}

if [[ "$TILE_FORMAT" == "files" ]]; then
  # One small file per tile, v/<stamp>/{z}/{x}/{y}.pbf (gzip inside, served
  # as plain bytes; the app unpacks): a CDN can cache every tile, and any
  # static host can serve a copy (mirrors). Written hidden, then renamed.
  log "building v/$STAMP (one file per tile)"
  mkdir -p "$OUT_DIR/v"
  partial="$OUT_DIR/v/.$STAMP.partial"
  rm -rf "$partial"
  planetiler "$partial?format=files"
  rm -rf "$OUT_DIR/v/$STAMP"
  mv "$partial" "$OUT_DIR/v/$STAMP"
  # Missing tiles (sea, empty land) are answered with this empty tile, so
  # they are cacheable like the rest instead of a 404 per request.
  : > "$OUT_DIR/empty.pbf"
  write_manifest "\"tiles\": \"v/$STAMP/{z}/{x}/{y}.pbf\", \"minzoom\": 0, \"maxzoom\": 14"
  rm -rf "$WORK_DIR/tmp" "$merged"
  log "done: $OUT_DIR/v/$STAMP ($(du -sh "$OUT_DIR/v/$STAMP" | cut -f1), $(find "$OUT_DIR/v/$STAMP" -type f | wc -l) tiles)"
  # Keep earlier builds for a week: a page loaded before the switch still
  # reads its own version until it reloads.
  find "$OUT_DIR/v" -mindepth 1 -maxdepth 1 -type d ! -name "$STAMP" -mtime +7 -exec rm -rf {} +
  find "$OUT_DIR" -maxdepth 1 -name 'pawpath-*.pmtiles' -mtime +7 -delete
else
  # One .pmtiles archive (local development, `npm run dev`).
  log "building $OUT_NAME"
  planetiler "$OUT_DIR/.$OUT_NAME.partial.pmtiles"
  mv -f "$OUT_DIR/.$OUT_NAME.partial.pmtiles" "$OUT_DIR/$OUT_NAME"
  write_manifest "\"url\": \"$OUT_NAME\""
  rm -rf "$WORK_DIR/tmp" "$merged"
  log "done: $OUT_DIR/$OUT_NAME ($(du -h "$OUT_DIR/$OUT_NAME" | cut -f1))"
  find "$OUT_DIR" -maxdepth 1 -name 'pawpath-*.pmtiles' ! -name "$OUT_NAME" -mtime +7 -delete
fi
