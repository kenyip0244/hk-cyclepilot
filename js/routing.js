/**
 * HK CyclePilot — Hong Kong Multi-Waypoint Cycling Routing, Search & Elevation Engine
 * - Nominatim HK Autocomplete (countrycodes=hk, zh-HK priority) + Local HK Cycling Landmarks
 * - OSRM Cycling Multi-Waypoint API (routing.openstreetmap.de/routed-bike)
 * - 3 Route Modes: cycle_track, delivery_fast, flat_route (with Open-Meteo elevation)
 */

export const HK_PRESET_PLACES = [
  { name: '香港科學園 1W 大樓', sub: '沙田白石角科技大道西 1 號', lat: 22.4268, lng: 114.2121, category: 'landmark' },
  { name: '香港科學園 8W 大樓', sub: '沙田白石角科技大道西 8 號', lat: 22.4275, lng: 114.2098, category: 'landmark' },
  { name: '香港科學園 12E 大樓', sub: '沙田白石角科技大道東 12 號', lat: 22.4261, lng: 114.2136, category: 'landmark' },
  { name: '香港科學園', sub: '沙田白石角 · 吐露港單車徑', lat: 22.4264, lng: 114.2108, category: 'cycle' },
  { name: '海日灣 (Centra Horizon)', sub: '大埔白石角科進路 18 號', lat: 22.4316, lng: 114.2016, category: 'estate' },
  { name: '逸瓏灣 (Mayfair by the Sea)', sub: '大埔白石角科進路 23 號', lat: 22.4335, lng: 114.2005, category: 'estate' },
  { name: '嘉熙 (Solaria)', sub: '大埔白石角科進路 16 號', lat: 22.4310, lng: 114.2021, category: 'estate' },
  { name: '朗濤 (Ontolo)', sub: '大埔白石角科研路 7 號', lat: 22.4296, lng: 114.2044, category: 'estate' },
  { name: '雲滙 (St Martin)', sub: '大埔白石角科進路 12 號', lat: 22.4302, lng: 114.2028, category: 'estate' },
  { name: '白石角海濱長廊', sub: '吐露港單車徑海濱段', lat: 22.4328, lng: 114.2022, category: 'cycle' },
  { name: '港鐵大學站', sub: '沙田馬料水澤祥街', lat: 22.4134, lng: 114.2102, category: 'landmark' },
  { name: '大埔海濱公園', sub: '大埔大發街 · 吐露港單車徑終點熱點', lat: 22.4508, lng: 114.1795, category: 'cycle' },
  { name: '沙田公園', sub: '沙田源禾路 2 號 · 城門河單車徑', lat: 22.3806, lng: 114.1897, category: 'cycle' },
  { name: '大圍單車公園', sub: '沙田大圍村南道', lat: 22.3733, lng: 114.1788, category: 'cycle' },
  { name: '馬鞍山海濱長廊', sub: '沙田馬鞍山鞍駿街', lat: 22.4256, lng: 114.2298, category: 'cycle' },
  { name: '荃灣海濱公園', sub: '荃灣怡康街 2A 號 · 荃灣海濱單車徑', lat: 22.3652, lng: 114.1116, category: 'cycle' },
  { name: '將軍澳海濱公園', sub: '西貢將軍澳唐俊街 · 跨灣單車徑', lat: 22.3042, lng: 114.2597, category: 'cycle' },
  { name: '屯門碼頭單車徑', sub: '屯門湖翠路海濱', lat: 22.3728, lng: 113.9665, category: 'cycle' },
  { name: '元朗南生圍渡頭', sub: '元朗山貝路', lat: 22.4581, lng: 114.0369, category: 'cycle' },
  { name: '西九文化區海濱單車徑', sub: '油尖旺西九龍海濱長廊', lat: 22.3007, lng: 114.1563, category: 'cycle' }
];

const SEARCH_CACHE_KEY = 'hkcp_nominatim_cache_v1';
let lastNominatimTime = 0;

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
  return `${(meters / 1000).toFixed(2)} 公里`;
}

