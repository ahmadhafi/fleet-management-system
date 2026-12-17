/**
 * Pure TypeScript Shuttle Bus Auto-Drafting, Route-Checker & Main-Road Waypoint Engine.
 * Zero DOM or Leaflet imports so both frontend UI and Vitest unit/API tests can import directly.
 */

import type { ShuttleDirection } from './shuttleCatalog';

export interface ShuttleCorridorRecord {
  id: number;
  code: string;
  name: string;
  super_region?: string;
  anchor_waypoints_json: string;
  is_active: number;
  sort_order: number;
}

export interface ShuttleStopRecord {
  id: number;
  code: string;
  corridor_id: number;
  corridor_code?: string;
  corridor_name?: string;
  name: string;
  short_label: string;
  sub_route_code?: string;
  sub_route_label?: string;
  road_name: string;
  road_type: 'FACTORY_HUB' | 'TOLL_EXIT' | 'PRIMARY_ARTERIAL';
  latitude: number;
  longitude: number;
  sequence_order: number;
  est_minutes_from_hub: number;
  is_hub: number;
  is_active: number;
}

export interface ShuttleBusRecord {
  id: number;
  bus_code: string;
  vendor_name: string;
  bus_category: 'BIG_BUS' | 'MEDIUM_BUS';
  seat_capacity: number;
  registration_plate?: string;
  default_route_label?: string;
  default_corridor_code?: string;
  default_sub_route_code?: string;
  driver_user_id?: number | null;
  driver_name?: string | null;
  is_active: number;
  is_online?: number;
  last_lat?: number | null;
  last_lon?: number | null;
  last_gps_at?: string | null;
}

export interface ShuttleOrderRecord {
  id: number;
  wave_id: number;
  user_id: number;
  user_nickname?: string;
  department_name?: string;
  passenger_count: number;
  pickup_stop_id: number;
  dropoff_stop_id: number;
  direction: ShuttleDirection;
  status: string;
  assigned_run_id?: number | null;
}

export interface DraftedShuttleRun {
  busId: number;
  busCode: string;
  routeLabel: string;
  corridorCode: string;
  direction: ShuttleDirection;
  seatCapacity: number;
  stopIds: number[];
  orderIds: number[];
  passengerCount: number;
}

export interface ShuttleRunView {
  id: number;
  bus_id?: number | null;
  bus_code: string;
  route_label: string;
  corridor_code?: string;
  direction: ShuttleDirection;
  seat_capacity: number;
  stop_ids: number[];
  passenger_count?: number;
  status?: string;
  trip_status?: string;
  geometry?: Array<[number, number]>;
}

/** Order stops along a corridor monotonically: OUTBOUND leaves hub (asc sequence), INBOUND returns to hub (desc sequence). */
export function sortCorridorStopsForDirection(
  stops: ShuttleStopRecord[],
  hubStop: ShuttleStopRecord | undefined,
  direction: ShuttleDirection
): ShuttleStopRecord[] {
  const nonHub = stops
    .filter((s) => !s.is_hub)
    .sort((a, b) => (direction === 'OUTBOUND' ? a.sequence_order - b.sequence_order : b.sequence_order - a.sequence_order));
  if (!hubStop) return nonHub;
  return direction === 'OUTBOUND' ? [hubStop, ...nonHub] : [...nonHub, hubStop];
}

/** Build a clean board label such as "TOL BEKASI TIMUR – DEPSOS – BULAK – GORO" from ordered stops. */
export function composeShuttleRouteLabel(
  orderedNonHubStops: ShuttleStopRecord[],
  fallbackBusLabel?: string
): string {
  if (orderedNonHubStops.length === 0) {
    return (fallbackBusLabel || 'SHUTTLE ROUTE').toUpperCase();
  }
  const uniqueLabels: string[] = [];
  for (const st of orderedNonHubStops) {
    const lbl = String(st.short_label || st.name || '')
      .trim()
      .toUpperCase();
    if (lbl && !uniqueLabels.includes(lbl)) {
      uniqueLabels.push(lbl);
    }
  }
  // If single stop or all share the same sub_route_label, prefer concise label
  const subCodes = new Set(orderedNonHubStops.map((s) => s.sub_route_code).filter(Boolean));
  if (subCodes.size === 1 && orderedNonHubStops[0].sub_route_label && orderedNonHubStops.length <= 2) {
    return orderedNonHubStops[0].sub_route_label.toUpperCase();
  }
  if (uniqueLabels.length === 0) {
    return (fallbackBusLabel || 'SHUTTLE ROUTE').toUpperCase();
  }
  return uniqueLabels.join(' – ');
}

