/**
 * Traffic-Flow-Compliant Road Routing Engine (Company Cars & SEIN-P Shuttle Buses).
 *
 * Prevents routes from snapping to opposite-direction carriageways on divided highways /
 * one-way streets / toll roads (e.g., Jl. Jababeka Raya, Pantura, Tol Jakarta-Cikampek) by:
 * 1. Computing forward travel bearings along the waypoint chain and passing directional
 *    `heading` + `heading_tolerance` (Valhalla) and `continue_straight=true` + `bearings` (OSRM/OSM-DE).
 * 2. Evaluating all parallel providers (`Valhalla`, `OSRM`, `OSM-DE`) with a Traffic-Flow Quality Scorer
 *    that heavily penalizes U-turns, wrong-way toll loops, and excessive backtrack detours instead of
 *    blindly accepting the fastest unconstrained HTTP response.
 */

export interface TrafficFlowRouteCandidate {
  geometry: Array<[number, number]>;
  distanceKm: number;
  durationMin: number;
  source: string;
  uturnCount: number;
  snappedDistanceM?: number;
}

export interface TrafficFlowRouteResult extends TrafficFlowRouteCandidate {
  trafficFlowVerified: boolean;
  flowScore: number;
}

export function routeHaversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function computeRouteBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return Math.round((((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360);
}

export function decodePolyline6(encoded: string): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  while (index < encoded.length) {
    let b = 0;
    let shift = 0;
    let result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    pts.push([Number((lat / 1e6).toFixed(6)), Number((lon / 1e6).toFixed(6))]);
  }
  return pts;
}

/**
 * Computes forward travel headings (`0..359` or `null` for unconstrained private gates/hubs)
 * for each waypoint in the chain so road routers snap to the carriageway flowing WITH traffic.
 */
export function computeWaypointHeadings(
  waypoints: Array<[number, number]>,
  unconstrainedIndexes: Set<number> = new Set()
): Array<number | null> {
  if (waypoints.length < 2) return waypoints.map(() => null);
  return waypoints.map((pt, idx) => {
    if (unconstrainedIndexes.has(idx)) return null;
    const prev = idx > 0 ? waypoints[idx - 1] : null;
    const next = idx < waypoints.length - 1 ? waypoints[idx + 1] : null;
    if (prev && next) {
      // Mid-stop: average vector from previous stop toward next stop
      return computeRouteBearingDeg(prev[0], prev[1], next[0], next[1]);
    }
    if (next) {
      return computeRouteBearingDeg(pt[0], pt[1], next[0], next[1]);
    }
    if (prev) {
      return computeRouteBearingDeg(prev[0], prev[1], pt[0], pt[1]);
    }
    return null;
  });
}

/**
 * Scores a candidate route (LOWER is better).
 * Heavily penalizes U-turns, wrong-way toll loops / overshoots, and off-gate snapping.
 */
export function scoreTrafficFlowCandidate(
  candidate: TrafficFlowRouteCandidate,
  waypoints: Array<[number, number]>,
  mode: 'bus' | 'car'
): number {
  let straightTotalKm = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    straightTotalKm += routeHaversineKm(waypoints[i][0], waypoints[i][1], waypoints[i + 1][0], waypoints[i + 1][1]);
  }
  const detourRatio = straightTotalKm > 0.4 ? candidate.distanceKm / straightTotalKm : 1.0;

  let score = candidate.distanceKm;
  // Every U-turn adds heavy penalty (indicates wrong-carriageway snap or median backtrack)
  score += Math.max(0, candidate.uturnCount) * 4.5;
  // Severe penalty for toll-road overshoot loops (e.g., 26km instead of 16km when snapped to opposite toll lane)
  if (detourRatio > 1.75) {
    score += (detourRatio - 1.75) * 14;
  }
  // Penalize snapping far off the requested gate/stop (e.g., OSRM snapping 145m away onto highway instead of entering SEIN-P gate)
  if (typeof candidate.snappedDistanceM === 'number' && candidate.snappedDistanceM > 95) {
    score += (candidate.snappedDistanceM - 95) * 0.015;
  }
  // Prefer Valhalla bus engine for Shuttle Bus routes on close ties (enforces bus road class & enters factory gate cleanly)
  if (mode === 'bus' && candidate.source.startsWith('valhalla')) {
    score -= 1.2;
  }
  return Number(score.toFixed(3));
}

