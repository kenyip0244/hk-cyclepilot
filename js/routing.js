/**
 * HK CyclePilot — Strict HK Cycleway Routing, Search & Spatial Geometry Engine
 * - Nominatim HK Autocomplete (countrycodes=hk) + Local HK Cycling Landmarks
 * - Turf.js Snap-to-Cycleway (150m radius via turf.nearestPointOnLine)
 * - Dual-Engine Routing:
 *     1. Client-Side Cycleway A* Graph Router (25m crossing/gap auto-stitch on IndexedDB cycleways)
 *     2. Valhalla Public Bicycle API (use_roads=0.05 for cycle_track, 0.45 for delivery_fast, use_hills=0 for flat)
 * - Real Segment-by-Segment Cycleway Coverage (turf.pointToLineDistance <= 12m) + Road Warning Segments
 */

// Query-only quick suggestions (NO hardcoded lat/lng; all resolved via Nominatim + Universal Spatial Pipeline)
export const HK_QUICK_SUGGESTIONS = [
  { name: '香港科學園 1W 大樓', sub: '沙田白石角 · 搜尋並自動定位大門', query: '香港科學園 1W', category: 'landmark' },
  { name: '逸瓏灣', sub: '白石角 · 搜尋並自動定位正門', query: '逸瓏灣 白石角', category: 'estate' },
  { name: '海日灣', sub: '白石角 · 搜尋並自動定位正門', query: '海日灣 白石角', category: 'estate' },
  { name: '嘉熙', sub: '白石角 · 搜尋並自動定位正門', query: '嘉熙 白石角', category: 'estate' },
  { name: '朗濤', sub: '白石角 · 搜尋並自動定位正門', query: '朗濤 白石角', category: 'estate' },
  { name: '雲滙', sub: '白石角 · 搜尋並自動定位正門', query: '雲滙 白石角', category: 'estate' },
  { name: '港鐵大學站', sub: '馬料水 · 單車徑交匯處', query: '港鐵大學站', category: 'landmark' },
  { name: '大埔海濱公園', sub: '大埔 · 吐露港單車徑', query: '大埔海濱公園', category: 'cycle' },
  { name: '沙田公園', sub: '沙田 · 城門河單車徑', query: '沙田公園', category: 'cycle' },
  { name: '荃灣海濱公園', sub: '荃灣 · 荃灣海濱單車徑', query: '荃灣海濱公園', category: 'cycle' },
  { name: '將軍澳海濱公園', sub: '將軍澳 · 跨灣單車徑', query: '將軍澳海濱公園', category: 'cycle' },
  { name: '西九文化區海濱長廊', sub: '西九龍 · 海濱單車徑', query: '西九文化區', category: 'cycle' }
];

const SEARCH_CACHE_KEY = 'hkcp_nominatim_cache_v2';
const SPATIAL_GATE_CACHE_KEY = 'hkcp_spatial_gate_v2';
const OVERPASS_SPATIAL_MIRRORS = [
  { url: 'https://overpass-api.de/api/interpreter', timeoutMs: 5000 },
  { url: 'https://overpass.kumi.systems/api/interpreter', timeoutMs: 5000 },
  { url: 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', timeoutMs: 8500 }
];
const FORBIDDEN_HIGHWAY_REGEX = /^(motorway|trunk|motorway_link|trunk_link|steps|proposed|construction)$/i;
let lastNominatimTime = 0;

// Cached spatial index & A* graph built from loaded cycleways
let cachedGraphFeatureCount = -1;
let cachedCyclewayGraph = null;

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeBearing(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function formatDistanceHK(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '0 米';
  if (meters < 1000) {
    const rounded = meters < 50 ? Math.max(5, Math.round(meters / 5) * 5) : Math.round(meters / 10) * 10;
    return `${rounded} 米`;
  }
  return `${(meters / 1000).toFixed(1)} 公里`;
}

export function formatShortKm(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '0 米';
  if (meters < 1000) return `${Math.round(meters)} 米`;
  return `${(meters / 1000).toFixed(1)} 公里`;
}

/* ============================================================================
   1. NOMINATIM HONG KONG PLACE SEARCH (Zero Hardcoded Coordinates)
   ============================================================================ */
export async function searchHKPlaces(query) {
  const q = (query || '').trim();
  if (!q) return [];

  const qLower = q.toLowerCase();

  let cache = {};
  try {
    cache = JSON.parse(localStorage.getItem(SEARCH_CACHE_KEY) || '{}');
  } catch (_) {
    cache = {};
  }

  if (cache[qLower] && Date.now() - cache[qLower].ts < 1000 * 60 * 60 * 24) {
    return cache[qLower].items;
  }

  const wait = Math.max(0, 650 - (Date.now() - lastNominatimTime));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatimTime = Date.now();

  try {
    const params = new URLSearchParams({
      q,
      format: 'jsonv2',
      countrycodes: 'hk',
      addressdetails: '1',
      limit: '8',
      'accept-language': 'zh-HK,zh-TW,zh,en'
    });
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
    const data = await res.json();

    const remoteItems = data
      .filter((item) => {
        // Strictly reject motorways / trunks / steps
        if (item.class === 'highway' && FORBIDDEN_HIGHWAY_REGEX.test(item.type || '')) {
          return false;
        }
        return Number.isFinite(parseFloat(item.lat)) && Number.isFinite(parseFloat(item.lon));
      })
      .map((item) => {
        const displayParts = (item.display_name || '').split(',').map((s) => s.trim());
        const title = item.name || displayParts[0] || q;
        const sub = displayParts.slice(1, 4).join(' · ') || '香港';
        const isCycle = /單車|海濱|長廊|cycle|promenade|park/i.test(title) || item.type === 'cycleway';
        const isEstate =
          /灣|苑|邨|閣|居|臺|中心|廣場|豪庭|軒|翠|estate|apartments|residential/i.test(title) ||
          item.class === 'building' ||
          item.type === 'residential';
        return {
          name: title,
          sub,
          lat: parseFloat(item.lat),
          lng: parseFloat(item.lon),
          category: isCycle ? 'cycle' : isEstate ? 'estate' : 'landmark'
        };
      });

    cache[qLower] = { ts: Date.now(), items: remoteItems };
    try {
      const keys = Object.keys(cache);
      if (keys.length > 40) delete cache[keys[0]];
      localStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify(cache));
    } catch (_) {
      // Ignore quota
    }

    return remoteItems;
  } catch (err) {
    console.warn('[Search] Nominatim error:', err.message);
    return [];
  }
}

export async function reverseGeocodeHK(lat, lng) {
  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lng),
      format: 'jsonv2',
      'accept-language': 'zh-HK,zh-TW,en'
    });
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params.toString()}`);
    if (!res.ok) throw new Error('Reverse geocode failed');
    const data = await res.json();
    const addr = data.address || {};
    return (
      data.name ||
      addr.road ||
      addr.neighbourhood ||
      addr.suburb ||
      addr.city_district ||
      `${lat.toFixed(4)}, ${lng.toFixed(4)}`
    );
  } catch (_) {
    return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  }
}

/**
 * UNIVERSAL 4-STEP SPATIAL PIPELINE (Works for ANY location in Hong Kong — zero hardcoded coords):
 *  1. Query Overpass within 150m for `entrance=main|yes`, `barrier=gate`, `building` polygons,
 *     and legal non-motorway `highway` roads/cycleways.
 *  2. Dynamically determine the street/cycleway-facing main gate:
 *     - Priority A: OSM `entrance=main` / `entrance=yes` / `barrier=gate` closest to legal road/cycleway.
 *     - Priority B: Building polygon boundary (`turf.polygonToLine`) point closest to nearest
 *       cycleway or estate road (`turf.nearestPointOnLine`).
 *  3. Anti-Ocean & Anti-Highway Clamp (100m):
 *     - Clamp target onto legal road/cycleway within 100m (excluding motorways/trunks/water).
 *     - If NO land road or building exists within 100m (e.g., ocean click), pull cleanly to
 *       nearest shoreline cycleway from IndexedDB and flag `clampedFromWater = true`.
 */
export async function resolveUniversalGateLocation(lat, lng, options = {}) {
  const { officialTracksGeoJSON = null, sharedTracksGeoJSON = null } = options;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { lat, lng, aligned: false, clampedFromWater: false, label: '' };
  }

  const cacheKey = `${lat.toFixed(4)}_${lng.toFixed(4)}`;
  let cache = {};
  try {
    cache = JSON.parse(localStorage.getItem(SPATIAL_GATE_CACHE_KEY) || '{}');
    if (cache[cacheKey] && Date.now() - cache[cacheKey].ts < 1000 * 60 * 60 * 24) {
      return cache[cacheKey].result;
    }
  } catch (_) {
    cache = {};
  }

  const indexedDedicated = extractLineFeaturesWithBBox(officialTracksGeoJSON);
  const indexedShared = extractLineFeaturesWithBBox(sharedTracksGeoJSON);
  const localCycleLines = [...indexedDedicated, ...indexedShared];

  // Step 1: Query 150m Overpass context (entrances, gates, buildings, legal non-motorway roads)
  const query = `
