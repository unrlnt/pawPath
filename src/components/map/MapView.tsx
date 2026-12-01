/**
 * The MapLibre canvas: basemap + PawPath vector tiles + "you".
 *
 * Provider-agnostic: reads MAP_STYLE_URL / MAP_ATTRIBUTION from config and the
 * tile URL from the manifest; knows nothing about where either is hosted.
 * Toggling a layer is a visibility change, never a request (CLAUDE.md §8).
 */

import maplibregl, { type GeoJSONSource, type Map as MapLibreMap } from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { useEffect, useRef } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';

import {
  LAYER_MIN_ZOOM,
  MAP_ATTRIBUTION,
  MAP_MAX_ZOOM,
  MAP_MIN_ZOOM,
  MAP_RECOLOUR_BASEMAP,
  MAP_STYLE_URL,
  REPORT_ON_PATH_M,
} from '../../config';
import { SOURCE_ATTRIBUTION } from '../../data/attribution';
import { fetchTile, fromProtocolUrl, isTileTemplate } from '../../data/sources/tileFiles';
import { isFeatureLevel, isLayerKey, type FeatureLevel, type LayerKey } from '../../data/layers';
import { GLYPHS, registerIcons } from '../../map/icons';
import type { PawsByExposure } from '../../lib/conditions/pawBySurface';
import { annotateSurfaceShade } from '../../map/surfaceShade';
import type { Exposure } from '../../lib/routing/shade';
import type { WaterWarnings } from '../../data/sources/waterWarnings';
import {
  PAWPATH_SOURCE_ID,
  SURFACE_LAYER_IDS,
  WATER_ICON_LAYER_ID,
  pawpathLayerSpecs,
  surfacePaint,
  waterIcon,
} from '../../map/pawpathLayers';
import { osmUrlFor, popupModel, type PopupContext } from '../../map/popupModel';
import { warmBasemap } from '../../map/warmBasemap';
import { reportKindFor, type ReportKind } from '../../lib/notes';
import { nearestLineM } from '../../lib/routing/edit';
import type { LngLat, RouteSegment } from '../../lib/routing/route';
import { palette, pawRisk } from '../../styles/tokens';

// One handler per protocol for the page's lifetime (pmtiles caches headers).
let protocolRegistered = false;
function registerPmtiles(): void {
  if (protocolRegistered) return;
  const protocol = new Protocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);
  // Per-tile files (server and mirrors): fetch, unpack, hand to MapLibre.
  maplibregl.addProtocol('pawfiles', async (params, abort) => {
    const url = fromProtocolUrl(params.url);
    if (url === undefined) throw new Error(`bad tile url ${params.url}`);
    const data = await fetchTile(url, 0, 0, 0, abort.signal);
    return { data: data ?? new ArrayBuffer(0) };
  });
  protocolRegistered = true;
}

/** Mirror names come from a reviewed file, but the attribution is HTML: escape anyway. */
const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const USER_SOURCE_ID = 'pawpath-user';
const ROUTE_SOURCE_ID = 'pawpath-route';
const ROUTE_LINE_ID = 'pawpath-route-line';
const ROUTE_CASING_ID = 'pawpath-route-casing';
const ROUTE_GHOST_ID = 'pawpath-route-ghost';

/** The route being planned, as MapView draws and edits it. */
export interface RouteOverlay {
  readonly waypoints: readonly LngLat[];
  readonly segments: readonly RouteSegment[];
  readonly onAdd: (p: LngLat) => void;
  readonly onMove: (index: number, p: LngLat) => void;
  readonly onRemove: (index: number) => void;
  /** A via point dropped on the route line — dragged there, or tapped. */
  readonly onInsert: (p: LngLat) => void;
}

