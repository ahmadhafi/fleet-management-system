import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ArrowLeft, Crosshair, LocateFixed, Loader2, Navigation2, Users, WifiOff, Layers, Map as MapIcon, Mountain, Plus, Minus, Maximize2, Minimize2, Scan } from 'lucide-react';
import { apiRequest } from '../api';
import { computeMapBearingDegrees, getDriverAvatarDataUri, getTopDownMapCarSvg } from './CarAvatarArt';
import { useAppLanguage } from '../utils/i18n';

export interface GeoPlace {
  name: string;
  address: string;
  lat: number;
  lon: number;
}

export interface UserLocationPin {
  user_id: number;
  nickname: string;
  group_username: string;
  role: string;
  group_name?: string;
  latitude: number;
  longitude: number;
  accuracy_meters?: number | null;
  address_label?: string | null;
  updated_at: string;
}

export interface FleetVehiclePosition {
  id: number;
  registration_plate: string;
  plate_number?: string;
  make: string;
  model: string;
  model_name?: string;
  car_type: string;
  energy_type: string;
  status: string;
  battery_percent?: number | null;
  current_odometer?: number;
  latitude: number;
  longitude: number;
  lat?: number;
  lng?: number;
  location_label?: string;
  is_following_driver?: boolean;
  following_driver_name?: string | null;
  driver_name?: string;
  driver_phone?: string;
  driver_photo_url?: string | null;
  driver_licence_number?: string;
  driver_licence_expiry?: string;
  active_trip?: {
    id: number;
    purpose: string;
    origin?: string;
    destination: string;
    start_time: string;
    actual_start_time?: string;
    start_odometer?: number;
    start_odometer_photo_url?: string;
    start_odometer_time?: string;
    passenger_nickname?: string;
    passengers_json?: string;
    passenger_count?: number;
    requester_nickname?: string;
    requester_username?: string;
    requester_department?: string;
    ride_duration_formatted?: string;
  } | null;
}

const DEFAULT_CENTER: [number, number] = [-6.19834, 106.88873];

export type MapLayerKey = 'streets' | 'satellite' | 'terrain';

export const GOOGLE_MAPS_STREETS_URL = 'https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}';
export const GOOGLE_MAPS_SATELLITE_URL = 'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}';
export const GOOGLE_MAPS_TERRAIN_URL = 'https://mt{s}.google.com/vt/lyrs=p&x={x}&y={y}&z={z}';
export const CARTO_VOYAGER_URL = 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';
export const OSM_FALLBACK_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
export const SATELLITE_FALLBACK_TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
export const TERRAIN_FALLBACK_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';

export const MAP_LAYERS: Record<MapLayerKey, { name: string; url: string; fallbackUrl: string; options: L.TileLayerOptions; fallbackOptions: L.TileLayerOptions }> = {
  streets: {
    name: 'Streets',
    url: GOOGLE_MAPS_STREETS_URL,
    fallbackUrl: CARTO_VOYAGER_URL,
    options: {
      maxZoom: 21,
      subdomains: ['0', '1', '2', '3'],
      updateWhenZooming: false,
      updateWhenIdle: false,
      keepBuffer: 4,
      attribution: '&copy; <a href="https://www.google.com/maps" target="_blank" rel="noreferrer">Google Maps</a> &copy; <a href="https://carto.com/" target="_blank" rel="noreferrer">CARTO</a>',
    },
    fallbackOptions: {
      maxZoom: 20,
      subdomains: ['a', 'b', 'c', 'd'],
      updateWhenZooming: false,
      updateWhenIdle: false,
      keepBuffer: 4,
      attribution: '&copy; <a href="https://carto.com/attributions" target="_blank" rel="noreferrer">CARTO</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
    },
  },
  satellite: {
    name: 'Satellite',
    url: GOOGLE_MAPS_SATELLITE_URL,
    fallbackUrl: SATELLITE_FALLBACK_TILE_URL,
    options: {
      maxZoom: 21,
      subdomains: ['0', '1', '2', '3'],
      updateWhenZooming: false,
      updateWhenIdle: false,
      keepBuffer: 4,
      attribution: '&copy; <a href="https://www.google.com/maps" target="_blank" rel="noreferrer">Google Maps</a> &mdash; Satellite Hybrid',
    },
    fallbackOptions: {
      maxZoom: 19,
      updateWhenZooming: false,
      updateWhenIdle: false,
      keepBuffer: 4,
      attribution: 'Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community',
    },
  },
  terrain: {
    name: 'Terrain',
    url: GOOGLE_MAPS_TERRAIN_URL,
    fallbackUrl: TERRAIN_FALLBACK_TILE_URL,
    options: {
      maxZoom: 20,
      subdomains: ['0', '1', '2', '3'],
      updateWhenZooming: false,
      updateWhenIdle: false,
      keepBuffer: 4,
      attribution: '&copy; <a href="https://www.google.com/maps" target="_blank" rel="noreferrer">Google Maps</a> &mdash; Topographic Terrain',
    },
    fallbackOptions: {
      maxZoom: 19,
      subdomains: ['a', 'b', 'c'],
      updateWhenZooming: false,
      updateWhenIdle: false,
      keepBuffer: 4,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
    },
  },
};

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function estimateRouteMetrics(
  origin?: string,
  destination?: string,
  originCoords?: { lat: number; lon: number } | null,
  destCoords?: { lat: number; lon: number } | null
): { distanceKm: number; durationMin: number } {
  if (!destination || !destination.trim()) {
    return { distanceKm: 0, durationMin: 0 };
  }
  if (originCoords && destCoords) {
    const straightKm = haversineKm(originCoords.lat, originCoords.lon, destCoords.lat, destCoords.lon);
    const roadKm = Math.max(0.8, Number((straightKm * 1.28).toFixed(1)));
    const durationMin = Math.max(4, Math.round(roadKm * 2.4 + 4));
    return { distanceKm: roadKm, durationMin };
  }
  const str = `${origin || ''}->${destination}`;
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) % 1000;
  }
  const distanceKm = Number((2.5 + (h % 180) / 10).toFixed(1));
  const durationMin = Math.max(6, Math.round(distanceKm * 2.3 + 5));
  return { distanceKm, durationMin };
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatWhatsAppUrl(rawPhone: string): string {
  let clean = (rawPhone || '').replace(/\D/g, '');
  if (clean.startsWith('0')) {
    clean = '62' + clean.slice(1);
  } else if (!clean.startsWith('62')) {
    clean = '62' + clean;
  }
  return `https://wa.me/+${clean}`;
}

export function formatPhoneCallUrl(rawPhone: string): string {
  let clean = (rawPhone || '').replace(/[^\d+]/g, '');
  if (clean.startsWith('0')) {
    clean = '+62' + clean.slice(1);
  } else if (!clean.startsWith('+')) {
    clean = '+62' + clean;
  }
  return `tel:${clean}`;
}

export interface RouteCalculationResult {
  distanceKm: number;
  durationMin: number;
  etaIso?: string;
  etaText?: string;
  geometry?: Array<[number, number]>;
}

export interface ShuttleStopMapPin {
  id: number;
  name: string;
  shortLabel?: string;
  roadName?: string;
  roadType?: string;
  lat: number;
  lon: number;
  isHub?: boolean;
  isHighlighted?: boolean;
  isReached?: boolean;
  sequenceOrder?: number;
  paxCount?: number;
  stopAction?: 'PICKUP' | 'DROPOFF' | 'PASS_THROUGH';
  boardedCount?: number;
}

export interface ShuttleBusMapPin {
  id: number;
  busCode: string;
  routeLabel?: string;
  driverName?: string | null;
  lat: number;
  lon: number;
  isOnline?: boolean;
  tripStatus?: string;
  lastGpsAt?: string | null;
}

export interface ShuttleMapOverlay {
  stops?: ShuttleStopMapPin[];
  buses?: ShuttleBusMapPin[];
  routeGeometry?: Array<[number, number]> | null;
  targetPin?: { name: string; address?: string; lat: number; lon: number; connectTo?: { lat: number; lon: number } | null } | null;
  fitKey?: string;
}

interface MapViewProps {
  origin: string;
  destination: string;
  originCoords?: { lat: number; lon: number } | null;
  destCoords?: { lat: number; lon: number } | null;
  routeGeometry?: Array<[number, number]> | null;
  routeMetrics?: RouteCalculationResult | null;
  myCoords?: { lat: number; lon: number; accuracy?: number } | null;
  userPins?: UserLocationPin[];
  fleetPositions?: FleetVehiclePosition[];
  currentUserId?: number;
  onLocateMe?: () => void;
  locatingUser?: boolean;
  showRoute: boolean;
  pinMode: boolean;
  onPinMoveAddress?: (place: GeoPlace) => void;
  waitingRadar?: boolean;
  driverActive?: boolean;
  driverName?: string;
  driverCoords?: { lat: number; lon: number } | null;
  driverToPickupEta?: { distanceKm: number; durationMin: number; etaText: string } | null;
  driverToPickupGeometry?: Array<[number, number]> | null;
  passengerTripInProgress?: boolean;
  activeVehicleModel?: string;
  showBackButton?: boolean;
  onBack?: () => void;
  isOffline?: boolean;
  focusedVehicleId?: number | null;
  onSelectVehicle?: (vehicle: FleetVehiclePosition) => void;
  hasDriverTopbar?: boolean;
  driverMapMode?: boolean;
  driverOnline?: boolean;
  driverVehicleModel?: string;
  driverVehicleEnergyType?: string;
  driverAvatarUrl?: string | null;
  driverTripInProgress?: boolean;
  driverRoutePhase?: 'PICKUP' | 'DESTINATION' | 'TRIP';
  followDriver?: boolean;
  onOpenNavigationApps?: () => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  showExpandPill?: boolean;
  focusTrigger?: number;
  locateTrigger?: number;
  pinFocusTrigger?: number;
  shuttleOverlay?: ShuttleMapOverlay | null;
}

