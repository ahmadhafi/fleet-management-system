import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bus,
  CheckCircle2,
  Copy,
  Crosshair,
  Download,
  ExternalLink,
  FileDown,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Loader2,
  Lock,
  MapPin,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Route,
  Save,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  MessageSquare,
  UserPlus,
  Users,
  Wand2,
} from 'lucide-react';
import { apiRequest, getStoredToken } from '../api';
import { useAppLanguage } from '../utils/i18n';
import { MapView, type ShuttleBusMapPin, type ShuttleMapOverlay, type ShuttleStopMapPin } from './MapView';
import { EmptyState, StatusBadge } from './ui';
import { openPrintableHtmlDocument } from './ReceiptReportSheet';
import { QrCodeSvg, buildPrintableRouteQrHtml } from './QrCodeSvg';
import { saveBlobAsFile } from './ReportPreviewModal';
import { ShuttlePoInvoicePanel } from './ShuttlePoInvoicePanel';
import { buildVendorDispatchSummaryText, formatIdr } from '../utils/shuttleBilling';
import type { ShuttleDirection } from '../utils/shuttleCatalog';
import { formatBusCodeWithCapacity, syncBusCodeCapacityLabel } from '../utils/shuttleRouting';

interface ShuttleAdminPanelProps {
  user?: any;
  onStatusBanner?: (banner: { type: 'success' | 'info' | 'danger'; text: string } | null) => void;
}

function getTodayWibDate(): string {
  const wib = new Date(Date.now() + 7 * 3600_000);
  return `${wib.getUTCFullYear()}-${String(wib.getUTCMonth() + 1).padStart(2, '0')}-${String(wib.getUTCDate()).padStart(2, '0')}`;
}

function computeNextWorkdays(baseDateStr: string, count: number): string[] {
  const out: string[] = [];
  const d = new Date(`${baseDateStr}T12:00:00+07:00`);
  if (Number.isNaN(d.getTime())) return out;
  while (out.length < count) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      out.push(d.toISOString().slice(0, 10));
    }
  }
  return out;
}

