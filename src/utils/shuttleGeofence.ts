/**
 * Pure TypeScript GPS Geofencing evaluator for SEIN-P Shuttle Bus operations.
 * DOM-free so Vitest and Node server routes can import it directly.
 */

export const STOP_REACHED_RADIUS_METERS = 250;
export const ARRIVING_ALERT_RADIUS_METERS = 2200;

export interface GeofenceStopInput {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  is_hub?: number;
}

export interface GeofencePassengerInput {
  order_id: number;
  user_id: number;
  target_stop_id: number;
  arriving_notified_at?: string | null;
}

export interface GeofenceEvaluationResult {
  newlyReachedStopIds: number[];
  updatedReachedStopIds: number[];
  nextStopIndex: number;
  passengersToNotify: Array<{
    order_id: number;
    user_id: number;
    stop_id: number;
    stop_name: string;
    distance_km: number;
    eta_minutes: number;
  }>;
}

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function evaluateBusStopGeofence(params: {
  busLat: number;
  busLon: number;
  orderedStops: GeofenceStopInput[];
  alreadyReachedStopIds: number[];
  currentStopIndex: number;
  passengers: GeofencePassengerInput[];
  reachedRadiusMeters?: number;
  arrivingRadiusMeters?: number;
}): GeofenceEvaluationResult {
  const reachedRadius = params.reachedRadiusMeters ?? STOP_REACHED_RADIUS_METERS;
  const arrivingRadius = params.arrivingRadiusMeters ?? ARRIVING_ALERT_RADIUS_METERS;
  const reachedSet = new Set<number>(params.alreadyReachedStopIds.map(Number));
  const newlyReachedStopIds: number[] = [];
  let nextStopIndex = Math.max(0, Number(params.currentStopIndex || 0));

  const stopById = new Map<number, GeofenceStopInput>();
  params.orderedStops.forEach((st, idx) => {
    stopById.set(Number(st.id), st);
    const distM = haversineMeters(params.busLat, params.busLon, Number(st.latitude), Number(st.longitude));
    if (distM <= reachedRadius && !reachedSet.has(Number(st.id))) {
      reachedSet.add(Number(st.id));
      newlyReachedStopIds.push(Number(st.id));
      nextStopIndex = Math.max(nextStopIndex, idx + 1);
    }
  });

  const passengersToNotify: GeofenceEvaluationResult['passengersToNotify'] = [];
  for (const pax of params.passengers) {
    if (pax.arriving_notified_at) continue;
    const stopId = Number(pax.target_stop_id);
    if (reachedSet.has(stopId)) continue;
    const st = stopById.get(stopId);
    if (!st) continue;
    const distM = haversineMeters(params.busLat, params.busLon, Number(st.latitude), Number(st.longitude));
    if (distM <= arrivingRadius) {
      const roadKm = Number(((distM / 1000) * 1.25).toFixed(2));
      const etaMin = Math.max(1, Math.round((roadKm / 32) * 60));
      passengersToNotify.push({
        order_id: Number(pax.order_id),
        user_id: Number(pax.user_id),
        stop_id: stopId,
        stop_name: st.name,
        distance_km: roadKm,
        eta_minutes: etaMin,
      });
    }
  }

  return {
    newlyReachedStopIds,
    updatedReachedStopIds: Array.from(reachedSet),
    nextStopIndex,
    passengersToNotify,
  };
}
