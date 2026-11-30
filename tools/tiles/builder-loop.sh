#!/usr/bin/env bash
# Entrypoint of the `tiles` container: keeps the tiles fresh, forever.
#
# Builds immediately when there is no manifest yet, then rebuilds whenever the
# current build is older than REBUILD_AFTER_DAYS. Checks every CHECK_INTERVAL.
# A failed build is logged and retried at the next check; the previous tiles
# stay in service meanwhile.
#
# Environment:
#   TILE_REGIONS        either the name of a preset list tools/tiles/sources-<name>.txt
#                       (planet, nl-de, flevoland), or a comma-separated list of
#                       Geofabrik region ids, e.g. "europe/netherlands,europe/belgium".
#                       See https://download.geofabrik.de for the ids. Default: nl-de
#   OUT_DIR             shared tiles volume (default: /srv/tiles)
#   WORK_DIR            temporary space, ~50 GB for the planet (default: /work)
#   REBUILD_AFTER_DAYS  default 7
#   CHECK_INTERVAL      sleep(1) duration between checks (default: 30m; a check
#                       only looks at two small files)
#   BUILD_WINDOW        hours (container time, UTC unless TZ is set) in which a
#                       due rebuild may start, as "START-END", e.g. "00-05" =
#                       00:00–04:59 UTC = 01:00–05:59 in Dutch winter time.
#                       Default 00-05. Empty = any time. A server with no tiles
#                       yet always builds at once.
#   Force a build now:  touch $OUT_DIR/.build-now  (e.g. from Coolify's terminal
#                       for the tiles container) — picked up at the next check.
#   Builds run at the lowest CPU and disk priority (nice 19, ionice idle), so
#   other services on the server keep their share.
#   RETRY_EMPTY         retry delay after a failed build while no tiles exist
#                       yet (default: 30m) — a fresh server should not wait 6 h
#   JAVA_XMX            Planetiler heap (default: 4g)
set -uo pipefail