function formatIndonesianBoardHeading(dateStr: string, departureTime: string): string {
  const dt = new Date(`${dateStr}T12:00:00+07:00`);
  if (Number.isNaN(dt.getTime())) return `${dateStr}, ${departureTime} WIB`.toUpperCase();
  const formatted = dt.toLocaleDateString('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return `${formatted}, ${departureTime} WIB`.toUpperCase();
}

export const ShuttleAdminPanel: React.FC<ShuttleAdminPanelProps> = ({ user, onStatusBanner }) => {
  const { t, lang } = useAppLanguage();
  const isFmOrAdmin = !user || user.role === 'FM' || user.role === 'ADM';
  const [subTab, setSubTab] = useState<
    'SCHEDULE_BOARD' | 'LIVE_GPS' | 'BUSES_DRIVERS' | 'MAIN_ROAD_STOPS' | 'PO_VENDOR' | 'BAP_INVOICE' | 'LOAD_FACTOR'
  >('SCHEDULE_BOARD');
  const [serviceDate, setServiceDate] = useState<string>(getTodayWibDate);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);

  const [corridors, setCorridors] = useState<any[]>([]);
  const [stops, setStops] = useState<any[]>([]);
  const [buses, setBuses] = useState<any[]>([]);
  const [vendors, setVendors] = useState<any[]>([]);
  const [complianceAlerts, setComplianceAlerts] = useState<any[]>([]);
  const [busDrivers, setBusDrivers] = useState<any[]>([]);
  const [waves, setWaves] = useState<any[]>([]);
  const [liveBuses, setLiveBuses] = useState<any[]>([]);
  const [pendingBatches, setPendingBatches] = useState<any[]>([]);
  const [selectedWaveId, setSelectedWaveId] = useState<number | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [focusedLiveBusId, setFocusedLiveBusId] = useState<number | null>(null);
  const [mapExpanded, setMapExpanded] = useState<boolean>(false);
  const [aiMergeData, setAiMergeData] = useState<{ insight: any; waveDecision: any } | null>(null);
  const [aiLoading, setAiLoading] = useState<boolean>(false);
  const [expandedPaxRunKey, setExpandedPaxRunKey] = useState<string | null>(null);

  // Auto-draft tuning + new wave form + FM batch review note
  const [dedicatedThreshold, setDedicatedThreshold] = useState<string>('7');
  const [showAddWave, setShowAddWave] = useState<boolean>(false);
  const [fmReviewNote, setFmReviewNote] = useState<string>('');
  const [newWaveForm, setNewWaveForm] = useState<{ departure_time: string; direction: ShuttleDirection; title: string }>({
    departure_time: '21:00',
    direction: 'OUTBOUND',
    title: 'Pulang OT Malam (21:00)',
  });

  // Editable runs mirror for manual PIC overrides (A1: protected against polling while runsDirty is true)
  const [editableRuns, setEditableRuns] = useState<any[]>([]);
  const [runsDirty, setRunsDirty] = useState<boolean>(false);
  const lastSyncedWaveIdRef = useRef<number | null>(null);
  const [busComplianceDraft, setBusComplianceDraft] = useState<
    Record<
      number,
      {
        bus_code: string;
        driver_user_id: string;
        seat_capacity: string;
        bus_category: 'BIG_BUS' | 'MEDIUM_BUS';
        default_route_label: string;
        stnk_expiry: string;
        kir_expiry: string;
        driver_sim_expiry: string;
        replacement_plate: string;
      }
    >
  >({});

  // Separate Bus Driver login form (Zero-PID: nickname + username only)
  const [driverForm, setDriverForm] = useState({
    nickname: '',
    group_username: '',
    password: '',
    shuttle_bus_id: '',
  });
  const [resetPwdMap, setResetPwdMap] = useState<Record<number, string>>({});

  // New Charter Bus form
  const [busForm, setBusForm] = useState({
    bus_code: '',
    vendor_name: 'Charter Bus',
    vendor_id: '',
    bus_category: 'BIG_BUS' as 'BIG_BUS' | 'MEDIUM_BUS',
    seat_capacity: '45',
    registration_plate: '',
    default_route_label: '',
    default_corridor_code: 'CIKARANG_TAMBUN',
    stnk_expiry: '',
    kir_expiry: '',
    driver_sim_expiry: '',
  });

  const [routeQrs, setRouteQrs] = useState<any[]>([]);
  const [qrBusyId, setQrBusyId] = useState<number | 'create' | null>(null);
  const [qrCreateForm, setQrCreateForm] = useState({
    route_name: '',
    corridor_code: 'CIKARANG_TAMBUN',
    bus_id: '',
  });

  // New Main-Road Stop form
  const [stopForm, setStopForm] = useState({
    corridor_code: 'CIKARANG_TAMBUN',
    name: '',
    short_label: '',
    road_name: '',
    road_type: 'PRIMARY_ARTERIAL' as 'TOLL_EXIT' | 'PRIMARY_ARTERIAL',
    latitude: '',
    longitude: '',
    sequence_order: '35',
    est_minutes_from_hub: '25',
  });
  const [editingStopId, setEditingStopId] = useState<number | null>(null);
  const [editStopForm, setEditStopForm] = useState({
    corridor_code: 'CIKARANG_TAMBUN',
    name: '',
    road_name: '',
    road_type: 'PRIMARY_ARTERIAL' as 'TOLL_EXIT' | 'PRIMARY_ARTERIAL',
    latitude: '',
    longitude: '',
  });
  const [stopSearchQuery, setStopSearchQuery] = useState('');
  const [stopSearchResults, setStopSearchResults] = useState<Array<{ name: string; address: string; lat: number; lon: number }>>([]);
  const [stopSearchBusy, setStopSearchBusy] = useState(false);
  const [editStopSearchQuery, setEditStopSearchQuery] = useState('');
  const [editStopSearchResults, setEditStopSearchResults] = useState<Array<{ name: string; address: string; lat: number; lon: number }>>([]);
  const [editStopSearchBusy, setEditStopSearchBusy] = useState(false);
  const [stopPinPickerMode, setStopPinPickerMode] = useState<'CREATE' | 'EDIT' | null>(null);
  const [stopPinFocusTrigger, setStopPinFocusTrigger] = useState(0);
  const [stopPinReverseInfo, setStopPinReverseInfo] = useState<{ name: string; address: string; lat: number; lon: number } | null>(null);

  const parseCoordsFromText = (raw: string): { lat: number; lon: number } | null => {
    const text = String(raw || '').trim();
    if (!text) return null;
    // Matches Google Maps @lat,lon, ?q=lat,lon, !3dlat!4dlon, or plain "lat, lon"
    const patterns = [
      /@(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/,
      /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
      /[?&](?:q|ll|query)=(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/,
      /^\s*(-?\d+\.\d+)\s*[,\s]\s*(-?\d+\.\d+)\s*$/,
    ];
    for (const rx of patterns) {
      const m = text.match(rx);
      if (m) {
        const lat = Number(m[1]);
        const lon = Number(m[2]);
        if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -11 && lat <= 6 && lon >= 95 && lon <= 141) {
          return { lat, lon };
        }
      }
    }
    return null;
  };

  const applySelectedStopLocation = (
    mode: 'CREATE' | 'EDIT',
    loc: { name: string; address: string; lat: number; lon: number },
    openMapPicker = true
  ) => {
    const latStr = loc.lat.toFixed(6);
    const lonStr = loc.lon.toFixed(6);
    const cleanName = (loc.name || '').trim();
    const cleanRoad = (loc.address || loc.name || '').trim();
    if (mode === 'CREATE') {
      setStopForm((p) => ({
        ...p,
        name: cleanName || p.name,
        road_name: cleanRoad || p.road_name,
        latitude: latStr,
        longitude: lonStr,
      }));
      setStopSearchResults([]);
      setStopSearchQuery(cleanName ? `${cleanName} (${latStr}, ${lonStr})` : `${latStr}, ${lonStr}`);
    } else {
      setEditStopForm((p) => ({
        ...p,
        name: p.name.trim() ? p.name : cleanName,
        road_name: cleanRoad || p.road_name,
        latitude: latStr,
        longitude: lonStr,
      }));
      setEditStopSearchResults([]);
      setEditStopSearchQuery(cleanName ? `${cleanName} (${latStr}, ${lonStr})` : `${latStr}, ${lonStr}`);
    }
    setStopPinReverseInfo({ name: cleanName || `${latStr}, ${lonStr}`, address: cleanRoad, lat: loc.lat, lon: loc.lon });
    if (openMapPicker) {
      setStopPinPickerMode(mode);
      setStopPinFocusTrigger((n) => n + 1);
    }
  };

  const runStopLocationLookup = async (mode: 'CREATE' | 'EDIT', rawInput: string) => {
    const q = String(rawInput || '').trim();
    if (!q) return;
    const setBusyFlag = mode === 'CREATE' ? setStopSearchBusy : setEditStopSearchBusy;
    const setResults = mode === 'CREATE' ? setStopSearchResults : setEditStopSearchResults;
    setBusyFlag(true);
    try {
      // 1. Check if user pasted raw coordinates or a Google Maps URL
      const parsed = parseCoordsFromText(q);
      if (parsed) {
        let revName = `${parsed.lat.toFixed(6)}, ${parsed.lon.toFixed(6)}`;
        let revAddr = revName;
        try {
          const rev = await apiRequest(`/api/geocode/reverse?lat=${parsed.lat}&lon=${parsed.lon}`);
          if (rev?.name) revName = String(rev.name);
          if (rev?.address) revAddr = String(rev.address);
        } catch {
          // keep exact coordinates even if reverse lookup fails
        }
        applySelectedStopLocation(mode, { name: revName, address: revAddr, lat: parsed.lat, lon: parsed.lon }, true);
        notify('success', `${t('Exact coordinates applied')}: ${parsed.lat.toFixed(6)}, ${parsed.lon.toFixed(6)}`);
        return;
      }

      // 2. Otherwise search geocoder biased around SEIN-P Jababeka / Jabodetabek
      const res = await apiRequest(
        `/api/geocode/search?q=${encodeURIComponent(q)}&nearLat=-6.287549&nearLon=107.1356063`
      );
      const list = Array.isArray(res?.results)
        ? res.results
            .filter((r: any) => Number.isFinite(Number(r.lat)) && Number.isFinite(Number(r.lon)))
            .slice(0, 6)
            .map((r: any) => ({
              name: String(r.name || q),
              address: String(r.address || r.name || ''),
              lat: Number(r.lat),
              lon: Number(r.lon),
            }))
        : [];
      setResults(list);
      if (list.length === 0) {
        notify('info', t('No matching place found. Try a broader road/landmark name or use Pin Exact Point on Map.'));
      }
    } catch (err: any) {
      notify('danger', err?.message || t('Location search failed. You can still pin the exact point on the map.'));
    } finally {
      setBusyFlag(false);
    }
  };

  const notify = (type: 'success' | 'info' | 'danger', text: string) => {
    onStatusBanner?.({ type, text });
  };

  const [pendingLateRequests, setPendingLateRequests] = useState<any[]>([]);
  const [pendingBusDrivers, setPendingBusDrivers] = useState<any[]>([]);
  const [pendingBusAssignMap, setPendingBusAssignMap] = useState<Record<number, string>>({});

  const loadAdminShuttleData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [catRes, waveRes, drvRes, liveRes, batchRes, qrRes, lateRes] = await Promise.all([
          apiRequest('/api/shuttle/catalog'),
          apiRequest(`/api/shuttle/waves?service_date=${encodeURIComponent(serviceDate)}`),
          apiRequest('/api/shuttle/bus-drivers').catch(() => ({ busDrivers: [], pendingBusDrivers: [] })),
          apiRequest(`/api/shuttle/live-positions?service_date=${encodeURIComponent(serviceDate)}`).catch(() => ({ buses: [] })),
          apiRequest('/api/shuttle/batch-approvals?status=PENDING_FM_APPROVAL').catch(() => ({ batches: [] })),
          apiRequest('/api/shuttle/route-qrs').catch(() => ({ routeQrs: [] })),
          apiRequest('/api/shuttle/late-requests?status=PENDING').catch(() => ({ requests: [] })),
        ]);
        setRouteQrs(qrRes.routeQrs || []);
        setPendingLateRequests(lateRes.requests || []);
        setCorridors(catRes.corridors || []);
        setStops(catRes.stops || []);
        setBuses(catRes.buses || []);
        setVendors(catRes.vendors || []);
        setComplianceAlerts(catRes.complianceAlerts || []);
        setWaves(waveRes.waves || []);
        setBusDrivers(drvRes.busDrivers || []);
        setPendingBusDrivers(drvRes.pendingBusDrivers || []);
        setLiveBuses(liveRes.buses || []);
        setPendingBatches(batchRes.batches || []);
      } catch (err: any) {
        if (!silent) notify('danger', err?.message || 'Unable to load Shuttle Bus PIC console.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [serviceDate]
  );

  const sseDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    loadAdminShuttleData(false);
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadAdminShuttleData(true);
    }, 30_000);
    const onShuttleEvent = () => {
      if (sseDebounceRef.current !== null) return;
      sseDebounceRef.current = window.setTimeout(() => {
        sseDebounceRef.current = null;
        loadAdminShuttleData(true);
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
  }, [loadAdminShuttleData]);

  useEffect(() => {
    if (waves.length === 0) {
      setSelectedWaveId(null);
      return;
    }
    if (!waves.some((w) => Number(w.id) === Number(selectedWaveId))) {
      const def = waves.find((w) => w.departure_time === '16:35') || waves[0];
      setSelectedWaveId(Number(def.id));
    }
  }, [waves, selectedWaveId]);

  const activeWave = useMemo(
    () => waves.find((w) => Number(w.id) === Number(selectedWaveId)) || waves[0] || null,
    [waves, selectedWaveId]
  );

  const loadAiMergeInsights = useCallback(async (waveId: number | null) => {
    if (!waveId) {
      setAiMergeData(null);
      return;
    }
    setAiLoading(true);
    try {
      const res = await apiRequest(`/api/shuttle/waves/${waveId}/ai-merge-insights`);
      setAiMergeData(res);
    } catch {
      setAiMergeData(null);
    } finally {
      setAiLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!activeWave?.id) {
      setAiMergeData(null);
      return;
    }
    loadAiMergeInsights(Number(activeWave.id));
  }, [activeWave?.id, activeWave?.runs?.length, activeWave?.total_passengers, loadAiMergeInsights]);

  const handleAiMergeDecision = async (
    action: 'ACCEPT_MERGE' | 'KEEP_SEPARATE',
    suggestion?: {
      sourceRunIds: [number, number];
      targetBusCode: string;
      mergedRouteLabel: string;
    }
  ) => {
    if (!activeWave) return;
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/waves/${activeWave.id}/ai-merge-decision`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          source_run_ids: suggestion?.sourceRunIds,
          merged_bus_code: suggestion?.targetBusCode,
          merged_route_label: suggestion?.mergedRouteLabel,
        }),
      });
      notify(
        'success',
        action === 'ACCEPT_MERGE'
          ? t('AI route merge applied cleanly.')
          : t('Schedule kept separate without route merging.')
      );
      setRunsDirty(false);
      await loadAdminShuttleData(true);
      await loadAiMergeInsights(Number(activeWave.id));
    } catch (err: any) {
      notify('danger', t(err?.message || 'Failed to apply AI route merge decision.'));
    } finally {
      setBusy(false);
    }
  };

  const syncEditableRunsFromWave = useCallback((waveObj: any | null) => {
    if (!waveObj) {
      setEditableRuns([]);
      setRunsDirty(false);
      lastSyncedWaveIdRef.current = null;
      return;
    }
    const orders: any[] = waveObj.orders || [];
    const nextRuns = (waveObj.runs || []).map((r: any) => ({
      ...r,
      order_ids: orders.filter((o) => Number(o.assigned_run_id) === Number(r.id)).map((o) => Number(o.id)),
    }));
    setEditableRuns(nextRuns);
    setRunsDirty(false);
    lastSyncedWaveIdRef.current = Number(waveObj.id);
    setSelectedRunId((prev) => (prev && nextRuns.some((r: any) => Number(r.id) === Number(prev)) ? prev : nextRuns[0] ? Number(nextRuns[0].id) : null));
  }, []);

  // A1 Fix: Never clobber PIC's unsaved manual edits during 12s background auto-refresh!
  useEffect(() => {
    if (!activeWave) {
      setEditableRuns([]);
      lastSyncedWaveIdRef.current = null;
      return;
    }
    const waveChanged = lastSyncedWaveIdRef.current !== Number(activeWave.id);
    if (runsDirty && !waveChanged) {
      return;
    }
    syncEditableRunsFromWave(activeWave);
  }, [activeWave?.id, activeWave?.runs, activeWave?.status, runsDirty, syncEditableRunsFromWave]);

  const hubStop = useMemo(() => stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P') || null, [stops]);
  const nonHubStops = useMemo(() => stops.filter((s) => Number(s.is_hub) !== 1), [stops]);
  const activeNonHubStops = useMemo(() => nonHubStops.filter((s) => Number(s.is_active) === 1), [nonHubStops]);
  const stopMap = useMemo(() => new Map<number, any>(stops.map((s) => [Number(s.id), s])), [stops]);

  const handleUpdateCutoff = async (preset: string) => {
    if (!activeWave) return;
    setBusy(true);
    try {
      let payload: Record<string, any> = {};
      let msg = '';
      if (preset.startsWith('H1_')) {
        const hhmm = `${preset.slice(3, 5)}:${preset.slice(5, 7)}`;
        payload = { cutoff_minutes: 0, booking_deadline_days_before: 1, booking_deadline_time: hhmm };
        msg = `${t('Booking deadline updated')}: H-1 ${hhmm} WIB.`;
      } else if (preset.startsWith('MIN_')) {
        const mins = Number(preset.slice(4) || 30);
        payload = { cutoff_minutes: mins, booking_deadline_days_before: 0, booking_deadline_time: 'OFF' };
        msg = `${t('Order cut-off updated')}: ${mins} ${t('min before departure')}.`;
      } else {
        payload = { cutoff_minutes: 0, booking_deadline_days_before: 0, booking_deadline_time: 'OFF' };
        msg = t('Order cut-off disabled for this wave.');
      }
      await apiRequest(`/api/shuttle/waves/${activeWave.id}/settings`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      notify('success', msg);
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', t(err?.message || 'Failed to update cut-off setting.'));
    } finally {
      setBusy(false);
    }
  };

  const handleExtendDeadline = async (extraMinutes: number) => {
    if (!activeWave) return;
    setBusy(true);
    try {
      const res = await apiRequest(`/api/shuttle/waves/${activeWave.id}/extend-deadline`, {
        method: 'POST',
        body: JSON.stringify(extraMinutes === 0 ? { clear: true } : { extra_minutes: extraMinutes }),
      });
      notify(
        'success',
        extraMinutes === 0
          ? t('Extra booking time cleared.')
          : `${t('Extra booking time granted')}: ${res.deadline?.deadlineLabel || `+${extraMinutes}m`}`
      );
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', t(err?.message || 'Failed to extend booking time.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDecideLateRequest = async (reqId: number, decision: 'APPROVE' | 'REJECT') => {
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/late-requests/${reqId}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      notify(
        decision === 'APPROVE' ? 'success' : 'info',
        decision === 'APPROVE'
          ? t('Emergency shuttle seat approved & booked.')
          : t('Emergency shuttle request declined.')
      );
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', t(err?.message || 'Failed to process emergency booking request.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCloneWave = async (daysCount: 1 | 5) => {
    if (!activeWave) return;
    const targetDates = computeNextWorkdays(activeWave.service_date, daysCount);
    if (targetDates.length === 0) return;
    setBusy(true);
    try {
      const res = await apiRequest(`/api/shuttle/waves/${activeWave.id}/clone`, {
        method: 'POST',
        body: JSON.stringify({ target_dates: targetDates, copy_runs: true }),
      });
      notify(
        'success',
        `${t('Schedule cloned to')} ${res.clonedWaves?.length || targetDates.length} ${t('workdays')} (${targetDates[0]} .. ${targetDates[targetDates.length - 1]}).`
      );
    } catch (err: any) {
      notify('danger', t(err?.message || 'Failed to clone wave schedule.'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitBatchForFm = async () => {
    if (!activeWave) return;
    if (runsDirty) {
      await handleSaveManualRuns();
    }
    setBusy(true);
    try {
      const res = await apiRequest(`/api/shuttle/waves/${activeWave.id}/submit-batch`, {
        method: 'POST',
        body: JSON.stringify({ note: fmReviewNote || undefined }),
      });
      setFmReviewNote('');
      notify(
        'success',
        `${t('Bus & route batch submitted for Fleet Manager approval!')} (${res.runs?.length || editableRuns.length} ${t('Buses')})`
      );
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', t(err?.message || 'Failed to submit batch for Fleet Manager approval.'));
    } finally {
      setBusy(false);
    }
  };

  const handleFmReviewBatch = async (decision: 'APPROVE' | 'REVISION', alsoPublish = false) => {
    if (!activeWave) return;
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/waves/${activeWave.id}/fm-review`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          note: fmReviewNote || undefined,
        }),
      });
      if (decision === 'APPROVE' && alsoPublish) {
        await apiRequest(`/api/shuttle/waves/${activeWave.id}/publish`, { method: 'POST' });
        notify('success', t('Batch approved by Fleet Manager & published to passengers and drivers!'));
      } else {
        notify(
          'success',
          decision === 'APPROVE'
            ? t('Batch routes & buses approved by Fleet Manager.')
            : t('Revision requested by Fleet Manager.')
        );
      }
      setFmReviewNote('');
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', t(err?.message || 'Fleet Manager review failed.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateWave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest('/api/shuttle/waves', {
        method: 'POST',
        body: JSON.stringify({
          service_date: serviceDate,
          departure_time: newWaveForm.departure_time,
          direction: newWaveForm.direction,
          title: newWaveForm.title,
        }),
      });
      setShowAddWave(false);
      if (res.wave?.id) setSelectedWaveId(Number(res.wave.id));
      notify('success', t(`Wave ${newWaveForm.departure_time} WIB ready.`));
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', t(err?.message || 'Failed to add departure wave.'));
    } finally {
      setBusy(false);
    }
  };

  const handleAutoDraft = async () => {
    if (!activeWave) return;
    setBusy(true);
    try {
      const parsedThreshold = Math.max(2, Math.min(40, Math.round(Number(dedicatedThreshold || 7)) || 7));
      const res = await apiRequest(`/api/shuttle/waves/${activeWave.id}/auto-draft`, {
        method: 'POST',
        body: JSON.stringify({ dedicated_threshold: parsedThreshold }),
      });
      setRunsDirty(false);
      if (res.otBlocked) {
        notify('info', t(res.message || '19:00 bus is waiting for OT schedule or > 7 passengers per single destination stop.'));
      } else {
        notify('success', `${t('Auto-drafted optimal schedule')}: ${res.summaryCount ?? res.runs?.length ?? 0} ${t('bus runs')}.`);
      }
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', t(err?.message || 'Auto-draft failed.'));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleOtStatus = async () => {
    if (!activeWave) return;
    setBusy(true);
    try {
      const nextActive = !Boolean(activeWave.is_ot_active);
      await apiRequest(`/api/shuttle/waves/${activeWave.id}/ot-status`, {
        method: 'PATCH',
        body: JSON.stringify({ is_ot_active: nextActive }),
      });
      notify(
        'success',
        nextActive
          ? t(`OT Schedule (${activeWave.departure_time} WIB) enabled. Click Auto-Draft Schedule.`)
          : t(`OT Schedule (${activeWave.departure_time} WIB) disabled (active only if > 7 pax per stop).`)
      );
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', t(err?.message || 'Failed to toggle OT schedule status.'));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveManualRuns = async () => {
    if (!activeWave) return;
    setBusy(true);
    try {
      // Ensure every non-cancelled order on this wave matches either its existing order_ids or any run containing its target stop
      const orders: any[] = activeWave.orders || [];
      const claimed = new Set<number>();
      const preparedRuns = editableRuns.map((r) => {
        const stopSet = new Set<number>((r.stop_ids || []).map(Number));
        const kept = (r.order_ids || [])
          .map(Number)
          .filter((oid: number) => {
            const ord = orders.find((o) => Number(o.id) === oid);
            if (!ord || claimed.has(oid)) return false;
            claimed.add(oid);
            return true;
          });
        return { ...r, _keptOrderIds: kept, _stopSet: stopSet };
      });
      for (const ord of orders) {
        if (claimed.has(Number(ord.id))) continue;
        const targetStop = activeWave.direction === 'OUTBOUND' ? Number(ord.dropoff_stop_id) : Number(ord.pickup_stop_id);
        const match = preparedRuns.find((r) => r._stopSet.has(targetStop));
        if (match) {
          match._keptOrderIds.push(Number(ord.id));
          claimed.add(Number(ord.id));
        }
      }

      await apiRequest(`/api/shuttle/waves/${activeWave.id}/runs`, {
        method: 'PUT',
        body: JSON.stringify({
          runs: preparedRuns.map((r) => {
            const cap = Math.max(8, Math.min(80, Math.round(Number(r.seat_capacity || 45))));
            const isPool = String(r.driver_assignment_mode || '').toUpperCase() === 'POOL' || !r.run_driver_user_id;
            return {
              id: r.id,
              bus_id: r.bus_id ? Number(r.bus_id) : null,
              bus_code: syncBusCodeCapacityLabel(String(r.bus_code || ''), cap),
              route_label: r.route_label,
              corridor_code: r.corridor_code,
              seat_capacity: cap,
              driver_user_id: isPool ? null : Number(r.run_driver_user_id),
              driver_assignment_mode: isPool ? 'POOL' : 'SAVED',
              save_as_bus_default: r.save_as_bus_default !== false,
              stop_ids: r.stop_ids || [],
              preserve_stop_order: Boolean(r.preserve_stop_order),
              order_ids: r._keptOrderIds,
            };
          }),
        }),
      });
      setRunsDirty(false);
      notify('success', t('Manual schedule overrides saved cleanly.'));
      await loadAdminShuttleData(true);
      await loadAiMergeInsights(Number(activeWave.id));
    } catch (err: any) {
      notify('danger', err?.message || 'Failed to save manual schedule edits.');
    } finally {
      setBusy(false);
    }
  };

  const handlePublishWave = async () => {
    if (!activeWave) return;
    if (runsDirty) {
      await handleSaveManualRuns();
    }
    setBusy(true);
    try {
      const res = await apiRequest(`/api/shuttle/waves/${activeWave.id}/publish`, {
        method: 'POST',
      });
      notify(
        'success',
        `${t('Schedule published!')} ${t('Notified')} ${res.notifiedPassengers || 0} ${t('passengers')} & ${res.notifiedDrivers || 0} ${t('bus drivers')}.`
      );
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', err?.message || 'Publish failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadPosterPng = async () => {
    if (!activeWave) return;
    const runsToDraw = editableRuns;
    const width = 1600;
    const height = 960;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Dark Navy & Samsung Blue backdrop matching physical JADWAL KEBERANGKATAN BUS poster
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#071326');
    grad.addColorStop(0.55, '#0f3a75');
    grad.addColorStop(1, '#1e293b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '900 44px Arial, sans-serif';
    ctx.fillText('JADWAL KEBERANGKATAN BUS', width / 2, 74);

    ctx.fillStyle = '#dbeafe';
    ctx.font = '800 32px Arial, sans-serif';
    ctx.fillText(formatIndonesianBoardHeading(activeWave.service_date, activeWave.departure_time), width / 2, 124);

    const drawTableBlock = (rows: any[], startX: number, startY: number, colBusW: number, colRouteW: number) => {
      const rowH = Math.min(82, Math.max(58, Math.floor(720 / Math.max(rows.length + 1, 2))));
      const totalW = colBusW + colRouteW;

      ctx.fillStyle = 'rgba(0, 114, 222, 0.72)';
      ctx.fillRect(startX, startY, totalW, rowH);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.lineWidth = 3;
      ctx.strokeRect(startX, startY, colBusW, rowH);
      ctx.strokeRect(startX + colBusW, startY, colRouteW, rowH);

      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.font = '900 24px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('NO BUS', startX + colBusW / 2, startY + rowH / 2);
      ctx.fillText('RUTE BUS', startX + colBusW + colRouteW / 2, startY + rowH / 2);

      rows.forEach((r, idx) => {
        const y = startY + rowH * (idx + 1);
        ctx.fillStyle = idx % 2 === 0 ? 'rgba(15, 23, 42, 0.56)' : 'rgba(15, 23, 42, 0.36)';
        ctx.fillRect(startX, y, totalW, rowH);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(startX, y, colBusW, rowH);
        ctx.strokeRect(startX + colBusW, y, colRouteW, rowH);

        ctx.fillStyle = '#ffffff';
        ctx.font = '900 24px Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(r.bus_code || ''), startX + colBusW / 2, y + rowH / 2);

        const label = String(r.route_label || '').toUpperCase();
        ctx.font = label.length > 34 ? '800 18px Arial, sans-serif' : '800 22px Arial, sans-serif';
        ctx.fillText(label.slice(0, 48), startX + colBusW + colRouteW / 2, y + rowH / 2);
      });
    };

    if (runsToDraw.length === 0) {
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '700 28px Arial, sans-serif';
      ctx.fillText('BELUM ADA JADWAL BUS YANG DI-DRAFT', width / 2, 460);
    } else if (runsToDraw.length > 6) {
      const mid = Math.ceil(runsToDraw.length / 2);
      drawTableBlock(runsToDraw.slice(0, mid), 56, 165, 190, 535);
      drawTableBlock(runsToDraw.slice(mid), 819, 165, 190, 535);
    } else {
      drawTableBlock(runsToDraw, 220, 175, 260, 900);
    }

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 18px Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('PT Samsung Electronics Indonesia (SEIN-P) • Main-Road Shuttle Bus Operations', 56, 922);
    ctx.textAlign = 'right';
    ctx.fillText(`Total Armada: ${runsToDraw.length} Bus • Status: ${activeWave.status}`, width - 56, 922);

    canvas.toBlob(async (blob) => {
      if (!blob) return;
      try {
        await saveBlobAsFile(
          blob,
          `JADWAL_BUS_SEIN_P_${activeWave.service_date}_${activeWave.departure_time.replace(':', '')}.png`,
          'image/png'
        );
        notify('success', t('Poster PNG downloaded cleanly.'));
      } catch (err: any) {
        notify('danger', err?.message || 'Unable to save PNG poster.');
      }
    }, 'image/png');
  };

  const handleOpenWaveReport = async (type: 'board-pdf' | 'manifest-pdf') => {
    if (!activeWave) return;
    try {
      const tok = getStoredToken();
      const resp = await fetch(`/api/shuttle/waves/${activeWave.id}/${type}?format=html`, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : {},
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const html = await resp.text();
      openPrintableHtmlDocument(html, {
        title: type === 'board-pdf' ? `JADWAL KEBERANGKATAN BUS (${activeWave.service_date})` : `Manifest Penumpang Shuttle (${activeWave.service_date})`,
        pdfUrl: `/api/shuttle/waves/${activeWave.id}/${type}?format=pdf`,
        pdfFilename: `${type === 'board-pdf' ? 'jadwal_bus' : 'manifest_shuttle'}_${activeWave.service_date}.pdf`,
      });
    } catch (err: any) {
      notify('danger', err?.message || 'Failed to open printable document.');
    }
  };

  const handleDownloadManifestCsv = async () => {
    if (!activeWave) return;
    try {
      const tok = getStoredToken();
      const resp = await fetch(`/api/shuttle/waves/${activeWave.id}/manifest.csv`, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : {},
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      await saveBlobAsFile(blob, `shuttle_manifest_${activeWave.service_date}_${activeWave.departure_time.replace(':', '')}.csv`, 'text/csv');
      notify('success', t('Manifest CSV exported.'));
    } catch (err: any) {
      notify('danger', err?.message || 'Failed to export manifest CSV.');
    }
  };

  const handleCreateBusDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/shuttle/bus-drivers', {
        method: 'POST',
        body: JSON.stringify({
          nickname: driverForm.nickname,
          group_username: driverForm.group_username,
          password: driverForm.password,
          shuttle_bus_id: driverForm.shuttle_bus_id ? Number(driverForm.shuttle_bus_id) : null,
        }),
      });
      setDriverForm({ nickname: '', group_username: '', password: '', shuttle_bus_id: '' });
      notify('success', t('Bus Driver login created cleanly (isolated from Company Car drivers).'));
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', err?.message || 'Failed to create Bus Driver login.');
    } finally {
      setBusy(false);
    }
  };

  const handlePatchBusDriver = async (driverId: number, patch: Record<string, any>) => {
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/bus-drivers/${driverId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      notify('success', t('Bus Driver account updated.'));
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', err?.message || 'Failed to update Bus Driver.');
    } finally {
      setBusy(false);
    }
  };

  const handleDecidePendingBusDriver = async (driverId: number, decision: 'APPROVE' | 'REJECT') => {
    setBusy(true);
    try {
      const selectedBusStr = pendingBusAssignMap[driverId] || '';
      await apiRequest(`/api/shuttle/bus-drivers/${driverId}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          shuttle_bus_id: decision === 'APPROVE' && selectedBusStr ? Number(selectedBusStr) : null,
        }),
      });
      notify(
        decision === 'APPROVE' ? 'success' : 'info',
        decision === 'APPROVE'
          ? t('Shuttle Bus Driver approved and assigned.')
          : t('Shuttle Bus Driver registration declined.')
      );
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', err?.message || 'Failed to process Shuttle Bus Driver registration.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBus = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const parsedCap = Math.max(8, Math.min(80, Math.round(Number(busForm.seat_capacity || 45)) || 45));
      await apiRequest('/api/shuttle/buses', {
        method: 'POST',
        body: JSON.stringify({ ...busForm, seat_capacity: parsedCap }),
      });
      setBusForm({
        bus_code: '',
        vendor_name: 'Charter Bus',
        vendor_id: '',
        bus_category: 'BIG_BUS',
        seat_capacity: '45',
        registration_plate: '',
        default_route_label: '',
        default_corridor_code: 'CIKARANG_TAMBUN',
        stnk_expiry: '',
        kir_expiry: '',
        driver_sim_expiry: '',
      });
      notify('success', t('Charter Bus added to registry.'));
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', err?.message || 'Failed to create charter bus.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateStop = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/shuttle/stops', {
        method: 'POST',
        body: JSON.stringify({
          corridor_code: stopForm.corridor_code,
          name: stopForm.name,
          short_label: stopForm.short_label,
          road_name: stopForm.road_name,
          road_type: stopForm.road_type,
          latitude: Number(stopForm.latitude),
          longitude: Number(stopForm.longitude),
          sequence_order: Math.max(1, Math.round(Number(stopForm.sequence_order || 35)) || 35),
          est_minutes_from_hub: Math.max(1, Math.round(Number(stopForm.est_minutes_from_hub || 25)) || 25),
        }),
      });
      setStopForm({
        corridor_code: 'CIKARANG_TAMBUN',
        name: '',
        short_label: '',
        road_name: '',
        road_type: 'PRIMARY_ARTERIAL',
        latitude: '',
        longitude: '',
        sequence_order: '35',
        est_minutes_from_hub: '25',
      });
      setStopSearchQuery('');
      setStopSearchResults([]);
      setStopPinReverseInfo(null);
      if (stopPinPickerMode === 'CREATE') setStopPinPickerMode(null);
      notify('success', t('Approved main-road stop registered.'));
      await loadAdminShuttleData(true);
    } catch (err: any) {
      notify('danger', err?.message || 'Failed to register stop.');
    } finally {
      setBusy(false);
    }
  };

  const mapOverlay = useMemo<ShuttleMapOverlay>(() => {
    const busPins: ShuttleBusMapPin[] = liveBuses
      .filter((b) => b.last_lat != null && b.last_lon != null)
      .filter((b) => subTab !== 'LIVE_GPS' || focusedLiveBusId === null || Number(b.id) === Number(focusedLiveBusId))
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

    if (subTab === 'LIVE_GPS') {
      return {
        stops: hubStop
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
          : [],
        buses: busPins,
        fitKey: `admin-live-${focusedLiveBusId || 0}|g:${busPins.length > 0 ? 1 : 0}`,
      };
    }

    const focusRun = editableRuns.find((r) => Number(r.id) === Number(selectedRunId)) || editableRuns[0] || null;
    const stopDemandByStop = new Map<number, number>((activeWave?.stop_demand || []).map((d: any) => [Number(d.stop_id), Number(d.pax || 0)]));
    const runStopIds: number[] = focusRun?.stop_ids || [];
    const runPins: ShuttleStopMapPin[] = [];
    if (hubStop) {
      runPins.push({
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
    runStopIds.forEach((sid, idx) => {
      const st = stopMap.get(Number(sid));
      if (!st || Number(st.is_hub) === 1) return;
      runPins.push({
        id: st.id,
        name: st.name,
        shortLabel: st.short_label,
        roadName: st.road_name,
        roadType: st.road_type,
        lat: Number(st.latitude),
        lon: Number(st.longitude),
        sequenceOrder: idx + 1,
        paxCount: stopDemandByStop.get(Number(st.id)) || undefined,
      });
    });

    return {
      stops: runPins,
      buses: busPins,
      routeGeometry: focusRun?.geometry || null,
      fitKey: `admin-run-${focusRun?.id || 0}-${runStopIds.join(',')}`,
    };
  }, [subTab, liveBuses, focusedLiveBusId, hubStop, editableRuns, selectedRunId, activeWave, stopMap]);

  return (
    <section id="shuttle-admin-panel" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Top Bar */}
      <div className="gf-card-flat" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
        <div>
          <h2 className="type-title" style={{ margin: 0, fontSize: '18px', display: 'flex', alignItems: 'center', gap: '7px' }}>
            <Bus size={19} color="#0072de" />
            <span>{t('PIC Shuttle Bus Dispatch Console')}</span>
          </h2>
          <p className="type-caption" style={{ margin: '2px 0 0' }}>
            {t('Automated main-road route drafting, overtime consolidation, separate Bus Driver logins & live GPS')}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <input
            id="shuttle-admin-date-input"
            type="date"
            className="gf-input"
            style={{ width: 'auto', height: '36px', padding: '4px 10px' }}
            value={serviceDate}
            onChange={(e) => setServiceDate(e.target.value || getTodayWibDate())}
          />
          <button
            type="button"
            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
            onClick={() => loadAdminShuttleData(false)}
          >
            <RefreshCw size={14} /> {t('Refresh')}
          </button>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        {[
          {
            id: 'SCHEDULE_BOARD' as const,
            label: `${t('Auto-Draft & Schedule Board')}${pendingBatches.length ? ` (${pendingBatches.length} FM)` : ''}`,
            icon: <Wand2 size={14} />,
            elId: 'shuttle-admin-tab-board',
          },
          { id: 'LIVE_GPS' as const, label: `${t('Live Bus GPS')} (${liveBuses.filter((b) => Number(b.is_online) === 1).length})`, icon: <Route size={14} />, elId: 'shuttle-admin-tab-live' },
          {
            id: 'BUSES_DRIVERS' as const,
            label: `${t('Buses & Bus Drivers')} (${buses.length})${pendingBusDrivers.length ? ` • ${pendingBusDrivers.length} ${t('Pending Approval')}` : ''}${complianceAlerts.length ? ` [!] ` : ''}`,
            icon: <UserPlus size={14} />,
            elId: 'shuttle-admin-tab-drivers',
          },
          { id: 'MAIN_ROAD_STOPS' as const, label: `${t('Main-Road Stops')} (${nonHubStops.length})`, icon: <MapPin size={14} />, elId: 'shuttle-admin-tab-stops' },
          { id: 'PO_VENDOR' as const, label: t('PO & Vendor'), icon: <FileText size={14} />, elId: 'shuttle-admin-tab-po' },
          { id: 'BAP_INVOICE' as const, label: t('BAP & Invoice'), icon: <Receipt size={14} />, elId: 'shuttle-admin-tab-invoice' },
          { id: 'LOAD_FACTOR' as const, label: t('Load Factor & SLA'), icon: <BarChart3 size={14} />, elId: 'shuttle-admin-tab-analytics' },
        ].map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              id={tab.elId}
              type="button"
              className={`gf-btn gf-btn-sm pressable ${active ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
              onClick={() => setSubTab(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {subTab === 'PO_VENDOR' || subTab === 'BAP_INVOICE' || subTab === 'LOAD_FACTOR' ? (
        <ShuttlePoInvoicePanel mode={subTab} corridors={corridors} onNotify={notify} />
      ) : loading ? (
        <div className="gf-card-flat" style={{ padding: '24px', textAlign: 'center' }}>{t('Loading Shuttle Bus operations...')}</div>
      ) : subTab === 'SCHEDULE_BOARD' ? (
        <>
          {/* Pending Emergency Production Late-Booking Requests (Admin & Fleet Manager Approval) */}
          {pendingLateRequests.length > 0 && (
            <div
              id="shuttle-fm-late-requests-queue"
              style={{
                padding: '10px 12px',
                borderRadius: '12px',
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1.5px solid #f59e0b',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                marginBottom: '8px',
              }}
            >
              <div style={{ fontWeight: 900, fontSize: '13px', color: '#92400e' }}>
                {t('Pending Emergency Production Late-Booking Requests')} ({pendingLateRequests.length})
              </div>
              {pendingLateRequests.map((lr: any) => (
                <div
                  key={lr.id}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '8px',
                    background: 'var(--color-bg-card)',
                    border: '1px solid var(--color-border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                    fontSize: '12px',
                  }}
                >
                  <div>
                    <strong>{lr.passenger_name}</strong>{lr.department_name ? ` (${lr.department_name})` : ''} •{' '}
                    <strong>{lr.service_date} {lr.departure_time} WIB</strong> •{' '}
                    {lr.pickup_stop_short || lr.pickup_stop_name} → {lr.dropoff_stop_short || lr.dropoff_stop_name}
                    <div className="type-caption">{t('Reason')}: {lr.reason}</div>
                  </div>
                  {isFmOrAdmin && (
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button
                        type="button"
                        className="gf-btn gf-btn-primary gf-btn-sm pressable"
                        disabled={busy}
                        onClick={() => handleDecideLateRequest(Number(lr.id), 'APPROVE')}
                      >
                        {t('Approve Seat')}
                      </button>
                      <button
                        type="button"
                        className="gf-btn gf-btn-outline-danger gf-btn-sm pressable"
                        disabled={busy}
                        onClick={() => handleDecideLateRequest(Number(lr.id), 'REJECT')}
                      >
                        {t('Reject')}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Pending Fleet Manager Batch Route & Bus Approval Queue */}
          {pendingBatches.length > 0 && (
            <div
              id="shuttle-fm-pending-queue"
              style={{
                padding: '10px 12px',
                borderRadius: '12px',
                background: '#fef3c7',
                border: '1.5px solid #fcd34d',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div style={{ fontWeight: 900, fontSize: '13px', color: '#92400e', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <ShieldCheck size={15} />
                <span>{t('Pending Fleet Manager Batch Approvals')} ({pendingBatches.length})</span>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {pendingBatches.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    onClick={() => {
                      setServiceDate(String(b.service_date));
                      setSelectedWaveId(Number(b.id));
                    }}
                  >
                    {b.service_date} • {b.departure_time} ({b.bus_count} {t('Buses')} • {formatIdr(b.estimated_batch_cost_idr || 0)})
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Wave Tabs + Create Wave */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {waves.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    className={`gf-chip pressable ${activeWave?.id === w.id ? 'is-active' : ''}`}
                    onClick={() => setSelectedWaveId(Number(w.id))}
                  >
                    <span>
                      {w.departure_time} ({w.direction === 'INBOUND' ? t('To Work') : t('Go Home')}) • {t(`${w.total_passengers || 0} pax`)}
                      {w.is_ot_conditional ? (w.ot_eligible ? ' [OT]' : ' [OT?]') : ''}
                      {w.batch_approval_status === 'PENDING_FM_APPROVAL' ? ' [FM?]' : w.batch_approval_status === 'FM_APPROVED' ? ' [FM OK]' : ''}
                    </span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                onClick={() => setShowAddWave((v) => !v)}
              >
                <Plus size={14} /> {t('Add Wave')}
              </button>
            </div>

            {showAddWave && (
              <form
                onSubmit={handleCreateWave}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                  gap: '8px',
                  padding: '10px',
                  borderRadius: '10px',
                  background: 'var(--color-bg-subtle)',
                  border: '1px solid var(--color-border)',
                }}
              >
                <input
                  type="time"
                  className="gf-input"
                  value={newWaveForm.departure_time}
                  onChange={(e) => setNewWaveForm((p) => ({ ...p, departure_time: e.target.value }))}
                  required
                />
                <select
                  className="gf-select"
                  value={newWaveForm.direction}
                  onChange={(e) => setNewWaveForm((p) => ({ ...p, direction: e.target.value as ShuttleDirection }))}
                >
                  <option value="OUTBOUND">{t('Go Home')}</option>
                  <option value="INBOUND">{t('To Work')}</option>
                </select>
                <input
                  type="text"
                  className="gf-input"
                  placeholder={t('Wave Title')}
                  value={newWaveForm.title}
                  onChange={(e) => setNewWaveForm((p) => ({ ...p, title: e.target.value }))}
                  required
                />
                <button type="submit" className="gf-btn gf-btn-primary gf-btn-sm" disabled={busy}>
                  {t('Create Wave')}
                </button>
              </form>
            )}

            {activeWave && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', paddingTop: '6px', borderTop: '1px solid var(--color-divider)' }}>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    {activeWave.shift_label && <StatusBadge label={t(activeWave.shift_label)} tone="neutral" />}
                    <StatusBadge label={t(`${activeWave.total_orders || 0} Orders`)} tone="blue" />
                    <StatusBadge label={t(`${activeWave.total_passengers || 0} Seats`)} tone="blue" />
                    <StatusBadge label={t(`${editableRuns.length} Buses`)} tone="amber" />
                    <StatusBadge label={t(activeWave.status)} tone={activeWave.status === 'PUBLISHED' ? 'blue' : 'neutral'} />
                    <StatusBadge
                      label={t(activeWave.batch_approval_status || 'DRAFT')}
                      tone={
                        activeWave.batch_approval_status === 'FM_APPROVED'
                          ? 'blue'
                          : activeWave.batch_approval_status === 'REVISION_REQUESTED'
                          ? 'red'
                          : activeWave.batch_approval_status === 'PENDING_FM_APPROVAL'
                          ? 'amber'
                          : 'neutral'
                      }
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                    {activeWave.is_ot_conditional && (
                      <button
                        id="shuttle-toggle-ot-btn"
                        type="button"
                        className={`gf-btn gf-btn-sm pressable ${activeWave.is_ot_active ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
                        disabled={busy}
                        onClick={handleToggleOtStatus}
                      >
                        {activeWave.is_ot_active ? t('Jadwal OT: AKTIF') : t('Aktifkan Jadwal OT (19:00)')}
                      </button>
                    )}
                    <label className="type-caption" style={{ fontWeight: 700 }}>
                      {t('Booking Deadline')}:
                      <select
                        id="shuttle-wave-cutoff-select"
                        className="gf-select"
                        style={{ width: 'auto', height: '30px', padding: '2px 6px', marginLeft: '4px', display: 'inline-block', fontSize: '11.5px' }}
                        value={
                          Number(activeWave.cutoff_minutes || 0) > 0
                            ? `MIN_${Number(activeWave.cutoff_minutes)}`
                            : activeWave.booking_deadline_mode === 'OFF' ||
                              Number(activeWave.booking_deadline_days_before ?? 1) === 0
                            ? 'OFF'
                            : `H1_${String(activeWave.booking_deadline_time || '14:30').replace(':', '')}`
                        }
                        disabled={busy || !isFmOrAdmin}
                        onChange={(e) => handleUpdateCutoff(e.target.value)}
                      >
                        <option value="H1_1430">H-1 14:30 WIB ({t('Default')})</option>
                        <option value="H1_1400">H-1 14:00 WIB</option>
                        <option value="H1_1200">H-1 12:00 WIB</option>
                        <option value="H1_1700">H-1 17:00 WIB</option>
                        <option value="MIN_30">30m {t('before departure')}</option>
                        <option value="MIN_60">60m {t('before departure')}</option>
                        <option value="MIN_120">120m {t('before departure')}</option>
                        <option value="OFF">{t('Off')}</option>
                      </select>
                    </label>
                    {isFmOrAdmin && !activeWave.has_departed && (
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                        <span className="type-caption" style={{ fontWeight: 700 }}>{t('Extra Time')}:</span>
                        <button
                          id="shuttle-extend-30m-btn"
                          type="button"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          style={{ minHeight: '28px', padding: '0 7px', fontSize: '11px' }}
                          disabled={busy}
                          onClick={() => handleExtendDeadline(30)}
                        >
                          +30m
                        </button>
                        <button
                          id="shuttle-extend-60m-btn"
                          type="button"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          style={{ minHeight: '28px', padding: '0 7px', fontSize: '11px' }}
                          disabled={busy}
                          onClick={() => handleExtendDeadline(60)}
                        >
                          +1h
                        </button>
                        <button
                          id="shuttle-extend-120m-btn"
                          type="button"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          style={{ minHeight: '28px', padding: '0 7px', fontSize: '11px' }}
                          disabled={busy}
                          onClick={() => handleExtendDeadline(120)}
                        >
                          +2h
                        </button>
                        {activeWave.booking_deadline_mode === 'EXTENDED' && (
                          <button
                            type="button"
                            className="gf-btn gf-btn-outline-danger gf-btn-sm pressable"
                            style={{ minHeight: '28px', padding: '0 7px', fontSize: '11px' }}
                            disabled={busy}
                            onClick={() => handleExtendDeadline(0)}
                          >
                            {t('Clear')}
                          </button>
                        )}
                      </div>
                    )}
                    <label className="type-caption" style={{ fontWeight: 700 }}>
                      {t('Batas Gabung (< Org)')}:
                      <input
                        type="number"
                        min={2}
                        max={40}
                        className="gf-input"
                        style={{ width: '62px', height: '30px', padding: '2px 6px', marginLeft: '5px', display: 'inline-block' }}
                        value={dedicatedThreshold}
                        onChange={(e) => setDedicatedThreshold(e.target.value)}
                        onBlur={() => {
                          const clamped = Math.max(2, Math.min(40, Math.round(Number(dedicatedThreshold || 7)) || 7));
                          setDedicatedThreshold(String(clamped));
                        }}
                      />
                    </label>
                    <button
                      id="shuttle-autodraft-btn"
                      type="button"
                      className="gf-btn gf-btn-primary gf-btn-sm pressable"
                      disabled={busy || Boolean(activeWave.has_locked_runs)}
                      onClick={handleAutoDraft}
                      title={activeWave.has_locked_runs ? t('Locked because active/completed runs exist') : undefined}
                    >
                      <Wand2 size={14} /> {t('Auto-Draft Schedule')}
                    </button>
                    <button
                      id="shuttle-submit-fm-batch-btn"
                      type="button"
                      className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                      disabled={busy || editableRuns.length === 0}
                      onClick={handleSubmitBatchForFm}
                    >
                      <Send size={14} /> {t('Submit Batch to FM')}
                    </button>
                    <button
                      id="shuttle-publish-btn"
                      type="button"
                      className="gf-btn gf-btn-primary gf-btn-sm pressable"
                      disabled={busy || editableRuns.length === 0}
                      onClick={handlePublishWave}
                    >
                      <CheckCircle2 size={14} /> {t('Publish & Notify')}
                    </button>
                  </div>
                </div>

                {/* Fleet Manager Batch Route & Bus Approval Review Box (Decision #4) */}
                {editableRuns.length > 0 && (
                  <div
                    id="shuttle-fm-batch-approval-card"
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      background:
                        activeWave.batch_approval_status === 'FM_APPROVED'
                          ? 'rgba(0, 114, 222, 0.08)'
                          : activeWave.batch_approval_status === 'REVISION_REQUESTED'
                          ? 'rgba(220, 38, 38, 0.08)'
                          : 'var(--color-bg-subtle)',
                      border: `1.5px solid ${
                        activeWave.batch_approval_status === 'FM_APPROVED'
                          ? 'rgba(0, 114, 222, 0.4)'
                          : activeWave.batch_approval_status === 'REVISION_REQUESTED'
                          ? 'rgba(220, 38, 38, 0.45)'
                          : 'var(--color-border)'
                      }`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                      <div style={{ fontSize: '12.5px', fontWeight: 800, color: 'var(--color-text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <ShieldCheck size={15} color="#0072de" />
                        <span>
                          {t('Fleet Manager Batch Route & Bus Review')}: {editableRuns.length} {t('Buses')} • {t('Est. Cost')}:{' '}
                          <span style={{ color: '#0072de' }}>{formatIdr(activeWave.estimated_batch_cost_idr || 0)}</span>
                        </span>
                      </div>
                      <div className="type-caption">
                        {activeWave.batch_approved_by_name
                          ? `${t('Reviewed by')}: ${activeWave.batch_approved_by_name}`
                          : activeWave.batch_submitted_by_name
                          ? `${t('Submitted by')}: ${activeWave.batch_submitted_by_name}`
                          : t('Submit batch so Fleet Manager knows required routes & buses')}
                      </div>
                    </div>

                    {activeWave.batch_approval_note && (
                      <div style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--color-text-secondary)' }}>
                        {t('FM Note')}: {activeWave.batch_approval_note}
                      </div>
                    )}

                    {/* Compact per-run breakdown so FM sees exact routes, capacities, and assigned drivers */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {editableRuns.map((r: any) => (
                        <span
                          key={r.id}
                          style={{
                            fontSize: '11px',
                            fontWeight: 700,
                            padding: '4px 8px',
                            borderRadius: '8px',
                            background: 'var(--color-bg-card)',
                            border: '1px solid var(--color-border)',
                            color: 'var(--color-text-primary)',
                          }}
                        >
                          <strong style={{ color: '#0072de' }}>{r.bus_code}</strong>: {r.route_label} ({r.passenger_count || 0}/{r.seat_capacity || 45} {t('Seats')}) • {r.driver_name || t('Unassigned Driver')}
                        </span>
                      ))}
                    </div>

                    {isFmOrAdmin && (
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <input
                          id="shuttle-fm-review-note-input"
                          type="text"
                          className="gf-input"
                          style={{ flex: '1 1 200px', height: '32px', padding: '4px 8px', fontSize: '12px' }}
                          placeholder={t('Fleet Manager note (optional)...')}
                          value={fmReviewNote}
                          onChange={(e) => setFmReviewNote(e.target.value)}
                        />
                        <button
                          id="shuttle-fm-approve-batch-btn"
                          type="button"
                          className="gf-btn gf-btn-primary gf-btn-sm pressable"
                          disabled={busy}
                          onClick={() => handleFmReviewBatch('APPROVE', false)}
                        >
                          <CheckCircle2 size={13} /> {t('Approve Batch')}
                        </button>
                        <button
                          id="shuttle-fm-approve-publish-btn"
                          type="button"
                          className="gf-btn gf-btn-primary gf-btn-sm pressable"
                          disabled={busy}
                          onClick={() => handleFmReviewBatch('APPROVE', true)}
                        >
                          <ShieldCheck size={13} /> {t('Approve & Publish')}
                        </button>
                        <button
                          id="shuttle-fm-revision-btn"
                          type="button"
                          className="gf-btn gf-btn-outline-danger gf-btn-sm pressable"
                          disabled={busy}
                          onClick={() => handleFmReviewBatch('REVISION', false)}
                        >
                          {t('Request Revision')}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Operational Safety Alerts: Locked Runs, Adjacent Wave Bus Conflicts, Extra Bus */}
                {(activeWave.has_locked_runs || (activeWave.adjacent_conflicts?.length || 0) > 0 || (activeWave.extra_bus_count || 0) > 0) && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {activeWave.has_locked_runs && (
                      <div style={{ fontSize: '12px', fontWeight: 700, padding: '7px 10px', borderRadius: '8px', background: '#ebf5ff', color: '#005bb5', border: '1px solid #93c5fd', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <Lock size={13} />
                        <span>{t('Active / completed runs are locked as GPS & billing proof and cannot be wiped by re-drafting.')}</span>
                      </div>
                    )}
                    {activeWave.adjacent_conflicts?.length > 0 && (
                      <div style={{ fontSize: '12px', fontWeight: 700, padding: '7px 10px', borderRadius: '8px', background: '#fef3c7', color: '#92400e', border: '1px solid #fcd34d', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <AlertTriangle size={13} />
                        <span>
                          {t('Adjacent Wave Conflict')}:{' '}
                          {activeWave.adjacent_conflicts
                            .map((c: any) => `${c.busCode} (${c.otherDepartureTime} WIB, ${c.gapMinutes}m gap)`)
                            .join(', ')}
                        </span>
                      </div>
                    )}
                    {activeWave.extra_bus_count > 0 && (
                      <div style={{ fontSize: '12px', fontWeight: 700, padding: '7px 10px', borderRadius: '8px', background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <AlertTriangle size={13} />
                        <span>
                          {activeWave.extra_bus_count} {t('Extra / Standby Charter Bus required (all regular fleet units allocated).')}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* AI Route Merging & Efficiency Insights Panel for FM & PIC */}
                {aiMergeData?.insight && (
                  <div
                    id="shuttle-ai-merge-insights-card"
                    style={{
                      padding: '12px',
                      borderRadius: '11px',
                      background: 'rgba(0, 114, 222, 0.06)',
                      border: '1.5px solid rgba(0, 114, 222, 0.35)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
                        <Sparkles size={16} color="#0072de" />
                        <strong style={{ fontSize: '13.5px', color: 'var(--color-text-primary)' }}>
                          {t('AI Route Merging & Efficiency Insight')}
                        </strong>
                        <StatusBadge
                          label={aiMergeData.insight.engine === 'GEMINI_ENHANCED' ? t('Gemini AI Enhanced') : t('AI Smart Optimizer')}
                          tone="blue"
                        />
                        {aiMergeData.waveDecision?.status && aiMergeData.waveDecision.status !== 'PENDING' && (
                          <StatusBadge
                            label={
                              aiMergeData.waveDecision.status === 'ACCEPTED_MERGE'
                                ? t('Merge Accepted')
                                : t('Kept Separate (No Merge)')
                            }
                            tone={aiMergeData.waveDecision.status === 'ACCEPTED_MERGE' ? 'blue' : 'amber'}
                          />
                        )}
                      </div>
                      <button
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        style={{ minHeight: '28px', padding: '0 8px', fontSize: '11px' }}
                        disabled={aiLoading || busy}
                        onClick={() => loadAiMergeInsights(Number(activeWave.id))}
                      >
                        <RefreshCw size={12} /> {t('Refresh AI')}
                      </button>
                    </div>

                    <div style={{ fontSize: '12.5px', color: 'var(--color-text-primary)', lineHeight: 1.45 }}>
                      {lang === 'id' ? aiMergeData.insight.aiSummaryId : aiMergeData.insight.aiSummaryEn}
                    </div>

                    {/* Symmetrical 3-KPI efficiency summary */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', alignItems: 'stretch' }}>
                      <div className="gf-card-flat" style={{ padding: '8px 10px', height: '100%' }}>
                        <div className="type-caption">{t('Buses Saved')}</div>
                        <div style={{ fontSize: '16px', fontWeight: 900, color: '#0072de' }}>
                          {aiMergeData.insight.baselineBusCount} -&gt; {aiMergeData.insight.optimizedBusCount} ({aiMergeData.insight.potentialBusesSaved})
                        </div>
                      </div>
                      <div className="gf-card-flat" style={{ padding: '8px 10px', height: '100%' }}>
                        <div className="type-caption">{t('Load Factor Efficiency')}</div>
                        <div style={{ fontSize: '16px', fontWeight: 900, color: 'var(--color-text-primary)' }}>
                          {aiMergeData.insight.baselineLoadFactorPct}% -&gt; {aiMergeData.insight.optimizedLoadFactorPct}%
                        </div>
                      </div>
                      <div className="gf-card-flat" style={{ padding: '8px 10px', height: '100%' }}>
                        <div className="type-caption">{t('Est. Wave Savings')}</div>
                        <div style={{ fontSize: '16px', fontWeight: 900, color: '#0072de' }}>
                          {formatIdr(aiMergeData.insight.potentialSavingsIdr || 0)}
                        </div>
                      </div>
                    </div>

                    {aiMergeData.waveDecision?.note && (
                      <div className="type-caption">
                        <strong>{t('PIC Decision')}:</strong> {aiMergeData.waveDecision.note}
                        {aiMergeData.waveDecision.decided_by_name ? ` (${aiMergeData.waveDecision.decided_by_name})` : ''}
                      </div>
                    )}

                    {/* Actionable Route Merge Suggestions */}
                    {Array.isArray(aiMergeData.insight.suggestions) && aiMergeData.insight.suggestions.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                        {aiMergeData.insight.suggestions.map((sug: any) => (
                          <div
                            key={sug.id}
                            style={{
                              padding: '10px',
                              borderRadius: '9px',
                              background: 'var(--color-bg-card)',
                              border: '1px solid var(--color-border)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '6px',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <div style={{ fontSize: '12.5px', fontWeight: 800, color: 'var(--color-text-primary)' }}>
                                <span style={{ color: '#0072de' }}>{sug.sourceBusCodes[0]}</span> +{' '}
                                <span style={{ color: '#0072de' }}>{sug.sourceBusCodes[1]}</span> -&gt; {sug.mergedRouteLabel}
                              </div>
                              <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                                <StatusBadge label={`${t('Score')} ${sug.efficiencyScore}/100`} tone="blue" />
                                <StatusBadge label={`${sug.combinedPassengers}/${sug.targetSeatCapacity} Pax (${sug.afterLoadFactorPct}%)`} tone="neutral" />
                                <StatusBadge label={`+${sug.estimatedDetourKm} km / +${sug.estimatedExtraMinutes}m`} tone="amber" />
                                {sug.trafficFlowAligned && (
                                  <StatusBadge
                                    label={`${t('Same-Direction Flow')}${Number.isFinite(Number(sug.bearingDiffDeg)) ? ` (${Math.round(Number(sug.bearingDiffDeg))}°)` : ''}`}
                                    tone="blue"
                                  />
                                )}
                              </div>
                            </div>
                            <div style={{ fontSize: '11.5px', color: 'var(--color-text-secondary)', lineHeight: 1.4 }}>
                              {lang === 'id' ? sug.reasonId : sug.reasonEn}
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '12px', fontWeight: 800, color: '#0072de' }}>
                                {t('Save')} ~{formatIdr(sug.estimatedSavingsIdr || 0)}
                              </span>
                              {isFmOrAdmin && (
                                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="gf-btn gf-btn-primary gf-btn-sm pressable"
                                    disabled={busy}
                                    onClick={() =>
                                      handleAiMergeDecision('ACCEPT_MERGE', {
                                        sourceRunIds: sug.sourceRunIds,
                                        targetBusCode: sug.targetBusCode,
                                        mergedRouteLabel: sug.mergedRouteLabel,
                                      })
                                    }
                                  >
                                    <CheckCircle2 size={13} /> {t('Accept Merge')}
                                  </button>
                                  <button
                                    type="button"
                                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                                    disabled={busy}
                                    onClick={() => handleAiMergeDecision('KEEP_SEPARATE')}
                                  >
                                    {t('Keep Separate (No Merge)')}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Shift & Consolidation / OT Rule Banner */}
                {(activeWave.ot_status_note || activeWave.rule_note) && (
                  <div
                    style={{
                      fontSize: '12px',
                      padding: '8px 10px',
                      borderRadius: '8px',
                      background: activeWave.is_ot_conditional && !activeWave.ot_eligible ? '#fef3c7' : '#ebf5ff',
                      color: activeWave.is_ot_conditional && !activeWave.ot_eligible ? '#92400e' : '#005bb5',
                      border: `1px solid ${activeWave.is_ot_conditional && !activeWave.ot_eligible ? '#fcd34d' : '#bfdbfe'}`,
                      fontWeight: 600,
                    }}
                  >
                    <strong>{t(activeWave.title)}</strong>
                    {activeWave.ot_status_note ? ` — ${t(activeWave.ot_status_note)}` : ''}
                    {activeWave.rule_note && activeWave.rule_note !== activeWave.ot_status_note ? ` • ${t(activeWave.rule_note)}` : ''}
                  </div>
                )}

                {/* Live Stop Demand Chips */}
                {activeWave.stop_demand?.length > 0 && (
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {activeWave.stop_demand.map((sd: any) => (
                      <span
                        key={sd.stop_id}
                        style={{
                          fontSize: '11.5px',
                          fontWeight: 700,
                          padding: '3px 8px',
                          borderRadius: '8px',
                          background: '#ebf5ff',
                          color: '#005bb5',
                          border: '1px solid #bfdbfe',
                        }}
                      >
                        {sd.stop_name}: <strong>{sd.pax} pax</strong>
                      </span>
                    ))}
                  </div>
                )}

                {/* Export & 1-Click Clone Bar */}
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    id="shuttle-export-png-btn"
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    onClick={handleDownloadPosterPng}
                  >
                    <Download size={14} /> {t('Download Poster (.PNG)')}
                  </button>
                  <button
                    id="shuttle-export-board-pdf-btn"
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    onClick={() => handleOpenWaveReport('board-pdf')}
                  >
                    <Printer size={14} /> {t('Board PDF / Print')}
                  </button>
                  <button
                    id="shuttle-export-manifest-pdf-btn"
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    onClick={() => handleOpenWaveReport('manifest-pdf')}
                  >
                    <FileDown size={14} /> {t('Manifest PDF')}
                  </button>
                  <button
                    id="shuttle-export-manifest-csv-btn"
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    onClick={handleDownloadManifestCsv}
                  >
                    <FileSpreadsheet size={14} /> {t('Manifest CSV')}
                  </button>
                  <button
                    id="shuttle-clone-tomorrow-btn"
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    disabled={busy}
                    onClick={() => handleCloneWave(1)}
                  >
                    <Copy size={14} /> {t('Clone to Next Workday')}
                  </button>
                  <button
                    id="shuttle-clone-week-btn"
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    disabled={busy}
                    onClick={() => handleCloneWave(5)}
                  >
                    <Copy size={14} /> {t('Clone 5 Workdays')}
                  </button>
                  <button
                    id="shuttle-copy-wa-vendor-btn"
                    type="button"
                    className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                    disabled={editableRuns.length === 0}
                    onClick={async () => {
                      const enriched = editableRuns.map((r) => {
                        const busObj = buses.find((b) => Number(b.id) === Number(r.bus_id));
                        return {
                          bus_code: r.bus_code,
                          vendor_name: r.vendor_name || busObj?.vendor_name || 'Charter Bus',
                          route_label: r.route_label,
                          seat_capacity: Number(r.seat_capacity || 45),
                          passenger_count: Number(r.passenger_count || 0),
                          driver_name: r.driver_name || busObj?.driver_name || null,
                          replacement_plate: r.replacement_plate || busObj?.replacement_plate || null,
                          registration_plate: busObj?.registration_plate || null,
                        };
                      });
                      const text = buildVendorDispatchSummaryText({
                        serviceDate: activeWave.service_date,
                        departureTime: activeWave.departure_time,
                        direction: activeWave.direction,
                        waveTitle: activeWave.title,
                        runs: enriched,
                      });
                      try {
                        await navigator.clipboard.writeText(text);
                        notify('success', t('PO Vendor WhatsApp dispatch summary copied to clipboard!'));
                      } catch {
                        notify('info', text.slice(0, 180));
                      }
                    }}
                  >
                    <Copy size={14} /> {t('Copy Dispatch (WA)')}
                  </button>
                  <button
                    id="shuttle-share-wa-vendor-btn"
                    type="button"
                    className="gf-btn gf-btn-primary gf-btn-sm pressable"
                    disabled={editableRuns.length === 0}
                    onClick={() => {
                      const enriched = editableRuns.map((r) => {
                        const busObj = buses.find((b) => Number(b.id) === Number(r.bus_id));
                        return {
                          bus_code: r.bus_code,
                          vendor_name: r.vendor_name || busObj?.vendor_name || 'Charter Bus',
                          route_label: r.route_label,
                          seat_capacity: Number(r.seat_capacity || 45),
                          passenger_count: Number(r.passenger_count || 0),
                          driver_name: r.driver_name || busObj?.driver_name || null,
                          replacement_plate: r.replacement_plate || busObj?.replacement_plate || null,
                          registration_plate: busObj?.registration_plate || null,
                        };
                      });
                      const text = buildVendorDispatchSummaryText({
                        serviceDate: activeWave.service_date,
                        departureTime: activeWave.departure_time,
                        direction: activeWave.direction,
                        waveTitle: activeWave.title,
                        runs: enriched,
                      });
                      const waUrl = `https://wa.me/?text=${encodeURIComponent(text)}`;
                      window.open(waUrl, '_blank', 'noopener,noreferrer');
                    }}
                  >
                    <MessageSquare size={14} /> {t('Share to PO Vendor (WA)')}
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Main-Road Run Map Preview (Expandable to Fullscreen) */}
          <div
            id="shuttle-admin-board-map-canvas"
            className={`gf-map-expandable-wrap ${mapExpanded ? 'is-expanded' : ''}`}
            style={{
              height: mapExpanded ? '100dvh' : '310px',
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
              shuttleOverlay={mapOverlay}
              isExpanded={mapExpanded}
              onToggleExpand={() => setMapExpanded((v) => !v)}
              showExpandPill
            />
          </div>

          {/* Editable Bus Runs (PIC Manual Overrides) */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h3 className="type-title" style={{ margin: 0, fontSize: '15px' }}>
                  {t('Drafted & Editable Bus Runs')} ({editableRuns.length})
                </h3>
                {runsDirty && <StatusBadge label={t('Unsaved Changes')} tone="amber" />}
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                  disabled={!activeWave || buses.length === 0}
                  onClick={() => {
                    const fallbackBus = buses.find((b) => !editableRuns.some((r) => Number(r.bus_id) === Number(b.id))) || null;
                    setEditableRuns((prev) => [
                      ...prev,
                      {
                        id: -(Date.now()),
                        bus_id: fallbackBus ? fallbackBus.id : null,
                        bus_code: fallbackBus ? fallbackBus.bus_code : `EXTRA-${prev.length + 1}`,
                        is_extra_bus: fallbackBus ? 0 : 1,
                        route_label: fallbackBus?.default_route_label || 'CUSTOM ROUTE',
                        corridor_code: fallbackBus?.default_corridor_code || 'CIKARANG_TAMBUN',
                        seat_capacity: fallbackBus?.seat_capacity || 45,
                        stop_ids: activeNonHubStops[0] ? [activeNonHubStops[0].id] : [],
                        order_ids: [],
                        passenger_count: 0,
                        trip_status: 'SCHEDULED',
                      },
                    ]);
                    setRunsDirty(true);
                  }}
                >
                  <Plus size={14} /> {t('Add Bus Run')}
                </button>
                {runsDirty && (
                  <>
                    <button
                      id="shuttle-discard-manual-runs-btn"
                      type="button"
                      className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                      disabled={busy}
                      onClick={() => syncEditableRunsFromWave(activeWave)}
                    >
                      <RotateCcw size={14} /> {t('Discard')}
                    </button>
                    <button
                      id="shuttle-save-manual-runs-btn"
                      type="button"
                      className="gf-btn gf-btn-primary gf-btn-sm pressable"
                      disabled={busy}
                      onClick={handleSaveManualRuns}
                    >
                      <Save size={14} /> {t('Save Manual Changes')}
                    </button>
                  </>
                )}
              </div>
            </div>

            {editableRuns.length === 0 ? (
              <EmptyState message={t('No drafted bus runs yet. Click Auto-Draft Schedule or add a custom run.')} />
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '10px' }}>
                {editableRuns.map((run, idx) => {
                  const isFocused = Number(selectedRunId) === Number(run.id);
                  const isLockedRun = ['IN_PROGRESS', 'COMPLETED'].includes(String(run.trip_status || '').toUpperCase());
                  const paxCount = Number(run.passenger_count || 0);
                  const cap = Math.max(1, Number(run.seat_capacity || 45));
                  const pct = Math.min(100, Math.round((paxCount / cap) * 100));
                  return (
                    <div
                      key={run.id}
                      style={{
                        borderRadius: '12px',
                        padding: '12px',
                        border: `2px solid ${isFocused ? '#0072de' : isLockedRun ? '#93c5fd' : 'var(--color-border)'}`,
                        background: 'var(--color-bg-card)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        height: '100%',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                          {isLockedRun && <StatusBadge label={`${t(run.trip_status)} (${t('Locked')})`} tone="blue" />}
                          {(Number(run.is_extra_bus || 0) === 1 || !run.bus_id) && <StatusBadge label={t('Extra Bus')} tone="red" />}
                          {run.is_flexible_driver_override && <StatusBadge label={t('Flexible Driver')} tone="amber" />}
                          {run.fm_run_status && run.fm_run_status !== 'PENDING' && (
                            <StatusBadge label={`FM: ${t(run.fm_run_status)}`} tone={run.fm_run_status === 'APPROVED' ? 'blue' : 'red'} />
                          )}
                          {['DELAYED', 'BREAKDOWN'].includes(String(run.incident_status || '').toUpperCase()) && (
                            <StatusBadge
                              label={`${t(run.incident_status)}${Number(run.delay_minutes || 0) > 0 ? ` +${run.delay_minutes}m` : ''}`}
                              tone={run.incident_status === 'BREAKDOWN' ? 'red' : 'amber'}
                            />
                          )}
                        </div>
                        {Number(run.estimated_rate_idr || 0) > 0 && (
                          <span style={{ fontSize: '11px', fontWeight: 800, color: '#005bb5' }}>
                            {formatIdr(run.estimated_rate_idr)}
                          </span>
                        )}
                      </div>

                      {['DELAYED', 'BREAKDOWN'].includes(String(run.incident_status || '').toUpperCase()) && Number(run.id) > 0 && (
                        <div
                          style={{
                            padding: '6px 8px',
                            borderRadius: '8px',
                            background: run.incident_status === 'BREAKDOWN' ? '#fee2e2' : '#fef3c7',
                            color: run.incident_status === 'BREAKDOWN' ? '#991b1b' : '#92400e',
                            fontSize: '11.5px',
                            fontWeight: 700,
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '6px',
                          }}
                        >
                          <span>
                            <AlertTriangle size={12} style={{ verticalAlign: 'middle', marginRight: '4px' }} />
                            {run.delay_reason || t('Bus Delay Alert')}
                          </span>
                          <button
                            type="button"
                            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                            style={{ minHeight: '24px', padding: '0 7px', fontSize: '10.5px' }}
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                await apiRequest(`/api/shuttle/runs/${run.id}/incident`, {
                                  method: 'POST',
                                  body: JSON.stringify({ incident_status: 'RESOLVED' }),
                                });
                                notify('success', t('Bus incident alert cleared.'));
                                await loadAdminShuttleData(true);
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            {t('Resolve')}
                          </button>
                        </div>
                      )}

                      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(108px, 125px) minmax(82px, 102px) minmax(0, 1fr)', gap: '5px', alignItems: 'center' }}>
                        <select
                          aria-label="NO BUS"
                          className="gf-select"
                          style={{ padding: '5px 7px', height: '34px', fontWeight: 800, fontSize: '12px' }}
                          value={run.bus_id || ''}
                          disabled={isLockedRun || !isFmOrAdmin}
                          onChange={(e) => {
                            const nextId = e.target.value ? Number(e.target.value) : null;
                            const busObj = nextId ? buses.find((b) => Number(b.id) === nextId) : null;
                            setEditableRuns((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      bus_id: nextId,
                                      is_extra_bus: nextId ? 0 : 1,
                                      bus_code: busObj?.bus_code || `EXTRA-${idx + 1}`,
                                      seat_capacity: busObj?.seat_capacity || item.seat_capacity,
                                    }
                                  : item
                              )
                            );
                            setRunsDirty(true);
                          }}
                        >
                          <option value="">{t('Extra / Standby Bus')}</option>
                          {buses.map((b) => {
                            const liveCap =
                              Number(b.id) === Number(run.bus_id) && Number(run.seat_capacity) > 0
                                ? Math.max(8, Math.min(80, Math.round(Number(run.seat_capacity))))
                                : Number(b.seat_capacity || 45);
                            return (
                              <option key={b.id} value={b.id}>
                                {formatBusCodeWithCapacity(b.bus_code, liveCap)}
                              </option>
                            );
                          })}
                        </select>
                        <input
                          aria-label={t('Bus Code')}
                          type="text"
                          className="gf-input"
                          style={{ height: '34px', padding: '5px 7px', fontWeight: 900, fontSize: '12px', color: '#0072de' }}
                          placeholder={t('Bus Code')}
                          value={run.bus_code || ''}
                          disabled={isLockedRun || !isFmOrAdmin}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditableRuns((prev) => prev.map((item, i) => (i === idx ? { ...item, bus_code: val } : item)));
                            setRunsDirty(true);
                          }}
                        />
                        <input
                          type="text"
                          className="gf-input"
                          style={{ height: '34px', padding: '5px 8px', fontWeight: 800, fontSize: '12px' }}
                          value={run.route_label}
                          disabled={isLockedRun || !isFmOrAdmin}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditableRuns((prev) => prev.map((item, i) => (i === idx ? { ...item, route_label: val } : item)));
                            setRunsDirty(true);
                          }}
                        />
                      </div>

                      {/* FM & Admin: Editable Seat Capacity per Route + Driver Pool / Saved Driver Config */}
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: Number(run.id) > 0 && isFmOrAdmin && !isLockedRun ? 'minmax(74px, 96px) minmax(0, 1fr) auto' : 'minmax(74px, 96px) minmax(0, 1fr)',
                          gap: '5px',
                          alignItems: 'center',
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span style={{ fontSize: '10px', fontWeight: 700, color: 'var(--color-text-secondary)' }}>{t('Capacity (Seats)')}</span>
                          <input
                            aria-label={t('Capacity (Seats)')}
                            type="number"
                            min={8}
                            max={80}
                            className="gf-input"
                            style={{ height: '30px', padding: '2px 7px', fontSize: '12px', fontWeight: 800 }}
                            value={run.seat_capacity === '' ? '' : (run.seat_capacity ?? 45)}
                            disabled={isLockedRun || !isFmOrAdmin}
                            onChange={(e) => {
                              const raw = e.target.value;
                              const num = Number(raw);
                              setEditableRuns((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        seat_capacity: raw,
                                        bus_code:
                                          raw !== '' && Number.isFinite(num) && num >= 8 && num <= 80
                                            ? syncBusCodeCapacityLabel(String(item.bus_code || ''), num)
                                            : item.bus_code,
                                      }
                                    : item
                                )
                              );
                              setRunsDirty(true);
                            }}
                            onBlur={() => {
                              const clamped = Math.max(8, Math.min(80, Math.round(Number(run.seat_capacity || 45)) || 45));
                              setEditableRuns((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        seat_capacity: clamped,
                                        bus_code: syncBusCodeCapacityLabel(String(item.bus_code || ''), clamped),
                                      }
                                    : item
                                )
                              );
                            }}
                          />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                          <span style={{ fontSize: '10px', fontWeight: 700, color: 'var(--color-text-secondary)' }}>{t('Driver Assignment (Pool / Saved)')}</span>
                          <select
                            aria-label={t('Flexible Driver Placement')}
                            className="gf-select"
                            style={{ height: '30px', padding: '2px 7px', fontSize: '11.5px', fontWeight: 700 }}
                            value={
                              String(run.driver_assignment_mode || '').toUpperCase() === 'POOL' || !run.driver_user_id
                                ? '__POOL__'
                                : String(run.run_driver_user_id || run.driver_user_id || '')
                            }
                            disabled={isLockedRun || !isFmOrAdmin}
                            onChange={(e) => {
                              const rawVal = e.target.value;
                              const isPool = rawVal === '__POOL__' || rawVal === '';
                              const nextDrvId = isPool ? null : Number(rawVal);
                              const drvObj = nextDrvId ? busDrivers.find((d) => Number(d.id) === nextDrvId) : null;
                              const busObj = run.bus_id ? buses.find((b) => Number(b.id) === Number(run.bus_id)) : null;
                              setEditableRuns((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        run_driver_user_id: nextDrvId,
                                        driver_user_id: nextDrvId,
                                        driver_name: isPool ? null : drvObj?.nickname || null,
                                        driver_assignment_mode: isPool ? 'POOL' : 'SAVED',
                                        save_as_bus_default: item.save_as_bus_default !== false,
                                        is_flexible_driver_override:
                                          !isPool && nextDrvId !== null && Number(nextDrvId) !== Number(busObj?.driver_user_id || 0),
                                      }
                                    : item
                                )
                              );
                              setRunsDirty(true);
                            }}
                          >
                            <option value="__POOL__">{t('Driver Pool (Open to Flexible Pool Drivers)')}</option>
                            {busDrivers
                              .filter((d) => Number(d.is_active) === 1)
                              .map((d) => (
                                <option key={d.id} value={String(d.id)}>
                                  {d.nickname} ({d.bus_code || t('Flexible Pool')})
                                </option>
                              ))}
                          </select>
                        </div>
                        {Number(run.id) > 0 && isFmOrAdmin && !isLockedRun && (
                          <button
                            type="button"
                            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                            style={{ minHeight: '30px', padding: '0 8px', fontSize: '11px', marginTop: '14px' }}
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                const parsedCap = Math.max(8, Math.min(80, Math.round(Number(run.seat_capacity || 45)) || 45));
                                const isPool =
                                  String(run.driver_assignment_mode || '').toUpperCase() === 'POOL' ||
                                  !(run.run_driver_user_id || run.driver_user_id);
                                const targetDrvId = isPool ? null : Number(run.run_driver_user_id || run.driver_user_id);
                                await apiRequest(`/api/shuttle/runs/${run.id}`, {
                                  method: 'PATCH',
                                  body: JSON.stringify({
                                    bus_code: syncBusCodeCapacityLabel(String(run.bus_code || ''), parsedCap),
                                    seat_capacity: parsedCap,
                                    driver_user_id: targetDrvId,
                                    driver_assignment_mode: isPool ? 'POOL' : 'SAVED',
                                    save_as_bus_default: run.save_as_bus_default !== false,
                                    route_label: run.route_label,
                                  }),
                                });
                                setRunsDirty(false);
                                notify(
                                  'success',
                                  run.save_as_bus_default !== false
                                    ? t('Capacity & driver configuration saved permanently for this bus (until changed).')
                                    : t('Run capacity & driver override saved for this wave.')
                                );
                                await loadAdminShuttleData(true);
                              } catch (err: any) {
                                notify('danger', t(err?.message || 'Failed to update run capacity & driver.'));
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            <Save size={12} /> {t('Apply')}
                          </button>
                        )}
                      </div>

                      {isFmOrAdmin && !isLockedRun && run.bus_id && (
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            fontSize: '11px',
                            fontWeight: 600,
                            color: 'var(--color-text-secondary)',
                            cursor: 'pointer',
                            userSelect: 'none',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={run.save_as_bus_default !== false}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setEditableRuns((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, save_as_bus_default: checked } : item))
                              );
                            }}
                          />
                          <span>{t('Save driver / pool setting permanently for this bus (until FM/Admin changes it)')}</span>
                        </label>
                      )}

                      {/* Occupancy Progress Bar (Samsung Blue) */}
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', fontWeight: 700, marginBottom: '3px' }}>
                          <span>
                            <Users size={12} style={{ verticalAlign: 'middle' }} /> {paxCount}/{cap} Pax ({pct}%)
                            {Number(run.no_show_count || 0) > 0 ? ` • ${run.no_show_count} ${t('No-Show')}` : ''}
                          </span>
                          <span>
                            {String(run.driver_assignment_mode || '').toUpperCase() === 'POOL' || !run.driver_name
                              ? t('Driver Pool (Open)')
                              : `${t('Saved')}: ${run.driver_name}`}
                          </span>
                        </div>
                        <div style={{ height: '6px', background: 'var(--color-bg-subtle)', borderRadius: '9999px', overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', background: paxCount > cap ? '#dc2626' : '#0072de' }} />
                        </div>
                      </div>

                      {/* B3: Temporary Substitute Bus Plate (for gate manifest & BAP accuracy) */}
                      {Number(run.id) > 0 && (
                        <div style={{ display: 'flex', gap: '5px', alignItems: 'center' }}>
                          <input
                            type="text"
                            className="gf-input"
                            style={{ flex: 1, height: '28px', padding: '2px 7px', fontSize: '11px' }}
                            placeholder={t('Substitute bus plate (optional, e.g. B 9988 CAD)')}
                            value={run.replacement_plate || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              setEditableRuns((prev) => prev.map((item, i) => (i === idx ? { ...item, replacement_plate: val } : item)));
                            }}
                          />
                          <button
                            type="button"
                            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                            style={{ minHeight: '28px', padding: '0 8px', fontSize: '11px' }}
                            disabled={busy}
                            onClick={async () => {
                              await apiRequest(`/api/shuttle/runs/${run.id}/replacement-bus`, {
                                method: 'PATCH',
                                body: JSON.stringify({ replacement_plate: run.replacement_plate || null }),
                              });
                              notify('success', t('Substitute bus plate saved.'));
                              await loadAdminShuttleData(true);
                            }}
                          >
                            {t('Save Plate')}
                          </button>
                        </div>
                      )}

                      {/* Main-road stop chips with reorder (< / >) + add/remove stops */}
                      <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                        {(run.stop_ids || []).map((sid: number, sIdx: number) => {
                          const st = stopMap.get(Number(sid));
                          if (!st) return null;
                          const canReorder = !isLockedRun && isFmOrAdmin && !st.is_hub;
                          return (
                            <span
                              key={`${sid}-${sIdx}`}
                              style={{
                                fontSize: '11px',
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: '6px',
                                background: 'var(--color-bg-subtle)',
                                color: 'var(--color-text-primary)',
                                border: '1px solid var(--color-border)',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                              }}
                            >
                              {canReorder && sIdx > 0 && (
                                <button
                                  type="button"
                                  title={t('Move Stop Earlier')}
                                  style={{ border: 'none', background: 'transparent', color: '#0072de', fontWeight: 900, cursor: 'pointer', padding: '0 1px' }}
                                  onClick={() => {
                                    setEditableRuns((prev) =>
                                      prev.map((item, i) => {
                                        if (i !== idx) return item;
                                        const arr = [...(item.stop_ids || [])];
                                        [arr[sIdx - 1], arr[sIdx]] = [arr[sIdx], arr[sIdx - 1]];
                                        return { ...item, stop_ids: arr, preserve_stop_order: true };
                                      })
                                    );
                                    setRunsDirty(true);
                                  }}
                                >
                                  &lt;
                                </button>
                              )}
                              <span>{st.short_label || st.name}</span>
                              {canReorder && sIdx < (run.stop_ids || []).length - 1 && (
                                <button
                                  type="button"
                                  title={t('Move Stop Later')}
                                  style={{ border: 'none', background: 'transparent', color: '#0072de', fontWeight: 900, cursor: 'pointer', padding: '0 1px' }}
                                  onClick={() => {
                                    setEditableRuns((prev) =>
                                      prev.map((item, i) => {
                                        if (i !== idx) return item;
                                        const arr = [...(item.stop_ids || [])];
                                        [arr[sIdx], arr[sIdx + 1]] = [arr[sIdx + 1], arr[sIdx]];
                                        return { ...item, stop_ids: arr, preserve_stop_order: true };
                                      })
                                    );
                                    setRunsDirty(true);
                                  }}
                                >
                                  &gt;
                                </button>
                              )}
                              {!isLockedRun && isFmOrAdmin && (
                                <button
                                  type="button"
                                  style={{ border: 'none', background: 'transparent', color: '#dc2626', fontWeight: 900, cursor: 'pointer', padding: 0 }}
                                  onClick={() => {
                                    setEditableRuns((prev) =>
                                      prev.map((item, i) =>
                                        i === idx
                                          ? { ...item, stop_ids: (item.stop_ids || []).filter((x: number) => Number(x) !== Number(sid)), preserve_stop_order: true }
                                          : item
                                      )
                                    );
                                    setRunsDirty(true);
                                  }}
                                >
                                  x
                                </button>
                              )}
                            </span>
                          );
                        })}
                        {!isLockedRun && isFmOrAdmin && (
                          <select
                            aria-label="Add main road stop"
                            className="gf-select"
                            style={{ height: '26px', padding: '0 6px', fontSize: '11px', width: 'auto' }}
                            value=""
                            onChange={(e) => {
                              const addId = Number(e.target.value);
                              if (!addId) return;
                              setEditableRuns((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        stop_ids: (item.stop_ids || []).includes(addId) ? item.stop_ids : [...(item.stop_ids || []), addId],
                                        preserve_stop_order: true,
                                      }
                                    : item
                                )
                              );
                              setRunsDirty(true);
                            }}
                          >
                            <option value="">+ Stop</option>
                            {activeNonHubStops.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      {/* Booking-based passenger list with flexible Move to Bus reassignment (FM/Admin) */}
                      {(() => {
                        const runKey = String(run.id || `tmp-${idx}`);
                        const runOrders = (activeWave?.orders || []).filter((o: any) => (run.order_ids || []).includes(Number(o.id)));
                        const isExpanded = expandedPaxRunKey === runKey;
                        return (
                          <div style={{ borderTop: '1px dashed var(--color-border)', paddingTop: '6px' }}>
                            <button
                              type="button"
                              className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                              style={{ minHeight: '24px', padding: '0 7px', fontSize: '11px', width: '100%', justifyContent: 'space-between' }}
                              onClick={() => setExpandedPaxRunKey(isExpanded ? null : runKey)}
                            >
                              <span>
                                <Users size={11} style={{ verticalAlign: 'middle' }} /> {t('Booked Passengers')} ({runOrders.length})
                              </span>
                              <span>{isExpanded ? t('Hide') : t('Arrange')}</span>
                            </button>
                            {isExpanded && (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px', maxHeight: '160px', overflowY: 'auto' }}>
                                {runOrders.length === 0 ? (
                                  <div className="type-caption" style={{ fontSize: '11px' }}>
                                    {t('No passengers assigned to this bus yet.')}
                                  </div>
                                ) : (
                                  runOrders.map((ord: any) => (
                                    <div
                                      key={ord.id}
                                      style={{
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        gap: '6px',
                                        padding: '4px 6px',
                                        borderRadius: '6px',
                                        background: 'var(--color-bg-subtle)',
                                        border: '1px solid var(--color-border)',
                                        fontSize: '11px',
                                      }}
                                    >
                                      <div style={{ minWidth: 0 }}>
                                        <div style={{ fontWeight: 700, color: 'var(--color-text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                          {ord.user_nickname}
                                        </div>
                                        <div className="type-caption" style={{ fontSize: '10px' }}>
                                          {activeWave.direction === 'OUTBOUND' ? ord.dropoff_short_label || ord.dropoff_stop_name : ord.pickup_short_label || ord.pickup_stop_name}
                                        </div>
                                      </div>
                                      {!isLockedRun && isFmOrAdmin && editableRuns.length > 1 && (
                                        <select
                                          aria-label={t('Move to Bus')}
                                          className="gf-select"
                                          style={{ height: '24px', padding: '0 4px', fontSize: '10.5px', width: '102px' }}
                                          value={String(idx)}
                                          onChange={(e) => {
                                            const targetIdx = Number(e.target.value);
                                            if (targetIdx === idx) return;
                                            const targetStopId =
                                              activeWave.direction === 'OUTBOUND' ? Number(ord.dropoff_stop_id) : Number(ord.pickup_stop_id);
                                            setEditableRuns((prev) =>
                                              prev.map((item, i) => {
                                                if (i === idx) {
                                                  return {
                                                    ...item,
                                                    order_ids: (item.order_ids || []).filter((oid: number) => Number(oid) !== Number(ord.id)),
                                                  };
                                                }
                                                if (i === targetIdx) {
                                                  const nextOrders = (item.order_ids || []).includes(Number(ord.id))
                                                    ? item.order_ids
                                                    : [...(item.order_ids || []), Number(ord.id)];
                                                  const nextStops =
                                                    targetStopId && !(item.stop_ids || []).includes(targetStopId)
                                                      ? [...(item.stop_ids || []), targetStopId]
                                                      : item.stop_ids || [];
                                                  return { ...item, order_ids: nextOrders, stop_ids: nextStops };
                                                }
                                                return item;
                                              })
                                            );
                                            setRunsDirty(true);
                                          }}
                                        >
                                          {editableRuns.map((er, eIdx) => (
                                            <option key={er.id || eIdx} value={String(eIdx)}>
                                              {er.bus_code || `BUS #${eIdx + 1}`}
                                            </option>
                                          ))}
                                        </select>
                                      )}
                                    </div>
                                  ))
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', marginTop: 'auto', paddingTop: '4px' }}>
                        <button
                          type="button"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          onClick={() => setSelectedRunId(Number(run.id))}
                        >
                          <Route size={13} /> {isFocused ? t('Shown on Map') : t('Preview Map')}
                        </button>
                        {!isLockedRun && (
                          <button
                            type="button"
                            className="gf-btn gf-btn-outline-danger gf-btn-sm pressable"
                            onClick={() => {
                              setEditableRuns((prev) => prev.filter((_, i) => i !== idx));
                              setRunsDirty(true);
                            }}
                          >
                            <Trash2 size={13} /> {t('Remove')}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      ) : subTab === 'LIVE_GPS' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div
            id="shuttle-admin-live-map-canvas"
            className={`gf-map-expandable-wrap ${mapExpanded ? 'is-expanded' : ''}`}
            style={{
              height: mapExpanded ? '100dvh' : '380px',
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
              shuttleOverlay={mapOverlay}
              isExpanded={mapExpanded}
              onToggleExpand={() => setMapExpanded((v) => !v)}
              showExpandPill
            />
          </div>
          <div className="gf-card-flat">
            <h3 className="type-title" style={{ margin: '0 0 10px', fontSize: '15px' }}>
              {t('Live Shuttle Bus Fleet Telemetry')} ({liveBuses.length})
            </h3>
            {liveBuses.length === 0 ? (
              <EmptyState message={t('No active Shuttle Bus telemetry yet.')} />
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '8px' }}>
                {liveBuses.map((b) => (
                  <div
                    key={b.id}
                    style={{
                      padding: '10px',
                      borderRadius: '10px',
                      border: `1.5px solid ${Number(b.is_online) === 1 ? '#0072de' : 'var(--color-border)'}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '5px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 900, fontSize: '14px', color: '#0072de' }}>{b.bus_code}</span>
                      <StatusBadge label={Number(b.is_online) === 1 ? t('ONLINE GPS') : t('Offline')} tone={Number(b.is_online) === 1 ? 'blue' : 'neutral'} />
                    </div>
                    <div style={{ fontSize: '12px', fontWeight: 700 }}>{b.active_route_label || b.default_route_label}</div>
                    <div className="type-caption">
                      {t('Driver')}: {b.driver_name || '-'} • {b.last_phone_state || 'IDLE'}
                    </div>
                    <div className="type-caption">
                      {b.last_gps_at ? `GPS: ${new Date(b.last_gps_at).toLocaleTimeString()}` : t('Waiting for Bus Driver GPS...')}
                    </div>
                    {b.last_lat != null && (
                      <button
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        onClick={() => setFocusedLiveBusId((prev) => (prev === Number(b.id) ? null : Number(b.id)))}
                      >
                        {focusedLiveBusId === Number(b.id) ? t('Show All Buses') : t('Focus on Map')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : subTab === 'BUSES_DRIVERS' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Pending Self-Registered Shuttle Bus Drivers (FM & Admin 1-Click Approval + Bus Assignment) */}
          {pendingBusDrivers.length > 0 && (
            <div
              id="shuttle-pending-bus-drivers-card"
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
                  <h3 className="type-title" style={{ margin: 0, fontSize: '15px', color: '#005bb5', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <ShieldCheck size={16} style={{ color: '#0072de' }} />
                    <span>{t('Pending Bus Driver Registrations')} ({pendingBusDrivers.length})</span>
                  </h3>
                  <p className="type-caption" style={{ margin: '2px 0 0' }}>
                    {t('Self-registered charter bus drivers awaiting Fleet Manager or Admin verification.')}
                  </p>
                </div>
                <StatusBadge label={`${pendingBusDrivers.length} ${t('Pending Approval')}`} tone="blue" />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {pendingBusDrivers.map((pDrv) => (
                  <div
                    key={pDrv.id}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      background: 'var(--color-bg-elevated, #ffffff)',
                      border: '1px solid var(--color-border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', flexWrap: 'wrap' }}>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: '13.5px' }}>{pDrv.nickname}</div>
                        <div className="type-caption">
                          @{pDrv.group_username}
                          {pDrv.vendor_note ? ` • ${pDrv.vendor_note}` : ''}
                        </div>
                      </div>
                      <StatusBadge label={t('Pending Approval')} tone="amber" />
                    </div>

                    {isFmOrAdmin && (
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <select
                          aria-label={`Assign bus for ${pDrv.nickname}`}
                          className="gf-select"
                          style={{ flex: '1 1 200px', height: '34px', padding: '4px 8px', fontSize: '12.5px' }}
                          value={pendingBusAssignMap[pDrv.id] || ''}
                          onChange={(e) => setPendingBusAssignMap((m) => ({ ...m, [pDrv.id]: e.target.value }))}
                        >
                          <option value="">{t('Flexible Pool (Not Fixed to 1 Bus)')}</option>
                          {buses.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.bus_code} ({b.default_route_label || b.vendor_name})
                            </option>
                          ))}
                        </select>
                        <button
                          id={`shuttle-approve-bus-driver-${pDrv.id}`}
                          type="button"
                          className="gf-btn gf-btn-primary gf-btn-sm pressable"
                          style={{ minHeight: '34px', padding: '0 12px' }}
                          disabled={busy}
                          onClick={() => handleDecidePendingBusDriver(Number(pDrv.id), 'APPROVE')}
                        >
                          <CheckCircle2 size={14} /> {t('Approve & Assign')}
                        </button>
                        <button
                          id={`shuttle-reject-bus-driver-${pDrv.id}`}
                          type="button"
                          className="gf-btn gf-btn-outline-danger gf-btn-sm pressable"
                          style={{ minHeight: '34px', padding: '0 12px' }}
                          disabled={busy}
                          onClick={() => handleDecidePendingBusDriver(Number(pDrv.id), 'REJECT')}
                        >
                          {t('Reject')}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '12px' }}>
          {/* Separate Bus Driver Login Accounts */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <h3 className="type-title" style={{ margin: 0, fontSize: '15px' }}>{t('Separate Bus Driver Logins')}</h3>
              <p className="type-caption" style={{ margin: '2px 0 0' }}>
                {t('Dedicated DRV accounts with driver_kind=SHUTTLE_BUS; stays signed in and sends background GPS for their assigned charter bus.')}
              </p>
            </div>

            <form onSubmit={handleCreateBusDriver} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <input
                id="shuttle-driver-name-input"
                type="text"
                className="gf-input"
                placeholder={t('Bus Driver Nickname (e.g. Pak Eko - Bus 36 XO)')}
                value={driverForm.nickname}
                onChange={(e) => setDriverForm((p) => ({ ...p, nickname: e.target.value }))}
                required
              />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <input
                  id="shuttle-driver-username-input"
                  type="text"
                  className="gf-input"
                  placeholder={t('Username (e.g. bus_l93)')}
                  value={driverForm.group_username}
                  onChange={(e) => setDriverForm((p) => ({ ...p, group_username: e.target.value }))}
                  required
                />
                <input
                  id="shuttle-driver-password-input"
                  type="password"
                  className="gf-input"
                  placeholder={t('Password (min 6 chars)')}
                  value={driverForm.password}
                  onChange={(e) => setDriverForm((p) => ({ ...p, password: e.target.value }))}
                  required
                />
              </div>
              <select
                id="shuttle-driver-bus-select"
                className="gf-select"
                value={driverForm.shuttle_bus_id}
                onChange={(e) => setDriverForm((p) => ({ ...p, shuttle_bus_id: e.target.value }))}
              >
                <option value="">-- {t('Flexible Pool (Not Fixed to 1 Bus)')} --</option>
                {buses.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.bus_code} ({b.default_route_label || b.vendor_name})
                  </option>
                ))}
              </select>
              <button id="shuttle-create-driver-btn" type="submit" className="gf-btn gf-btn-primary gf-btn-sm pressable" disabled={busy}>
                <UserPlus size={14} /> {t('Create Bus Driver Login')}
              </button>
            </form>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {busDrivers.length === 0 ? (
                <EmptyState message={t('No Bus Driver logins created yet.')} />
              ) : (
                busDrivers.map((drv) => (
                  <div
                    key={drv.id}
                    style={{
                      padding: '10px',
                      borderRadius: '10px',
                      border: '1px solid var(--color-border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: '13px' }}>{drv.nickname}</div>
                        <div className="type-caption">
                          @{drv.group_username}
                        </div>
                      </div>
                      <StatusBadge label={drv.bus_code ? `${drv.bus_code}` : t('Flexible Pool')} tone={drv.bus_code ? 'blue' : 'amber'} />
                    </div>

                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <select
                        className="gf-select"
                        style={{ flex: '1 1 130px', height: '32px', padding: '4px 8px', fontSize: '12px' }}
                        value={drv.shuttle_bus_id || ''}
                        onChange={(e) =>
                          handlePatchBusDriver(Number(drv.id), {
                            shuttle_bus_id: e.target.value ? Number(e.target.value) : null,
                          })
                        }
                      >
                        <option value="">{t('Flexible Pool (Not Fixed to 1 Bus)')}</option>
                        {buses.map((b) => (
                          <option key={b.id} value={b.id}>
                            {formatBusCodeWithCapacity(b.bus_code, b.seat_capacity)}
                          </option>
                        ))}
                      </select>
                      <input
                        type="password"
                        className="gf-input"
                        style={{ width: '110px', height: '32px', padding: '4px 8px', fontSize: '12px' }}
                        placeholder={t('New password')}
                        value={resetPwdMap[drv.id] || ''}
                        onChange={(e) => setResetPwdMap((m) => ({ ...m, [drv.id]: e.target.value }))}
                      />
                      <button
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        style={{ minHeight: '32px', padding: '0 8px' }}
                        disabled={!resetPwdMap[drv.id] || resetPwdMap[drv.id].length < 6}
                        onClick={() => {
                          handlePatchBusDriver(Number(drv.id), { password: resetPwdMap[drv.id] });
                          setResetPwdMap((m) => ({ ...m, [drv.id]: '' }));
                        }}
                      >
                        <KeyRound size={12} /> {t('Reset')}
                      </button>
                      <button
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        style={{ minHeight: '32px', padding: '0 8px' }}
                        onClick={() => handlePatchBusDriver(Number(drv.id), { is_active: Number(drv.is_active) === 1 ? 0 : 1 })}
                      >
                        {Number(drv.is_active) === 1 ? t('Disable') : t('Enable')}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Charter Bus Registry & Compliance (STNK / KIR / SIM + Capacity Editor + Substitute Plate) */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h3 className="type-title" style={{ margin: 0, fontSize: '15px' }}>{t('Charter Bus Fleet Registry & Compliance')}</h3>

            {complianceAlerts.length > 0 && (
              <div style={{ padding: '9px 10px', borderRadius: '9px', background: '#fee2e2', border: '1px solid #fecaca', fontSize: '12px', color: '#991b1b' }}>
                <strong style={{ display: 'flex', alignItems: 'center', gap: '5px', marginBottom: '4px' }}>
                  <AlertTriangle size={14} /> {t('Document Compliance Alerts (STNK / KIR / SIM)')} ({complianceAlerts.length})
                </strong>
                {complianceAlerts.map((al, i) => (
                  <div key={i}>
                    • <strong>{al.bus_code}</strong>: {al.doc_type} ({al.expiry_date}) —{' '}
                    {al.status === 'EXPIRED' ? t('EXPIRED') : `${al.days_remaining}d ${t('left')}`}
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handleCreateBus} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <input
                  type="text"
                  className="gf-input"
                  placeholder={t('NO BUS Code (e.g. 42 XO)')}
                  value={busForm.bus_code}
                  onChange={(e) => setBusForm((p) => ({ ...p, bus_code: e.target.value }))}
                  required
                />
                {vendors.length > 0 ? (
                  <select
                    className="gf-select"
                    value={busForm.vendor_id}
                    onChange={(e) => {
                      const vid = e.target.value;
                      const vObj = vendors.find((v) => String(v.id) === vid);
                      setBusForm((p) => ({ ...p, vendor_id: vid, vendor_name: vObj?.name || p.vendor_name }));
                    }}
                  >
                    <option value="">-- {t('Select PO Bus Vendor')} --</option>
                    {vendors.map((v) => (
                      <option key={v.id} value={v.id}>{v.name}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    className="gf-input"
                    placeholder={t('Vendor Name')}
                    value={busForm.vendor_name}
                    onChange={(e) => setBusForm((p) => ({ ...p, vendor_name: e.target.value }))}
                  />
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 100px 1fr', gap: '8px' }}>
                <select
                  className="gf-select"
                  value={busForm.bus_category}
                  onChange={(e) => {
                    const cat = e.target.value as 'BIG_BUS' | 'MEDIUM_BUS';
                    setBusForm((p) => ({ ...p, bus_category: cat, seat_capacity: cat === 'MEDIUM_BUS' ? '29' : '45' }));
                  }}
                >
                  <option value="BIG_BUS">BIG BUS (45)</option>
                  <option value="MEDIUM_BUS">MEDIUM BUS (29)</option>
                </select>
                <input
                  type="number"
                  min={8}
                  max={80}
                  className="gf-input"
                  value={busForm.seat_capacity}
                  onChange={(e) => setBusForm((p) => ({ ...p, seat_capacity: e.target.value }))}
                  onBlur={() => {
                    const clamped = Math.max(8, Math.min(80, Math.round(Number(busForm.seat_capacity || 45)) || 45));
                    setBusForm((p) => ({ ...p, seat_capacity: String(clamped) }));
                  }}
                />
                <input
                  type="text"
                  className="gf-input"
                  placeholder={t('Plate (optional)')}
                  value={busForm.registration_plate}
                  onChange={(e) => setBusForm((p) => ({ ...p, registration_plate: e.target.value }))}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' }}>
                <input type="date" className="gf-input" title="STNK Expiry" value={busForm.stnk_expiry} onChange={(e) => setBusForm((p) => ({ ...p, stnk_expiry: e.target.value }))} />
                <input type="date" className="gf-input" title="KIR Expiry" value={busForm.kir_expiry} onChange={(e) => setBusForm((p) => ({ ...p, kir_expiry: e.target.value }))} />
                <input type="date" className="gf-input" title="SIM Driver Expiry" value={busForm.driver_sim_expiry} onChange={(e) => setBusForm((p) => ({ ...p, driver_sim_expiry: e.target.value }))} />
              </div>
              <input
                type="text"
                className="gf-input"
                placeholder={t('Default RUTE BUS Label (e.g. CIKARANG - TAMBUN)')}
                value={busForm.default_route_label}
                onChange={(e) => setBusForm((p) => ({ ...p, default_route_label: e.target.value }))}
              />
              <button type="submit" className="gf-btn gf-btn-primary gf-btn-sm pressable" disabled={busy}>
                <Plus size={14} /> {t('Add Charter Bus')}
              </button>
            </form>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '7px', maxHeight: '520px', overflowY: 'auto' }}>
              {buses.map((b) => {
                const draft = busComplianceDraft[b.id] || {
                  bus_code: String(b.bus_code || ''),
                  driver_user_id: b.driver_user_id ? String(b.driver_user_id) : '',
                  seat_capacity: String(b.seat_capacity ?? 45),
                  bus_category: (String(b.bus_category || 'BIG_BUS').toUpperCase() === 'MEDIUM_BUS' ? 'MEDIUM_BUS' : 'BIG_BUS') as
                    | 'BIG_BUS'
                    | 'MEDIUM_BUS',
                  default_route_label: b.default_route_label || '',
                  stnk_expiry: b.stnk_expiry || '',
                  kir_expiry: b.kir_expiry || '',
                  driver_sim_expiry: b.driver_sim_expiry || '',
                  replacement_plate: b.replacement_plate || '',
                };
                const hasWarn = ['EXPIRED', 'EXPIRING_SOON'].includes(b.stnk_status) || ['EXPIRED', 'EXPIRING_SOON'].includes(b.kir_status) || ['EXPIRED', 'EXPIRING_SOON'].includes(b.sim_status);
                return (
                  <div
                    key={b.id}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '10px',
                      border: `1px solid ${hasWarn ? '#fca5a5' : 'var(--color-border)'}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 900, fontSize: '13px', color: '#0072de' }}>
                          {formatBusCodeWithCapacity(
                            draft.bus_code || b.bus_code,
                            Math.max(8, Math.min(80, Math.round(Number(draft.seat_capacity || b.seat_capacity || 45)) || 45))
                          )}{' '}
                          • <span style={{ color: 'var(--color-text-primary)' }}>{draft.seat_capacity || b.seat_capacity} {t('Seats')}</span> • {b.vendor_name}
                        </div>
                        <div className="type-caption" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {b.registration_plate || '-'} {b.replacement_plate ? `-> ${t('Sub')}: ${b.replacement_plate}` : ''} • {b.default_route_label || '-'} •{' '}
                          {b.driver_name && String(b.driver_assignment_mode || 'SAVED').toUpperCase() !== 'POOL'
                            ? `${t('Saved')}: ${b.driver_name}`
                            : t('Driver Pool (Open)')}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        onClick={async () => {
                          await apiRequest(`/api/shuttle/buses/${b.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ is_active: Number(b.is_active) === 1 ? 0 : 1 }),
                          });
                          await loadAdminShuttleData(true);
                        }}
                      >
                        {Number(b.is_active) === 1 ? t('Active') : t('Disabled')}
                      </button>
                    </div>
                    {/* FM & Admin Inline Bus Code + Assign Driver by Bus */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(86px, 108px) minmax(0, 1fr)', gap: '5px', alignItems: 'center' }}>
                      <input
                        aria-label={t('Bus Code')}
                        type="text"
                        className="gf-input"
                        style={{ height: '28px', padding: '2px 6px', fontSize: '11.5px', fontWeight: 900, color: '#0072de' }}
                        placeholder={t('Bus Code')}
                        disabled={!isFmOrAdmin}
                        value={draft.bus_code}
                        onChange={(e) =>
                          setBusComplianceDraft((m) => ({
                            ...m,
                            [b.id]: { ...draft, bus_code: e.target.value },
                          }))
                        }
                      />
                      <select
                        aria-label={t('Assign Driver by Bus')}
                        className="gf-select"
                        style={{ height: '28px', padding: '2px 6px', fontSize: '11px', fontWeight: 700 }}
                        disabled={!isFmOrAdmin}
                        value={draft.driver_user_id}
                        onChange={(e) =>
                          setBusComplianceDraft((m) => ({
                            ...m,
                            [b.id]: { ...draft, driver_user_id: e.target.value },
                          }))
                        }
                      >
                        <option value="">{t('Driver Pool (Open to Pool Drivers)')}</option>
                        {busDrivers
                          .filter((d) => Number(d.is_active) === 1)
                          .map((d) => (
                            <option key={d.id} value={String(d.id)}>
                              {d.nickname} {d.bus_code ? `(${d.bus_code})` : `(${t('Flexible Pool')})`}
                            </option>
                          ))}
                      </select>
                    </div>
                    {/* FM & Admin Inline Bus Capacity, Category & Default Route Editor */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(92px, 112px) minmax(60px, 74px) minmax(0, 1fr)', gap: '5px', alignItems: 'center' }}>
                      <select
                        className="gf-select"
                        style={{ height: '28px', padding: '2px 5px', fontSize: '11px', fontWeight: 700 }}
                        value={draft.bus_category}
                        disabled={!isFmOrAdmin}
                        onChange={(e) => {
                          const nextCat = e.target.value as 'BIG_BUS' | 'MEDIUM_BUS';
                          const nextCapNum = nextCat === 'MEDIUM_BUS' ? 29 : 45;
                          setBusComplianceDraft((m) => ({
                            ...m,
                            [b.id]: {
                              ...draft,
                              bus_category: nextCat,
                              seat_capacity: String(nextCapNum),
                              bus_code: syncBusCodeCapacityLabel(draft.bus_code || b.bus_code, nextCapNum),
                            },
                          }));
                        }}
                      >
                        <option value="BIG_BUS">BIG BUS</option>
                        <option value="MEDIUM_BUS">MEDIUM BUS</option>
                      </select>
                      <input
                        aria-label={t('Capacity (Seats)')}
                        type="number"
                        min={8}
                        max={80}
                        className="gf-input"
                        style={{ height: '28px', padding: '2px 6px', fontSize: '11.5px', fontWeight: 800 }}
                        title={t('Capacity (Seats)')}
                        disabled={!isFmOrAdmin}
                        value={draft.seat_capacity}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const num = Number(raw);
                          setBusComplianceDraft((m) => ({
                            ...m,
                            [b.id]: {
                              ...draft,
                              seat_capacity: raw,
                              bus_code:
                                raw !== '' && Number.isFinite(num) && num >= 8 && num <= 80
                                  ? syncBusCodeCapacityLabel(draft.bus_code || b.bus_code, num)
                                  : draft.bus_code,
                            },
                          }));
                        }}
                        onBlur={() => {
                          const clamped = Math.max(8, Math.min(80, Math.round(Number(draft.seat_capacity || b.seat_capacity || 45)) || 45));
                          setBusComplianceDraft((m) => ({
                            ...m,
                            [b.id]: {
                              ...draft,
                              seat_capacity: String(clamped),
                              bus_code: syncBusCodeCapacityLabel(draft.bus_code || b.bus_code, clamped),
                            },
                          }));
                        }}
                      />
                      <input
                        type="text"
                        className="gf-input"
                        style={{ height: '28px', padding: '2px 6px', fontSize: '11px' }}
                        placeholder={t('Default RUTE BUS Label')}
                        disabled={!isFmOrAdmin}
                        value={draft.default_route_label}
                        onChange={(e) =>
                          setBusComplianceDraft((m) => ({
                            ...m,
                            [b.id]: { ...draft, default_route_label: e.target.value },
                          }))
                        }
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '5px', alignItems: 'center' }}>
                      <input
                        type="date"
                        className="gf-input"
                        style={{ height: '28px', padding: '2px 5px', fontSize: '11px' }}
                        title="STNK Expiry"
                        value={draft.stnk_expiry}
                        onChange={(e) => setBusComplianceDraft((m) => ({ ...m, [b.id]: { ...draft, stnk_expiry: e.target.value } }))}
                      />
                      <input
                        type="date"
                        className="gf-input"
                        style={{ height: '28px', padding: '2px 5px', fontSize: '11px' }}
                        title="KIR Expiry"
                        value={draft.kir_expiry}
                        onChange={(e) => setBusComplianceDraft((m) => ({ ...m, [b.id]: { ...draft, kir_expiry: e.target.value } }))}
                      />
                      <input
                        type="text"
                        className="gf-input"
                        style={{ height: '28px', padding: '2px 6px', fontSize: '11px' }}
                        placeholder={t('Sub Plate')}
                        value={draft.replacement_plate}
                        onChange={(e) => setBusComplianceDraft((m) => ({ ...m, [b.id]: { ...draft, replacement_plate: e.target.value } }))}
                      />
                      <button
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        style={{ minHeight: '28px', padding: '0 8px', fontSize: '11px' }}
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            const parsedCap = Math.max(8, Math.min(80, Math.round(Number(draft.seat_capacity || b.seat_capacity || 45)) || 45));
                            const nextDriverId = draft.driver_user_id ? Number(draft.driver_user_id) : null;
                            await apiRequest(`/api/shuttle/buses/${b.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({
                                bus_code: syncBusCodeCapacityLabel(draft.bus_code.trim() || b.bus_code, parsedCap),
                                driver_user_id: nextDriverId,
                                driver_assignment_mode: nextDriverId ? 'SAVED' : 'POOL',
                                bus_category: draft.bus_category,
                                seat_capacity: parsedCap,
                                default_route_label: draft.default_route_label || null,
                                stnk_expiry: draft.stnk_expiry || null,
                                kir_expiry: draft.kir_expiry || null,
                                driver_sim_expiry: draft.driver_sim_expiry || null,
                                replacement_plate: draft.replacement_plate || null,
                              }),
                            });
                            setBusComplianceDraft((m) => {
                              const next = { ...m };
                              delete next[b.id];
                              return next;
                            });
                            notify('success', t('Bus capacity, driver/pool config & docs saved (persists until changed).'));
                            await loadAdminShuttleData(true);
                          } catch (err: any) {
                            notify('danger', t(err?.message || 'Failed to save bus settings.'));
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        {t('Save Bus')}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        </div>
      ) : (
        /* Approved Main-Road Stops Manager + Fixed Route Boarding QR Posters */
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div>
              <h3 className="type-title" style={{ margin: 0, fontSize: '15px' }}>{t('Fixed Route Boarding QR Posters (For Bus Drivers)')}</h3>
              <p className="type-caption" style={{ margin: '2px 0 0' }}>
                {t('Each route has a system-generated QR code. Regenerating immediately invalidates the old printed QR to prevent fake manifests.')}
              </p>
            </div>

            {isFmOrAdmin && (
              <form
                id="shuttle-admin-create-qr-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!qrCreateForm.route_name.trim()) return;
                  setQrBusyId('create');
                  try {
                    const res = await apiRequest('/api/shuttle/route-qrs', {
                      method: 'POST',
                      body: JSON.stringify({
                        route_name: qrCreateForm.route_name.trim(),
                        corridor_code: qrCreateForm.corridor_code,
                        bus_id: qrCreateForm.bus_id ? Number(qrCreateForm.bus_id) : null,
                      }),
                    });
                    if (Array.isArray(res?.routeQrs)) setRouteQrs(res.routeQrs);
                    setQrCreateForm((prev) => ({ ...prev, route_name: '', bus_id: '' }));
                    notify('success', `${t('Created fresh Route QR')}: ${res?.routeQr?.route_qr_code || ''}`);
                  } catch (err: any) {
                    notify('danger', err?.message || 'Failed to create Route QR.');
                  } finally {
                    setQrBusyId(null);
                  }
                }}
                style={{
                  display: 'flex',
                  gap: '6px',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  padding: '9px',
                  borderRadius: '10px',
                  background: 'var(--color-bg-subtle)',
                  border: '1px solid var(--color-border)',
                }}
              >
                <input
                  id="shuttle-qr-create-name"
                  type="text"
                  className="gf-input"
                  style={{ flex: '1 1 160px', height: '34px', fontSize: '12px' }}
                  placeholder={t('New Route / Bus QR Name (e.g. CAKUNG EXPRESS)')}
                  value={qrCreateForm.route_name}
                  onChange={(e) => setQrCreateForm((p) => ({ ...p, route_name: e.target.value }))}
                  required
                />
                <select
                  id="shuttle-qr-create-corridor"
                  className="gf-input"
                  style={{ flex: '1 1 150px', height: '34px', fontSize: '12px' }}
                  value={qrCreateForm.corridor_code}
                  onChange={(e) => setQrCreateForm((p) => ({ ...p, corridor_code: e.target.value }))}
                >
                  {corridors
                    .filter((c: any) => String(c.code || '').toUpperCase() !== 'HUB')
                    .map((c: any) => (
                      <option key={c.code} value={c.code}>
                        {c.name}
                      </option>
                    ))}
                </select>
                <select
                  id="shuttle-qr-create-bus"
                  className="gf-input"
                  style={{ flex: '0 1 160px', height: '34px', fontSize: '12px' }}
                  value={qrCreateForm.bus_id}
                  onChange={(e) => setQrCreateForm((p) => ({ ...p, bus_id: e.target.value }))}
                >
                  <option value="">{t('Link Bus (Optional)')}</option>
                  {buses.map((b: any) => (
                    <option key={b.id} value={b.id}>
                      {b.bus_code} ({b.default_route_label || b.default_corridor_code})
                    </option>
                  ))}
                </select>
                <button
                  id="shuttle-qr-create-submit"
                  type="submit"
                  className="gf-btn gf-btn-primary gf-btn-sm pressable"
                  disabled={qrBusyId === 'create'}
                >
                  <Plus size={13} /> {qrBusyId === 'create' ? t('Creating...') : t('Add Route QR')}
                </button>
              </form>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px', alignItems: 'stretch' }}>
              {routeQrs.map((c: any) => {
                const qrVal = String(c.route_qr_code);
                const qrId = Number(c.id);
                const isQrBusy = qrBusyId === qrId;
                const printPoster = () => {
                  openPrintableHtmlDocument(
                    buildPrintableRouteQrHtml({
                      routeQrCode: qrVal,
                      routeCode: c.route_code,
                      routeName: c.route_name,
                      corridorName: c.corridor_name,
                      busCode: c.default_bus_code || null,
                      stopNames: c.stop_names || [],
                    }),
                    { title: `Route QR - ${c.route_name}` }
                  );
                };
                const handleRegenerateQr = async () => {
                  if (
                    !window.confirm(
                      t(
                        `Regenerate QR for ${c.route_name}? The old printed QR (${qrVal}) will stop working immediately.`
                      )
                    )
                  ) {
                    return;
                  }
                  setQrBusyId(qrId);
                  try {
                    const res = await apiRequest(`/api/shuttle/route-qrs/${qrId}/regenerate`, { method: 'POST', body: JSON.stringify({}) });
                    if (Array.isArray(res?.routeQrs)) setRouteQrs(res.routeQrs);
                    notify(
                      'success',
                      `${t('Regenerated')} ${c.route_name} -> ${res?.routeQr?.route_qr_code || ''} (${t('old QR invalidated')})`
                    );
                  } catch (err: any) {
                    notify('danger', err?.message || 'Failed to regenerate Route QR.');
                  } finally {
                    setQrBusyId(null);
                  }
                };
                const handleDeleteQr = async () => {
                  if (!window.confirm(t(`Delete Route QR for ${c.route_name}? Passengers will no longer be able to scan it.`))) {
                    return;
                  }
                  setQrBusyId(qrId);
                  try {
                    const res = await apiRequest(`/api/shuttle/route-qrs/${qrId}`, { method: 'DELETE' });
                    if (Array.isArray(res?.routeQrs)) setRouteQrs(res.routeQrs);
                    notify('info', `${t('Deleted Route QR')}: ${c.route_name}`);
                  } catch (err: any) {
                    notify('danger', err?.message || 'Failed to delete Route QR.');
                  } finally {
                    setQrBusyId(null);
                  }
                };
                return (
                  <div
                    key={c.id || c.route_code}
                    style={{
                      padding: '10px',
                      borderRadius: '10px',
                      border: '1px solid var(--color-border)',
                      background: 'var(--color-bg-card)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      height: '100%',
                    }}
                  >
                    <QrCodeSvg
                      value={qrVal}
                      size={72}
                      label={`Route QR ${c.route_name}`}
                      modalTitle={c.route_name}
                      modalSubtitle={`${t('Fixed Route Boarding QR')} • v${c.qr_version || 1}`}
                      onPrint={printPoster}
                    />
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 900, fontSize: '13px', color: 'var(--color-text-primary)' }}>{c.route_name}</span>
                        <StatusBadge label={`v${c.qr_version || 1}`} tone="blue" />
                        {c.default_bus_code && <StatusBadge label={c.default_bus_code} tone="neutral" />}
                      </div>
                      <div style={{ fontFamily: 'monospace', fontSize: '11px', fontWeight: 800, color: '#0072de', wordBreak: 'break-all' }}>
                        {qrVal}
                      </div>
                      <div style={{ display: 'flex', gap: '5px', marginTop: '2px', flexWrap: 'wrap' }}>
                        <button type="button" className="gf-btn gf-btn-secondary gf-btn-sm pressable" onClick={printPoster}>
                          <Printer size={12} /> {t('Print Route QR')}
                        </button>
                        {isFmOrAdmin && Number.isInteger(qrId) && qrId > 0 && (
                          <>
                            <button
                              type="button"
                              className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                              disabled={isQrBusy}
                              onClick={handleRegenerateQr}
                              title={t('Regenerate QR and invalidate old printed poster')}
                            >
                              <RefreshCw size={12} /> {isQrBusy ? '...' : t('Regenerate')}
                            </button>
                            <button
                              type="button"
                              className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                              style={{ color: '#dc2626', borderColor: 'rgba(220,38,38,0.28)' }}
                              disabled={isQrBusy}
                              onClick={handleDeleteQr}
                              title={t('Delete Route QR')}
                            >
                              <Trash2 size={12} /> {t('Delete')}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <h3 className="type-title" style={{ margin: 0, fontSize: '15px' }}>{t('Approved Main-Road & Toll-Exit Stops')}</h3>
              <p className="type-caption" style={{ margin: '2px 0 0' }}>
                {t('Search a landmark/road, paste a Google Maps link or lat, lon, or drop the exact pin on the map (Satellite/Streets) to lock accurate coordinates. Narrow residential roads are strictly blocked.')}
              </p>
            </div>

          <form
            id="shuttle-admin-create-stop-form"
            onSubmit={handleCreateStop}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              padding: '12px',
              borderRadius: '12px',
              background: 'var(--color-bg-subtle)',
              border: '1px solid var(--color-border)',
            }}
          >
            {/* Step 1: Search place / paste Google Maps link / open Pin-on-Map picker */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', flex: '1 1 240px', minWidth: '200px' }}>
                  <input
                    id="shuttle-stop-location-search"
                    type="text"
                    className="gf-input"
                    placeholder={t('Search location (e.g. Living Plaza Jababeka, Exit Tol Tambun) or paste Google Maps URL / lat, lon...')}
                    value={stopSearchQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setStopSearchQuery(val);
                      if (!val.trim()) setStopSearchResults([]);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void runStopLocationLookup('CREATE', stopSearchQuery);
                      }
                    }}
                  />
                </div>
                <button
                  id="shuttle-stop-search-btn"
                  type="button"
                  className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                  disabled={stopSearchBusy || !stopSearchQuery.trim()}
                  onClick={() => void runStopLocationLookup('CREATE', stopSearchQuery)}
                >
                  {stopSearchBusy ? <Loader2 size={14} className="gf-spin" /> : <Search size={14} />}
                  {t('Find Exact Point')}
                </button>
                <button
                  id="shuttle-stop-pin-map-btn"
                  type="button"
                  className={`gf-btn gf-btn-sm pressable ${stopPinPickerMode === 'CREATE' ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
                  onClick={() => {
                    if (stopPinPickerMode === 'CREATE') {
                      setStopPinPickerMode(null);
                    } else {
                      setStopPinPickerMode('CREATE');
                      if (Number.isFinite(Number(stopForm.latitude)) && Number.isFinite(Number(stopForm.longitude)) && stopForm.latitude && stopForm.longitude) {
                        setStopPinFocusTrigger((n) => n + 1);
                      }
                    }
                  }}
                >
                  <Crosshair size={14} />
                  {stopPinPickerMode === 'CREATE' ? t('Hide Map Picker') : t('Pin Exact Point on Map')}
                </button>
              </div>

              {stopSearchResults.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    padding: '6px',
                    borderRadius: '10px',
                    background: 'var(--color-bg-surface)',
                    border: '1px solid var(--color-samsung-blue-ring)',
                    maxHeight: '220px',
                    overflowY: 'auto',
                  }}
                >
                  {stopSearchResults.map((hit, idx) => (
                    <button
                      key={`${hit.lat}-${hit.lon}-${idx}`}
                      type="button"
                      className="pressable"
                      onClick={() => applySelectedStopLocation('CREATE', hit, true)}
                      style={{
                        textAlign: 'left',
                        padding: '7px 10px',
                        borderRadius: '8px',
                        border: '1px solid var(--color-border)',
                        background: 'var(--color-bg-subtle)',
                        color: 'var(--color-text-primary)',
                        cursor: 'pointer',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: '12.5px', display: 'flex', alignItems: 'center', gap: '5px' }}>
                          <MapPin size={13} style={{ color: '#0072de', flexShrink: 0 }} />
                          <span>{hit.name}</span>
                        </div>
                        {hit.address && (
                          <div className="type-caption" style={{ fontSize: '11px', marginTop: '1px' }}>
                            {hit.address}
                          </div>
                        )}
                      </div>
                      <span
                        style={{
                          fontFamily: 'monospace',
                          fontSize: '10.5px',
                          fontWeight: 700,
                          color: '#0072de',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        {hit.lat.toFixed(5)}, {hit.lon.toFixed(5)}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {stopPinPickerMode === 'CREATE' && (
                <div
                  id="shuttle-stop-create-map-picker"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    padding: '8px',
                    borderRadius: '10px',
                    border: '1.5px solid #0072de',
                    background: 'var(--color-bg-surface)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '12px', fontWeight: 800, color: '#0072de', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                      <Crosshair size={14} /> {t('Drag or tap map (switch to Satellite for exact shelter/gate)')}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      {stopPinReverseInfo?.address && (
                        <button
                          type="button"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          onClick={() =>
                            setStopForm((p) => ({
                              ...p,
                              name: p.name.trim() ? p.name : stopPinReverseInfo.name,
                              road_name: stopPinReverseInfo.address || stopPinReverseInfo.name,
                            }))
                          }
                        >
                          {t('Use Pinned Road Name')}
                        </button>
                      )}
                      {stopForm.latitude && stopForm.longitude && (
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${stopForm.latitude},${stopForm.longitude}`)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          style={{ textDecoration: 'none' }}
                        >
                          <ExternalLink size={12} /> {t('Verify on Google Maps')}
                        </a>
                      )}
                    </div>
                  </div>
                  <div style={{ height: '270px', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--color-border)', position: 'relative' }}>
                    <MapView
                      origin={stopForm.name || 'New Stop'}
                      destination=""
                      originCoords={
                        stopForm.latitude && stopForm.longitude && Number.isFinite(Number(stopForm.latitude)) && Number.isFinite(Number(stopForm.longitude))
                          ? { lat: Number(stopForm.latitude), lon: Number(stopForm.longitude) }
                          : { lat: -6.287549, lon: 107.1356063 }
                      }
                      showRoute={false}
                      pinMode
                      pinFocusTrigger={stopPinFocusTrigger}
                      onPinMoveAddress={(place) => {
                        setStopForm((p) => ({
                          ...p,
                          latitude: place.lat.toFixed(6),
                          longitude: place.lon.toFixed(6),
                          road_name: p.road_name.trim() ? p.road_name : place.address || place.name,
                        }));
                        setStopPinReverseInfo({
                          name: place.name,
                          address: place.address || place.name,
                          lat: place.lat,
                          lon: place.lon,
                        });
                      }}
                    />
                  </div>
                  <div className="type-caption" style={{ fontFamily: 'monospace', fontSize: '11.5px' }}>
                    {t('Pinned Coordinates')}: <strong>{stopForm.latitude || '—'}, {stopForm.longitude || '—'}</strong>
                    {stopPinReverseInfo?.address ? ` • ${stopPinReverseInfo.address}` : ''}
                  </div>
                </div>
              )}
            </div>

            {/* Step 2: Confirm stop details & exact coordinates */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                gap: '8px',
              }}
            >
              <select
                className="gf-select"
                value={stopForm.corridor_code}
                onChange={(e) => setStopForm((p) => ({ ...p, corridor_code: e.target.value }))}
              >
                {corridors
                  .filter((c) => c.code !== 'HUB')
                  .map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
              </select>
              <input
                type="text"
                className="gf-input"
                placeholder={t('Stop Name (e.g. Living Plaza Jababeka)')}
                value={stopForm.name}
                onChange={(e) => setStopForm((p) => ({ ...p, name: e.target.value }))}
                required
              />
              <input
                type="text"
                className="gf-input"
                placeholder={t('Main Road Name (e.g. Jl. Niaga Raya)')}
                value={stopForm.road_name}
                onChange={(e) => setStopForm((p) => ({ ...p, road_name: e.target.value }))}
                required
              />
              <select
                className="gf-select"
                value={stopForm.road_type}
                onChange={(e) => setStopForm((p) => ({ ...p, road_type: e.target.value as 'TOLL_EXIT' | 'PRIMARY_ARTERIAL' }))}
              >
                <option value="TOLL_EXIT">TOLL_EXIT</option>
                <option value="PRIMARY_ARTERIAL">PRIMARY_ARTERIAL</option>
              </select>
              <input
                type="number"
                step="0.000001"
                className="gf-input"
                placeholder="Latitude (-6.299120)"
                value={stopForm.latitude}
                onChange={(e) => setStopForm((p) => ({ ...p, latitude: e.target.value }))}
                required
              />
              <input
                type="number"
                step="0.000001"
                className="gf-input"
                placeholder="Longitude (107.149880)"
                value={stopForm.longitude}
                onChange={(e) => setStopForm((p) => ({ ...p, longitude: e.target.value }))}
                required
              />
              <button type="submit" className="gf-btn gf-btn-primary gf-btn-sm pressable" disabled={busy}>
                <Plus size={14} /> {t('Add Main-Road Stop')}
              </button>
            </div>
          </form>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {nonHubStops.map((s) => {
              const isEditing = editingStopId === Number(s.id);
              const latNum = Number(s.latitude);
              const lonNum = Number(s.longitude);
              const hasValidCoord = Number.isFinite(latNum) && Number.isFinite(lonNum);
              return (
                <div
                  key={s.id}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '10px',
                    border: `1px solid ${isEditing ? '#0072de' : 'var(--color-border)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: '13px' }}>
                        {s.name} <span style={{ color: '#0072de' }}>[{t(s.road_type)}]</span>
                      </div>
                      <div className="type-caption">
                        {s.corridor_name} • {s.road_name} • ~{s.est_minutes_from_hub}m
                      </div>
                      {hasValidCoord && (
                        <div className="type-caption" style={{ fontFamily: 'monospace', fontSize: '11px', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span>
                            {latNum.toFixed(6)}, {lonNum.toFixed(6)}
                          </span>
                          <a
                            href={`https://www.google.com/maps/search/?api=1&query=${latNum},${lonNum}`}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: '#0072de', fontWeight: 700, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '3px', fontFamily: 'inherit' }}
                          >
                            <ExternalLink size={11} /> {t('Verify on Map')}
                          </a>
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        onClick={() => {
                          if (isEditing) {
                            setEditingStopId(null);
                            if (stopPinPickerMode === 'EDIT') setStopPinPickerMode(null);
                          } else {
                            setEditingStopId(Number(s.id));
                            setEditStopForm({
                              corridor_code: String(s.corridor_code || 'CIKARANG_TAMBUN'),
                              name: String(s.name || ''),
                              road_name: String(s.road_name || ''),
                              road_type: s.road_type === 'TOLL_EXIT' ? 'TOLL_EXIT' : 'PRIMARY_ARTERIAL',
                              latitude: hasValidCoord ? latNum.toFixed(6) : String(s.latitude ?? ''),
                              longitude: hasValidCoord ? lonNum.toFixed(6) : String(s.longitude ?? ''),
                            });
                            setEditStopSearchQuery('');
                            setEditStopSearchResults([]);
                            setStopPinReverseInfo(null);
                            setStopPinPickerMode('EDIT');
                            setStopPinFocusTrigger((n) => n + 1);
                          }
                        }}
                      >
                        {isEditing ? t('Cancel') : t('Edit / Repin')}
                      </button>
                      <button
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        onClick={async () => {
                          await apiRequest(`/api/shuttle/stops/${s.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ is_active: Number(s.is_active) === 1 ? 0 : 1 }),
                          });
                          await loadAdminShuttleData(true);
                        }}
                      >
                        {Number(s.is_active) === 1 ? t('Active') : t('Disabled')}
                      </button>
                      <button
                        type="button"
                        className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                        title={t('Remove stop')}
                        onClick={async () => {
                          if (!window.confirm(`${t('Remove approved stop')} "${s.name}"?`)) return;
                          setBusy(true);
                          try {
                            const res = await apiRequest(`/api/shuttle/stops/${s.id}`, { method: 'DELETE' });
                            if (editingStopId === Number(s.id)) {
                              setEditingStopId(null);
                              if (stopPinPickerMode === 'EDIT') setStopPinPickerMode(null);
                            }
                            notify('info', res?.archived ? t(res.message || 'Stop disabled (referenced by historical orders).') : t('Approved stop removed.'));
                            await loadAdminShuttleData(true);
                          } catch (err: any) {
                            notify('danger', t(err?.message || 'Failed to remove stop.'));
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                  {isEditing && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        paddingTop: '8px',
                        borderTop: '1px solid var(--color-border)',
                      }}
                    >
                      {/* Inline location lookup + Pin-on-Map toggle for this stop */}
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <input
                          type="text"
                          className="gf-input"
                          style={{ flex: '1 1 220px' }}
                          placeholder={t('Search new address/landmark or paste Google Maps URL / lat, lon...')}
                          value={editStopSearchQuery}
                          onChange={(e) => {
                            setEditStopSearchQuery(e.target.value);
                            if (!e.target.value.trim()) setEditStopSearchResults([]);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void runStopLocationLookup('EDIT', editStopSearchQuery);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          disabled={editStopSearchBusy || !editStopSearchQuery.trim()}
                          onClick={() => void runStopLocationLookup('EDIT', editStopSearchQuery)}
                        >
                          {editStopSearchBusy ? <Loader2 size={13} className="gf-spin" /> : <Search size={13} />}
                          {t('Find Point')}
                        </button>
                        <button
                          type="button"
                          className={`gf-btn gf-btn-sm pressable ${stopPinPickerMode === 'EDIT' ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
                          onClick={() => {
                            if (stopPinPickerMode === 'EDIT') {
                              setStopPinPickerMode(null);
                            } else {
                              setStopPinPickerMode('EDIT');
                              setStopPinFocusTrigger((n) => n + 1);
                            }
                          }}
                        >
                          <Crosshair size={13} />
                          {stopPinPickerMode === 'EDIT' ? t('Hide Map') : t('Pin on Map')}
                        </button>
                      </div>

                      {editStopSearchResults.length > 0 && (
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '4px',
                            padding: '6px',
                            borderRadius: '8px',
                            background: 'var(--color-bg-surface)',
                            border: '1px solid var(--color-samsung-blue-ring)',
                            maxHeight: '190px',
                            overflowY: 'auto',
                          }}
                        >
                          {editStopSearchResults.map((hit, idx) => (
                            <button
                              key={`edit-${hit.lat}-${hit.lon}-${idx}`}
                              type="button"
                              className="pressable"
                              onClick={() => applySelectedStopLocation('EDIT', hit, true)}
                              style={{
                                textAlign: 'left',
                                padding: '6px 9px',
                                borderRadius: '8px',
                                border: '1px solid var(--color-border)',
                                background: 'var(--color-bg-subtle)',
                                color: 'var(--color-text-primary)',
                                cursor: 'pointer',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '8px',
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 800, fontSize: '12px' }}>{hit.name}</div>
                                {hit.address && <div className="type-caption" style={{ fontSize: '10.5px' }}>{hit.address}</div>}
                              </div>
                              <span style={{ fontFamily: 'monospace', fontSize: '10.5px', fontWeight: 700, color: '#0072de', whiteSpace: 'nowrap' }}>
                                {hit.lat.toFixed(5)}, {hit.lon.toFixed(5)}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {stopPinPickerMode === 'EDIT' && (
                        <div
                          id="shuttle-stop-edit-map-picker"
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                            padding: '8px',
                            borderRadius: '10px',
                            border: '1.5px solid #0072de',
                            background: 'var(--color-bg-surface)',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#0072de' }}>
                              {t('Drag or tap map to adjust exact point')} ({editStopForm.latitude}, {editStopForm.longitude})
                            </span>
                            {stopPinReverseInfo?.address && (
                              <button
                                type="button"
                                className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                                onClick={() => setEditStopForm((p) => ({ ...p, road_name: stopPinReverseInfo.address || stopPinReverseInfo.name }))}
                              >
                                {t('Use Pinned Road Name')}
                              </button>
                            )}
                          </div>
                          <div style={{ height: '250px', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--color-border)', position: 'relative' }}>
                            <MapView
                              origin={editStopForm.name || s.name}
                              destination=""
                              originCoords={
                                editStopForm.latitude && editStopForm.longitude && Number.isFinite(Number(editStopForm.latitude)) && Number.isFinite(Number(editStopForm.longitude))
                                  ? { lat: Number(editStopForm.latitude), lon: Number(editStopForm.longitude) }
                                  : { lat: -6.287549, lon: 107.1356063 }
                              }
                              showRoute={false}
                              pinMode
                              pinFocusTrigger={stopPinFocusTrigger}
                              onPinMoveAddress={(place) => {
                                setEditStopForm((p) => ({
                                  ...p,
                                  latitude: place.lat.toFixed(6),
                                  longitude: place.lon.toFixed(6),
                                }));
                                setStopPinReverseInfo({
                                  name: place.name,
                                  address: place.address || place.name,
                                  lat: place.lat,
                                  lon: place.lon,
                                });
                              }}
                            />
                          </div>
                        </div>
                      )}

                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
                          gap: '6px',
                        }}
                      >
                        <select
                          className="gf-select"
                          value={editStopForm.corridor_code}
                          onChange={(e) => setEditStopForm((p) => ({ ...p, corridor_code: e.target.value }))}
                        >
                          {corridors
                            .filter((c) => c.code !== 'HUB')
                            .map((c) => (
                              <option key={c.code} value={c.code}>
                                {c.name}
                              </option>
                            ))}
                        </select>
                        <input
                          type="text"
                          className="gf-input"
                          placeholder={t('Point Name')}
                          value={editStopForm.name}
                          onChange={(e) => setEditStopForm((p) => ({ ...p, name: e.target.value }))}
                        />
                        <input
                          type="text"
                          className="gf-input"
                          placeholder={t('Road Name')}
                          value={editStopForm.road_name}
                          onChange={(e) => setEditStopForm((p) => ({ ...p, road_name: e.target.value }))}
                        />
                        <select
                          className="gf-select"
                          value={editStopForm.road_type}
                          onChange={(e) =>
                            setEditStopForm((p) => ({ ...p, road_type: e.target.value as 'TOLL_EXIT' | 'PRIMARY_ARTERIAL' }))
                          }
                        >
                          <option value="TOLL_EXIT">TOLL_EXIT</option>
                          <option value="PRIMARY_ARTERIAL">PRIMARY_ARTERIAL</option>
                        </select>
                        <input
                          type="number"
                          step="0.000001"
                          className="gf-input"
                          placeholder="Latitude"
                          value={editStopForm.latitude}
                          onChange={(e) => setEditStopForm((p) => ({ ...p, latitude: e.target.value }))}
                        />
                        <input
                          type="number"
                          step="0.000001"
                          className="gf-input"
                          placeholder="Longitude"
                          value={editStopForm.longitude}
                          onChange={(e) => setEditStopForm((p) => ({ ...p, longitude: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="gf-btn gf-btn-primary gf-btn-sm pressable"
                          disabled={busy || !editStopForm.name.trim()}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await apiRequest(`/api/shuttle/stops/${s.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({
                                  corridor_code: editStopForm.corridor_code,
                                  name: editStopForm.name.trim(),
                                  road_name: editStopForm.road_name.trim(),
                                  road_type: editStopForm.road_type,
                                  latitude: Number(editStopForm.latitude),
                                  longitude: Number(editStopForm.longitude),
                                }),
                              });
                              setEditingStopId(null);
                              if (stopPinPickerMode === 'EDIT') setStopPinPickerMode(null);
                              notify('success', t('Individual pick-up/drop-off point updated.'));
                              await loadAdminShuttleData(true);
                            } catch (err: any) {
                              notify('danger', t(err?.message || 'Failed to update stop point.'));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          <Save size={13} /> {t('Save Point')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        </div>
      )}
    </section>
  );
};