export function formatShortKm(meters) {
  if (!Number.isFinite(meters)) return '-- km';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

/**
 * Search Hong Kong places using built-in cycling landmarks + Nominatim API (countrycodes=hk).
 */
export async function searchHKPlaces(query) {
  const q = (query || '').trim();
  if (!q) return [];

  const qLower = q.toLowerCase();
  const localMatches = HK_PRESET_PLACES.filter(
    (p) => p.name.toLowerCase().includes(qLower) || p.sub.toLowerCase().includes(qLower)
  ).slice(0, 4);

  // Check localStorage cache
  let cache = {};
  try {
    cache = JSON.parse(localStorage.getItem(SEARCH_CACHE_KEY) || '{}');
  } catch (_) {
    cache = {};
  }

  if (cache[qLower] && Date.now() - cache[qLower].ts < 1000 * 60 * 60 * 24) {
    return mergeUniquePlaces(localMatches, cache[qLower].items);
  }

  // Throttle Nominatim requests (min 650ms gap)
  const wait = Math.max(0, 650 - (Date.now() - lastNominatimTime));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatimTime = Date.now();

  try {
    const params = new URLSearchParams({
      q,
      format: 'jsonv2',
      countrycodes: 'hk',
      addressdetails: '1',
      limit: '6',
      'accept-language': 'zh-HK,zh-TW,zh,en'
    });
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
    const data = await res.json();

    const remoteItems = data.map((item) => {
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
      // Quota ignore
    }

    return mergeUniquePlaces(localMatches, remoteItems);
  } catch (err) {
    console.warn('[Search] Nominatim fallback to local:', err.message);
    return localMatches;
  }
}

function mergeUniquePlaces(localList, remoteList) {
  const merged = [...localList];
  for (const item of remoteList) {
    const dup = merged.some(
      (m) => haversineMeters(m.lat, m.lng, item.lat, item.lng) < 80 || m.name === item.name
    );
    if (!dup) merged.push(item);
  }
  return merged.slice(0, 7);
}

/**
 * Reverse geocode a map-picked coordinate into a readable HK place name.
 */
export async function reverseGeocodeHK(lat, lng) {
  // Check if very close to a known preset
  for (const p of HK_PRESET_PLACES) {
    if (haversineMeters(lat, lng, p.lat, p.lng) < 90) {
      return p.name;
    }
  }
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
 * Estimate elevation gain (meters) along route coordinates using Open-Meteo Elevation API,
 * with a coastal/topographic fallback if offline.
 */
async function estimateElevationGain(coords) {
  if (!coords || coords.length < 2) return 0;

  // Sample up to 35 points evenly along the route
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
        if (diff > 1.2) gain += diff; // Filter GPS/DEM noise
      }
      return Math.round(gain);
    }
  } catch (_) {
    // Fallback heuristic for HK waterfront vs inland cycling
  }

  let fallbackDist = 0;
  for (let i = 1; i < sampled.length; i++) {
    fallbackDist += haversineMeters(sampled[i - 1][1], sampled[i - 1][0], sampled[i][1], sampled[i][0]);
  }
  return Math.max(4, Math.round((fallbackDist / 1000) * 3.5));
}

/**
 * Estimate how much of the route lies on official HK cycle tracks or dedicated bikeways.
 */
