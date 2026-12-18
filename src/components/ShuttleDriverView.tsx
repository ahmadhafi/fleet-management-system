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
  X,
} from 'lucide-react';
import { apiRequest, getStoredToken } from '../api';
import { useAppLanguage } from '../utils/i18n';
import { DisplayModeToggle } from './DisplayModeToggle';
import { LanguageSwitcher } from './LanguageSwitcher';
import { MapView, type ShuttleMapOverlay, type ShuttleStopMapPin } from './MapView';
import { openPrintableHtmlDocument } from './ReceiptReportSheet';
import { QrCodeSvg, buildPrintableRouteQrHtml } from './QrCodeSvg';
import { SamsungBusLogo } from './SamsungBusLogo';
import { EmptyState, StatusBadge } from './ui';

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
  const [qrScannerError, setQrScannerError] = useState<string>('');
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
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
  const [routeQrs, setRouteQrs] = useState<Array<{ corridor_code: string; corridor_name: string; route_qr_code: string; stop_names: string[] }>>([]);
  const [selectedRouteQrCode, setSelectedRouteQrCode] = useState<string>('');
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
        const preferredCorr =
          nextRuns.find((r) => r.trip_status === 'IN_PROGRESS')?.corridor_code ||
          nextRuns[0]?.corridor_code ||
          nextBus?.default_corridor_code ||
          nextQrs[0]?.corridor_code ||
          '';
        setSelectedRouteQrCode((prev) => prev || String(preferredCorr || ''));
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
    const id = window.setInterval(() => loadMyRuns(true), 30_000);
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

  const nextStop = useMemo(() => {
    if (!activeRun || !Array.isArray(activeRun.ordered_stops)) return null;
    return activeRun.ordered_stops.find((st: any) => !st.is_reached && Number(st.is_hub) !== 1) || activeRun.ordered_stops.find((st: any) => !st.is_reached) || null;
  }, [activeRun]);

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

  useEffect(() => {
    if (!qrScannerRunId) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let scanTimer: number | null = null;
    setQrScannerError('');

    const startCamera = async () => {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          setQrScannerError(t('Camera access unavailable on this browser. Type ticket code manually.'));
          return;
        }
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (cancelled) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        if (qrVideoRef.current) {
          qrVideoRef.current.srcObject = stream;
          await qrVideoRef.current.play().catch(() => {});
        }
        const DetectorCtor = (window as any).BarcodeDetector;
        if (!DetectorCtor) {
          setQrScannerError(t('Live QR auto-detect is not supported on this browser; type the GF-SHT code shown below the QR.'));
          return;
        }
        const detector = new DetectorCtor({ formats: ['qr_code'] });
        let handled = false;
        scanTimer = window.setInterval(async () => {
          if (cancelled || handled || !qrVideoRef.current || qrVideoRef.current.readyState < 2) return;
          try {
            const codes = await detector.detect(qrVideoRef.current);
            const raw = codes?.[0]?.rawValue ? String(codes[0].rawValue).trim() : '';
            if (raw && !handled) {
              handled = true;
              const targetRunId = qrScannerRunId;
              setQrScannerRunId(null);
              setTicketScanCode(raw);
              await handleMarkAttendance(targetRunId, { ticket_code: raw, attendance_status: 'BOARDED' });
            }
          } catch {}
        }, 450);
      } catch (err: any) {
        setQrScannerError(err?.message || t('Unable to open camera for QR scanning.'));
      }
    };
    startCamera();

    return () => {
      cancelled = true;
      if (scanTimer !== null) window.clearInterval(scanTimer);
      if (stream) stream.getTracks().forEach((tr) => tr.stop());
    };
  }, [qrScannerRunId]);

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
    const stopPins: ShuttleStopMapPin[] = (activeRun?.ordered_stops || []).map((st: any, idx: number) => ({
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
  }, [activeRun, bus, effectiveBusId, effectiveBusCode, myCoords, gpsOnline, nextStop, user?.nickname]);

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
                  {t('Drive Bus')} {ab.bus_code} ({ab.seat_capacity}p)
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

      {/* Next Main-Road Stop 1-Tap External Navigation */}
      {nextStop && (
        <div
          className="gf-card-flat"
          style={{
            background: '#0f172a',
            color: '#ffffff',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px',
          }}
        >
          <div>
            <div style={{ fontSize: '11px', fontWeight: 800, color: '#93c5fd', textTransform: 'uppercase' }}>
              {t('Next Approved Main-Road Stop')}
            </div>
            <div style={{ fontSize: '15px', fontWeight: 900 }}>{nextStop.name}</div>
            <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
              {nextStop.road_name} • {nextStop.pax_count || 0} {t('Passengers')}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <a
              href={`https://www.google.com/maps/dir/?api=1&destination=${nextStop.latitude},${nextStop.longitude}&travelmode=driving`}
              target="_blank"
              rel="noreferrer"
              className="gf-btn gf-btn-primary gf-btn-sm pressable"
              style={{ textDecoration: 'none' }}
            >
              <Navigation size={14} /> Google Maps
            </a>
            <a
              href={`https://waze.com/ul?ll=${nextStop.latitude},${nextStop.longitude}&navigate=yes`}
              target="_blank"
              rel="noreferrer"
              className="gf-btn gf-btn-secondary gf-btn-sm pressable"
              style={{ textDecoration: 'none' }}
            >
              Waze
            </a>
          </div>
        </div>
      )}

      {/* Fixed Route Boarding QR Card (Permanent per route — Driver prints or expands for passengers to scan) */}
      {routeQrs.length > 0 && (() => {
        const activeQrObj =
          routeQrs.find((q) => String(q.corridor_code).toUpperCase() === String(selectedRouteQrCode).toUpperCase()) ||
          routeQrs[0];
        const printPoster = () => {
          openPrintableHtmlDocument(
            buildPrintableRouteQrHtml({
              routeQrCode: activeQrObj.route_qr_code,
              corridorCode: activeQrObj.corridor_code,
              corridorName: activeQrObj.corridor_name,
              busCode: bus?.bus_code || null,
              stopNames: activeQrObj.stop_names || [],
            }),
            { title: `Route QR - ${activeQrObj.corridor_name}` }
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
                value={activeQrObj.corridor_code}
                onChange={(e) => setSelectedRouteQrCode(e.target.value)}
              >
                {routeQrs.map((q) => (
                  <option key={q.corridor_code} value={q.corridor_code}>
                    {q.corridor_name}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <QrCodeSvg
                value={activeQrObj.route_qr_code}
                size={88}
                label={`Route QR ${activeQrObj.corridor_name}`}
                modalTitle={activeQrObj.corridor_name}
                modalSubtitle={t('Passengers scan this fixed Route QR when boarding')}
                onPrint={printPoster}
              />
              <div style={{ flex: 1, minWidth: '180px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                <div style={{ fontWeight: 900, fontSize: '14px', color: 'var(--color-text-primary)' }}>
                  {activeQrObj.corridor_name}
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
                    <div
                      id="shuttle-qr-scanner-panel"
                      style={{
                        padding: '10px',
                        borderRadius: '10px',
                        background: '#0f172a',
                        color: '#ffffff',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <QrCode size={14} color="#93c5fd" /> {t('Point camera at Passenger QR Boarding Pass')}
                        </strong>
                        <button
                          type="button"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          style={{ minHeight: '26px', padding: '0 8px' }}
                          onClick={() => setQrScannerRunId(null)}
                        >
                          <X size={13} /> {t('Close')}
                        </button>
                      </div>
                      <video
                        ref={qrVideoRef}
                        muted
                        playsInline
                        style={{ width: '100%', maxHeight: '220px', borderRadius: '8px', background: '#000000', objectFit: 'cover' }}
                      />
                      {qrScannerError && (
                        <div style={{ fontSize: '11.5px', color: '#fcd34d', fontWeight: 700 }}>{qrScannerError}</div>
                      )}
                    </div>
                  )}

                  {/* Stop-by-Stop Passenger Manifest with 1-Tap Boarded / No-Show */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {(run.ordered_stops || []).map((st: any) => (
                      <div
                        key={st.id}
                        style={{
                          padding: '8px 10px',
                          borderRadius: '8px',
                          background: st.is_reached ? '#f1f5f9' : '#ebf5ff',
                          border: `1px solid ${st.is_reached ? '#cbd5e1' : '#bfdbfe'}`,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <div>
                            <div style={{ fontWeight: 800, fontSize: '12.5px' }}>
                              {st.stop_index + 1}. {st.name} ({st.pax_count || 0} Pax)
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
                    ))}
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