TILES_DIR=$(cd "$(dirname "$0")" && pwd)
TILE_REGIONS=${TILE_REGIONS:-nl-de}
OUT_DIR=${OUT_DIR:-/srv/tiles}
export WORK_DIR=${WORK_DIR:-/work}
REBUILD_AFTER_DAYS=${REBUILD_AFTER_DAYS:-7}
CHECK_INTERVAL=${CHECK_INTERVAL:-30m}
BUILD_WINDOW=${BUILD_WINDOW-00-05}
RETRY_EMPTY=${RETRY_EMPTY:-30m}
log() { printf '[builder %s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

# Resolve TILE_REGIONS to a list of extract URLs, once, at start-up.
PRESET="$TILES_DIR/sources-$TILE_REGIONS.txt"
if [[ -f "$PRESET" ]]; then
  mapfile -t SOURCES < <(grep -v '^\s*#' "$PRESET" | grep -v '^\s*$')
elif [[ "$TILE_REGIONS" =~ ^[a-z0-9/-]+(,[a-z0-9/-]+)*$ ]]; then
  SOURCES=()
  IFS=',' read -ra IDS <<< "$TILE_REGIONS"
  for id in "${IDS[@]}"; do SOURCES+=("https://download.geofabrik.de/$id-latest.osm.pbf"); done
else
  log "TILE_REGIONS='$TILE_REGIONS' is neither a preset nor a list of Geofabrik ids."
  log "presets: $(ls "$TILES_DIR"/sources-*.txt | sed 's#.*/sources-##; s#\.txt$##' | tr '\n' ' ')"
  log "or e.g.: europe/netherlands,europe/germany,europe/belgium"
  exit 64
fi

# What a build depends on besides OSM: the regions and the build recipe
# (schema, osmium filter, build script and format, bundled data). A deploy that changes any of them
# rebuilds right away instead of waiting for the weekly rebuild.
build_key() {
  {
    echo "$TILE_REGIONS"
    echo "${TILE_FORMAT:-files}"
    cat "$TILES_DIR/pawpath.schema.yml" "$TILES_DIR/osmium-filters.txt" "$TILES_DIR/build.sh"
    cat "$TILES_DIR"/data/* 2>/dev/null
  } | sha256sum | cut -d' ' -f1
}
BUILD_KEY=$(build_key)

needs_build() {
  [[ ! -f "$OUT_DIR/manifest.json" ]] && return 0
  [[ -n $(find "$OUT_DIR/manifest.json" -mtime "+$((REBUILD_AFTER_DAYS - 1))") ]] && return 0
  # Different regions or a changed recipe than the last build → rebuild now.
  [[ "$(cat "$OUT_DIR/.build-key" 2>/dev/null)" != "$BUILD_KEY" ]] && return 0
  return 1
}

# Is hour $1 (0–23) inside BUILD_WINDOW? Windows may wrap midnight ("22-04").
in_window() {
  [[ -z "$BUILD_WINDOW" ]] && return 0
  if [[ ! "$BUILD_WINDOW" =~ ^([0-9]{1,2})-([0-9]{1,2})$ ]]; then
    log "BUILD_WINDOW='$BUILD_WINDOW' is not START-END (e.g. 00-05); building at any time"
    return 0
  fi
  local start=$((10#${BASH_REMATCH[1]})) end=$((10#${BASH_REMATCH[2]})) hour=$((10#$1))
  if ((start <= end)); then ((hour >= start && hour < end)); else ((hour >= start || hour < end)); fi
}

# Lowest priority for the heavy work, where the tools exist.
LOW_PRIORITY=(nice -n 19)
command -v ionice >/dev/null 2>&1 && LOW_PRIORITY+=(ionice -c 3)

# No warnings source exists yet (docs/water-warnings.md). An empty, valid file
# saves every browser a 404 on each refresh; a real connector overwrites it.
mkdir -p "$OUT_DIR"
if [[ ! -f "$OUT_DIR/water-warnings.json" ]]; then
  printf '{"updatedAt":null,"source":null,"warnings":[]}\n' > "$OUT_DIR/.water-warnings.json.tmp"
  mv -f "$OUT_DIR/.water-warnings.json.tmp" "$OUT_DIR/water-warnings.json"
fi

log "watching $OUT_DIR (regions: $TILE_REGIONS → ${#SOURCES[@]} extract(s), rebuild after ${REBUILD_AFTER_DAYS}d)"
log "rebuilds start inside the build window: ${BUILD_WINDOW:-any time}"
[[ -n "${BUILDER_TEST_HOUR:-}" ]] && { in_window "$BUILDER_TEST_HOUR" && echo inside || echo outside; exit 0; }
waiting_logged=false
while true; do
  wait_for=$CHECK_INTERVAL
  forced=false
  [[ -f "$OUT_DIR/.build-now" ]] && forced=true
  if $forced || needs_build; then
    if ! $forced && [[ -f "$OUT_DIR/manifest.json" ]] && ! in_window "$(date +%H)"; then
      $waiting_logged || log "rebuild due — waiting for the build window (${BUILD_WINDOW})"
      waiting_logged=true
      sleep "$wait_for"
      continue
    fi
    waiting_logged=false
    rm -f "$OUT_DIR/.build-now"
    if $forced; then log "starting build (forced)"; else log "starting build"; fi
    if "${LOW_PRIORITY[@]}" "$TILES_DIR/build.sh" "$OUT_DIR" "${SOURCES[@]}"; then
      echo "$TILE_REGIONS" > "$OUT_DIR/.regions"
      echo "$BUILD_KEY" > "$OUT_DIR/.build-key"
      log "build finished"
    elif [[ -f "$OUT_DIR/manifest.json" ]]; then
      log "build FAILED — keeping the previous tiles, retrying after $CHECK_INTERVAL"
    else
      wait_for=$RETRY_EMPTY
      log "build FAILED — no tiles yet, retrying after $RETRY_EMPTY"
    fi
  fi
  sleep "$wait_for"
done