[out:json][timeout:12];
(
  node["entrance"~"main|yes"](around:150,${lat.toFixed(6)},${lng.toFixed(6)});
  node["barrier"="gate"](around:150,${lat.toFixed(6)},${lng.toFixed(6)});
  way["building"](around:150,${lat.toFixed(6)},${lng.toFixed(6)});
  way["highway"]["highway"!~"motorway|trunk|motorway_link|trunk_link|steps|proposed|construction"](around:150,${lat.toFixed(6)},${lng.toFixed(6)});
);
out geom;
`;

  let elements = [];
  for (const mirror of OVERPASS_SPATIAL_MIRRORS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), mirror.timeoutMs);
      const res = await fetch(mirror.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', Accept: 'application/json' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const text = await res.text();
      if (!text.trim().startsWith('{')) continue;
      const json = JSON.parse(text);
      if (Array.isArray(json.elements)) {
        elements = json.elements;
        break;
      }
    } catch (_) {
      // Try next mirror
    }
  }

  const entrances = [];
  const buildings = [];
  const legalRoads = [];

  for (const el of elements) {
    const tags = el.tags || {};
    if (el.type === 'node' && Number.isFinite(el.lat) && Number.isFinite(el.lon)) {
      if (tags.entrance === 'main' || tags.entrance === 'yes' || tags.barrier === 'gate') {
        entrances.push({
          lat: el.lat,
          lng: el.lon,
          priority: tags.entrance === 'main' ? 100 : tags.entrance === 'yes' ? 75 : 55,
          label:
            tags['name:zh'] ||
            tags.name ||
            (tags.entrance === 'main' ? '大廈／屋苑正門' : tags.entrance === 'yes' ? '建築物出入口' : '屋苑閘口')
        });
      }
    } else if (el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2) {
      const coords = el.geometry
        .filter((pt) => pt && Number.isFinite(pt.lon) && Number.isFinite(pt.lat))
        .map((pt) => [pt.lon, pt.lat]);
      if (coords.length < 2) continue;

      if (tags.building && coords.length >= 4) {
        // Ensure closed ring for Turf polygon
        const first = coords[0];
        const last = coords[coords.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) coords.push(first);
        buildings.push({ coords, name: tags['name:zh'] || tags.name || '建築物' });
      } else if (tags.highway && !FORBIDDEN_HIGHWAY_REGEX.test(tags.highway)) {
        legalRoads.push({
          coords,
          highway: tags.highway,
          turfLine: typeof turf !== 'undefined' ? turf.lineString(coords) : null
        });
      }
    }
  }

  const allLegalLines = [
    ...localCycleLines.map((l) => ({ turfLine: l.turfLine, isCycle: true })),
    ...legalRoads.filter((r) => r.turfLine).map((r) => ({ turfLine: r.turfLine, isCycle: r.highway === 'cycleway' }))
  ].filter((x) => x.turfLine);

  const nearestRoadInfo = (pLat, pLng) => {
    if (typeof turf === 'undefined' || allLegalLines.length === 0) return { dist: Infinity, coord: null };
    const pt = turf.point([pLng, pLat]);
    let bestD = Infinity;
    let bestC = null;
    for (const ln of allLegalLines) {
      const n = turf.nearestPointOnLine(ln.turfLine, pt, { units: 'meters' });
      const d = n.properties?.dist;
      const weighted = ln.isCycle ? d * 0.85 : d;
      if (Number.isFinite(d) && weighted < bestD) {
        bestD = d;
        bestC = n.geometry.coordinates;
      }
    }
    return { dist: bestD, coord: bestC };
  };

  let result = { lat, lng, aligned: false, clampedFromWater: false, label: '' };

  // Step 2A: Best OSM entrance/gate node facing a legal road or cycleway
  if (entrances.length > 0 && allLegalLines.length > 0) {
    let bestEnt = null;
    let bestScore = -Infinity;
    for (const e of entrances) {
      const rInfo = nearestRoadInfo(e.lat, e.lng);
      if (rInfo.dist > 100) continue; // Ignore isolated/unreachable courtyard nodes
      const dTarget = haversineMeters(lat, lng, e.lat, e.lng);
      const score = e.priority - rInfo.dist * 0.7 - dTarget * 0.25;
      if (score > bestScore) {
        bestScore = score;
        bestEnt = e;
      }
    }
    if (bestEnt) {
      result = {
        lat: bestEnt.lat,
        lng: bestEnt.lng,
        aligned: true,
        clampedFromWater: false,
        label: bestEnt.label
      };
    }
  }

  // Step 2B: If no entrance node, compute Building Polygon Edge closest to nearest cycleway/road via turf.polygonToLine
  if (!result.aligned && buildings.length > 0 && allLegalLines.length > 0 && typeof turf !== 'undefined') {
    const targetPt = turf.point([lng, lat]);
    let bestBldg = null;
    let bestBldgDist = Infinity;

    for (const b of buildings) {
      try {
        const poly = turf.polygon([b.coords]);
        const inside = turf.booleanPointInPolygon(targetPt, poly);
        const outline = turf.polygonToLine(poly);
        const outlineLine = outline.type === 'FeatureCollection' ? outline.features[0] : outline;
        const d = inside ? 0 : turf.pointToLineDistance(targetPt, outlineLine, { units: 'meters' });
        if (d < bestBldgDist) {
          bestBldgDist = d;
          bestBldg = { outlineLine, name: b.name };
        }
      } catch (_) {
        // Skip malformed building geometry
      }
    }

    if (bestBldg && bestBldgDist <= 90) {
      // Find the point on the building's outer perimeter closest to any legal road/cycleway
      const outlineCoords = bestBldg.outlineLine.geometry?.coordinates || [];
      let bestGateCoord = null;
      let bestGateRoadDist = Infinity;

      for (const c of outlineCoords) {
        const rInfo = nearestRoadInfo(c[1], c[0]);
        if (rInfo.dist < bestGateRoadDist) {
          bestGateRoadDist = rInfo.dist;
          bestGateCoord = c;
        }
      }

      if (bestGateCoord && bestGateRoadDist <= 100) {
        result = {
          lat: bestGateCoord[1],
          lng: bestGateCoord[0],
          aligned: true,
          clampedFromWater: false,
          label: `${bestBldg.name}臨路大門`
        };
      }
    }
  }

  // Step 3: Mandatory Anti-Ocean & Anti-Highway Land Clamp (100m legal road/cycleway check)
  const checkRoad = nearestRoadInfo(result.lat, result.lng);
  if (checkRoad.dist <= 100 && checkRoad.coord) {
    // If not already aligned to a building gate and > 15m off any road (e.g. highway median/park center), clamp to road edge
    if (!result.aligned && checkRoad.dist > 15) {
      result = {
        lat: checkRoad.coord[1],
        lng: checkRoad.coord[0],
        aligned: true,
        clampedFromWater: false,
        label: '最近合法單車徑／地面道路入口'
      };
    }
  } else if (buildings.length === 0 && legalRoads.length === 0) {
    // No land roads or buildings within 150m -> Ocean / Water / Off-road area!
    // Pull safely back to nearest shoreline cycleway from IndexedDB (never draw cross-water lines!)
    const shoreSnap = snapPointToCycleway({ lat, lng }, localCycleLines, 2500);
    if (shoreSnap.snapped) {
      result = {
        lat: shoreSnap.lat,
        lng: shoreSnap.lng,
        aligned: true,
        clampedFromWater: true,
        label: '最近岸邊單車徑'
      };
      console.warn(
        `[Spatial Pipeline] 🌊 偵測到水域／無路區，已自動吸附至最近岸邊單車徑 (${shoreSnap.lat.toFixed(5)}, ${shoreSnap.lng.toFixed(5)})`
      );
    }
  }

  cache[cacheKey] = { ts: Date.now(), result };
  try {
    const keys = Object.keys(cache);
    if (keys.length > 60) delete cache[keys[0]];
    localStorage.setItem(SPATIAL_GATE_CACHE_KEY, JSON.stringify(cache));
  } catch (_) {
    // Ignore
  }

  return result;
}

/* ============================================================================
   2. TURF.JS SPATIAL HELPERS: SNAP TO CYCLEWAY (150m) & REAL 12m COVERAGE
   ============================================================================ */
function extractLineFeaturesWithBBox(geoJSON) {
  const result = [];
  if (!geoJSON || !Array.isArray(geoJSON.features)) return result;

  for (const f of geoJSON.features) {
    const g = f.geometry;
    if (!g) continue;
    const lines =
      g.type === 'LineString'
        ? [g.coordinates]
        : g.type === 'MultiLineString'
        ? g.coordinates
        : [];
    for (const coords of lines) {
      if (!Array.isArray(coords) || coords.length < 2) continue;
      let minLng = Infinity,
        maxLng = -Infinity,
        minLat = Infinity,
        maxLat = -Infinity;
      for (const c of coords) {
        if (c[0] < minLng) minLng = c[0];
        if (c[0] > maxLng) maxLng = c[0];
        if (c[1] < minLat) minLat = c[1];
        if (c[1] > maxLat) maxLat = c[1];
      }
      result.push({
        coords,
        name: f.properties?.name || '單車徑',
        bbox: [minLng, minLat, maxLng, maxLat],
        turfLine: typeof turf !== 'undefined' ? turf.lineString(coords) : null
      });
    }
  }
  return result;
}

/**
 * Snap a waypoint (Start / Mid / End) onto the nearest cycleway within `maxRadiusMeters` (150m)
 * using Turf.js `turf.nearestPointOnLine`.
 */
function snapPointToCycleway(point, indexedTracks, maxRadiusMeters = 150) {
  if (!indexedTracks || indexedTracks.length === 0 || typeof turf === 'undefined') {
    return { snapped: false, lat: point.lat, lng: point.lng, snapDistMeters: Infinity };
  }

  const degBuf = maxRadiusMeters / 100000 + 0.0005;
  const pt = turf.point([point.lng, point.lat]);
  let bestDist = maxRadiusMeters;
  let bestCoord = null;

  for (const tr of indexedTracks) {
    const [minLng, minLat, maxLng, maxLat] = tr.bbox;
    if (
      point.lng < minLng - degBuf ||
      point.lng > maxLng + degBuf ||
      point.lat < minLat - degBuf ||
      point.lat > maxLat + degBuf
    ) {
      continue;
    }
    const nearest = turf.nearestPointOnLine(tr.turfLine, pt, { units: 'meters' });
    const d = nearest.properties?.dist;
    if (Number.isFinite(d) && d <= bestDist) {
      bestDist = d;
      bestCoord = nearest.geometry.coordinates;
    }
  }

  if (bestCoord) {
    return {
      snapped: true,
      lat: bestCoord[1],
      lng: bestCoord[0],
      snapDistMeters: Math.round(bestDist)
    };
  }
  return { snapped: false, lat: point.lat, lng: point.lng, snapDistMeters: Infinity };
}

/**
 * Compute TRUE cycleway coverage (%) by checking every route segment midpoint against
 * IndexedDB official/OSM cycleways using `turf.pointToLineDistance <= 12m`.
 * Also returns GeoJSON of non-cycleway (road connector) segments for orange dashed warning overlay.
 */
function computeRealCyclewayCoverage(routeCoords, officialTracksGeoJSON, sharedTracksGeoJSON) {
  if (!routeCoords || routeCoords.length < 2) {
    return { coveragePct: 0, cycleDistMeters: 0, totalDistMeters: 0, roadWarningGeoJSON: emptyFC() };
  }

  const dedicatedLines = extractLineFeaturesWithBBox(officialTracksGeoJSON);
  const sharedLines = extractLineFeaturesWithBBox(sharedTracksGeoJSON);
  const allTrackLines = [...dedicatedLines, ...sharedLines];

  if (allTrackLines.length === 0 || typeof turf === 'undefined') {
    return { coveragePct: 0, cycleDistMeters: 0, totalDistMeters: 0, roadWarningGeoJSON: emptyFC() };
  }

  const THRESHOLD_METERS = 12;
  const degBuf = 0.00035; // ~35m fast bbox pre-filter
  let totalDist = 0;
  let cycleDist = 0;

  const roadRuns = [];
  let currentRoadRun = null;

  for (let i = 1; i < routeCoords.length; i++) {
    const a = routeCoords[i - 1];
    const b = routeCoords[i];
    const segLen = haversineMeters(a[1], a[0], b[1], b[0]);
    if (segLen < 0.2) continue;
    totalDist += segLen;

    const midLng = (a[0] + b[0]) / 2;
    const midLat = (a[1] + b[1]) / 2;
    const midPt = turf.point([midLng, midLat]);

    let onCycleway = false;
    for (const tr of allTrackLines) {
      const [minLng, minLat, maxLng, maxLat] = tr.bbox;
      if (
        midLng < minLng - degBuf ||
        midLng > maxLng + degBuf ||
        midLat < minLat - degBuf ||
        midLat > maxLat + degBuf
      ) {
        continue;
      }
      const distM = turf.pointToLineDistance(midPt, tr.turfLine, { units: 'meters' });
      if (distM <= THRESHOLD_METERS) {
        onCycleway = true;
        break;
      }
    }

    if (onCycleway) {
      cycleDist += segLen;
      if (currentRoadRun) {
        roadRuns.push(currentRoadRun);
        currentRoadRun = null;
      }
    } else {
      if (!currentRoadRun) {
        currentRoadRun = [a, b];
      } else {
        currentRoadRun.push(b);
      }
    }
  }
  if (currentRoadRun) roadRuns.push(currentRoadRun);

  const coveragePct = totalDist > 0 ? Math.min(100, Math.max(0, Math.round((cycleDist / totalDist) * 100))) : 0;
  const roadWarningGeoJSON = {
    type: 'FeatureCollection',
    features: roadRuns
      .filter((coords) => coords.length >= 2)
      .map((coords) => ({
        type: 'Feature',
        properties: { warning: '一般馬路接駁段，請注意車輛' },
        geometry: { type: 'LineString', coordinates: coords }
      }))
  };

  return {
    coveragePct,
    cycleDistMeters: Math.round(cycleDist),
    totalDistMeters: Math.round(totalDist),
    roadWarningGeoJSON
  };
}

function emptyFC() {
  return { type: 'FeatureCollection', features: [] };
}

/* ============================================================================
   3. CLIENT-SIDE CYCLEWAY A* GRAPH ROUTER (30m DENSIFY + 35m/60m ALL-NODE BRIDGE)
   ============================================================================ */
function densifyCoords(coords, maxSegmentMeters = 30) {
  if (!coords || coords.length < 2) return coords || [];
  const out = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const cur = coords[i];
    const d = haversineMeters(prev[1], prev[0], cur[1], cur[0]);
    if (d > maxSegmentMeters) {
      const steps = Math.ceil(d / maxSegmentMeters);
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
      }
    }
    out.push(cur);
  }
  return out;
}

function buildCyclewayGraph(dedicatedTracks, sharedTracks = [], bridgeMeters = 35) {
  const totalFeatureSig = `${dedicatedTracks.length}_${sharedTracks.length}_${bridgeMeters}`;
  if (cachedCyclewayGraph && cachedGraphFeatureCount === totalFeatureSig) {
    return cachedCyclewayGraph;
  }

  const nodes = []; // { id, lng, lat, trackIds: Set, edges: [{ to, weight, name }] }
  const nodeKeyMap = new Map();
  const cellIndex = new Map();
  const CELL_SIZE = bridgeMeters > 45 ? 0.00062 : 0.00038;

  const getCellKey = (lng, lat) => `${Math.floor(lng / CELL_SIZE)}_${Math.floor(lat / CELL_SIZE)}`;

  const getOrCreateNode = (lng, lat, trackId) => {
    // Merge vertices within ~1.5m
    const key = `${Math.round(lng * 80000)}_${Math.round(lat * 80000)}`;
    if (nodeKeyMap.has(key)) {
      const existingId = nodeKeyMap.get(key);
      nodes[existingId].trackIds.add(trackId);
      return existingId;
    }
    const id = nodes.length;
    const node = { id, lng, lat, trackIds: new Set([trackId]), edges: [] };
    nodes.push(node);
    nodeKeyMap.set(key, id);

    const ck = getCellKey(lng, lat);
    if (!cellIndex.has(ck)) cellIndex.set(ck, []);
    cellIndex.get(ck).push(id);
    return id;
  };

  const addEdge = (u, v, weight, name) => {
    if (u === v) return;
    nodes[u].edges.push({ to: v, weight, name });
    nodes[v].edges.push({ to: u, weight, name });
  };

  let trackCounter = 0;

  const ingestTrackList = (trackList, weightMultiplier) => {
    for (const tr of trackList) {
      const tid = trackCounter++;
      const dense = densifyCoords(tr.coords, 30);
      let prevId = null;
      for (let i = 0; i < dense.length; i++) {
        const [lng, lat] = dense[i];
        const id = getOrCreateNode(lng, lat, tid);
        if (prevId !== null && prevId !== id) {
          const d = haversineMeters(nodes[prevId].lat, nodes[prevId].lng, lat, lng);
          addEdge(prevId, id, d * weightMultiplier, tr.name);
        }
        prevId = id;
      }
    }
  };

  // Dedicated green cycleways: weight = actual distance * 1.0
  ingestTrackList(dedicatedTracks, 1.0);
  // Shared waterfront/estate cycle links: slight 1.25x weight so dedicated green tracks win
  ingestTrackList(sharedTracks, 1.25);

  // Bridge ANY nearby nodes across different tracks within `bridgeMeters` (parallel lanes, crossings, junctions)
  // Weight = straight-line distance * 1.8; cap to closest 3 cross-track neighbors per node for speed
  const bridgedPairs = new Set();
  const sharesTrack = (a, b) => {
    for (const t of a.trackIds) {
      if (b.trackIds.has(t)) return true;
    }
    return false;
  };

  for (let u = 0; u < nodes.length; u++) {
    const nu = nodes[u];
    const cx = Math.floor(nu.lng / CELL_SIZE);
    const cy = Math.floor(nu.lat / CELL_SIZE);
    const nearby = [];

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = cellIndex.get(`${cx + dx}_${cy + dy}`);
        if (!bucket) continue;
        for (const v of bucket) {
          if (v <= u) continue;
          const nv = nodes[v];
          if (sharesTrack(nu, nv)) continue;
          const d = haversineMeters(nu.lat, nu.lng, nv.lat, nv.lng);
          if (d <= bridgeMeters) {
            nearby.push({ v, d });
          }
        }
      }
    }

    if (nearby.length > 0) {
      nearby.sort((a, b) => a.d - b.d);
      const limit = Math.min(3, nearby.length);
      for (let k = 0; k < limit; k++) {
        const { v, d } = nearby[k];
        const pairKey = `${u}_${v}`;
        if (!bridgedPairs.has(pairKey)) {
          bridgedPairs.add(pairKey);
          addEdge(u, v, d * 1.8, '單車徑過路處');
        }
      }
    }
  }

  console.log(
    `[Routing] Built Densified Cycleway Graph (<=30m nodes, <=${bridgeMeters}m cross-bridges): ${nodes.length} nodes, ${bridgedPairs.size} bridges`
  );

  cachedCyclewayGraph = { nodes, cellIndex, CELL_SIZE };
  cachedGraphFeatureCount = totalFeatureSig;
  return cachedCyclewayGraph;
}

function findNearestGraphNode(graph, lat, lng, maxDistMeters = 300) {
  const { nodes, cellIndex, CELL_SIZE } = graph;
  const cx = Math.floor(lng / CELL_SIZE);
  const cy = Math.floor(lat / CELL_SIZE);
  const radiusCells = Math.ceil(maxDistMeters / 45);

  let bestId = -1;
  let bestDist = maxDistMeters;
  for (let dx = -radiusCells; dx <= radiusCells; dx++) {
    for (let dy = -radiusCells; dy <= radiusCells; dy++) {
      const bucket = cellIndex.get(`${cx + dx}_${cy + dy}`);
      if (!bucket) continue;
      for (const id of bucket) {
        const d = haversineMeters(lat, lng, nodes[id].lat, nodes[id].lng);
        if (d < bestDist) {
          bestDist = d;
          bestId = id;
        }
      }
    }
  }
  return bestId;
}

/**
 * Run A* search on the local HK Cycleway Graph between S_cycle and E_cycle (within 300m of waypoints).
 * Returns { coords, distanceMeters, startNodeCoord, endNodeCoord } or null if disconnected.
 */
function findLocalCyclewayPath(graph, startPt, endPt) {
  if (!graph || graph.nodes.length === 0) return null;

  const startId = findNearestGraphNode(graph, startPt.lat, startPt.lng, 300);
  const endId = findNearestGraphNode(graph, endPt.lat, endPt.lng, 300);
  if (startId < 0 || endId < 0 || startId === endId) return null;

  const { nodes } = graph;
  const endNode = nodes[endId];

  // Binary min-heap for fast A*
  const heap = [];
  const push = (item) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].f <= heap[i].f) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      while (true) {
        let l = (i << 1) + 1;
        let r = l + 1;
        let s = i;
        if (l < heap.length && heap[l].f < heap[s].f) s = l;
        if (r < heap.length && heap[r].f < heap[s].f) s = r;
        if (s === i) break;
        [heap[i], heap[s]] = [heap[s], heap[i]];
        i = s;
      }
    }
    return top;
  };

  const gScore = new Float64Array(nodes.length).fill(Infinity);
  const cameFrom = new Int32Array(nodes.length).fill(-1);
  const closed = new Uint8Array(nodes.length);

  gScore[startId] = 0;
  push({ id: startId, f: haversineMeters(nodes[startId].lat, nodes[startId].lng, endNode.lat, endNode.lng) });

  let iterations = 0;
  const MAX_ITER = 80000;

  while (heap.length > 0 && iterations++ < MAX_ITER) {
    const cur = pop();
    if (cur.id === endId) {
      const coords = [];
      let curr = endId;
      while (curr !== -1) {
        coords.push([nodes[curr].lng, nodes[curr].lat]);
        curr = cameFrom[curr];
      }
      coords.reverse();
      let dist = 0;
      for (let i = 1; i < coords.length; i++) {
        dist += haversineMeters(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
      }
      return { coords, distanceMeters: dist };
    }

    if (closed[cur.id]) continue;
    closed[cur.id] = 1;

    for (const edge of nodes[cur.id].edges) {
      if (closed[edge.to]) continue;
      const tentativeG = gScore[cur.id] + edge.weight;
      if (tentativeG < gScore[edge.to]) {
        cameFrom[edge.to] = cur.id;
        gScore[edge.to] = tentativeG;
        const h = haversineMeters(nodes[edge.to].lat, nodes[edge.to].lng, endNode.lat, endNode.lng);
        push({ id: edge.to, f: tentativeG + h });
      }
    }
  }

  return null;
}

/**
 * Fetch a real ground Last-Mile connector (Origin -> S_cycle or E_cycle -> Gate)
 * along actual roads/footpaths (OSRM foot/bike).
 * Strict anti-cross-water rule: NEVER draw a straight line > 150m across water/unmapped gaps!
 */
async function buildLastMileConnector(fromCoord, toCoord) {
  const dist = haversineMeters(fromCoord[1], fromCoord[0], toCoord[1], toCoord[0]);
  if (dist <= 10) return [fromCoord, toCoord];

  const endpoints = [
    `https://routing.openstreetmap.de/routed-foot/route/v1/driving/${fromCoord[0].toFixed(6)},${fromCoord[1].toFixed(6)};${toCoord[0].toFixed(6)},${toCoord[1].toFixed(6)}?overview=full&geometries=geojson`,
    `https://routing.openstreetmap.de/routed-bike/route/v1/driving/${fromCoord[0].toFixed(6)},${fromCoord[1].toFixed(6)};${toCoord[0].toFixed(6)},${toCoord[1].toFixed(6)}?overview=full&geometries=geojson`
  ];

  for (const url of endpoints) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3200) });
      if (res.ok) {
        const data = await res.json();
        const coords = data?.routes?.[0]?.geometry?.coordinates;
        if (Array.isArray(coords) && coords.length >= 2) {
          return coords;
        }
      }
    } catch (_) {
      // Try next profile
    }
  }

  // Strictly refuse straight-line jumps > 150m so no line can ever cut across water!
  if (dist > 150) {
    console.warn(`[Routing] 🚫 攔截超長直線接駁（${Math.round(dist)}m > 150m），保留於岸邊單車徑端點`);
    return [];
  }
  return [fromCoord, toCoord];
}