function buildStopOrderKey(seq: number, direction: ShuttleDirection): number {
  return direction === 'OUTBOUND' ? seq : -seq;
}

/**
 * Smart Auto-Drafting Engine:
 * 1. Drops stops that have zero orders in this wave (no wasted detours).
 * 2. Consolidates low-volume sub-routes within the same main-road corridor when total pax <= bus seat capacity
 *    and individual sub-routes are below `dedicatedThreshold` (matching 19:00 WIB overtime boards).
 * 3. Keeps dedicated buses per sub-route when demand justifies dedicated runs (matching 16:35 WIB boards).
 * 4. Automatically splits runs across extra buses whenever demand exceeds a bus's seat capacity.
 */
export function autoDraftShuttleWaveRuns(params: {
  orders: ShuttleOrderRecord[];
  stops: ShuttleStopRecord[];
  corridors: ShuttleCorridorRecord[];
  buses: ShuttleBusRecord[];
  direction: ShuttleDirection;
  dedicatedThreshold?: number;
}): DraftedShuttleRun[] {
  const { orders, stops, buses, direction, dedicatedThreshold = 15 } = params;
  const activeOrders = orders.filter((o) => String(o.status || 'ORDERED').toUpperCase() !== 'CANCELLED');
  if (activeOrders.length === 0) return [];

  const stopMap = new Map<number, ShuttleStopRecord>();
  for (const s of stops) stopMap.set(s.id, s);

  const hubStop = stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P');
  const activeBuses = buses.filter((b) => Number(b.is_active ?? 1) === 1);
  if (activeBuses.length === 0) return [];

  // Identify each order's primary main-road non-hub stop
  interface OrderWithTarget {
    order: ShuttleOrderRecord;
    targetStop: ShuttleStopRecord;
  }
  const enriched: OrderWithTarget[] = [];
  for (const o of activeOrders) {
    const pick = stopMap.get(Number(o.pickup_stop_id));
    const drop = stopMap.get(Number(o.dropoff_stop_id));
    const candidate =
      direction === 'OUTBOUND'
        ? drop && !drop.is_hub
          ? drop
          : pick && !pick.is_hub
          ? pick
          : drop || pick
        : pick && !pick.is_hub
        ? pick
        : drop && !drop.is_hub
        ? drop
        : pick || drop;
    if (candidate) {
      enriched.push({ order: o, targetStop: candidate });
    }
  }
  if (enriched.length === 0) return [];

  // Group by corridor
  const byCorridor = new Map<string, OrderWithTarget[]>();
  for (const item of enriched) {
    const corr = String(item.targetStop.corridor_code || 'GENERAL');
    const arr = byCorridor.get(corr) || [];
    arr.push(item);
    byCorridor.set(corr, arr);
  }

  const maxBusCap = Math.max(...activeBuses.map((b) => Number(b.seat_capacity || 45)), 45);
  const usedBusIds = new Set<number>();

  const pickBestBus = (corridorCode: string, subRouteCodes: string[], neededSeats: number): ShuttleBusRecord => {
    const unused = activeBuses.filter((b) => !usedBusIds.has(b.id));
    const pool = unused.length > 0 ? unused : activeBuses;

    // 1. Exact sub-route match fitting neededSeats
    const exactSub = pool.find(
      (b) => subRouteCodes.includes(String(b.default_sub_route_code || '')) && b.seat_capacity >= neededSeats
    );
    if (exactSub) {
      usedBusIds.add(exactSub.id);
      return exactSub;
    }

    // 2. Exact sub-route match (largest capacity)
    const anySub = pool.find((b) => subRouteCodes.includes(String(b.default_sub_route_code || '')));
    if (anySub && neededSeats <= anySub.seat_capacity) {
      usedBusIds.add(anySub.id);
      return anySub;
    }

    // 3. Same corridor, prefer big bus if neededSeats > 29 else fitting smallest adequate bus
    const corrMatches = pool
      .filter((b) => String(b.default_corridor_code || '') === corridorCode)
      .sort((a, b) => a.seat_capacity - b.seat_capacity);
    const corrFit = corrMatches.find((b) => b.seat_capacity >= neededSeats);
    if (corrFit) {
      usedBusIds.add(corrFit.id);
      return corrFit;
    }
    if (corrMatches.length > 0) {
      const biggestCorr = corrMatches[corrMatches.length - 1];
      usedBusIds.add(biggestCorr.id);
      return biggestCorr;
    }

    // 4. Any unused bus with sufficient capacity
    const anyFit = [...pool].sort((a, b) => a.seat_capacity - b.seat_capacity).find((b) => b.seat_capacity >= neededSeats);
    if (anyFit) {
      usedBusIds.add(anyFit.id);
      return anyFit;
    }

    const largest = [...pool].sort((a, b) => b.seat_capacity - a.seat_capacity)[0];
    usedBusIds.add(largest.id);
    return largest;
  };

  // Partition items along monotonic corridor sequence into seat-capacity-respecting chunks
  const emitRunsForGroup = (
    corridorCode: string,
    items: OrderWithTarget[],
    isConsolidatedCorridor: boolean
  ): DraftedShuttleRun[] => {
    const out: DraftedShuttleRun[] = [];
    // Sort orders monotonically along corridor stop sequence so splits cover adjacent stops cleanly
    const sortedItems = [...items].sort((a, b) => {
      const sa = buildStopOrderKey(a.targetStop.sequence_order, direction);
      const sb = buildStopOrderKey(b.targetStop.sequence_order, direction);
      if (sa !== sb) return sa - sb;
      return Number(a.order.id) - Number(b.order.id);
    });

    const totalGroupPax = sortedItems.reduce((acc, x) => acc + Math.max(1, Number(x.order.passenger_count || 1)), 0);
    const subCodes = Array.from(new Set(sortedItems.map((x) => String(x.targetStop.sub_route_code || ''))));

    if (totalGroupPax <= maxBusCap) {
      const chosenBus = pickBestBus(corridorCode, subCodes, totalGroupPax);
      if (totalGroupPax <= chosenBus.seat_capacity) {
        const stopIdsInGroup = Array.from(new Set(sortedItems.map((x) => x.targetStop.id)));
        const nonHubStops = stopIdsInGroup
          .map((id) => stopMap.get(id)!)
          .filter((s) => Boolean(s) && !s.is_hub);
        const orderedStops = sortCorridorStopsForDirection(nonHubStops, hubStop, direction);
        const orderedNonHub = orderedStops.filter((s) => !s.is_hub);
        const singleSubUseDefault =
          !isConsolidatedCorridor && subCodes.length === 1 && chosenBus.default_sub_route_code === subCodes[0];
        const routeLabel =
          singleSubUseDefault && chosenBus.default_route_label
            ? chosenBus.default_route_label.toUpperCase()
            : composeShuttleRouteLabel(orderedNonHub, chosenBus.default_route_label);

        out.push({
          busId: chosenBus.id,
          busCode: chosenBus.bus_code,
          routeLabel,
          corridorCode,
          direction,
          seatCapacity: chosenBus.seat_capacity,
          stopIds: orderedStops.map((s) => s.id),
          orderIds: sortedItems.map((x) => x.order.id),
          passengerCount: totalGroupPax,
        });
        return out;
      }
    }

    // Group exceeds single bus capacity -> chunk across buses cleanly without exceeding seat_capacity
    const chunks: OrderWithTarget[][] = [];
    let currentChunk: OrderWithTarget[] = [];
    let currentCap = 0;

    // Determine chunk limit from best candidate capacity (prefer BIG_BUS 45 when overflow splitting)
    const unusedCap = activeBuses
      .filter((b) => !usedBusIds.has(b.id) && b.default_corridor_code === corridorCode)
      .map((b) => b.seat_capacity);
    const defaultCap = unusedCap.length > 0 ? Math.max(...unusedCap) : maxBusCap;

    for (const item of sortedItems) {
      const pax = Math.max(1, Number(item.order.passenger_count || 1));
      if (currentChunk.length > 0 && currentCap + pax > defaultCap) {
        chunks.push(currentChunk);
        currentChunk = [];
        currentCap = 0;
      }
      currentChunk.push(item);
      currentCap += pax;
    }
    if (currentChunk.length > 0) chunks.push(currentChunk);

    chunks.forEach((chunkItems, idx) => {
      const paxSum = chunkItems.reduce((acc, x) => acc + Math.max(1, Number(x.order.passenger_count || 1)), 0);
      const cSubCodes = Array.from(new Set(chunkItems.map((x) => String(x.targetStop.sub_route_code || ''))));
      const bus = pickBestBus(corridorCode, cSubCodes, paxSum);
      const stopIdsInGroup = Array.from(new Set(chunkItems.map((x) => x.targetStop.id)));
      const nonHubStops = stopIdsInGroup
        .map((id) => stopMap.get(id)!)
        .filter((s) => Boolean(s) && !s.is_hub);
      const orderedStops = sortCorridorStopsForDirection(nonHubStops, hubStop, direction);
      const orderedNonHub = orderedStops.filter((s) => !s.is_hub);
      const baseLabel = composeShuttleRouteLabel(orderedNonHub, bus.default_route_label);
      const routeLabel = chunks.length > 1 ? `${baseLabel} (Bus ${idx + 1}/${chunks.length})` : baseLabel;

      out.push({
        busId: bus.id,
        busCode: bus.bus_code,
        routeLabel,
        corridorCode,
        direction,
        seatCapacity: bus.seat_capacity,
        stopIds: orderedStops.map((s) => s.id),
        orderIds: chunkItems.map((x) => x.order.id),
        passengerCount: paxSum,
      });
    });

    return out;
  };

  const drafted: DraftedShuttleRun[] = [];
  for (const [corridorCode, items] of byCorridor.entries()) {
    const subGroups = new Map<string, OrderWithTarget[]>();
    for (const item of items) {
      const subKey = String(item.targetStop.sub_route_code || item.targetStop.code);
      const arr = subGroups.get(subKey) || [];
      arr.push(item);
      subGroups.set(subKey, arr);
    }

    const totalCorridorPax = items.reduce((acc, x) => acc + Math.max(1, Number(x.order.passenger_count || 1)), 0);
    const subPaxCounts = Array.from(subGroups.values()).map((grp) =>
      grp.reduce((acc, x) => acc + Math.max(1, Number(x.order.passenger_count || 1)), 0)
    );
    const maxSingleSubPax = Math.max(...subPaxCounts, 0);

    // Smart Consolidation rule:
    // If multiple sub-routes along the same main-road corridor have orders, every sub-route is low-volume
    // (< dedicatedThreshold), and combined passengers fit in 1 big bus -> merge them cleanly along the main road!
    const shouldConsolidate =
      subGroups.size > 1 && totalCorridorPax <= maxBusCap && maxSingleSubPax < dedicatedThreshold;

    if (shouldConsolidate) {
      drafted.push(...emitRunsForGroup(corridorCode, items, true));
    } else {
      for (const grpItems of subGroups.values()) {
        drafted.push(...emitRunsForGroup(corridorCode, grpItems, false));
      }
    }
  }

  return drafted;
}

