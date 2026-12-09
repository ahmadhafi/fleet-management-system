/**
 * Shared road-routing & driver/passenger active-leg helpers.
 * Pure TypeScript (no DOM/Leaflet imports) so both UI and unit tests can import directly.
 */

export interface LatLon {
  lat: number;
  lon: number;
}

export interface RoadRouteResult {
  distanceKm: number;
  durationMin: number;
  etaIso: string;
  etaText: string;
  geometry: Array<[number, number]>;
  source: string;
}

export type DriverRoutePhase = 'PICKUP' | 'DESTINATION' | 'TRIP';

export interface DriverActiveLeg {
  phase: DriverRoutePhase;
  from: LatLon;
  to: LatLon;
  targetLabel: string;
  targetMode: 'PICKUP' | 'DESTINATION';
}

export function isValidLatLon(p: LatLon | null | undefined): p is LatLon {
  return Boolean(p && Number.isFinite(p.lat) && Number.isFinite(p.lon));
}

export function isValidRoadGeometry(geom: unknown): geom is Array<[number, number]> {
  if (!Array.isArray(geom) || geom.length < 2) return false;
  return geom.every(
    (pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1]))
  );
}

/** Great-circle distance in meters between two WGS84 coordinates. */
export function haversineMeters(a: LatLon, b: LatLon): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLon * sinLon;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

/**
 * Determines the active road-navigation leg for the Driver App:
 * - Before passenger pickup (APPROVED / DITUGASKAN): route from Driver's live GPS -> Pickup point.
 *   (Falls back to Pickup -> Destination only if driver GPS is unavailable or already at pickup.)
 * - During trip (IN_PROGRESS): route from Driver's live GPS (or Pickup) -> Destination point.
 */
export function computeDriverActiveLeg(params: {
  tripInProgress: boolean;
  driverGps: LatLon | null | undefined;
  pickupCoords: LatLon | null | undefined;
  destCoords: LatLon | null | undefined;
  pickupLabel?: string;
  destLabel?: string;
}): DriverActiveLeg | null {
  const { tripInProgress, driverGps, pickupCoords, destCoords, pickupLabel, destLabel } = params;
  const hasGps = isValidLatLon(driverGps);
  const hasPickup = isValidLatLon(pickupCoords);
  const hasDest = isValidLatLon(destCoords);

  if (!tripInProgress) {
    // Heading to pick up the passenger: always show live Driver GPS -> Pickup road route
    if (hasGps && hasPickup) {
      const distToPickupM = haversineMeters(driverGps, pickupCoords);
      // If driver isn't already standing right on top of the pickup pin (>30m), or if origin === dest,
      // the active route is Driver GPS -> Pickup.
      const tripSamePoint = hasDest && haversineMeters(pickupCoords, destCoords) < 100;
      if (distToPickupM >= 30 || tripSamePoint || !hasDest) {
        return {
          phase: 'PICKUP',
          from: driverGps,
          to: pickupCoords,
          targetLabel: (pickupLabel || destLabel || 'Pickup').trim(),
          targetMode: 'PICKUP',
        };
      }
    }
    if (hasPickup && hasDest) {
      return {
        phase: 'TRIP',
        from: pickupCoords,
        to: destCoords,
        targetLabel: (destLabel || pickupLabel || 'Destination').trim(),
        targetMode: 'DESTINATION',
      };
    }
    if (hasGps && hasDest) {
      return {
        phase: 'DESTINATION',
        from: driverGps,
        to: destCoords,
        targetLabel: (destLabel || 'Destination').trim(),
        targetMode: 'DESTINATION',
      };
    }
    return null;
  }

  // Trip is IN_PROGRESS: route from Driver's live GPS (or Pickup fallback) -> Destination
  if (hasDest) {
    const start = hasGps ? driverGps : hasPickup ? pickupCoords : null;
    if (start) {
      return {
        phase: 'DESTINATION',
        from: start,
        to: destCoords,
        targetLabel: (destLabel || 'Destination').trim(),
        targetMode: 'DESTINATION',
      };
    }
  }
  if (hasGps && hasPickup) {
    return {
      phase: 'PICKUP',
      from: driverGps,
      to: pickupCoords,
      targetLabel: (pickupLabel || 'Pickup').trim(),
      targetMode: 'PICKUP',
    };
  }
  return null;
}