export const MapView: React.FC<MapViewProps> = ({
  origin,
  destination,
  originCoords,
  destCoords,
  routeGeometry,
  routeMetrics,
  myCoords,
  userPins = [],
  fleetPositions,
  currentUserId,
  onLocateMe,
  locatingUser = false,
  showRoute,
  pinMode,
  onPinMoveAddress,
  waitingRadar = false,
  driverActive = false,
  driverName,
  driverCoords,
  driverToPickupEta = null,
  driverToPickupGeometry = null,
  passengerTripInProgress = false,
  activeVehicleModel,
  showBackButton = false,
  onBack,
  isOffline = false,
  focusedVehicleId,
  onSelectVehicle,
  hasDriverTopbar = false,
  driverMapMode = false,
  driverOnline = false,
  driverVehicleModel,
  driverVehicleEnergyType,
  driverAvatarUrl = null,
  driverTripInProgress = false,
  driverRoutePhase = 'TRIP',
  followDriver = false,
  onOpenNavigationApps,
  isExpanded = false,
  onToggleExpand,
  showExpandPill = false,
  focusTrigger = 0,
  locateTrigger = 0,
  pinFocusTrigger = 0,
  shuttleOverlay = null,
}) => {
  const { t } = useAppLanguage();
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const baseTileLayerRef = useRef<L.TileLayer | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const shuttleLayerRef = useRef<L.LayerGroup | null>(null);
  const lastShuttleFitKeyRef = useRef<string>('');
  const lastShuttleBaseKeyRef = useRef<string>('');
  const pinsLayerRef = useRef<L.LayerGroup | null>(null);
  const fleetLayerRef = useRef<L.LayerGroup | null>(null);
  const markerMapRef = useRef<Map<number, L.Marker>>(new Map());
  const prevVehicleCoordsRef = useRef<Map<string, [number, number]>>(new Map());
  const vehicleHeadingRef = useRef<Map<string, number>>(new Map());
  const lastFittedRouteKeyRef = useRef<string>('');
  const lastRouteIdentityKeyRef = useRef<string>('');
  const lastCenteredOriginKeyRef = useRef<string>('');
  const lastFollowedCoordsRef = useRef<{ lat: number; lon: number } | null>(null);
  const programmaticMoveDepthRef = useRef<number>(0);
  const programmaticCooldownUntilRef = useRef<number>(0);
  const hasUserManipulatedCameraRef = useRef<boolean>(false);
  const userInteractedOnRouteRef = useRef<boolean>(false);
  const userInteractedOnShuttleRef = useRef<boolean>(false);
  const onToggleExpandRef = useRef(onToggleExpand);
  onToggleExpandRef.current = onToggleExpand;
  const shuttleOverlayRef = useRef(shuttleOverlay);
  shuttleOverlayRef.current = shuttleOverlay;
  const prevIsExpandedRef = useRef<boolean>(isExpanded);
  const runProgrammaticCamera = (fn: () => void, cooldownMs = 850) => {
    programmaticMoveDepthRef.current += 1;
    programmaticCooldownUntilRef.current = Math.max(programmaticCooldownUntilRef.current, Date.now() + cooldownMs);
    try {
      fn();
    } finally {
      programmaticMoveDepthRef.current = Math.max(0, programmaticMoveDepthRef.current - 1);
    }
  };
  const computeLiveHeading = (
    key: string,
    lat: number,
    lon: number,
    routePts?: Array<[number, number]> | null,
    targetPt?: [number, number] | null
  ): number => {
    const prev = prevVehicleCoordsRef.current.get(key);
    if (prev) {
      const movedKm = haversineKm(prev[0], prev[1], lat, lon);
      if (movedKm >= 0.003) {
        const heading = computeMapBearingDegrees(prev[0], prev[1], lat, lon);
        prevVehicleCoordsRef.current.set(key, [lat, lon]);
        vehicleHeadingRef.current.set(key, heading);
        return heading;
      }
    } else {
      prevVehicleCoordsRef.current.set(key, [lat, lon]);
    }
    if (routePts && routePts.length >= 2) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < routePts.length - 1; i++) {
        const d = haversineKm(lat, lon, routePts[i][0], routePts[i][1]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      const pA = routePts[bestIdx];
      const pB = routePts[Math.min(bestIdx + 1, routePts.length - 1)];
      if (pA && pB && haversineKm(pA[0], pA[1], pB[0], pB[1]) > 0.0005) {
        const heading = computeMapBearingDegrees(pA[0], pA[1], pB[0], pB[1]);
        vehicleHeadingRef.current.set(key, heading);
        return heading;
      }
    }
    if (targetPt && haversineKm(lat, lon, targetPt[0], targetPt[1]) >= 0.01) {
      const heading = computeMapBearingDegrees(lat, lon, targetPt[0], targetPt[1]);
      vehicleHeadingRef.current.set(key, heading);
      return heading;
    }
    return vehicleHeadingRef.current.get(key) ?? 0;
  };
  const hasCenteredOnMyCoordsRef = useRef<boolean>(false);
  const hasFittedFleetRef = useRef<boolean>(false);
  const routeActiveRef = useRef<boolean>(false);
  routeActiveRef.current = Boolean(routeGeometry && routeGeometry.length > 0);
  const onPinMoveRef = useRef(onPinMoveAddress);
  onPinMoveRef.current = onPinMoveAddress;
  const onSelectVehicleRef = useRef(onSelectVehicle);
  onSelectVehicleRef.current = onSelectVehicle;

  const [activeLayer, setActiveLayer] = useState<MapLayerKey>('streets');
  const [tilesLoading, setTilesLoading] = useState<boolean>(true);
  const [isDraggingMap, setIsDraggingMap] = useState(false);
  const [pinnedLabel, setPinnedLabel] = useState<string>('Move map to position pin');
  const reverseTimerRef = useRef<number | null>(null);
  const tileLoadSafetyTimerRef = useRef<number | null>(null);

  const originLat = originCoords && Number.isFinite(originCoords.lat) ? originCoords.lat : null;
  const originLon = originCoords && Number.isFinite(originCoords.lon) ? originCoords.lon : null;
  const myLat = myCoords && Number.isFinite(myCoords.lat) ? myCoords.lat : null;
  const myLon = myCoords && Number.isFinite(myCoords.lon) ? myCoords.lon : null;
  const destLat = destCoords && Number.isFinite(destCoords.lat) ? destCoords.lat : null;
  const destLon = destCoords && Number.isFinite(destCoords.lon) ? destCoords.lon : null;

  const effOrigin = useMemo<[number, number]>(() => {
    if (originLat !== null && originLon !== null) {
      return [originLat, originLon];
    }
    if (myLat !== null && myLon !== null) {
      return [myLat, myLon];
    }
    return DEFAULT_CENTER;
  }, [originLat, originLon, myLat, myLon]);

  const effDest = useMemo<[number, number] | null>(() => {
    if (destLat !== null && destLon !== null) {
      return [destLat, destLon];
    }
    if (Array.isArray(routeGeometry) && routeGeometry.length >= 2) {
      const lastPt = routeGeometry[routeGeometry.length - 1];
      if (Array.isArray(lastPt) && Number.isFinite(lastPt[0]) && Number.isFinite(lastPt[1])) {
        return [lastPt[0], lastPt[1]];
      }
    }
    return null;
  }, [destLat, destLon, routeGeometry]);

  const metrics = useMemo(() => {
    if (routeMetrics && routeMetrics.distanceKm > 0 && routeMetrics.durationMin > 0) {
      const etaDate = routeMetrics.etaIso ? new Date(routeMetrics.etaIso) : new Date(Date.now() + routeMetrics.durationMin * 60_000);
      const etaText =
        routeMetrics.etaText ||
        etaDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return {
        distanceKm: routeMetrics.distanceKm,
        durationMin: routeMetrics.durationMin,
        etaText,
      };
    }
    const est = estimateRouteMetrics(
      origin,
      destination,
      { lat: effOrigin[0], lon: effOrigin[1] },
      effDest ? { lat: effDest[0], lon: effDest[1] } : null
    );
    const etaDate = new Date(Date.now() + est.durationMin * 60_000);
    return {
      ...est,
      etaText: est.durationMin > 0 ? etaDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '',
    };
  }, [routeMetrics, origin, destination, effOrigin, effDest]);

  const attachManagedTileLayer = (layerKey: MapLayerKey, map: L.Map): L.TileLayer => {
    const config = MAP_LAYERS[layerKey];
    let tileErrorCount = 0;
    let didFailover = false;

    const resetSafetyTimer = () => {
      if (tileLoadSafetyTimerRef.current) {
        window.clearTimeout(tileLoadSafetyTimerRef.current);
      }
      tileLoadSafetyTimerRef.current = window.setTimeout(() => {
        setTilesLoading(false);
      }, 2000);
    };

    setTilesLoading(true);
    resetSafetyTimer();

    // Primary tile source: High-speed, 100% free Google Maps raster tiles (zero API key, zero cost)
    const primaryTileUrl = config.url;

    const layer = L.tileLayer(primaryTileUrl, {
      ...config.options,
      maxZoom: config.options.maxZoom || 20,
      updateWhenZooming: false,
      updateWhenIdle: false,
      keepBuffer: 4,
    });
    layer.on('loading', () => {
      setTilesLoading(true);
      resetSafetyTimer();
    });
    layer.on('load', () => {
      if (tileLoadSafetyTimerRef.current) {
        window.clearTimeout(tileLoadSafetyTimerRef.current);
      }
      setTilesLoading(false);
    });
    layer.on('tileerror', () => {
      tileErrorCount += 1;
      if (!didFailover && tileErrorCount >= 3 && baseTileLayerRef.current === layer) {
        didFailover = true;
        map.removeLayer(layer);

        const fallbackLayer = L.tileLayer(config.fallbackUrl, {
          ...config.fallbackOptions,
          updateWhenZooming: false,
          updateWhenIdle: false,
          keepBuffer: 4,
        });
        fallbackLayer.on('load', () => {
          if (tileLoadSafetyTimerRef.current) {
            window.clearTimeout(tileLoadSafetyTimerRef.current);
          }
          setTilesLoading(false);
        });
        fallbackLayer.addTo(map);
        fallbackLayer.bringToBack();
        baseTileLayerRef.current = fallbackLayer;
      }
    });

    layer.addTo(map);
    layer.bringToBack();
    return layer;
  };

  // Initialize Leaflet Map with SVG renderer (immune to canvas clearRect crashes), ResizeObserver & automatic tile failover
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: effOrigin,
      zoom: 12,
      minZoom: 5,
      maxZoom: 20,
      zoomSnap: 0.25,
      zoomDelta: 0.75,
      wheelPxPerZoomLevel: 90,
      touchZoom: true,
      doubleClickZoom: true,
      bounceAtZoomLimits: false,
      zoomControl: false,
      attributionControl: true,
      preferCanvas: false,
    });

    baseTileLayerRef.current = attachManagedTileLayer(activeLayer, map);

    const pinsLayer = L.layerGroup().addTo(map);
    const fleetLayer = L.layerGroup().addTo(map);
    const routeLayer = L.layerGroup().addTo(map);
    const shuttleLayer = L.layerGroup().addTo(map);

    mapInstanceRef.current = map;
    pinsLayerRef.current = pinsLayer;
    fleetLayerRef.current = fleetLayer;
    routeLayerRef.current = routeLayer;
    shuttleLayerRef.current = shuttleLayer;

    const initInvalidateTimer = window.setTimeout(() => {
      map.invalidateSize({ pan: false });
    }, 120);

    let rafId: number | null = null;
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (rafId) window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(() => {
          map.invalidateSize({ pan: false });
        });
      });
      resizeObserver.observe(mapContainerRef.current);
    }

    return () => {
      window.clearTimeout(initInvalidateTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
      if (tileLoadSafetyTimerRef.current) {
        window.clearTimeout(tileLoadSafetyTimerRef.current);
      }
      if (resizeObserver) resizeObserver.disconnect();
      map.remove();
      mapInstanceRef.current = null;
      baseTileLayerRef.current = null;
      pinsLayerRef.current = null;
      fleetLayerRef.current = null;
      routeLayerRef.current = null;
      shuttleLayerRef.current = null;
    };
  }, []);

  // Recalculate tile viewport cleanly when toggling expanded fullscreen mode
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const t1 = window.setTimeout(() => map.invalidateSize({ pan: false }), 60);
    const t2 = window.setTimeout(() => map.invalidateSize({ pan: false }), 260);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [isExpanded]);

  // Handle active tile layer swapping (Streets, Satellite, Terrain)
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    if (baseTileLayerRef.current) {
      map.removeLayer(baseTileLayerRef.current);
    }
    baseTileLayerRef.current = attachManagedTileLayer(activeLayer, map);
  }, [activeLayer]);

  const lastManualDragMsRef = useRef<number>(0);

  const markManualCameraInteraction = () => {
    programmaticCooldownUntilRef.current = 0;
    lastManualDragMsRef.current = Date.now();
    hasUserManipulatedCameraRef.current = true;
    userInteractedOnRouteRef.current = true;
    userInteractedOnShuttleRef.current = true;
  };

  // Track manual map drags AND zooms (pinch, wheel, double-click, zoom buttons) so background updates NEVER reset zoom
  useEffect(() => {
    const map = mapInstanceRef.current;
    const container = mapContainerRef.current;
    if (!map) return;
    const onDragStart = () => {
      markManualCameraInteraction();
    };
    const onZoomStart = () => {
      if (programmaticMoveDepthRef.current === 0 && Date.now() > programmaticCooldownUntilRef.current) {
        markManualCameraInteraction();
      }
    };
    const onWheel = () => {
      markManualCameraInteraction();
    };
    const onDblClick = () => {
      markManualCameraInteraction();
    };
    const onTouchStart = (ev: TouchEvent) => {
      if (ev.touches && ev.touches.length >= 2) {
        markManualCameraInteraction();
      }
    };
    map.on('dragstart', onDragStart);
    map.on('zoomstart', onZoomStart);
    if (container) {
      container.addEventListener('wheel', onWheel, { passive: true });
      container.addEventListener('dblclick', onDblClick, { passive: true });
      container.addEventListener('touchstart', onTouchStart, { passive: true });
    }
    return () => {
      map.off('dragstart', onDragStart);
      map.off('zoomstart', onZoomStart);
      if (container) {
        container.removeEventListener('wheel', onWheel);
        container.removeEventListener('dblclick', onDblClick);
        container.removeEventListener('touchstart', onTouchStart);
      }
    };
  }, []);

  // Track explicit user Locate Me clicks so async GPS fixes ALWAYS fly the camera to user's current position
  const pendingLocateMeRef = useRef<boolean>(false);
  const lastLocateTriggerRef = useRef<number>(locateTrigger);

  // Automatically center on first GPS fix (except Fleet Live Map / Shuttle Bus / user-zoomed views),
  // ALWAYS fly when user taps Locate Me (pendingLocateMeRef or locateTrigger),
  // and in Driver mode pan smoothly near viewport edges while preserving user's chosen zoom level
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    const myPinFallback =
      !myCoords && currentUserId
        ? userPins.find((p) => Number(p.user_id) === Number(currentUserId) && Number.isFinite(p.latitude) && Number.isFinite(p.longitude))
        : null;
    const targetLat = myCoords && Number.isFinite(myCoords.lat) ? myCoords.lat : myPinFallback ? myPinFallback.latitude : null;
    const targetLon = myCoords && Number.isFinite(myCoords.lon) ? myCoords.lon : myPinFallback ? myPinFallback.longitude : null;

    if (targetLat === null || targetLon === null) return;

    const triggerChanged = locateTrigger > lastLocateTriggerRef.current;
    if (triggerChanged || pendingLocateMeRef.current) {
      lastLocateTriggerRef.current = locateTrigger;
      if (myCoords && Number.isFinite(myCoords.lat) && Number.isFinite(myCoords.lon)) {
        pendingLocateMeRef.current = false;
      }
      hasCenteredOnMyCoordsRef.current = true;
      lastManualDragMsRef.current = 0;
      hasUserManipulatedCameraRef.current = false;
      map.closePopup();
      runProgrammaticCamera(() => {
        map.flyTo([targetLat, targetLon], Math.max(map.getZoom(), 16), { animate: true, duration: 0.65 });
      }, 900);
      return;
    }

    if (!myCoords || !Number.isFinite(myCoords.lat) || !Number.isFinite(myCoords.lon)) return;
    const isFleetOverview = Boolean(fleetPositions && fleetPositions.length > 0 && !driverMapMode && !showRoute);
    const activeShuttle = shuttleOverlayRef.current;
    const hasShuttleView = Boolean(
      activeShuttle &&
        ((activeShuttle.stops && activeShuttle.stops.length > 0) ||
          (activeShuttle.buses && activeShuttle.buses.length > 0) ||
          activeShuttle.targetPin)
    );
    if (
      !hasCenteredOnMyCoordsRef.current &&
      !isFleetOverview &&
      !hasShuttleView &&
      !(driverMapMode && showRoute) &&
      !hasUserManipulatedCameraRef.current
    ) {
      hasCenteredOnMyCoordsRef.current = true;
      runProgrammaticCamera(() => {
        map.setView([myCoords.lat, myCoords.lon], 15, { animate: true });
      }, 650);
      return;
    }
    if (hasUserManipulatedCameraRef.current || hasShuttleView) {
      hasCenteredOnMyCoordsRef.current = true;
    }

    const shouldFollow = driverMapMode || followDriver || driverTripInProgress;
    if (!shouldFollow) return;

    // When driver is inspecting an assigned route before starting the trip, keep the fitted route steady instead of pulling back to myCoords
    if (driverMapMode && showRoute && !driverTripInProgress) return;

    // Pause auto-follow briefly if user manually dragged or zoomed the map to inspect an area
    if (Date.now() - lastManualDragMsRef.current < 15_000) return;

    // Ignore GPS drift (< 45m) so a parked or slow car NEVER shakes the map camera
    if (lastFollowedCoordsRef.current) {
      const movedMeters = haversineKm(
        lastFollowedCoordsRef.current.lat,
        lastFollowedCoordsRef.current.lon,
        myCoords.lat,
        myCoords.lon
      ) * 1000;
      if (movedMeters < 45) return;
    }

    const size = map.getSize();
    const pt = map.latLngToContainerPoint([myCoords.lat, myCoords.lon]);
    const marginX = size.x * 0.2;
    const marginTop = size.y * 0.2;
    const marginBottom = size.y * 0.24;
    const nearOrPastEdge =
      size.x > 0 &&
      size.y > 0 &&
      (pt.x < marginX || pt.x > size.x - marginX || pt.y < marginTop || pt.y > size.y - marginBottom);

    // Only re-center when the car actually approaches the edge of the screen, preserving user's zoom level
    if (nearOrPastEdge) {
      lastFollowedCoordsRef.current = { lat: myCoords.lat, lon: myCoords.lon };
      runProgrammaticCamera(() => {
        map.panTo([myCoords.lat, myCoords.lon], { animate: true, duration: 0.65 });
      }, 800);
    }
  }, [myLat, myLon, locateTrigger, userPins, currentUserId, fleetPositions, showRoute, driverMapMode, followDriver, driverTripInProgress]);

  // Smoothly follow assigned driver's live GPS for passengers during IN_TRIP (with 45m deadband to avoid jitter)
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || driverMapMode || !driverActive || !driverCoords || !Number.isFinite(driverCoords.lat) || !Number.isFinite(driverCoords.lon)) return;
    if (Date.now() - lastManualDragMsRef.current < 15_000) return;
    if (lastFollowedCoordsRef.current) {
      const movedMeters = haversineKm(
        lastFollowedCoordsRef.current.lat,
        lastFollowedCoordsRef.current.lon,
        driverCoords.lat,
        driverCoords.lon
      ) * 1000;
      if (movedMeters < 45) return;
    }
    lastFollowedCoordsRef.current = { lat: driverCoords.lat, lon: driverCoords.lon };
    runProgrammaticCamera(() => {
      map.panTo([driverCoords.lat, driverCoords.lon], { animate: true, duration: 0.65 });
    }, 800);
  }, [driverMapMode, driverActive, driverCoords?.lat, driverCoords?.lon]);

  // Handle Pin-on-Map Drag, Tap-to-Pin & Reverse Geocoding
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    const resolveCenterAddress = () => {
      if (!pinMode) return;
      const center = map.getCenter();
      if (reverseTimerRef.current) {
        window.clearTimeout(reverseTimerRef.current);
      }
      reverseTimerRef.current = window.setTimeout(async () => {
        try {
          const res = await apiRequest(`/api/geocode/reverse?lat=${center.lat}&lon=${center.lng}`);
          const label = res.name || `${center.lat.toFixed(5)}, ${center.lng.toFixed(5)}`;
          setPinnedLabel(label);
          if (onPinMoveRef.current) {
            onPinMoveRef.current({
              name: label,
              address: res.address || label,
              lat: center.lat,
              lon: center.lng,
            });
          }
        } catch {
          const fallback = `${center.lat.toFixed(5)}, ${center.lng.toFixed(5)}`;
          setPinnedLabel(fallback);
          if (onPinMoveRef.current) {
            onPinMoveRef.current({
              name: fallback,
              address: `Pinned coordinates (${fallback})`,
              lat: center.lat,
              lon: center.lng,
            });
          }
        }
      }, 220);
    };

    const handleMoveStart = () => {
      if (pinMode) setIsDraggingMap(true);
    };

    const handleMoveEnd = () => {
      if (!pinMode) return;
      setIsDraggingMap(false);
      if (Date.now() <= programmaticCooldownUntilRef.current) return;
      resolveCenterAddress();
    };

    const handleMapClick = (e: L.LeafletMouseEvent) => {
      if (!pinMode) return;
      markManualCameraInteraction();
      map.panTo(e.latlng, { animate: true, duration: 0.35 });
    };

    let t1: number | null = null;
    let t2: number | null = null;
    if (pinMode) {
      map.invalidateSize({ pan: false });
      t1 = window.setTimeout(() => {
        map.invalidateSize({ pan: false });
      }, 150);
      t2 = window.setTimeout(() => {
        map.invalidateSize({ pan: false });
        if (Date.now() > programmaticCooldownUntilRef.current) {
          resolveCenterAddress();
        }
      }, 340);
    }

    map.on('movestart', handleMoveStart);
    map.on('moveend', handleMoveEnd);
    map.on('click', handleMapClick);

    return () => {
      if (t1) window.clearTimeout(t1);
      if (t2) window.clearTimeout(t2);
      map.off('movestart', handleMoveStart);
      map.off('moveend', handleMoveEnd);
      map.off('click', handleMapClick);
    };
  }, [pinMode]);

  // Explicitly jump pin-picker map when FM/Admin selects a search result or opens an existing stop to fine-tune
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !pinMode || !pinFocusTrigger || originLat === null || originLon === null) return;
    runProgrammaticCamera(() => {
      map.invalidateSize({ pan: false });
      map.setView([originLat, originLon], Math.max(map.getZoom(), 17), { animate: true, duration: 0.45 });
    }, 750);
    setPinnedLabel(`${originLat.toFixed(6)}, ${originLon.toFixed(6)}`);
  }, [pinMode, pinFocusTrigger, originLat, originLon]);

  // Render All Users' Pinpoint Dots on the Map
  useEffect(() => {
    const pinsLayer = pinsLayerRef.current;
    if (!pinsLayer) return;

    pinsLayer.clearLayers();

    const renderedIds = new Set<number>();
    for (const pin of userPins) {
      if (!Number.isFinite(pin.latitude) || !Number.isFinite(pin.longitude)) continue;
      renderedIds.add(pin.user_id);

      const isMe = currentUserId !== undefined && pin.user_id === currentUserId;
      const isDriver = pin.role === 'DRV';
      const dotColor = isMe ? '#0072de' : isDriver ? '#258cfb' : '#334155';
      const ringColor = isMe ? 'rgba(0, 114, 222, 0.25)' : isDriver ? 'rgba(37, 140, 251, 0.22)' : 'rgba(51, 65, 85, 0.15)';
      const badgeLabel = isMe ? `You (${escapeHtml(pin.nickname)})` : `${escapeHtml(pin.nickname)} • ${escapeHtml(pin.role)}`;

      if (isMe && pin.accuracy_meters) {
        L.circle([pin.latitude, pin.longitude], {
          radius: Math.min(250, Math.max(25, Number(pin.accuracy_meters))),
          color: '#0072de',
          weight: 1.5,
          fillColor: '#0072de',
          fillOpacity: 0.12,
        }).addTo(pinsLayer);
      }

      const userDotIcon = L.divIcon({
        className: 'gf-leaflet-marker',
        html: `
          <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
            <div style="background:#ffffff;color:#111827;padding:2px 8px;border-radius:9999px;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.18);margin-bottom:4px;border:1.5px solid ${dotColor};">
              ${badgeLabel}
            </div>
            <div style="width:16px;height:16px;border-radius:9999px;background:${dotColor};outline:3px solid #ffffff;box-shadow:0 0 0 5px ${ringColor}, 0 2px 6px rgba(0,0,0,0.3);"></div>
          </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const marker = L.marker([pin.latitude, pin.longitude], { icon: userDotIcon }).addTo(pinsLayer);

      let driverEtaSection = '';
      if (isDriver) {
        const poolLat = -6.19834;
        const poolLon = 106.88873;
        const etaPool = estimateRouteMetrics('Driver Position', 'HQ Pool', { lat: pin.latitude, lon: pin.longitude }, { lat: poolLat, lon: poolLon });

        const pickupTarget = originCoords || myCoords;
        let etaPickupHtml = '';
        if (pickupTarget) {
          const etaPickup = estimateRouteMetrics('Driver Position', 'Pickup Location', { lat: pin.latitude, lon: pin.longitude }, pickupTarget);
          etaPickupHtml = `
            <div style="background:#e0edff;color:#005bb5;border-radius:10px;padding:6px 10px;margin-top:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid #bfdbfe;">
              <span style="font-weight:700;font-size:12px;">ETA to Pickup:</span>
              <span style="font-weight:800;font-size:12.5px;">~${etaPickup.durationMin} min (${etaPickup.distanceKm} km)</span>
            </div>
          `;
        }

        const etaPoolHtml = `
          <div style="background:#f1f5f9;color:#334155;border-radius:10px;padding:6px 10px;margin-top:4px;display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid #e2e8f0;">
            <span style="font-weight:700;font-size:11.5px;">Arrival at HQ Pool:</span>
            <span style="font-weight:800;font-size:12px;">~${etaPool.durationMin} min (${etaPool.distanceKm} km)</span>
          </div>
        `;

        driverEtaSection = `
          <div style="margin-top:6px;border-top:1px solid #e2e8f0;padding-top:6px;">
            <div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:2px;">Live Driver Estimates</div>
            ${etaPickupHtml}
            ${etaPoolHtml}
          </div>
        `;
      }

      marker.bindPopup(
        `<div style="font-family:inherit;font-size:12.5px;line-height:1.45;min-width:210px;padding:2px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
            <div style="font-weight:800;font-size:14px;color:#0f172a;">${escapeHtml(pin.nickname)}</div>
            <span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:9999px;background:${isDriver ? '#e0edff' : '#f1f5f9'};color:${isDriver ? '#005bb5' : '#475569'};">${escapeHtml(pin.role)}</span>
          </div>
          <div style="color:#475569;font-size:12px;">
            <span class="notranslate" translate="no">${escapeHtml(pin.group_name || 'Fleet Group')}</span> • @${escapeHtml(pin.group_username)}
          </div>
          ${driverEtaSection}
          ${pin.address_label ? `<div style="margin-top:6px;font-size:11.5px;color:#334155;border-top:1px solid #e2e8f0;padding-top:4px;">${escapeHtml(pin.address_label)}</div>` : ''}
          <div style="margin-top:4px;font-family:monospace;font-size:11px;color:#94a3b8;">${Number(pin.latitude).toFixed(5)}, ${Number(pin.longitude).toFixed(5)}</div>
        </div>`
      );
    }

    if (driverMapMode) {
      const drvLat = myCoords && Number.isFinite(myCoords.lat) ? myCoords.lat : effOrigin[0];
      const drvLon = myCoords && Number.isFinite(myCoords.lon) ? myCoords.lon : effOrigin[1];
      if (driverOnline) {
        L.circle([drvLat, drvLon], {
          radius: Math.min(260, Math.max(45, Number(myCoords?.accuracy || 60))),
          color: '#0072de',
          weight: 1.5,
          fillColor: '#0072de',
          fillOpacity: 0.14,
        }).addTo(pinsLayer);
      }

      const selfHeading = computeLiveHeading(
        'driver-self',
        drvLat,
        drvLon,
        routeGeometry,
        effDest || effOrigin
      );
      const driverTopDownHtml = getTopDownMapCarSvg(
        driverVehicleModel || activeVehicleModel,
        driverVehicleEnergyType,
        selfHeading
      );
      const driverAvatarBadgeHtml =
        driverTripInProgress && driverAvatarUrl
          ? `<div class="gf-live-driver-avatar-badge" style="position:absolute;top:-22px;left:50%;transform:translateX(-50%);width:28px;height:28px;border-radius:50%;overflow:hidden;border:2.5px solid #0072de;background:#ffffff;box-shadow:0 2px 8px rgba(0,114,222,0.45);z-index:2;"><img src="${driverAvatarUrl}" alt="Driver" style="width:100%;height:100%;object-fit:cover;display:block;" /></div>`
          : '';
      const driverPulseRingHtml = driverTripInProgress
        ? `<div style="position:absolute;width:54px;height:54px;border-radius:50%;background:rgba(0,114,222,0.16);border:2px solid rgba(0,114,222,0.45);pointer-events:none;"></div>`
        : '';
      const driverSelfCarIcon = L.divIcon({
        className: 'gf-leaflet-marker',
        html: `
          <div class="gf-driver-map-car-marker ${driverOnline ? 'is-online' : ''} ${driverTripInProgress ? 'is-in-trip' : ''}" data-live-driver-avatar="true" style="position:relative;display:flex;align-items:center;justify-content:center;transform:translate(-50%,-50%);cursor:pointer;">
            ${driverPulseRingHtml}
            ${driverTopDownHtml}
            ${driverAvatarBadgeHtml}
          </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      L.marker([drvLat, drvLon], { icon: driverSelfCarIcon, zIndexOffset: 900 }).addTo(pinsLayer);
    } else if (myCoords && (!currentUserId || !renderedIds.has(currentUserId))) {
      L.circle([myCoords.lat, myCoords.lon], {
        radius: Math.min(250, Math.max(25, Number(myCoords.accuracy || 40))),
        color: '#0072de',
        weight: 1.5,
        fillColor: '#0072de',
        fillOpacity: 0.12,
      }).addTo(pinsLayer);

      const meIcon = L.divIcon({
        className: 'gf-leaflet-marker',
        html: `
          <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
            <div style="background:#0072de;color:#ffffff;padding:2px 8px;border-radius:9999px;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(0,114,222,0.3);margin-bottom:4px;">
              ${t('You')}
            </div>
            <div style="width:16px;height:16px;border-radius:9999px;background:#0072de;outline:3px solid #ffffff;box-shadow:0 0 0 6px rgba(0,114,222,0.25), 0 2px 6px rgba(0,0,0,0.3);"></div>
          </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      L.marker([myCoords.lat, myCoords.lon], { icon: meIcon }).addTo(pinsLayer);
    }
  }, [userPins, currentUserId, myCoords, originCoords, driverMapMode, driverOnline, driverVehicleModel, driverVehicleEnergyType, driverAvatarUrl, driverTripInProgress, activeVehicleModel, effOrigin, effDest, routeGeometry, t]);

  // Render Operational Fleet Vehicles (Admin Fleet Live Map)
  useEffect(() => {
    const fleetLayer = fleetLayerRef.current;
    const map = mapInstanceRef.current;
    if (!fleetLayer) return;

    fleetLayer.clearLayers();
    markerMapRef.current.clear();

    if (!fleetPositions || fleetPositions.length === 0) return;

    const bounds = L.latLngBounds([]);

    for (const v of fleetPositions) {
      if (!Number.isFinite(v.latitude) || !Number.isFinite(v.longitude)) continue;
      bounds.extend([v.latitude, v.longitude]);

      const isEv = v.energy_type === 'Electric';
      const isInTrip = v.status === 'IN_TRIP';
      const mainColor = isEv ? '#0072de' : '#0a0a0a';

      const driverPhoto = getDriverAvatarDataUri(v.driver_name || 'Driver', v.driver_photo_url);

      const isFollowing = Boolean(v.is_following_driver);
      const fleetHeading = computeLiveHeading(`fleet-${v.id}`, v.latitude, v.longitude);
      const fleetTopDownHtml = getTopDownMapCarSvg(`${v.make || ''} ${v.model || ''}`, v.energy_type, fleetHeading);
      const carIcon = L.divIcon({
        className: 'gf-leaflet-marker',
        html: `
          <div class="gf-fleet-marker-wrap ${isInTrip ? 'is-driving' : ''}" style="position:relative;display:flex;align-items:center;justify-content:center;transform:translate(-50%,-50%);cursor:pointer;">
            <div style="position:absolute;bottom:100%;left:50%;transform:translateX(-50%);margin-bottom:4px;background:rgba(255,255,255,0.95);color:#0f172a;padding:1.5px 7px;border-radius:9999px;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.22);border:1px solid ${isFollowing || isInTrip ? '#0072de' : mainColor};display:flex;align-items:center;gap:4px;">
              <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:${isInTrip || isFollowing ? '#258cfb' : '#0072de'};"></span>
              <span>${escapeHtml(v.registration_plate)}</span>
              <span style="color:#64748b;font-weight:600;font-size:9.5px;">• ${escapeHtml(v.driver_name?.split(' ')[0] || 'Driver')}</span>
              <span style="font-size:8.5px;font-weight:900;letter-spacing:0.03em;">${isEv ? 'EV' : 'GAS'}</span>
            </div>
            ${fleetTopDownHtml}
          </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const marker = L.marker([v.latitude, v.longitude], { icon: carIcon }).addTo(fleetLayer);
      markerMapRef.current.set(v.id, marker);

      marker.on('click', () => {
        if (onSelectVehicleRef.current) {
          onSelectVehicleRef.current(v);
        }
      });

      const contactButtons = v.driver_phone ? `
        <div style="display:flex;gap:5px;margin-top:6px;">
          <a href="${formatWhatsAppUrl(v.driver_phone)}" target="_blank" rel="noreferrer" style="flex:1;background:#0f172a;color:#ffffff;text-decoration:none;padding:4px 8px;border-radius:7px;font-size:11px;font-weight:700;text-align:center;">
            WA
          </a>
          <a href="${formatPhoneCallUrl(v.driver_phone)}" style="flex:1;background:#0072de;color:#ffffff;text-decoration:none;padding:4px 8px;border-radius:7px;font-size:11px;font-weight:700;text-align:center;">
            Call
          </a>
        </div>
      ` : '';

      let paxSummary = escapeHtml(v.active_trip?.passenger_nickname || 'Employee');
      if (v.active_trip?.passengers_json) {
        try {
          const parsed = JSON.parse(v.active_trip.passengers_json);
          if (Array.isArray(parsed) && parsed.length > 0) {
            paxSummary = parsed.map((p: any) => escapeHtml(p.nickname || 'Guest')).join(', ');
          }
        } catch {}
      }

      const tripInfo = v.active_trip ? `
        <div style="background:#ebf5ff;border:1px solid #bfdbfe;border-radius:8px;padding:5px 7px;margin-top:6px;font-size:11px;color:#0f172a;">
          <div style="font-weight:800;color:#005bb5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Pax: ${paxSummary}</div>
          <div style="color:#334155;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">→ ${escapeHtml(v.active_trip.destination)}</div>
        </div>
      ` : `
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:4px 7px;margin-top:6px;font-size:11px;color:#475569;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
          Pool: <b>${escapeHtml(v.location_label || 'SEIN')}</b>
        </div>
      `;

      const distToSamsungKm = Math.max(0.5, Number((haversineKm(v.latitude, v.longitude, -6.287549, 107.1356063) * 1.28).toFixed(1)));
      const etaToSamsungMin = Math.max(3, Math.round(distToSamsungKm * 2.3 + 4));

      marker.bindPopup(`
        <div style="font-family:inherit;font-size:11.5px;line-height:1.35;min-width:195px;max-width:225px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding-bottom:5px;border-bottom:1px solid #e2e8f0;">
            <div style="min-width:0;">
              <div style="font-weight:800;font-size:13.5px;color:#0f172a;white-space:nowrap;">${escapeHtml(v.registration_plate)}</div>
              <div style="font-size:10.5px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(v.make)} ${escapeHtml(v.model)}</div>
            </div>
            <span style="font-size:9.5px;font-weight:800;padding:2px 6px;border-radius:9999px;flex-shrink:0;background:${isInTrip ? '#fef3c7' : '#ebf5ff'};color:${isInTrip ? '#b45309' : '#005bb5'};">
              ${isInTrip ? 'In Trip' : isEv ? `EV ${v.battery_percent ?? 100}%` : 'Standby'}
            </span>
          </div>

          <div style="display:flex;align-items:center;gap:7px;margin-top:6px;">
            <img src="${driverPhoto}" alt="${escapeHtml(v.driver_name || 'Driver')}" style="width:28px;height:28px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1.5px solid #cbd5e1;" />
            <div style="min-width:0;flex:1;">
              <div style="font-weight:800;font-size:12px;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                ${escapeHtml(v.driver_name || 'Driver')}
              </div>
              <div style="font-size:10.5px;color:#005bb5;font-weight:700;">
                SEIN-P: ~${etaToSamsungMin}m (${distToSamsungKm} km)
              </div>
            </div>
          </div>

          ${tripInfo}
          ${contactButtons}
        </div>
      `, {
        maxWidth: 240,
        autoPanPaddingTopLeft: L.point(14, 62),
        autoPanPaddingBottomRight: L.point(56, 22),
      });
    }

    // Add Samsung Jababeka Plant Facility Marker to Fleet Live Map
    const samsungLat = -6.287549;
    const samsungLon = 107.1356063;
    bounds.extend([samsungLat, samsungLon]);

    const samsungIcon = L.divIcon({
      className: 'gf-leaflet-marker',
      html: `
        <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);cursor:pointer;z-index:850;">
          <div style="background:#0072de;color:#ffffff;padding:3px 9px;border-radius:9999px;font-size:10.5px;font-weight:900;white-space:nowrap;box-shadow:0 3px 12px rgba(0,114,222,0.45);margin-bottom:3px;border:1.5px solid #ffffff;display:flex;align-items:center;gap:4px;">
            <span>Samsung Jababeka (SEIN)</span>
          </div>
          <div style="width:28px;height:28px;border-radius:50%;background:#0072de;border:2.5px solid #ffffff;box-shadow:0 4px 12px rgba(0,114,222,0.5);display:flex;align-items:center;justify-content:center;">
            <span style="width:9px;height:9px;border-radius:50%;background:#ffffff;display:block;"></span>
          </div>
        </div>
      `,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });

    const samsungMarker = L.marker([samsungLat, samsungLon], { icon: samsungIcon }).addTo(fleetLayer);
    samsungMarker.bindPopup(`
      <div style="font-family:inherit;font-size:12px;line-height:1.4;max-width:230px;">
        <div style="font-weight:800;font-size:13px;color:#0f172a;">PT Samsung Electronics Indonesia</div>
        <div style="font-size:11px;color:#475569;margin-top:2px;">
          Jababeka Raya Blok F.29 No.31, Cikarang Utara
        </div>
        <div style="margin-top:6px;">
          <a href="https://maps.app.goo.gl/3SNQBaMPZwVQCy857?g_st=ac" target="_blank" rel="noreferrer" style="font-size:11px;font-weight:700;color:#0072de;text-decoration:none;">
            Open in Google Maps ↗
          </a>
        </div>
      </div>
    `, { maxWidth: 240, autoPanPaddingTopLeft: L.point(14, 62), autoPanPaddingBottomRight: L.point(56, 22) });

    if (map && bounds.isValid() && !routeActiveRef.current && !hasFittedFleetRef.current && !hasUserManipulatedCameraRef.current) {
      hasFittedFleetRef.current = true;
      runProgrammaticCamera(() => {
        map.fitBounds(bounds, { padding: [44, 44], maxZoom: 14 });
      }, 650);
    }
  }, [fleetPositions]);

  // Fly to focused vehicle ONLY when the user explicitly selects/focuses a vehicle (never hijack zoom on live GPS refresh)
  const lastFlownFocusKeyRef = useRef<string>('');
  useEffect(() => {
    if (!focusedVehicleId) {
      lastFlownFocusKeyRef.current = '';
      return;
    }
    const focusKey = `${focusedVehicleId}:${focusTrigger}`;
    if (lastFlownFocusKeyRef.current === focusKey) return;
    const map = mapInstanceRef.current;
    const target = fleetPositions?.find((p) => p.id === focusedVehicleId);
    const marker = markerMapRef.current.get(focusedVehicleId);
    if (map && target) {
      lastFlownFocusKeyRef.current = focusKey;
      const targetZoom = Math.max(map.getZoom(), 14.5);
      runProgrammaticCamera(() => {
        map.flyTo([target.latitude, target.longitude], Math.min(targetZoom, 15.5), { animate: true, duration: 0.75 });
      }, 950);
      if (marker) {
        window.setTimeout(() => {
          marker.openPopup();
        }, 320);
      }
    }
  }, [focusedVehicleId, focusTrigger, fleetPositions]);

  const handleFitAllMarkers = () => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const bounds = L.latLngBounds([]);
    if (fleetPositions) {
      for (const v of fleetPositions) {
        if (Number.isFinite(v.latitude) && Number.isFinite(v.longitude)) {
          bounds.extend([v.latitude, v.longitude]);
        }
      }
    }
    for (const pin of userPins) {
      if (Number.isFinite(pin.latitude) && Number.isFinite(pin.longitude)) {
        bounds.extend([pin.latitude, pin.longitude]);
      }
    }
    if (fleetPositions && fleetPositions.length > 0) {
      bounds.extend([-6.287549, 107.1356063]);
    }
    if (shuttleOverlay?.stops) {
      for (const st of shuttleOverlay.stops) {
        if (Number.isFinite(st.lat) && Number.isFinite(st.lon)) {
          bounds.extend([st.lat, st.lon]);
        }
      }
    }
    if (shuttleOverlay?.buses) {
      for (const b of shuttleOverlay.buses) {
        if (Number.isFinite(b.lat) && Number.isFinite(b.lon)) {
          bounds.extend([b.lat, b.lon]);
        }
      }
    }
    if (bounds.isValid()) {
      hasUserManipulatedCameraRef.current = false;
      userInteractedOnRouteRef.current = false;
      userInteractedOnShuttleRef.current = false;
      map.closePopup();
      runProgrammaticCamera(() => {
        map.fitBounds(bounds, { padding: [42, 42], maxZoom: 15, animate: true, duration: 0.55 });
      }, 850);
    }
  };

  // Render Route Pickup, Destination & Polyline whenever route coordinates or mode change
  useEffect(() => {
    const map = mapInstanceRef.current;
    const group = routeLayerRef.current;
    if (!map || !group) return;

    group.clearLayers();

    // Helper to draw a crisp Gojek / Samsung Blue road-following polyline (white halo + solid blue + directional flow accent)
    const drawRoadPolyline = (points: L.LatLngExpression[], weightMain = 5.5, opacityScale = 1) => {
      if (points.length < 2) return;
      L.polyline(points, {
        color: '#ffffff',
        weight: weightMain + 4.5,
        opacity: 0.96 * opacityScale,
        lineCap: 'round',
        lineJoin: 'round',
        pane: 'overlayPane',
      }).addTo(group);

      L.polyline(points, {
        color: '#0072de',
        weight: weightMain,
        opacity: 1 * opacityScale,
        lineCap: 'round',
        lineJoin: 'round',
        pane: 'overlayPane',
      }).addTo(group);

      L.polyline(points, {
        color: '#93c5fd',
        weight: Math.max(2, weightMain * 0.44),
        opacity: 0.9 * opacityScale,
        dashArray: '8, 12',
        lineCap: 'round',
        lineJoin: 'round',
        pane: 'overlayPane',
      }).addTo(group);

      if (opacityScale >= 0.9 && points.length >= 6) {
        const tuplePts = points as Array<[number, number]>;
        const arrowCount = Math.min(6, Math.max(2, Math.floor(tuplePts.length / 26)));
        for (let k = 1; k <= arrowCount; k++) {
          const idx = Math.min(tuplePts.length - 2, Math.max(0, Math.floor((k / (arrowCount + 1)) * (tuplePts.length - 1))));
          const p1 = tuplePts[idx];
          const p2 = tuplePts[Math.min(tuplePts.length - 1, idx + 1)];
          if (!Array.isArray(p1) || !Array.isArray(p2)) continue;
          const dLat = p2[0] - p1[0];
          const dLon = (p2[1] - p1[1]) * Math.cos((p1[0] * Math.PI) / 180);
          if (Math.hypot(dLat, dLon) < 1e-6) continue;
          const angleDeg = ((Math.atan2(dLon, dLat) * 180) / Math.PI + 360) % 360;
          const chevronIcon = L.divIcon({
            className: 'gf-leaflet-marker',
            html: `<div style="width:14px;height:14px;display:flex;align-items:center;justify-content:center;transform:translate(-50%,-50%) rotate(${angleDeg.toFixed(1)}deg);pointer-events:none;">
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
                <circle cx="7" cy="7" r="6" fill="#005bb5" stroke="#ffffff" stroke-width="1.2"/>
                <path d="M7 3.6L10 8.8H4L7 3.6Z" fill="#ffffff"/>
              </svg>
            </div>`,
            iconSize: [0, 0],
            iconAnchor: [0, 0],
          });
          L.marker([(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2], {
            icon: chevronIcon,
            interactive: false,
            keyboard: false,
            zIndexOffset: 240,
          }).addTo(group);
        }
      }
    };

    const sanitizePoints = (pts: Array<[number, number]> | null | undefined): Array<[number, number]> =>
      Array.isArray(pts)
        ? pts.filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        : [];

    const approachRoadPoints = !passengerTripInProgress ? sanitizePoints(driverToPickupGeometry) : [];

    // In Driver live PICKUP / DESTINATION mode, effOrigin is the driver's own live car marker,
    // so avoid stacking an extra "Pickup" pin on top of the driver's own vehicle.
    const driverStartsAtOwnCar = driverMapMode && (driverRoutePhase === 'PICKUP' || driverRoutePhase === 'DESTINATION');
    if (!driverStartsAtOwnCar && (showRoute || (!driverMapMode && Boolean(origin && origin.trim())))) {
      const shortOrig = (origin || 'Pickup').split(',')[0].slice(0, 22);
      const pickupIcon = L.divIcon({
        className: 'gf-leaflet-marker',
        html: `
          <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
            <div style="background:#ffffff;color:#0a0a0a;padding:4px 10px;border-radius:10px;font-size:10.5px;font-weight:800;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.22);margin-bottom:4px;border:1.5px solid #0072de;display:flex;align-items:center;gap:4px;">
              <span style="color:#0072de;">Pickup</span>
              <span style="color:#64748b;font-weight:600;">• ${escapeHtml(shortOrig)}</span>
            </div>
            <div style="width:24px;height:24px;border-radius:9999px;background:#0072de;color:#ffffff;outline:3px solid #ffffff;box-shadow:0 3px 10px rgba(0,114,222,0.45);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:900;line-height:1;">
              ↑
            </div>
          </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      L.marker(effOrigin, { icon: pickupIcon, zIndexOffset: 500 }).addTo(group);
    }

    const renderAssignedDriverMarker = (liveCarPoint: [number, number], headingGeom: Array<[number, number]> | null, fallbackTarget: [number, number]) => {
      const activeHeading = computeLiveHeading(
        'assigned-driver-route',
        liveCarPoint[0],
        liveCarPoint[1],
        headingGeom && headingGeom.length >= 2 ? headingGeom : null,
        fallbackTarget
      );
      const activeTopDownHtml = getTopDownMapCarSvg(activeVehicleModel, undefined, activeHeading);
      const etaSuffix = passengerTripInProgress
        ? 'In Trip'
        : driverToPickupEta
        ? `~${driverToPickupEta.durationMin} min (${driverToPickupEta.distanceKm} km) to pickup`
        : 'On the way';
      const drvIcon = L.divIcon({
        className: 'gf-leaflet-marker',
        html: `
          <div class="gf-assigned-driver-marker" style="position:relative;display:flex;align-items:center;justify-content:center;transform:translate(-50%,-50%);cursor:pointer;">
            <div style="position:absolute;bottom:100%;left:50%;transform:translateX(-50%);margin-bottom:5px;background:#0f172a;color:#ffffff;padding:2.5px 9px;border-radius:9999px;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.34);display:flex;align-items:center;gap:5px;border:1.5px solid #258cfb;">
              <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#258cfb;animation:pulse 1.5s infinite;"></span>
              <span>${escapeHtml(driverName || 'Driver')}</span>
              <span style="color:#93c5fd;">• ${escapeHtml(etaSuffix)}</span>
            </div>
            ${activeTopDownHtml}
          </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      L.marker(liveCarPoint, { icon: drvIcon, zIndexOffset: 700 }).addTo(group);
    };

    if (showRoute && effDest && !pinMode) {
      const isDriverPickupTarget = driverMapMode && driverRoutePhase === 'PICKUP';
      const shortDest = (destination || (isDriverPickupTarget ? 'Pickup' : 'Destination')).split(',')[0].slice(0, 24);
      const destIcon = L.divIcon({
        className: 'gf-leaflet-marker',
        html: isDriverPickupTarget
          ? `
          <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
            <div style="background:#0072de;color:#ffffff;padding:5px 12px;border-radius:9999px;font-size:11px;font-weight:800;white-space:nowrap;box-shadow:0 4px 14px rgba(0,114,222,0.42);margin-bottom:5px;border:1.5px solid #ffffff;display:flex;align-items:center;gap:5px;">
              <span>Pickup • ${escapeHtml(shortDest)}</span>
              ${metrics.etaText ? `<span style="color:#dbeafe;">• ${metrics.durationMin} min (${metrics.distanceKm} km)</span>` : ''}
            </div>
            <div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;">
              <div style="position:absolute;inset:-7px;border-radius:9999px;background:rgba(0,114,222,0.28);"></div>
              <div style="width:24px;height:24px;border-radius:9999px;background:#0072de;color:#ffffff;outline:3px solid #ffffff;box-shadow:0 3px 10px rgba(0,114,222,0.45);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:900;line-height:1;position:relative;z-index:2;">
                ↑
              </div>
            </div>
          </div>
        `
          : `
          <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
            <div style="background:#0a0a0a;color:#ffffff;padding:5px 12px;border-radius:9999px;font-size:11px;font-weight:800;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,0.34);margin-bottom:5px;border:1.5px solid #ffffff;display:flex;align-items:center;gap:5px;">
              <span>${escapeHtml(shortDest)}</span>
              ${metrics.etaText ? `<span style="color:#93c5fd;">• ${metrics.durationMin} min (${metrics.distanceKm} km)</span>` : ''}
            </div>
            <div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;">
              <div style="position:absolute;inset:-7px;border-radius:9999px;background:rgba(0,114,222,0.25);"></div>
              <div style="width:22px;height:22px;border-radius:9999px;background:#0a0a0a;outline:3px solid #ffffff;box-shadow:0 3px 10px rgba(0,0,0,0.38);display:flex;align-items:center;justify-content:center;position:relative;z-index:2;">
                <span style="width:7px;height:7px;border-radius:9999px;background:#ffffff;display:block;"></span>
              </div>
            </div>
          </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      L.marker(effDest, { icon: destIcon, zIndexOffset: 600 }).addTo(group);

      const cleanRoutePoints = sanitizePoints(routeGeometry);
      const hasFullGeometry = cleanRoutePoints.length >= 2;
      const latlngs: L.LatLngExpression[] = hasFullGeometry ? (cleanRoutePoints as L.LatLngExpression[]) : [];

      const hasRealDriverCoords = Boolean(
        driverActive && driverCoords && Number.isFinite(driverCoords.lat) && Number.isFinite(driverCoords.lon)
      );
      const liveCarPoint: [number, number] | null = hasRealDriverCoords
        ? [driverCoords!.lat, driverCoords!.lon]
        : null;
      const focusingPassengerPickup = Boolean(!driverMapMode && liveCarPoint && !passengerTripInProgress && approachRoadPoints.length >= 2);

      // Draw real street-level road path only (never a fake curved arc across buildings/water)
      if (hasFullGeometry) {
        drawRoadPolyline(latlngs, 5.5, focusingPassengerPickup ? 0.42 : 1);
      }

      if (liveCarPoint) {
        // Draw street-level road path from assigned driver's live location to passenger pickup (no straight-line jumps!)
        if (!passengerTripInProgress && approachRoadPoints.length >= 2) {
          drawRoadPolyline(approachRoadPoints as L.LatLngExpression[], 5.5, 1);
        }

        renderAssignedDriverMarker(
          liveCarPoint,
          !passengerTripInProgress && approachRoadPoints.length >= 2
            ? approachRoadPoints
            : hasFullGeometry
            ? cleanRoutePoints
            : [effOrigin, effDest],
          passengerTripInProgress ? effDest : effOrigin
        );
      }

      const fitGojekRouteCamera = (animate: boolean) => {
        if (!mapInstanceRef.current || !mapContainerRef.current) return;
        const m = mapInstanceRef.current;
        m.invalidateSize({ pan: false });
        // While driver is approaching pickup (before boarding), frame Driver -> Pickup cleanly
        // even if the final trip destination is far away (e.g., 65 km to CGK Airport).
        const boundPoints: L.LatLngExpression[] = focusingPassengerPickup
          ? [liveCarPoint!, effOrigin, ...(approachRoadPoints as L.LatLngExpression[])]
          : [
              effOrigin,
              effDest,
              ...latlngs,
              ...(liveCarPoint ? [liveCarPoint] : []),
              ...(approachRoadPoints.length >= 2 ? (approachRoadPoints as L.LatLngExpression[]) : []),
            ];
        const bounds = L.latLngBounds(boundPoints);
        if (!bounds.isValid()) return;
        const containerW = mapContainerRef.current.clientWidth || window.innerWidth || 390;
        runProgrammaticCamera(() => {
          if (containerW < 768) {
            // On mobile, frame route cleanly inside the visible map area (leaving room for Driver topbar, right FABs, and bottom route card)
            m.fitBounds(bounds, {
              paddingTopLeft: driverMapMode ? [32, 84] : [32, 64],
              paddingBottomRight: driverMapMode ? [74, 148] : [32, 42],
              maxZoom: 16,
              animate,
              duration: 0.55,
            });
          } else {
            m.fitBounds(bounds, {
              padding: [72, 72],
              maxZoom: 16,
              animate,
              duration: 0.65,
            });
          }
        }, 850);
      };

      const routeIdentityKey = driverStartsAtOwnCar
        ? `drv|${driverRoutePhase}|${effDest[0].toFixed(3)},${effDest[1].toFixed(3)}|${(destination || '').trim().slice(0, 32)}`
        : `pax|${driverRoutePhase}|${effOrigin[0].toFixed(3)},${effOrigin[1].toFixed(3)}|${effDest[0].toFixed(3)},${effDest[1].toFixed(3)}`;
      if (routeIdentityKey !== lastRouteIdentityKeyRef.current) {
        lastRouteIdentityKeyRef.current = routeIdentityKey;
        userInteractedOnRouteRef.current = false;
      }

      const geomTier = cleanRoutePoints.length > 25 ? 2 : hasFullGeometry ? 1 : 0;
      const routeFitKey = `${routeIdentityKey}|${focusingPassengerPickup ? 'pickup' : 'trip'}|g:${geomTier}|a:${approachRoadPoints.length >= 2 ? 1 : 0}`;
      if (routeFitKey !== lastFittedRouteKeyRef.current) {
        lastFittedRouteKeyRef.current = routeFitKey;
        if (!userInteractedOnRouteRef.current) {
          fitGojekRouteCamera(true);
        }
      }
      return;
    } else if (driverActive && driverCoords && Number.isFinite(driverCoords.lat) && Number.isFinite(driverCoords.lon) && !pinMode) {
      const liveCarPoint: [number, number] = [driverCoords.lat, driverCoords.lon];
      if (!passengerTripInProgress && approachRoadPoints.length >= 2) {
        drawRoadPolyline(approachRoadPoints as L.LatLngExpression[], 5);
      }

      renderAssignedDriverMarker(
        liveCarPoint,
        approachRoadPoints.length >= 2 ? approachRoadPoints : null,
        effOrigin
      );

      const approachIdentityKey = `approach|${effOrigin[0].toFixed(4)},${effOrigin[1].toFixed(4)}`;
      if (approachIdentityKey !== lastRouteIdentityKeyRef.current) {
        lastRouteIdentityKeyRef.current = approachIdentityKey;
        userInteractedOnRouteRef.current = false;
      }
      const approachKey = `${approachIdentityKey}|a:${approachRoadPoints.length >= 2 ? 1 : 0}`;
      if (lastFittedRouteKeyRef.current !== approachKey) {
        lastFittedRouteKeyRef.current = approachKey;
        if (!userInteractedOnRouteRef.current) {
          const boundPts: L.LatLngExpression[] =
            approachRoadPoints.length >= 2 ? [effOrigin, liveCarPoint, ...(approachRoadPoints as L.LatLngExpression[])] : [effOrigin, liveCarPoint];
          const bounds = L.latLngBounds(boundPts);
          if (bounds.isValid()) {
            runProgrammaticCamera(() => {
              map.fitBounds(bounds, { padding: [72, 72], maxZoom: 16, animate: true });
            }, 850);
          }
        }
      }
    } else {
      lastFittedRouteKeyRef.current = '';
      lastRouteIdentityKeyRef.current = '';
      const explicitOriginKey =
        originLat !== null && originLon !== null ? `${originLat.toFixed(4)},${originLon.toFixed(4)}` : '';
      if (
        explicitOriginKey &&
        explicitOriginKey !== lastCenteredOriginKeyRef.current &&
        Boolean(origin && origin.trim()) &&
        !pinMode &&
        !driverMapMode
      ) {
        lastCenteredOriginKeyRef.current = explicitOriginKey;
        runProgrammaticCamera(() => {
          map.setView(effOrigin, Math.max(map.getZoom(), 15), { animate: false });
        }, 350);
      }
    }
  }, [effOrigin, effDest, originLat, originLon, routeGeometry, metrics.etaText, metrics.durationMin, metrics.distanceKm, showRoute, pinMode, driverActive, origin, destination, driverCoords, driverName, driverToPickupEta, driverToPickupGeometry, passengerTripInProgress, activeVehicleModel, driverMapMode, driverRoutePhase]);

  // Render Shuttle Bus Overlay (main-road bus polyline, approved main-road stops & live bus GPS pins)
  useEffect(() => {
    const map = mapInstanceRef.current;
    const shuttleLayer = shuttleLayerRef.current;
    if (!map || !shuttleLayer) return;

    shuttleLayer.clearLayers();
    if (!shuttleOverlay) return;

    const boundPts: L.LatLngExpression[] = [];

    const pts = Array.isArray(shuttleOverlay.routeGeometry)
      ? shuttleOverlay.routeGeometry.filter(
          (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])
        )
      : [];

    if (pts.length >= 2) {
      const latlngs = pts as L.LatLngExpression[];
      L.polyline(latlngs, {
        color: '#ffffff',
        weight: 9.5,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(shuttleLayer);
      L.polyline(latlngs, {
        color: '#0072de',
        weight: 5.5,
        opacity: 1,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(shuttleLayer);
      L.polyline(latlngs, {
        color: '#93c5fd',
        weight: 2.4,
        opacity: 0.92,
        dashArray: '8, 12',
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(shuttleLayer);

      // Draw subtle directional flow chevrons along the route so users can confirm direction of travel with traffic flow
      const arrowCount = Math.min(8, Math.max(2, Math.floor(pts.length / 22)));
      for (let k = 1; k <= arrowCount; k++) {
        const idx = Math.min(pts.length - 2, Math.max(0, Math.floor((k / (arrowCount + 1)) * (pts.length - 1))));
        const p1 = pts[idx];
        const p2 = pts[Math.min(pts.length - 1, idx + 1)];
        const dLat = p2[0] - p1[0];
        const dLon = (p2[1] - p1[1]) * Math.cos((p1[0] * Math.PI) / 180);
        if (Math.hypot(dLat, dLon) < 1e-6) continue;
        // Compass angle clockwise from North (0 = up, 90 = right, 180 = down, 270 = left)
        const angleDeg = ((Math.atan2(dLon, dLat) * 180) / Math.PI + 360) % 360;
        const midLat = (p1[0] + p2[0]) / 2;
        const midLon = (p1[1] + p2[1]) / 2;
        const chevronIcon = L.divIcon({
          className: 'gf-leaflet-marker',
          html: `<div style="width:16px;height:16px;display:flex;align-items:center;justify-content:center;transform:translate(-50%,-50%) rotate(${angleDeg.toFixed(1)}deg);pointer-events:none;">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
              <circle cx="7" cy="7" r="6.2" fill="#005bb5" stroke="#ffffff" stroke-width="1.3"/>
              <path d="M7 3.6L10 8.8H4L7 3.6Z" fill="#ffffff"/>
            </svg>
          </div>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        });
        L.marker([midLat, midLon], { icon: chevronIcon, interactive: false, keyboard: false, zIndexOffset: 260 }).addTo(shuttleLayer);
      }

      boundPts.push(...latlngs);
    }

    if (Array.isArray(shuttleOverlay.stops)) {
      shuttleOverlay.stops.forEach((st) => {
        if (!Number.isFinite(st.lat) || !Number.isFinite(st.lon)) return;
        boundPts.push([st.lat, st.lon]);
        const shortTxt = escapeHtml(st.shortLabel || st.name);
        if (st.isHub) {
          const hubActionLabel =
            st.stopAction === 'PICKUP'
              ? `PICKUP${st.paxCount ? ` • ${st.paxCount}p` : ''}`
              : st.stopAction === 'DROPOFF'
              ? `DROP-OFF${st.paxCount ? ` • ${st.paxCount}p` : ''}`
              : '';
          const hubIcon = L.divIcon({
            className: 'gf-leaflet-marker',
            html: `
              <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
                <div style="background:#0f172a;color:#ffffff;padding:3px 9px;border-radius:8px;font-size:10.5px;font-weight:800;white-space:nowrap;border:1.5px solid #0072de;margin-bottom:4px;box-shadow:0 2px 8px rgba(0,0,0,0.28);">
                  SEIN-P HUB${hubActionLabel ? ` • <span style="color:#93c5fd;">${hubActionLabel}</span>` : ''}
                </div>
                <div style="width:24px;height:24px;border-radius:9999px;background:#0072de;color:#ffffff;border:3px solid #ffffff;box-shadow:0 3px 10px rgba(0,114,222,0.45);display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:900;">
                  H
                </div>
              </div>
            `,
            iconSize: [0, 0],
            iconAnchor: [0, 0],
          });
          const m = L.marker([st.lat, st.lon], { icon: hubIcon, zIndexOffset: 650 }).addTo(shuttleLayer);
          m.bindPopup(
            `<div style="font-size:12px;line-height:1.4;"><strong>${escapeHtml(st.name)}</strong><br/>${escapeHtml(
              st.roadName || 'Main Factory Gate'
            )}${hubActionLabel ? `<br/><strong>${hubActionLabel}</strong>` : ''}</div>`
          );
          return;
        }

        const isReached = Boolean(st.isReached);
        const isHl = Boolean(st.isHighlighted);
        const isPassThrough = st.stopAction === 'PASS_THROUGH';
        const isDropoff = st.stopAction === 'DROPOFF';
        const isPickup = st.stopAction === 'PICKUP';
        const badgeColor = isReached
          ? '#64748b'
          : isPassThrough
          ? '#94a3b8'
          : isDropoff
          ? '#4338ca'
          : '#0072de';
        const seqLabel = st.sequenceOrder ? String(st.sequenceOrder) : '•';
        const actionChip = isPickup
          ? `<span style="background:#0072de;color:#ffffff;padding:1px 4px;border-radius:4px;font-size:8.5px;margin-right:4px;">PICKUP</span>`
          : isDropoff
          ? `<span style="background:#4338ca;color:#ffffff;padding:1px 4px;border-radius:4px;font-size:8.5px;margin-right:4px;">DROP-OFF</span>`
          : '';
        const paxTag = st.paxCount ? ` <span style="color:${badgeColor};">(${st.paxCount}p)</span>` : '';
        const stopIcon = L.divIcon({
          className: 'gf-leaflet-marker',
          html: `
            <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);opacity:${isPassThrough && !isHl ? '0.68' : '1'};">
              <div style="background:${isHl ? '#ebf5ff' : '#ffffff'};color:${isHl ? '#005bb5' : '#0f172a'};padding:2.5px 8px;border-radius:8px;font-size:10px;font-weight:800;white-space:nowrap;border:${isHl ? '2px' : '1.5px'} solid ${badgeColor};margin-bottom:3px;box-shadow:0 2px 6px rgba(0,0,0,0.18);">
                ${actionChip}${shortTxt}${paxTag}
              </div>
              <div style="width:${isHl ? '24px' : '20px'};height:${isHl ? '24px' : '20px'};border-radius:9999px;background:${badgeColor};color:#ffffff;border:2.5px solid #ffffff;box-shadow:${isHl ? '0 0 0 4px rgba(0,114,222,0.28), 0 2px 8px rgba(0,0,0,0.3)' : '0 2px 7px rgba(0,0,0,0.28)'};display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:900;">
                ${seqLabel}
              </div>
            </div>
          `,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        });
        const m = L.marker([st.lat, st.lon], { icon: stopIcon, zIndexOffset: isHl ? 690 : isPassThrough ? 560 : 620 }).addTo(shuttleLayer);
        const actionText = isPickup ? 'PICKUP' : isDropoff ? 'DROP-OFF' : isPassThrough ? 'PASS-THROUGH (0 Pax)' : '';
        m.bindPopup(
          `<div style="font-size:12px;line-height:1.4;"><strong>${seqLabel}. ${escapeHtml(st.name)}</strong>${
            actionText ? `<br/><span style="font-weight:800;color:${badgeColor};">${actionText}</span>` : ''
          }<br/>${escapeHtml(st.roadName || '')} (${escapeHtml(st.roadType || 'MAIN_ROAD')})${
            st.paxCount
              ? `<br/><strong>${st.paxCount} Passengers${
                  typeof st.boardedCount === 'number' && isPickup ? ` (${st.boardedCount}/${st.paxCount} Boarded)` : ''
                }</strong>`
              : ''
          }</div>`
        );
      });
    }

    if (Array.isArray(shuttleOverlay.buses)) {
      shuttleOverlay.buses.forEach((b) => {
        if (!Number.isFinite(b.lat) || !Number.isFinite(b.lon)) return;
        boundPts.push([b.lat, b.lon]);
        const busIcon = L.divIcon({
          className: 'gf-leaflet-marker',
          html: `
            <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
              <div style="background:#0072de;color:#ffffff;padding:3px 9px;border-radius:9999px;font-size:11px;font-weight:900;white-space:nowrap;border:2px solid #ffffff;box-shadow:0 4px 12px rgba(0,114,222,0.45);display:flex;align-items:center;gap:5px;">
                <span style="width:7px;height:7px;border-radius:50%;background:${b.isOnline ? '#93c5fd' : '#cbd5e1'};display:inline-block;"></span>
                <span>BUS ${escapeHtml(b.busCode)}</span>
              </div>
            </div>
          `,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        });
        const m = L.marker([b.lat, b.lon], { icon: busIcon, zIndexOffset: 750 }).addTo(shuttleLayer);
        m.bindPopup(
          `<div style="font-size:12px;line-height:1.4;"><strong>Bus ${escapeHtml(b.busCode)}</strong>${
            b.routeLabel ? `<br/>${escapeHtml(b.routeLabel)}` : ''
          }${b.driverName ? `<br/>Driver: ${escapeHtml(b.driverName)}` : ''}${
            b.tripStatus ? `<br/>Status: ${escapeHtml(b.tripStatus)}` : ''
          }${b.lastGpsAt ? `<br/>GPS: ${escapeHtml(new Date(b.lastGpsAt).toLocaleTimeString())}` : ''}</div>`
        );
      });
    }

    if (shuttleOverlay.targetPin && Number.isFinite(shuttleOverlay.targetPin.lat) && Number.isFinite(shuttleOverlay.targetPin.lon)) {
      const tp = shuttleOverlay.targetPin;
      boundPts.push([tp.lat, tp.lon]);
      if (tp.connectTo && Number.isFinite(tp.connectTo.lat) && Number.isFinite(tp.connectTo.lon)) {
        L.polyline(
          [
            [tp.connectTo.lat, tp.connectTo.lon],
            [tp.lat, tp.lon],
          ],
          {
            color: '#d97706',
            weight: 3,
            opacity: 0.9,
            dashArray: '6, 8',
          }
        ).addTo(shuttleLayer);
      }
      const targetIcon = L.divIcon({
        className: 'gf-leaflet-marker',
        html: `
          <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
            <div style="background:#0f172a;color:#fef3c7;padding:3px 9px;border-radius:8px;font-size:10.5px;font-weight:800;white-space:nowrap;border:1.5px solid #d97706;margin-bottom:4px;box-shadow:0 2px 8px rgba(0,0,0,0.3);">
              ${escapeHtml(t('Destination'))}: ${escapeHtml(tp.name.slice(0, 26))}
            </div>
            <div style="width:22px;height:22px;border-radius:9999px;background:#d97706;color:#ffffff;border:2.5px solid #ffffff;box-shadow:0 3px 10px rgba(217,119,6,0.45);display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:900;">
              T
            </div>
          </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      const m = L.marker([tp.lat, tp.lon], { icon: targetIcon, zIndexOffset: 720 }).addTo(shuttleLayer);
      m.bindPopup(
        `<div style="font-size:12px;"><strong>${escapeHtml(tp.name)}</strong>${tp.address ? `<br/>${escapeHtml(tp.address)}` : ''}</div>`
      );
    }

    if (shuttleOverlay.fitKey && shuttleOverlay.fitKey !== lastShuttleFitKeyRef.current && boundPts.length > 0) {
      const shuttleBaseKey = shuttleOverlay.fitKey.split('|g:')[0];
      const selectionChanged = shuttleBaseKey !== lastShuttleBaseKeyRef.current;
      if (selectionChanged) {
        lastShuttleBaseKeyRef.current = shuttleBaseKey;
        userInteractedOnShuttleRef.current = false;
      }
      lastShuttleFitKeyRef.current = shuttleOverlay.fitKey;
      if (selectionChanged || !userInteractedOnShuttleRef.current) {
        const b = L.latLngBounds(boundPts);
        if (b.isValid()) {
          map.invalidateSize({ pan: false });
          runProgrammaticCamera(() => {
            map.fitBounds(b, { padding: [46, 46], maxZoom: 15, animate: true });
          }, 850);
        }
      }
    }
  }, [shuttleOverlay, t]);

  // Smoothly resize Leaflet canvas, lock background scroll & handle Escape ONLY when isExpanded actually toggles
  // (Never include inline callback props like onToggleExpand in deps, or every parent re-render will reset user zoom!)
  useEffect(() => {
    const map = mapInstanceRef.current;
    const expandToggled = prevIsExpandedRef.current !== isExpanded;
    prevIsExpandedRef.current = isExpanded;

    const triggerResize = (allowFit: boolean) => {
      if (!mapInstanceRef.current) return;
      try {
        mapInstanceRef.current.invalidateSize({ pan: false });
        const activeShuttle = shuttleOverlayRef.current;
        if (allowFit && activeShuttle && !hasUserManipulatedCameraRef.current && !userInteractedOnShuttleRef.current) {
          const pts: Array<[number, number]> = [];
          for (const st of activeShuttle.stops || []) {
            if (Number.isFinite(st.lat) && Number.isFinite(st.lon)) pts.push([st.lat, st.lon]);
          }
          for (const b of activeShuttle.buses || []) {
            if (Number.isFinite(b.lat) && Number.isFinite(b.lon)) pts.push([b.lat, b.lon]);
          }
          for (const p of activeShuttle.routeGeometry || []) {
            if (Number.isFinite(p[0]) && Number.isFinite(p[1])) pts.push([p[0], p[1]]);
          }
          if (activeShuttle.targetPin && Number.isFinite(activeShuttle.targetPin.lat) && Number.isFinite(activeShuttle.targetPin.lon)) {
            pts.push([activeShuttle.targetPin.lat, activeShuttle.targetPin.lon]);
          }
          if (pts.length > 0) {
            const bounds = L.latLngBounds(pts);
            if (bounds.isValid()) {
              runProgrammaticCamera(() => {
                mapInstanceRef.current?.fitBounds(bounds, { padding: isExpanded ? [64, 64] : [38, 38], maxZoom: 15, animate: false });
              }, 350);
            }
          }
        }
      } catch {
        // ignore map resize errors during teardown
      }
    };

    let rafId = 0;
    const timers: number[] = [];
    if (map && expandToggled) {
      rafId = window.requestAnimationFrame(() => triggerResize(true));
      timers.push(window.setTimeout(() => triggerResize(false), 120));
      timers.push(window.setTimeout(() => triggerResize(false), 320));
    }

    let prevOverflow = '';
    if (isExpanded && showExpandPill && typeof document !== 'undefined') {
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }

    const onKeyDownEsc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && isExpanded && onToggleExpandRef.current) {
        ev.preventDefault();
        onToggleExpandRef.current();
      }
    };
    if (isExpanded && onToggleExpandRef.current) {
      window.addEventListener('keydown', onKeyDownEsc);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      timers.forEach((id) => window.clearTimeout(id));
      if (isExpanded && showExpandPill && typeof document !== 'undefined') {
        document.body.style.overflow = prevOverflow;
      }
      window.removeEventListener('keydown', onKeyDownEsc);
    };
  }, [isExpanded, showExpandPill]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!pinMode || !mapInstanceRef.current) return;
    const step = 60;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      mapInstanceRef.current.panBy([0, -step]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      mapInstanceRef.current.panBy([0, step]);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      mapInstanceRef.current.panBy([-step, 0]);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      mapInstanceRef.current.panBy([step, 0]);
    }
  };

  return (
    <div
      className={`gf-map-stage ${hasDriverTopbar ? 'has-driver-topbar' : ''} ${driverMapMode ? 'is-driver-map-mode' : ''}`}
      tabIndex={pinMode ? 0 : -1}
      role={pinMode ? 'application' : undefined}
      aria-label={pinMode ? 'Interactive map. Drag or use arrow keys to position the pin.' : 'Route and live vehicle position view'}
      onKeyDown={handleKeyDown}
    >
      <div ref={mapContainerRef} id="map-container" style={{ width: '100%', height: '100%', zIndex: 1 }} />

      {/* Driver Active Trip Route & External Navigation Bar (full-map mode only; drawer already has Navigate button) */}
      {driverMapMode && (destination || origin) && onOpenNavigationApps && (
        <div
          id="driver-map-route-bar"
          style={{
            position: 'absolute',
            left: '12px',
            right: '64px',
            bottom: '16px',
            zIndex: 550,
            background: 'var(--color-bg-surface)',
            border: '1px solid var(--color-samsung-blue-ring)',
            borderRadius: '14px',
            padding: '10px 12px',
            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.22)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--color-samsung-blue-text)', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
              {driverTripInProgress
                ? t('Live Trip Route')
                : driverRoutePhase === 'PICKUP'
                ? `${t('Pickup')} • ${t('Assigned Trip Route')}`
                : t('Assigned Trip Route')}
            </div>
            <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--color-text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {destination || origin}
            </div>
            <div style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
              {`${metrics.distanceKm} km • ~${metrics.durationMin} ${t('min')}${metrics.etaText ? ` • ETA ${metrics.etaText}` : ''}`}
            </div>
          </div>
          {onOpenNavigationApps && (
            <button
              id="driver-map-navigate-btn"
              type="button"
              className="gf-btn gf-btn-primary gf-btn-sm pressable"
              style={{ minHeight: '36px', padding: '0 12px', fontSize: '12px', fontWeight: 800, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '5px' }}
              onClick={onOpenNavigationApps}
            >
              <Navigation2 size={14} />
              {t('Navigate')}
            </button>
          )}
        </div>
      )}

      {/* Floating 3-Layer Map Switcher (Streets, Satellite, Terrain) — hidden in clean Gojek Driver Home mode */}
      {!driverMapMode && (
        <div className={`gf-map-layer-switcher ${showBackButton ? 'has-back-btn' : ''}`}>
          <div className="gf-map-layer-pill-group">
            <button
              type="button"
              className={`pressable gf-map-layer-btn ${activeLayer === 'streets' ? 'active' : ''}`}
              onClick={() => setActiveLayer('streets')}
              title={t('Streets')}
            >
              <MapIcon size={13} />
              <span className="gf-map-layer-btn-label">{t('Streets')}</span>
            </button>
            <button
              type="button"
              className={`pressable gf-map-layer-btn ${activeLayer === 'satellite' ? 'active' : ''}`}
              onClick={() => setActiveLayer('satellite')}
              title={t('Satellite')}
            >
              <Layers size={13} />
              <span className="gf-map-layer-btn-label">{t('Satellite')}</span>
            </button>
            <button
              type="button"
              className={`pressable gf-map-layer-btn ${activeLayer === 'terrain' ? 'active' : ''}`}
              onClick={() => setActiveLayer('terrain')}
              title={t('Terrain')}
            >
              <Mountain size={13} />
              <span className="gf-map-layer-btn-label">{t('Terrain')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Top-Right Metrics / Badges / Locate Me GPS Button */}
      {!driverMapMode && (
        <div className="gf-map-overlay-actions">
          {showRoute && effDest && !pinMode && !driverActive && (
            <div className="gf-map-metrics-pill">
              <Navigation2 size={13} style={{ color: 'var(--color-green)' }} />
              <span>
                {`${metrics.distanceKm} km • ~${metrics.durationMin} ${t('min ride')}${metrics.etaText ? ` • ETA ${metrics.etaText}` : ''}`}
              </span>
            </div>
          )}

          {driverActive && driverName && (
            <div className="gf-map-driver-pill">
              {t('Driver assigned')} • {driverName}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {!driverActive && !showRoute && fleetPositions && fleetPositions.length > 0 && (
              <div className="gf-map-fleet-pill" title="Operational vehicles on live map">
                <span className="gf-dot-green" />
                <span>{fleetPositions.length} {t('Cars Live')}</span>
              </div>
            )}

            {!driverActive && !showRoute && userPins.length > 0 && (
              <div className="gf-map-users-pill" title="Active users sharing their live pinpoint on the map">
                <Users size={13} />
                <span>{userPins.length} {t('Users')}</span>
              </div>
            )}

            {onLocateMe && (
              <button
                id="map-locate-me-btn"
                type="button"
                className={`pressable ${myCoords ? 'is-located' : ''}`}
                onClick={() => {
                  pendingLocateMeRef.current = true;
                  onLocateMe();
                  const fallbackPin =
                    !myCoords && currentUserId
                      ? userPins.find((p) => Number(p.user_id) === Number(currentUserId) && Number.isFinite(p.latitude) && Number.isFinite(p.longitude))
                      : null;
                  const immediateLat = myCoords && Number.isFinite(myCoords.lat) ? myCoords.lat : fallbackPin ? fallbackPin.latitude : null;
                  const immediateLon = myCoords && Number.isFinite(myCoords.lon) ? myCoords.lon : fallbackPin ? fallbackPin.longitude : null;
                  if (immediateLat !== null && immediateLon !== null && mapInstanceRef.current) {
                    hasUserManipulatedCameraRef.current = false;
                    lastManualDragMsRef.current = 0;
                    mapInstanceRef.current.closePopup();
                    runProgrammaticCamera(() => {
                      mapInstanceRef.current?.flyTo([immediateLat, immediateLon], Math.max(mapInstanceRef.current.getZoom(), 16), {
                        animate: true,
                        duration: 0.65,
                      });
                    }, 900);
                  }
                }}
                aria-label={t('Detect & center on my location')}
                title={locatingUser ? t('Detecting GPS location...') : t('Detect & center on my location')}
              >
                {locatingUser ? <Loader2 size={20} className="gf-spin" /> : <LocateFixed size={20} />}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Accessible Floating Zoom (+ / -), Fit All Fleet & Users, and Expand Fullscreen Controls */}
      {!driverMapMode && (
        <div className="gf-map-zoom-stack" role="group" aria-label={t('Map zoom and view controls')}>
          {onToggleExpand && (
            <button
              id="map-expand-toggle-btn"
              type="button"
              className={`gf-map-action-fab pressable ${isExpanded ? 'is-active' : ''}`}
              onClick={onToggleExpand}
              aria-label={isExpanded ? t('Exit Fullscreen Map') : t('Expand Map')}
              title={isExpanded ? t('Exit Fullscreen Map') : t('Expand Map')}
            >
              {isExpanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          )}
          {((fleetPositions && fleetPositions.length > 0) || userPins.length > 0) && !showRoute && (
            <button
              id="map-fit-all-btn"
              type="button"
              className="gf-map-action-fab pressable"
              onClick={handleFitAllMarkers}
              aria-label={t('View All Fleet & Users')}
              title={t('View All Fleet & Users')}
            >
              <Scan size={18} />
            </button>
          )}
          <div className="gf-map-zoom-group">
            <button
              id="map-zoom-in-btn"
              type="button"
              className="gf-map-zoom-btn pressable"
              onClick={() => {
                markManualCameraInteraction();
                mapInstanceRef.current?.zoomIn(0.75, { animate: true });
              }}
              aria-label={t('Zoom in')}
              title={t('Zoom in')}
            >
              <Plus size={18} />
            </button>
            <button
              id="map-zoom-out-btn"
              type="button"
              className="gf-map-zoom-btn pressable"
              onClick={() => {
                markManualCameraInteraction();
                mapInstanceRef.current?.zoomOut(0.75, { animate: true });
              }}
              aria-label={t('Zoom out')}
              title={t('Zoom out')}
            >
              <Minus size={18} />
            </button>
          </div>
        </div>
      )}

      {/* Prominent Expand / Restore Map Floating Pill for embedded small map windows */}
      {!driverMapMode && showExpandPill && onToggleExpand && (
        <div
          style={{
            position: 'absolute',
            left: '12px',
            bottom: isExpanded ? '28px' : '16px',
            zIndex: 540,
            pointerEvents: 'auto',
          }}
        >
          <button
            id="map-expand-pill-btn"
            type="button"
            className="pressable"
            onClick={onToggleExpand}
            aria-label={isExpanded ? t('Exit Fullscreen Map') : t('Expand Map')}
            title={isExpanded ? t('Exit Fullscreen Map') : t('Expand Map')}
            style={{
              minHeight: isExpanded ? '40px' : '36px',
              padding: isExpanded ? '0 16px' : '0 13px',
              fontSize: isExpanded ? '13px' : '12px',
              fontWeight: 800,
              borderRadius: '9999px',
              border: isExpanded ? '1.5px solid #ffffff' : '1px solid rgba(15, 23, 42, 0.16)',
              background: isExpanded ? '#0072de' : 'rgba(15, 23, 42, 0.88)',
              color: '#ffffff',
              boxShadow: isExpanded ? '0 6px 20px rgba(0, 114, 222, 0.45)' : '0 4px 14px rgba(15, 23, 42, 0.28)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              cursor: 'pointer',
              backdropFilter: 'blur(8px)',
            }}
          >
            {isExpanded ? <Minimize2 size={15} /> : <Maximize2 size={14} />}
            <span>{isExpanded ? t('Exit Fullscreen Map') : t('Expand Map')}</span>
          </button>
        </div>
      )}

      {/* Pulsing Green Radar Rings when Waiting for Approval */}
      {waitingRadar && (
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '38%',
            transform: 'translate(-50%, -50%)',
            pointerEvents: 'none',
            zIndex: 400,
          }}
        >
          <span className="gf-radar-ring" />
          <span className="gf-radar-ring gf-radar-ring-2" />
          <span className="gf-radar-ring gf-radar-ring-3" />
          <div
            style={{
              width: '18px',
              height: '18px',
              borderRadius: '9999px',
              background: 'var(--color-green)',
              outline: '3px solid #ffffff',
              transform: 'translate(-50%, -50%)',
            }}
          />
        </div>
      )}

      {/* Fixed Center Pin in "Pin on map" Mode */}
      {pinMode && (
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            transform: 'translate(-50%, -100%)',
            pointerEvents: 'none',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '8px',
            zIndex: 450,
          }}
        >
          <div
            style={{
              background: 'var(--color-bg-surface)',
              color: 'var(--color-text-primary)',
              padding: '6px 14px',
              borderRadius: 'var(--radius-pill)',
              boxShadow: 'var(--shadow-floating)',
              fontSize: 'var(--text-caption-size)',
              fontWeight: 700,
              whiteSpace: 'nowrap',
              maxWidth: '260px',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {isDraggingMap ? 'Release to set pin...' : pinnedLabel}
          </div>
          <div
            style={{
              transform: isDraggingMap ? 'translateY(-12px) scale(1.08)' : 'translateY(0)',
              transition: 'transform 160ms var(--ease-spring)',
              width: '40px',
              height: '40px',
              borderRadius: '9999px',
              background: 'var(--color-green)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: 'var(--shadow-floating)',
              outline: '3px solid #ffffff',
            }}
          >
            <Crosshair size={20} />
          </div>
          <div
            style={{
              width: isDraggingMap ? '14px' : '8px',
              height: '4px',
              borderRadius: '9999px',
              background: 'rgba(17, 24, 39, 0.35)',
              transition: 'width 160ms var(--ease-spring)',
            }}
          />
        </div>
      )}

      {/* Top-Left Circular Back Button */}
      {showBackButton && onBack && (
        <button
          id="map-back-btn"
          type="button"
          className="gf-map-back-btn pressable"
          onClick={onBack}
          aria-label={t('Go back')}
        >
          <ArrowLeft size={18} />
        </button>
      )}

      {/* Non-blocking Tile Loading Indicator */}
      {tilesLoading && !isOffline && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(126px + var(--safe-top))',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 455,
            background: 'var(--color-bg-surface)',
            color: '#0072de',
            border: '1px solid var(--color-divider)',
            padding: '5px 12px',
            borderRadius: 'var(--radius-pill)',
            boxShadow: 'var(--shadow-floating)',
            fontSize: '11.5px',
            fontWeight: 700,
            pointerEvents: 'none',
          }}
        >
          Loading map tiles...
        </div>
      )}

      {/* Connection Required Banner Pill */}
      {isOffline && (
        <div className="gf-map-offline-pill" style={{ zIndex: 460 }} role="alert">
          <WifiOff size={14} />
          Connection required (WEB-03)
        </div>
      )}
    </div>
  );
};
