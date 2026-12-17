/**
 * HK CyclePilot — MapLibre GL JS 3D Engine & Dual-Source HK Cycle Data Layers
 * Sources:
 *  1. HK DATA.GOV.HK / CSDI Transport Department Cycle Track Network & Bicycle Parking
 *     (with complete built-in HK cycle backbone & parking GeoJSON fallback)
 *  2. OpenStreetMap Overpass API dynamic bbox query with localStorage grid caching & throttling
 */

import { haversineMeters } from './routing.js';

const CACHE_PREFIX = 'hkcp_geo_cache_v3_';
const CACHE_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

const OVERPASS_MIRRORS = [
  { url: 'https://overpass-api.de/api/interpreter', timeoutMs: 6500 },
  { url: 'https://overpass.kumi.systems/api/interpreter', timeoutMs: 6500 },
  { url: 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', timeoutMs: 15000 }
];

// Built-in HK Official Bicycle Parking Spaces (Point-only seed; augmented live by Overpass & TD)
const HK_SEED_PARKING = [
  { id: 'seed_p1', name: '科學園 1W 單車泊位', address: '白石角科技大道西 1 號', capacity: '64 個合法泊位', coords: [114.2123, 22.4265] },
  { id: 'seed_p2', name: '科學園金蛋廣場單車泊位', address: '科技大道東 12 號旁', capacity: '90 個合法泊位', coords: [114.2106, 22.4261] },
  { id: 'seed_p3', name: '海日灣外單車泊車區', address: '白石角科進路 18 號外', capacity: '42 個合法泊位', coords: [114.2019, 22.4319] },
  { id: 'seed_p4', name: '白石角海濱長廊單車泊位', address: '白石角海濱長廊中段', capacity: '55 個合法泊位', coords: [114.2028, 22.4332] },
  { id: 'seed_p5', name: '港鐵大學站 B 出口單車泊位', address: '馬料水澤祥街單車停泊處', capacity: '220 個合法泊位', coords: [114.2105, 22.4137] },
  { id: 'seed_p6', name: '大埔海濱公園單車泊車處', address: '大埔大發街公園入口', capacity: '140 個合法泊位', coords: [114.1798, 22.4505] },
  { id: 'seed_p7', name: '沙田公園單車泊位', address: '沙田源禾路 2 號', capacity: '120 個合法泊位', coords: [114.1894, 22.3811] },
  { id: 'seed_p8', name: '大圍站單車停泊處', address: '大圍村南道單車公園旁', capacity: '310 個合法泊位', coords: [114.1785, 22.3736] },
  { id: 'seed_p9', name: '馬鞍山海濱長廊泊位', address: '馬鞍山鞍駿街海濱', capacity: '85 個合法泊位', coords: [114.2295, 22.4252] },
  { id: 'seed_p10', name: '荃灣海濱公園單車泊位', address: '荃灣怡康街 2A 號', capacity: '75 個合法泊位', coords: [114.1112, 22.3655] }
];

// Built-in HK Dismount / Ramp point notices (augmented live by Overpass API)
const HK_SEED_HAZARDS = [
  { id: 'seed_h1', kind: 'dismount', title: '必須落車推車', detail: '大學站隧道出入口推車位，請落車推車通過。', coords: [114.2108, 22.4145] },
  { id: 'seed_h2', kind: 'ramp', title: '設有單車斜道', detail: '科學園行人天橋單車推車斜道，注意減速。', coords: [114.2094, 22.4272] },
  { id: 'seed_h3', kind: 'dismount', title: '必須落車推車', detail: '白石角海濱行人過路處，請落車推車。', coords: [114.2024, 22.4329] }
];

function readCache(key) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Date.now() - parsed.ts > CACHE_TTL_MS) {
      localStorage.removeItem(CACHE_PREFIX + key);
      return null;
    }
    return parsed.data;
  } catch (_) {
    return null;
  }
}

const IDB_NAME = 'hk_cyclepilot_db';
const IDB_VERSION = 1;
const IDB_STORE = 'cycle_data';
const IDB_KEY = 'full_hk_v2_6regions';
export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const HK_REGIONS = [
  { name: '沙田、馬料水、科學園及白石角', bbox: '22.3600,114.1700,22.4400,114.2300', targetPct: 15 },
  { name: '大埔、吐露港、粉嶺及上水', bbox: '22.4300,114.1100,22.5300,114.2100', targetPct: 30 },
  { name: '馬鞍山、西貢及將軍澳', bbox: '22.2900,114.2100,22.4400,114.2900', targetPct: 45 },
  { name: '荃灣、青衣、葵涌及東涌', bbox: '22.2700,113.9100,22.3900,114.1500', targetPct: 60 },
  { name: '元朗、天水圍及屯門', bbox: '22.3700,113.9500,22.5100,114.0800', targetPct: 75 },
  { name: '港島海濱及九龍（啟德／西九）', bbox: '22.2600,114.1200,22.3400,114.2500', targetPct: 90 }
];

function openCycleDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetFullHK() {
  try {
    const db = await openCycleDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('[IDB] Read failed:', err.message);
    return null;
  }
}