/** Build ordered [lat, lon] main-road/toll control waypoints for Valhalla costing="bus" or OSRM routing. */
export function buildMainRoadControlWaypoints(params: {
  orderedStops: ShuttleStopRecord[];
  anchorWaypoints?: Array<[number, number]>;
}): Array<[number, number]> {
  const { orderedStops, anchorWaypoints = [] } = params;
  const stopPts: Array<[number, number]> = orderedStops
    .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
    .map((s) => [s.latitude, s.longitude]);

  if (stopPts.length < 2) return stopPts;
  if (anchorWaypoints.length < 2) return stopPts;

  // Inject highway/toll entrance anchor waypoints between hub & farthest non-hub corridor stops
  // whenever they lie near the bounding envelope without reversing direction.
  const first = stopPts[0];
  const last = stopPts[stopPts.length - 1];
  const minLat = Math.min(first[0], last[0]) - 0.04;
  const maxLat = Math.max(first[0], last[0]) + 0.04;
  const minLon = Math.min(first[1], last[1]) - 0.04;
  const maxLon = Math.max(first[1], last[1]) + 0.04;

  const isOutboundFromHub = orderedStops[0]?.is_hub === 1;
  const candidates = anchorWaypoints.filter(
    (wp) => wp[0] >= minLat && wp[0] <= maxLat && wp[1] >= minLon && wp[1] <= maxLon
  );
  const orientedAnchors = isOutboundFromHub ? candidates : [...candidates].reverse();

  // Keep unique waypoints spaced >= 400m from any stop so Valhalla doesn't duplicate micro-loops
  const distSq = (a: [number, number], b: [number, number]) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  const filteredAnchors = orientedAnchors.filter(
    (wp) => !stopPts.some((sp) => distSq(wp, sp) < 0.0035 * 0.0035)
  );

  // Interleave hub -> relevant toll/arterial entrance anchors -> stops (or reverse on inbound)
  const hubPt = stopPts[0];
  const restPts = stopPts.slice(1);
  if (isOutboundFromHub) {
    // Only inject the earliest highway entrance anchor (e.g. Cikarang Barat Toll Gate) between Hub and first stop
    const gateAnchor = filteredAnchors.slice(0, 2);
    return [hubPt, ...gateAnchor, ...restPts];
  }
  const tailStops = stopPts.slice(0, -1);
  const finalHub = stopPts[stopPts.length - 1];
  const gateAnchor = filteredAnchors.slice(-2);
  return [...tailStops, ...gateAnchor, finalHub];
}