/**
 * Generate clean Cantonese turn-by-turn steps from a local cycleway polyline.
 */
function buildStepsFromCyclewayCoords(coords, legIdx, totalLegs, waypointNames) {
  const steps = [];
  if (!coords || coords.length < 2) return steps;

  const departVisual = getManeuverVisual('depart', 'straight');
  steps.push({
    legIndex: legIdx,
    instruction: legIdx === 0 ? '出發，沿香港專用單車徑前行' : `離開中途點 ${legIdx}，沿單車徑前行`,
    roadName: '專用單車徑',
    distanceMeters: 0,
    type: 'depart',
    modifier: 'straight',
    location: { lng: coords[0][0], lat: coords[0][1] },
    emoji: departVisual.emoji,
    svg: departVisual.svg
  });

  let accumDist = 0;
  let lastTurnIdx = 0;

  for (let i = 1; i < coords.length - 1; i++) {
    const prev = coords[i - 1];
    const cur = coords[i];
    const next = coords[i + 1];
    accumDist += haversineMeters(prev[1], prev[0], cur[1], cur[0]);

    if (accumDist < 35) continue;

    const b1 = computeBearing(prev[1], prev[0], cur[1], cur[0]);
    const b2 = computeBearing(cur[1], cur[0], next[1], next[0]);
    let delta = ((b2 - b1 + 540) % 360) - 180; // -180 to +180

    if (Math.abs(delta) >= 48) {
      steps[steps.length - 1].distanceMeters = Math.round(accumDist);
      const modifier = delta < -95 ? 'sharp left' : delta < 0 ? 'left' : delta > 95 ? 'sharp right' : 'right';
      const action = delta < 0 ? '轉左沿單車徑行' : '轉右沿單車徑行';
      const vis = getManeuverVisual('turn', modifier);
      steps.push({
        legIndex: legIdx,
        instruction: action,
        roadName: '專用單車徑',
        distanceMeters: 0,
        type: 'turn',
        modifier,
        location: { lng: cur[0], lat: cur[1] },
        emoji: vis.emoji,
        svg: vis.svg
      });
      accumDist = 0;
      lastTurnIdx = i;
    }
  }

  // Final segment distance into arrival
  const lastSeg = haversineMeters(
    coords[coords.length - 2][1],
    coords[coords.length - 2][0],
    coords[coords.length - 1][1],
    coords[coords.length - 1][0]
  );
  steps[steps.length - 1].distanceMeters = Math.round(accumDist + lastSeg);

  const targetName =
    waypointNames[legIdx + 1] || (legIdx === totalLegs - 1 ? '終點' : `中途點 ${legIdx + 1}`);
  const arriveVisual = getManeuverVisual('arrive', 'straight');
  steps.push({
    legIndex: legIdx,
    instruction:
      legIdx < totalLegs - 1
        ? `已經到達中途點 ${legIdx + 1}：${targetName}`
        : `已經到達目的地大門附近：${targetName}`,
    roadName: targetName,
    distanceMeters: 0,
    type: 'arrive',
    modifier: 'straight',
    location: { lng: coords[coords.length - 1][0], lat: coords[coords.length - 1][1] },
    emoji: arriveVisual.emoji,
    svg: arriveVisual.svg
  });

  return steps;
}

