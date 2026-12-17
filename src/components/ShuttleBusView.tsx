import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Bus,
  CheckCircle2,
  Clock,
  MapPin,
  Navigation,
  Printer,
  Route,
  Search,
  Ticket,
  Users,
  XCircle,
} from 'lucide-react';
import { apiRequest, getStoredToken } from '../api';
import { useAppLanguage } from '../utils/i18n';
import { MapView, type ShuttleBusMapPin, type ShuttleMapOverlay, type ShuttleStopMapPin } from './MapView';
import { StatusBadge, EmptyState } from './ui';
import { openPrintableHtmlDocument } from './ReceiptReportSheet';
import type { ShuttleDirection } from '../utils/shuttleCatalog';

interface ShuttleBusViewProps {
  user: any;
  isPrivileged?: boolean;
  myCoords?: { lat: number; lon: number; accuracy?: number } | null;
  locatingUser?: boolean;
  onLocateMe?: () => void;
  onBack: () => void;
  onOpenAdminShuttle?: () => void;
}

function getTodayWibDate(): string {
  const wib = new Date(Date.now() + 7 * 3600_000);
  return `${wib.getUTCFullYear()}-${String(wib.getUTCMonth() + 1).padStart(2, '0')}-${String(wib.getUTCDate()).padStart(2, '0')}`;
}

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
  const [serviceDate, setServiceDate] = useState<string>(getTodayWibDate);
  const [activeTab, setActiveTab] = useState<'CHECK_ROUTE' | 'ORDER' | 'TICKET_BOARD'>('ORDER');
  const [loading, setLoading] = useState<boolean>(true);
  const [banner, setBanner] = useState<{ type: 'success' | 'info' | 'danger'; text: string } | null>(null);

  const [stops, setStops] = useState<any[]>([]);
  const [buses, setBuses] = useState<any[]>([]);
  const [waves, setWaves] = useState<any[]>([]);
  const [liveBuses, setLiveBuses] = useState<any[]>([]);

  // Tab 1: Destination / Route Checker
  const [checkDirection, setCheckDirection] = useState<ShuttleDirection>('OUTBOUND');
  const [checkQuery, setCheckQuery] = useState<string>('');
  const [checkStopId, setCheckStopId] = useState<string>('');
  const [checkResult, setCheckResult] = useState<any | null>(null);
  const [checkingRoute, setCheckingRoute] = useState<boolean>(false);

  // Tab 2: Main-Road Shuttle Seat Order Form
  const [orderDirection, setOrderDirection] = useState<ShuttleDirection>('OUTBOUND');
  const [selectedWaveId, setSelectedWaveId] = useState<number | null>(null);
  const [pickupStopId, setPickupStopId] = useState<string>('');
  const [dropoffStopId, setDropoffStopId] = useState<string>('');
  const [passengerCount, setPassengerCount] = useState<number>(1);
  const [orderNotes, setOrderNotes] = useState<string>('');
  const [submittingOrder, setSubmittingOrder] = useState<boolean>(false);
  const [previewGeometry, setPreviewGeometry] = useState<Array<[number, number]> | null>(null);

  // Tab 3: Schedule Board wave + focus tracking
  const [boardWaveId, setBoardWaveId] = useState<number | null>(null);
  const [focusedBusId, setFocusedBusId] = useState<number | null>(null);

  const hubStop = useMemo(() => stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P') || null, [stops]);
  const nonHubStops = useMemo(() => stops.filter((s) => Number(s.is_hub) !== 1 && Number(s.is_active) === 1), [stops]);

  const stopsByCorridor = useMemo(() => {
    const groups = new Map<string, { code: string; name: string; stops: any[] }>();
    for (const s of nonHubStops) {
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
  }, [nonHubStops]);

  const loadShuttleData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [catRes, waveRes, liveRes] = await Promise.all([
          apiRequest('/api/shuttle/catalog'),
          apiRequest(`/api/shuttle/waves?service_date=${encodeURIComponent(serviceDate)}`),
          apiRequest(`/api/shuttle/live-positions?service_date=${encodeURIComponent(serviceDate)}`).catch(() => ({ buses: [] })),
        ]);
        setStops(catRes.stops || []);
        setBuses(catRes.buses || []);
        setWaves(waveRes.waves || []);
        setLiveBuses(liveRes.buses || []);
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

  useEffect(() => {
    loadShuttleData(false);
    const id = window.setInterval(() => loadShuttleData(true), 12_000);
    return () => window.clearInterval(id);
  }, [loadShuttleData]);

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
    if (!matchingDirectionWaves.some((w) => Number(w.id) === Number(selectedWaveId))) {
      const preferred =
        orderDirection === 'OUTBOUND'
          ? matchingDirectionWaves.find((w) => w.departure_time === '16:35') || matchingDirectionWaves[0]
          : matchingDirectionWaves[0];
      setSelectedWaveId(Number(preferred.id));
    }
  }, [matchingDirectionWaves, selectedWaveId, orderDirection]);

  useEffect(() => {
    if (waves.length > 0 && !waves.some((w) => Number(w.id) === Number(boardWaveId))) {
      const preferred = waves.find((w) => w.departure_time === '16:35') || waves[0];
      setBoardWaveId(Number(preferred.id));
    }
  }, [waves, boardWaveId]);

  // Keep Hub locked correctly for OUTBOUND / INBOUND
  useEffect(() => {
    if (!hubStop || nonHubStops.length === 0) return;
    const hubStr = String(hubStop.id);
    if (orderDirection === 'OUTBOUND') {
      setPickupStopId(hubStr);
      if (!dropoffStopId || dropoffStopId === hubStr) {
        setDropoffStopId(String(nonHubStops[0].id));
      }
    } else {
      setDropoffStopId(hubStr);
      if (!pickupStopId || pickupStopId === hubStr) {
        setPickupStopId(String(nonHubStops[0].id));
      }
    }
  }, [hubStop, nonHubStops, orderDirection]);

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
    setPassengerCount(Math.max(1, Number(existingOrderForWave.passenger_count || 1)));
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

  const runCheckDestination = async (overrideStopId?: string, overrideQuery?: string) => {
    const sid = overrideStopId !== undefined ? overrideStopId : checkStopId;
    const q = (overrideQuery !== undefined ? overrideQuery : checkQuery).trim();
    if (!sid && !q) {
      setBanner({ type: 'info', text: t('Enter a destination or pick an approved main-road stop first.') });
      return;
    }
    setCheckingRoute(true);
    try {
      const qs = new URLSearchParams({
        service_date: serviceDate,
        direction: checkDirection,
      });
      if (sid) qs.set('stop_id', sid);
      if (q) qs.set('q', q);
      const res = await apiRequest(`/api/shuttle/check-destination?${qs.toString()}`);
      setCheckResult(res);
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Unable to check route match.' });
    } finally {
      setCheckingRoute(false);
    }
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedWave || !pickupStopId || !dropoffStopId) return;
    setSubmittingOrder(true);
    setBanner(null);
    try {
      const res = await apiRequest('/api/shuttle/orders', {
        method: 'POST',
        body: JSON.stringify({
          wave_id: Number(selectedWave.id),
          service_date: serviceDate,
          departure_time: selectedWave.departure_time,
          direction: orderDirection,
          pickup_stop_id: Number(pickupStopId),
          dropoff_stop_id: Number(dropoffStopId),
          passenger_count: Math.max(1, Math.min(5, Number(passengerCount || 1))),
          notes: orderNotes.trim() || undefined,
          replace_existing: Boolean(existingOrderForWave),
        }),
      });
      setBanner({
        type: 'success',
        text: existingOrderForWave
          ? `${t('Shuttle order updated')} (${res.order?.assigned_bus_code || t('Awaiting PIC Draft')})`
          : `${t('Shuttle seat reserved')}! ${res.order?.assigned_bus_code ? `Bus ${res.order.assigned_bus_code}` : t('Queued for PIC auto-draft')}`,
      });
      await loadShuttleData(true);
      setActiveTab('TICKET_BOARD');
    } catch (err: any) {
      setBanner({ type: 'danger', text: err?.message || 'Failed to submit shuttle order.' });
    } finally {
      setSubmittingOrder(false);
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
      const highlightIds = new Set<number>((checkResult.matchedStops || []).map((s: any) => Number(s.id)));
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
      return {
        stops: stopPins,
        buses: busPins,
        routeGeometry: checkResult.previewGeometry || null,
        fitKey: `check-${checkDirection}-${Array.from(highlightIds).join(',')}-${previewStops.length}`,
      };
    }

    if (activeTab === 'TICKET_BOARD') {
      const focusOrder = allMyOrders[0]?.order;
      const focusRun =
        boardWave?.runs?.find((r: any) => Number(r.bus_id) === Number(focusedBusId)) ||
        boardWave?.runs?.find((r: any) => Number(r.id) === Number(focusOrder?.assigned_run_id)) ||
        boardWave?.runs?.[0] ||
        null;
      const runStopIds = new Set<number>(focusRun?.stop_ids || []);
      const stopPins: ShuttleStopMapPin[] = stops
        .filter((s) => Number(s.is_hub) === 1 || (runStopIds.size > 0 ? runStopIds.has(Number(s.id)) : false))
        .map((s) => ({
          id: s.id,
          name: s.name,
          shortLabel: s.short_label,
          roadName: s.road_name,
          roadType: s.road_type,
          lat: Number(s.latitude),
          lon: Number(s.longitude),
          isHub: Number(s.is_hub) === 1,
          isHighlighted: focusOrder && (Number(focusOrder.dropoff_stop_id) === s.id || Number(focusOrder.pickup_stop_id) === s.id),
        }));
      return {
        stops: stopPins,
        buses: busPins,
        routeGeometry: focusRun?.geometry || null,
        fitKey: `board-${boardWave?.id || 0}-${focusRun?.id || 0}-${focusedBusId || 0}`,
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
      fitKey: `order-${orderDirection}-${targetStop?.id || 0}-${previewGeometry?.length || 0}`,
    };
  }, [
    activeTab,
    liveBuses,
    focusedBusId,
    checkResult,
    checkDirection,
    hubStop,
    allMyOrders,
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
          <button
            type="button"
            id="shuttle-back-home-btn"
            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
            style={{ minHeight: '36px', padding: '0 10px' }}
            onClick={onBack}
          >
            <ArrowLeft size={16} />
          </button>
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

      {/* Map Stage showing approved main-road route, stops & live GPS buses */}
      <div
        style={{
          height: '240px',
          borderRadius: '14px',
          overflow: 'hidden',
          border: '1px solid var(--color-border)',
          position: 'relative',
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
        />
        {liveBuses.some((b) => Number(b.is_online) === 1 && b.last_lat != null) && (
          <div
            style={{
              position: 'absolute',
              left: '10px',
              bottom: '10px',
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
        <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div>
            <h2 className="type-title" style={{ fontSize: '15px', margin: 0 }}>{t('Does the Shuttle Bus pass my destination?')}</h2>
            <p className="type-caption" style={{ margin: '3px 0 0' }}>
              {t('Search a toll exit or main arterial stop to verify passing shuttle routes and ETAs.')}
            </p>
          </div>

          <div style={{ display: 'flex', gap: '6px' }}>
            {(['OUTBOUND', 'INBOUND'] as ShuttleDirection[]).map((dir) => (
              <button
                key={dir}
                type="button"
                className={`gf-chip pressable ${checkDirection === dir ? 'is-active' : ''}`}
                onClick={() => setCheckDirection(dir)}
              >
                {dir === 'OUTBOUND' ? 'SEIN-P -> Main Road' : 'Main Road -> SEIN-P'}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <input
              id="shuttle-check-query-input"
              type="text"
              className="gf-input"
              style={{ flex: '1 1 180px' }}
              placeholder={t('Search e.g. Grand Wisata, Depsos, MM2100, Pasar Rebo...')}
              value={checkQuery}
              onChange={(e) => {
                setCheckQuery(e.target.value);
                if (checkStopId) setCheckStopId('');
              }}
            />
            <button
              id="shuttle-check-submit-btn"
              type="button"
              className="gf-btn gf-btn-primary gf-btn-sm pressable"
              disabled={checkingRoute}
              onClick={() => runCheckDestination()}
            >
              <Search size={14} /> {checkingRoute ? t('Checking...') : t('Check Route')}
            </button>
          </div>

          <div>
            <label className="type-caption" style={{ display: 'block', fontWeight: 700, marginBottom: '4px' }}>
              {t('Or select an approved Main-Road / Toll Stop')}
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
                      {s.name} — {s.road_name} ({s.road_type === 'TOLL_EXIT' ? 'Toll Exit' : 'Main Road'})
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
                border: `1px solid ${checkResult.passes ? '#93c5fd' : '#fcd34d'}`,
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 800, fontSize: '14px', color: checkResult.passes ? '#005bb5' : '#92400e' }}>
                  {checkResult.passes ? <CheckCircle2 size={17} /> : <XCircle size={17} />}
                  <span>{checkResult.passes ? t('Yes, Shuttle Bus passes this point!') : t('Not directly served on narrow/unlisted roads')}</span>
                </div>
                {checkResult.matchedStops?.[0] && (
                  <button
                    type="button"
                    id="shuttle-check-order-this-btn"
                    className="gf-btn gf-btn-primary gf-btn-sm pressable"
                    onClick={() => {
                      const stId = String(checkResult.matchedStops[0].id);
                      setOrderDirection(checkDirection);
                      if (checkDirection === 'OUTBOUND') {
                        setDropoffStopId(stId);
                      } else {
                        setPickupStopId(stId);
                      }
                      setActiveTab('ORDER');
                    }}
                  >
                    {t('Order This Stop')}
                  </button>
                )}
              </div>

              {checkResult.matchedStops?.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {checkResult.matchedStops.map((ms: any) => (
                    <div key={ms.id} style={{ background: '#ffffff', padding: '8px 10px', borderRadius: '8px', fontSize: '12.5px', border: '1px solid #dbeafe' }}>
                      <div style={{ fontWeight: 800, color: '#0f172a' }}>{ms.name}</div>
                      <div style={{ color: '#475569', fontSize: '11.5px' }}>
                        {ms.road_name} • {ms.road_type} • ~{ms.est_minutes_from_hub} {t('min from SEIN-P')}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {checkResult.passesThroughActiveRuns?.length > 0 && (
                <div>
                  <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#005bb5', marginBottom: '4px' }}>
                    {t('Active Drafted / Published Runs Serving This Stop')}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {checkResult.passesThroughActiveRuns.map((run: any) => (
                      <div key={run.id} style={{ background: '#ffffff', padding: '8px 10px', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', border: '1px solid #bfdbfe' }}>
                        <div>
                          <span style={{ background: '#0072de', color: '#fff', fontWeight: 800, fontSize: '11px', padding: '2px 7px', borderRadius: '5px', marginRight: '6px' }}>
                            {run.bus_code}
                          </span>
                          <span style={{ fontWeight: 700, fontSize: '12.5px' }}>{run.route_label}</span>
                        </div>
                        <StatusBadge label={`${run.passenger_count || 0}/${run.seat_capacity || 45} Pax`} tone="blue" />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {checkResult.passesThroughStandardBuses?.length > 0 && (
                <div>
                  <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#0f172a', marginBottom: '4px' }}>
                    {t('Standard Corridor Charter Buses')}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {checkResult.passesThroughStandardBuses.map((item: any, idx: number) => (
                      <span
                        key={`${item.bus.id}-${idx}`}
                        style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '7px', padding: '4px 8px', fontSize: '11.5px', fontWeight: 700 }}
                      >
                        <strong style={{ color: '#0072de' }}>{item.bus.bus_code}</strong> • {item.bus.default_route_label} (~{item.estimatedMinutes}m)
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {checkResult.previewStops?.length > 0 && (
                <div>
                  <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>
                    {t('Main-Road Stop Sequence')}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
                    {checkResult.previewStops.map((st: any, idx: number) => (
                      <React.Fragment key={st.id}>
                        <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 7px', borderRadius: '6px', background: '#ffffff', border: '1px solid #cbd5e1' }}>
                          {st.short_label || st.name}
                        </span>
                        {idx < checkResult.previewStops.length - 1 && <span style={{ color: '#64748b', fontSize: '11px' }}>-&gt;</span>}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : activeTab === 'ORDER' ? (
        <form onSubmit={handleSubmitOrder} className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div>
            <h2 className="type-title" style={{ fontSize: '15px', margin: 0 }}>{t('Order Shuttle Bus Seat')}</h2>
            <p className="type-caption" style={{ margin: '2px 0 0' }}>
              {t('Pick-up & drop-off are restricted to approved main roads and toll exits so buses never enter narrow streets.')}
            </p>
          </div>

          {/* Direction */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <button
              type="button"
              id="shuttle-dir-outbound-btn"
              className={`gf-btn pressable ${orderDirection === 'OUTBOUND' ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
              style={{ minHeight: '40px', fontSize: '12px' }}
              onClick={() => setOrderDirection('OUTBOUND')}
            >
              SEIN-P -&gt; Main Road
            </button>
            <button
              type="button"
              id="shuttle-dir-inbound-btn"
              className={`gf-btn pressable ${orderDirection === 'INBOUND' ? 'gf-btn-primary' : 'gf-btn-secondary'}`}
              style={{ minHeight: '40px', fontSize: '12px' }}
              onClick={() => setOrderDirection('INBOUND')}
            >
              Main Road -&gt; SEIN-P
            </button>
          </div>

          {/* Wave selector */}
          <div>
            <label className="type-caption" style={{ display: 'block', fontWeight: 700, marginBottom: '5px' }}>
              {t('Select Departure Wave')}
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '8px' }}>
              {matchingDirectionWaves.map((w) => {
                const isSel = Number(selectedWaveId) === Number(w.id);
                const myWaveOrder = w.my_orders?.[0];
                return (
                  <button
                    key={w.id}
                    type="button"
                    className="pressable"
                    onClick={() => setSelectedWaveId(Number(w.id))}
                    style={{
                      textAlign: 'left',
                      padding: '9px 10px',
                      borderRadius: '10px',
                      border: `2px solid ${isSel ? '#0072de' : 'var(--color-border)'}`,
                      background: isSel ? '#ebf5ff' : 'var(--color-bg-card)',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' }}>
                      <span style={{ fontWeight: 800, fontSize: '14px', color: '#0072de' }}>{w.departure_time} WIB</span>
                      <StatusBadge label={w.status} tone={w.status === 'PUBLISHED' ? 'blue' : w.status === 'DRAFTED' ? 'amber' : 'neutral'} />
                    </div>
                    <div className="type-caption" style={{ marginTop: '3px', fontWeight: 600 }}>
                      {w.title}
                    </div>
                    {myWaveOrder && (
                      <div style={{ marginTop: '4px', fontSize: '11px', fontWeight: 800, color: '#005bb5' }}>
                        {t('Booked')}: {myWaveOrder.assigned_bus_code || t('Ordered')}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Pick-Up Stop */}
          <div>
            <label className="type-caption" style={{ display: 'block', fontWeight: 700, marginBottom: '4px' }}>
              {t('Main-Road Pick-Up Point')} *
            </label>
            <select
              id="shuttle-order-pickup-select"
              className="gf-select"
              value={pickupStopId}
              disabled={orderDirection === 'OUTBOUND' && Boolean(hubStop)}
              onChange={(e) => setPickupStopId(e.target.value)}
            >
              {orderDirection === 'OUTBOUND' && hubStop ? (
                <option value={hubStop.id}>
                  {hubStop.name} ({hubStop.road_name})
                </option>
              ) : (
                stopsByCorridor.map((g) => (
                  <optgroup key={g.code} label={g.name}>
                    {g.stops.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} — {s.road_name} [{s.road_type === 'TOLL_EXIT' ? 'Toll Exit' : 'Main Road'}]
                      </option>
                    ))}
                  </optgroup>
                ))
              )}
            </select>
          </div>

          {/* Drop-Off Stop */}
          <div>
            <label className="type-caption" style={{ display: 'block', fontWeight: 700, marginBottom: '4px' }}>
              {t('Main-Road Drop-Off Point')} *
            </label>
            <select
              id="shuttle-order-dropoff-select"
              className="gf-select"
              value={dropoffStopId}
              disabled={orderDirection === 'INBOUND' && Boolean(hubStop)}
              onChange={(e) => setDropoffStopId(e.target.value)}
            >
              {orderDirection === 'INBOUND' && hubStop ? (
                <option value={hubStop.id}>
                  {hubStop.name} ({hubStop.road_name})
                </option>
              ) : (
                stopsByCorridor.map((g) => (
                  <optgroup key={g.code} label={g.name}>
                    {g.stops.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} — {s.road_name} [{s.road_type === 'TOLL_EXIT' ? 'Toll Exit' : 'Main Road'}]
                      </option>
                    ))}
                  </optgroup>
                ))
              )}
            </select>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: '8px' }}>
            <div>
              <label className="type-caption" style={{ display: 'block', fontWeight: 700, marginBottom: '4px' }}>
                {t('Seats')}
              </label>
              <input
                id="shuttle-order-seats-input"
                type="number"
                min={1}
                max={5}
                className="gf-input"
                value={passengerCount}
                onChange={(e) => setPassengerCount(Math.max(1, Math.min(5, Number(e.target.value || 1))))}
              />
            </div>
            <div>
              <label className="type-caption" style={{ display: 'block', fontWeight: 700, marginBottom: '4px' }}>
                {t('Notes (Optional)')}
              </label>
              <input
                id="shuttle-order-notes-input"
                type="text"
                className="gf-input"
                placeholder={t('e.g. Shift overtime line B')}
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              id="shuttle-submit-order-btn"
              type="submit"
              className="gf-btn gf-btn-primary gf-btn-full pressable"
              style={{ flex: '1 1 180px' }}
              disabled={submittingOrder || !selectedWave}
            >
              {submittingOrder
                ? t('Saving...')
                : existingOrderForWave
                ? t('Update My Shuttle Order')
                : t('Confirm Shuttle Seat Order')}
            </button>
            {existingOrderForWave && (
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
        </form>
      ) : (
        /* Tab 3: Digital Ticket & JADWAL KEBERANGKATAN BUS Board */
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 className="type-title" style={{ fontSize: '15px', margin: 0 }}>{t('My Shuttle Tickets')} ({serviceDate})</h2>
              <StatusBadge label={`${allMyOrders.length} ${t('Active')}`} tone="blue" />
            </div>

            {allMyOrders.length === 0 ? (
              <EmptyState message={t('You have no Shuttle Bus seat reservation on this date yet.')} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {allMyOrders.map(({ order, wave }) => {
                  const assignedBus =
                    liveBuses.find((b) => String(b.bus_code) === String(order.assigned_bus_code)) ||
                    buses.find((b) => String(b.bus_code) === String(order.assigned_bus_code));
                  const busOnline = Number(assignedBus?.is_online || 0) === 1 && assignedBus?.last_lat != null;
                  return (
                    <div
                      key={order.id}
                      style={{
                        borderRadius: '12px',
                        padding: '12px',
                        border: '1.5px solid #93c5fd',
                        background: 'var(--color-bg-card)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '7px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ background: '#0072de', color: '#fff', fontWeight: 900, fontSize: '12px', padding: '3px 9px', borderRadius: '6px' }}>
                            {order.assigned_bus_code || t('Awaiting Draft')}
                          </span>
                          <span style={{ fontWeight: 800, fontSize: '13.5px' }}>
                            {wave.departure_time} WIB • {wave.direction}
                          </span>
                        </div>
                        <StatusBadge label={order.status} tone={order.status === 'CANCELLED' ? 'red' : 'blue'} />
                      </div>

                      {order.assigned_route_label && (
                        <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#005bb5' }}>
                          {t('RUTE BUS')}: {order.assigned_route_label}
                        </div>
                      )}

                      <div style={{ fontSize: '12.5px', color: 'var(--color-text-secondary)' }}>
                        <strong>{order.pickup_stop_name}</strong> -&gt; <strong>{order.dropoff_stop_name}</strong> ({order.passenger_count} {t('Seats')})
                      </div>

                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginTop: '2px' }}>
                        {assignedBus && (
                          <button
                            type="button"
                            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                            onClick={() => setFocusedBusId((prev) => (prev === Number(assignedBus.id) ? null : Number(assignedBus.id)))}
                          >
                            <Navigation size={13} /> {busOnline ? t('Track Bus Live GPS') : t('Show Bus Status')}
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

          {/* JADWAL KEBERANGKATAN BUS Board */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <h2 className="type-title" style={{ fontSize: '15px', margin: 0 }}>JADWAL KEBERANGKATAN BUS</h2>
                <p className="type-caption" style={{ margin: '2px 0 0' }}>
                  {boardWave ? `${boardWave.departure_time} WIB • ${boardWave.title}` : serviceDate}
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
                  <Clock size={12} /> {w.departure_time} ({w.direction === 'INBOUND' ? 'IN' : 'OUT'}) • {w.runs?.length || 0} Bus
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
                  JADWAL KEBERANGKATAN BUS
                </div>
                <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '12px', color: '#dbeafe', marginBottom: '10px' }}>
                  {boardWave.service_date}, {boardWave.departure_time} WIB
                </div>
                <div className="gf-table-wrap">
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                    <thead>
                      <tr style={{ background: 'rgba(0, 114, 222, 0.5)' }}>
                        <th style={{ border: '1px solid rgba(255,255,255,0.65)', padding: '7px 8px', textAlign: 'center', color: '#ffffff' }}>NO BUS</th>
                        <th style={{ border: '1px solid rgba(255,255,255,0.65)', padding: '7px 8px', textAlign: 'center', color: '#ffffff' }}>RUTE BUS</th>
                        <th style={{ border: '1px solid rgba(255,255,255,0.65)', padding: '7px 8px', textAlign: 'center', color: '#ffffff' }}>STATUS</th>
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
                              <Users size={11} style={{ verticalAlign: 'middle' }} /> {r.passenger_count || 0}/{r.seat_capacity || 45} Pax
                              {r.driver_name ? ` • ${r.driver_name}` : ''}
                            </div>
                          </td>
                          <td style={{ border: '1px solid rgba(255,255,255,0.45)', padding: '7px 8px', textAlign: 'center', fontWeight: 700, fontSize: '11px' }}>
                            {r.trip_status || r.status}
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