/** A numbered stop: big enough to grab with a thumb (44 px hit area). */
function waypointElement(label: string, isEnd: boolean): HTMLElement {
  const hit = document.createElement('div');
  hit.className = 'flex h-11 w-11 cursor-grab items-center justify-center';
  hit.setAttribute('role', 'button');
  hit.setAttribute('aria-label', `Stop ${label}: drag to move, tap to remove`);
  const dot = document.createElement('div');
  dot.className =
    'flex h-7 w-7 items-center justify-center rounded-full border-[3px] font-display text-sm font-semibold shadow-soft';
  dot.style.background = isEnd ? palette.ink : palette.cream;
  dot.style.borderColor = palette.ink;
  dot.style.color = isEnd ? palette.cream : palette.ink;
  dot.textContent = label;
  hit.append(dot);
  return hit;
}
// Ids and draw order do not depend on the filters, only the filter
// expressions do — so the id list can be computed once.
const { specs: BASE_SPECS, idsByLayer: IDS_BY_LAYER } = pawpathLayerSpecs([]);
const ALL_PAWPATH_IDS = BASE_SPECS.map((spec) => spec.id);

export interface Viewport {
  readonly centre: { lat: number; lng: number };
  readonly zoom: number;
}

export interface MapViewProps {
  readonly centre: { lat: number; lng: number };
  readonly zoom: number;
  /**
   * Where the PawPath tiles are: an absolute `.pmtiles` URL, or a per-tile
   * URL template (`…/{z}/{x}/{y}.pbf`, main server or a mirror). Undefined
   * until the manifest loads. A new value swaps the source in place.
   */
  readonly tilesUrl: string | undefined;
  /** Credit for a community mirror serving the tiles, shown in the attribution. */
  readonly tilesCredit?: string | undefined;
  readonly enabledLayers: readonly LayerKey[];
  /** Levels switched off in the filter sheet (dog=yes until opted in). */
  readonly disabledLevels: readonly FeatureLevel[];
  /** Live paw estimate per surface kind: recolours every path by its own surface. */
  readonly paws: PawsByExposure | undefined;
  /** Runtime water warnings; named bathing sites turn red. */
  readonly warnings: WaterWarnings;
  readonly userPosition: { lat: number; lng: number } | undefined;
  readonly onViewportChange: (viewport: Viewport) => void;
  readonly onDropPin: (position: { lat: number; lng: number }) => void;
  /** Route planner overlay; when present, taps edit the route instead of opening popups. */
  readonly route: RouteOverlay | undefined;
  /** Fit the camera to these bounds whenever `fitKey` changes. */
  /**
   * Camera moves: fit `bounds`, or with `lift` keep the zoom and centre the
   * first corner that fraction of the map height above the middle (so a
   * point stays visible above a bottom sheet).
   */
  readonly fit:
    | { readonly key: number; readonly bounds: [LngLat, LngLat]; readonly lift?: number; readonly zoom?: number }
    | undefined;
  /** The walker moved the map by hand (drag, pinch, wheel) — ends "follow me". */
  readonly onUserPan?: () => void;
  /**
   * Height of the attribution line in px, so floating controls can sit above
   * it: attribution must stay visible (licence requirement, CLAUDE.md §10).
   */
  readonly onAttributionHeight: (px: number) => void;
  /** The map could not start (no WebGL, or the GPU context was lost). */
  readonly onMapError: (message: string) => void;
  /**
   * While set, reports the map position under a screen point (fractions of
   * the map's width and height) on every move — the report crosshair.
   */
  readonly crosshair: { readonly x: number; readonly y: number } | undefined;
  readonly onCrosshairMove: (p: { lat: number; lng: number }) => void;
  /** Metres from the cross to the nearest mapped path line, if within `REPORT_ON_PATH_M`. */
  readonly onCrosshairPath?: (metres: number | undefined) => void;
  /** A place to point out ("Find nearby" result). */
  readonly highlight: LngLat | undefined;
  /** Points this walker added to OSM, marked until the weekly tiles have them. */
  readonly addedByYou?: readonly { readonly lat: number; readonly lng: number; readonly label: string }[];
  /** Tapped "Not there anymore?" in a bench, bin or tap popup. */
  readonly onReportGone: (gone: { kind: ReportKind; lat: number; lng: number; osmUrl: string | undefined }) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const isExposure = (v: unknown): v is Exposure => v === 'sun' || v === 'light' || v === 'medium' || v === 'dense';

/** Popup body built from DOM nodes and textContent only — OSM text is untrusted input. */
function popupContent(
  layer: LayerKey,
  properties: Record<string, unknown>,
  featureId: unknown,
  context: PopupContext,
  onReportGone: (() => void) | undefined,
): HTMLElement {
  const model = popupModel(layer, properties, featureId, context);
  const root = document.createElement('div');
  root.className = 'max-w-[240px]';

  const head = document.createElement('div');
  head.className = 'flex items-center gap-2';
  if (model.icon !== undefined) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '28');
    svg.setAttribute('height', '28');
    svg.setAttribute('class', 'shrink-0 rounded-full p-1');
    svg.setAttribute('style', `background:${model.icon.colour}`);
    const glyph: { stroke?: readonly string[]; fill?: readonly string[] } = GLYPHS[model.icon.glyph];
    for (const d of glyph.fill ?? []) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', palette.cream);
      svg.append(path);
    }
    for (const d of glyph.stroke ?? []) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', palette.cream);
      path.setAttribute('stroke-width', '2');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.append(path);
    }
    head.append(svg);
  }
  const title = document.createElement('div');
  title.className = 'font-display text-base leading-tight';
  title.textContent = model.title;
  head.append(title);
  root.append(head);

  const add = (text: string, className: string): void => {
    const line = document.createElement('div');
    line.className = className;
    line.textContent = text;
    root.append(line);
  };
  if (model.name !== undefined) add(model.name, 'mt-1 text-sm font-bold');
  for (const detail of model.details) add(detail, 'text-sm text-inkSoft');
  if (model.note !== undefined) add(model.note, 'mt-1 text-sm font-bold text-ink');
  if (model.sourceUrl !== undefined) {
    const link = document.createElement('a');
    link.href = model.sourceUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'mt-2 block text-sm font-bold text-ink underline';
    link.textContent = 'Today’s status at the official source';
    root.append(link);
  }
  if (model.osmUrl !== undefined) {
    const link = document.createElement('a');
    link.href = model.osmUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'mt-2 block text-xs text-inkSoft underline';
    link.textContent = 'Something wrong? Fix it on OpenStreetMap';
    root.append(link);
  }
  if (onReportGone !== undefined) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mt-2 block min-h-[44px] w-full rounded-full bg-creamDeep px-3 text-sm font-bold text-ink';
    button.textContent = 'Not there anymore? Report it';
    button.addEventListener('click', onReportGone);
    root.append(button);
  }
  return root;
}

