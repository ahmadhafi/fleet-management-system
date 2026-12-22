import { QrCameraScanner, decodeQrFromImageSource } from './QrCameraScanner';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bus,
  CheckCircle2,
  Clock,
  LocateFixed,
  Lock,
  MapPin,
  Navigation,
  Printer,
  QrCode,
  Route,
  Search,
  Ticket,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import { apiRequest, getStoredToken } from '../api';
import { useAppLanguage } from '../utils/i18n';
import { MapView, type ShuttleBusMapPin, type ShuttleMapOverlay, type ShuttleStopMapPin } from './MapView';
import { QrCodeSvg } from './QrCodeSvg';
import { StatusBadge, EmptyState } from './ui';
import { openPrintableHtmlDocument } from './ReceiptReportSheet';
import type { ShuttleDirection } from '../utils/shuttleCatalog';

interface ShuttleBusViewProps {
  user: any;
  isPrivileged?: boolean;
  myCoords?: { lat: number; lon: number; accuracy?: number } | null;
  locatingUser?: boolean;
  onLocateMe?: () => void;
  onBack?: () => void;
  onOpenAdminShuttle?: () => void;
}

function getTodayWibDate(): string {
  const wib = new Date(Date.now() + 7 * 3600_000);
  return `${wib.getUTCFullYear()}-${String(wib.getUTCMonth() + 1).padStart(2, '0')}-${String(wib.getUTCDate()).padStart(2, '0')}`;
}

