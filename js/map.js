/**
 * HK CyclePilot — MapLibre GL JS 3D Engine & Dual-Source HK Cycle Data Layers
 * Sources:
 *  1. HK DATA.GOV.HK / CSDI Transport Department Cycle Track Network & Bicycle Parking
 *     (with complete built-in HK cycle backbone & parking GeoJSON fallback)
 *  2. OpenStreetMap Overpass API dynamic bbox query with localStorage grid caching & throttling
 */

import { haversineMeters } from './routing.js';

const CACHE_PREFIX = 'hkcp_geo_cache_v1_';
const CACHE_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

// ============================================================================
// BUILT-IN HK MAJOR CYCLE TRACK BACKBONE GEOJSON (Fallback + Instant First Paint)
// ============================================================================
const HK_BACKBONE_TRACKS = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: '吐露港單車徑（大學站 — 科學園 — 白石角 — 大埔海濱）', district: '沙田 / 大埔', source: 'TD' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [114.2102, 22.4134], [114.2116, 22.4158], [114.2128, 22.4189],
          [114.2134, 22.4222], [114.2129, 22.4256], [114.2115, 22.4281],
          [114.2089, 22.4301], [114.2054, 22.4320], [114.2022, 22.4334],
          [114.1984, 22.4359], [114.1942, 22.4388], [114.1895, 22.4418],
          [114.1852, 22.4449], [114.1818, 22.4482], [114.1795, 22.4508]
        ]
      }
    },
    {
      type: 'Feature',
      properties: { name: '科學園創新路及海濱支線', district: '沙田白石角', source: 'TD' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [114.2121, 22.4268], [114.2098, 22.4262], [114.2066, 22.4278],
          [114.2036, 22.4296], [114.2016, 22.4316], [114.2005, 22.4335]
        ]
      }
    },
    {
      type: 'Feature',
      properties: { name: '城門河單車徑（大圍 — 沙田公園 — 馬料水）', district: '沙田', source: 'TD' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [114.1788, 22.3733], [114.1835, 22.3765], [114.1897, 22.3806],
          [114.1956, 22.3858], [114.2012, 22.3915], [114.2056, 22.3982],
          [114.2088, 22.4055], [114.2102, 22.4134]
        ]
      }
    },
    {
      type: 'Feature',
      properties: { name: '馬鞍山海濱單車徑（雙子橋 — 馬鞍山公園）', district: '沙田馬鞍山', source: 'TD' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [114.2056, 22.3982], [114.2125, 22.4048], [114.2188, 22.4112],
          [114.2242, 22.4184], [114.2298, 22.4256], [114.2345, 22.4298]
        ]
      }
    },
    {
      type: 'Feature',
      properties: { name: '荃灣海濱單車徑（荃灣海濱公園 — 灣景花園）', district: '荃灣', source: 'TD' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [114.1116, 22.3652], [114.1072, 22.3676], [114.1021, 22.3694],
          [114.0968, 22.3702], [114.0912, 22.3712]
        ]
      }
    },
    {
      type: 'Feature',
      properties: { name: '將軍澳海濱單車徑（將軍澳海濱公園 — 跨灣大橋）', district: '西貢將軍澳', source: 'TD' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [114.2528, 22.3068], [114.2564, 22.3052], [114.2597, 22.3042],
          [114.2648, 22.3016], [114.2685, 22.2974], [114.2712, 22.2942]
        ]
      }
    },
    {
      type: 'Feature',
      properties: { name: '屯門至元朗單車徑（屯門碼頭 — 兆康 — 元朗）', district: '屯門 / 元朗', source: 'TD' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [113.9665, 22.3728], [113.9722, 22.3845], [113.9756, 22.3958],
          [113.9792, 22.4114], [113.9985, 22.4328], [114.0245, 22.4446]
        ]
      }
    },
    {
      type: 'Feature',
      properties: { name: '西九文化區海濱單車徑', district: '油尖旺', source: 'TD' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [114.1518, 22.3018], [114.1563, 22.3007], [114.1604, 22.2994]
        ]
      }
    }
  ]
};