/**
 * Fetches a real street-level driving route by racing the server /api/route proxy
 * (OSRM + OSM-DE + Valhalla) against direct OSRM/OSM-DE endpoints.
 * Rejects synthetic fallback curves so a real road geometry always wins when available.
 */
export async function fetchBestRoadRoute(
  from: LatLon,
  to: LatLon,
  apiFetcher: (url: string) => Promise<any>,
  departureIso?: string
): Promise<RoadRouteResult | null> {
  if (!isValidLatLon(from) || !isValidLatLon(to)) return null;

  const baseMs =
    departureIso && !Number.isNaN(new Date(departureIso).getTime()) ? new Date(departureIso).getTime() : Date.now();

  const fetchDirectOsrm = async (url: string, sourceName: string): Promise<RoadRouteResult> => {
    const ctrl = new AbortController();
    const timer = globalThis.setTimeout(() => ctrl.abort(), 7000);
    try {
      const resp = await fetch(url, { signal: ctrl.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const rt = data?.routes?.[0];
      if (!rt || typeof rt.distance !== 'number' || typeof rt.duration !== 'number') {
        throw new Error('No OSRM route');
      }
      const geom = Array.isArray(rt.geometry?.coordinates)
        ? rt.geometry.coordinates
            .filter((pt: any) => Array.isArray(pt) && pt.length >= 2)
            .map((pt: any) => [Number(pt[1]), Number(pt[0])] as [number, number])
        : [];
      if (!isValidRoadGeometry(geom)) throw new Error('Empty OSRM geometry');
      const distanceKm = Math.max(0.2, Number((rt.distance / 1000).toFixed(1)));
      const durationMin = Math.max(2, Math.round((rt.duration * 1.2) / 60));
      const etaDate = new Date(baseMs + durationMin * 60_000);
      return {
        distanceKm,
        durationMin,
        etaIso: etaDate.toISOString(),
        etaText: etaDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        geometry: geom,
        source: sourceName,
      };
    } finally {
      globalThis.clearTimeout(timer);
    }
  };

  let serverFallback: RoadRouteResult | null = null;

  const fetchServerRoute = async (): Promise<RoadRouteResult> => {
    const depParam = departureIso ? `&departureTime=${encodeURIComponent(departureIso)}` : '';
    const r = await apiFetcher(
      `/api/route?originLat=${encodeURIComponent(from.lat)}&originLon=${encodeURIComponent(from.lon)}&destLat=${encodeURIComponent(
        to.lat
      )}&destLon=${encodeURIComponent(to.lon)}${depParam}`
    );
    if (!r || !isValidRoadGeometry(r.geometry) || !(Number(r.distanceKm) > 0)) {
      throw new Error('Invalid server route');
    }
    const dMin = Math.max(1, Math.round(Number(r.durationMin || 2)));
    const etaDate = r.etaIso ? new Date(r.etaIso) : new Date(baseMs + dMin * 60_000);
    const parsed: RoadRouteResult = {
      distanceKm: Number(Number(r.distanceKm).toFixed(1)),
      durationMin: dMin,
      etaIso: etaDate.toISOString(),
      etaText: r.etaText || etaDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      geometry: r.geometry,
      source: String(r.source || 'server'),
    };
    if (parsed.source === 'fallback') {
      serverFallback = parsed;
      throw new Error('Server route fell back');
    }
    return parsed;
  };

  try {
    return await Promise.any([
      fetchServerRoute(),
      fetchDirectOsrm(
        `https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson`,
        'browser-osrm'
      ),
      fetchDirectOsrm(
        `https://routing.openstreetmap.de/routed-car/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson`,
        'browser-osm-de'
      ),
    ]);
  } catch {
    return serverFallback;
  }
}