function getNextBookableWibDate(): string {
  const wib = new Date(Date.now() + 7 * 3600_000);
  const minsOfDay = wib.getUTCHours() * 60 + wib.getUTCMinutes();
  // Before 14:30 WIB -> tomorrow is still open; at/after 14:30 WIB -> day after tomorrow
  const addDays = minsOfDay < 14 * 60 + 30 ? 1 : 2;
  const target = new Date(Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate() + addDays));
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}-${String(target.getUTCDate()).padStart(2, '0')}`;
}

function getAdvanceDateStrip(): Array<{ iso: string; dayShort: string; dayNum: string; isToday: boolean; isOpen: boolean }> {
  const wib = new Date(Date.now() + 7 * 3600_000);
  const minsOfDay = wib.getUTCHours() * 60 + wib.getUTCMinutes();
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const out: Array<{ iso: string; dayShort: string; dayNum: string; isToday: boolean; isOpen: boolean }> = [];
  for (let offset = 0; offset <= 5; offset += 1) {
    const dt = new Date(Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate() + offset));
    const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    const isOpen = offset >= 2 || (offset === 1 && minsOfDay < 14 * 60 + 30);
    out.push({
      iso,
      dayShort: days[dt.getUTCDay()],
      dayNum: String(dt.getUTCDate()),
      isToday: offset === 0,
      isOpen,
    });
  }
  return out;
}

const USUAL_STOP_STORAGE_KEY = 'gf_shuttle_usual_stop_id';

export const ShuttleBusView: React.FC<ShuttleBusViewProps> = ({
  user: _user,
  isPrivileged = false,
  myCoords = null,
  locatingUser = false,
  onLocateMe,
  onBack,
  onOpenAdminShuttle,
}) => {
  const { t } = useAppLanguage();
  const [serviceDate, setServiceDate] = useState<string>(() => (isPrivileged ? getTodayWibDate() : getNextBookableWibDate()));
  const [activeTab, setActiveTab] = useState<'CHECK_ROUTE' | 'ORDER' | 'TICKET_BOARD'>('ORDER');
  const [loading, setLoading] = useState<boolean>(true);
  const [banner, setBanner] = useState<{ type: 'success' | 'info' | 'danger'; text: string } | null>(null);

  const [stops, setStops] = useState<any[]>([]);
  const [buses, setBuses] = useState<any[]>([]);
  const [waves, setWaves] = useState<any[]>([]);
  const [liveBuses, setLiveBuses] = useState<any[]>([]);
  const [trackedOrders, setTrackedOrders] = useState<any[]>([]);
  const [trackedOrderId, setTrackedOrderId] = useState<number | null>(null);
  const [lateRequests, setLateRequests] = useState<any[]>([]);

  // Tab 1: Destination / Route Checker
  const [checkDirection, setCheckDirection] = useState<ShuttleDirection>('OUTBOUND');
  const [checkQuery, setCheckQuery] = useState<string>('');
  const [checkStopId, setCheckStopId] = useState<string>('');
  const [checkResult, setCheckResult] = useState<any | null>(null);
  const [checkingRoute, setCheckingRoute] = useState<boolean>(false);

  // Tab 2: Main-Road Shuttle Seat Order Form (strictly 1 seat per account)
  const [orderDirection, setOrderDirection] = useState<ShuttleDirection>('OUTBOUND');
  const [orderBookingMode, setOrderBookingMode] = useState<'SINGLE' | 'WORKWEEK'>('SINGLE');
  const [selectedWaveId, setSelectedWaveId] = useState<number | null>(null);
  const [pickupStopId, setPickupStopId] = useState<string>('');
  const [dropoffStopId, setDropoffStopId] = useState<string>('');
  const [stopSearch, setStopSearch] = useState<string>('');
  const [usualStopId, setUsualStopId] = useState<string>(() => {
    try {
      return localStorage.getItem(USUAL_STOP_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [orderNotes, setOrderNotes] = useState<string>('');
  const [submittingOrder, setSubmittingOrder] = useState<boolean>(false);
  const [previewGeometry, setPreviewGeometry] = useState<Array<[number, number]> | null>(null);

  // Emergency Production Late-Booking Request
  const [lateReqOpen, setLateReqOpen] = useState<boolean>(false);
  const [lateReqWaveId, setLateReqWaveId] = useState<string>('');
  const [lateReqReason, setLateReqReason] = useState<string>('');
  const [lateReqBusy, setLateReqBusy] = useState<boolean>(false);

  // Tab 3: Schedule Board wave + focus tracking
  const [boardWaveId, setBoardWaveId] = useState<number | null>(null);
  const [focusedBusId, setFocusedBusId] = useState<number | null>(null);
  const [mapExpanded, setMapExpanded] = useState<boolean>(false);

  // Passenger scans Driver's Fixed Route QR or boards via 150m GPS Proximity Express / QR Upload
  const [routeScanOpen, setRouteScanOpen] = useState<boolean>(false);
  const [routeScanOrderId, setRouteScanOrderId] = useState<number | null>(null);
  const [routeScanManualCode, setRouteScanManualCode] = useState<string>('');
  const [routeScanError, setRouteScanError] = useState<string>('');
  const [routeScanBusy, setRouteScanBusy] = useState<boolean>(false);
  const [proximityByOrderId, setProximityByOrderId] = useState<Record<number, any>>({});
  const [proximityBusyOrderId, setProximityBusyOrderId] = useState<number | null>(null);
  const [uploadingQrOrderId, setUploadingQrOrderId] = useState<number | null>(null);
  const directQrUploadInputRef = useRef<HTMLInputElement | null>(null);
  const directQrUploadTargetOrderRef = useRef<number | null>(null);

  const hubStop = useMemo(() => stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P') || null, [stops]);
  const nonHubStops = useMemo(() => stops.filter((s) => Number(s.is_hub) !== 1 && Number(s.is_active) === 1), [stops]);
  const advanceDates = useMemo(() => getAdvanceDateStrip(), []);

  const stopsByCorridor = useMemo(() => {
    const q = stopSearch.trim().toLowerCase();
    const groups = new Map<string, { code: string; name: string; stops: any[] }>();
    for (const s of nonHubStops) {
      if (q) {
        const hay = `${s.name || ''} ${s.short_label || ''} ${s.road_name || ''} ${s.corridor_name || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const code = String(s.corridor_code || 'OTHER');
      const g = groups.get(code) || {
        code,
        name: String(s.corridor_name || code),
        stops: [],
      };
      g.stops.push(s);
      groups.set(code, g);
    }
    return Array.from(groups.values());
  }, [nonHubStops, stopSearch]);

  const loadShuttleData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [catRes, waveRes, liveRes, trackRes, lateRes] = await Promise.all([
          apiRequest('/api/shuttle/catalog'),
          apiRequest(`/api/shuttle/waves?service_date=${encodeURIComponent(serviceDate)}`),
          apiRequest(`/api/shuttle/live-positions?service_date=${encodeURIComponent(serviceDate)}`).catch(() => ({ buses: [] })),
          apiRequest(`/api/shuttle/my-bus-tracking?service_date=${encodeURIComponent(serviceDate)}`).catch(() => ({ tracked_orders: [] })),
          apiRequest(`/api/shuttle/late-requests?service_date=${encodeURIComponent(serviceDate)}`).catch(() => ({ requests: [] })),
        ]);
        setStops(catRes.stops || []);
        setBuses(catRes.buses || []);
        setWaves(waveRes.waves || []);
        setLiveBuses(liveRes.buses || []);
        setLateRequests(lateRes.requests || []);
        const nextTracked: any[] = trackRes.tracked_orders || [];
        setTrackedOrders(nextTracked);
        if (nextTracked.length > 0) {
          setTrackedOrderId((prev) => {
            if (prev && nextTracked.some((x) => Number(x.order_id) === Number(prev))) return prev;
            const preferred =
              nextTracked.find((x) => x.assigned_run?.trip_status === 'IN_PROGRESS') ||
              nextTracked.find((x) => Boolean(x.assigned_run)) ||
              nextTracked[0];
            return Number(preferred.order_id);
          });
        } else {
          setTrackedOrderId(null);
        }
      } catch (err: any) {
        if (!silent) {
          setBanner({ type: 'danger', text: err?.message || 'Unable to load Shuttle Bus data.' });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [serviceDate]
  );

  const hasAssignedBooking = useMemo(() => trackedOrders.some((x) => Boolean(x.assigned_run)), [trackedOrders]);
  const sseDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    loadShuttleData(false);
    // Use SSE live pushes for instant bus GPS/status updates + slow 30s safety fallback poll
    const fallbackMs = activeTab === 'TICKET_BOARD' || hasAssignedBooking ? 30_000 : 45_000;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadShuttleData(true);
    }, fallbackMs);
    const onShuttleEvent = () => {
      if (sseDebounceRef.current !== null) return;
      sseDebounceRef.current = window.setTimeout(() => {
        sseDebounceRef.current = null;
        loadShuttleData(true);
      }, 500);
    };
    window.addEventListener('gf:shuttle-event', onShuttleEvent);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('gf:shuttle-event', onShuttleEvent);
      if (sseDebounceRef.current !== null) {
        window.clearTimeout(sseDebounceRef.current);
        sseDebounceRef.current = null;
      }
    };
  }, [loadShuttleData, activeTab, hasAssignedBooking]);

  // Live 150m GPS proximity checker: unlocks 1-Tap Express Board & GPS-Gated QR Upload when passenger is beside/inside their assigned bus
  const refreshProximityStatus = useCallback(async () => {
    if (!myCoords || !Number.isFinite(myCoords.lat) || !Number.isFinite(myCoords.lon)) {
      setProximityByOrderId({});
      return;
    }
    try {
      const res = await apiRequest(
        `/api/shuttle/passenger/proximity-status?lat=${encodeURIComponent(String(myCoords.lat))}&lon=${encodeURIComponent(
          String(myCoords.lon)
        )}&service_date=${encodeURIComponent(serviceDate)}`
      );
      const map: Record<number, any> = {};
      for (const item of Array.isArray(res?.items) ? res.items : []) {
        map[Number(item.order_id)] = item;
      }
      setProximityByOrderId(map);
    } catch {
      // keep previous state silently
    }
  }, [myCoords, serviceDate]);

  useEffect(() => {
    if (activeTab !== 'TICKET_BOARD' || !myCoords) return;
    refreshProximityStatus();
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      refreshProximityStatus();
    }, 10_000);
    return () => window.clearInterval(id);
  }, [activeTab, myCoords, refreshProximityStatus, liveBuses]);

  const handlePassengerScanRouteQr = useCallback(
    async (rawCode: string, orderId: number | null = null, method: 'QR_CAMERA' | 'QR_UPLOAD' = 'QR_CAMERA') => {
      if (!rawCode.trim()) return;
      setRouteScanBusy(true);
      setRouteScanError('');
      try {
        const res = await apiRequest('/api/shuttle/passenger/scan-route-qr', {
          method: 'POST',
          body: JSON.stringify({
            route_qr_code: rawCode.trim(),
            service_date: serviceDate,
            boarding_method: method,
            ...(orderId ? { order_id: orderId } : {}),
            ...(myCoords && Number.isFinite(myCoords.lat) && Number.isFinite(myCoords.lon)
              ? { passenger_lat: myCoords.lat, passenger_lon: myCoords.lon }
              : {}),
          }),
        });
        setRouteScanOpen(false);
        setRouteScanOrderId(null);
        setRouteScanManualCode('');
        setBanner({
          type: 'success',
          text: res.alreadyBoarded
            ? `${t('Already Boarded')} • ${res.route?.name || res.corridor?.name || ''}`
            : `${t('Boarding Confirmed')} (${method === 'QR_UPLOAD' ? t('QR Upload') : t('QR Scan')}) • ${res.route?.name || res.corridor?.name || ''}${res.order?.assigned_bus_code ? ` (${res.order.assigned_bus_code})` : ''}`,
        });
        await loadShuttleData(true);
        await refreshProximityStatus();
      } catch (err: any) {
        const msg = err?.message || t('Unable to verify Route QR code.');
        setRouteScanError(msg);
        setBanner({ type: 'danger', text: msg });
      } finally {
        setRouteScanBusy(false);
      }
    },
    [serviceDate, myCoords, loadShuttleData, refreshProximityStatus, t]
  );

  const handleProximityExpressBoard = useCallback(
    async (orderId: number) => {
      if (!myCoords || !Number.isFinite(myCoords.lat) || !Number.isFinite(myCoords.lon)) {
        setBanner({ type: 'danger', text: t('Enable live GPS first to use 1-Tap Proximity Boarding.') });
        return;
      }
      setProximityBusyOrderId(orderId);
      setBanner(null);
      try {
        const res = await apiRequest('/api/shuttle/passenger/proximity-board', {
          method: 'POST',
          body: JSON.stringify({
            order_id: orderId,
            service_date: serviceDate,
            passenger_lat: myCoords.lat,
            passenger_lon: myCoords.lon,
          }),
        });
        setBanner({
          type: 'success',
          text: res.alreadyBoarded
            ? t('Already Boarded')
            : `${t('Express Boarding Confirmed')} • ${res.order?.assigned_bus_code || t('Shuttle Bus')}${res.boarding_distance_m != null ? ` (${res.boarding_distance_m}m)` : ''}`,
        });
        await loadShuttleData(true);
        await refreshProximityStatus();
      } catch (err: any) {
        setBanner({ type: 'danger', text: err?.message || t('Unable to complete proximity boarding.') });
      } finally {
        setProximityBusyOrderId(null);
      }
    },
    [myCoords, serviceDate, loadShuttleData, refreshProximityStatus, t]
  );

  const handleDirectQrUploadFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      const targetOrderId = directQrUploadTargetOrderRef.current;
      if (!file || !targetOrderId) return;

      setUploadingQrOrderId(targetOrderId);
      setBanner(null);
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image load error'));
          el.src = objectUrl;
        });
        const decoded = await decodeQrFromImageSource(img);
        if (!decoded) {
          setBanner({ type: 'danger', text: t('No valid system QR code detected in the uploaded image.') });
          return;
        }
        await handlePassengerScanRouteQr(decoded, targetOrderId, 'QR_UPLOAD');
      } catch {
        setBanner({ type: 'danger', text: t('Could not read uploaded QR image. Please try again.') });
      } finally {
        URL.revokeObjectURL(objectUrl);
        setUploadingQrOrderId(null);
      }
    },
    [handlePassengerScanRouteQr, t]
  );

  const activeTrackedOrder = useMemo(
    () => trackedOrders.find((x) => Number(x.order_id) === Number(trackedOrderId)) || trackedOrders[0] || null,
    [trackedOrders, trackedOrderId]
  );

  const handleTrackBookedBus = useCallback(
    (orderId: number, waveId: number, busId: number | null, expandMap = false) => {
      setTrackedOrderId(orderId);
      setBoardWaveId(waveId);
      setFocusedBusId(busId);
      setActiveTab('TICKET_BOARD');
      if (expandMap) setMapExpanded(true);
    },
    []
  );

  // Keep wave selections sensible when waves load or direction flips
  const matchingDirectionWaves = useMemo(
    () => waves.filter((w) => w.direction === orderDirection),
    [waves, orderDirection]
  );

  useEffect(() => {
    if (matchingDirectionWaves.length === 0) {
      setSelectedWaveId(null);
      return;
    }
    const isSelectable = (w: any) => isPrivileged || !w.is_past_cutoff;
    const currentObj = matchingDirectionWaves.find((w) => Number(w.id) === Number(selectedWaveId));
    if (!currentObj || !isSelectable(currentObj)) {
      const openWaves = matchingDirectionWaves.filter(isSelectable);
      if (openWaves.length === 0) {
        setSelectedWaveId(null);
        return;
      }
      const preferred =
        orderDirection === 'OUTBOUND'
          ? openWaves.find((w) => w.departure_time === '16:35') || openWaves[0]
          : openWaves[0];
      setSelectedWaveId(Number(preferred.id));
    }
  }, [matchingDirectionWaves, selectedWaveId, orderDirection, isPrivileged]);

  useEffect(() => {
    if (waves.length > 0 && !waves.some((w) => Number(w.id) === Number(boardWaveId))) {
      const preferred = waves.find((w) => w.departure_time === '16:35') || waves[0];
      setBoardWaveId(Number(preferred.id));
    }
  }, [waves, boardWaveId]);

  // Keep Hub locked correctly for OUTBOUND / INBOUND (prefer remembered usual stop if available)
  useEffect(() => {
    if (!hubStop || nonHubStops.length === 0) return;
    const hubStr = String(hubStop.id);
    const defaultStopStr =
      usualStopId && nonHubStops.some((s) => String(s.id) === usualStopId)
        ? usualStopId
        : String(nonHubStops[0].id);
    if (orderDirection === 'OUTBOUND') {
      setPickupStopId(hubStr);
      if (!dropoffStopId || dropoffStopId === hubStr) {
        setDropoffStopId(defaultStopStr);
      }
    } else {
      setDropoffStopId(hubStr);
      if (!pickupStopId || pickupStopId === hubStr) {
        setPickupStopId(defaultStopStr);
      }
    }
  }, [hubStop, nonHubStops, orderDirection, usualStopId]);

  const selectedWave = useMemo(
    () => waves.find((w) => Number(w.id) === Number(selectedWaveId)) || null,
    [waves, selectedWaveId]
  );

  const existingOrderForWave = useMemo(
    () => (selectedWave?.my_orders && selectedWave.my_orders[0]) || null,
    [selectedWave]
  );

  // Sync existing order details into form when switching to a wave the user already booked
  useEffect(() => {
    if (!existingOrderForWave) return;
    setPickupStopId(String(existingOrderForWave.pickup_stop_id));
    setDropoffStopId(String(existingOrderForWave.dropoff_stop_id));
    setOrderNotes(existingOrderForWave.notes || '');
  }, [existingOrderForWave?.id]);

  // Fetch main-road preview geometry whenever Order tab stops change
  useEffect(() => {
    if (activeTab !== 'ORDER' || !hubStop) return;
    const targetId = orderDirection === 'OUTBOUND' ? Number(dropoffStopId) : Number(pickupStopId);
    if (!targetId || targetId === Number(hubStop.id)) {
      setPreviewGeometry(null);
      return;
    }
    let cancelled = false;
    apiRequest(
      `/api/shuttle/route-geometry?stopIds=${hubStop.id},${targetId}&direction=${encodeURIComponent(orderDirection)}`
    )
      .then((res) => {
        if (!cancelled && Array.isArray(res?.geometry)) {
          setPreviewGeometry(res.geometry);
        }
      })
      .catch(() => {
        if (!cancelled) setPreviewGeometry(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, hubStop, orderDirection, pickupStopId, dropoffStopId]);

  const runCheckDestination = async (
    overrideStopId?: string,
    overrideQuery?: string,
    overrideCoords?: { lat: number; lon: number } | null
  ) => {
    const sid = overrideStopId !== undefined ? overrideStopId : checkStopId;
    const q = (overrideQuery !== undefined ? overrideQuery : checkQuery).trim();
    if (!sid && !q && !overrideCoords) {
      setBanner({ type: 'info', text: t('Ketik nama daerah rumah / tujuan Anda atau pilih titik jalan utama terlebih dahulu.') });
      return;
    }
    setCheckingRoute(true);
    setBanner(null);
    try {
      const qs = new URLSearchParams({
        service_date: serviceDate,
        direction: checkDirection,
      });
      if (sid) qs.set('stop_id', sid);
      if (q) qs.set('q', q);
      if (overrideCoords && Number.isFinite(overrideCoords.lat) && Number.isFinite(overrideCoords.lon)) {
        qs.set('lat', String(overrideCoords.lat));
        qs.set('lon', String(overrideCoords.lon));
      }
      const res = await apiRequest(`/api/shuttle/check-destination?${qs.toString()}`);
      setCheckResult(res);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Unable to check route match.' });
    } finally {
      setCheckingRoute(false);
    }
  };

  const applyStopToOrder = (stopIdValue: number, dir: ShuttleDirection) => {
    const stStr = String(stopIdValue);
    setOrderDirection(dir);
    if (dir === 'OUTBOUND') {
      setDropoffStopId(stStr);
    } else {
      setPickupStopId(stStr);
    }
    setActiveTab('ORDER');
  };

  const saveUsualStop = (stopIdStr: string) => {
    if (!stopIdStr) return;
    setUsualStopId(stopIdStr);
    try {
      localStorage.setItem(USUAL_STOP_STORAGE_KEY, stopIdStr);
    } catch {}
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedWave || !pickupStopId || !dropoffStopId) return;
    setSubmittingOrder(true);
    setBanner(null);
    const chosenNonHub = orderDirection === 'OUTBOUND' ? dropoffStopId : pickupStopId;
    try {
      if (orderBookingMode === 'WORKWEEK') {
        const dates: string[] = [];
        const d = new Date(`${serviceDate}T12:00:00+07:00`);
        while (dates.length < 5 && !Number.isNaN(d.getTime())) {
          const dow = d.getUTCDay();
          if (dow !== 0 && dow !== 6) dates.push(d.toISOString().slice(0, 10));
          d.setUTCDate(d.getUTCDate() + 1);
        }
        const res = await apiRequest('/api/shuttle/orders/recurring', {
          method: 'POST',
          body: JSON.stringify({
            service_dates: dates,
            departure_time: selectedWave.departure_time,
            direction: orderDirection,
            pickup_stop_id: Number(pickupStopId),
            dropoff_stop_id: Number(dropoffStopId),
            notes: orderNotes.trim() || undefined,
          }),
        });
        saveUsualStop(chosenNonHub);
        setBanner({
          type: 'success',
          text: `${t('Workweek shuttle booking saved')}: ${res.booked?.length || 0} ${t('days booked')}${res.skipped?.length ? `, ${res.skipped.length} ${t('skipped')}` : ''}.`,
        });
        await loadShuttleData(true);
        setActiveTab('TICKET_BOARD');
      } else {
        const res = await apiRequest('/api/shuttle/orders', {
          method: 'POST',
          body: JSON.stringify({
            wave_id: Number(selectedWave.id),
            service_date: serviceDate,
            departure_time: selectedWave.departure_time,
            direction: orderDirection,
            pickup_stop_id: Number(pickupStopId),
            dropoff_stop_id: Number(dropoffStopId),
            passenger_count: 1,
            notes: orderNotes.trim() || undefined,
            replace_existing: Boolean(existingOrderForWave),
          }),
        });
        saveUsualStop(chosenNonHub);
        setBanner({
          type: res.waitlisted ? 'info' : 'success',
          text: res.waitlisted
            ? `${t('WAITLISTED')}${res.order?.waitlist_position ? ` #${res.order.waitlist_position}` : ''} — ${t('Bus is currently full; you will be auto-confirmed if a seat opens.')}`
            : existingOrderForWave
            ? `${t('Shuttle order updated')} (${res.order?.assigned_bus_code || t('Awaiting PIC Draft')})`
            : `${t('Shuttle seat reserved')}! ${res.order?.assigned_bus_code ? `Bus ${res.order.assigned_bus_code}` : t('Queued for PIC auto-draft')}`,
        });
        await loadShuttleData(true);
        setActiveTab('TICKET_BOARD');
      }
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Failed to submit shuttle order.' });
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleSubmitLateRequest = async () => {
    const targetWaveId = Number(lateReqWaveId);
    if (!targetWaveId || !pickupStopId || !dropoffStopId || lateReqReason.trim().length < 4) {
      setBanner({ type: 'danger', text: t('Please select a wave and enter a brief emergency production reason.') });
      return;
    }
    setLateReqBusy(true);
    try {
      await apiRequest('/api/shuttle/late-requests', {
        method: 'POST',
        body: JSON.stringify({
          wave_id: targetWaveId,
          pickup_stop_id: Number(pickupStopId),
          dropoff_stop_id: Number(dropoffStopId),
          reason: lateReqReason.trim(),
        }),
      });
      setLateReqOpen(false);
      setLateReqReason('');
      setBanner({
        type: 'success',
        text: t('Emergency late-booking request sent to Admin / Fleet Manager for approval.'),
      });
      await loadShuttleData(true);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || t('Failed to submit emergency late-booking request.') });
    } finally {
      setLateReqBusy(false);
    }
  };

  const handleCancelOrder = async (orderId: number) => {
    try {
      await apiRequest(`/api/shuttle/orders/${orderId}`, { method: 'DELETE' });
      setBanner({ type: 'info', text: t('Shuttle order cancelled.') });
      await loadShuttleData(true);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Failed to cancel shuttle order.' });
    }
  };

  const allMyOrders = useMemo(() => {
    const items: Array<{ order: any; wave: any }> = [];
    for (const w of waves) {
      for (const o of w.my_orders || []) {
        items.push({ order: o, wave: w });
      }
    }
    return items;
  }, [waves]);

  const boardWave = useMemo(
    () => waves.find((w) => Number(w.id) === Number(boardWaveId)) || waves[0] || null,
    [waves, boardWaveId]
  );

  const handleOpenBoardPdf = async (waveId: number) => {
    try {
      const tok = getStoredToken();
      const resp = await fetch(`/api/shuttle/waves/${waveId}/board-pdf?format=html`, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : {},
      });
      if (!resp.ok) throw new Error('Unable to load schedule board');
      const html = await resp.text();
      openPrintableHtmlDocument(html, {
        title: `JADWAL KEBERANGKATAN BUS (${serviceDate})`,
        pdfUrl: `/api/shuttle/waves/${waveId}/board-pdf?format=pdf`,
        pdfFilename: `jadwal_keberangkatan_bus_${serviceDate}.pdf`,
      });
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Failed to open schedule board PDF.' });
    }
  };

  // Build ShuttleMapOverlay for MapView based on current tab
  const shuttleOverlay = useMemo<ShuttleMapOverlay>(() => {
    const busPins: ShuttleBusMapPin[] = liveBuses
      .filter((b) => b.last_lat != null && b.last_lon != null)
      .filter((b) => focusedBusId === null || Number(b.id) === Number(focusedBusId))
      .map((b) => ({
        id: Number(b.id),
        busCode: String(b.bus_code),
        routeLabel: b.active_route_label || b.default_route_label,
        driverName: b.driver_name || null,
        lat: Number(b.last_lat),
        lon: Number(b.last_lon),
        isOnline: Number(b.is_online) === 1,
        tripStatus: b.active_trip_status || 'IDLE',
        lastGpsAt: b.last_gps_at || null,
      }));

    if (activeTab === 'CHECK_ROUTE' && checkResult) {
      const primaryRecStop = checkResult.recommendedBus?.stop || checkResult.matchedStops?.[0] || null;
      const highlightIds = new Set<number>(
        primaryRecStop ? [Number(primaryRecStop.id)] : (checkResult.matchedStops || []).map((s: any) => Number(s.id))
      );
      const previewStops: any[] = checkResult.previewStops || [];
      const stopPins: ShuttleStopMapPin[] = [
        ...(hubStop
          ? [
              {
                id: hubStop.id,
                name: hubStop.name,
                shortLabel: hubStop.short_label,
                roadName: hubStop.road_name,
                roadType: hubStop.road_type,
                lat: Number(hubStop.latitude),
                lon: Number(hubStop.longitude),
                isHub: true,
              },
            ]
          : []),
        ...previewStops.map((s: any, idx: number) => ({
          id: s.id,
          name: s.name,
          shortLabel: s.short_label,
          roadName: s.road_name,
          roadType: s.road_type,
          lat: Number(s.latitude),
          lon: Number(s.longitude),
          isHighlighted: highlightIds.has(Number(s.id)),
          sequenceOrder: idx + 1,
        })),
      ];
      const resolved = checkResult.resolvedDestination;
      const showTargetPin =
        resolved &&
        resolved.source !== 'DIRECT_STOP' &&
        Number.isFinite(Number(resolved.lat)) &&
        Number.isFinite(Number(resolved.lon));

      return {
        stops: stopPins,
        buses: busPins,
        routeGeometry: checkResult.previewGeometry || null,
        targetPin: showTargetPin
          ? {
              name: resolved.name,
              address: resolved.address,
              lat: Number(resolved.lat),
              lon: Number(resolved.lon),
              connectTo: primaryRecStop
                ? { lat: Number(primaryRecStop.latitude), lon: Number(primaryRecStop.longitude) }
                : null,
            }
          : null,
        fitKey: `check-${checkDirection}-${Array.from(highlightIds).join(',')}-${resolved?.name || ''}-${previewStops.length}`,
      };
    }

    if (activeTab === 'TICKET_BOARD') {
      const trackedRun = activeTrackedOrder?.assigned_run || null;
      const trackedGps = activeTrackedOrder?.live_gps || null;
      const focusOrder = allMyOrders.find((x) => Number(x.order.id) === Number(trackedOrderId))?.order || allMyOrders[0]?.order;
      const focusRun =
        (trackedRun && (!focusedBusId || Number(trackedRun.bus_id) === Number(focusedBusId)) ? trackedRun : null) ||
        boardWave?.runs?.find((r: any) => Number(r.bus_id) === Number(focusedBusId)) ||
        boardWave?.runs?.find((r: any) => Number(r.id) === Number(focusOrder?.assigned_run_id)) ||
        boardWave?.runs?.[0] ||
        null;

      const reachedIds = new Set<number>((focusRun?.reached_stop_ids || []).map(Number));
      const runStopIds: number[] = (focusRun?.ordered_stops || []).map((s: any) => Number(s.id)).length > 0
        ? (focusRun.ordered_stops || []).map((s: any) => Number(s.id))
        : (focusRun?.stop_ids || []).map(Number);

      const stopPins: ShuttleStopMapPin[] = [];
      if (hubStop) {
        stopPins.push({
          id: hubStop.id,
          name: hubStop.name,
          shortLabel: hubStop.short_label,
          roadName: hubStop.road_name,
          roadType: hubStop.road_type,
          lat: Number(hubStop.latitude),
          lon: Number(hubStop.longitude),
          isHub: true,
          isReached: reachedIds.has(Number(hubStop.id)),
        });
      }
      runStopIds.forEach((sid, idx) => {
        const s = stops.find((st) => Number(st.id) === Number(sid));
        if (!s || Number(s.is_hub) === 1) return;
        stopPins.push({
          id: s.id,
          name: s.name,
          shortLabel: s.short_label,
          roadName: s.road_name,
          roadType: s.road_type,
          lat: Number(s.latitude),
          lon: Number(s.longitude),
          isHub: false,
          isReached: reachedIds.has(Number(s.id)),
          isHighlighted:
            Boolean(focusOrder && (Number(focusOrder.dropoff_stop_id) === Number(s.id) || Number(focusOrder.pickup_stop_id) === Number(s.id))) ||
            Boolean(activeTrackedOrder?.target_stop && Number(activeTrackedOrder.target_stop.id) === Number(s.id)),
          sequenceOrder: idx + 1,
        });
      });

      // Ensure the tracked booked bus pin always appears if it has GPS coordinates
      const mergedBusPins = [...busPins];
      if (
        trackedRun?.bus_id &&
        trackedGps?.lat != null &&
        trackedGps?.lon != null &&
        (focusedBusId === null || Number(focusedBusId) === Number(trackedRun.bus_id)) &&
        !mergedBusPins.some((p) => Number(p.id) === Number(trackedRun.bus_id))
      ) {
        mergedBusPins.push({
          id: Number(trackedRun.bus_id),
          busCode: String(trackedRun.bus_code),
          routeLabel: trackedRun.route_label,
          driverName: trackedRun.driver_name || null,
          lat: Number(trackedGps.lat),
          lon: Number(trackedGps.lon),
          isOnline: Number(trackedGps.is_online) === 1,
          tripStatus: trackedRun.trip_status || 'SCHEDULED',
          lastGpsAt: trackedGps.last_gps_at || null,
        });
      }

      return {
        stops: stopPins,
        buses: mergedBusPins,
        routeGeometry: focusRun?.geometry || null,
        fitKey: `board-${boardWave?.id || 0}-${focusRun?.id || 0}-${focusedBusId || 0}-${trackedOrderId || 0}`,
      };
    }

    // ORDER tab: show hub + selected main-road stop + main-road preview path
    const targetStopId = orderDirection === 'OUTBOUND' ? Number(dropoffStopId) : Number(pickupStopId);
    const targetStop = stops.find((s) => Number(s.id) === targetIdOrFallback(targetStopId));
    const stopPins: ShuttleStopMapPin[] = [];
    if (hubStop) {
      stopPins.push({
        id: hubStop.id,
        name: hubStop.name,
        shortLabel: hubStop.short_label,
        roadName: hubStop.road_name,
        roadType: hubStop.road_type,
        lat: Number(hubStop.latitude),
        lon: Number(hubStop.longitude),
        isHub: true,
      });
    }
    if (targetStop && Number(targetStop.id) !== Number(hubStop?.id)) {
      stopPins.push({
        id: targetStop.id,
        name: targetStop.name,
        shortLabel: targetStop.short_label,
        roadName: targetStop.road_name,
        roadType: targetStop.road_type,
        lat: Number(targetStop.latitude),
        lon: Number(targetStop.longitude),
        isHighlighted: true,
        sequenceOrder: 1,
      });
    }
    return {
      stops: stopPins,
      buses: busPins,
      routeGeometry: previewGeometry,
      fitKey: `order-${orderDirection}-${targetStop?.id || 0}|g:${previewGeometry && previewGeometry.length >= 2 ? 1 : 0}`,
    };
  }, [
    activeTab,
    liveBuses,
    focusedBusId,
    checkResult,
    checkDirection,
    hubStop,
    allMyOrders,
    activeTrackedOrder,
    trackedOrderId,
    boardWave,
    stops,
    orderDirection,
    pickupStopId,
    dropoffStopId,
    previewGeometry,
  ]);

  function targetIdOrFallback(id: number): number {
    return Number.isFinite(id) ? id : 0;
  }

  return (
    <div id="shuttle-bus-employee-view" style={{ display: 'flex', flexDirection: 'column', gap: '12px', paddingBottom: '20px' }}>
      {/* Top Bar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          {onBack && (
            <button
              type="button"
              id="shuttle-back-home-btn"
              className="gf-btn gf-btn-secondary gf-btn-sm pressable"
              style={{ minHeight: '36px', padding: '0 10px' }}
              onClick={onBack}
            >
              <ArrowLeft size={16} />
            </button>
          )}
          <div style={{ minWidth: 0 }}>
            <h1 className="type-title" style={{ fontSize: '18px', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Bus size={18} color="#0072de" />
              <span>{t('Shuttle Bus')} SEIN-P</span>
            </h1>
            <p className="type-caption" style={{ margin: '2px 0 0' }}>
              {t('Main-road & toll-exit pick-up / drop-off only')}
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <input
            id="shuttle-service-date-input"
            type="date"
            className="gf-input"
            style={{ height: '34px', padding: '4px 10px', fontSize: '12.5px', width: 'auto' }}
            value={serviceDate}
            onChange={(e) => setServiceDate(e.target.value || getTodayWibDate())}
          />
          {isPrivileged && onOpenAdminShuttle && (
            <button
              id="shuttle-open-pic-console-btn"
              type="button"
              className="gf-btn gf-btn-primary gf-btn-sm pressable"
              style={{ minHeight: '34px', fontSize: '12px' }}
              onClick={onOpenAdminShuttle}
            >
              <Route size={14} /> {t('PIC Shuttle Console')}
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div
          style={{
            padding: '9px 12px',
            borderRadius: '10px',
            fontSize: '12.5px',
            fontWeight: 700,
            background: banner.type === 'danger' ? '#fee2e2' : banner.type === 'success' ? '#ebf5ff' : '#f1f5f9',
            color: banner.type === 'danger' ? '#b91c1c' : '#005bb5',
            border: `1px solid ${banner.type === 'danger' ? '#fecaca' : '#bfdbfe'}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            style={{ border: 'none', background: 'transparent', fontWeight: 800, cursor: 'pointer', color: 'inherit' }}
          >
            OK
          </button>
        </div>
      )}

      {/* Map Stage showing approved main-road route, stops & live GPS buses (Expandable to Fullscreen) */}
      <div
        id="shuttle-passenger-map-canvas"
        className={`gf-map-expandable-wrap ${mapExpanded ? 'is-expanded' : ''}`}
        style={{
          height: mapExpanded ? '100dvh' : '280px',
          borderRadius: mapExpanded ? 0 : '14px',
          overflow: 'hidden',
          border: mapExpanded ? 'none' : '1px solid var(--color-border)',
          position: mapExpanded ? 'fixed' : 'relative',
        }}
      >
        <MapView
          origin=""
          destination=""
          showRoute={false}
          pinMode={false}
          myCoords={myCoords}
          locatingUser={locatingUser}
          onLocateMe={onLocateMe}
          shuttleOverlay={shuttleOverlay}
          isExpanded={mapExpanded}
          onToggleExpand={() => setMapExpanded((v) => !v)}
          showExpandPill
        />
        {liveBuses.some((b) => Number(b.is_online) === 1 && b.last_lat != null) && (
          <div
            style={{
              position: 'absolute',
              left: '12px',
              bottom: mapExpanded ? '74px' : '64px',
              zIndex: 420,
              background: 'rgba(15, 23, 42, 0.9)',
              color: '#ffffff',
              padding: '4px 10px',
              borderRadius: '9999px',
              fontSize: '11px',
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
            }}
          >
            <Bus size={12} color="#93c5fd" />
            <span>
              {liveBuses.filter((b) => Number(b.is_online) === 1 && b.last_lat != null).length} {t('Live Bus GPS')}
            </span>
          </div>
        )}
      </div>

      {/* 3 Main Feature Tabs */}
      <div
        role="tablist"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: '4px',
          padding: '4px',
          borderRadius: '12px',
          background: 'var(--color-bg-subtle)',
          border: '1px solid var(--color-border)',
        }}
      >
        {[
          { id: 'CHECK_ROUTE' as const, label: t('Check Route'), icon: <Search size={14} />, elId: 'shuttle-tab-check' },
          { id: 'ORDER' as const, label: t('Order Seat'), icon: <MapPin size={14} />, elId: 'shuttle-tab-order' },
          {
            id: 'TICKET_BOARD' as const,
            label: `${t('Ticket & Board')}${allMyOrders.length ? ` (${allMyOrders.length})` : ''}`,
            icon: <Ticket size={14} />,
            elId: 'shuttle-tab-board',
          },
        ].map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={tab.elId}
              type="button"
              role="tab"
              aria-selected={active}
              className="pressable"
              onClick={() => setActiveTab(tab.id)}
              style={{
                border: 'none',
                borderRadius: '9px',
                padding: '8px 6px',
                fontSize: '12px',
                fontWeight: active ? 800 : 600,
                background: active ? '#0072de' : 'transparent',
                color: active ? '#ffffff' : 'var(--color-text-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '5px',
                cursor: 'pointer',
              }}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="gf-card-flat" style={{ padding: '18px', textAlign: 'center', fontSize: '13px' }}>
          {t('Loading Shuttle Bus corridors and schedules...')}
        </div>
      ) : activeTab === 'CHECK_ROUTE' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <h2 className="type-title" style={{ fontSize: '15px', margin: 0 }}>{t('Cek Daerah Rumah / Tujuan & Saran Jurusan Bus')}</h2>
              <p className="type-caption" style={{ margin: '3px 0 0' }}>
                {t('Ketik perumahan, kelurahan, atau landmark tujuan Anda. Aplikasi otomatis mengecek apakah jalur bus melewatinya dan menyarankan bus jurusan terdekat.')}
              </p>
            </div>

            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {(['INBOUND', 'OUTBOUND'] as ShuttleDirection[]).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  className={`gf-chip pressable ${checkDirection === dir ? 'is-active' : ''}`}
                  onClick={() => setCheckDirection(dir)}
                >
                  {dir === 'INBOUND' ? t('Berangkat') : t('Pulang')}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <input
                id="shuttle-check-query-input"
                type="text"
                className="gf-input"
                style={{ flex: '1 1 190px' }}
                placeholder={t('Ketik tujuan, cth: Grand Wisata, Summarecon Bekasi, Galaxy, Depsos...')}
                value={checkQuery}
                onChange={(e) => {
                  setCheckQuery(e.target.value);
                  if (checkStopId) setCheckStopId('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    runCheckDestination();
                  }
                }}
              />
              <button
                id="shuttle-check-submit-btn"
                type="button"
                className="gf-btn gf-btn-primary gf-btn-sm pressable"
                disabled={checkingRoute}
                onClick={() => runCheckDestination()}
              >
                <Search size={14} /> {checkingRoute ? t('Checking...') : t('Cek Jurusan')}
              </button>
              {myCoords && (
                <button
                  id="shuttle-check-gps-btn"
                  type="button"
                  className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                  disabled={checkingRoute}
                  onClick={() => {
                    const myLocLabel = t('My Location');
                    setCheckStopId('');
                    setCheckQuery(myLocLabel);
                    runCheckDestination('', myLocLabel, { lat: myCoords.lat, lon: myCoords.lon });
                  }}
                >
                  <LocateFixed size={14} /> {t('Lokasi Saya')}
                </button>
              )}
            </div>

            <div>
              <label className="type-caption" style={{ display: 'block', fontWeight: 700, marginBottom: '4px' }}>
                {t('Atau pilih langsung titik jemput / drop-off jalan utama untuk cek rute')}
              </label>
              <select
                id="shuttle-check-stop-select"
                className="gf-select"
                value={checkStopId}
                onChange={(e) => {
                  const val = e.target.value;
                  setCheckStopId(val);
                  if (val) runCheckDestination(val, '');
                }}
              >
                <option value="">-- {t('Select approved main-road stop')} --</option>
                {stopsByCorridor.map((g) => (
                  <optgroup key={g.code} label={g.name}>
                    {g.stops.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} — {s.road_name} ({s.road_type === 'TOLL_EXIT' ? t('Toll Exit') : t('Main Road')})
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            {checkResult && (
              <div
                id="shuttle-check-result-card"
                style={{
                  borderRadius: '12px',
                  padding: '12px',
                  background: checkResult.passes ? '#ebf5ff' : '#fef3c7',
                  border: `1.5px solid ${checkResult.passes ? '#93c5fd' : '#fcd34d'}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                {/* Coverage Verdict Header */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 800, fontSize: '14px', color: checkResult.passes ? '#005bb5' : '#92400e' }}>
                    {checkResult.passes ? <CheckCircle2 size={17} /> : <XCircle size={17} />}
                    <span>
                      {checkResult.coverageStatus === 'DIRECT_STOP'
                        ? t('Dilalui Langsung oleh Bus Shuttle!')
                        : checkResult.coverageStatus === 'PASSED_NEARBY'
                        ? t('Daerah Anda Dekat Jalur Bus Shuttle!')
                        : checkResult.coverageStatus === 'NEAREST_MAIN_ROAD'
                        ? t('Bus Tidak Masuk Jalan Kecil — Disarankan Titik Jalan Utama Terdekat')
                        : checkResult.coverageStatus === 'OUT_OF_RANGE'
                        ? t('Di Luar Jangkauan Langsung Jalur Bus (>15 km)')
                        : t('Lokasi belum ditemukan — coba ketik nama kecamatan/perumahan di Bekasi, Cikarang, Karawang, atau Jakarta.')}
                    </span>
                  </div>
                </div>

                {checkResult.resolvedDestination && checkResult.resolvedDestination.source !== 'DIRECT_STOP' && (
                  <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', background: 'var(--color-bg-card)', padding: '7px 10px', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                    <strong>{t('Lokasi Terdeteksi')}:</strong> {checkResult.resolvedDestination.name}
                    {checkResult.resolvedDestination.address ? ` — ${checkResult.resolvedDestination.address}` : ''}
                  </div>
                )}

                {/* Primary Automatic Bus Recommendation Card */}
                {checkResult.recommendedBus && (
                  <div
                    id="shuttle-recommended-bus-card"
                    style={{
                      background: 'var(--color-bg-card)',
                      borderRadius: '10px',
                      padding: '11px 12px',
                      border: '2px solid #0072de',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <div>
                        <div style={{ fontSize: '11px', fontWeight: 800, color: '#0072de', textTransform: 'uppercase' }}>
                          {checkResult.passes ? t('Saran Bus untuk Anda Pesan') : t('Titik Shuttle Terdekat (Alternatif)')}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '3px', flexWrap: 'wrap' }}>
                          <span style={{ background: '#0072de', color: '#ffffff', fontWeight: 900, fontSize: '12px', padding: '2px 8px', borderRadius: '6px' }}>
                            {checkResult.recommendedBus.busCode}
                          </span>
                          <span style={{ fontWeight: 900, fontSize: '14px', color: 'var(--color-text-primary)' }}>
                            {checkResult.recommendedBus.routeLabel}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        id="shuttle-check-order-this-btn"
                        className="gf-btn gf-btn-primary gf-btn-sm pressable"
                        onClick={() => applyStopToOrder(Number(checkResult.recommendedBus.stop.id), checkDirection)}
                      >
                        {t('Pesan 1 Kursi Bus Ini')}
                      </button>
                    </div>

                    <div style={{ fontSize: '12.5px', color: 'var(--color-text-primary)' }}>
                      <strong>
                        {checkDirection === 'OUTBOUND' ? t('Titik Turun Disarankan') : t('Titik Jemput Disarankan')}:
                      </strong>{' '}
                      {checkResult.recommendedBus.stop.name}
                    </div>
                    <div style={{ fontSize: '11.5px', color: 'var(--color-text-secondary)' }}>
                      {checkResult.recommendedBus.stop.road_name} •{' '}
                      {checkResult.recommendedBus.distanceKm > 0
                        ? t(`~${checkResult.recommendedBus.distanceKm} km from your destination`)
                        : t('Tepat di titik jalan utama')}{' '}
                      • ~{checkResult.recommendedBus.estimatedMinutes} {t('min from SEIN-P')}
                    </div>

                    {/* Full ordered stop sequence passed by this bus */}
                    {Array.isArray(checkResult.recommendedBus.corridorStops) && checkResult.recommendedBus.corridorStops.length > 0 && (
                      <div style={{ paddingTop: '6px', borderTop: '1px solid var(--color-border)' }}>
                        <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--color-text-secondary)', marginBottom: '4px' }}>
                          {t('Titik Jemput / Turun yang Dilalui Jurusan Ini')}:
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
                          {checkResult.recommendedBus.corridorStops.map((st: any, idx: number) => {
                            const isTarget = Number(st.id) === Number(checkResult.recommendedBus.stop.id);
                            return (
                              <React.Fragment key={st.id}>
                                <span
                                  style={{
                                    fontSize: '11px',
                                    fontWeight: isTarget ? 900 : 700,
                                    padding: '2px 7px',
                                    borderRadius: '6px',
                                    background: isTarget ? '#0072de' : 'var(--color-bg-subtle)',
                                    color: isTarget ? '#ffffff' : 'var(--color-text-primary)',
                                    border: `1px solid ${isTarget ? '#005bb5' : 'var(--color-border)'}`,
                                  }}
                                >
                                  {st.short_label || st.name}
                                </span>
                                {idx < checkResult.recommendedBus.corridorStops.length - 1 && (
                                  <span style={{ color: 'var(--color-text-secondary)', fontSize: '11px' }}>-&gt;</span>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Active Drafted / Published Runs Serving Recommended Stops */}
                {checkResult.passesThroughActiveRuns?.length > 0 && (
                  <div>
                    <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#0072de', marginBottom: '4px' }}>
                      {t('Jadwal Bus Aktif Hari Ini yang Melewati Titik Ini')}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {checkResult.passesThroughActiveRuns.map((run: any) => (
                        <div key={run.id} style={{ background: 'var(--color-bg-card)', padding: '8px 10px', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', border: '1px solid rgba(0, 114, 222, 0.35)' }}>
                          <div>
                            <span style={{ background: '#0072de', color: '#fff', fontWeight: 800, fontSize: '11px', padding: '2px 7px', borderRadius: '5px', marginRight: '6px' }}>
                              {run.bus_code}
                            </span>
                            <span style={{ fontWeight: 700, fontSize: '12.5px', color: 'var(--color-text-primary)' }}>{run.route_label}</span>
                          </div>
                          <StatusBadge label={t(`${run.passenger_count || 0}/${run.seat_capacity || 45} Pax`)} tone="blue" />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Alternative Nearby Stops & Bus Routes */}
                {Array.isArray(checkResult.recommendations) && checkResult.recommendations.length > 1 && (
                  <div>
                    <div style={{ fontSize: '11.5px', fontWeight: 800, color: 'var(--color-text-primary)', marginBottom: '4px' }}>
                      {t('Alternatif Bus / Titik Jalan Utama Lainnya')}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {checkResult.recommendations.slice(1).map((alt: any) => (
                        <div
                          key={alt.stop.id}
                          style={{
                            background: 'var(--color-bg-card)',
                            border: '1px solid var(--color-border)',
                            borderRadius: '8px',
                            padding: '8px 10px',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: '12px', fontWeight: 800, color: 'var(--color-text-primary)' }}>
                              <span style={{ color: '#0072de' }}>{alt.busCode}</span> • {alt.routeLabel}
                            </div>
                            <div style={{ fontSize: '11.5px', color: 'var(--color-text-secondary)' }}>
                              {alt.stop.name} ({alt.distanceKm > 0 ? `~${alt.distanceKm} km` : t('Direct Stop')})
                            </div>
                          </div>
                          <button
                            type="button"
                            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                            onClick={() => applyStopToOrder(Number(alt.stop.id), checkDirection)}
                          >
                            {t('Pilih Titik Ini')}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Per-Corridor & Per-Stop Interactive Explorer */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div>
              <h3 className="type-title" style={{ fontSize: '14.5px', margin: 0 }}>{t('Daftar Semua Titik Jemput / Drop-Off per Koridor')}</h3>
              <p className="type-caption" style={{ margin: '2px 0 0' }}>
                {t('Ketuk salah satu titik di bawah untuk melihat jalur bus di peta dan jurusan yang melaluinya.')}
              </p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {stopsByCorridor.map((g) => (
                <div
                  key={g.code}
                  style={{
                    padding: '9px 10px',
                    borderRadius: '10px',
                    border: '1px solid var(--color-border)',
                    background: 'var(--color-bg-subtle)',
                  }}
                >
                  <div style={{ fontSize: '12px', fontWeight: 800, color: '#005bb5', marginBottom: '6px' }}>{g.name}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                    {g.stops.map((st) => {
                      const isChecked = Number(checkResult?.recommendedBus?.stop?.id) === Number(st.id);
                      return (
                        <button
                          key={st.id}
                          type="button"
                          className="pressable"
                          onClick={() => {
                            setCheckStopId(String(st.id));
                            setCheckQuery('');
                            runCheckDestination(String(st.id), '');
                          }}
                          style={{
                            border: `1px solid ${isChecked ? '#0072de' : 'var(--color-border)'}`,
                            background: isChecked ? '#0072de' : 'var(--color-bg-card)',
                            color: isChecked ? '#ffffff' : 'var(--color-text-primary)',
                            borderRadius: '8px',
                            padding: '4px 8px',
                            fontSize: '11.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {st.short_label || st.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : activeTab === 'ORDER' ? (
        <form onSubmit={handleSubmitOrder} className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', flexWrap: 'wrap' }}>
            <div>
              <h2 className="type-title" style={{ fontSize: '15px', margin: 0 }}>{t('Order Shuttle Bus Seat')}</h2>
              <p className="type-caption" style={{ margin: '2px 0 0' }}>
                {t('Book up to 5 days ahead (closes 14:30 WIB day before). Free cancel up to 1 hour before departure.')}
              </p>
            </div>
            <button
              type="button"
              className="gf-btn gf-btn-secondary gf-btn-sm pressable"
              style={{ fontSize: '11.5px' }}
              onClick={() => {
                setCheckDirection(orderDirection);
                setActiveTab('CHECK_ROUTE');
              }}
            >
              <Search size={13} /> {t('Cari Bus dari Alamat')}
            </button>
          </div>

          {/* Step 1: 5-Day Horizontal Date Strip */}
          <div>
            <label className="type-caption" style={{ display: 'block', fontWeight: 700, marginBottom: '5px' }}>
              {t('1. Choose Travel Date (Up to 5 Days Ahead)')}
            </label>
            <div
              id="shuttle-5day-date-strip"
              style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: '5px' }}
            >
              {advanceDates.map((d) => {
                const isSelected = serviceDate === d.iso;
                return (
                  <button
                    key={d.iso}
                    type="button"
                    className="pressable"
                    onClick={() => setServiceDate(d.iso)}
                    style={{
                      padding: '6px 4px',
                      borderRadius: '10px',
                      border: `1.5px solid ${isSelected ? '#0072de' : 'var(--color-border)'}`,
                      background: isSelected
                        ? '#0072de'
                        : !d.isOpen && !isPrivileged
                        ? '#f1f5f9'
                        : 'var(--color-bg-card)',
                      color: isSelected
                        ? '#ffffff'
                        : !d.isOpen && !isPrivileged
                        ? '#64748b'
                        : 'var(--color-text-primary)',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '1px',
                    }}
                  >
                    <span style={{ fontSize: '10px', fontWeight: 700, opacity: isSelected ? 0.9 : 0.75 }}>
                      {d.isToday ? t('Today') : t(d.dayShort)}
                    </span>
                    <span style={{ fontSize: '14px', fontWeight: 900, lineHeight: 1.1 }}>{d.dayNum}</span>
                    <span
                      style={{
                        fontSize: '9px',
                        fontWeight: 800,
                        color: isSelected ? '#dbeafe' : d.isOpen ? '#0072de' : '#94a3b8',
                      }}
                    >
                      {d.isOpen ? t('Open') : t('Closed')}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Direction */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <button
              type="button"
              id="shuttle-dir-inbound-btn"
              className={`gf-btn pressable ${orderDirection === 'INBOUND' ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
              style={{ minHeight: '38px', fontSize: '13px', fontWeight: 800 }}
              onClick={() => setOrderDirection('INBOUND')}
            >
              {t('Berangkat')}
            </button>
            <button
              type="button"
              id="shuttle-dir-outbound-btn"
              className={`gf-btn pressable ${orderDirection === 'OUTBOUND' ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
              style={{ minHeight: '38px', fontSize: '13px', fontWeight: 800 }}
              onClick={() => setOrderDirection('OUTBOUND')}
            >
              {t('Pulang')}
            </button>
          </div>

          {/* Step 2: Compact 2-Column Departure Wave Selector (Closed waves are grayed out & UNCLICKABLE) */}
          <div>
            <label className="type-caption" style={{ display: 'block', fontWeight: 700, marginBottom: '5px' }}>
              {t('2. Select Departure Wave')}
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
              {matchingDirectionWaves.map((w) => {
                const isClosedForUser = Boolean(w.is_past_cutoff) && !isPrivileged;
                const isSel = !isClosedForUser && Number(selectedWaveId) === Number(w.id);
                const myWaveOrder = w.my_orders?.[0];
                const isOtCond = Boolean(w.is_ot_conditional);
                const otReady = Boolean(w.ot_eligible);
                const isExtended = w.booking_deadline_mode === 'EXTENDED';

                const otCaption =
                  w.ot_status_type === 'ACTIVE_PIC'
                    ? t('OT schedule active')
                    : w.ot_status_type === 'ACTIVE_DEMAND'
                    ? `${t('OT Active')} (>7 Pax)`
                    : w.ot_status_type === 'WAITING_OT'
                    ? `${t('Waiting OT or >7 Pax/stop')} (${w.max_stop_demand || 0})`
                    : null;

                return (
                  <button
                    key={w.id}
                    id={`shuttle-wave-card-${w.departure_time.replace(':', '')}-${w.direction.toLowerCase()}`}
                    type="button"
                    disabled={isClosedForUser}
                    aria-disabled={isClosedForUser}
                    className={isClosedForUser ? undefined : 'pressable'}
                    onClick={() => {
                      if (isClosedForUser) return;
                      setSelectedWaveId(Number(w.id));
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '10px 11px',
                      borderRadius: '10px',
                      border: `2px solid ${
                        isClosedForUser ? '#e2e8f0' : isSel ? '#0072de' : 'var(--color-border)'
                      }`,
                      background: isClosedForUser
                        ? '#f1f5f9'
                        : isSel
                        ? 'rgba(0, 114, 222, 0.1)'
                        : 'var(--color-bg-card)',
                      opacity: isClosedForUser ? 0.62 : 1,
                      cursor: isClosedForUser ? 'not-allowed' : 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '3px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontWeight: 900,
                          fontSize: '15px',
                          color: isClosedForUser ? '#64748b' : '#0072de',
                          textDecoration: isClosedForUser ? 'line-through' : 'none',
                        }}
                      >
                        {w.departure_time} WIB
                      </span>
                      {isClosedForUser ? (
                        <StatusBadge label={t('CLOSED')} tone="red" />
                      ) : isExtended ? (
                        <StatusBadge label={t('EXTRA TIME')} tone="amber" />
                      ) : isOtCond ? (
                        <StatusBadge
                          label={otReady ? t('OT Active') : t('OT / >7 Pax')}
                          tone={otReady ? 'blue' : 'amber'}
                        />
                      ) : (
                        <StatusBadge
                          label={t(w.status)}
                          tone={w.status === 'PUBLISHED' ? 'blue' : w.status === 'DRAFTED' ? 'amber' : 'neutral'}
                        />
                      )}
                    </div>
                    {w.shift_label && (
                      <div style={{ fontSize: '11.5px', fontWeight: 800, color: isClosedForUser ? '#64748b' : 'var(--color-text-primary)' }}>
                        {t(w.shift_label)}
                      </div>
                    )}
                    {w.booking_deadline_label && (
                      <div style={{ fontSize: '10.5px', fontWeight: 700, color: isClosedForUser ? '#991b1b' : '#475569' }}>
                        {isClosedForUser ? t('Closed') : t('Closes')}: {w.booking_deadline_label}
                      </div>
                    )}
                    {otCaption && !isClosedForUser && (
                      <div style={{ fontSize: '10.5px', color: otReady ? '#005bb5' : '#b45309', lineHeight: 1.25 }}>
                        {otCaption}
                      </div>
                    )}
                    {myWaveOrder && (
                      <div style={{ marginTop: '2px', fontSize: '11px', fontWeight: 800, color: '#005bb5' }}>
                        {t('Booked')}: {myWaveOrder.assigned_bus_code || t('Ordered')}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* All waves closed notice + 1-Tap Switch to Next Open Date + Emergency Production Late Request */}
          {(() => {
            const closedNotDeparted = matchingDirectionWaves.filter(
              (w) => Boolean(w.is_past_cutoff) && !w.has_departed
            );
            const allClosed =
              matchingDirectionWaves.length > 0 &&
              matchingDirectionWaves.every((w) => Boolean(w.is_past_cutoff)) &&
              !isPrivileged;
            return (
              <>
                {allClosed && (
                  <div
                    id="shuttle-booking-closed-banner"
                    style={{
                      fontSize: '12px',
                      fontWeight: 700,
                      padding: '10px 12px',
                      borderRadius: '10px',
                      background: '#fee2e2',
                      color: '#991b1b',
                      border: '1px solid #fecaca',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '8px',
                    }}
                  >
                    <span>
                      {t('Booking closed for')} {serviceDate} ({t('closes 14:30 WIB day before')}).
                    </span>
                    <button
                      id="shuttle-switch-next-bookable-date"
                      type="button"
                      className="gf-btn gf-btn-primary gf-btn-sm pressable"
                      style={{ minHeight: '28px', fontSize: '11.5px' }}
                      onClick={() => setServiceDate(getNextBookableWibDate())}
                    >
                      {t('Switch to Next Open Date')} ({getNextBookableWibDate()})
                    </button>
                  </div>
                )}

                {!isPrivileged && closedNotDeparted.length > 0 && (
                  <div
                    id="shuttle-emergency-late-request-box"
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      background: 'rgba(245, 158, 11, 0.08)',
                      border: '1px solid rgba(245, 158, 11, 0.45)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <div style={{ fontSize: '12px', fontWeight: 800, color: '#92400e' }}>
                        {t('Emergency Production Manpower?')} {t('Request late seat approval from Admin / Fleet Manager.')}
                      </div>
                      <button
                        id="shuttle-toggle-late-request-btn"
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        style={{ minHeight: '28px', fontSize: '11.5px' }}
                        onClick={() => {
                          setLateReqOpen((v) => !v);
                          if (!lateReqWaveId && closedNotDeparted[0]) {
                            setLateReqWaveId(String(closedNotDeparted[0].id));
                          }
                        }}
                      >
                        {lateReqOpen ? t('Close') : t('Request Emergency Seat')}
                      </button>
                    </div>
                    {lateReqOpen && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <select
                          id="shuttle-late-request-wave-select"
                          className="gf-select"
                          value={lateReqWaveId}
                          onChange={(e) => setLateReqWaveId(e.target.value)}
                        >
                          {closedNotDeparted.map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.departure_time} WIB — {t(w.shift_label || w.title)}
                            </option>
                          ))}
                        </select>
                        <input
                          id="shuttle-late-request-reason-input"
                          type="text"
                          className="gf-input"
                          placeholder={t('Reason (e.g. Urgent Line B Production OT)')}
                          value={lateReqReason}
                          onChange={(e) => setLateReqReason(e.target.value)}
                        />
                        <button
                          id="shuttle-late-request-submit-btn"
                          type="button"
                          className="gf-btn gf-btn-primary gf-btn-sm pressable"
                          disabled={lateReqBusy || lateReqReason.trim().length < 4}
                          onClick={handleSubmitLateRequest}
                        >
                          {lateReqBusy ? t('Submitting...') : t('Submit Emergency Approval Request')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            );
          })()}

          {/* Step 3: Individual Pick-Up / Drop-Off Point Search (Approved by FM/Admin only — AI merges nearby points) */}
          {(() => {
            const activeStopId = orderDirection === 'OUTBOUND' ? dropoffStopId : pickupStopId;
            const setActiveStopId = orderDirection === 'OUTBOUND' ? setDropoffStopId : setPickupStopId;
            const selectedPoint = nonHubStops.find((s) => String(s.id) === String(activeStopId)) || null;
            const q = stopSearch.trim().toLowerCase();
            const matchingIndividualPoints = nonHubStops.filter((s) => {
              if (!q) return true;
              const hay = `${s.name || ''} ${s.short_label || ''} ${s.road_name || ''} ${s.corridor_name || ''}`.toLowerCase();
              return hay.includes(q);
            });

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <label className="type-caption" style={{ fontWeight: 700, margin: 0 }}>
                    {orderDirection === 'OUTBOUND'
                      ? `3. ${t('Pick-Up')}: ${t('SEIN-P Factory')} → ${t('Drop-Off Point')} *`
                      : `3. ${t('Pick-Up Point')} * → ${t('Drop-Off')}: ${t('SEIN-P Factory')}`}
                  </label>
                  {usualStopId && (() => {
                    const us = nonHubStops.find((s) => String(s.id) === usualStopId);
                    if (!us) return null;
                    return (
                      <button
                        type="button"
                        className="gf-chip pressable"
                        style={{ fontSize: '11px', padding: '3px 8px' }}
                        onClick={() => {
                          setActiveStopId(String(us.id));
                          setStopSearch('');
                        }}
                      >
                        {t('My Usual Stop')}: {us.name}
                      </button>
                    );
                  })()}
                </div>

                {/* Clear Pick-Up / Drop-Off Policy Summary */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '6px',
                    padding: '8px 10px',
                    borderRadius: '10px',
                    background: 'var(--color-bg-subtle)',
                    border: '1px solid var(--color-border)',
                    fontSize: '11.5px',
                  }}
                >
                  <div>
                    <div className="type-caption" style={{ fontSize: '10px', fontWeight: 800, textTransform: 'uppercase' }}>
                      {t('Pick-Up')}
                    </div>
                    <div style={{ fontWeight: 800, color: orderDirection === 'OUTBOUND' ? '#005bb5' : 'var(--color-text-primary)' }}>
                      {orderDirection === 'OUTBOUND'
                        ? t('SEIN-P Factory')
                        : selectedPoint
                        ? selectedPoint.name
                        : t('Search below')}
                    </div>
                  </div>
                  <div>
                    <div className="type-caption" style={{ fontSize: '10px', fontWeight: 800, textTransform: 'uppercase' }}>
                      {t('Drop-Off')}
                    </div>
                    <div style={{ fontWeight: 800, color: orderDirection === 'INBOUND' ? '#005bb5' : 'var(--color-text-primary)' }}>
                      {orderDirection === 'INBOUND'
                        ? t('SEIN-P Factory')
                        : selectedPoint
                        ? selectedPoint.name
                        : t('Search below')}
                    </div>
                  </div>
                </div>

                {/* Search Approved Individual Points */}
                <div style={{ position: 'relative' }}>
                  <input
                    id="shuttle-stop-quick-search"
                    type="text"
                    className="gf-input"
                    style={{ height: '38px', fontSize: '12.5px' }}
                    placeholder={t('Search FM/Admin approved point (e.g. BTC, Exit Tol Bekasi Timur, Living Plaza Jababeka)...')}
                    value={stopSearch}
                    onChange={(e) => setStopSearch(e.target.value)}
                  />
                </div>

                {/* Flat Individual Pick-Up / Drop-Off Point List (Approved by FM/Admin only) */}
                <div
                  id={orderDirection === 'OUTBOUND' ? 'shuttle-order-dropoff-list' : 'shuttle-order-pickup-list'}
                  style={{
                    maxHeight: '195px',
                    overflowY: 'auto',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '5px',
                    padding: '6px',
                    borderRadius: '10px',
                    border: '1px solid var(--color-border)',
                    background: 'var(--color-bg-card)',
                  }}
                >
                  {matchingIndividualPoints.length === 0 ? (
                    <div className="type-caption" style={{ padding: '10px', textAlign: 'center' }}>
                      {t('No approved point matches your search. Only locations set by Fleet Manager / Admin can be selected.')}
                    </div>
                  ) : (
                    matchingIndividualPoints.map((s) => {
                      const isSelected = String(s.id) === String(activeStopId);
                      return (
                        <button
                          key={s.id}
                          type="button"
                          className="pressable"
                          onClick={() => {
                            setActiveStopId(String(s.id));
                            setStopSearch('');
                          }}
                          style={{
                            textAlign: 'left',
                            padding: '8px 10px',
                            borderRadius: '8px',
                            border: `1.5px solid ${isSelected ? '#0072de' : 'transparent'}`,
                            background: isSelected ? 'rgba(0, 114, 222, 0.1)' : 'var(--color-bg-subtle)',
                            cursor: 'pointer',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 800, fontSize: '12.5px', color: isSelected ? '#005bb5' : 'var(--color-text-primary)' }}>
                              {s.name}
                            </div>
                            <div className="type-caption" style={{ fontSize: '11px' }}>
                              {s.road_name}
                            </div>
                          </div>
                          <span
                            style={{
                              fontSize: '9.5px',
                              fontWeight: 800,
                              padding: '2px 6px',
                              borderRadius: '999px',
                              background: s.road_type === 'TOLL_EXIT' ? 'rgba(0, 114, 222, 0.14)' : '#e2e8f0',
                              color: s.road_type === 'TOLL_EXIT' ? '#005bb5' : '#475569',
                              whiteSpace: 'nowrap',
                              flexShrink: 0,
                            }}
                          >
                            {s.road_type === 'TOLL_EXIT' ? t('Toll Exit') : t('Main Road')}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="type-caption" style={{ fontSize: '11px' }}>
                  {t('Pick any individual point set by FM/Admin. Nearby points are automatically grouped by AI for efficient bus routes.')}
                </div>
              </div>
            );
          })()}

          {/* Locked 1 Seat Per Account + Optional Notes */}
          <div style={{ display: 'grid', gridTemplateColumns: '145px 1fr', gap: '8px' }}>
            <div
              id="shuttle-order-seats-locked"
              style={{
                height: '38px',
                borderRadius: '10px',
                border: '1px solid #bfdbfe',
                background: '#ebf5ff',
                color: '#005bb5',
                padding: '0 10px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '12px',
                fontWeight: 800,
              }}
              title={t('Maksimal 1 kursi per akun')}
            >
              <Lock size={13} />
              <span>{t('1 Kursi / Akun')}</span>
            </div>
            <input
              id="shuttle-order-notes-input"
              type="text"
              className="gf-input"
              style={{ height: '38px' }}
              placeholder={t('Optional note (e.g. Line B OT)')}
              value={orderNotes}
              onChange={(e) => setOrderNotes(e.target.value)}
            />
          </div>

          {/* Booking Scope: Single Day vs 5 Workdays */}
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              id="shuttle-booking-single-btn"
              className={`gf-chip pressable ${orderBookingMode === 'SINGLE' ? 'is-active' : ''}`}
              onClick={() => setOrderBookingMode('SINGLE')}
            >
              {t('Single Day')} ({serviceDate})
            </button>
            <button
              type="button"
              id="shuttle-booking-workweek-btn"
              className={`gf-chip pressable ${orderBookingMode === 'WORKWEEK' ? 'is-active' : ''}`}
              onClick={() => setOrderBookingMode('WORKWEEK')}
            >
              {t('Up to 5 Days')}
            </button>
          </div>

          {selectedWave?.booking_deadline_label && !selectedWave?.is_past_cutoff && (
            <div
              id="shuttle-booking-deadline-info"
              style={{
                fontSize: '11.5px',
                fontWeight: 700,
                padding: '7px 10px',
                borderRadius: '8px',
                background: 'rgba(0, 114, 222, 0.08)',
                color: '#005bb5',
                border: '1px solid rgba(0, 114, 222, 0.28)',
              }}
            >
              {t('Booking Deadline')}: {selectedWave.booking_deadline_label} • {t('Free cancel up to 1h before departure')}
            </div>
          )}

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              id="shuttle-submit-order-btn"
              type="submit"
              className="gf-btn gf-btn-primary gf-btn-full pressable"
              style={{ flex: '1 1 180px' }}
              disabled={submittingOrder || !selectedWave || (Boolean(selectedWave?.is_past_cutoff) && !isPrivileged)}
            >
              {submittingOrder
                ? t('Saving...')
                : orderBookingMode === 'WORKWEEK'
                ? t('Confirm Multi-Day Seat Order')
                : existingOrderForWave
                ? t('Update My Shuttle Order')
                : t('Confirm Shuttle Seat Order')}
            </button>
            {existingOrderForWave && orderBookingMode === 'SINGLE' && (
              <button
                id="shuttle-cancel-order-btn"
                type="button"
                className="gf-btn gf-btn-outline-danger pressable"
                onClick={() => handleCancelOrder(existingOrderForWave.id)}
              >
                {t('Cancel Order')}
              </button>
            )}
          </div>

          {/* Employee's Emergency Late-Booking Requests for this date */}
          {lateRequests.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', paddingTop: '4px', borderTop: '1px solid var(--color-border)' }}>
              <div className="type-caption" style={{ fontWeight: 800 }}>
                {t('My Emergency Late-Booking Requests')} ({lateRequests.length})
              </div>
              {lateRequests.map((lr: any) => (
                <div
                  key={lr.id}
                  style={{
                    padding: '7px 10px',
                    borderRadius: '8px',
                    background: 'var(--color-bg-subtle)',
                    border: '1px solid var(--color-border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '6px',
                    flexWrap: 'wrap',
                    fontSize: '12px',
                  }}
                >
                  <div>
                    <strong>{lr.departure_time} WIB</strong> • {lr.pickup_stop_short || lr.pickup_stop_name} → {lr.dropoff_stop_short || lr.dropoff_stop_name}
                    <div className="type-caption">{lr.reason}</div>
                  </div>
                  <StatusBadge
                    label={t(lr.status)}
                    tone={lr.status === 'APPROVED' ? 'blue' : lr.status === 'REJECTED' ? 'red' : 'amber'}
                  />
                </div>
              ))}
            </div>
          )}
        </form>
      ) : (
        /* Tab 3: Digital Ticket & Live Bus Tracking + BUS DEPARTURE SCHEDULE Board */
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Dedicated Live Booked Bus Tracking Telemetry Banner */}
          {activeTrackedOrder?.assigned_run && (
            <div
              id="shuttle-passenger-live-tracking-card"
              style={{
                borderRadius: '14px',
                padding: '13px 14px',
                background: 'linear-gradient(135deg, #0b1b36 0%, #0f3a75 100%)',
                color: '#ffffff',
                display: 'flex',
                flexDirection: 'column',
                gap: '9px',
                border: '1.5px solid #0072de',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ background: '#0072de', color: '#ffffff', fontWeight: 900, fontSize: '12px', padding: '3px 9px', borderRadius: '7px' }}>
                    BUS {activeTrackedOrder.assigned_run.bus_code}
                  </span>
                  <strong style={{ fontSize: '14px' }}>{t('Live Bus Position Tracking')}</strong>
                  {activeTrackedOrder.assigned_run.effective_plate && (
                    <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#dbeafe' }}>
                      ({activeTrackedOrder.assigned_run.effective_plate})
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <StatusBadge
                    label={
                      activeTrackedOrder.live_gps?.gps_status === 'LIVE'
                        ? t('GPS LIVE')
                        : activeTrackedOrder.live_gps?.gps_status === 'STALE'
                        ? t('GPS Standby')
                        : t('Waiting for GPS')
                    }
                    tone={activeTrackedOrder.live_gps?.gps_status === 'LIVE' ? 'blue' : 'amber'}
                  />
                  <StatusBadge
                    label={t(activeTrackedOrder.assigned_run.trip_status || 'SCHEDULED')}
                    tone={activeTrackedOrder.assigned_run.trip_status === 'IN_PROGRESS' ? 'blue' : 'neutral'}
                  />
                </div>
              </div>

              <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#e2e8f0' }}>
                {activeTrackedOrder.assigned_run.route_label} • {activeTrackedOrder.departure_time} WIB
                {activeTrackedOrder.assigned_run.driver_name ? ` • ${t('Driver')}: ${activeTrackedOrder.assigned_run.driver_name}` : ''}
              </div>

              {['DELAYED', 'BREAKDOWN'].includes(String(activeTrackedOrder.assigned_run.incident_status || '').toUpperCase()) && (
                <div
                  id="shuttle-passenger-incident-banner"
                  style={{
                    padding: '8px 10px',
                    borderRadius: '9px',
                    background:
                      activeTrackedOrder.assigned_run.incident_status === 'BREAKDOWN' ? '#dc2626' : '#d97706',
                    color: '#ffffff',
                    fontSize: '12px',
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '7px',
                  }}
                >
                  <AlertTriangle size={15} />
                  <span>
                    {activeTrackedOrder.assigned_run.incident_status === 'BREAKDOWN'
                      ? t('Bus Breakdown / Unit Replacement')
                      : t('Bus Delay Alert')}
                    {Number(activeTrackedOrder.assigned_run.delay_minutes || 0) > 0
                      ? ` (+${activeTrackedOrder.assigned_run.delay_minutes} ${t('min')})`
                      : ''}
                    {activeTrackedOrder.assigned_run.delay_reason ? ` — ${activeTrackedOrder.assigned_run.delay_reason}` : ''}
                  </span>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: '8px' }}>
                <div style={{ background: 'rgba(255,255,255,0.1)', borderRadius: '9px', padding: '8px 10px' }}>
                  <div style={{ fontSize: '10.5px', color: '#93c5fd', fontWeight: 700 }}>{t('Your Stop')}</div>
                  <div style={{ fontSize: '12.5px', fontWeight: 800 }}>
                    {activeTrackedOrder.target_stop?.name || activeTrackedOrder.dropoff_stop?.name || '-'}
                  </div>
                </div>
                <div style={{ background: 'rgba(255,255,255,0.1)', borderRadius: '9px', padding: '8px 10px' }}>
                  <div style={{ fontSize: '10.5px', color: '#93c5fd', fontWeight: 700 }}>{t('Distance & Est. ETA')}</div>
                  <div style={{ fontSize: '12.5px', fontWeight: 800 }}>
                    {activeTrackedOrder.live_gps?.distance_to_my_stop_km != null
                      ? `${activeTrackedOrder.live_gps.distance_to_my_stop_km} km • ~${activeTrackedOrder.live_gps.eta_to_my_stop_minutes} ${t('min')}`
                      : t('Waiting for Bus Driver GPS...')}
                  </div>
                </div>
                <div style={{ background: 'rgba(255,255,255,0.1)', borderRadius: '9px', padding: '8px 10px' }}>
                  <div style={{ fontSize: '10.5px', color: '#93c5fd', fontWeight: 700 }}>{t('Next Stop')}</div>
                  <div style={{ fontSize: '12.5px', fontWeight: 800 }}>
                    {activeTrackedOrder.assigned_run.next_stop_name || t('Trip Completed')}
                    {Number(activeTrackedOrder.assigned_run.stops_remaining || 0) > 0
                      ? ` (${activeTrackedOrder.assigned_run.stops_remaining} ${t('left')})`
                      : ''}
                  </div>
                </div>
                <div style={{ background: 'rgba(255,255,255,0.1)', borderRadius: '9px', padding: '8px 10px' }}>
                  <div style={{ fontSize: '10.5px', color: '#93c5fd', fontWeight: 700 }}>{t('Last GPS Update')}</div>
                  <div style={{ fontSize: '12.5px', fontWeight: 800 }}>
                    {activeTrackedOrder.live_gps?.last_gps_at
                      ? new Date(activeTrackedOrder.live_gps.last_gps_at).toLocaleTimeString()
                      : '-'}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  id="shuttle-track-focus-my-bus-btn"
                  type="button"
                  className="gf-btn gf-btn-primary gf-btn-sm pressable"
                  onClick={() =>
                    handleTrackBookedBus(
                      Number(activeTrackedOrder.order_id),
                      Number(activeTrackedOrder.wave_id),
                      activeTrackedOrder.assigned_run.bus_id ? Number(activeTrackedOrder.assigned_run.bus_id) : null,
                      false
                    )
                  }
                >
                  <Navigation size={13} /> {t('Focus My Bus')}
                </button>
                <button
                  id="shuttle-track-expand-map-btn"
                  type="button"
                  className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                  onClick={() =>
                    handleTrackBookedBus(
                      Number(activeTrackedOrder.order_id),
                      Number(activeTrackedOrder.wave_id),
                      activeTrackedOrder.assigned_run.bus_id ? Number(activeTrackedOrder.assigned_run.bus_id) : null,
                      true
                    )
                  }
                >
                  <Route size={13} /> {t('Expand Live Map')}
                </button>
                {focusedBusId !== null && (
                  <button
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    onClick={() => setFocusedBusId(null)}
                  >
                    {t('Show All Buses')}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <h2 className="type-title" style={{ fontSize: '15px', margin: 0 }}>{t('My Shuttle Tickets')} ({serviceDate})</h2>
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                {allMyOrders.length > 0 && (
                  <button
                    id="shuttle-passenger-scan-route-qr-btn"
                    type="button"
                    className="gf-btn gf-btn-primary gf-btn-sm pressable"
                    onClick={() => {
                      setRouteScanOrderId(null);
                      setRouteScanError('');
                      setRouteScanOpen((v) => !v);
                    }}
                  >
                    <QrCode size={14} /> {t('Scan Bus Route QR')}
                  </button>
                )}
                <StatusBadge label={`${allMyOrders.length} ${t('Active')}`} tone="blue" />
              </div>
            </div>

            <input
              ref={directQrUploadInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={handleDirectQrUploadFile}
            />

            {routeScanOpen && (() => {
              const targetProx = routeScanOrderId
                ? proximityByOrderId[Number(routeScanOrderId)] || null
                : Object.values(proximityByOrderId).find((p: any) => p?.can_upload_qr) ||
                  Object.values(proximityByOrderId)[0] ||
                  null;
              const uploadUnlocked = Boolean(targetProx?.can_upload_qr);
              const uploadLockedReason = targetProx?.wrong_bus_conflict
                ? targetProx.conflict_reason
                : !myCoords
                ? t('Enable live GPS to unlock QR Upload within 150m of your bus')
                : targetProx?.distance_to_assigned_bus_m != null
                ? `${targetProx.distance_to_assigned_bus_m}m ${t('away — QR Upload unlocks within 150m of your assigned bus')}`
                : t('QR Upload unlocks within 150m of your assigned bus');
              return (
                <QrCameraScanner
                  id="shuttle-passenger-route-qr-scanner"
                  inputId="shuttle-passenger-route-qr-input"
                  submitId="shuttle-passenger-route-qr-submit"
                  title={t('Scan Fixed Route QR displayed on Bus / Driver')}
                  manualPlaceholder={t('Or type Route QR (e.g. GF-ROUTE:CAKUNG)')}
                  submitLabel={t('Confirm Boarding')}
                  manualValue={routeScanManualCode}
                  onManualChange={setRouteScanManualCode}
                  busy={routeScanBusy}
                  externalError={routeScanError}
                  allowGalleryUpload={uploadUnlocked}
                  galleryUploadLockedReason={uploadLockedReason}
                  onGalleryUploadDetected={(raw) => handlePassengerScanRouteQr(raw, routeScanOrderId, 'QR_UPLOAD')}
                  onDetected={(raw) => handlePassengerScanRouteQr(raw, routeScanOrderId, 'QR_CAMERA')}
                  onClose={() => {
                    setRouteScanOpen(false);
                    setRouteScanOrderId(null);
                    setRouteScanError('');
                  }}
                />
              );
            })()}

            {allMyOrders.length === 0 ? (
              <EmptyState message={t('You have no Shuttle Bus seat reservation on this date yet.')} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {allMyOrders.map(({ order, wave }) => {
                  const trackedItem = trackedOrders.find((x) => Number(x.order_id) === Number(order.id)) || null;
                  const prox = proximityByOrderId[Number(order.id)] || null;
                  const assignedBus =
                    liveBuses.find((b) => String(b.bus_code) === String(order.assigned_bus_code)) ||
                    buses.find((b) => String(b.bus_code) === String(order.assigned_bus_code));
                  const targetBusId = trackedItem?.assigned_run?.bus_id
                    ? Number(trackedItem.assigned_run.bus_id)
                    : assignedBus?.id
                    ? Number(assignedBus.id)
                    : null;
                  const busOnline =
                    trackedItem?.live_gps?.gps_status === 'LIVE' ||
                    (Number(assignedBus?.is_online || 0) === 1 && assignedBus?.last_lat != null);
                  const isTrackingThis = Number(trackedOrderId) === Number(order.id) && focusedBusId !== null && Number(focusedBusId) === Number(targetBusId);
                  const attStatus = String(order.attendance_status || (order.status === 'BOARDED' ? 'BOARDED' : 'PENDING')).toUpperCase();
                  const boardingMethodLabel =
                    order.boarding_method === 'GPS_EXPRESS'
                      ? `${t('GPS Express')}${order.boarding_distance_m != null ? ` (${Math.round(Number(order.boarding_distance_m))}m)` : ''}`
                      : order.boarding_method === 'QR_UPLOAD'
                      ? `${t('QR Upload')}${order.boarding_distance_m != null ? ` (${Math.round(Number(order.boarding_distance_m))}m)` : ''}`
                      : order.boarding_method === 'QR_CAMERA'
                      ? t('QR Scan')
                      : null;
                  return (
                    <div
                      key={order.id}
                      style={{
                        borderRadius: '12px',
                        padding: '12px',
                        border: `1.5px solid ${isTrackingThis ? '#0072de' : '#93c5fd'}`,
                        background: 'var(--color-bg-card)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '7px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ background: '#0072de', color: '#fff', fontWeight: 900, fontSize: '12px', padding: '3px 9px', borderRadius: '6px' }}>
                            {order.assigned_bus_code || (order.status === 'WAITLISTED' ? t('WAITLISTED') : t('Awaiting Draft'))}
                          </span>
                          <span style={{ fontWeight: 800, fontSize: '13.5px' }}>
                            {wave.departure_time} WIB • {wave.direction === 'INBOUND' ? t('To Work') : t('Go Home')}
                          </span>
                        </div>
                        <div style={{ display: 'flex', gap: '5px', alignItems: 'center', flexWrap: 'wrap' }}>
                          <StatusBadge
                            label={
                              order.status === 'WAITLISTED'
                                ? `${t('WAITLISTED')}${order.waitlist_position ? ` #${order.waitlist_position}` : ''}`
                                : t(order.status)
                            }
                            tone={order.status === 'CANCELLED' ? 'red' : order.status === 'WAITLISTED' ? 'amber' : 'blue'}
                          />
                          {attStatus !== 'PENDING' && (
                            <StatusBadge label={t(attStatus)} tone={attStatus === 'BOARDED' ? 'blue' : 'red'} />
                          )}
                          {attStatus === 'BOARDED' && boardingMethodLabel && (
                            <StatusBadge label={boardingMethodLabel} tone="neutral" />
                          )}
                        </div>
                      </div>

                      {/* Queue-Free 150m GPS Proximity Boarding Bar (Express 1-Tap + GPS-Gated System QR Upload) */}
                      {attStatus !== 'BOARDED' && order.status !== 'WAITLISTED' && order.status !== 'CANCELLED' && (
                        prox?.can_express_board ? (
                          <div
                            id={`shuttle-proximity-ready-${order.id}`}
                            style={{
                              padding: '9px 10px',
                              borderRadius: '10px',
                              background: 'rgba(0, 114, 222, 0.1)',
                              border: '1.5px solid #0072de',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '6px',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#005bb5', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                                <CheckCircle2 size={14} color="#0072de" />
                                {t('You are within 150m of your bus')} ({prox.distance_to_assigned_bus_m}m • {prox.assigned_bus_code})
                              </span>
                              <StatusBadge label={t('Express Boarding Open')} tone="blue" />
                            </div>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                              <button
                                id={`shuttle-proximity-express-btn-${order.id}`}
                                type="button"
                                className="gf-btn gf-btn-primary gf-btn-sm pressable"
                                disabled={proximityBusyOrderId === Number(order.id) || routeScanBusy}
                                onClick={() => handleProximityExpressBoard(Number(order.id))}
                              >
                                <CheckCircle2 size={13} />{' '}
                                {proximityBusyOrderId === Number(order.id) ? t('Boarding...') : t('Board Bus Now (1-Tap)')}
                              </button>
                              <button
                                id={`shuttle-proximity-upload-qr-btn-${order.id}`}
                                type="button"
                                className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                                disabled={uploadingQrOrderId === Number(order.id) || routeScanBusy}
                                onClick={() => {
                                  directQrUploadTargetOrderRef.current = Number(order.id);
                                  directQrUploadInputRef.current?.click();
                                }}
                              >
                                <Upload size={13} />{' '}
                                {uploadingQrOrderId === Number(order.id) ? t('Verifying QR...') : t('Upload Bus QR')}
                              </button>
                            </div>
                          </div>
                        ) : prox?.wrong_bus_conflict ? (
                          <div
                            style={{
                              padding: '8px 10px',
                              borderRadius: '10px',
                              background: 'rgba(217, 119, 6, 0.1)',
                              border: '1px solid rgba(217, 119, 6, 0.4)',
                              fontSize: '11.5px',
                              fontWeight: 700,
                              color: '#b45309',
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: '6px',
                            }}
                          >
                            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
                            <span>
                              {prox.conflict_reason} {t('Express Board & QR Upload are locked for the wrong bus.')}
                            </span>
                          </div>
                        ) : (
                          <div
                            style={{
                              padding: '7px 10px',
                              borderRadius: '9px',
                              background: 'var(--color-bg-subtle)',
                              border: '1px solid var(--color-border)',
                              fontSize: '11px',
                              color: 'var(--color-text-secondary)',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: '6px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                              <Lock size={12} />
                              {!myCoords
                                ? t('Turn on GPS to unlock 150m 1-Tap Board & QR Upload (or scan Camera QR below).')
                                : prox?.distance_to_assigned_bus_m != null && prox?.bus_gps_fresh
                                ? `${prox.distance_to_assigned_bus_m}m ${t('from')} ${prox.assigned_bus_code || t('your bus')} — ${t('1-Tap Board & QR Upload unlock within 150m')}.`
                                : t('Waiting for live Bus GPS within 150m to unlock 1-Tap Board & QR Upload.')}
                            </span>
                            {!myCoords && onLocateMe && (
                              <button
                                type="button"
                                className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                                style={{ minHeight: '24px', padding: '0 8px', fontSize: '11px' }}
                                disabled={locatingUser}
                                onClick={onLocateMe}
                              >
                                <LocateFixed size={11} /> {locatingUser ? t('Locating...') : t('Enable GPS')}
                              </button>
                            )}
                          </div>
                        )
                      )}

                      {order.ticket_code && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px',
                            padding: '8px 10px',
                            borderRadius: '10px',
                            background: 'rgba(0, 114, 222, 0.08)',
                            border: '1px dashed #0072de',
                            flexWrap: 'wrap',
                          }}
                        >
                          <QrCodeSvg
                            value={String(order.ticket_code)}
                            size={74}
                            label={`Shuttle QR ${order.ticket_code}`}
                            modalTitle={t('QR Boarding Pass')}
                            modalSubtitle={`${order.assigned_bus_code || t('Shuttle Bus')} • ${wave.departure_time} WIB`}
                          />
                          <div style={{ flex: 1, minWidth: '160px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                            <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--color-text-secondary)' }}>{t('QR Boarding Pass')}</div>
                            <div style={{ fontSize: '13px', fontWeight: 900, color: '#0072de', display: 'flex', alignItems: 'center', gap: '5px' }}>
                              <Ticket size={14} />
                              <span>{order.ticket_code}</span>
                            </div>
                            <div style={{ fontSize: '10.5px', color: 'var(--color-text-secondary)' }}>
                              {t('Tap QR to expand, use 1-Tap Proximity Board within 150m, or scan the Bus Route QR displayed by the driver.')}
                            </div>
                            {attStatus !== 'BOARDED' && order.status !== 'WAITLISTED' && order.status !== 'CANCELLED' && (
                              <div style={{ marginTop: '3px', display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="gf-btn gf-btn-primary gf-btn-sm pressable"
                                  style={{ minHeight: '28px', padding: '0 9px', fontSize: '11.5px' }}
                                  onClick={() => {
                                    setRouteScanOrderId(Number(order.id));
                                    setRouteScanError('');
                                    setRouteScanOpen(true);
                                  }}
                                >
                                  <QrCode size={13} /> {t('Scan Bus Route QR')}
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {order.assigned_route_label && (
                        <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#005bb5' }}>
                          {t('BUS ROUTE')}: {order.assigned_route_label}
                          {trackedItem?.assigned_run?.driver_name ? ` • ${t('Driver')}: ${trackedItem.assigned_run.driver_name}` : ''}
                        </div>
                      )}

                      <div style={{ fontSize: '12.5px', color: 'var(--color-text-secondary)' }}>
                        <strong>{order.pickup_stop_name}</strong> -&gt; <strong>{order.dropoff_stop_name}</strong> ({order.passenger_count} {t('Seats')})
                        {trackedItem?.live_gps?.distance_to_my_stop_km != null
                          ? ` • ${trackedItem.live_gps.distance_to_my_stop_km} km (~${trackedItem.live_gps.eta_to_my_stop_minutes} ${t('min')})`
                          : ''}
                      </div>

                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginTop: '2px' }}>
                        {targetBusId && (
                          <button
                            id={`shuttle-track-ticket-btn-${order.id}`}
                            type="button"
                            className={`gf-btn gf-btn-sm pressable ${isTrackingThis ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
                            onClick={() => handleTrackBookedBus(Number(order.id), Number(wave.id), targetBusId, false)}
                          >
                            <Navigation size={13} /> {busOnline ? t('Track Bus Live GPS') : t('Track My Bus')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="gf-btn gf-btn-outline-danger gf-btn-sm pressable"
                          onClick={() => handleCancelOrder(order.id)}
                        >
                          {t('Cancel')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* BUS DEPARTURE SCHEDULE Board */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <h2 className="type-title" style={{ fontSize: '15px', margin: 0 }}>{t('BUS DEPARTURE SCHEDULE')}</h2>
                <p className="type-caption" style={{ margin: '2px 0 0' }}>
                  {boardWave ? `${boardWave.departure_time} WIB • ${t(boardWave.title)}` : serviceDate}
                </p>
              </div>
              {boardWave && (
                <button
                  id="shuttle-employee-board-pdf-btn"
                  type="button"
                  className="gf-btn gf-btn-primary gf-btn-sm pressable"
                  onClick={() => handleOpenBoardPdf(Number(boardWave.id))}
                >
                  <Printer size={14} /> {t('Print / Save Schedule PDF')}
                </button>
              )}
            </div>

            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {waves.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  className={`gf-chip pressable ${boardWave?.id === w.id ? 'is-active' : ''}`}
                  onClick={() => setBoardWaveId(Number(w.id))}
                >
                  <Clock size={12} /> {w.departure_time} ({w.direction === 'INBOUND' ? t('To Work') : t('Go Home')}) • {t(`${w.runs?.length || 0} Buses`)}
                </button>
              ))}
            </div>

            {!boardWave || (boardWave.runs || []).length === 0 ? (
              <EmptyState message={t('PIC has not drafted or published bus runs for this wave yet.')} />
            ) : (
              <div
                style={{
                  borderRadius: '12px',
                  overflow: 'hidden',
                  background: 'linear-gradient(135deg, #0b1b36 0%, #0f3a75 100%)',
                  color: '#ffffff',
                  padding: '12px',
                }}
              >
                <div style={{ textAlign: 'center', fontWeight: 900, fontSize: '14px', letterSpacing: '0.03em' }}>
                  {t('BUS DEPARTURE SCHEDULE')}
                </div>
                <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '12px', color: '#dbeafe', marginBottom: '10px' }}>
                  {boardWave.service_date}, {boardWave.departure_time} WIB
                </div>
                <div className="gf-table-wrap">
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                    <thead>
                      <tr style={{ background: 'rgba(0, 114, 222, 0.5)' }}>
                        <th style={{ border: '1px solid rgba(255,255,255,0.65)', padding: '7px 8px', textAlign: 'center', color: '#ffffff' }}>{t('BUS NO.')}</th>
                        <th style={{ border: '1px solid rgba(255,255,255,0.65)', padding: '7px 8px', textAlign: 'center', color: '#ffffff' }}>{t('BUS ROUTE')}</th>
                        <th style={{ border: '1px solid rgba(255,255,255,0.65)', padding: '7px 8px', textAlign: 'center', color: '#ffffff' }}>{t('STATUS')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {boardWave.runs.map((r: any) => (
                        <tr key={r.id} style={{ background: 'rgba(15, 23, 42, 0.45)' }}>
                          <td style={{ border: '1px solid rgba(255,255,255,0.45)', padding: '7px 8px', fontWeight: 900, textAlign: 'center', whiteSpace: 'nowrap' }}>
                            {r.bus_code}
                          </td>
                          <td style={{ border: '1px solid rgba(255,255,255,0.45)', padding: '7px 8px', fontWeight: 800 }}>
                            {String(r.route_label || '').toUpperCase()}
                            <div style={{ fontSize: '10.5px', fontWeight: 600, color: '#cbd5e1', marginTop: '2px' }}>
                              <Users size={11} style={{ verticalAlign: 'middle' }} /> {t(`${r.passenger_count || 0}/${r.seat_capacity || 45} Pax`)}
                              {r.driver_name ? ` • ${r.driver_name}` : ''}
                            </div>
                          </td>
                          <td style={{ border: '1px solid rgba(255,255,255,0.45)', padding: '7px 8px', textAlign: 'center', fontWeight: 700, fontSize: '11px' }}>
                            {t(r.trip_status || r.status)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