// Built-in HK Official Bicycle Parking Spaces (Fallback + Instant Load)
const HK_BACKBONE_PARKING = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { name: '科學園 1W 單車泊位', address: '白石角科技大道西 1 號', capacity: '64 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.2123, 22.4265] } },
    { type: 'Feature', properties: { name: '科學園金蛋廣場單車泊位', address: '科技大道東 12 號旁', capacity: '90 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.2106, 22.4261] } },
    { type: 'Feature', properties: { name: '海日灣外單車泊車區', address: '白石角科進路 18 號外', capacity: '42 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.2019, 22.4319] } },
    { type: 'Feature', properties: { name: '白石角海濱長廊單車泊位', address: '白石角海濱長廊中段', capacity: '55 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.2028, 22.4332] } },
    { type: 'Feature', properties: { name: '港鐵大學站 B 出口單車泊位', address: '馬料水澤祥街單車停泊處', capacity: '220 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.2105, 22.4137] } },
    { type: 'Feature', properties: { name: '大埔海濱公園單車泊車處', address: '大埔大發街公園入口', capacity: '140 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.1798, 22.4505] } },
    { type: 'Feature', properties: { name: '沙田公園單車泊位', address: '沙田源禾路 2 號', capacity: '120 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.1894, 22.3811] } },
    { type: 'Feature', properties: { name: '大圍站單車停泊處', address: '大圍村南道單車公園旁', capacity: '310 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.1785, 22.3736] } },
    { type: 'Feature', properties: { name: '馬鞍山海濱長廊泊位', address: '馬鞍山鞍駿街海濱', capacity: '85 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.2295, 22.4252] } },
    { type: 'Feature', properties: { name: '荃灣海濱公園單車泊位', address: '荃灣怡康街 2A 號', capacity: '75 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.1112, 22.3655] } },
    { type: 'Feature', properties: { name: '將軍澳海濱公園泊位', address: '將軍澳唐俊街海濱', capacity: '110 個合法泊位' }, geometry: { type: 'Point', coordinates: [114.2595, 22.3046] } },
    { type: 'Feature', properties: { name: '屯門碼頭單車泊車區', address: '屯門湖翠路海濱', capacity: '95 個合法泊位' }, geometry: { type: 'Point', coordinates: [113.9669, 22.3730] } }
  ]
};

// Built-in HK Dismount / Ramp sample notices (augmented dynamically by Overpass API)
const HK_BACKBONE_HAZARDS = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { kind: 'dismount', title: '必須落車推車', detail: '大學站隧道出入口推車位，請落車推車通過。' }, geometry: { type: 'Point', coordinates: [114.2108, 22.4145] } },
    { type: 'Feature', properties: { kind: 'ramp', title: '設有單車斜道', detail: '科學園行人天橋單車推車斜道，注意減速。' }, geometry: { type: 'Point', coordinates: [114.2094, 22.4272] } },
    { type: 'Feature', properties: { kind: 'dismount', title: '必須落車推車', detail: '白石角海濱行人過路處，請落車推車。' }, geometry: { type: 'Point', coordinates: [114.2024, 22.4329] } }
  ]
};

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

function writeCache(key, data) {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ ts: Date.now(), data }));
  } catch (_) {
    // Ignore storage quota errors
  }
}

export function clearAllGeoCaches() {
  try {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(CACHE_PREFIX) || k.startsWith('hkcp_nominatim'))) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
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

    this.officialTracksGeoJSON = HK_BACKBONE_TRACKS;
    this.parkingGeoJSON = HK_BACKBONE_PARKING;
    this.osmSharedGeoJSON = { type: 'FeatureCollection', features: [] };
    this.osmHazardsGeoJSON = HK_BACKBONE_HAZARDS;
    this.osmStepsGeoJSON = { type: 'FeatureCollection', features: [] };
    this.osmPoiGeoJSON = { type: 'FeatureCollection', features: [] };

    this.waypointMarkers = [];
    this.gpsMarker = null;
    this.activePopup = null;

    this.overpassTimer = null;
    this.lastOverpassGrid = '';
  }

  init() {
    this.map = new maplibregl.Map({
      container: this.containerId,
      style: this._buildBasemapStyle(this.theme),
      center: [114.2055, 22.4265], // Hong Kong Science Park / Tolo Harbour default view
      zoom: 14,
      pitch: 0,
      bearing: 0,
      maxPitch: 62,
      attributionControl: false
    });

    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');

    this.map.on('load', () => {
      this._setupCustomIcons();
      this._setupDataLayers();
      this._bindLayerInteractions();
      this.loadOfficialHKData();
      this.scheduleOverpassFetch(400);
    });

    this.map.on('moveend', () => {
      this.scheduleOverpassFetch(850);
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

  _buildBasemapStyle(theme) {
    const tiles =
      theme === 'dark'
        ? [
            'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
            'https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
            'https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png'
          ]
        : [
            'https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png',
            'https://b.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png',
            'https://c.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png'
          ];

    return {
      version: 8,
      sources: {
        basemap: {
          type: 'raster',
          tiles,
          tileSize: 256,
          attribution: '© OpenStreetMap · CARTO · DATA.GOV.HK 運輸署'
        }
      },
      layers: [
        {
          id: 'basemap-layer',
          type: 'raster',
          source: 'basemap',
          minzoom: 0,
          maxzoom: 20
        }
      ]
    };
  }

  /**
   * Generate crisp Canvas icon images for MapLibre symbol layers (Parking P, Amber Hazard, Red Steps, POIs).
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

    makeBadgeIcon('icon-parking', '#2563EB', 'P');
    makeBadgeIcon('icon-hazard', '#F59E0B', '!');
    makeBadgeIcon('icon-steps', '#EF4444', '✕');
    makeBadgeIcon('icon-toilet', '#0284C7', 'WC');
    makeBadgeIcon('icon-water', '#0EA5E9', '💧');
    makeBadgeIcon('icon-store', '#7C3AED', '24');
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
    addOrUpdateSource('active-route', { type: 'FeatureCollection', features: [] });
    addOrUpdateSource('parking-points', this.parkingGeoJSON);
    addOrUpdateSource('hazard-points', this.osmHazardsGeoJSON);
    addOrUpdateSource('steps-points', this.osmStepsGeoJSON);
    addOrUpdateSource('poi-points', this.osmPoiGeoJSON);

    // 1. Official HK Cycle Track (Emerald Green #10B981, width 4px + soft casing)
    if (!this.map.getLayer('official-tracks-casing')) {
      this.map.addLayer({
        id: 'official-tracks-casing',
        type: 'line',
        source: 'official-tracks',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#064E3B', 'line-width': 6.5, 'line-opacity': 0.35 }
      });
    }
    if (!this.map.getLayer('official-tracks-line')) {
      this.map.addLayer({
        id: 'official-tracks-line',
        type: 'line',
        source: 'official-tracks',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#10B981', 'line-width': 4, 'line-opacity': 0.95 }
      });
    }

    // 2. OSM Shared / Recommended Cycleway (Sky-Blue #3B82F6 Dashed)
    if (!this.map.getLayer('osm-shared-line')) {
      this.map.addLayer({
        id: 'osm-shared-line',
        type: 'line',
        source: 'osm-shared',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#3B82F6',
          'line-width': 3.5,
          'line-dasharray': [2.2, 2],
          'line-opacity': 0.92
        }
      });
    }

    // 3. Active Calculated Multi-Waypoint Route (High-Contrast Nav Blue / Bright Emerald Casing)
    if (!this.map.getLayer('active-route-casing')) {
      this.map.addLayer({
        id: 'active-route-casing',
        type: 'line',
        source: 'active-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#FFFFFF', 'line-width': 10, 'line-opacity': 0.9 }
      });
    }
    if (!this.map.getLayer('active-route-line')) {
      this.map.addLayer({
        id: 'active-route-line',
        type: 'line',
        source: 'active-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#2563EB', 'line-width': 6.5, 'line-opacity': 0.98 }
      });
    }

    // 4. Official Bicycle Parking ("P" Blue Circle #2563EB)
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

    // 5. Dismount / Cycle Ramp Warning Markers (Amber #F59E0B)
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

    // 6. Steps / No-Cycle Obstacles (Coral Red #EF4444)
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
   * Source 1: Fetch HK Government DATA.GOV.HK / CSDI Transport Department Cycle Track & Parking data.
   * Uses localStorage cache and seamlessly merges with built-in HK backbone GeoJSON if CORS/offline occurs.
   */
  async loadOfficialHKData() {
    const cachedTracks = readCache('td_tracks');
    const cachedParking = readCache('td_parking');

    if (cachedTracks && cachedParking) {
      this.officialTracksGeoJSON = cachedTracks;
      this.parkingGeoJSON = cachedParking;
      this.map.getSource('official-tracks')?.setData(this.officialTracksGeoJSON);
      this.map.getSource('parking-points')?.setData(this.parkingGeoJSON);
      this._notifyStatus();
      return;
    }

    // Official CSDI / DATA.GOV.HK Transport Department WFS GeoJSON endpoints
    const tdTrackUrl =
      'https://portal.csdi.gov.hk/server/services/common/td_rcd_1638948195538_86614/MapServer/WFSServer?service=WFS&version=2.0.0&request=GetFeature&typeNames=Cycle_Track_Network&outputFormat=GEOJSON&count=600';
    const tdParkingUrl =
      'https://portal.csdi.gov.hk/server/services/common/td_rcd_1638948195538_86614/MapServer/WFSServer?service=WFS&version=2.0.0&request=GetFeature&typeNames=Bicycle_Parking_Spaces&outputFormat=GEOJSON&count=400';

    const fetchWithFallback = async (url) => {
      const tryUrls = [url, `https://corsproxy.io/?${encodeURIComponent(url)}`];
      for (const target of tryUrls) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5500);
          const res = await fetch(target, { signal: controller.signal });
          clearTimeout(timer);
          if (!res.ok) continue;
          const json = await res.json();
          if (json && json.type === 'FeatureCollection' && Array.isArray(json.features) && json.features.length > 0) {
            return json;
          }
        } catch (_) {
          // Try next endpoint / fallback
        }
      }
      return null;
    };

    const [remoteTracks, remoteParking] = await Promise.all([
      fetchWithFallback(tdTrackUrl),
      fetchWithFallback(tdParkingUrl)
    ]);

    if (remoteTracks) {
      this.officialTracksGeoJSON = {
        type: 'FeatureCollection',
        features: [...HK_BACKBONE_TRACKS.features, ...remoteTracks.features]
      };
      writeCache('td_tracks', this.officialTracksGeoJSON);
      this.map.getSource('official-tracks')?.setData(this.officialTracksGeoJSON);
    }

    if (remoteParking) {
      const normalizedParking = remoteParking.features
        .filter((f) => f.geometry && f.geometry.type === 'Point')
        .map((f) => ({
          type: 'Feature',
          geometry: f.geometry,
          properties: {
            name: f.properties?.NAME_TC || f.properties?.LOCATION_TC || '運輸署單車泊位',
            address: f.properties?.ADDRESS_TC || f.properties?.DISTRICT_TC || '香港運輸署開放數據',
            capacity: f.properties?.CAPACITY ? `${f.properties.CAPACITY} 個合法泊位` : '合法單車泊位'
          }
        }));
      this.parkingGeoJSON = {
        type: 'FeatureCollection',
        features: [...HK_BACKBONE_PARKING.features, ...normalizedParking]
      };
      writeCache('td_parking', this.parkingGeoJSON);
      this.map.getSource('parking-points')?.setData(this.parkingGeoJSON);
    }

    this._notifyStatus();
  }

  /**
   * Source 2: OpenStreetMap Overpass API dynamic bbox fetch with debounce & grid cache.
   */
  scheduleOverpassFetch(delayMs = 800) {
    if (this.overpassTimer) clearTimeout(this.overpassTimer);
    this.overpassTimer = setTimeout(() => this.fetchOverpassForViewport(), delayMs);
  }

  async fetchOverpassForViewport() {
    if (!this.map || this.map.getZoom() < 13) return;

    const bounds = this.map.getBounds();
    const s = Math.max(22.15, bounds.getSouth());
    const w = Math.max(113.82, bounds.getWest());
    const n = Math.min(22.56, bounds.getNorth());
    const e = Math.min(114.44, bounds.getEast());

    // Keep bbox modest to respect Overpass limits
    if (n - s > 0.08 || e - w > 0.1) return;

    const gridKey = `ov_${s.toFixed(2)}_${w.toFixed(2)}_${n.toFixed(2)}_${e.toFixed(2)}`;
    if (gridKey === this.lastOverpassGrid) return;
    this.lastOverpassGrid = gridKey;

    const cached = readCache(gridKey);
    if (cached) {
      this._applyOverpassParsed(cached);
      return;
    }

    const bbox = `${s.toFixed(4)},${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)}`;
    const query = `
      [out:json][timeout:12];
      (
        way["bicycle"="designated"](${bbox});
        way["cycleway"="shared_lane"](${bbox});
        way["highway"="cycleway"](${bbox});
        node["bicycle"="dismount"](${bbox});
        way["bicycle"="dismount"](${bbox});
        way["ramp:bicycle"="yes"](${bbox});
        way["highway"="steps"][!"ramp:bicycle"](${bbox});
        node["amenity"~"toilets|drinking_water"](${bbox});
        node["shop"="convenience"](${bbox});
      );
      out body center;
      >;
      out skel qt;
    `;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 11000);
      const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
      const json = await res.json();
      const parsed = this._parseOverpassResponse(json);
      writeCache(gridKey, parsed);
      this._applyOverpassParsed(parsed);
    } catch (err) {
      console.warn('[Overpass] Query skipped/failed:', err.message);
    }
  }

  _parseOverpassResponse(json) {
    const elements = json.elements || [];
    const nodeMap = new Map();
    for (const el of elements) {
      if (el.type === 'node') nodeMap.set(el.id, [el.lon, el.lat]);
    }

    const sharedLines = [];
    const hazards = [...HK_BACKBONE_HAZARDS.features];
    const steps = [];
    const pois = [];

    for (const el of elements) {
      const tags = el.tags || {};

      // Shared / designated cycleways
      if (
        el.type === 'way' &&
        (tags.bicycle === 'designated' || tags.cycleway === 'shared_lane' || tags.highway === 'cycleway')
      ) {
        const coords = (el.nodes || []).map((id) => nodeMap.get(id)).filter(Boolean);
        if (coords.length >= 2) {
          sharedLines.push({
            type: 'Feature',
            properties: { name: tags['name:zh'] || tags.name || '共用單車通道' },
            geometry: { type: 'LineString', coordinates: coords }
          });
        }
      }

      // Dismount zones or bicycle ramps
      if (tags.bicycle === 'dismount' || tags['ramp:bicycle'] === 'yes') {
        const pt = el.type === 'node' ? [el.lon, el.lat] : el.center ? [el.center.lon, el.center.lat] : null;
        if (pt) {
          const isRamp = tags['ramp:bicycle'] === 'yes' && tags.bicycle !== 'dismount';
          hazards.push({
            type: 'Feature',
            properties: {
              kind: isRamp ? 'ramp' : 'dismount',
              title: isRamp ? '設有單車斜道' : '必須落車推車',
              detail: tags['name:zh'] || tags.name || (isRamp ? '此處設有單車推車斜道，請小心使用。' : 'OSM 標記為推車區，請落車推車通過。')
            },
            geometry: { type: 'Point', coordinates: pt }
          });
        }
      }

      // Steps without cycle ramp
      if (tags.highway === 'steps' && tags['ramp:bicycle'] !== 'yes') {
        const pt = el.center ? [el.center.lon, el.center.lat] : null;
        if (pt) {
          steps.push({
            type: 'Feature',
            properties: {
              title: '階梯／單車禁區',
              detail: '此處為無斜道階梯，騎行請繞道。'
            },
            geometry: { type: 'Point', coordinates: pt }
          });
        }
      }

      // Supply POIs (Toilets, Drinking Water, Convenience Stores)
      if (el.type === 'node' && (tags.amenity === 'toilets' || tags.amenity === 'drinking_water' || tags.shop === 'convenience')) {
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
          type: 'Feature',
          properties: {
            poiType,
            icon,
            name: tags['name:zh'] || tags.name || label,
            detail: `${label} · 單車沿途補給點`
          },
          geometry: { type: 'Point', coordinates: [el.lon, el.lat] }
        });
      }
    }

    return {
      shared: { type: 'FeatureCollection', features: sharedLines },
      hazards: { type: 'FeatureCollection', features: hazards },
      steps: { type: 'FeatureCollection', features: steps },
      pois: { type: 'FeatureCollection', features: pois }
    };
  }

  _applyOverpassParsed(parsed) {
    this.osmSharedGeoJSON = parsed.shared;
    this.osmHazardsGeoJSON = parsed.hazards;
    this.osmStepsGeoJSON = parsed.steps;
    this.osmPoiGeoJSON = parsed.pois;

    this.map.getSource('osm-shared')?.setData(this.osmSharedGeoJSON);
    this.map.getSource('hazard-points')?.setData(this.osmHazardsGeoJSON);
    this.map.getSource('steps-points')?.setData(this.osmStepsGeoJSON);
    this.map.getSource('poi-points')?.setData(this.osmPoiGeoJSON);

    this._notifyStatus();
  }

  _notifyStatus() {
    this.callbacks.onStatusUpdate?.({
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
   * Draw active multi-waypoint route and numbered bubble markers (起, 1, 2, 終).
   */
  renderRoute(routeData) {
    if (!this.map) return;

    const routeFC = routeData
      ? {
          type: 'FeatureCollection',
          features: [{ type: 'Feature', properties: {}, geometry: routeData.geometry }]
        }
      : { type: 'FeatureCollection', features: [] };

    this.map.getSource('active-route')?.setData(routeFC);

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

    const tiles =
      this.theme === 'dark'
        ? [
            'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
            'https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
            'https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png'
          ]
        : [
            'https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png',
            'https://b.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png',
            'https://c.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png'
          ];

    // Swap basemap tiles cleanly without losing custom overlay layers
    if (this.map.getLayer('basemap-layer')) this.map.removeLayer('basemap-layer');
    if (this.map.getSource('basemap')) this.map.removeSource('basemap');

    this.map.addSource('basemap', {
      type: 'raster',
      tiles,
      tileSize: 256,
      attribution: '© OpenStreetMap · CARTO · DATA.GOV.HK 運輸署'
    });
    const firstOverlay = this.map.getLayer('official-tracks-casing') ? 'official-tracks-casing' : undefined;
    this.map.addLayer(
      { id: 'basemap-layer', type: 'raster', source: 'basemap', minzoom: 0, maxzoom: 20 },
      firstOverlay
    );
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
