import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  LocateFixed,
  LogOut,
  Navigation,
  Play,
  Printer,
  QrCode,
  Radio,
  RefreshCw,
  User,
  Users,
} from 'lucide-react';
import { apiRequest, getStoredToken } from '../api';
import { useAppLanguage } from '../utils/i18n';
import { DisplayModeToggle } from './DisplayModeToggle';
import { LanguageSwitcher } from './LanguageSwitcher';
import { MapView, type ShuttleMapOverlay, type ShuttleStopMapPin } from './MapView';
import { openPrintableHtmlDocument } from './ReceiptReportSheet';
import { QrCodeSvg, buildPrintableRouteQrHtml } from './QrCodeSvg';
import { QrCameraScanner } from './QrCameraScanner';
import { SamsungBusLogo } from './SamsungBusLogo';
import { EmptyState, StatusBadge } from './ui';
import { formatBusCodeWithCapacity } from '../utils/shuttleRouting';

interface ShuttleDriverViewProps {
  user: any;
  myCoords?: { lat: number; lon: number; accuracy?: number } | null;
  locatingUser?: boolean;
  gpsOnline: boolean;
  onToggleGpsOnline: (online: boolean) => void;
  onLocateMe: () => void;
  onOpenProfile: () => void;
  onSignOut: () => void;
  onActiveTripStateChange?: (inProgress: boolean) => void;
}