function calculateCycleCoverage(osrmRoute, officialTracksGeoJSON, sharedTracksGeoJSON = null) {
  const coords = osrmRoute.geometry?.coordinates || [];
  if (coords.length === 0) return 65;

  // 1. Check OSRM steps metadata (names/modes mentioning cycle track, promenade, path)
  let stepTotalDist = 0;
  let stepCycleDist = 0;
  for (const leg of osrmRoute.legs || []) {
    for (const step of leg.steps || []) {
      const d = step.distance || 0;
      stepTotalDist += d;
      const name = (step.name || '').toLowerCase();
      const isBikeWay =
        /單車徑|海濱|長廊|cycle|bike|promenade|park|waterfront|吐露港|創新路|科學園|城門河/.test(name) ||
        step.mode === 'cycling';
      if (isBikeWay) stepCycleDist += d;
    }
  }

  // 2. Spatial proximity check against real Overpass/TD cycle track segments
  let trackPoints = [];
  const collections = [officialTracksGeoJSON, sharedTracksGeoJSON].filter(
    (fc) => fc && Array.isArray(fc.features)
  );
  for (const fc of collections) {
    for (const f of fc.features) {
      const g = f.geometry;
      if (!g) continue;
      if (g.type === 'LineString') {
        for (let i = 0; i < g.coordinates.length; i += 2) {
          trackPoints.push(g.coordinates[i]);
        }
      } else if (g.type === 'MultiLineString') {
        for (const line of g.coordinates) {
          for (let i = 0; i < line.length; i += 2) {
            trackPoints.push(line[i]);
          }
        }
      }
    }
  }

  let spatialRatio = null;
  if (trackPoints.length > 0) {
    const sampleStep = Math.max(1, Math.floor(coords.length / 45));
    let checked = 0;
    let matched = 0;
    for (let i = 0; i < coords.length; i += sampleStep) {
      checked++;
      const [lng, lat] = coords[i];
      // Fast bounding box pre-filter (~85m)
      const near = trackPoints.some(
        (tp) => Math.abs(tp[0] - lng) < 0.0009 && Math.abs(tp[1] - lat) < 0.0008
      );
      if (near) matched++;
    }
    if (checked > 0) spatialRatio = matched / checked;
  }

  const nameRatio = stepTotalDist > 0 ? stepCycleDist / stepTotalDist : 0.5;
  const blended = spatialRatio !== null ? Math.max(spatialRatio, nameRatio * 0.85) : nameRatio;
  return Math.min(99, Math.max(18, Math.round(blended * 100)));
}

/**
 * Translate OSRM maneuver into Cantonese / HK Traditional Chinese text & icon key.
 */
