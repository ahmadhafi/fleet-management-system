import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bus,
  CheckCircle2,
  Download,
  FileDown,
  FileSpreadsheet,
  KeyRound,
  MapPin,
  Plus,
  Printer,
  RefreshCw,
  Route,
  Save,
  Trash2,
  UserPlus,
  Users,
  Wand2,
} from 'lucide-react';
import { apiRequest, getStoredToken } from '../api';
import { useAppLanguage } from '../utils/i18n';
import { MapView, type ShuttleBusMapPin, type ShuttleMapOverlay, type ShuttleStopMapPin } from './MapView';
import { EmptyState, StatusBadge } from './ui';
import { openPrintableHtmlDocument } from './ReceiptReportSheet';
import { saveBlobAsFile } from './ReportPreviewModal';
import type { ShuttleDirection } from '../utils/shuttleCatalog';

interface ShuttleAdminPanelProps {
  onStatusBanner?: (banner: { type: 'success' | 'info' | 'danger'; text: string } | null) => void;
}

function getTodayWibDate(): string {
  const wib = new Date(Date.now() + 7 * 3600_000);
  return `${wib.getUTCFullYear()}-${String(wib.getUTCMonth() + 1).padStart(2, '0')}-${String(wib.getUTCDate()).padStart(2, '0')}`;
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

export const ShuttleAdminPanel: React.FC<ShuttleAdminPanelProps> = ({ onStatusBanner }) => {
  const { t } = useAppLanguage();
  const [subTab, setSubTab] = useState<'SCHEDULE_BOARD' | 'LIVE_GPS' | 'BUSES_DRIVERS' | 'MAIN_ROAD_STOPS'>('SCHEDULE_BOARD');
  const [serviceDate, setServiceDate] = useState<string>(getTodayWibDate);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);

  const [corridors, setCorridors] = useState<any[]>([]);
  const [stops, setStops] = useState<any[]>([]);
  const [buses, setBuses] = useState<any[]>([]);
  const [busDrivers, setBusDrivers] = useState<any[]>([]);
  const [waves, setWaves] = useState<any[]>([]);
  const [liveBuses, setLiveBuses] = useState<any[]>([]);
  const [selectedWaveId, setSelectedWaveId] = useState<number | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [focusedLiveBusId, setFocusedLiveBusId] = useState<number | null>(null);
  const [mapExpanded, setMapExpanded] = useState<boolean>(false);

  // Auto-draft tuning + new wave form
  const [dedicatedThreshold, setDedicatedThreshold] = useState<number>(7);
  const [showAddWave, setShowAddWave] = useState<boolean>(false);
  const [newWaveForm, setNewWaveForm] = useState<{ departure_time: string; direction: ShuttleDirection; title: string }>({
    departure_time: '21:00',
    direction: 'OUTBOUND',
    title: 'Pulang OT Malam (21:00)',
  });

  // Editable runs mirror for manual PIC overrides
  const [editableRuns, setEditableRuns] = useState<any[]>([]);
  const [runsDirty, setRunsDirty] = useState<boolean>(false);

  // Separate Bus Driver login form
  const [driverForm, setDriverForm] = useState({
    nickname: '',
    group_username: '',
    password: '',
    contact_number: '+62812',
    shuttle_bus_id: '',
  });
  const [resetPwdMap, setResetPwdMap] = useState<Record<number, string>>({});

  // New Charter Bus form
  const [busForm, setBusForm] = useState({
    bus_code: '',
    vendor_name: 'Charter Bus',
    bus_category: 'BIG_BUS' as 'BIG_BUS' | 'MEDIUM_BUS',
    seat_capacity: 45,
    registration_plate: '',
    default_route_label: '',
    default_corridor_code: 'CIKARANG_TAMBUN',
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
    sequence_order: 35,
    est_minutes_from_hub: 25,
  });

  const notify = (type: 'success' | 'info' | 'danger', text: string) => {
    onStatusBanner?.({ type, text });
  };

  const loadAdminShuttleData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [catRes, waveRes, drvRes, liveRes] = await Promise.all([
          apiRequest('/api/shuttle/catalog'),
          apiRequest(`/api/shuttle/waves?service_date=${encodeURIComponent(serviceDate)}`),
          apiRequest('/api/shuttle/bus-drivers').catch(() => ({ busDrivers: [] })),
          apiRequest(`/api/shuttle/live-positions?service_date=${encodeURIComponent(serviceDate)}`).catch(() => ({ buses: [] })),
        ]);
        setCorridors(catRes.corridors || []);
        setStops(catRes.stops || []);
        setBuses(catRes.buses || []);
        setWaves(waveRes.waves || []);
        setBusDrivers(drvRes.busDrivers || []);
        setLiveBuses(liveRes.buses || []);
      } catch (err: any) {
        if (!silent) notify('danger', err?.message || 'Unable to load Shuttle Bus PIC console.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [serviceDate]
  );

  useEffect(() => {
    loadAdminShuttleData(false);
    const id = window.setInterval(() => loadAdminShuttleData(true), 12_000);
    return () => window.clearInterval(id);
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

  // Sync editable runs from server unless PIC has unsaved local edits
  useEffect(() => {
    if (!activeWave) {
      setEditableRuns([]);
      return;
    }
    const orders: any[] = activeWave.orders || [];
    const nextRuns = (activeWave.runs || []).map((r: any) => ({
      ...r,
      order_ids: orders.filter((o) => Number(o.assigned_run_id) === Number(r.id)).map((o) => Number(o.id)),
    }));
    setEditableRuns(nextRuns);
    setRunsDirty(false);
    setSelectedRunId(nextRuns[0] ? Number(nextRuns[0].id) : null);
  }, [activeWave?.id, activeWave?.runs, activeWave?.status]);

  const hubStop = useMemo(() => stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P') || null, [stops]);
  const nonHubStops = useMemo(() => stops.filter((s) => Number(s.is_hub) !== 1), [stops]);
  const activeNonHubStops = useMemo(() => nonHubStops.filter((s) => Number(s.is_active) === 1), [nonHubStops]);
  const stopMap = useMemo(() => new Map<number, any>(stops.map((s) => [Number(s.id), s])), [stops]);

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
      const res = await apiRequest(`/api/shuttle/waves/${activeWave.id}/auto-draft`, {
        method: 'POST',
        body: JSON.stringify({ dedicated_threshold: dedicatedThreshold }),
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
            const targetStop = activeWave.direction === 'OUTBOUND' ? Number(ord.dropoff_stop_id) : Number(ord.pickup_stop_id);
            if (stopSet.has(targetStop) || stopSet.size === 0) {
              claimed.add(oid);
              return true;
            }
            return false;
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
          runs: preparedRuns.map((r) => ({
            id: r.id,
            bus_id: r.bus_id ? Number(r.bus_id) : null,
            bus_code: r.bus_code,
            route_label: r.route_label,
            corridor_code: r.corridor_code,
            seat_capacity: Number(r.seat_capacity || 45),
            stop_ids: r.stop_ids || [],
            order_ids: r._keptOrderIds,
          })),
        }),
      });
      setRunsDirty(false);
      notify('success', t('Manual schedule overrides saved cleanly.'));
      await loadAdminShuttleData(true);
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
          contact_number: driverForm.contact_number,
          shuttle_bus_id: driverForm.shuttle_bus_id ? Number(driverForm.shuttle_bus_id) : null,
        }),
      });
      setDriverForm({ nickname: '', group_username: '', password: '', contact_number: '+62812', shuttle_bus_id: '' });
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

  const handleCreateBus = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/shuttle/buses', {
        method: 'POST',
        body: JSON.stringify(busForm),
      });
      setBusForm({
        bus_code: '',
        vendor_name: 'Charter Bus',
        bus_category: 'BIG_BUS',
        seat_capacity: 45,
        registration_plate: '',
        default_route_label: '',
        default_corridor_code: 'CIKARANG_TAMBUN',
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
          sequence_order: Number(stopForm.sequence_order),
          est_minutes_from_hub: Number(stopForm.est_minutes_from_hub),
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
        sequence_order: 35,
        est_minutes_from_hub: 25,
      });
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
        fitKey: `admin-live-${focusedLiveBusId || 0}-${busPins.length}`,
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
          { id: 'SCHEDULE_BOARD' as const, label: t('Auto-Draft & Schedule Board'), icon: <Wand2 size={14} />, elId: 'shuttle-admin-tab-board' },
          { id: 'LIVE_GPS' as const, label: `${t('Live Bus GPS')} (${liveBuses.filter((b) => Number(b.is_online) === 1).length})`, icon: <Route size={14} />, elId: 'shuttle-admin-tab-live' },
          { id: 'BUSES_DRIVERS' as const, label: `${t('Buses & Bus Drivers')} (${buses.length})`, icon: <UserPlus size={14} />, elId: 'shuttle-admin-tab-drivers' },
          { id: 'MAIN_ROAD_STOPS' as const, label: `${t('Main-Road Stops')} (${nonHubStops.length})`, icon: <MapPin size={14} />, elId: 'shuttle-admin-tab-stops' },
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

      {loading ? (
        <div className="gf-card-flat" style={{ padding: '24px', textAlign: 'center' }}>{t('Loading Shuttle Bus operations...')}</div>
      ) : subTab === 'SCHEDULE_BOARD' ? (
        <>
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
                      {t('Batas Gabung (< Org)')}:
                      <input
                        type="number"
                        min={2}
                        max={40}
                        className="gf-input"
                        style={{ width: '62px', height: '30px', padding: '2px 6px', marginLeft: '5px', display: 'inline-block' }}
                        value={dedicatedThreshold}
                        onChange={(e) => setDedicatedThreshold(Math.max(2, Number(e.target.value || 7)))}
                      />
                    </label>
                    <button
                      id="shuttle-autodraft-btn"
                      type="button"
                      className="gf-btn gf-btn-primary gf-btn-sm pressable"
                      disabled={busy}
                      onClick={handleAutoDraft}
                    >
                      <Wand2 size={14} /> {t('Auto-Draft Schedule')}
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

                {/* Export Bar matching SEIN-P Departure Board & Manifest */}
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
              <h3 className="type-title" style={{ margin: 0, fontSize: '15px' }}>
                {t('Drafted & Editable Bus Runs')} ({editableRuns.length})
              </h3>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                  disabled={!activeWave || buses.length === 0}
                  onClick={() => {
                    const fallbackBus = buses.find((b) => !editableRuns.some((r) => Number(r.bus_id) === Number(b.id))) || buses[0];
                    if (!fallbackBus) return;
                    setEditableRuns((prev) => [
                      ...prev,
                      {
                        id: -(Date.now()),
                        bus_id: fallbackBus.id,
                        bus_code: fallbackBus.bus_code,
                        route_label: fallbackBus.default_route_label || 'CUSTOM ROUTE',
                        corridor_code: fallbackBus.default_corridor_code || 'CIKARANG_TAMBUN',
                        seat_capacity: fallbackBus.seat_capacity || 45,
                        stop_ids: activeNonHubStops[0] ? [activeNonHubStops[0].id] : [],
                        order_ids: [],
                        passenger_count: 0,
                      },
                    ]);
                    setRunsDirty(true);
                  }}
                >
                  <Plus size={14} /> {t('Add Bus Run')}
                </button>
                {runsDirty && (
                  <button
                    id="shuttle-save-manual-runs-btn"
                    type="button"
                    className="gf-btn gf-btn-primary gf-btn-sm pressable"
                    disabled={busy}
                    onClick={handleSaveManualRuns}
                  >
                    <Save size={14} /> {t('Save Manual Changes')}
                  </button>
                )}
              </div>
            </div>

            {editableRuns.length === 0 ? (
              <EmptyState message={t('No drafted bus runs yet. Click Auto-Draft Schedule or add a custom run.')} />
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '10px' }}>
                {editableRuns.map((run, idx) => {
                  const isFocused = Number(selectedRunId) === Number(run.id);
                  const paxCount = Number(run.passenger_count || 0);
                  const cap = Math.max(1, Number(run.seat_capacity || 45));
                  const pct = Math.min(100, Math.round((paxCount / cap) * 100));
                  return (
                    <div
                      key={run.id}
                      style={{
                        borderRadius: '12px',
                        padding: '12px',
                        border: `2px solid ${isFocused ? '#0072de' : 'var(--color-border)'}`,
                        background: 'var(--color-bg-card)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}
                    >
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                        <select
                          aria-label="NO BUS"
                          className="gf-select"
                          style={{ width: '115px', padding: '5px 8px', height: '34px', fontWeight: 800 }}
                          value={run.bus_id || ''}
                          onChange={(e) => {
                            const nextId = Number(e.target.value);
                            const busObj = buses.find((b) => Number(b.id) === nextId);
                            setEditableRuns((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      bus_id: nextId,
                                      bus_code: busObj?.bus_code || item.bus_code,
                                      seat_capacity: busObj?.seat_capacity || item.seat_capacity,
                                    }
                                  : item
                              )
                            );
                            setRunsDirty(true);
                          }}
                        >
                          {buses.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.bus_code} ({b.seat_capacity}p)
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          className="gf-input"
                          style={{ flex: 1, height: '34px', padding: '5px 8px', fontWeight: 800, fontSize: '12px' }}
                          value={run.route_label}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditableRuns((prev) => prev.map((item, i) => (i === idx ? { ...item, route_label: val } : item)));
                            setRunsDirty(true);
                          }}
                        />
                      </div>

                      {/* Occupancy Progress Bar (Samsung Blue) */}
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', fontWeight: 700, marginBottom: '3px' }}>
                          <span>
                            <Users size={12} style={{ verticalAlign: 'middle' }} /> {paxCount}/{cap} Pax ({pct}%)
                          </span>
                          <span>{run.driver_name || t('Unassigned Driver')}</span>
                        </div>
                        <div style={{ height: '6px', background: '#e2e8f0', borderRadius: '9999px', overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', background: paxCount > cap ? '#dc2626' : '#0072de' }} />
                        </div>
                      </div>

                      {/* Main-road stop chips + quick add stop */}
                      <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                        {(run.stop_ids || []).map((sid: number) => {
                          const st = stopMap.get(Number(sid));
                          if (!st) return null;
                          return (
                            <span
                              key={sid}
                              style={{
                                fontSize: '11px',
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: '6px',
                                background: '#f1f5f9',
                                border: '1px solid #cbd5e1',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                              }}
                            >
                              {st.short_label || st.name}
                              <button
                                type="button"
                                style={{ border: 'none', background: 'transparent', color: '#dc2626', fontWeight: 900, cursor: 'pointer', padding: 0 }}
                                onClick={() => {
                                  setEditableRuns((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, stop_ids: (item.stop_ids || []).filter((x: number) => Number(x) !== Number(sid)) } : item
                                    )
                                  );
                                  setRunsDirty(true);
                                }}
                              >
                                x
                              </button>
                            </span>
                          );
                        })}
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
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                        <button
                          type="button"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          onClick={() => setSelectedRunId(Number(run.id))}
                        >
                          <Route size={13} /> {isFocused ? t('Shown on Map') : t('Preview Map')}
                        </button>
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
                placeholder={t('Bus Driver Full Name (e.g. Pak Eko - Bus 36 XO)')}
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
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <input
                  type="text"
                  className="gf-input"
                  placeholder={t('Phone Number')}
                  value={driverForm.contact_number}
                  onChange={(e) => setDriverForm((p) => ({ ...p, contact_number: e.target.value }))}
                />
                <select
                  id="shuttle-driver-bus-select"
                  className="gf-select"
                  value={driverForm.shuttle_bus_id}
                  onChange={(e) => setDriverForm((p) => ({ ...p, shuttle_bus_id: e.target.value }))}
                >
                  <option value="">-- {t('Link Shuttle Bus')} --</option>
                  {buses.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bus_code} ({b.default_route_label || b.vendor_name})
                    </option>
                  ))}
                </select>
              </div>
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
                          @{drv.group_username} • {drv.contact_number || '-'}
                        </div>
                      </div>
                      <StatusBadge label={drv.bus_code || 'Unassigned'} tone={drv.bus_code ? 'blue' : 'amber'} />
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
                        <option value="">{t('Unassigned')}</option>
                        {buses.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.bus_code}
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

          {/* Charter Bus Registry */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h3 className="type-title" style={{ margin: 0, fontSize: '15px' }}>{t('Charter Bus Fleet Registry')}</h3>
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
                <input
                  type="text"
                  className="gf-input"
                  placeholder={t('Vendor Name')}
                  value={busForm.vendor_name}
                  onChange={(e) => setBusForm((p) => ({ ...p, vendor_name: e.target.value }))}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 100px 1fr', gap: '8px' }}>
                <select
                  className="gf-select"
                  value={busForm.bus_category}
                  onChange={(e) => {
                    const cat = e.target.value as 'BIG_BUS' | 'MEDIUM_BUS';
                    setBusForm((p) => ({ ...p, bus_category: cat, seat_capacity: cat === 'MEDIUM_BUS' ? 29 : 45 }));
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
                  onChange={(e) => setBusForm((p) => ({ ...p, seat_capacity: Number(e.target.value || 45) }))}
                />
                <input
                  type="text"
                  className="gf-input"
                  placeholder={t('Plate (optional)')}
                  value={busForm.registration_plate}
                  onChange={(e) => setBusForm((p) => ({ ...p, registration_plate: e.target.value }))}
                />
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

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '420px', overflowY: 'auto' }}>
              {buses.map((b) => (
                <div
                  key={b.id}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '10px',
                    border: '1px solid var(--color-border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 900, fontSize: '13px', color: '#0072de' }}>
                      {b.bus_code} • <span style={{ color: 'var(--color-text-primary)' }}>{b.seat_capacity} Seats</span>
                    </div>
                    <div className="type-caption" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {b.default_route_label || '-'} • {b.driver_name || t('No Driver Linked')}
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
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Approved Main-Road Stops Manager */
        <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div>
            <h3 className="type-title" style={{ margin: 0, fontSize: '15px' }}>{t('Approved Main-Road & Toll-Exit Stops')}</h3>
            <p className="type-caption" style={{ margin: '2px 0 0' }}>
              {t('Only TOLL_EXIT and PRIMARY_ARTERIAL locations may be added. Narrow residential roads are strictly blocked.')}
            </p>
          </div>

          <form
            onSubmit={handleCreateStop}
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: '8px',
              padding: '10px',
              borderRadius: '10px',
              background: 'var(--color-bg-subtle)',
              border: '1px solid var(--color-border)',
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
              placeholder={t('Stop Name (e.g. Exit Tol Tambun)')}
              value={stopForm.name}
              onChange={(e) => setStopForm((p) => ({ ...p, name: e.target.value }))}
              required
            />
            <input
              type="text"
              className="gf-input"
              placeholder={t('Main Road Name (e.g. Jl. Sultan Hasanudin)')}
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
              placeholder="Latitude (-6.256)"
              value={stopForm.latitude}
              onChange={(e) => setStopForm((p) => ({ ...p, latitude: e.target.value }))}
              required
            />
            <input
              type="number"
              step="0.000001"
              className="gf-input"
              placeholder="Longitude (107.064)"
              value={stopForm.longitude}
              onChange={(e) => setStopForm((p) => ({ ...p, longitude: e.target.value }))}
              required
            />
            <button type="submit" className="gf-btn gf-btn-primary gf-btn-sm pressable" disabled={busy}>
              <Plus size={14} /> {t('Add Main-Road Stop')}
            </button>
          </form>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {nonHubStops.map((s) => (
              <div
                key={s.id}
                style={{
                  padding: '8px 10px',
                  borderRadius: '10px',
                  border: '1px solid var(--color-border)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px',
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ fontWeight: 800, fontSize: '13px' }}>
                    {s.name} <span style={{ color: '#0072de' }}>[{t(s.road_type)}]</span>
                  </div>
                  <div className="type-caption">
                    {s.corridor_name} • {s.road_name} • ~{s.est_minutes_from_hub}m
                  </div>
                </div>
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
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