type DriverStopAction = 'PICKUP' | 'DROPOFF' | 'PASS_THROUGH';

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistanceMeters(meters: number | null): string | null {
  if (meters == null || !Number.isFinite(meters)) return null;
  if (meters < 1000) return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

function resolveStopAction(st: any, direction?: string): DriverStopAction {
  const raw = String(st?.stop_action || '').toUpperCase();
  if (raw === 'PICKUP' || raw === 'DROPOFF' || raw === 'PASS_THROUGH') {
    return raw as DriverStopAction;
  }
  const isHub = Number(st?.is_hub) === 1;
  const dir = String(direction || 'OUTBOUND').toUpperCase();
  const pax = Number(st?.pax_count || 0);
  if (isHub) return dir === 'OUTBOUND' ? 'PICKUP' : 'DROPOFF';
  if (pax <= 0) return 'PASS_THROUGH';
  return dir === 'OUTBOUND' ? 'DROPOFF' : 'PICKUP';
}

function buildMultiStopGoogleMapsUrl(
  stops: Array<{ latitude: number; longitude: number }>,
  originCoords?: { lat: number; lon: number } | null
): string | null {
  const valid = stops.filter(
    (s) => Number.isFinite(Number(s.latitude)) && Number.isFinite(Number(s.longitude))
  );
  if (valid.length === 0) return null;
  const dest = valid[valid.length - 1];
  // Google Maps supports up to 9 intermediate waypoints reliably across mobile & web
  const waypoints = valid.slice(0, -1).slice(0, 9);
  const params = new URLSearchParams({
    api: '1',
    destination: `${Number(dest.latitude)},${Number(dest.longitude)}`,
    travelmode: 'driving',
  });
  if (originCoords && Number.isFinite(originCoords.lat) && Number.isFinite(originCoords.lon)) {
    params.set('origin', `${originCoords.lat},${originCoords.lon}`);
  }
  if (waypoints.length > 0) {
    params.set(
      'waypoints',
      waypoints.map((w) => `${Number(w.latitude)},${Number(w.longitude)}`).join('|')
    );
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export const ShuttleDriverView: React.FC<ShuttleDriverViewProps> = ({
  user,
  myCoords = null,
  locatingUser = false,
  gpsOnline,
  onToggleGpsOnline,
  onLocateMe,
  onOpenProfile,
  onSignOut,
  onActiveTripStateChange,
}) => {
  const { t } = useAppLanguage();
  const [bus, setBus] = useState<any | null>(null);
  const [availableBuses, setAvailableBuses] = useState<any[]>([]);
  const [linkedBusId, setLinkedBusId] = useState<number | null>(null);
  const [isFlexiblePoolDriver, setIsFlexiblePoolDriver] = useState<boolean>(false);
  const [runs, setRuns] = useState<any[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [mapExpanded, setMapExpanded] = useState<boolean>(false);
  const [ticketScanCode, setTicketScanCode] = useState<string>('');
  const [qrScannerRunId, setQrScannerRunId] = useState<number | null>(null);
  const [incidentOpenRunId, setIncidentOpenRunId] = useState<number | null>(null);
  const [incidentForm, setIncidentForm] = useState<{
    incident_status: 'DELAYED' | 'BREAKDOWN' | 'RESOLVED';
    delay_minutes: string;
    delay_reason: string;
    replacement_plate: string;
  }>({
    incident_status: 'DELAYED',
    delay_minutes: '15',
    delay_reason: '',
    replacement_plate: '',
  });
  const [banner, setBanner] = useState<{ type: 'success' | 'info' | 'danger'; text: string } | null>(null);
  const [routeQrs, setRouteQrs] = useState<Array<{ route_code: string; route_name: string; default_bus_code?: string | null; corridor_code: string; corridor_name: string; route_qr_code: string; stop_names: string[] }>>([]);
  const [selectedRouteQrCode, setSelectedRouteQrCode] = useState<string>('');
  const [showAllRouteStops, setShowAllRouteStops] = useState<boolean>(false);
  const [highlightedStopId, setHighlightedStopId] = useState<number | null>(null);
  const approachingAlertedRef = useRef<Set<string>>(new Set());
  const sseDebounceRef = useRef<number | null>(null);

  const loadMyRuns = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [res, qrRes] = await Promise.all([
          apiRequest('/api/shuttle/driver/my-runs'),
          apiRequest('/api/shuttle/route-qrs').catch(() => ({ routeQrs: [] })),
        ]);
        const nextBus = res.bus || null;
        const nextRuns: any[] = res.runs || [];
        const nextQrs = qrRes.routeQrs || [];
        setBus(nextBus);
        setAvailableBuses(res.availableBuses || []);
        setLinkedBusId(res.linked_bus_id ? Number(res.linked_bus_id) : null);
        setIsFlexiblePoolDriver(Boolean(res.is_flexible_pool_driver));
        setRuns(nextRuns);
        setRouteQrs(nextQrs);
        const activeRun = nextRuns.find((r) => r.trip_status === 'IN_PROGRESS') || nextRuns[0];
        const busCodeHint = String(activeRun?.bus_code || nextBus?.bus_code || '').toUpperCase();
        const matchedQr =
          nextQrs.find((q: any) => busCodeHint && String(q.default_bus_code || '').toUpperCase() === busCodeHint) ||
          nextQrs.find((q: any) => activeRun?.corridor_code && q.corridor_code === activeRun.corridor_code) ||
          nextQrs[0];
        setSelectedRouteQrCode((prev) => prev || String(matchedQr?.route_code || ''));
        const anyInProgress = nextRuns.some((r) => r.trip_status === 'IN_PROGRESS');
        onActiveTripStateChange?.(anyInProgress);
        if (nextRuns.length > 0) {
          setSelectedRunId((prev) =>
            prev && nextRuns.some((r) => Number(r.id) === Number(prev))
              ? prev
              : Number((nextRuns.find((r) => r.trip_status === 'IN_PROGRESS') || nextRuns[0]).id)
          );
        }
      } catch (err: any) {
        if (!silent) {
          setBanner({ type: 'danger', text: err?.message || 'Unable to load assigned shuttle bus runs.' });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [onActiveTripStateChange]
  );

  useEffect(() => {
    loadMyRuns(false);
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadMyRuns(true);
    }, 30_000);
    const onShuttleEvent = () => {
      if (sseDebounceRef.current !== null) return;
      sseDebounceRef.current = window.setTimeout(() => {
        sseDebounceRef.current = null;
        loadMyRuns(true);
      }, 600);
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
  }, [loadMyRuns]);

  const activeRun = useMemo(
    () => runs.find((r) => Number(r.id) === Number(selectedRunId)) || runs[0] || null,
    [runs, selectedRunId]
  );

  const effectiveBusId = activeRun?.bus_id ? Number(activeRun.bus_id) : bus?.id ? Number(bus.id) : null;
  const effectiveBusCode = activeRun?.bus_code || bus?.bus_code || user?.shuttle_bus_code || null;

  // Keep native Android APK background GPS service synced with the driver's flexibly active bus
  useEffect(() => {
    try {
      const nativeBridge = (window as any)?.GalaxyFleetNative;
      if (nativeBridge && typeof nativeBridge.setShuttleBusId === 'function') {
        nativeBridge.setShuttleBusId(effectiveBusId ? Number(effectiveBusId) : 0);
      }
    } catch {}
  }, [effectiveBusId]);

  const enrichedActiveStops = useMemo(() => {
    if (!activeRun || !Array.isArray(activeRun.ordered_stops)) return [];
    const driverLat = myCoords?.lat ?? activeRun?.bus_last_lat ?? bus?.last_lat;
    const driverLon = myCoords?.lon ?? activeRun?.bus_last_lon ?? bus?.last_lon;
    return activeRun.ordered_stops.map((st: any, idx: number) => {
      const action = resolveStopAction(st, activeRun.direction);
      const distMeters =
        driverLat != null &&
        driverLon != null &&
        Number.isFinite(Number(st.latitude)) &&
        Number.isFinite(Number(st.longitude))
          ? haversineMeters(Number(driverLat), Number(driverLon), Number(st.latitude), Number(st.longitude))
          : null;
      return {
        ...st,
        seq: idx + 1,
        stop_action: action,
        distance_meters: distMeters,
        distance_text: formatDistanceMeters(distMeters),
        boarded_pax_count:
          typeof st.boarded_pax_count === 'number'
            ? st.boarded_pax_count
            : Array.isArray(st.passengers)
            ? st.passengers
                .filter((p: any) => String(p.attendance_status || p.status || '').toUpperCase() === 'BOARDED')
                .reduce((a: number, p: any) => a + Math.max(1, Number(p.passenger_count || 1)), 0)
            : 0,
      };
    });
  }, [activeRun, myCoords, bus?.last_lat, bus?.last_lon]);

  // Prioritize unreached active (non-pass-through) stops so driver never stops at empty 0-pax stops
  const nextStop = useMemo(() => {
    if (enrichedActiveStops.length === 0) return null;
    return (
      enrichedActiveStops.find(
        (st: any) => !st.is_reached && Number(st.is_hub) !== 1 && st.stop_action !== 'PASS_THROUGH'
      ) ||
      enrichedActiveStops.find((st: any) => !st.is_reached && st.stop_action !== 'PASS_THROUGH') ||
      enrichedActiveStops.find((st: any) => !st.is_reached && Number(st.is_hub) !== 1) ||
      enrichedActiveStops.find((st: any) => !st.is_reached) ||
      null
    );
  }, [enrichedActiveStops]);

  const approachingStop = useMemo(() => {
    if (!activeRun || enrichedActiveStops.length === 0) return null;
    const candidates = enrichedActiveStops.filter(
      (st: any) =>
        !st.is_reached &&
        st.stop_action !== 'PASS_THROUGH' &&
        st.distance_meters != null &&
        st.distance_meters <= 300
    );
    if (candidates.length === 0) return null;
    return candidates.sort((a: any, b: any) => (a.distance_meters ?? 9999) - (b.distance_meters ?? 9999))[0];
  }, [activeRun, enrichedActiveStops]);

  // Trigger a single subtle vibration when entering <=300m of an active stop during an in-progress run
  useEffect(() => {
    if (!approachingStop || !activeRun || activeRun.trip_status !== 'IN_PROGRESS') return;
    const key = `${activeRun.id}:${approachingStop.id}`;
    if (approachingAlertedRef.current.has(key)) return;
    approachingAlertedRef.current.add(key);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([160, 80, 160]);
      }
    } catch {}
  }, [approachingStop, activeRun]);

  const multiStopMapsUrl = useMemo(() => {
    const remainingActive = enrichedActiveStops.filter(
      (st: any) => !st.is_reached && st.stop_action !== 'PASS_THROUGH'
    );
    const list = remainingActive.length > 0 ? remainingActive : enrichedActiveStops.filter((st: any) => !st.is_reached);
    return buildMultiStopGoogleMapsUrl(list, myCoords);
  }, [enrichedActiveStops, myCoords]);

  const scrollToManifestStop = useCallback((runId: number, stopId: number) => {
    setHighlightedStopId(stopId);
    const el = document.getElementById(`shuttle-manifest-stop-${runId}-${stopId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    window.setTimeout(() => {
      setHighlightedStopId((cur) => (cur === stopId ? null : cur));
    }, 2600);
  }, []);

  const handleSwitchBus = async (nextBusIdStr: string) => {
    setBusy(true);
    try {
      const nextBusId = nextBusIdStr ? Number(nextBusIdStr) : null;
      const res = await apiRequest('/api/shuttle/driver/switch-bus', {
        method: 'POST',
        body: JSON.stringify({ shuttle_bus_id: nextBusId }),
      });
      setBanner({
        type: 'success',
        text: res.bus
          ? `${t('Active operating bus switched to')} ${res.bus.bus_code}.`
          : t('Switched to Flexible Pool mode (follow FM/Admin per-run placement).'),
      });
      await loadMyRuns(true);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || t('Failed to switch active bus.') });
    } finally {
      setBusy(false);
    }
  };

  const handleReportIncident = async (runId: number) => {
    setBusy(true);
    try {
      const res = await apiRequest(`/api/shuttle/runs/${runId}/incident`, {
        method: 'POST',
        body: JSON.stringify({
          incident_status: incidentForm.incident_status,
          delay_minutes: incidentForm.incident_status === 'RESOLVED' ? 0 : Number(incidentForm.delay_minutes || 0),
          delay_reason: incidentForm.delay_reason.trim() || undefined,
          replacement_plate: incidentForm.replacement_plate.trim() || undefined,
        }),
      });
      setIncidentOpenRunId(null);
      setBanner({
        type: 'success',
        text: `${t('Alert broadcast sent to')} ${res.notifiedPassengers || 0} ${t('passengers & Fleet Manager.')}`,
      });
      await loadMyRuns(true);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || t('Failed to send bus incident alert.') });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleOnline = async () => {
    const nextState = !gpsOnline;
    setBusy(true);
    try {
      await apiRequest('/api/shuttle/driver/status', {
        method: 'POST',
        body: JSON.stringify({
          shuttle_bus_id: effectiveBusId || undefined,
          is_online: nextState,
          latitude: myCoords?.lat,
          longitude: myCoords?.lon,
        }),
      });
      onToggleGpsOnline(nextState);
      setBanner({
        type: 'success',
        text: nextState ? t('Shuttle Bus GPS sharing is ONLINE') : t('Shuttle Bus GPS sharing paused'),
      });
      await loadMyRuns(true);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Failed to update bus GPS online state.' });
    } finally {
      setBusy(false);
    }
  };

  const handleStartRun = async (runId: number) => {
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/runs/${runId}/start`, {
        method: 'POST',
        body: JSON.stringify({
          latitude: myCoords?.lat,
          longitude: myCoords?.lon,
        }),
      });
      onToggleGpsOnline(true);
      setBanner({ type: 'success', text: t('Shuttle Bus trip started! Passengers notified with live GPS.') });
      await loadMyRuns(true);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Failed to start shuttle run.' });
    } finally {
      setBusy(false);
    }
  };

  const handleReachStop = async (runId: number, stopId: number) => {
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/runs/${runId}/reach-stop`, {
        method: 'POST',
        body: JSON.stringify({ stop_id: stopId }),
      });
      await loadMyRuns(true);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Failed to mark stop reached.' });
    } finally {
      setBusy(false);
    }
  };

  const handleMarkAttendance = async (
    runId: number,
    payload: { order_id?: number; ticket_code?: string; attendance_status: 'BOARDED' | 'NO_SHOW' }
  ) => {
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/runs/${runId}/attendance`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (payload.ticket_code) setTicketScanCode('');
      setBanner({
        type: 'success',
        text: payload.attendance_status === 'BOARDED' ? t('Passenger checked in (Boarded).') : t('Passenger marked as No-Show.'),
      });
      await loadMyRuns(true);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || t('Failed to record boarding attendance.') });
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteRun = async (runId: number) => {
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/runs/${runId}/complete`, { method: 'POST' });
      setBanner({ type: 'success', text: t('Shuttle Bus run completed safely.') });
      await loadMyRuns(true);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Failed to complete shuttle run.' });
    } finally {
      setBusy(false);
    }
  };

  const handleOpenManifestPdf = async (waveId: number, runBusId?: number | null, runBusCode?: string | null) => {
    try {
      const tok = getStoredToken();
      const targetBusId = runBusId || effectiveBusId;
      const targetBusCode = runBusCode || effectiveBusCode || 'shuttle';
      const busParam = targetBusId ? `bus_id=${targetBusId}&` : '';
      const resp = await fetch(`/api/shuttle/waves/${waveId}/manifest-pdf?${busParam}format=html`, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : {},
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const html = await resp.text();
      openPrintableHtmlDocument(html, {
        title: `Manifest Penumpang Bus ${targetBusCode}`,
        pdfUrl: `/api/shuttle/waves/${waveId}/manifest-pdf?${busParam}format=pdf`,
        pdfFilename: `manifest_${String(targetBusCode).replace(/\s+/g, '_')}.pdf`,
      });
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Failed to open passenger manifest.' });
    }
  };

  const shuttleOverlay = useMemo<ShuttleMapOverlay>(() => {
    const busLat = myCoords?.lat ?? activeRun?.bus_last_lat ?? bus?.last_lat;
    const busLon = myCoords?.lon ?? activeRun?.bus_last_lon ?? bus?.last_lon;
    const stopPins: ShuttleStopMapPin[] = enrichedActiveStops.map((st: any, idx: number) => ({
      id: st.id,
      name: st.name,
      shortLabel: st.short_label,
      roadName: st.road_name,
      roadType: st.road_type,
      lat: Number(st.latitude),
      lon: Number(st.longitude),
      isHub: Number(st.is_hub) === 1,
      isReached: Boolean(st.is_reached),
      isHighlighted: nextStop && Number(nextStop.id) === Number(st.id),
      sequenceOrder: idx + 1,
      paxCount: st.pax_count || undefined,
      stopAction: st.stop_action,
      boardedCount: typeof st.boarded_pax_count === 'number' ? st.boarded_pax_count : undefined,
    }));

    return {
      stops: stopPins,
      buses:
        (effectiveBusId || bus) && busLat != null && busLon != null
          ? [
              {
                id: Number(effectiveBusId || bus?.id || 0),
                busCode: String(effectiveBusCode || 'SHUTTLE'),
                routeLabel: activeRun?.route_label || bus?.default_route_label,
                driverName: user?.nickname,
                lat: Number(busLat),
                lon: Number(busLon),
                isOnline: gpsOnline,
                tripStatus: activeRun?.trip_status || 'STANDBY',
                lastGpsAt: activeRun?.bus_last_gps_at || bus?.last_gps_at || new Date().toISOString(),
              },
            ]
          : [],
      routeGeometry: activeRun?.geometry || null,
      fitKey: `drv-run-${activeRun?.id || 0}-${stopPins.length}`,
    };
  }, [activeRun, enrichedActiveStops, bus, effectiveBusId, effectiveBusCode, myCoords, gpsOnline, nextStop, user?.nickname]);

  const busLabel = effectiveBusCode || t('Flexible Pool');

  return (
    <div id="shuttle-driver-view" style={{ maxWidth: '920px', margin: '0 auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Dedicated Bus Driver Header */}
      <header
        className="gf-card-flat"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
          padding: '10px 14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <SamsungBusLogo size={32} />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
              <span style={{ background: '#0072de', color: '#ffffff', fontWeight: 900, fontSize: '12px', padding: '2px 8px', borderRadius: '6px' }}>
                {effectiveBusCode ? `BUS ${busLabel}` : busLabel}
              </span>
              {isFlexiblePoolDriver && <StatusBadge label={t('Flexible Driver')} tone="amber" />}
              <strong style={{ fontSize: '15px' }}>{user?.nickname}</strong>
            </div>
            <div className="type-caption">
              {activeRun?.route_label || bus?.default_route_label || t('Shuttle Bus Driver Console')} • {t('Stays signed in')}
            </div>
          </div>
          {availableBuses.length > 0 && (
            <select
              id="shuttle-driver-switch-bus-select"
              aria-label={t('Active Operating Bus')}
              className="gf-select"
              style={{ height: '32px', padding: '2px 8px', fontSize: '12px', fontWeight: 700, width: 'auto', minWidth: '170px' }}
              value={linkedBusId || ''}
              disabled={busy}
              onChange={(e) => handleSwitchBus(e.target.value)}
            >
              <option value="">{t('Flexible Pool (Follow FM Dispatch)')}</option>
              {availableBuses.map((ab) => (
                <option key={ab.id} value={ab.id}>
                  {t('Drive Bus')} {formatBusCodeWithCapacity(ab.bus_code, ab.seat_capacity)}
                </option>
              ))}
            </select>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <button
            id="shuttle-driver-gps-toggle-btn"
            type="button"
            className={`gf-btn gf-btn-sm pressable ${gpsOnline ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
            disabled={busy}
            onClick={handleToggleOnline}
          >
            <Radio size={14} /> {gpsOnline ? t('GPS Online') : t('GPS Standby')}
          </button>
          <button
            type="button"
            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
            onClick={onLocateMe}
            disabled={locatingUser}
          >
            <LocateFixed size={14} />
          </button>
          <DisplayModeToggle variant="icon" id="shuttle-driver-display-toggle" />
          <LanguageSwitcher compact />
          <button
            type="button"
            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
            onClick={onOpenProfile}
          >
            <User size={14} /> {t('Profile')}
          </button>
          <button
            id="shuttle-driver-signout-btn"
            type="button"
            className="gf-btn gf-btn-outline-danger gf-btn-sm pressable"
            onClick={onSignOut}
          >
            <LogOut size={14} /> {t('Sign Out')}
          </button>
        </div>
      </header>

      {banner && (
        <div
          style={{
            padding: '9px 12px',
            borderRadius: '10px',
            fontSize: '12.5px',
            fontWeight: 700,
            background: banner.type === 'danger' ? '#fee2e2' : '#ebf5ff',
            color: banner.type === 'danger' ? '#b91c1c' : '#005bb5',
            border: `1px solid ${banner.type === 'danger' ? '#fecaca' : '#93c5fd'}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} style={{ border: 'none', background: 'transparent', fontWeight: 800, cursor: 'pointer' }}>
            OK
          </button>
        </div>
      )}

      {/* Main-Road Navigation Map (Expandable to Fullscreen) */}
      <div
        id="shuttle-driver-map-canvas"
        className={`gf-map-expandable-wrap ${mapExpanded ? 'is-expanded' : ''}`}
        style={{
          height: mapExpanded ? '100dvh' : '300px',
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
      </div>

      {/* Multi-Stop Driver Route HUD (Shows ALL Pickup / Drop-Off Stops in Sequence + Multi-Stop Navigation) */}
      {activeRun && enrichedActiveStops.length > 0 && (() => {
        const isActiveRunInProgress = activeRun.trip_status === 'IN_PROGRESS';
        const activeStopsOnly = enrichedActiveStops.filter((st: any) => st.stop_action !== 'PASS_THROUGH');
        const passThroughCount = enrichedActiveStops.length - activeStopsOnly.length;
        const reachedActiveCount = activeStopsOnly.filter((st: any) => st.is_reached).length;
        const visibleStops =
          showAllRouteStops || activeStopsOnly.length === 0 ? enrichedActiveStops : activeStopsOnly;

        const renderActionBadge = (action: DriverStopAction, pax: number) => {
          if (action === 'PICKUP') {
            return (
              <span
                style={{
                  background: '#0072de',
                  color: '#ffffff',
                  fontSize: '10px',
                  fontWeight: 900,
                  padding: '2px 7px',
                  borderRadius: '999px',
                  letterSpacing: '0.02em',
                  whiteSpace: 'nowrap',
                }}
              >
                {t('PICKUP')} • {pax} Pax
              </span>
            );
          }
          if (action === 'DROPOFF') {
            return (
              <span
                style={{
                  background: '#4338ca',
                  color: '#ffffff',
                  fontSize: '10px',
                  fontWeight: 900,
                  padding: '2px 7px',
                  borderRadius: '999px',
                  letterSpacing: '0.02em',
                  whiteSpace: 'nowrap',
                }}
              >
                {t('DROP-OFF')} • {pax} Pax
              </span>
            );
          }
          return (
            <span
              style={{
                background: 'rgba(148, 163, 184, 0.22)',
                color: '#cbd5e1',
                fontSize: '10px',
                fontWeight: 800,
                padding: '2px 7px',
                borderRadius: '999px',
                whiteSpace: 'nowrap',
              }}
            >
              {t('PASS-THROUGH (0 Pax)')}
            </span>
          );
        };

        return (
          <div
            id="shuttle-driver-multistop-hud"
            className="gf-card-flat"
            style={{
              background: '#0f172a',
              color: '#ffffff',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              border: '1px solid rgba(59, 130, 246, 0.35)',
            }}
          >
            {/* Approaching Stop Alert Banner (<= 300m) */}
            {approachingStop && (
              <div
                id="shuttle-driver-approaching-alert"
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: 'rgba(245, 158, 11, 0.18)',
                  border: '1.5px solid #f59e0b',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                  <div style={{ fontSize: '11px', fontWeight: 900, color: '#fcd34d', textTransform: 'uppercase' }}>
                    {t('Approaching Stop')} ({approachingStop.distance_text}) —{' '}
                    {approachingStop.stop_action === 'PICKUP' ? t('PICKUP') : t('DROP-OFF')}{' '}
                    {approachingStop.pax_count || 0} Pax
                  </div>
                  <div style={{ fontSize: '14px', fontWeight: 900, color: '#ffffff' }}>
                    {approachingStop.seq}. {approachingStop.name}
                  </div>
                </div>
                {isActiveRunInProgress && !approachingStop.is_reached && (
                  <button
                    type="button"
                    className="gf-btn gf-btn-primary gf-btn-sm pressable"
                    disabled={busy}
                    onClick={() => handleReachStop(Number(activeRun.id), Number(approachingStop.id))}
                  >
                    <CheckCircle2 size={13} /> {t('Mark Reached')}
                  </button>
                )}
              </div>
            )}

            {/* Header Row: Route Stop Progress + Toggle + Navigate All Stops */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <div style={{ fontSize: '11px', fontWeight: 800, color: '#93c5fd', textTransform: 'uppercase' }}>
                  {t('Multi-Stop Route Sequence')} • {activeRun.direction === 'INBOUND' ? t('Pickup Route to Hub') : t('Drop-Off Route from Hub')}
                </div>
                <div style={{ fontSize: '12.5px', color: '#cbd5e1', fontWeight: 700 }}>
                  {reachedActiveCount}/{activeStopsOnly.length} {t('Active Stops Reached')}
                  {passThroughCount > 0 ? ` • ${passThroughCount} ${t('Pass-Through')}` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                {passThroughCount > 0 && (
                  <button
                    id="shuttle-driver-toggle-all-stops"
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    style={{
                      minHeight: '28px',
                      fontSize: '11px',
                      background: '#1e293b',
                      color: '#e2e8f0',
                      border: '1px solid rgba(148, 163, 184, 0.35)',
                    }}
                    onClick={() => setShowAllRouteStops((v) => !v)}
                  >
                    {showAllRouteStops
                      ? `${t('Active Stops Only')} (${activeStopsOnly.length})`
                      : `${t('All Route Stops')} (${enrichedActiveStops.length})`}
                  </button>
                )}
                {multiStopMapsUrl && (
                  <a
                    id="shuttle-driver-nav-all-stops"
                    href={multiStopMapsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="gf-btn gf-btn-primary gf-btn-sm pressable"
                    style={{ textDecoration: 'none', minHeight: '28px', fontSize: '11.5px' }}
                  >
                    <Navigation size={13} /> {t('Navigate All Stops (Google Maps)')}
                  </a>
                )}
              </div>
            </div>

            {/* Highlighted Next Active Stop Bar */}
            {nextStop && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: '#1e293b',
                  border: '1.5px solid #0072de',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: '180px', flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '10.5px', fontWeight: 900, color: '#93c5fd', textTransform: 'uppercase' }}>
                      {t('Next Stop')} #{nextStop.seq}
                    </span>
                    {renderActionBadge(nextStop.stop_action, nextStop.pax_count || 0)}
                    {nextStop.distance_text && (
                      <span style={{ fontSize: '11px', fontWeight: 800, color: '#e2e8f0' }}>
                        • {nextStop.distance_text}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '15px', fontWeight: 900, color: '#ffffff' }}>{nextStop.name}</div>
                  <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
                    {nextStop.road_name}
                    {nextStop.stop_action === 'PICKUP' && (nextStop.pax_count || 0) > 0
                      ? ` • ${nextStop.boarded_pax_count || 0}/${nextStop.pax_count} ${t('Boarded')}`
                      : nextStop.stop_action === 'DROPOFF' && (nextStop.pax_count || 0) > 0
                      ? ` • ${nextStop.pax_count} ${t('Pax to Drop Off')}`
                      : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {isActiveRunInProgress && !nextStop.is_reached && (
                    <button
                      type="button"
                      className="gf-btn gf-btn-primary gf-btn-sm pressable"
                      disabled={busy}
                      onClick={() => handleReachStop(Number(activeRun.id), Number(nextStop.id))}
                    >
                      <CheckCircle2 size={13} /> {t('Mark Reached')}
                    </button>
                  )}
                  <a
                    href={`https://www.google.com/maps/dir/?api=1&destination=${nextStop.latitude},${nextStop.longitude}&travelmode=driving`}
                    target="_blank"
                    rel="noreferrer"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    style={{ textDecoration: 'none', background: '#0f172a', color: '#ffffff', border: '1px solid rgba(148,163,184,0.35)' }}
                  >
                    <Navigation size={13} /> Google Maps
                  </a>
                  <a
                    href={`https://waze.com/ul?ll=${nextStop.latitude},${nextStop.longitude}&navigate=yes`}
                    target="_blank"
                    rel="noreferrer"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    style={{ textDecoration: 'none', background: '#0f172a', color: '#ffffff', border: '1px solid rgba(148,163,184,0.35)' }}
                  >
                    Waze
                  </a>
                </div>
              </div>
            )}

            {/* Complete Ordered Multi-Stop Timeline */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {visibleStops.map((st: any) => {
                const isNext = nextStop && Number(nextStop.id) === Number(st.id);
                const isPassThrough = st.stop_action === 'PASS_THROUGH';
                const stepBg = st.is_reached
                  ? '#475569'
                  : isPassThrough
                  ? '#64748b'
                  : st.stop_action === 'DROPOFF'
                  ? '#4338ca'
                  : '#0072de';
                return (
                  <div
                    key={st.id}
                    id={`shuttle-hud-stop-${st.id}`}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '9px',
                      background: isNext
                        ? 'rgba(0, 114, 222, 0.22)'
                        : st.is_reached
                        ? 'rgba(30, 41, 59, 0.55)'
                        : 'rgba(30, 41, 59, 0.92)',
                      border: isNext
                        ? '1.5px solid #38bdf8'
                        : '1px solid rgba(148, 163, 184, 0.22)',
                      opacity: st.is_reached ? 0.65 : isPassThrough ? 0.72 : 1,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '8px',
                    }}
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => scrollToManifestStop(Number(activeRun.id), Number(st.id))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          scrollToManifestStop(Number(activeRun.id), Number(st.id));
                        }
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '9px',
                        flex: 1,
                        minWidth: '190px',
                        cursor: 'pointer',
                      }}
                    >
                      <div
                        style={{
                          width: '24px',
                          height: '24px',
                          borderRadius: '999px',
                          background: stepBg,
                          color: '#ffffff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '11px',
                          fontWeight: 900,
                          flexShrink: 0,
                        }}
                      >
                        {Number(st.is_hub) === 1 ? 'H' : st.seq}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <span
                            style={{
                              fontWeight: 800,
                              fontSize: '13px',
                              color: '#ffffff',
                              textDecoration: st.is_reached ? 'line-through' : 'none',
                            }}
                          >
                            {st.short_label || st.name}
                          </span>
                          {renderActionBadge(st.stop_action, st.pax_count || 0)}
                          {isNext && !st.is_reached && (
                            <span
                              style={{
                                fontSize: '9.5px',
                                fontWeight: 900,
                                color: '#38bdf8',
                                border: '1px solid #38bdf8',
                                padding: '1px 5px',
                                borderRadius: '6px',
                                textTransform: 'uppercase',
                              }}
                            >
                              {t('NEXT')}
                            </span>
                          )}
                          {st.is_reached && (
                            <span style={{ fontSize: '10px', fontWeight: 800, color: '#94a3b8' }}>
                              • {t('Reached')}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '11px', color: '#cbd5e1', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                          <span>{st.road_name}</span>
                          {st.distance_text && !st.is_reached && <span>• {st.distance_text}</span>}
                          {st.stop_action === 'PICKUP' && (st.pax_count || 0) > 0 && (
                            <span style={{ color: '#93c5fd', fontWeight: 700 }}>
                              • {st.boarded_pax_count || 0}/{st.pax_count} {t('Boarded')}
                            </span>
                          )}
                          {st.stop_action === 'DROPOFF' && (st.pax_count || 0) > 0 && (
                            <span style={{ color: '#c7d2fe', fontWeight: 700 }}>
                              • {st.pax_count} {t('Pax to Drop Off')}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '5px', alignItems: 'center', flexWrap: 'wrap' }}>
                      {isActiveRunInProgress && !st.is_reached && (
                        <button
                          type="button"
                          className="gf-btn gf-btn-primary gf-btn-sm pressable"
                          style={{ minHeight: '26px', padding: '0 8px', fontSize: '11px' }}
                          disabled={busy}
                          onClick={() => handleReachStop(Number(activeRun.id), Number(st.id))}
                        >
                          {t('Mark Reached')}
                        </button>
                      )}
                      {!st.is_reached && (
                        <a
                          href={`https://www.google.com/maps/dir/?api=1&destination=${st.latitude},${st.longitude}&travelmode=driving`}
                          target="_blank"
                          rel="noreferrer"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          style={{
                            textDecoration: 'none',
                            minHeight: '26px',
                            padding: '0 8px',
                            fontSize: '11px',
                            background: '#0f172a',
                            color: '#e2e8f0',
                            border: '1px solid rgba(148,163,184,0.35)',
                          }}
                        >
                          <Navigation size={11} /> {t('Nav')}
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Fixed Route Boarding QR Card (Permanent per route — Driver prints or expands for passengers to scan) */}
      {routeQrs.length > 0 && (() => {
        const activeQrObj =
          routeQrs.find((q) => String(q.route_code).toUpperCase() === String(selectedRouteQrCode).toUpperCase()) ||
          routeQrs[0];
        const printPoster = () => {
          openPrintableHtmlDocument(
            buildPrintableRouteQrHtml({
              routeQrCode: activeQrObj.route_qr_code,
              routeCode: activeQrObj.route_code,
              routeName: activeQrObj.route_name,
              corridorName: activeQrObj.corridor_name,
              busCode: activeQrObj.default_bus_code || bus?.bus_code || null,
              stopNames: activeQrObj.stop_names || [],
            }),
            { title: `Route QR - ${activeQrObj.route_name}` }
          );
        };
        return (
          <div
            id="shuttle-driver-fixed-route-qr-card"
            className="gf-card-flat"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              border: '1.5px solid rgba(0, 114, 222, 0.35)',
              background: 'rgba(0, 114, 222, 0.05)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <div>
                <h2 className="type-title" style={{ margin: 0, fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <QrCode size={16} color="#0072de" />
                  <span>{t('Fixed Route Boarding QR (Show or Print for Passengers)')}</span>
                </h2>
                <div className="type-caption">
                  {t('Tap the QR to expand fullscreen or print it once to display on the bus door.')}
                </div>
              </div>
              <select
                aria-label={t('Select Route QR')}
                className="gf-select"
                style={{ height: '32px', fontSize: '12px', fontWeight: 700, minWidth: '185px', width: 'auto' }}
                value={activeQrObj.route_code}
                onChange={(e) => setSelectedRouteQrCode(e.target.value)}
              >
                {routeQrs.map((q) => (
                  <option key={q.route_code} value={q.route_code}>
                    {q.route_name}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <QrCodeSvg
                value={activeQrObj.route_qr_code}
                size={88}
                label={`Route QR ${activeQrObj.route_name}`}
                modalTitle={activeQrObj.route_name}
                modalSubtitle={t('Passengers scan this fixed Route QR when boarding')}
                onPrint={printPoster}
              />
              <div style={{ flex: 1, minWidth: '180px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                <div style={{ fontWeight: 900, fontSize: '14px', color: 'var(--color-text-primary)' }}>
                  {activeQrObj.route_name}
                </div>
                <div
                  style={{
                    fontFamily: 'monospace',
                    fontSize: '12px',
                    fontWeight: 900,
                    color: '#0072de',
                    wordBreak: 'break-all',
                  }}
                >
                  {activeQrObj.route_qr_code}
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '2px' }}>
                  <button
                    id="shuttle-driver-print-route-qr-btn"
                    type="button"
                    className="gf-btn gf-btn-primary gf-btn-sm pressable"
                    onClick={printPoster}
                  >
                    <Printer size={13} /> {t('Print Route QR')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Assigned Bus Runs & Stop Check-Off */}
      <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 className="type-title" style={{ margin: 0, fontSize: '16px' }}>
            {t('My Assigned Shuttle Runs')} ({runs.length})
          </h2>
          <button type="button" className="gf-btn gf-btn-secondary gf-btn-sm pressable" onClick={() => loadMyRuns(false)}>
            <RefreshCw size={14} /> {t('Refresh')}
          </button>
        </div>

        {loading ? (
          <div style={{ padding: '16px', textAlign: 'center' }}>{t('Loading assigned runs...')}</div>
        ) : runs.length === 0 ? (
          <EmptyState message={t('No published Shuttle Bus runs assigned to your bus yet.')} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {runs.map((run) => {
              const isSelected = Number(activeRun?.id) === Number(run.id);
              const isRunning = run.trip_status === 'IN_PROGRESS';
              const isDone = run.trip_status === 'COMPLETED';
              return (
                <div
                  key={run.id}
                  style={{
                    borderRadius: '12px',
                    padding: '12px',
                    border: `2px solid ${isSelected ? '#0072de' : 'var(--color-border)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <div onClick={() => setSelectedRunId(Number(run.id))} style={{ cursor: 'pointer' }}>
                      <div style={{ fontWeight: 900, fontSize: '14.5px', color: '#0072de', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ background: '#ebf5ff', color: '#005bb5', border: '1px solid #93c5fd', borderRadius: '6px', padding: '1px 6px', fontSize: '11.5px' }}>
                          BUS {run.bus_code}
                        </span>
                        <span>
                          {run.service_date} • {run.departure_time} WIB • {run.route_label}
                        </span>
                      </div>
                      <div className="type-caption">
                        <Users size={12} style={{ verticalAlign: 'middle' }} /> {run.passenger_count || 0}/{run.seat_capacity || 45} {t('Passengers')} • {run.distance_km || 0} km
                        {run.effective_plate ? ` • ${run.effective_plate}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '5px', alignItems: 'center', flexWrap: 'wrap' }}>
                      {run.is_flexible_assignment && <StatusBadge label={t('Flexible Placement')} tone="amber" />}
                      <StatusBadge label={t(run.trip_status)} tone={isRunning ? 'blue' : isDone ? 'neutral' : 'amber'} />
                    </div>
                  </div>

                  {/* Run controls */}
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {run.trip_status === 'SCHEDULED' && (
                      <button
                        id={`shuttle-driver-start-run-${run.id}`}
                        type="button"
                        className="gf-btn gf-btn-primary gf-btn-sm pressable"
                        disabled={busy}
                        onClick={() => handleStartRun(Number(run.id))}
                      >
                        <Play size={14} /> {t('Start Shuttle Trip')}
                      </button>
                    )}
                    {isRunning && (
                      <button
                        id={`shuttle-driver-complete-run-${run.id}`}
                        type="button"
                        className="gf-btn gf-btn-primary gf-btn-sm pressable"
                        disabled={busy}
                        onClick={() => handleCompleteRun(Number(run.id))}
                      >
                        <CheckCircle2 size={14} /> {t('Complete Trip')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                      onClick={() => handleOpenManifestPdf(Number(run.wave_id), run.bus_id, run.bus_code)}
                    >
                      <Printer size={14} /> {t('Manifest PDF')}
                    </button>
                    {!isDone && (
                      <button
                        id={`shuttle-driver-incident-btn-${run.id}`}
                        type="button"
                        className={`gf-btn gf-btn-sm pressable ${
                          ['DELAYED', 'BREAKDOWN'].includes(String(run.incident_status || '')) ? 'gf-btn-outline-danger' : 'gf-btn-secondary'
                        }`}
                        onClick={() => {
                          if (incidentOpenRunId === Number(run.id)) {
                            setIncidentOpenRunId(null);
                          } else {
                            setIncidentForm({
                              incident_status:
                                String(run.incident_status || '') === 'BREAKDOWN'
                                  ? 'BREAKDOWN'
                                  : 'DELAYED',
                              delay_minutes: String(Number(run.delay_minutes || 15)),
                              delay_reason: String(run.delay_reason || ''),
                              replacement_plate: String(run.replacement_plate || ''),
                            });
                            setIncidentOpenRunId(Number(run.id));
                          }
                        }}
                      >
                        <AlertTriangle size={14} /> {t('Report Delay / Breakdown')}
                      </button>
                    )}
                  </div>

                  {/* Active Delay / Breakdown Incident Banner */}
                  {['DELAYED', 'BREAKDOWN'].includes(String(run.incident_status || '').toUpperCase()) && (
                    <div
                      style={{
                        padding: '7px 10px',
                        borderRadius: '8px',
                        background: run.incident_status === 'BREAKDOWN' ? '#fee2e2' : '#fef3c7',
                        color: run.incident_status === 'BREAKDOWN' ? '#991b1b' : '#92400e',
                        border: `1px solid ${run.incident_status === 'BREAKDOWN' ? '#fecaca' : '#fcd34d'}`,
                        fontSize: '12px',
                        fontWeight: 700,
                      }}
                    >
                      <AlertTriangle size={13} style={{ verticalAlign: 'middle', marginRight: '5px' }} />
                      {run.incident_status === 'BREAKDOWN' ? t('Bus Breakdown / Unit Replacement') : t('Bus Delay Alert')}
                      {Number(run.delay_minutes || 0) > 0 ? ` (+${run.delay_minutes} ${t('min')})` : ''}
                      {run.delay_reason ? ` — ${run.delay_reason}` : ''}
                    </div>
                  )}

                  {/* Delay / Breakdown Broadcast Form */}
                  {incidentOpenRunId === Number(run.id) && (
                    <div
                      style={{
                        padding: '10px',
                        borderRadius: '10px',
                        background: 'var(--color-bg-subtle)',
                        border: '1px solid var(--color-border)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '7px',
                      }}
                    >
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: '6px' }}>
                        <select
                          className="gf-select"
                          style={{ height: '32px', fontSize: '12px', fontWeight: 700 }}
                          value={incidentForm.incident_status}
                          onChange={(e) => setIncidentForm((f) => ({ ...f, incident_status: e.target.value as any }))}
                        >
                          <option value="DELAYED">{t('Heavy Traffic / Delayed')}</option>
                          <option value="BREAKDOWN">{t('Bus Breakdown / Need Replacement')}</option>
                          <option value="RESOLVED">{t('Back on Track (Clear Alert)')}</option>
                        </select>
                        <input
                          type="number"
                          min={0}
                          max={240}
                          className="gf-input"
                          style={{ height: '32px', fontSize: '12px' }}
                          placeholder="+Min"
                          disabled={incidentForm.incident_status === 'RESOLVED'}
                          value={incidentForm.delay_minutes}
                          onChange={(e) => setIncidentForm((f) => ({ ...f, delay_minutes: e.target.value }))}
                        />
                      </div>
                      <input
                        type="text"
                        className="gf-input"
                        style={{ height: '32px', fontSize: '12px' }}
                        placeholder={t('Reason (e.g. Macet Tol Cikarang KM 31 / Ganti bus cadangan)')}
                        value={incidentForm.delay_reason}
                        onChange={(e) => setIncidentForm((f) => ({ ...f, delay_reason: e.target.value }))}
                      />
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <input
                          type="text"
                          className="gf-input"
                          style={{ flex: '1 1 140px', height: '32px', fontSize: '12px' }}
                          placeholder={t('Substitute bus plate (optional)')}
                          value={incidentForm.replacement_plate}
                          onChange={(e) => setIncidentForm((f) => ({ ...f, replacement_plate: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="gf-btn gf-btn-primary gf-btn-sm pressable"
                          disabled={busy}
                          onClick={() => handleReportIncident(Number(run.id))}
                        >
                          {t('Broadcast Alert')}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Quick Ticket Code & Camera QR Scanner Check-In Bar */}
                  {!isDone && (
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        type="text"
                        className="gf-input"
                        style={{ flex: '1 1 140px', height: '32px', padding: '4px 8px', fontSize: '12px' }}
                        placeholder={t('Verify Ticket Code (e.g. GF-SHT-000001)')}
                        value={ticketScanCode}
                        onChange={(e) => setTicketScanCode(e.target.value)}
                      />
                      <button
                        id={`shuttle-driver-scan-qr-${run.id}`}
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        disabled={busy}
                        onClick={() => setQrScannerRunId(Number(run.id))}
                      >
                        <QrCode size={14} /> {t('Scan QR')}
                      </button>
                      <button
                        type="button"
                        className="gf-btn gf-btn-primary gf-btn-sm pressable"
                        disabled={busy || !ticketScanCode.trim()}
                        onClick={() =>
                          handleMarkAttendance(Number(run.id), {
                            ticket_code: ticketScanCode.trim(),
                            attendance_status: 'BOARDED',
                          })
                        }
                      >
                        <CheckCircle2 size={13} /> {t('Check-In Ticket')}
                      </button>
                    </div>
                  )}

                  {qrScannerRunId === Number(run.id) && (
                    <QrCameraScanner
                      id="shuttle-qr-scanner-panel"
                      title={t('Point camera at Passenger QR Boarding Pass')}
                      manualPlaceholder={t('GF-SHT ticket code')}
                      submitLabel={t('Check-In Ticket')}
                      manualValue={ticketScanCode}
                      onManualChange={setTicketScanCode}
                      busy={busy}
                      onClose={() => setQrScannerRunId(null)}
                      onDetected={async (raw) => {
                        const targetRunId = Number(run.id);
                        setQrScannerRunId(null);
                        setTicketScanCode(raw);
                        await handleMarkAttendance(targetRunId, { ticket_code: raw, attendance_status: 'BOARDED' });
                      }}
                    />
                  )}

                  {/* Stop-by-Stop Passenger Manifest with 1-Tap Boarded / No-Show */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {(run.ordered_stops || []).map((st: any) => {
                      const stopAct = resolveStopAction(st, run.direction);
                      const isPass = stopAct === 'PASS_THROUGH';
                      const isFocus = highlightedStopId === Number(st.id);
                      const boardedCnt =
                        typeof st.boarded_pax_count === 'number'
                          ? st.boarded_pax_count
                          : Array.isArray(st.passengers)
                          ? st.passengers
                              .filter((p: any) => String(p.attendance_status || p.status || '').toUpperCase() === 'BOARDED')
                              .reduce((a: number, p: any) => a + Math.max(1, Number(p.passenger_count || 1)), 0)
                          : 0;
                      return (
                      <div
                        key={st.id}
                        id={`shuttle-manifest-stop-${run.id}-${st.id}`}
                        style={{
                          padding: '8px 10px',
                          borderRadius: '8px',
                          background: st.is_reached ? '#f1f5f9' : isPass ? '#f8fafc' : '#ebf5ff',
                          border: isFocus
                            ? '2px solid #0072de'
                            : `1px solid ${st.is_reached ? '#cbd5e1' : isPass ? '#e2e8f0' : '#bfdbfe'}`,
                          opacity: isPass && !isFocus ? 0.78 : 1,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                          transition: 'border-color 0.2s ease',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <div>
                            <div style={{ fontWeight: 800, fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                              <span>
                                {st.stop_index + 1}. {st.name}
                              </span>
                              <span
                                style={{
                                  fontSize: '10px',
                                  fontWeight: 900,
                                  padding: '1.5px 6px',
                                  borderRadius: '999px',
                                  background:
                                    stopAct === 'PICKUP'
                                      ? '#0072de'
                                      : stopAct === 'DROPOFF'
                                      ? '#4338ca'
                                      : '#e2e8f0',
                                  color: stopAct === 'PASS_THROUGH' ? '#475569' : '#ffffff',
                                }}
                              >
                                {stopAct === 'PICKUP'
                                  ? `${t('PICKUP')} • ${st.pax_count || 0} Pax`
                                  : stopAct === 'DROPOFF'
                                  ? `${t('DROP-OFF')} • ${st.pax_count || 0} Pax`
                                  : t('PASS-THROUGH (0 Pax)')}
                              </span>
                              {stopAct === 'PICKUP' && (st.pax_count || 0) > 0 && (
                                <span style={{ fontSize: '11px', fontWeight: 700, color: '#005bb5' }}>
                                  ({boardedCnt}/{st.pax_count} {t('Boarded')})
                                </span>
                              )}
                            </div>
                            <div className="type-caption">{st.road_name}</div>
                          </div>
                          {isRunning && !st.is_reached && (
                            <button
                              id={`shuttle-reach-stop-${run.id}-${st.id}`}
                              type="button"
                              className="gf-btn gf-btn-primary gf-btn-sm pressable"
                              disabled={busy}
                              onClick={() => handleReachStop(Number(run.id), Number(st.id))}
                            >
                              {t('Mark Reached')}
                            </button>
                          )}
                          {st.is_reached && <StatusBadge label={t('Reached')} tone="neutral" />}
                        </div>

                        {Array.isArray(st.passengers) && st.passengers.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            {st.passengers.map((p: any) => {
                              const att = String(p.attendance_status || (p.status === 'BOARDED' ? 'BOARDED' : 'PENDING')).toUpperCase();
                              return (
                                <div
                                  key={p.id}
                                  style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    gap: '6px',
                                    flexWrap: 'wrap',
                                    background: 'var(--color-bg-card)',
                                    padding: '5px 8px',
                                    borderRadius: '7px',
                                    border: '1px solid var(--color-border)',
                                  }}
                                >
                                  <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--color-text-primary)' }}>
                                    {p.passenger_name} {p.ticket_code ? <span style={{ color: '#0072de', fontSize: '11px' }}>({p.ticket_code})</span> : null}
                                  </div>
                                  <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                                    <StatusBadge
                                      label={t(att)}
                                      tone={att === 'BOARDED' ? 'blue' : att === 'NO_SHOW' ? 'red' : 'neutral'}
                                    />
                                    {!isDone && (
                                      <>
                                        <button
                                          type="button"
                                          className={`gf-btn gf-btn-sm pressable ${att === 'BOARDED' ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
                                          style={{ minHeight: '26px', padding: '0 7px', fontSize: '11px' }}
                                          disabled={busy}
                                          onClick={() =>
                                            handleMarkAttendance(Number(run.id), {
                                              order_id: Number(p.id),
                                              attendance_status: 'BOARDED',
                                            })
                                          }
                                        >
                                          {t('Boarded')}
                                        </button>
                                        <button
                                          type="button"
                                          className={`gf-btn gf-btn-sm pressable ${att === 'NO_SHOW' ? 'gf-btn-outline-danger' : 'gf-btn-secondary'}`}
                                          style={{ minHeight: '26px', padding: '0 7px', fontSize: '11px' }}
                                          disabled={busy}
                                          onClick={() =>
                                            handleMarkAttendance(Number(run.id), {
                                              order_id: Number(p.id),
                                              attendance_status: 'NO_SHOW',
                                            })
                                          }
                                        >
                                          {t('No-Show')}
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