export function buildCantoneseInstruction(step, legIndex, totalLegs, waypointNames) {
  const m = step.maneuver || {};
  const type = m.type || 'continue';
  const mod = m.modifier || 'straight';
  const rawName = (step.name || '').trim();
  const roadText = rawName ? `入「${rawName}」` : '沿單車徑';

  if (type === 'depart') {
    return rawName ? `出發，沿「${rawName}」前行` : '出發，沿單車徑前行';
  }
  if (type === 'arrive') {
    const targetName = waypointNames[legIndex + 1] || (legIndex === totalLegs - 1 ? '終點' : `中途點 ${legIndex + 1}`);
    if (legIndex < totalLegs - 1) {
      return `到達中途點 ${legIndex + 1}：${targetName}`;
    }
    return `到達終點：${targetName}`;
  }
  if (type === 'roundabout' || type === 'rotary') {
    const exit = m.exit ? `第 ${m.exit} 個出口` : '前方出口';
    return `進入迴旋處，於${exit}駛出${rawName ? `「${rawName}」` : ''}`;
  }

  const modMap = {
    left: '左轉',
    'sharp left': '急左轉',
    'slight left': '靠左行駛',
    right: '右轉',
    'sharp right': '急右轉',
    'slight right': '靠右行駛',
    uturn: '掉頭',
    straight: '繼續直行'
  };
  const action = modMap[mod] || '繼續前行';

  if (mod === 'straight') {
    return rawName ? `沿「${rawName}」繼續直行` : '沿單車徑繼續直行';
  }
  return `${action}${roadText}`;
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

/**
 * Calculate a multi-waypoint cycling route via OSRM Cycling API.
 * @param {Array<{name: string, lat: number, lng: number}>} waypoints
 * @param {{ mode: 'cycle_track'|'delivery_fast'|'flat_route', cruiseSpeedKmh: number, officialTracksGeoJSON?: object }} options
 */
export async function calculateMultiWaypointRoute(waypoints, options = {}) {
  const {
    mode = 'cycle_track',
    cruiseSpeedKmh = 16,
    officialTracksGeoJSON = null,
    sharedTracksGeoJSON = null
  } = options;

  const validPoints = waypoints.filter(
    (w) => Number.isFinite(w.lat) && Number.isFinite(w.lng)
  );
  if (validPoints.length < 2) {
    throw new Error('請至少設定「起點」及「終點」');
  }

  const coordStr = validPoints.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const query = `overview=full&geometries=geojson&steps=true&alternatives=${validPoints.length === 2 ? 'true' : 'false'}`;

  const endpoints = [
    `https://routing.openstreetmap.de/routed-bike/route/v1/driving/${coordStr}?${query}`,
    `https://router.project-osrm.org/route/v1/bike/${coordStr}?${query}`
  ];

  let osrmData = null;
  let lastError = null;

  for (const url of endpoints) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 9000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.code === 'Ok' && Array.isArray(json.routes) && json.routes.length > 0) {
        osrmData = json;
        break;
      }
    } catch (err) {
      lastError = err;
      console.warn('[Routing] Endpoint failed, trying next:', url, err.message);
    }
  }

  if (!osrmData) {
    throw new Error(`無法連線至單車路由伺服器（${lastError?.message || '請檢查網絡'}）`);
  }

  // Score candidate routes based on selected mode
  const candidates = await Promise.all(
    osrmData.routes.map(async (route) => {
      const coverage = calculateCycleCoverage(route, officialTracksGeoJSON, sharedTracksGeoJSON);
      const elevationGainM = await estimateElevationGain(route.geometry.coordinates);
      return { route, coverage, elevationGainM };
    })
  );

  let chosen = candidates[0];
  if (candidates.length > 1) {
    if (mode === 'cycle_track') {
      chosen = candidates.reduce((best, cur) => (cur.coverage > best.coverage ? cur : best), candidates[0]);
    } else if (mode === 'delivery_fast') {
      chosen = candidates.reduce((best, cur) => (cur.route.distance < best.route.distance ? cur : best), candidates[0]);
    } else if (mode === 'flat_route') {
      chosen = candidates.reduce(
        (best, cur) => (cur.elevationGainM < best.elevationGainM ? cur : best),
        candidates[0]
      );
    }
  }

  const route = chosen.route;
  const waypointNames = validPoints.map((p) => p.name);
  const totalLegs = route.legs.length;

  // Flatten Turn-by-Turn steps with leg metadata
  const steps = [];
  const legSummaries = [];

  route.legs.forEach((leg, legIdx) => {
    legSummaries.push({
      fromLabel: legIdx === 0 ? '起' : String(legIdx),
      toLabel: legIdx === totalLegs - 1 ? '終' : String(legIdx + 1),
      distanceMeters: leg.distance
    });

    (leg.steps || []).forEach((s) => {
      const instruction = buildCantoneseInstruction(s, legIdx, totalLegs, waypointNames);
      const loc = s.maneuver?.location || [validPoints[0].lng, validPoints[0].lat];
      const visual = getManeuverVisual(s.maneuver?.type, s.maneuver?.modifier);
      steps.push({
        legIndex: legIdx,
        instruction,
        roadName: s.name || '單車徑',
        distanceMeters: s.distance || 0,
        type: s.maneuver?.type || 'continue',
        modifier: s.maneuver?.modifier || 'straight',
        location: { lng: loc[0], lat: loc[1] },
        emoji: visual.emoji,
        svg: visual.svg
      });
    });
  });

  // Compute cycling ETA based on cruise speed & mode
  const effectiveSpeed =
    mode === 'delivery_fast'
      ? Math.min(30, cruiseSpeedKmh * 1.12)
      : mode === 'flat_route'
      ? Math.max(10, cruiseSpeedKmh * 0.96)
      : cruiseSpeedKmh;

  const totalDistanceMeters = route.distance || 0;
  const estimatedMinutes = Math.max(1, Math.round((totalDistanceMeters / 1000 / effectiveSpeed) * 60));

  return {
    mode,
    geometry: route.geometry,
    coordinates: route.geometry.coordinates,
    totalDistanceMeters,
    estimatedMinutes,
    effectiveSpeedKmh: Math.round(effectiveSpeed),
    cycleCoveragePct: chosen.coverage,
    elevationGainM: chosen.elevationGainM,
    legSummaries,
    steps,
    waypoints: validPoints
  };
}