/* ============================================================================
   4. VALHALLA BICYCLE ROUTING ENGINE (use_roads=0.05 strict / 0.45 delivery)
   ============================================================================ */
function decodePolyline6(str) {
  let index = 0;
  let lat = 0;
  let lng = 0;
  const coordinates = [];
  const factor = 1e6;

  while (index < str.length) {
    let shift = 0;
    let result = 0;
    let byte;
    do {
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const deltaLat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += deltaLat;

    shift = 0;
    result = 0;
    do {
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const deltaLng = result & 1 ? ~(result >> 1) : result >> 1;
    lng += deltaLng;

    coordinates.push([lng / factor, lat / factor]);
  }
  return coordinates;
}

function mapValhallaManeuver(valhallaType) {
  // Valhalla maneuver type codes: https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference/
  switch (valhallaType) {
    case 1:
    case 2:
    case 3:
      return { type: 'depart', modifier: 'straight', action: '出發' };
    case 4:
    case 5:
    case 6:
      return { type: 'arrive', modifier: 'straight', action: '到達' };
    case 9:
      return { type: 'turn', modifier: 'slight right', action: '靠右行' };
    case 10:
      return { type: 'turn', modifier: 'right', action: '轉右' };
    case 11:
      return { type: 'turn', modifier: 'sharp right', action: '急轉右' };
    case 12:
    case 13:
      return { type: 'turn', modifier: 'uturn', action: '掉頭' };
    case 14:
      return { type: 'turn', modifier: 'sharp left', action: '急轉左' };
    case 15:
      return { type: 'turn', modifier: 'left', action: '轉左' };
    case 16:
      return { type: 'turn', modifier: 'slight left', action: '靠左行' };
    case 26:
    case 27:
      return { type: 'roundabout', modifier: 'straight', action: '駛入迴旋處' };
    default:
      return { type: 'continue', modifier: 'straight', action: '繼續直行' };
  }
}

async function fetchValhallaLeg(fromPt, toPt, mode, legIdx, totalLegs, waypointNames) {
  const bicycleOpts =
    mode === 'delivery_fast'
      ? { bicycle_type: 'Hybrid', use_roads: 0.45, use_tracks: 0.85, use_hills: 0.5, avoid_bad_surfaces: 0.3 }
      : mode === 'flat_route'
      ? { bicycle_type: 'City', use_roads: 0.1, use_tracks: 1.0, use_hills: 0.0, avoid_bad_surfaces: 0.6 }
      : { bicycle_type: 'City', use_roads: 0.05, use_tracks: 1.0, use_hills: 0.25, avoid_bad_surfaces: 0.5 };

  const body = {
    locations: [
      { lat: fromPt.lat, lon: fromPt.lng, type: 'break' },
      { lat: toPt.lat, lon: toPt.lng, type: 'break' }
    ],
    costing: 'bicycle',
    costing_options: { bicycle: bicycleOpts },
    directions_options: { units: 'kilometers', language: 'zh-TW' }
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9500);
  const res = await fetch('https://valhalla1.openstreetmap.de/route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: controller.signal
  });
  clearTimeout(timer);
  if (!res.ok) throw new Error(`Valhalla HTTP ${res.status}`);
  const data = await res.json();
  const leg = data?.trip?.legs?.[0];
  if (!leg || !leg.shape) throw new Error('Valhalla empty leg');

  const coords = decodePolyline6(leg.shape);
  const distanceMeters = Math.round((leg.summary?.length || 0) * 1000);
  const steps = (leg.maneuvers || []).map((m) => {
    const mapped = mapValhallaManeuver(m.type);
    const street = Array.isArray(m.street_names) && m.street_names.length > 0 ? m.street_names[0] : '';
    const vis = getManeuverVisual(mapped.type, mapped.modifier);
    const ptIdx = Math.min(coords.length - 1, Math.max(0, m.begin_shape_index || 0));
    const loc = coords[ptIdx] || [fromPt.lng, fromPt.lat];

    let instruction = '';
    if (mapped.type === 'arrive') {
      const targetName =
        waypointNames[legIdx + 1] || (legIdx === totalLegs - 1 ? '目的地' : `中途點 ${legIdx + 1}`);
      instruction =
        legIdx < totalLegs - 1
          ? `已經到達中途點 ${legIdx + 1}：${targetName}`
          : `已經到達目的地大門附近：${targetName}`;
    } else if (mapped.type === 'depart') {
      instruction = street ? `出發，沿「${street}」行` : '出發，沿單車徑行';
    } else if (mapped.modifier === 'straight') {
      instruction = street ? `沿「${street}」繼續直行` : '沿單車徑繼續直行';
    } else {
      instruction = street ? `${mapped.action}入「${street}」` : `${mapped.action}沿單車徑`;
    }

    return {
      legIndex: legIdx,
      instruction,
      roadName: street || '單車徑',
      distanceMeters: Math.round((m.length || 0) * 1000),
      type: mapped.type,
      modifier: mapped.modifier,
      location: { lng: loc[0], lat: loc[1] },
      emoji: vis.emoji,
      svg: vis.svg
    };
  });

  return { coords, distanceMeters, steps, engine: 'valhalla' };
}

/* ============================================================================
   5. ELEVATION & VISUAL HELPERS
   ============================================================================ */
async function estimateElevationGain(coords) {
  if (!coords || coords.length < 2) return 0;

  const maxSamples = 35;
  const step = Math.max(1, Math.floor((coords.length - 1) / (maxSamples - 1)));
  const sampled = [];
  for (let i = 0; i < coords.length; i += step) {
    sampled.push(coords[i]);
  }
  const last = coords[coords.length - 1];
  if (sampled[sampled.length - 1] !== last) sampled.push(last);

  try {
    const lats = sampled.map((c) => c[1].toFixed(5)).join(',');
    const lons = sampled.map((c) => c[0].toFixed(5)).join(',');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(
      `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) throw new Error('Elevation API error');
    const data = await res.json();
    if (Array.isArray(data.elevation) && data.elevation.length > 1) {
      let gain = 0;
      for (let i = 1; i < data.elevation.length; i++) {
        const diff = data.elevation[i] - data.elevation[i - 1];
        if (diff > 1.2) gain += diff;
      }
      return Math.round(gain);
    }
  } catch (_) {
    // Fallback
  }

  let fallbackDist = 0;
  for (let i = 1; i < sampled.length; i++) {
    fallbackDist += haversineMeters(sampled[i - 1][1], sampled[i - 1][0], sampled[i][1], sampled[i][0]);
  }
  return Math.max(3, Math.round((fallbackDist / 1000) * 3));
}

export function getManeuverVisual(type, modifier) {
  if (type === 'arrive') {
    return {
      emoji: '🏁',
      svg: '<svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>'
    };
  }
  if (modifier === 'left' || modifier === 'sharp left') {
    return {
      emoji: '↰',
      svg: '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>'
    };
  }
  if (modifier === 'slight left') {
    return {
      emoji: '↖',
      svg: '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17V7h10"/><path d="M17 17L7 7"/></svg>'
    };
  }
  if (modifier === 'right' || modifier === 'sharp right') {
    return {
      emoji: '↱',
      svg: '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14l5-5-5-5"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/></svg>'
    };
  }
  if (modifier === 'slight right') {
    return {
      emoji: '↗',
      svg: '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7h10v10"/><path d="M7 17L17 7"/></svg>'
    };
  }
  if (modifier === 'uturn') {
    return {
      emoji: '↩',
      svg: '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>'
    };
  }
  return {
    emoji: '↑',
    svg: '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>'
  };
}

/* ============================================================================
   6. MAIN MULTI-WAYPOINT ROUTE ORCHESTRATOR
   ============================================================================ */
export async function calculateMultiWaypointRoute(waypoints, options = {}) {
  const {
    mode = 'cycle_track',
    cruiseSpeedKmh = 16,
    officialTracksGeoJSON = null,
    sharedTracksGeoJSON = null
  } = options;

  const validPoints = waypoints.filter((w) => Number.isFinite(w.lat) && Number.isFinite(w.lng));
  if (validPoints.length < 2) {
    throw new Error('請至少設定「起點」及「終點」');
  }

  const indexedDedicated = extractLineFeaturesWithBBox(officialTracksGeoJSON);
  const indexedShared = extractLineFeaturesWithBBox(sharedTracksGeoJSON);
  const waypointNames = validPoints.map((p) => p.name);
  const totalLegs = validPoints.length - 1;

  // Step 1: In cycle_track mode, snap waypoints within 300m to nearest green cycleway (S_cycle / E_cycle)
  const anchors = validPoints.map((pt) => {
    if (mode === 'cycle_track' && indexedDedicated.length > 0) {
      const snap = snapPointToCycleway(pt, indexedDedicated, 300);
      if (snap.snapped) {
        console.log(`[Routing] 站點「${pt.name}」已吸附至最近單車徑（距離 ${snap.snapDistMeters}m）`);
        return { ...pt, lat: snap.lat, lng: snap.lng, origLat: pt.lat, origLng: pt.lng, snapped: true };
      }
    }
    return { ...pt, origLat: pt.lat, origLng: pt.lng, snapped: false };
  });

  // Build Local Cycleway A* Graph (30m densified nodes + 35m cross-bridges) once in cycle_track mode
  const localGraph35 =
    mode === 'cycle_track' && indexedDedicated.length > 0
      ? buildCyclewayGraph(indexedDedicated, indexedShared, 35)
      : null;

  const combinedCoords = [];
  const allSteps = [];
  const legSummaries = [];
  let totalDistanceMeters = 0;

  for (let legIdx = 0; legIdx < totalLegs; legIdx++) {
    const fromAnchor = anchors[legIdx];
    const toAnchor = anchors[legIdx + 1];
    let legResult = null;

    // Engine A (PRIMARY for cycle_track): Local Cycleway Graph A* Router with Detour Sanity Check
    if (mode === 'cycle_track' && localGraph35) {
      const directDist = haversineMeters(fromAnchor.lat, fromAnchor.lng, toAnchor.lat, toAnchor.lng);
      const maxSaneDist = directDist * 2.8 + 800;

      let localPath = findLocalCyclewayPath(localGraph35, fromAnchor, toAnchor);
      if (!localPath || localPath.distanceMeters > maxSaneDist) {
        if (localPath) {
          console.warn(
            `[Routing] 熔斷攔截異常繞路（A* ${Math.round(localPath.distanceMeters)}m > 上限 ${Math.round(maxSaneDist)}m），改以 60m 過路容差重算`
          );
        }
        const localGraph60 = buildCyclewayGraph(indexedDedicated, indexedShared, 60);
        const retryPath = findLocalCyclewayPath(localGraph60, fromAnchor, toAnchor);
        if (retryPath && retryPath.distanceMeters <= maxSaneDist) {
          localPath = retryPath;
        } else {
          localPath = null;
        }
      }

      if (localPath && localPath.coords.length >= 2) {
        console.log(
          `[Routing] Using Local Cycleway Graph (第 ${legIdx + 1} 段純單車徑主幹 ${Math.round(localPath.distanceMeters)}m，直線 ${Math.round(directDist)}m)`
        );
        const legSteps = buildStepsFromCyclewayCoords(localPath.coords, legIdx, totalLegs, waypointNames);
        legResult = {
          coords: localPath.coords,
          distanceMeters: Math.round(localPath.distanceMeters),
          steps: legSteps,
          engine: 'local_cycleway_astar'
        };
      }
    }

    // Engine B (Fallback only when local cycleway network is disconnected, or in delivery/flat mode)
    if (!legResult) {
      console.log(`[Routing] Fallback to External Router (第 ${legIdx + 1} 段, mode=${mode})`);
      try {
        legResult = await fetchValhallaLeg(fromAnchor, toAnchor, mode, legIdx, totalLegs, waypointNames);
      } catch (valErr) {
        console.warn('[Routing] Valhalla failed, trying OSRM emergency fallback:', valErr.message);
        legResult = await fetchOsrmEmergencyLeg(fromAnchor, toAnchor, legIdx, totalLegs, waypointNames);
      }
    }

    // Last-Mile connectors: Origin -> S_cycle and E_cycle -> Destination (rendered as orange-blue dashed)
    let legCoords = legResult.coords.slice();
    let extraLastMileDist = 0;

    if (legIdx === 0 && fromAnchor.snapped) {
      const dStart = haversineMeters(fromAnchor.origLat, fromAnchor.origLng, legCoords[0][1], legCoords[0][0]);
      if (dStart > 12) {
        const startConn = await buildLastMileConnector([fromAnchor.origLng, fromAnchor.origLat], legCoords[0]);
        if (startConn.length >= 2) {
          legCoords = [...startConn.slice(0, -1), ...legCoords];
          extraLastMileDist += Math.round(dStart);
        }
      }
    }
    if (legIdx === totalLegs - 1 && toAnchor.snapped) {
      const lastC = legCoords[legCoords.length - 1];
      const dEnd = haversineMeters(toAnchor.origLat, toAnchor.origLng, lastC[1], lastC[0]);
      if (dEnd > 12) {
        const endConn = await buildLastMileConnector(lastC, [toAnchor.origLng, toAnchor.origLat]);
        if (endConn.length >= 2) {
          legCoords = [...legCoords, ...endConn.slice(1)];
          extraLastMileDist += Math.round(dEnd);
        }
      }
    }

    if (combinedCoords.length > 0) {
      combinedCoords.push(...legCoords.slice(1));
    } else {
      combinedCoords.push(...legCoords);
    }

    const legTotalDist = legResult.distanceMeters + extraLastMileDist;
    totalDistanceMeters += legTotalDist;
    legSummaries.push({
      fromLabel: legIdx === 0 ? '起' : String(legIdx),
      toLabel: legIdx === totalLegs - 1 ? '終' : String(legIdx + 1),
      distanceMeters: legTotalDist
    });
    allSteps.push(...legResult.steps);
  }

  // Compute unified exact polyline total distance & attach monotonic `routeDistMeters` to every step
  const cumRouteDist = [0];
  for (let i = 1; i < combinedCoords.length; i++) {
    cumRouteDist.push(
      cumRouteDist[i - 1] +
        haversineMeters(combinedCoords[i - 1][1], combinedCoords[i - 1][0], combinedCoords[i][1], combinedCoords[i][0])
    );
  }
  const exactTotalRouteMeters = Math.round(cumRouteDist[cumRouteDist.length - 1] || totalDistanceMeters);

  let lastAssignedDist = 0;
  allSteps.forEach((step, sIdx) => {
    if (sIdx === 0) {
      step.routeDistMeters = 0;
      return;
    }
    if (sIdx === allSteps.length - 1) {
      step.routeDistMeters = exactTotalRouteMeters;
      return;
    }
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < combinedCoords.length; i++) {
      if (cumRouteDist[i] < lastAssignedDist - 5) continue;
      const d = haversineMeters(step.location.lat, step.location.lng, combinedCoords[i][1], combinedCoords[i][0]);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    step.routeDistMeters = Math.max(lastAssignedDist, Math.round(cumRouteDist[bestIdx] || lastAssignedDist));
    lastAssignedDist = step.routeDistMeters;
  });

  // Sync each step's display distanceMeters to match exact polyline delta
  for (let sIdx = 0; sIdx < allSteps.length - 1; sIdx++) {
    allSteps[sIdx].distanceMeters = Math.max(
      0,
      allSteps[sIdx + 1].routeDistMeters - allSteps[sIdx].routeDistMeters
    );
  }

  // Step 3: Real Turf.js <= 12m spatial cycleway coverage + Road Warning segments
  const realCoverage = computeRealCyclewayCoverage(
    combinedCoords,
    officialTracksGeoJSON,
    sharedTracksGeoJSON
  );
  const elevationGainM = await estimateElevationGain(combinedCoords);

  const effectiveSpeed =
    mode === 'delivery_fast'
      ? Math.min(30, cruiseSpeedKmh * 1.12)
      : mode === 'flat_route'
      ? Math.max(10, cruiseSpeedKmh * 0.96)
      : cruiseSpeedKmh;

  const estimatedMinutes = Math.max(1, Math.round((exactTotalRouteMeters / 1000 / effectiveSpeed) * 60));

  console.log(
    `[HK CyclePilot] 真實空間覆蓋率計算：${realCoverage.coveragePct}%（單車徑 ${realCoverage.cycleDistMeters}m / 總長 ${exactTotalRouteMeters}m，一般馬路接駁段 ${realCoverage.roadWarningGeoJSON.features.length} 處）`
  );

  return {
    mode,
    geometry: { type: 'LineString', coordinates: combinedCoords },
    coordinates: combinedCoords,
    roadWarningGeoJSON: realCoverage.roadWarningGeoJSON,
    totalDistanceMeters: exactTotalRouteMeters,
    estimatedMinutes,
    effectiveSpeedKmh: Math.round(effectiveSpeed),
    cycleCoveragePct: realCoverage.coveragePct,
    elevationGainM,
    legSummaries,
    steps: allSteps,
    waypoints: validPoints
  };
}

async function fetchOsrmEmergencyLeg(fromPt, toPt, legIdx, totalLegs, waypointNames) {
  const url = `https://routing.openstreetmap.de/routed-bike/route/v1/driving/${fromPt.lng.toFixed(6)},${fromPt.lat.toFixed(6)};${toPt.lng.toFixed(6)},${toPt.lat.toFixed(6)}?overview=full&geometries=geojson&steps=true`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
  const data = await res.json();
  const route = data?.routes?.[0];
  if (!route) throw new Error('OSRM empty route');
  const coords = route.geometry.coordinates;
  const steps = buildStepsFromCyclewayCoords(coords, legIdx, totalLegs, waypointNames);
  return { coords, distanceMeters: Math.round(route.distance || 0), steps, engine: 'osrm_fallback' };
}