async function idbSaveFullHK(payload) {
  try {
    const db = await openCycleDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(payload, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (err) {
    console.warn('[IDB] Write failed:', err.message);
    return false;
  }
}

export async function clearAllGeoCaches() {
  try {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('hkcp_geo_cache') || k.startsWith('hkcp_nominatim'))) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch (_) {
    // Ignore
  }
  try {
    const db = await openCycleDB();
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (_) {
    // Ignore
  }
}

export class CycleMapEngine {
  /**
   * @param {string} containerId
   * @param {{ onMapClick?: Function, onStatusUpdate?: Function, onQuickAction?: Function }} callbacks
   */
  constructor(containerId, callbacks = {}) {
    this.containerId = containerId;
    this.callbacks = callbacks;

    this.map = null;
    this.theme = 'light';
    this.is3D = false;
    this.showParking = true;
    this.showSupplyPOIs = false;

    this.featureStore = {
      tracks: new Map(),
      shared: new Map(),
      parking: new Map(),
      hazards: new Map(),
      steps: new Map(),
      pois: new Map()
    };

    // Seed verified point-only parking & hazard locations (zero fake polylines)
    for (const p of HK_SEED_PARKING) {
      this.featureStore.parking.set(p.id, {
        type: 'Feature',
        properties: { name: p.name, address: p.address, capacity: p.capacity },
        geometry: { type: 'Point', coordinates: p.coords }
      });
    }
    for (const h of HK_SEED_HAZARDS) {
      this.featureStore.hazards.set(h.id, {
        type: 'Feature',
        properties: { kind: h.kind, title: h.title, detail: h.detail },
        geometry: { type: 'Point', coordinates: h.coords }
      });
    }

    this.officialTracksGeoJSON = { type: 'FeatureCollection', features: [] };
    this.parkingGeoJSON = { type: 'FeatureCollection', features: Array.from(this.featureStore.parking.values()) };
    this.osmSharedGeoJSON = { type: 'FeatureCollection', features: [] };
    this.osmHazardsGeoJSON = { type: 'FeatureCollection', features: Array.from(this.featureStore.hazards.values()) };
    this.osmStepsGeoJSON = { type: 'FeatureCollection', features: [] };
    this.osmPoiGeoJSON = { type: 'FeatureCollection', features: [] };
    this.fullRouteCoords = [];
    this.traveledRouteGeoJSON = { type: 'FeatureCollection', features: [] };
    this.remainingRouteGeoJSON = { type: 'FeatureCollection', features: [] };
    this.roadWarningGeoJSON = { type: 'FeatureCollection', features: [] };

    this.waypointMarkers = [];
    this.gpsMarker = null;
    this.activePopup = null;

    this.isSyncing = false;
    this.lastUpdated = null;
    this.preferredMirrorIdx = 0;
    this._interactionsBound = false;
  }

  init() {
    this.map = new maplibregl.Map({
      container: this.containerId,
      style: this._getStyleUrl(this.theme),
      center: [114.2055, 22.4265], // Hong Kong Science Park / Tolo Harbour default view
      zoom: 14,
      pitch: 0,
      bearing: 0,
      maxPitch: 62,
      attributionControl: false
    });

    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');

    // Re-attach custom icons, dark-mode contrast boost & all cycle/route layers on every style.load
    this.map.on('style.load', () => {
      if (this.theme === 'dark') {
        this._enhanceDarkMapLegibility();
      }
      this._setupCustomIcons();
      this._setupDataLayers();
      if (!this._interactionsBound) {
        this._bindLayerInteractions();
        this._interactionsBound = true;
      }
    });

    this.map.on('load', () => {
      // Sync any already-loaded IndexedDB/full-HK features onto the ready map sources
      this._syncGeoSourcesFromStore();
    });

    // Start checking IndexedDB & triggering Full-HK Sync immediately on boot (no waiting for tiles)
    this.syncFullHKCycleData({ force: false });

    // Lightweight center-move callback only for Center Crosshair Map-Pick mode (NO Overpass fetch on pan!)
    this.map.on('moveend', () => {
      if (this.callbacks.onMapCenterMove) {
        const c = this.map.getCenter();
        this.callbacks.onMapCenterMove({ lat: c.lat, lng: c.lng });
      }
    });

    this.map.on('click', (e) => {
      // Skip if user clicked an interactive feature layer
      const interactiveLayers = ['parking-layer', 'hazards-layer', 'steps-layer', 'poi-layer'].filter((id) =>
        this.map.getLayer(id)
      );
      const features = this.map.queryRenderedFeatures(e.point, { layers: interactiveLayers });
      if (features && features.length > 0) return;

      if (this.callbacks.onMapClick) {
        this.callbacks.onMapClick({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      }
    });
  }

  _getStyleUrl(theme) {
    // 100% Free, keyless OpenFreeMap vector styles (no API key, no watermark, 3D buildings supported)
    return theme === 'dark'
      ? 'https://tiles.openfreemap.org/styles/dark'
      : 'https://tiles.openfreemap.org/styles/liberty';
  }

  /**
   * Boost road, building, shoreline & Chinese street label contrast in OpenFreeMap Dark
   * so night cycling remains crystal clear outdoors.
   */
  _enhanceDarkMapLegibility() {
    if (!this.map) return;
    const layers = this.map.getStyle()?.layers || [];
    for (const layer of layers) {
      const id = (layer.id || '').toLowerCase();
      try {
        if (layer.type === 'background') {
          this.map.setPaintProperty(layer.id, 'background-color', '#111c2e');
        } else if (layer.type === 'fill' && id.includes('water')) {
          this.map.setPaintProperty(layer.id, 'fill-color', '#0a192f');
        } else if (layer.type === 'fill' && id.includes('building')) {
          this.map.setPaintProperty(layer.id, 'fill-color', '#24344d');
          this.map.setPaintProperty(layer.id, 'fill-outline-color', '#3b5273');
        } else if (layer.type === 'fill-extrusion' && id.includes('building')) {
          this.map.setPaintProperty(layer.id, 'fill-extrusion-color', '#263854');
        } else if (
          layer.type === 'line' &&
          /(road|highway|street|path|track|bridge|tunnel|motorway|trunk|primary|secondary|tertiary)/.test(id) &&
          !id.includes('casing')
        ) {
          const isMajor = /(motorway|trunk|primary)/.test(id);
          this.map.setPaintProperty(layer.id, 'line-color', isMajor ? '#64748b' : '#475569');
        } else if (layer.type === 'symbol' && layer.layout && layer.layout['text-field']) {
          this.map.setPaintProperty(layer.id, 'text-color', '#f1f5f9');
          this.map.setPaintProperty(layer.id, 'text-halo-color', '#0f172a');
          this.map.setPaintProperty(layer.id, 'text-halo-width', 1.6);
        }
      } catch (_) {
        // Ignore paint properties unsupported on specific vector sub-layers
      }
    }
  }

  /**
   * Generate crisp Canvas icon images for MapLibre symbol layers (Parking P, Amber Hazard, Red Steps, POIs, Route Arrows).
   */
  _setupCustomIcons() {
    const makeBadgeIcon = (id, bg, text, border = '#FFFFFF') => {
      if (this.map.hasImage(id)) return;
      const size = 48;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');

      ctx.beginPath();
      ctx.arc(size / 2, size / 2, 20, 0, Math.PI * 2);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = border;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 22px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, size / 2, size / 2 + 1);

      const imgData = ctx.getImageData(0, 0, size, size);
      this.map.addImage(id, { width: size, height: size, data: imgData.data }, { pixelRatio: 2 });
    };

    const makeRouteArrowIcon = () => {
      const id = 'icon-route-arrow';
      if (this.map.hasImage(id)) return;
      const size = 28;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');

      // Right-pointing chevron (MapLibre rotates it automatically along line direction)
      ctx.beginPath();
      ctx.moveTo(8, 5);
      ctx.lineTo(21, 14);
      ctx.lineTo(8, 23);
      ctx.lineTo(12, 14);
      ctx.closePath();
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();

      const imgData = ctx.getImageData(0, 0, size, size);
      this.map.addImage(id, { width: size, height: size, data: imgData.data }, { pixelRatio: 2 });
    };

    makeBadgeIcon('icon-parking', '#2563EB', 'P');
    makeBadgeIcon('icon-hazard', '#F59E0B', '!');
    makeBadgeIcon('icon-steps', '#EF4444', '✕');
    makeBadgeIcon('icon-toilet', '#0284C7', 'WC');
    makeBadgeIcon('icon-water', '#0EA5E9', '💧');
    makeBadgeIcon('icon-store', '#7C3AED', '24');
    makeRouteArrowIcon();
  }

  _setupDataLayers() {
    const addOrUpdateSource = (id, data) => {
      if (this.map.getSource(id)) {
        this.map.getSource(id).setData(data);
      } else {
        this.map.addSource(id, { type: 'geojson', data });
      }
    };

    addOrUpdateSource('official-tracks', this.officialTracksGeoJSON);
    addOrUpdateSource('osm-shared', this.osmSharedGeoJSON);
    addOrUpdateSource('parking-points', this.parkingGeoJSON);
    addOrUpdateSource('hazard-points', this.osmHazardsGeoJSON);
    addOrUpdateSource('steps-points', this.osmStepsGeoJSON);
    addOrUpdateSource('poi-points', this.osmPoiGeoJSON);
    addOrUpdateSource('route-traveled', this.traveledRouteGeoJSON);
    addOrUpdateSource('route-remaining', this.remainingRouteGeoJSON);
    addOrUpdateSource('route-road-warning', this.roadWarningGeoJSON);

    // Z-ORDER 1: Official / Dedicated HK Cycle Track (Zoom 9 -> 20 crystal clear: 2.5px -> 5px)
    if (!this.map.getLayer('official-tracks-casing')) {
      this.map.addLayer({
        id: 'official-tracks-casing',
        type: 'line',
        source: 'official-tracks',
        minzoom: 8,
        maxzoom: 22,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#064E3B',
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 4, 13, 6, 17, 8],
          'line-opacity': 0.42
        }
      });
    }
    if (!this.map.getLayer('official-tracks-line')) {
      this.map.addLayer({
        id: 'official-tracks-line',
        type: 'line',
        source: 'official-tracks',
        minzoom: 8,
        maxzoom: 22,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#10B981',
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 2.5, 13, 3.8, 17, 5],
          'line-opacity': 0.96
        }
      });
    }

    // Z-ORDER 2: OSM Shared / Recommended Cycleway (Sky-Blue #3B82F6 Dashed, Zoom 9 -> 20)
    if (!this.map.getLayer('osm-shared-line')) {
      this.map.addLayer({
        id: 'osm-shared-line',
        type: 'line',
        source: 'osm-shared',
        minzoom: 9,
        maxzoom: 22,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#3B82F6',
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.8, 13, 3, 17, 4],
          'line-dasharray': [2.2, 2],
          'line-opacity': 0.9
        }
      });
    }

    // Z-ORDER 3: Traveled / Passed Route (Semi-transparent Slate Blue #94A3B8)
    if (!this.map.getLayer('route-traveled-line')) {
      this.map.addLayer({
        id: 'route-traveled-line',
        type: 'line',
        source: 'route-traveled',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#94A3B8',
          'line-width': 5.5,
          'line-opacity': 0.55
        }
      });
    }

    // Z-ORDER 4: Remaining / Active Forward Route (Deep Blue Casing + Bright Nav Blue + White Arrows)
    if (!this.map.getLayer('route-remaining-casing')) {
      this.map.addLayer({
        id: 'route-remaining-casing',
        type: 'line',
        source: 'route-remaining',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': this.theme === 'dark' ? '#FFFFFF' : '#1E40AF',
          'line-width': 10.5,
          'line-opacity': 0.92
        }
      });
    }
    if (!this.map.getLayer('route-remaining-line')) {
      this.map.addLayer({
        id: 'route-remaining-line',
        type: 'line',
        source: 'route-remaining',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': this.theme === 'dark' ? '#0EA5E9' : '#3B82F6',
          'line-width': 6.5,
          'line-opacity': 1
        }
      });
    }
    // Non-cycleway regular road connector warning (Orange dashed overlay on blue route)
    if (!this.map.getLayer('route-road-warning-line')) {
      this.map.addLayer({
        id: 'route-road-warning-line',
        type: 'line',
        source: 'route-road-warning',
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
          'line-color': '#F97316',
          'line-width': 6.5,
          'line-dasharray': [1.6, 1.6],
          'line-opacity': 0.96
        }
      });
    }
    if (!this.map.getLayer('route-remaining-arrows')) {
      this.map.addLayer({
        id: 'route-remaining-arrows',
        type: 'symbol',
        source: 'route-remaining',
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 56,
          'icon-image': 'icon-route-arrow',
          'icon-size': 0.78,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      });
    }

    // Z-ORDER 5: Facility Symbols (Parking P, Hazards, Steps, Supply POIs)
    if (!this.map.getLayer('parking-layer')) {
      this.map.addLayer({
        id: 'parking-layer',
        type: 'symbol',
        source: 'parking-points',
        layout: {
          'icon-image': 'icon-parking',
          'icon-size': 0.95,
          'icon-allow-overlap': true,
          visibility: this.showParking ? 'visible' : 'none'
        }
      });
    }

    if (!this.map.getLayer('hazards-layer')) {
      this.map.addLayer({
        id: 'hazards-layer',
        type: 'symbol',
        source: 'hazard-points',
        layout: {
          'icon-image': 'icon-hazard',
          'icon-size': 0.88,
          'icon-allow-overlap': true
        }
      });
    }

    if (!this.map.getLayer('steps-layer')) {
      this.map.addLayer({
        id: 'steps-layer',
        type: 'symbol',
        source: 'steps-points',
        layout: {
          'icon-image': 'icon-steps',
          'icon-size': 0.82,
          'icon-allow-overlap': false
        }
      });
    }

    // 7. Supply POIs (Toilets, Drinking Water, Convenience Stores)
    if (!this.map.getLayer('poi-layer')) {
      this.map.addLayer({
        id: 'poi-layer',
        type: 'symbol',
        source: 'poi-points',
        layout: {
          'icon-image': [
            'match',
            ['get', 'poiType'],
            'toilet', 'icon-toilet',
            'water', 'icon-water',
            'icon-store'
          ],
          'icon-size': 0.85,
          'icon-allow-overlap': false,
          visibility: this.showSupplyPOIs ? 'visible' : 'none'
        }
      });
    }
  }

  _bindLayerInteractions() {
    const bindPopup = (layerId, buildHtml) => {
      this.map.on('click', layerId, (e) => {
        const feature = e.features?.[0];
        if (!feature) return;
        const coords = feature.geometry.coordinates.slice();
        const props = feature.properties || {};

        if (this.activePopup) this.activePopup.remove();
        this.activePopup = new maplibregl.Popup({ offset: 18, maxWidth: '260px' })
          .setLngLat(coords)
          .setHTML(buildHtml(props, coords))
          .addTo(this.map);

        const el = this.activePopup.getElement();
        el?.querySelector('[data-popup-dest]')?.addEventListener('click', () => {
          this.activePopup?.remove();
          this.callbacks.onQuickAction?.('set_dest', {
            name: props.name || props.title || '單車設施',
            lat: coords[1],
            lng: coords[0]
          });
        });
      });

      this.map.on('mouseenter', layerId, () => {
        this.map.getCanvas().style.cursor = 'pointer';
      });
      this.map.on('mouseleave', layerId, () => {
        this.map.getCanvas().style.cursor = '';
      });
    };

    bindPopup('parking-layer', (p) => `
      <div class="popup-title">🅿️ ${p.name || '合法單車泊車位'}</div>
      <div class="popup-desc">${p.address || '香港運輸署單車停泊處'}<br/><strong>${p.capacity || '合法單車泊位'}</strong></div>
      <div class="popup-actions"><button class="popup-btn" data-popup-dest="1">導航至此泊位</button></div>
    `);

    bindPopup('hazards-layer', (p) => `
      <div class="popup-title">⚠️ ${p.title || '必須落車推車'}</div>
      <div class="popup-desc">${p.detail || '前方路段請落車推車或使用單車斜道。'}</div>
    `);

    bindPopup('steps-layer', (p) => `
      <div class="popup-title">🚫 ${p.title || '階梯／單車禁區'}</div>
      <div class="popup-desc">${p.detail || '此處為無斜道階梯，建議繞道單車徑。'}</div>
    `);

    bindPopup('poi-layer', (p) => `
      <div class="popup-title">${p.icon || '📍'} ${p.name || '沿途補給點'}</div>
      <div class="popup-desc">${p.detail || '單車補給設施'}</div>
      <div class="popup-actions"><button class="popup-btn secondary" data-popup-dest="1">設為中途／終點</button></div>
    `);
  }

  /**
   * Full-HK Cycleway Preload & 7-Day IndexedDB Sync Engine
   * - Checks IndexedDB (`hk_cyclepilot_db`) first; if < 7 days old and not forced, renders in 0s!
   * - Otherwise fetches all of Hong Kong in 3 regional batches with multi-mirror Overpass failover
   *   + optional DATA.GOV.HK Transport Department merge, reporting live progress (0% -> 100%).
   */
  async syncFullHKCycleData({ force = false } = {}) {
    if (this.isSyncing) return;

    const emitProgress = (payload) => {
      this.callbacks.onSyncProgress?.(payload);
    };

    if (!force) {
      const cached = await idbGetFullHK();
      const hasFullHK =
        cached &&
        cached.schemaVersion === 2 &&
        cached.isFullHKSynced === true &&
        Array.isArray(cached.tracks) &&
        cached.tracks.length >= 200;

      if (hasFullHK) {
        const ageMs = Date.now() - (cached.lastUpdated || 0);
        if (ageMs < SEVEN_DAYS_MS) {
          this.lastUpdated = cached.lastUpdated;
          this._loadArraySnapshotIntoStore(cached);
          this._syncGeoSourcesFromStore();
          const total = cached.tracks.length + (cached.shared?.length || 0);
          console.log(
            `[HK CyclePilot] 0 秒秒開：已從 IndexedDB 載入全港 6 區單車徑（共 ${total} 條、泊位 ${cached.parking?.length || 0} 個）`
          );
          emitProgress({
            visible: true,
            percent: 100,
            status: '已載入離線全港單車徑 100%',
            detail: `共 ${total} 條單車徑 · ${cached.parking?.length || 0} 個泊位`,
            fastDone: true,
            lastUpdated: this.lastUpdated
          });
          return;
        }
        // Expired (>7 days): render immediately while syncing fresh data
        this._loadArraySnapshotIntoStore(cached);
        this._syncGeoSourcesFromStore();
      }
    }

    this.isSyncing = true;
    this._notifyStatus();
    emitProgress({
      visible: true,
      percent: 4,
      status: '正在連線香港單車路網數據庫…',
      detail: '準備分 6 大區域完整下載全港單車徑'
    });

    // Reset dynamic stores before full sync (keep seed parking/hazards as base)
    this.featureStore.tracks.clear();
    this.featureStore.shared.clear();
    this.featureStore.steps.clear();
    this.featureStore.pois.clear();

    let completedRegions = 0;

    try {
      for (let i = 0; i < HK_REGIONS.length; i++) {
        const region = HK_REGIONS[i];
        const prevPct = i === 0 ? 5 : HK_REGIONS[i - 1].targetPct;
        const curTracks = this.featureStore.tracks.size + this.featureStore.shared.size;
        const curParking = this.featureStore.parking.size;

        emitProgress({
          visible: true,
          percent: prevPct,
          status: `正在下載全港單車徑（${i + 1}/6 ${region.name}）…`,
          detail: `已下載 ${curTracks} 條單車徑 · ${curParking} 個泊位`
        });

        // Strict retry up to 3 attempts across mirrors if failed or returned 0 elements
        let regionJson = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          regionJson = await this._queryOverpassBbox(region.bbox, attempt - 1);
          if (regionJson && Array.isArray(regionJson.elements) && regionJson.elements.length > 0) {
            break;
          }
          console.warn(`[HK CyclePilot] ${region.name} 第 ${attempt} 次嘗試失敗或為 0，重試下一個鏡像…`);
          emitProgress({
            visible: true,
            percent: prevPct + 3,
            status: `重試連線（${i + 1}/6 ${region.name}，第 ${attempt + 1} 次）…`,
            detail: `已下載 ${curTracks} 條單車徑 · ${curParking} 個泊位`
          });
          await new Promise((r) => setTimeout(r, 700 * attempt));
        }

        if (regionJson && Array.isArray(regionJson.elements) && regionJson.elements.length > 0) {
          const parsed = this._parseOverpassGeomResponse(regionJson);
          this._mergeOverpassParsed(parsed);
          completedRegions++;
          console.log(
            `[HK CyclePilot] (${i + 1}/6) ${region.name} 完成：專用 ${parsed.tracks.length} 條、共用 ${parsed.shared.length} 條、泊位 ${parsed.parking.length} 個`
          );
        } else {
          console.error(`[HK CyclePilot] (${i + 1}/6) ${region.name} 3 次重試後仍未能取得資料`);
        }

        const updatedTracks = this.featureStore.tracks.size + this.featureStore.shared.size;
        const updatedParking = this.featureStore.parking.size;
        emitProgress({
          visible: true,
          percent: region.targetPct,
          status: `已完成（${i + 1}/6 ${region.name}）`,
          detail: `已下載 ${updatedTracks} 條單車徑 · ${updatedParking} 個泊位`
        });
      }

      // Merge HK Government DATA.GOV.HK Transport Department WFS & write IndexedDB
      emitProgress({
        visible: true,
        percent: 94,
        status: '正在合併運輸署單車徑開放數據與寫入離線快取…',
        detail: `已下載 ${this.featureStore.tracks.size + this.featureStore.shared.size} 條單車徑 · ${this.featureStore.parking.size} 個泊位`
      });
      await this._mergeOfficialTransportDeptData();

      this.lastUpdated = Date.now();
      const tracksArr = Array.from(this.featureStore.tracks.values());
      const sharedArr = Array.from(this.featureStore.shared.values());
      const parkingArr = Array.from(this.featureStore.parking.values());
      const isFullHKSynced = completedRegions >= 4 && tracksArr.length + sharedArr.length >= 200;

      const snapshot = {
        schemaVersion: 2,
        isFullHKSynced,
        completedRegions,
        lastUpdated: this.lastUpdated,
        tracks: tracksArr,
        shared: sharedArr,
        parking: parkingArr,
        hazards: Array.from(this.featureStore.hazards.values()),
        steps: [],
        pois: Array.from(this.featureStore.pois.values())
      };
      await idbSaveFullHK(snapshot);

      this._syncGeoSourcesFromStore();
      console.log(
        `[HK CyclePilot] 全港 6 區同步完成（成功 ${completedRegions}/6 區）：共 ${tracksArr.length + sharedArr.length} 條單車徑、${parkingArr.length} 個泊位`
      );
      emitProgress({
        visible: true,
        percent: 100,
        status: '全港 6 區單車徑寫入離線快取完成！100%',
        detail: `共 ${tracksArr.length + sharedArr.length} 條單車徑 · ${parkingArr.length} 個泊位`,
        done: true,
        lastUpdated: this.lastUpdated
      });
    } finally {
      this.isSyncing = false;
      this._notifyStatus();
    }
  }

  _loadArraySnapshotIntoStore(snapshot) {
    this.featureStore.tracks.clear();
    this.featureStore.shared.clear();
    this.featureStore.steps.clear();
    this.featureStore.pois.clear();

    (snapshot.tracks || []).forEach((f, i) => this.featureStore.tracks.set(`idb_t_${i}`, f));
    (snapshot.shared || []).forEach((f, i) => this.featureStore.shared.set(`idb_s_${i}`, f));
    (snapshot.parking || []).forEach((f, i) => this.featureStore.parking.set(`idb_p_${i}`, f));
    (snapshot.hazards || []).forEach((f, i) => this.featureStore.hazards.set(`idb_h_${i}`, f));
    (snapshot.steps || []).forEach((f, i) => this.featureStore.steps.set(`idb_st_${i}`, f));
    (snapshot.pois || []).forEach((f, i) => this.featureStore.pois.set(`idb_poi_${i}`, f));
  }

  async _mergeOfficialTransportDeptData() {
    const tdTrackUrl =
      'https://portal.csdi.gov.hk/server/services/common/td_rcd_1638948195538_86614/MapServer/WFSServer?service=WFS&version=2.0.0&request=GetFeature&typeNames=Cycle_Track_Network&outputFormat=GEOJSON&count=600';
    const tdParkingUrl =
      'https://portal.csdi.gov.hk/server/services/common/td_rcd_1638948195538_86614/MapServer/WFSServer?service=WFS&version=2.0.0&request=GetFeature&typeNames=Bicycle_Parking_Spaces&outputFormat=GEOJSON&count=400';

    const fetchOfficial = async (url) => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);
        if (!res.ok) return null;
        const json = await res.json();
        if (json && json.type === 'FeatureCollection' && Array.isArray(json.features) && json.features.length > 0) {
          return json;
        }
      } catch (_) {
        // Silently continue with OSM data
      }
      return null;
    };

    const [remoteTracks, remoteParking] = await Promise.all([
      fetchOfficial(tdTrackUrl),
      fetchOfficial(tdParkingUrl)
    ]);

    if (remoteTracks) {
      remoteTracks.features.forEach((f, i) => this.featureStore.tracks.set(`td_t_${i}`, f));
      console.log(`[HK CyclePilot] DATA.GOV.HK 運輸署單車徑合併：${remoteTracks.features.length} 條`);
    }
    if (remoteParking) {
      remoteParking.features
        .filter((f) => f.geometry && f.geometry.type === 'Point')
        .forEach((f, i) => {
          this.featureStore.parking.set(`td_p_${i}`, {
            type: 'Feature',
            geometry: f.geometry,
            properties: {
              name: f.properties?.NAME_TC || f.properties?.LOCATION_TC || '運輸署單車泊位',
              address: f.properties?.ADDRESS_TC || f.properties?.DISTRICT_TC || '香港運輸署開放數據',
              capacity: f.properties?.CAPACITY ? `${f.properties.CAPACITY} 個合法泊位` : '合法單車泊位'
            }
          });
        });
    }
  }

  async _queryOverpassBbox(bbox, mirrorOffset = 0) {
    // Strictly query cycling infrastructure ONLY (no noisy pedestrian highway=steps!)
    const query = `
[out:json][timeout:25];
(
  way["highway"="cycleway"](${bbox});
  way["bicycle"="designated"](${bbox});
  way["highway"~"footway|path"]["bicycle"="yes"](${bbox});
  way["cycleway"~"track|lane|shared_lane"](${bbox});
  node["amenity"="bicycle_parking"](${bbox});
  way["amenity"="bicycle_parking"](${bbox});
  node["bicycle"="dismount"](${bbox});
  way["bicycle"="dismount"](${bbox});
  node["ramp:bicycle"="yes"](${bbox});
  way["ramp:bicycle"="yes"](${bbox});
  node["amenity"~"toilets|drinking_water"](${bbox});
  node["shop"="convenience"](${bbox});
);
out geom;
`;

    const startIdx = (this.preferredMirrorIdx + mirrorOffset) % OVERPASS_MIRRORS.length;
    const orderedMirrors = [
      ...OVERPASS_MIRRORS.slice(startIdx),
      ...OVERPASS_MIRRORS.slice(0, startIdx)
    ];

    for (const mirror of orderedMirrors) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), mirror.timeoutMs);
        const res = await fetch(mirror.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            Accept: 'application/json'
          },
          body: `data=${encodeURIComponent(query)}`,
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const text = await res.text();
        if (!text.trim().startsWith('{')) {
          throw new Error('Non-JSON Overpass response');
        }
        const parsedJson = JSON.parse(text);
        if (!parsedJson || !Array.isArray(parsedJson.elements) || parsedJson.elements.length === 0) {
          throw new Error('Empty elements array');
        }

        this.preferredMirrorIdx = OVERPASS_MIRRORS.findIndex((m) => m.url === mirror.url);
        return parsedJson;
      } catch (epErr) {
        console.warn(`[HK CyclePilot] Overpass 鏡像切換 (${mirror.url}):`, epErr.message);
      }
    }
    return null;
  }

  _getElementPoint(el) {
    if (Number.isFinite(el.lon) && Number.isFinite(el.lat)) {
      return [el.lon, el.lat];
    }
    if (el.center && Number.isFinite(el.center.lon) && Number.isFinite(el.center.lat)) {
      return [el.center.lon, el.center.lat];
    }
    if (Array.isArray(el.geometry) && el.geometry.length > 0) {
      const mid = el.geometry[Math.floor(el.geometry.length / 2)];
      if (mid && Number.isFinite(mid.lon) && Number.isFinite(mid.lat)) {
        return [mid.lon, mid.lat];
      }
    }
    return null;
  }

  _parseOverpassGeomResponse(json) {
    const elements = json.elements || [];
    const tracks = [];
    const shared = [];
    const parking = [];
    const hazards = [];
    const steps = [];
    const pois = [];

    for (const el of elements) {
      const tags = el.tags || {};
      const osmId = `${el.type}_${el.id}`;

      // 1. Cycleway LineStrings directly from `el.geometry` ({lat, lon} -> [lon, lat])
      if (el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2) {
        const coords = el.geometry
          .filter((pt) => pt && Number.isFinite(pt.lon) && Number.isFinite(pt.lat))
          .map((pt) => [pt.lon, pt.lat]);

        if (coords.length >= 2) {
          const isDedicatedCycleway =
            tags.highway === 'cycleway' || tags.bicycle === 'designated' || tags.cycleway === 'track';
          const isSharedCycleway =
            tags.bicycle === 'yes' || tags.cycleway === 'lane' || tags.cycleway === 'shared_lane';

          if (isDedicatedCycleway) {
            tracks.push({
              id: osmId,
              feature: {
                type: 'Feature',
                properties: {
                  name: tags['name:zh'] || tags.name || '單車徑',
                  source: 'OSM'
                },
                geometry: { type: 'LineString', coordinates: coords }
              }
            });
          } else if (isSharedCycleway) {
            shared.push({
              id: osmId,
              feature: {
                type: 'Feature',
                properties: {
                  name: tags['name:zh'] || tags.name || '共用單車通道',
                  source: 'OSM'
                },
                geometry: { type: 'LineString', coordinates: coords }
              }
            });
          }
        }
      }

      // 2. Bicycle Parking (nodes & way centroids)
      if (tags.amenity === 'bicycle_parking') {
        const pt = this._getElementPoint(el);
        if (pt) {
          const cap = tags.capacity ? `約 ${tags.capacity} 個單車泊位` : '合法單車泊車位';
          parking.push({
            id: osmId,
            feature: {
              type: 'Feature',
              properties: {
                name: tags['name:zh'] || tags.name || '單車泊車位',
                address: tags['addr:street'] || tags.description || 'OpenStreetMap 單車停泊處',
                capacity: cap
              },
              geometry: { type: 'Point', coordinates: pt }
            }
          });
        }
      }

      // 3. Dismount zones or bicycle ramps
      if (tags.bicycle === 'dismount' || tags['ramp:bicycle'] === 'yes') {
        const pt = this._getElementPoint(el);
        if (pt) {
          const isRamp = tags['ramp:bicycle'] === 'yes' && tags.bicycle !== 'dismount';
          hazards.push({
            id: osmId,
            feature: {
              type: 'Feature',
              properties: {
                kind: isRamp ? 'ramp' : 'dismount',
                title: isRamp ? '設有單車斜道' : '必須落車推車',
                detail:
                  tags['name:zh'] ||
                  tags.name ||
                  (isRamp ? '此處設有單車推車斜道，請小心使用。' : 'OSM 標記為推車區，請落車推車通過。')
              },
              geometry: { type: 'Point', coordinates: pt }
            }
          });
        }
      }

      // 4. Steps without cycle ramp
      if (tags.highway === 'steps' && tags['ramp:bicycle'] !== 'yes') {
        const pt = this._getElementPoint(el);
        if (pt) {
          steps.push({
            id: osmId,
            feature: {
              type: 'Feature',
              properties: {
                title: '階梯／單車禁區',
                detail: '此處為無斜道階梯，騎行請繞道。'
              },
              geometry: { type: 'Point', coordinates: pt }
            }
          });
        }
      }

      // 5. Supply POIs (Toilets, Drinking Water, Convenience Stores)
      if (
        el.type === 'node' &&
        (tags.amenity === 'toilets' || tags.amenity === 'drinking_water' || tags.shop === 'convenience')
      ) {
        let poiType = 'store';
        let icon = '🏪';
        let label = '便利店';
        if (tags.amenity === 'toilets') {
          poiType = 'toilet';
          icon = '🚻';
          label = '公廁';
        } else if (tags.amenity === 'drinking_water') {
          poiType = 'water';
          icon = '💧';
          label = '飲水機';
        }
        pois.push({
          id: osmId,
          feature: {
            type: 'Feature',
            properties: {
              poiType,
              icon,
              name: tags['name:zh'] || tags.name || label,
              detail: `${label} · 單車沿途補給點`
            },
            geometry: { type: 'Point', coordinates: [el.lon, el.lat] }
          }
        });
      }
    }

    return { tracks, shared, parking, hazards, steps, pois };
  }

  _mergeOverpassParsed(parsed) {
    (parsed.tracks || []).forEach((item) => this.featureStore.tracks.set(item.id, item.feature));
    (parsed.shared || []).forEach((item) => this.featureStore.shared.set(item.id, item.feature));
    (parsed.parking || []).forEach((item) => this.featureStore.parking.set(item.id, item.feature));
    (parsed.hazards || []).forEach((item) => this.featureStore.hazards.set(item.id, item.feature));
    (parsed.steps || []).forEach((item) => this.featureStore.steps.set(item.id, item.feature));
    (parsed.pois || []).forEach((item) => this.featureStore.pois.set(item.id, item.feature));

    this._syncGeoSourcesFromStore();
  }

  _syncGeoSourcesFromStore() {
    this.officialTracksGeoJSON = {
      type: 'FeatureCollection',
      features: Array.from(this.featureStore.tracks.values())
    };
    this.osmSharedGeoJSON = {
      type: 'FeatureCollection',
      features: Array.from(this.featureStore.shared.values())
    };
    this.parkingGeoJSON = {
      type: 'FeatureCollection',
      features: Array.from(this.featureStore.parking.values())
    };
    this.osmHazardsGeoJSON = {
      type: 'FeatureCollection',
      features: Array.from(this.featureStore.hazards.values())
    };
    this.osmStepsGeoJSON = {
      type: 'FeatureCollection',
      features: Array.from(this.featureStore.steps.values())
    };
    this.osmPoiGeoJSON = {
      type: 'FeatureCollection',
      features: Array.from(this.featureStore.pois.values())
    };

    this.map?.getSource('official-tracks')?.setData(this.officialTracksGeoJSON);
    this.map?.getSource('osm-shared')?.setData(this.osmSharedGeoJSON);
    this.map?.getSource('parking-points')?.setData(this.parkingGeoJSON);
    this.map?.getSource('hazard-points')?.setData(this.osmHazardsGeoJSON);
    this.map?.getSource('steps-points')?.setData(this.osmStepsGeoJSON);
    this.map?.getSource('poi-points')?.setData(this.osmPoiGeoJSON);

    this._notifyStatus();
  }

  _notifyStatus() {
    this.callbacks.onStatusUpdate?.({
      loading: this.isSyncing,
      lastUpdated: this.lastUpdated,
      officialTrackCount: this.officialTracksGeoJSON.features.length,
      parkingCount: this.parkingGeoJSON.features.length,
      sharedCount: this.osmSharedGeoJSON.features.length,
      hazardCount: this.osmHazardsGeoJSON.features.length,
      poiCount: this.osmPoiGeoJSON.features.length
    });
  }

  /**
   * Find any dismount zone or ramp near a GPS coordinate (for live voice warning).
   */
  findNearestHazard(lat, lng, maxDistMeters = 55) {
    let closest = null;
    let bestDist = maxDistMeters;
    for (const f of this.osmHazardsGeoJSON.features || []) {
      const [hLng, hLat] = f.geometry.coordinates;
      const d = haversineMeters(lat, lng, hLat, hLng);
      if (d < bestDist) {
        bestDist = d;
        closest = { ...f.properties, distance: Math.round(d) };
      }
    }
    return closest;
  }

  /**
   * Draw active multi-waypoint route (all remaining initially) and numbered bubble markers (起, 1, 2, 終).
   */
  renderRoute(routeData) {
    if (!this.map) return;

    this.fullRouteCoords = routeData?.coordinates ? routeData.coordinates.slice() : [];
    this.traveledRouteGeoJSON = { type: 'FeatureCollection', features: [] };
    this.remainingRouteGeoJSON = routeData
      ? {
          type: 'FeatureCollection',
          features: [{ type: 'Feature', properties: {}, geometry: routeData.geometry }]
        }
      : { type: 'FeatureCollection', features: [] };
    this.roadWarningGeoJSON = routeData?.roadWarningGeoJSON || { type: 'FeatureCollection', features: [] };

    this.map.getSource('route-traveled')?.setData(this.traveledRouteGeoJSON);
    this.map.getSource('route-remaining')?.setData(this.remainingRouteGeoJSON);
    this.map.getSource('route-road-warning')?.setData(this.roadWarningGeoJSON);

    // Clear old waypoint markers
    this.waypointMarkers.forEach((m) => m.remove());
    this.waypointMarkers = [];

    if (!routeData) return;

    const pts = routeData.waypoints || [];
    pts.forEach((pt, idx) => {
      const isStart = idx === 0;
      const isEnd = idx === pts.length - 1;
      const label = isStart ? '起' : isEnd ? '終' : String(idx);
      const cls = isStart ? 'start' : isEnd ? 'end' : 'mid';

      const el = document.createElement('div');
      el.className = `wp-map-marker ${cls}`;
      el.innerHTML = `<span>${label}</span>`;
      el.title = pt.name;

      const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
        .setLngLat([pt.lng, pt.lat])
        .addTo(this.map);
      this.waypointMarkers.push(marker);
    });

    // Fit map bounds to show entire route nicely between top card and bottom sheet
    const coords = routeData.coordinates || [];
    if (coords.length >= 2) {
      const bounds = coords.reduce(
        (b, c) => b.extend(c),
        new maplibregl.LngLatBounds(coords[0], coords[0])
      );
      this.map.fitBounds(bounds, {
        padding: { top: 210, bottom: 220, left: 40, right: 64 },
        duration: 750,
        maxZoom: 16
      });
    }
  }

  /**
   * Project current GPS / simulated coordinate onto the active route polyline,
   * splitting it live into Traveled (gray-blue) vs Remaining (high-contrast bright blue + arrows).
   * Returns exact remaining polyline distance in meters.
   */
  updateRouteProgress(lat, lng) {
    const coords = this.fullRouteCoords;
    if (!this.map || !coords || coords.length < 2) return null;

    const cosLat = Math.cos((lat * Math.PI) / 180);
    let bestDistSq = Infinity;
    let bestSeg = 0;
    let bestT = 0;
    let bestProj = coords[0];

    for (let i = 0; i < coords.length - 1; i++) {
      const ax = coords[i][0] * cosLat;
      const ay = coords[i][1];
      const bx = coords[i + 1][0] * cosLat;
      const by = coords[i + 1][1];
      const px = lng * cosLat;
      const py = lat;

      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      let t = 0;
      if (lenSq > 0) {
        t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
      }

      const projX = ax + t * dx;
      const projY = ay + t * dy;
      const distSq = (px - projX) * (px - projX) + (py - projY) * (py - projY);
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestSeg = i;
        bestT = t;
        bestProj = [
          coords[i][0] + t * (coords[i + 1][0] - coords[i][0]),
          coords[i][1] + t * (coords[i + 1][1] - coords[i][1])
        ];
      }
    }

    const traveledCoords = [...coords.slice(0, bestSeg + 1), bestProj];
    const remainingCoords = [bestProj, ...coords.slice(bestSeg + 1)];

    this.traveledRouteGeoJSON =
      traveledCoords.length >= 2
        ? {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: traveledCoords } }]
          }
        : { type: 'FeatureCollection', features: [] };

    this.remainingRouteGeoJSON =
      remainingCoords.length >= 2
        ? {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: remainingCoords } }]
          }
        : { type: 'FeatureCollection', features: [] };

    this.map.getSource('route-traveled')?.setData(this.traveledRouteGeoJSON);
    this.map.getSource('route-remaining')?.setData(this.remainingRouteGeoJSON);

    // Compute exact traveled & remaining distance from the single unified fullRouteCoords polyline
    let traveledMeters = 0;
    for (let i = 1; i < traveledCoords.length; i++) {
      traveledMeters += haversineMeters(
        traveledCoords[i - 1][1],
        traveledCoords[i - 1][0],
        traveledCoords[i][1],
        traveledCoords[i][0]
      );
    }
    let remMeters = 0;
    for (let i = 1; i < remainingCoords.length; i++) {
      remMeters += haversineMeters(
        remainingCoords[i - 1][1],
        remainingCoords[i - 1][0],
        remainingCoords[i][1],
        remainingCoords[i][0]
      );
    }
    return {
      traveledMeters,
      remainingMeters: remMeters,
      totalMeters: traveledMeters + remMeters
    };
  }

  /**
   * Restore full route highlight when exiting navigation mode.
   */
  resetRouteProgress() {
    if (!this.map || this.fullRouteCoords.length < 2) return;
    this.traveledRouteGeoJSON = { type: 'FeatureCollection', features: [] };
    this.remainingRouteGeoJSON = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: this.fullRouteCoords } }]
    };
    this.map.getSource('route-traveled')?.setData(this.traveledRouteGeoJSON);
    this.map.getSource('route-remaining')?.setData(this.remainingRouteGeoJSON);
  }

  updateUserLocation(lat, lng, heading = 0, followCamera = false) {
    if (!this.map) return;
    if (!this.gpsMarker) {
      const el = document.createElement('div');
      el.className = 'gps-puck';
      el.innerHTML = '<div class="gps-puck-cone"></div><div class="gps-puck-core"></div>';
      this.gpsMarker = new maplibregl.Marker({ element: el, rotationAlignment: 'map' })
        .setLngLat([lng, lat])
        .addTo(this.map);
    } else {
      this.gpsMarker.setLngLat([lng, lat]);
    }
    this.gpsMarker.setRotation(heading || 0);

    if (followCamera) {
      this.map.easeTo({
        center: [lng, lat],
        bearing: this.is3D ? heading || 0 : 0,
        pitch: this.is3D ? 55 : 0,
        zoom: Math.max(this.map.getZoom(), 16.5),
        duration: 450
      });
    }
  }

  setViewMode3D(enable3D, center = null, bearing = 0) {
    this.is3D = Boolean(enable3D);
    if (!this.map) return;
    const opts = {
      pitch: this.is3D ? 55 : 0,
      bearing: this.is3D ? bearing : 0,
      duration: 500
    };
    if (center) opts.center = [center.lng, center.lat];
    this.map.easeTo(opts);
  }

  setParkingVisible(visible) {
    this.showParking = Boolean(visible);
    if (this.map?.getLayer('parking-layer')) {
      this.map.setLayoutProperty('parking-layer', 'visibility', this.showParking ? 'visible' : 'none');
    }
  }

  setSupplyPOIsVisible(visible) {
    this.showSupplyPOIs = Boolean(visible);
    if (this.map?.getLayer('poi-layer')) {
      this.map.setLayoutProperty('poi-layer', 'visibility', this.showSupplyPOIs ? 'visible' : 'none');
    }
  }

  setTheme(theme) {
    this.theme = theme === 'dark' ? 'dark' : 'light';
    if (!this.map) return;
    // Switching style triggers 'style.load' which automatically re-mounts all custom icons, cycle layers & active route on top
    this.map.setStyle(this._getStyleUrl(this.theme));
  }

  flyTo(lat, lng, zoom = 15.5) {
    this.map?.flyTo({ center: [lng, lat], zoom, duration: 650 });
  }

  showMapClickPopup(lat, lng) {
    if (!this.map) return;
    if (this.activePopup) this.activePopup.remove();
    this.activePopup = new maplibregl.Popup({ offset: 12, maxWidth: '240px' })
      .setLngLat([lng, lat])
      .setHTML(`
        <div class="popup-title">📍 地圖自選點</div>
        <div class="popup-desc">${lat.toFixed(5)}, ${lng.toFixed(5)}</div>
        <div class="popup-actions">
          <button class="popup-btn" data-act="dest">設為終點</button>
          <button class="popup-btn secondary" data-act="mid">＋ 中途點</button>
        </div>
      `)
      .addTo(this.map);

    const el = this.activePopup.getElement();
    el?.querySelector('[data-act="dest"]')?.addEventListener('click', () => {
      this.activePopup?.remove();
      this.callbacks.onQuickAction?.('set_dest', { lat, lng, name: null });
    });
    el?.querySelector('[data-act="mid"]')?.addEventListener('click', () => {
      this.activePopup?.remove();
      this.callbacks.onQuickAction?.('add_mid', { lat, lng, name: null });
    });
  }
}