export function selectBestTrafficFlowCandidate(
  candidates: TrafficFlowRouteCandidate[],
  waypoints: Array<[number, number]>,
  mode: 'bus' | 'car'
): TrafficFlowRouteResult | null {
  const valid = candidates.filter((c) => Array.isArray(c.geometry) && c.geometry.length >= 2 && Number.isFinite(c.distanceKm));
  if (valid.length === 0) return null;

  let best: TrafficFlowRouteResult | null = null;
  for (const cand of valid) {
    const flowScore = scoreTrafficFlowCandidate(cand, waypoints, mode);
    if (!best || flowScore < best.flowScore) {
      best = {
        ...cand,
        flowScore,
        trafficFlowVerified: true,
      };
    }
  }
  return best;
}

/**
 * Eliminates dead-end "wrinkle" / lollipop side-road detours (such as turning off a straight
 * arterial road into a mall/building complex, U-turning, and driving back out to the same road).
 * Keeps the bus polyline straight and smooth along the main arterial road.
 */
export function pruneRouteSpurWrinkles(
  points: Array<[number, number]>,
  options?: {
    maxJunctionGapKm?: number;
    minSpurLenKm?: number;
    maxSpurLenKm?: number;
    minExcursionKm?: number;
    minDetourMultiplier?: number;
  }
): { geometry: Array<[number, number]>; removedSpurs: number; removedKm: number } {
  if (!Array.isArray(points) || points.length < 5) {
    return { geometry: Array.isArray(points) ? points : [], removedSpurs: 0, removedKm: 0 };
  }

  const maxJunctionGapKm = options?.maxJunctionGapKm ?? 0.22; // 220m main-road re-entry threshold
  const minSpurLenKm = options?.minSpurLenKm ?? 0.22; // ignore tiny GPS micro-jitter
  const maxSpurLenKm = options?.maxSpurLenKm ?? 9.0; // cap to side-road spurs (never cut real long loops)
  const minExcursionKm = options?.minExcursionKm ?? 0.1; // must actually leave the main road >= 100m
  const minDetourMultiplier = options?.minDetourMultiplier ?? 2.5; // true out-and-back spur, not a gentle curve

  // Precompute cumulative distance along the polyline for O(1) span length lookup
  const cumKm: number[] = new Array(points.length).fill(0);
  for (let i = 1; i < points.length; i++) {
    cumKm[i] = cumKm[i - 1] + routeHaversineKm(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
  }

  const out: Array<[number, number]> = [];
  let removedSpurs = 0;
  let removedKm = 0;
  let i = 0;

  while (i < points.length) {
    out.push(points[i]);

    // Search forward for the farthest main-road re-entry vertex `j` that closes a spur loop starting at `i`
    let bestJ = -1;
    let bestRemovedLen = 0;
    for (let j = i + 3; j < points.length; j++) {
      const spanKm = cumKm[j] - cumKm[i];
      if (spanKm > maxSpurLenKm) break;
      if (spanKm < minSpurLenKm) continue;

      const gapKm = routeHaversineKm(points[i][0], points[i][1], points[j][0], points[j][1]);
      if (gapKm > maxJunctionGapKm) continue;
      if (spanKm / Math.max(0.05, gapKm) < minDetourMultiplier) continue;

      // Verify genuine off-corridor excursion (point `k` departs >= minExcursionKm from junction midpoint)
      const midLat = (points[i][0] + points[j][0]) / 2;
      const midLon = (points[i][1] + points[j][1]) / 2;
      let maxExc = 0;
      for (let k = i + 1; k < j; k++) {
        const exc = routeHaversineKm(midLat, midLon, points[k][0], points[k][1]);
        if (exc > maxExc) maxExc = exc;
      }
      if (maxExc >= minExcursionKm) {
        bestJ = j;
        bestRemovedLen = Math.max(0, spanKm - gapKm);
      }
    }

    if (bestJ > i) {
      removedSpurs += 1;
      removedKm += bestRemovedLen;
      i = bestJ;
    } else {
      i += 1;
    }
  }

  return {
    geometry: out.length >= 2 ? out : points,
    removedSpurs,
    removedKm: Number(removedKm.toFixed(2)),
  };
}

function applyBusWrinklePruning(candidate: TrafficFlowRouteCandidate, mode: 'bus' | 'car'): TrafficFlowRouteCandidate {
  if (mode !== 'bus' || !Array.isArray(candidate.geometry) || candidate.geometry.length < 5) {
    return candidate;
  }
  const pruned = pruneRouteSpurWrinkles(candidate.geometry);
  if (pruned.removedSpurs === 0) return candidate;

  const adjustedDist = Math.max(0.5, Number((candidate.distanceKm - pruned.removedKm).toFixed(1)));
  const distRatio = candidate.distanceKm > 0 ? adjustedDist / candidate.distanceKm : 1;
  const adjustedDur = Math.max(4, Math.round(candidate.durationMin * Math.max(0.45, Math.min(1, distRatio))));
  return {
    ...candidate,
    geometry: pruned.geometry,
    distanceKm: adjustedDist,
    durationMin: adjustedDur,
    uturnCount: Math.max(0, candidate.uturnCount - pruned.removedSpurs),
  };
}

async function fetchValhallaRoute(params: {
  waypoints: Array<[number, number]>;
  headings: Array<number | null>;
  mode: 'bus' | 'car';
  timeoutMs: number;
  sourceLabel: string;
}): Promise<TrafficFlowRouteCandidate> {
  const { waypoints, headings, mode, timeoutMs, sourceLabel } = params;
  const locations = waypoints.map(([lat, lon], idx) => {
    const isIntermediateBusStop = mode === 'bus' && idx > 0 && idx < waypoints.length - 1;
    const loc: Record<string, any> = {
      lat,
      lon,
      // Use 'through' on intermediate bus stops so Valhalla stays straight on the main arterial road
      // instead of entering side roads / mall complexes to U-turn.
      type: isIntermediateBusStop ? 'through' : 'break',
      radius: isIntermediateBusStop ? 400 : mode === 'bus' ? 180 : 120,
      search_cutoff: 5000,
    };
    const h = headings[idx];
    if (typeof h === 'number' && Number.isFinite(h)) {
      loc.heading = h;
      loc.heading_tolerance = 85;
    }
    return loc;
  });

  const payload = JSON.stringify({
    locations,
    costing: mode === 'bus' ? 'bus' : 'auto',
    costing_options:
      mode === 'bus'
        ? {
            bus: {
              use_alley: 0,
              use_living_streets: 0,
              use_tracks: 0,
              alley_factor: 99,
              service_penalty: 500,
              service_factor: 25,
              use_highways: 0.95,
              use_tolls: 0.9,
              maneuver_penalty: 15,
            },
          }
        : {
            auto: {
              maneuver_penalty: 10,
            },
          },
    units: 'kilometers',
  });

  const resp = await fetch(`https://valhalla1.openstreetmap.de/route?json=${encodeURIComponent(payload)}`, {
    headers: {
      'User-Agent': 'GalaxyFleetManagement/2.0 (Indonesian Traffic-Flow Fleet Router)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) throw new Error(`Valhalla HTTP ${resp.status}`);
  const data = (await resp.json()) as any;
  const legs = Array.isArray(data?.trip?.legs) ? data.trip.legs : [];
  const coords: Array<[number, number]> = [];
  let uturnCount = 0;
  for (const leg of legs) {
    const shape = typeof leg?.shape === 'string' ? leg.shape : '';
    if (shape) {
      const legPts = decodePolyline6(shape);
      if (legPts.length > 0) {
        coords.push(...(coords.length > 0 ? legPts.slice(1) : legPts));
      }
    }
    const maneuvers = Array.isArray(leg?.maneuvers) ? leg.maneuvers : [];
    for (const m of maneuvers) {
      if (m?.type === 12 || m?.type === 13 || /u-turn/i.test(String(m?.instruction || ''))) {
        uturnCount += 1;
      }
    }
  }
  const summary = data?.trip?.summary;
  if (coords.length < 2 || !summary || typeof summary.length !== 'number') {
    throw new Error('Empty Valhalla route');
  }
  const minDist = mode === 'bus' ? 0.5 : 0.2;
  const minDur = mode === 'bus' ? 4 : 2;
  const timeFactor = mode === 'bus' ? 1.15 : 1.2;
  return applyBusWrinklePruning(
    {
      geometry: coords,
      distanceKm: Math.max(minDist, Number(Number(summary.length).toFixed(1))),
      durationMin: Math.max(minDur, Math.round((Number(summary.time || 600) * timeFactor) / 60)),
      source: sourceLabel,
      uturnCount,
      snappedDistanceM: 20,
    },
    mode
  );
}

async function fetchOsrmRoute(params: {
  baseUrl: string;
  waypoints: Array<[number, number]>;
  headings: Array<number | null>;
  mode: 'bus' | 'car';
  timeoutMs: number;
  sourceLabel: string;
}): Promise<TrafficFlowRouteCandidate> {
  const { baseUrl, waypoints, headings, mode, timeoutMs, sourceLabel } = params;
  const coordStr = waypoints.map(([lat, lon]) => `${lon},${lat}`).join(';');
  const hasAnyHeading = headings.some((h) => typeof h === 'number' && Number.isFinite(h));
  const bearingsQuery = hasAnyHeading
    ? `&bearings=${headings.map((h) => (typeof h === 'number' && Number.isFinite(h) ? `${h},85` : '')).join(';')}`
    : '';
  const url = `${baseUrl}/${coordStr}?overview=full&geometries=geojson&steps=true&continue_straight=true${bearingsQuery}`;

  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'GalaxyFleetManagement/2.0 (Indonesian Traffic-Flow Fleet Router)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) throw new Error(`OSRM HTTP ${resp.status}`);
  const data = (await resp.json()) as any;
  const route = data?.routes?.[0];
  const coords = Array.isArray(route?.geometry?.coordinates)
    ? route.geometry.coordinates
        .filter((pt: any) => Array.isArray(pt) && pt.length >= 2)
        .map((pt: any) => [Number(pt[1]), Number(pt[0])] as [number, number])
    : [];
  if (coords.length < 2 || typeof route?.distance !== 'number') {
    throw new Error('Empty OSRM route');
  }
  let uturnCount = 0;
  for (const leg of Array.isArray(route.legs) ? route.legs : []) {
    for (const step of Array.isArray(leg.steps) ? leg.steps : []) {
      if (String(step?.maneuver?.modifier || '').toLowerCase() === 'uturn') {
        uturnCount += 1;
      }
    }
  }
  const maxSnapM = (Array.isArray(data?.waypoints) ? data.waypoints : []).reduce(
    (maxVal: number, wp: any) => Math.max(maxVal, Number(wp?.distance || 0)),
    0
  );
  const minDist = mode === 'bus' ? 0.5 : 0.2;
  const minDur = mode === 'bus' ? 4 : 2;
  const timeFactor = mode === 'bus' ? 1.25 : 1.2;
  return applyBusWrinklePruning(
    {
      geometry: coords,
      distanceKm: Math.max(minDist, Number((route.distance / 1000).toFixed(1))),
      durationMin: Math.max(minDur, Math.round((Number(route.duration || 600) * timeFactor) / 60)),
      source: sourceLabel,
      uturnCount,
      snappedDistanceM: Number(maxSnapM.toFixed(0)),
    },
    mode
  );
}

/**
 * Calculates the best legal, traffic-flow-compliant road route across Valhalla, OSRM, and OSM-DE.
 * Runs heading-constrained + continue_straight queries in parallel and picks the highest-quality
 * legal path (fewest U-turns, no opposite-lane toll loops, proper gate entry).
 */
export async function calculateTrafficFlowRoute(params: {
  waypoints: Array<[number, number]>;
  mode: 'bus' | 'car';
  unconstrainedIndexes?: number[];
  timeoutMs?: number;
}): Promise<TrafficFlowRouteResult | null> {
  const { waypoints, mode, unconstrainedIndexes = [], timeoutMs = 5000 } = params;
  if (waypoints.length < 2) return null;

  const unconstrainedSet = new Set<number>(unconstrainedIndexes);
  const headings = computeWaypointHeadings(waypoints, unconstrainedSet);
  const nullHeadings = waypoints.map(() => null);

  let straightTotalKm = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    straightTotalKm += routeHaversineKm(waypoints[i][0], waypoints[i][1], waypoints[i + 1][0], waypoints[i + 1][1]);
  }

  const candidates: TrafficFlowRouteCandidate[] = [];

  // Cost-efficient primary pass: query Valhalla first (1 outbound HTTP call instead of 3).
  // If Valhalla returns a clean 0-U-turn route with healthy detour ratio (<= 1.65x), return immediately!
  try {
    const valhallaFirst = await fetchValhallaRoute({
      waypoints,
      headings,
      mode,
      timeoutMs: Math.min(timeoutMs, 3800),
      sourceLabel: mode === 'bus' ? 'valhalla-bus-flow' : 'valhalla-flow',
    });
    candidates.push(valhallaFirst);
    const ratio = straightTotalKm > 0.4 ? valhallaFirst.distanceKm / straightTotalKm : 1.0;
    if (valhallaFirst.uturnCount === 0 && ratio <= 1.65) {
      return selectBestTrafficFlowCandidate(candidates, waypoints, mode);
    }
  } catch {
    // Valhalla failed or timed out — fall through to OSRM/OSM-DE comparison
  }

  // Secondary pass only when Valhalla failed or had U-turns / high detour ratio
  const secondarySettled = await Promise.allSettled([
    fetchOsrmRoute({
      baseUrl: 'https://router.project-osrm.org/route/v1/driving',
      waypoints,
      headings,
      mode,
      timeoutMs,
      sourceLabel: mode === 'bus' ? 'osrm-arterial-flow' : 'osrm-flow',
    }),
    fetchOsrmRoute({
      baseUrl: 'https://routing.openstreetmap.de/routed-car/route/v1/driving',
      waypoints,
      headings,
      mode,
      timeoutMs,
      sourceLabel: mode === 'bus' ? 'osmde-arterial-flow' : 'osm-de-car-flow',
    }),
  ]);

  for (const outcome of secondarySettled) {
    if (outcome.status === 'fulfilled') {
      candidates.push(outcome.value);
    }
  }

  // Fallback pass without strict bearings (still keeps continue_straight=true & bus costing)
  // in case a waypoint sits on a dead-end street where bearing filter returned NoSegment
  if (candidates.length === 0) {
    const fallbackSettled = await Promise.allSettled([
      fetchValhallaRoute({
        waypoints,
        headings: nullHeadings,
        mode,
        timeoutMs,
        sourceLabel: mode === 'bus' ? 'valhalla-bus' : 'valhalla',
      }),
      fetchOsrmRoute({
        baseUrl: 'https://router.project-osrm.org/route/v1/driving',
        waypoints,
        headings: nullHeadings,
        mode,
        timeoutMs,
        sourceLabel: mode === 'bus' ? 'osrm-arterial' : 'osrm',
      }),
    ]);
    for (const outcome of fallbackSettled) {
      if (outcome.status === 'fulfilled') {
        candidates.push(outcome.value);
      }
    }
  }

  return selectBestTrafficFlowCandidate(candidates, waypoints, mode);
}
