/**
 * Pure TypeScript Shuttle Bus Auto-Drafting, Route-Checker & Main-Road Waypoint Engine.
 * Zero DOM or Leaflet imports so both frontend UI and Vitest unit/API tests can import directly.
 */

import { SHUTTLE_AREA_DIRECTORY, type ShuttleDirection } from './shuttleCatalog';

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
  driver_assignment_mode?: 'POOL' | 'SAVED';
  is_active: number;
  is_online?: number;
  last_lat?: number | null;
  last_lon?: number | null;
  last_gps_at?: string | null;
}

/**
 * If a bus code itself contains a trailing capacity suffix like "(45p)" or "(29 pax)",
 * rewrite the number inside parentheses to match the Admin-configured seat capacity.
 */
export function syncBusCodeCapacityLabel(busCode: string, seatCapacity: number): string {
  const cleanCode = String(busCode || '').trim();
  const cap = Math.max(8, Math.min(80, Math.round(Number(seatCapacity) || 45)));
  if (!cleanCode) return cleanCode;
  if (/\(\s*\d+\s*(?:p|pax|kursi|seats?)?\s*\)\s*$/i.test(cleanCode)) {
    return cleanCode.replace(/\(\s*\d+\s*(?:p|pax|kursi|seats?)?\s*\)\s*$/i, `(${cap}p)`);
  }
  return cleanCode;
}

/**
 * Formats a bus code followed by its exact Admin-configured seat capacity (e.g. "L 93 (30p)"),
 * avoiding duplicate "(45p) (30p)" suffixes.
 */