/** Deterministic main-road polyline fallback connecting control waypoints smoothly. */
export function buildPiecewiseArterialGeometry(waypoints: Array<[number, number]>): Array<[number, number]> {
  if (waypoints.length < 2) return waypoints;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const steps = 8;
    for (let k = i === 0 ? 0 : 1; k <= steps; k++) {
      const t = k / steps;
      pts.push([Number((a[0] + (b[0] - a[0]) * t).toFixed(6)), Number((a[1] + (b[1] - a[1]) * t).toFixed(6))]);
    }
  }
  return pts;
}

export interface DestinationCheckResult {
  query: string;
  matchedStops: ShuttleStopRecord[];
  passesThroughActiveRuns: ShuttleRunView[];
  passesThroughStandardBuses: Array<{
    bus: ShuttleBusRecord;
    corridorStops: ShuttleStopRecord[];
    matchedStop: ShuttleStopRecord;
    estimatedMinutes: number;
  }>;
  passes: boolean;
}

/** Check whether any active wave run or standard SEIN-P main-road bus corridor passes through a user's destination/stop. */
export function checkDestinationRouteMatch(params: {
  query?: string;
  stopId?: number | null;
  stops: ShuttleStopRecord[];
  buses: ShuttleBusRecord[];
  activeRuns: ShuttleRunView[];
  direction?: ShuttleDirection;
}): DestinationCheckResult {
  const { query = '', stopId, stops, buses, activeRuns, direction = 'OUTBOUND' } = params;
  const activeStops = stops.filter((s) => Number(s.is_active ?? 1) === 1 && !s.is_hub);
  const hubStop = stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P');
  const qNorm = String(query || '').trim().toLowerCase();

  let matchedStops: ShuttleStopRecord[] = [];
  if (stopId && Number.isFinite(Number(stopId))) {
    const exact = activeStops.find((s) => s.id === Number(stopId));
    if (exact) matchedStops = [exact];
  } else if (qNorm) {
    matchedStops = activeStops.filter((s) => {
      const haystack = `${s.name} ${s.short_label} ${s.road_name} ${s.sub_route_label || ''} ${s.code}`.toLowerCase();
      return haystack.includes(qNorm) || qNorm.split(/\s+/).every((tok) => tok.length >= 2 && haystack.includes(tok));
    });
  }

  const matchedIds = new Set(matchedStops.map((s) => s.id));
  const passesThroughActiveRuns = activeRuns.filter((run) =>
    Array.isArray(run.stop_ids) && run.stop_ids.some((sid) => matchedIds.has(Number(sid)))
  );

  const passesThroughStandardBuses: DestinationCheckResult['passesThroughStandardBuses'] = [];
  const activeBuses = buses.filter((b) => Number(b.is_active ?? 1) === 1);

  for (const mStop of matchedStops) {
    const corridorNonHub = activeStops.filter((s) => s.corridor_code === mStop.corridor_code);
    const orderedCorridorStops = sortCorridorStopsForDirection(corridorNonHub, hubStop, direction);
    // Find buses primarily serving this sub-route or corridor
    const subBuses = activeBuses.filter((b) => b.default_sub_route_code === mStop.sub_route_code);
    const corrBuses =
      subBuses.length > 0 ? subBuses : activeBuses.filter((b) => b.default_corridor_code === mStop.corridor_code);

    for (const bus of corrBuses) {
      passesThroughStandardBuses.push({
        bus,
        corridorStops: orderedCorridorStops,
        matchedStop: mStop,
        estimatedMinutes: Math.max(5, Number(mStop.est_minutes_from_hub || 20)),
      });
    }
  }

  return {
    query,
    matchedStops,
    passesThroughActiveRuns,
    passesThroughStandardBuses,
    passes: matchedStops.length > 0 && (passesThroughActiveRuns.length > 0 || passesThroughStandardBuses.length > 0),
  };
}