export default function MapView({
  centre,
  zoom,
  tilesUrl,
  tilesCredit,
  enabledLayers,
  disabledLevels,
  paws,
  warnings,
  userPosition,
  onViewportChange,
  onDropPin,
  route,
  fit,
  onAttributionHeight,
  onMapError,
  onReportGone,
  onUserPan,
  crosshair,
  onCrosshairMove,
  onCrosshairPath,
  highlight,
  addedByYou,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const styleReady = useRef(false);
  // Latest props for handlers registered once.
  const latest = useRef({ tilesUrl, tilesCredit, enabledLayers, disabledLevels, paws, warnings, userPosition, onViewportChange, onDropPin, route, onReportGone, onUserPan });
  latest.current = { tilesUrl, tilesCredit, enabledLayers, disabledLevels, paws, warnings, userPosition, onViewportChange, onDropPin, route, onReportGone, onUserPan };
  const markers = useRef<maplibregl.Marker[]>([]);

  /** The tiles URL (and credit) the source was built from, to notice a switch. */
  const sourceKey = useRef<string | undefined>(undefined);
  /** Paths already given their shade state (reset when the source is replaced). */
  const shadeSeen = useRef(new Set<string | number>());

  /** Adds our source and layers if the style is ready and the URL known. Idempotent. */
  const syncPawpath = (map: MapLibreMap): void => {
    const url = latest.current.tilesUrl;
    if (!styleReady.current || url === undefined) return;
    const { specs } = pawpathLayerSpecs(latest.current.disabledLevels);
    const credit = latest.current.tilesCredit;
    const key = `${url}|${credit ?? ''}`;
    let before: string | undefined;
    if (map.getSource(PAWPATH_SOURCE_ID) !== undefined && sourceKey.current !== key) {
      // A new build, or another server (mirror ⇄ main): replace the source,
      // keeping our layers at the same place in the stack.
      const order = map.getStyle().layers.map((l) => l.id);
      const ours = new Set(specs.map((s) => s.id));
      const last = Math.max(...order.map((id, i) => (ours.has(id) ? i : -1)));
      before = order.slice(last + 1).find((id) => !ours.has(id));
      for (const spec of specs) if (map.getLayer(spec.id) !== undefined) map.removeLayer(spec.id);
      map.removeSource(PAWPATH_SOURCE_ID);
      shadeSeen.current.clear();
    }
    if (map.getSource(PAWPATH_SOURCE_ID) === undefined) {
      registerIcons(map);
      const attribution = [
        ...[SOURCE_ATTRIBUTION.osm, SOURCE_ATTRIBUTION.eea].map(
          (s) => `<a href="${s.url}" target="_blank" rel="noopener">${s.label}</a>`,
        ),
        ...(credit === undefined ? [] : [`Tiles hosted by ${escapeHtml(credit)}`]),
      ].join(' | ');
      map.addSource(
        PAWPATH_SOURCE_ID,
        isTileTemplate(url)
          ? { type: 'vector', tiles: [`pawfiles://${url}`], minzoom: 0, maxzoom: 14, attribution }
          : { type: 'vector', url: `pmtiles://${url}`, attribution },
      );
      for (const spec of specs) map.addLayer(spec, before);
      sourceKey.current = key;
    } else {
      // Level filters changed: swap the filter expressions in place.
      for (const spec of specs) {
        if ('filter' in spec && spec.filter !== undefined) map.setFilter(spec.id, spec.filter);
      }
    }
    // Every path coloured by the live paw band of its own surface.
    // Every path coloured by the live paw band of its own surface, under its
    // own shade (feature-state set by annotateSurfaceShade).
    const live = latest.current.paws;
    const bandsOf = (p: PawsByExposure[Exposure]) => ({
      asphalt: p.asphalt.band,
      concrete: p.concrete.band,
      sand: p.sand.band,
      gravel: p.gravel.band,
      grass: p.grass.band,
    });
    const paint = surfacePaint(
      live === undefined
        ? undefined
        : { sun: bandsOf(live.sun), light: bandsOf(live.light), medium: bandsOf(live.medium), dense: bandsOf(live.dense) },
    );
    for (const id of SURFACE_LAYER_IDS) {
      if (map.getLayer(id) === undefined) continue;
      map.setPaintProperty(id, 'line-color', paint['line-color']);
      map.setPaintProperty(id, 'line-width', paint['line-width']);
    }

    if (map.getLayer(WATER_ICON_LAYER_ID) !== undefined) {
      map.setLayoutProperty(WATER_ICON_LAYER_ID, 'icon-image', waterIcon([...latest.current.warnings.byId.keys()]));
    }

    const enabled = new Set(latest.current.enabledLayers);
    for (const [key, ids] of Object.entries(IDS_BY_LAYER)) {
      const visibility = isLayerKey(key) && enabled.has(key) ? 'visible' : 'none';
      for (const id of ids) map.setLayoutProperty(id, 'visibility', visibility);
    }
  };

  const syncUser = (map: MapLibreMap): void => {
    if (!styleReady.current) return;
    const position = latest.current.userPosition;
    const data: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features:
        position === undefined
          ? []
          : [
              {
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [position.lng, position.lat] },
                properties: {},
              },
            ],
    };
    const source = map.getSource(USER_SOURCE_ID) as GeoJSONSource | undefined;
    if (source !== undefined) {
      source.setData(data);
      return;
    }
    map.addSource(USER_SOURCE_ID, { type: 'geojson', data });
    map.addLayer({
      id: 'pawpath-user-halo',
      type: 'circle',
      source: USER_SOURCE_ID,
      paint: { 'circle-radius': 16, 'circle-color': palette.terracotta, 'circle-opacity': 0.18 },
    });
    map.addLayer({
      id: 'pawpath-user-dot',
      type: 'circle',
      source: USER_SOURCE_ID,
      paint: {
        'circle-radius': 7,
        'circle-color': palette.terracotta,
        'circle-stroke-width': 3,
        'circle-stroke-color': palette.cream,
      },
    });
  };

  /** Route line (coloured by live paw band) and its draggable stops. */
  const syncRoute = (map: MapLibreMap): void => {
    if (!styleReady.current) return;
    const overlay = latest.current.route;
    const data: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: (overlay?.segments ?? []).map((segment) => ({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: segment.coords.map((c) => [c[0], c[1]]) },
        properties: { band: segment.band ?? 'unknown', shaded: segment.shaded },
      })),
    };
    const source = map.getSource(ROUTE_SOURCE_ID) as GeoJSONSource | undefined;
    if (source !== undefined) source.setData(data);
    else {
      map.addSource(ROUTE_SOURCE_ID, { type: 'geojson', data });
      // Below the user dot, above everything of ours.
      const before = map.getLayer('pawpath-user-halo') === undefined ? undefined : 'pawpath-user-halo';
      map.addLayer(
        {
          id: ROUTE_CASING_ID,
          type: 'line',
          source: ROUTE_SOURCE_ID,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          // Shaded stretches get a green edge: shade reads at a glance, and
          // not by colour alone — the edge is also wider.
          paint: {
            'line-color': ['case', ['get', 'shaded'], palette.sageDeep, palette.ink],
            'line-width': [
              'interpolate',
              ['linear'],
              ['zoom'],
              12,
              ['case', ['get', 'shaded'], 8, 6],
              18,
              ['case', ['get', 'shaded'], 18, 14],
            ],
          },
        },
        before,
      );
      map.addLayer(
        {
          id: ROUTE_LINE_ID,
          type: 'line',
          source: ROUTE_SOURCE_ID,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': [
              'match',
              ['get', 'band'],
              'danger',
              pawRisk.high,
              'caution',
              pawRisk.mid,
              'fine',
              pawRisk.low,
              palette.cream,
            ],
            'line-width': ['interpolate', ['linear'], ['zoom'], 12, 3, 18, 8],
          },
        },
        before,
      );
      map.addSource(ROUTE_GHOST_ID, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: ROUTE_GHOST_ID,
        type: 'circle',
        source: ROUTE_GHOST_ID,
        paint: {
          'circle-radius': 9,
          'circle-color': palette.cream,
          'circle-stroke-width': 3,
          'circle-stroke-color': palette.ink,
        },
      });
    }

    for (const marker of markers.current) marker.remove();
    markers.current = [];
    const waypoints = overlay?.waypoints ?? [];
    waypoints.forEach((wp, index) => {
      const isEnd = index === 0 || index === waypoints.length - 1;
      const el = waypointElement(index === 0 ? 'S' : String(index + 1), isEnd);
      const marker = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([wp[0], wp[1]]).addTo(map);
      let dragged = false;
      marker.on('dragstart', () => {
        dragged = true;
      });
      marker.on('dragend', () => {
        const p = marker.getLngLat();
        latest.current.route?.onMove(index, [p.lng, p.lat]);
      });
      el.addEventListener('click', (event) => {
        event.stopPropagation();
        if (dragged) {
          dragged = false;
          return;
        }
        latest.current.route?.onRemove(index);
      });
      markers.current.push(marker);
    });
  };

  useEffect(() => {
    const container = containerRef.current;
    if (container === null || mapRef.current !== null) return;
    registerPmtiles();

    let map: MapLibreMap;
    try {
      map = new maplibregl.Map({
      container,
      // Placeholder until the real style loads, so the first paint is cream.
      style: {
        version: 8,
        sources: {},
        layers: [{ id: 'bg', type: 'background', paint: { 'background-color': palette.cream } }],
      },
      center: [centre.lng, centre.lat],
      zoom,
      minZoom: MAP_MIN_ZOOM,
      maxZoom: MAP_MAX_ZOOM,
      attributionControl: false,
      });
    } catch (cause) {
      // MapLibre throws synchronously when WebGL is unavailable.
      console.error('[map] could not start', cause);
      onMapError(
        'This browser could not start the map (WebGL is unavailable or switched off). Try another browser, or turn on hardware acceleration.',
      );
      return;
    }
    mapRef.current = map;
    map.on('webglcontextlost', () => onMapError('The map lost its graphics context. Reload the page to continue.'));
    if (import.meta.env.DEV) {
      // Dev-only handle for diagnostics and the headless verification script.
      (window as unknown as { __pawpathMap?: MapLibreMap }).__pawpathMap = map;
    }

    map.setStyle(MAP_STYLE_URL, MAP_RECOLOUR_BASEMAP ? { transformStyle: warmBasemap } : {});

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.addControl(
      new maplibregl.AttributionControl({
        compact: false,
        // Licence requirement (CLAUDE.md §10). The basemap style credits its
        // provider, our vector source credits OSM; this adds only an explicit
        // override for a style that credits nothing.
        // Open-Meteo is CC BY 4.0 and its data shows on the collapsed card too,
        // so its credit lives here, always visible — not only inside the card.
        customAttribution: [
          '<a href="https://open-meteo.com/" target="_blank" rel="noopener">Weather: Open-Meteo</a>',
          ...(MAP_ATTRIBUTION === undefined ? [] : [MAP_ATTRIBUTION]),
        ],
      }),
      'bottom-right',
    );

    // Keep floating controls above the attribution line, whatever its height.
    const attribution = container.querySelector('.maplibregl-ctrl-bottom-right');
    const observer =
      attribution === null || typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => onAttributionHeight(attribution.getBoundingClientRect().height));
    if (attribution !== null) observer?.observe(attribution);

    map.on('style.load', () => {
      // The placeholder style also fires this; only the real one counts.
      if (map.getStyle().layers.some((layer) => layer.id === 'bg')) return;
      styleReady.current = true;
      syncPawpath(map);
      syncUser(map);
      syncRoute(map);
    });

    // Shade per path for the paw colours: annotate newly loaded paths once the
    // map settles, only while paths are shown (they draw from z15).
    map.on('idle', () => {
      const id = SURFACE_LAYER_IDS[0];
      if (!styleReady.current || map.getLayer(id) === undefined) return;
      if (map.getLayoutProperty(id, 'visibility') !== 'visible' || map.getZoom() < LAYER_MIN_ZOOM.surface) return;
      annotateSurfaceShade(map, shadeSeen.current);
    });

    const emitViewport = (): void => {
      const c = map.getCenter();
      latest.current.onViewportChange({ centre: { lat: c.lat, lng: c.lng }, zoom: map.getZoom() });
    };
    map.on('load', emitViewport);
    map.on('moveend', emitViewport);

    // Dragging the route line drops a via point where it is released; a tap
    // on the line does the same. The click that follows must not add a stop.
    let suppressClick = false;
    let lineDrag: { moved: boolean } | undefined;
    const setGhost = (p: maplibregl.LngLat | undefined): void => {
      (map.getSource(ROUTE_GHOST_ID) as GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features:
          p === undefined ? [] : [{ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: {} }],
      });
    };
    const startLineDrag = (event: maplibregl.MapMouseEvent | maplibregl.MapTouchEvent): void => {
      if (latest.current.route === undefined) return;
      if ('points' in event && event.points.length !== 1) return;
      event.preventDefault(); // no panning while dragging the line
      lineDrag = { moved: false };
      setGhost(event.lngLat);
      // Released outside the map: the map never sees it. Cancel the drag.
      const release = event.type === 'touchstart' ? 'touchend' : 'mouseup';
      window.addEventListener(
        release,
        () => {
          if (lineDrag === undefined) return;
          lineDrag = undefined;
          setGhost(undefined);
        },
        { once: true },
      );
    };
    const moveLineDrag = (event: maplibregl.MapMouseEvent | maplibregl.MapTouchEvent): void => {
      if (lineDrag === undefined) return;
      lineDrag.moved = true;
      setGhost(event.lngLat);
    };
    const endLineDrag = (event: maplibregl.MapMouseEvent | maplibregl.MapTouchEvent): void => {
      if (lineDrag === undefined) return;
      lineDrag = undefined;
      setGhost(undefined);
      suppressClick = true;
      setTimeout(() => {
        suppressClick = false;
      }, 400);
      latest.current.route?.onInsert([event.lngLat.lng, event.lngLat.lat]);
    };
    map.on('mousedown', ROUTE_LINE_ID, startLineDrag);
    map.on('touchstart', ROUTE_LINE_ID, startLineDrag);
    map.on('mousemove', moveLineDrag);
    map.on('touchmove', moveLineDrag);
    map.on('mouseup', endLineDrag);
    map.on('touchend', endLineDrag);

    map.on('click', (event) => {
      if (!styleReady.current) return;
      if (latest.current.route !== undefined) {
        if (!suppressClick) latest.current.route.onAdd([event.lngLat.lng, event.lngLat.lat]);
        return;
      }
      const layers = ALL_PAWPATH_IDS.filter((id) => map.getLayer(id) !== undefined);
      const [hit] = map.queryRenderedFeatures(event.point, { layers });
      const layer = hit?.sourceLayer;
      if (hit === undefined || layer === undefined || !isLayerKey(layer)) return;
      const level = hit.properties['level'];
      const kind = reportKindFor(layer, typeof level === 'string' && isFeatureLevel(level) ? level : undefined);
      const at =
        hit.geometry.type === 'Point'
          ? { lng: hit.geometry.coordinates[0] as number, lat: hit.geometry.coordinates[1] as number }
          : { lng: event.lngLat.lng, lat: event.lngLat.lat };
      const popup = new maplibregl.Popup({ closeButton: false, maxWidth: '260px' });
      popup
        .setLngLat(event.lngLat)
        .setDOMContent(
          popupContent(
            layer,
            hit.properties,
            hit.id,
            {
              ...(latest.current.paws === undefined ? {} : { paws: latest.current.paws }),
              ...(isExposure(hit.state['shade']) ? { shade: hit.state['shade'] } : {}),
              warnings: latest.current.warnings,
            },
            kind === undefined
              ? undefined
              : () => {
                  popup.remove();
                  latest.current.onReportGone({ kind, ...at, osmUrl: osmUrlFor(hit.id) });
                },
          ),
        )
        .addTo(map);
    });

    map.on('contextmenu', (event) => {
      if (latest.current.route !== undefined) return;
      latest.current.onDropPin({ lat: event.lngLat.lat, lng: event.lngLat.lng });
    });

    // Long-press equivalent for touch, where there is no right-click.
    let longPress: ReturnType<typeof setTimeout> | undefined;
    const clearLongPress = (): void => {
      if (longPress !== undefined) clearTimeout(longPress);
      longPress = undefined;
    };
    map.on('touchstart', (event) => {
      clearLongPress();
      if (latest.current.route !== undefined) return;
      const { lngLat } = event;
      longPress = setTimeout(() => {
        latest.current.onDropPin({ lat: lngLat.lat, lng: lngLat.lng });
      }, 600);
    });
    map.on('touchend', clearLongPress);
    map.on('touchmove', clearLongPress);
    map.on('movestart', (event: { originalEvent?: unknown }) => {
      clearLongPress();
      // Only a move with an input event behind it is the walker's own.
      if (event.originalEvent !== undefined) latest.current.onUserPan?.();
    });

    return () => {
      observer?.disconnect();
      clearLongPress();
      for (const marker of markers.current) marker.remove();
      markers.current = [];
      map.remove();
      mapRef.current = null;
      styleReady.current = false;
    };
    // Mount once: centre/zoom are the initial camera; later changes go below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    mapRef.current?.easeTo({ center: [centre.lng, centre.lat], zoom, duration: 600 });
  }, [centre.lat, centre.lng, zoom]);

  useEffect(() => {
    const map = mapRef.current;
    if (map !== null) syncPawpath(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tilesUrl, tilesCredit, enabledLayers, disabledLevels, paws, warnings]);

  useEffect(() => {
    const map = mapRef.current;
    if (map !== null) syncUser(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userPosition]);

  useEffect(() => {
    const map = mapRef.current;
    if (map !== null) syncRoute(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route?.waypoints, route?.segments, route === undefined]);

  // "Find nearby" result: a pulsing ring on the place.
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || highlight === undefined) return;
    const el = document.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    el.className = 'pointer-events-none relative h-12 w-12';
    const ping = document.createElement('span');
    ping.className = 'absolute inset-0 animate-ping rounded-full bg-terracotta opacity-40';
    const ring = document.createElement('span');
    ring.className = 'absolute inset-2 rounded-full border-4 border-terracotta bg-cream/40';
    el.append(ping, ring);
    const marker = new maplibregl.Marker({ element: el }).setLngLat([highlight[0], highlight[1]]).addTo(map);
    return () => {
      marker.remove();
    };
  }, [highlight?.[0], highlight?.[1]]); // eslint-disable-line react-hooks/exhaustive-deps

  // Points added by this walker: a small labelled pin, until the next build.
  const addedKey = (addedByYou ?? []).map((p) => `${p.lat},${p.lng}`).join(';');
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || addedByYou === undefined || addedByYou.length === 0) return;
    const markers = addedByYou.map((p) => {
      const el = document.createElement('div');
      el.className =
        'pointer-events-none flex items-center gap-1 rounded-full bg-cream/95 px-2 py-0.5 text-xs font-bold text-ink shadow-soft ring-2 ring-sageDeep';
      el.textContent = `＋ ${p.label} (added by you)`;
      return new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map);
    });
    return () => {
      for (const m of markers) m.remove();
    };
  }, [addedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Report crosshair: where on the map the fixed screen point is.
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || crosshair === undefined) return;
    const at = (): maplibregl.LngLat => {
      const canvas = map.getCanvas();
      return map.unproject([canvas.clientWidth * crosshair.x, canvas.clientHeight * crosshair.y]);
    };
    const emit = (): void => {
      const p = at();
      onCrosshairMove({ lat: p.lat, lng: p.lng });
    };
    // Once the map settles: is the cross on top of a mapped path line? The
    // `walk` layer holds every walkable way, so it is the path network itself.
    const checkPath = (): void => {
      if (onCrosshairPath === undefined) return;
      const p = at();
      let lines: LngLat[][] = [];
      try {
        lines = map
          .querySourceFeatures(PAWPATH_SOURCE_ID, { sourceLayer: 'walk' })
          .flatMap((f) =>
            f.geometry.type === 'LineString'
              ? [f.geometry.coordinates]
              : f.geometry.type === 'MultiLineString'
                ? f.geometry.coordinates
                : [],
          )
          .map((line) => line.map((c): LngLat => [c[0] ?? 0, c[1] ?? 0]));
      } catch {
        lines = []; // source not there yet
      }
      onCrosshairPath(nearestLineM([p.lng, p.lat], lines, REPORT_ON_PATH_M));
    };
    emit();
    checkPath();
    map.on('move', emit);
    map.on('moveend', checkPath);
    map.on('idle', checkPath);
    return () => {
      map.off('move', emit);
      map.off('moveend', checkPath);
      map.off('idle', checkPath);
      onCrosshairPath?.(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crosshair?.x, crosshair?.y]);

  useEffect(() => {
    if (fit === undefined) return;
    const map = mapRef.current;
    if (fit.lift !== undefined && map !== null) {
      map.easeTo({
        center: fit.bounds[0] as [number, number],
        offset: [0, -map.getCanvas().clientHeight * fit.lift],
        ...(fit.zoom === undefined ? {} : { zoom: fit.zoom }),
        duration: 400,
      });
      return;
    }
    map?.fitBounds([fit.bounds[0] as [number, number], fit.bounds[1] as [number, number]], {
      padding: { top: 140, bottom: 260, left: 40, right: 60 },
      maxZoom: 16,
      duration: 600,
    });
  }, [fit?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={containerRef} className="h-full w-full" data-testid="map-canvas" />;
}