export function formatBusCodeWithCapacity(busCode: string, seatCapacity: number): string {
  const cap = Math.max(8, Math.min(80, Math.round(Number(seatCapacity) || 45)));
  const base = String(busCode || '')
    .trim()
    .replace(/\s*\(\s*\d+\s*(?:p|pax|kursi|seats?)?\s*\)\s*$/i, '')
    .trim();
  return `${base || 'BUS'} (${cap}p)`;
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
  busId: number | null;
  busCode: string;
  routeLabel: string;
  corridorCode: string;
  direction: ShuttleDirection;
  seatCapacity: number;
  stopIds: number[];
  orderIds: number[];
  passengerCount: number;
  isExtraBus?: boolean;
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

export function computeCompassBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return (((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
}

export function computeBearingDiffDeg(aDeg: number, bDeg: number): number {
  const diff = Math.abs(((aDeg - bDeg + 540) % 360) - 180);
  return Number(diff.toFixed(1));
}

/**
 * Order stops along traffic flow monotonically:
 * - Single corridor: preserves explicit corridor `sequence_order` (OUTBOUND asc, INBOUND desc).
 * - Cross-corridor / AI-merged stops: NEVER interleaves resetting per-corridor sequence_order values;
 *   orders strictly by monotonic distance from SEIN-P hub (OUTBOUND near->far, INBOUND far->near) so
 *   merged buses never zig-zag backwards against traffic flow.
 */
export function sortCorridorStopsForDirection(
  stops: ShuttleStopRecord[],
  hubStop: ShuttleStopRecord | undefined,
  direction: ShuttleDirection
): ShuttleStopRecord[] {
  const nonHubRaw = stops.filter((s) => !s.is_hub);
  const uniqueCorridors = new Set(
    nonHubRaw
      .map((s) => String(s.corridor_code || s.corridor_id || '').trim().toUpperCase())
      .filter(Boolean)
  );
  const isMultiCorridor = uniqueCorridors.size > 1;

  let nonHub: ShuttleStopRecord[];
  if (isMultiCorridor && hubStop && Number.isFinite(hubStop.latitude) && Number.isFinite(hubStop.longitude)) {
    nonHub = [...nonHubRaw].sort((a, b) => {
      const distA = shuttleHaversineKm(hubStop.latitude, hubStop.longitude, Number(a.latitude), Number(a.longitude));
      const distB = shuttleHaversineKm(hubStop.latitude, hubStop.longitude, Number(b.latitude), Number(b.longitude));
      if (Math.abs(distA - distB) > 0.15) {
        return direction === 'OUTBOUND' ? distA - distB : distB - distA;
      }
      return direction === 'OUTBOUND' ? a.sequence_order - b.sequence_order : b.sequence_order - a.sequence_order;
    });
  } else {
    nonHub = [...nonHubRaw].sort((a, b) =>
      direction === 'OUTBOUND' ? a.sequence_order - b.sequence_order : b.sequence_order - a.sequence_order
    );
  }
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
 * 2. Merges low-volume sub-routes (< dedicatedThreshold, default 7 passengers) along the same main-road corridor
 *    so routes with fewer than 7 passengers consolidate cleanly with same-direction routes.
 * 3. Keeps dedicated buses per sub-route when demand reaches >= dedicatedThreshold (7+ passengers).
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
  const { orders, stops, buses, direction, dedicatedThreshold = 7 } = params;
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
  let extraBusSeq = 0;

  interface SelectedBusChoice {
    id: number | null;
    bus_code: string;
    seat_capacity: number;
    default_route_label?: string;
    default_sub_route_code?: string;
    isExtraBus: boolean;
  }

  const pickBestBus = (corridorCode: string, subRouteCodes: string[], neededSeats: number): SelectedBusChoice => {
    const unused = activeBuses.filter((b) => !usedBusIds.has(b.id));

    // Never silently double-assign the same physical bus on the same departure wave!
    // If all fleet buses are already allocated, flag an Extra / Standby charter bus request clearly.
    if (unused.length === 0) {
      extraBusSeq += 1;
      return {
        id: null,
        bus_code: `EXTRA-${extraBusSeq}`,
        seat_capacity: neededSeats > 29 ? 45 : 29,
        default_route_label: undefined,
        default_sub_route_code: undefined,
        isExtraBus: true,
      };
    }

    // 1. Exact sub-route match fitting neededSeats
    const exactSub = unused.find(
      (b) => subRouteCodes.includes(String(b.default_sub_route_code || '')) && b.seat_capacity >= neededSeats
    );
    if (exactSub) {
      usedBusIds.add(exactSub.id);
      return { ...exactSub, isExtraBus: false };
    }

    // 2. Exact sub-route match (largest capacity)
    const anySub = unused.find((b) => subRouteCodes.includes(String(b.default_sub_route_code || '')));
    if (anySub && neededSeats <= anySub.seat_capacity) {
      usedBusIds.add(anySub.id);
      return { ...anySub, isExtraBus: false };
    }

    // 3. Same corridor, prefer big bus if neededSeats > 29 else fitting smallest adequate bus
    const corrMatches = unused
      .filter((b) => String(b.default_corridor_code || '') === corridorCode)
      .sort((a, b) => a.seat_capacity - b.seat_capacity);
    const corrFit = corrMatches.find((b) => b.seat_capacity >= neededSeats);
    if (corrFit) {
      usedBusIds.add(corrFit.id);
      return { ...corrFit, isExtraBus: false };
    }
    if (corrMatches.length > 0) {
      const biggestCorr = corrMatches[corrMatches.length - 1];
      usedBusIds.add(biggestCorr.id);
      return { ...biggestCorr, isExtraBus: false };
    }

    // 4. Any unused bus with sufficient capacity
    const anyFit = [...unused].sort((a, b) => a.seat_capacity - b.seat_capacity).find((b) => b.seat_capacity >= neededSeats);
    if (anyFit) {
      usedBusIds.add(anyFit.id);
      return { ...anyFit, isExtraBus: false };
    }

    const largest = [...unused].sort((a, b) => b.seat_capacity - a.seat_capacity)[0];
    usedBusIds.add(largest.id);
    return { ...largest, isExtraBus: false };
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
          isExtraBus: chosenBus.isExtraBus,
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
        isExtraBus: bus.isExtraBus,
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

    const subEntries = Array.from(subGroups.entries()).map(([subKey, grp]) => ({
      subKey,
      items: grp,
      pax: grp.reduce((acc, x) => acc + Math.max(1, Number(x.order.passenger_count || 1)), 0),
    }));

    const dedicatedEntries = subEntries.filter((e) => e.pax >= dedicatedThreshold);
    const lowVolEntries = subEntries.filter((e) => e.pax < dedicatedThreshold);

    // Smart Same-Direction Consolidation rule (< dedicatedThreshold, default 7 pax):
    // - Sub-routes with >= 7 pax get dedicated buses.
    // - Sub-routes with < 7 pax merge together along the same main-road corridor (or attach to a same-direction
    //   corridor bus with spare capacity if only 1 low-volume sub-route exists on that corridor).
    if (lowVolEntries.length === 0) {
      for (const entry of dedicatedEntries) {
        drafted.push(...emitRunsForGroup(corridorCode, entry.items, false));
      }
    } else if (dedicatedEntries.length === 0) {
      drafted.push(...emitRunsForGroup(corridorCode, items, lowVolEntries.length > 1));
    } else if (lowVolEntries.length >= 2) {
      for (const entry of dedicatedEntries) {
        drafted.push(...emitRunsForGroup(corridorCode, entry.items, false));
      }
      const mergedLowItems = lowVolEntries.flatMap((e) => e.items);
      drafted.push(...emitRunsForGroup(corridorCode, mergedLowItems, true));
    } else {
      // Exactly 1 low-volume sub-route (< 7 pax) alongside >= 1 dedicated sub-route on the same corridor:
      // attach the < 7 pax group to the same-direction corridor bus with the most spare seats if it fits.
      const lowEntry = lowVolEntries[0];
      const sortedDedicated = [...dedicatedEntries].sort((a, b) => a.pax - b.pax);
      const mergeTarget = sortedDedicated.find((d) => d.pax + lowEntry.pax <= maxBusCap);
      if (mergeTarget) {
        for (const entry of dedicatedEntries) {
          if (entry.subKey === mergeTarget.subKey) {
            drafted.push(...emitRunsForGroup(corridorCode, [...entry.items, ...lowEntry.items], true));
          } else {
            drafted.push(...emitRunsForGroup(corridorCode, entry.items, false));
          }
        }
      } else {
        for (const entry of dedicatedEntries) {
          drafted.push(...emitRunsForGroup(corridorCode, entry.items, false));
        }
        drafted.push(...emitRunsForGroup(corridorCode, lowEntry.items, false));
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
  // Only inject an anchor if it genuinely lies between hub and the adjacent stop (no overshoot/U-turn).
  const isAnchorOnPath = (a: [number, number], b: [number, number], wp: [number, number]): boolean => {
    const ab = shuttleHaversineKm(a[0], a[1], b[0], b[1]);
    if (ab < 2.0) return false;
    const aw = shuttleHaversineKm(a[0], a[1], wp[0], wp[1]);
    const wb = shuttleHaversineKm(wp[0], wp[1], b[0], b[1]);
    return aw >= 0.45 && wb >= 0.45 && aw < ab * 0.92 && wb < ab * 0.92 && aw + wb <= ab * 1.24;
  };

  if (isOutboundFromHub) {
    const hubPt = stopPts[0];
    const firstStop = stopPts[1];
    const restPts = stopPts.slice(1);
    const gateAnchor = filteredAnchors.filter((wp) => isAnchorOnPath(hubPt, firstStop, wp)).slice(0, 2);
    return [hubPt, ...gateAnchor, ...restPts];
  }
  const tailStops = stopPts.slice(0, -1);
  const lastNonHub = tailStops[tailStops.length - 1];
  const finalHub = stopPts[stopPts.length - 1];
  const gateAnchor = filteredAnchors.filter((wp) => isAnchorOnPath(lastNonHub, finalHub, wp)).slice(-2);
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

export function shuttleHaversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export interface ResolvedDestinationPlace {
  name: string;
  address: string;
  lat: number;
  lon: number;
  source: 'DIRECT_STOP' | 'AREA_DIRECTORY' | 'POI_INDEX' | 'GEOCODER' | 'USER_GPS';
}

export interface ShuttleBusRecommendation {
  stop: ShuttleStopRecord;
  distanceKm: number;
  estimatedMinutes: number;
  corridorStops: ShuttleStopRecord[];
  activeRuns: ShuttleRunView[];
  primaryBus: ShuttleBusRecord | null;
  busCode: string;
  routeLabel: string;
  isActiveRun: boolean;
}

export type ShuttleCoverageStatus = 'DIRECT_STOP' | 'PASSED_NEARBY' | 'NEAREST_MAIN_ROAD' | 'OUT_OF_RANGE' | 'NOT_FOUND';

export interface DestinationCheckResult {
  query: string;
  coverageStatus: ShuttleCoverageStatus;
  resolvedDestination: ResolvedDestinationPlace | null;
  matchedStops: ShuttleStopRecord[];
  passesThroughActiveRuns: ShuttleRunView[];
  passesThroughStandardBuses: Array<{
    bus: ShuttleBusRecord;
    corridorStops: ShuttleStopRecord[];
    matchedStop: ShuttleStopRecord;
    estimatedMinutes: number;
    distanceKm?: number;
  }>;
  recommendedBus: ShuttleBusRecommendation | null;
  recommendations: ShuttleBusRecommendation[];
  passes: boolean;
}

export function findShuttleAreaDirectoryMatch(query: string): ResolvedDestinationPlace | null {
  const qNorm = String(query || '').trim().toLowerCase().replace(/[^\p{L}\p{N}\s.-]/gu, ' ').replace(/\s+/g, ' ');
  if (!qNorm || qNorm.length < 2) return null;
  const qTokens = qNorm.split(' ').filter((t) => t.length >= 2);

  let best: { score: number; area: (typeof SHUTTLE_AREA_DIRECTORY)[number] } | null = null;
  for (const area of SHUTTLE_AREA_DIRECTORY) {
    const nameL = area.name.toLowerCase();
    const addrL = area.address.toLowerCase();
    const kws = area.keywords.map((k) => k.toLowerCase());
    const hay = `${nameL} ${addrL} ${kws.join(' ')}`;

    let score = 0;
    if (kws.some((k) => k === qNorm) || nameL === qNorm) score += 200;
    else if (kws.some((k) => qNorm.includes(k) || k.includes(qNorm))) score += 130;
    else if (nameL.includes(qNorm) || addrL.includes(qNorm)) score += 110;

    if (qTokens.length > 0) {
      let matched = 0;
      for (const tok of qTokens) {
        if (hay.includes(tok)) matched += 1;
      }
      if (matched === qTokens.length) score += 80;
      else if (matched > 0 && qTokens.length > 1) score += matched * 22;
    }

    if (score >= 70 && (!best || score > best.score)) {
      best = { score, area };
    }
  }

  if (!best) return null;
  return {
    name: best.area.name,
    address: best.area.address,
    lat: best.area.lat,
    lon: best.area.lon,
    source: 'AREA_DIRECTORY',
  };
}

/**
 * Check whether any active wave run or standard SEIN-P main-road bus corridor passes through
 * or near a passenger's home/destination, and automatically recommend which bus & main-road stop to book.
 */
export function checkDestinationRouteMatch(params: {
  query?: string;
  stopId?: number | null;
  resolvedLocation?: ResolvedDestinationPlace | null;
  stops: ShuttleStopRecord[];
  buses: ShuttleBusRecord[];
  activeRuns: ShuttleRunView[];
  direction?: ShuttleDirection;
}): DestinationCheckResult {
  const { query = '', stopId, resolvedLocation = null, stops, buses, activeRuns, direction = 'OUTBOUND' } = params;
  const activeStops = stops.filter((s) => Number(s.is_active ?? 1) === 1 && !s.is_hub);
  const hubStop = stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P');
  const activeBuses = buses.filter((b) => Number(b.is_active ?? 1) === 1);
  const qNorm = String(query || '').trim().toLowerCase();

  const buildRecommendationForStop = (mStop: ShuttleStopRecord, distanceKm: number): ShuttleBusRecommendation => {
    const corridorNonHub = activeStops.filter((s) => s.corridor_code === mStop.corridor_code);
    const orderedCorridorStops = sortCorridorStopsForDirection(corridorNonHub, hubStop, direction);
    const matchingRuns = activeRuns.filter((run) => Array.isArray(run.stop_ids) && run.stop_ids.some((sid) => Number(sid) === Number(mStop.id)));
    const subBuses = activeBuses.filter((b) => b.default_sub_route_code === mStop.sub_route_code);
    const corrBuses = subBuses.length > 0 ? subBuses : activeBuses.filter((b) => b.default_corridor_code === mStop.corridor_code);
    const primaryBus = corrBuses[0] || null;
    const primaryRun = matchingRuns[0] || null;

    return {
      stop: mStop,
      distanceKm: Number(distanceKm.toFixed(1)),
      estimatedMinutes: Math.max(5, Number(mStop.est_minutes_from_hub || 20)),
      corridorStops: orderedCorridorStops,
      activeRuns: matchingRuns,
      primaryBus,
      busCode: primaryRun?.bus_code || primaryBus?.bus_code || 'SHUTTLE',
      routeLabel: primaryRun?.route_label || primaryBus?.default_route_label || mStop.sub_route_label || mStop.short_label,
      isActiveRun: Boolean(primaryRun),
    };
  };

  let directMatchedStops: ShuttleStopRecord[] = [];
  if (stopId && Number.isFinite(Number(stopId))) {
    const exact = activeStops.find((s) => s.id === Number(stopId));
    if (exact) directMatchedStops = [exact];
  } else if (qNorm) {
    directMatchedStops = activeStops.filter((s) => {
      const haystack = `${s.name} ${s.short_label} ${s.road_name} ${s.sub_route_label || ''} ${s.code}`.toLowerCase();
      return haystack.includes(qNorm) || qNorm.split(/\s+/).every((tok) => tok.length >= 2 && haystack.includes(tok));
    });
  }

  let effectiveResolved: ResolvedDestinationPlace | null = resolvedLocation;
  let coverageStatus: ShuttleCoverageStatus = 'NOT_FOUND';
  let recommendations: ShuttleBusRecommendation[] = [];

  if (directMatchedStops.length > 0) {
    coverageStatus = 'DIRECT_STOP';
    const first = directMatchedStops[0];
    effectiveResolved = effectiveResolved || {
      name: first.name,
      address: first.road_name,
      lat: Number(first.latitude),
      lon: Number(first.longitude),
      source: 'DIRECT_STOP',
    };
    recommendations = directMatchedStops.slice(0, 3).map((st) => buildRecommendationForStop(st, 0));
  } else {
    // Try curated Bekasi/Cikarang/Karawang/Jakarta residential area directory if caller didn't supply geocoded location
    if (!effectiveResolved && qNorm) {
      effectiveResolved = findShuttleAreaDirectoryMatch(qNorm);
    }

    if (effectiveResolved && Number.isFinite(effectiveResolved.lat) && Number.isFinite(effectiveResolved.lon)) {
      const ranked = activeStops
        .map((st) => ({
          stop: st,
          distKm: shuttleHaversineKm(effectiveResolved!.lat, effectiveResolved!.lon, Number(st.latitude), Number(st.longitude)),
        }))
        .sort((a, b) => a.distKm - b.distKm);

      if (ranked.length > 0) {
        const nearestDist = ranked[0].distKm;
        if (nearestDist <= 4.5) {
          coverageStatus = 'PASSED_NEARBY';
        } else if (nearestDist <= 15) {
          coverageStatus = 'NEAREST_MAIN_ROAD';
        } else {
          coverageStatus = 'OUT_OF_RANGE';
        }
        recommendations = ranked.slice(0, 3).map((r) => buildRecommendationForStop(r.stop, r.distKm));
      }
    }
  }

  const matchedStops =
    coverageStatus === 'OUT_OF_RANGE' || coverageStatus === 'NOT_FOUND'
      ? []
      : recommendations.map((r) => r.stop);

  const matchedIds = new Set(matchedStops.map((s) => s.id));
  const passesThroughActiveRuns = activeRuns.filter(
    (run) => Array.isArray(run.stop_ids) && run.stop_ids.some((sid) => matchedIds.has(Number(sid)))
  );

  const passesThroughStandardBuses: DestinationCheckResult['passesThroughStandardBuses'] = [];
  const seenBusStop = new Set<string>();
  for (const rec of recommendations) {
    if (coverageStatus === 'OUT_OF_RANGE') break;
    const subBuses = activeBuses.filter((b) => b.default_sub_route_code === rec.stop.sub_route_code);
    const corrBuses =
      subBuses.length > 0 ? subBuses : activeBuses.filter((b) => b.default_corridor_code === rec.stop.corridor_code);
    for (const bus of corrBuses) {
      const key = `${bus.id}:${rec.stop.id}`;
      if (seenBusStop.has(key)) continue;
      seenBusStop.add(key);
      passesThroughStandardBuses.push({
        bus,
        corridorStops: rec.corridorStops,
        matchedStop: rec.stop,
        estimatedMinutes: rec.estimatedMinutes,
        distanceKm: rec.distanceKm,
      });
    }
  }

  const recommendedBus = recommendations[0] || null;
  const passes =
    coverageStatus === 'DIRECT_STOP' ||
    coverageStatus === 'PASSED_NEARBY' ||
    coverageStatus === 'NEAREST_MAIN_ROAD';

  return {
    query,
    coverageStatus,
    resolvedDestination: effectiveResolved,
    matchedStops,
    passesThroughActiveRuns,
    passesThroughStandardBuses,
    recommendedBus,
    recommendations,
    passes,
  };
}

export interface AdjacentWaveBusConflict {
  busId: number;
  busCode: string;
  otherWaveId: number;
  otherDepartureTime: string;
  otherDirection: string;
  otherRouteLabel: string;
  gapMinutes: number;
}

function parseHhmmToMinutes(hhmm: string): number {
  const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Detects whether any bus assigned in the target wave is also assigned in another
 * non-completed wave on the same service_date within `minTurnaroundMinutes` (default 105 min,
 * e.g. Shift 2 05:30 vs 07:00 = 90 min gap).
 */
export function detectAdjacentWaveBusConflicts(params: {
  targetWaveId: number;
  targetDepartureTime: string;
  targetBusIds: number[];
  otherWaveRuns: Array<{
    wave_id: number;
    departure_time: string;
    direction: string;
    bus_id: number | null;
    bus_code: string;
    route_label: string;
    trip_status?: string;
  }>;
  minTurnaroundMinutes?: number;
}): AdjacentWaveBusConflict[] {
  const { targetWaveId, targetDepartureTime, targetBusIds, otherWaveRuns, minTurnaroundMinutes = 105 } = params;
  const targetMin = parseHhmmToMinutes(targetDepartureTime);
  if (!Number.isFinite(targetMin)) return [];
  const busIdSet = new Set<number>(targetBusIds.filter((id) => Number.isInteger(id) && id > 0));
  if (busIdSet.size === 0) return [];

  const conflicts: AdjacentWaveBusConflict[] = [];
  for (const r of otherWaveRuns) {
    if (Number(r.wave_id) === Number(targetWaveId)) continue;
    if (!r.bus_id || !busIdSet.has(Number(r.bus_id))) continue;
    if (String(r.trip_status || '').toUpperCase() === 'COMPLETED') continue;
    const otherMin = parseHhmmToMinutes(r.departure_time);
    if (!Number.isFinite(otherMin)) continue;
    const gap = Math.abs(targetMin - otherMin);
    if (gap < minTurnaroundMinutes) {
      conflicts.push({
        busId: Number(r.bus_id),
        busCode: String(r.bus_code || ''),
        otherWaveId: Number(r.wave_id),
        otherDepartureTime: String(r.departure_time),
        otherDirection: String(r.direction),
        otherRouteLabel: String(r.route_label || ''),
        gapMinutes: gap,
      });
    }
  }
  return conflicts;
}

