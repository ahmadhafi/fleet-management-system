import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import { getDb, hashPassword, findDriverGroupId, runInTransaction, type AppDatabase } from './db.ts';
import { isPrivilegedRole, requireAuth, requireRoles } from './auth.ts';
import { recordAudit } from './audit.ts';
import { sendUserNotification } from './push.ts';
import { liveEvents } from './events.ts';
import { buildSimplePdf, REPORT_PAGE_TOOLBAR_SCRIPT, type PdfLine } from './simple-pdf.ts';
import { searchIndonesianPois } from './indonesian-pois.ts';
import { DEFAULT_SHUTTLE_WAVES, type ShuttleDirection } from '../utils/shuttleCatalog.ts';
import {
  autoDraftShuttleWaveRuns,
  buildMainRoadControlWaypoints,
  buildPiecewiseArterialGeometry,
  checkDestinationRouteMatch,
  detectAdjacentWaveBusConflicts,
  findShuttleAreaDirectoryMatch,
  sortCorridorStopsForDirection,
  syncBusCodeCapacityLabel,
  type ResolvedDestinationPlace,
  type ShuttleBusRecord,
  type ShuttleCorridorRecord,
  type ShuttleOrderRecord,
  type ShuttleRunView,
  type ShuttleStopRecord,
} from '../utils/shuttleRouting.ts';
import {
  computeRunSlaLateMinutes,
  evaluateComplianceStatus,
  resolveRunRateFromCards,
  type ShuttleRateCardLite,
} from '../utils/shuttleBilling.ts';
import { registerShuttleBillingRoutes } from './shuttle-billing-routes.ts';
import { analyzeWaveRouteMerging } from '../utils/shuttleAiOptimizer.ts';
import { calculateTrafficFlowRoute, pruneRouteSpurWrinkles, routeHaversineKm } from './route-flow.ts';
import { canSeeUnmaskedDepartment, maskDepartmentName } from './privacy.ts';

function getTodayWibDateStr(): string {
  const now = new Date();
  const wib = new Date(now.getTime() + 7 * 3600_000);
  const y = wib.getUTCFullYear();
  const m = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const d = String(wib.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatIndonesianBoardDate(dateStr: string, departureTime: string): string {
  const dt = new Date(`${dateStr}T12:00:00+07:00`);
  if (Number.isNaN(dt.getTime())) {
    return `${dateStr}, ${departureTime} WIB`.toUpperCase();
  }
  const formatted = dt.toLocaleDateString('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return `${formatted}, ${departureTime} WIB`.toUpperCase();
}

const shuttleRouteCache = new Map<
  string,
  {
    expiresAt: number;
    geometry: Array<[number, number]>;
    distanceKm: number;
    durationMin: number;
    source: string;
    uturnCount: number;
    trafficFlowVerified: boolean;
  }
>();

const geminiNarrativeCache = new Map<string, { expiresAt: number; en: string; id: string }>();

/**
 * Fetches a strict main-road / arterial driving path for Shuttle Buses that strictly obeys
 * one-way traffic flow and divided-carriageway direction (no wrong-way toll snaps or U-turn loops).
 * Uses directional heading/bearing constraints across Valhalla (`costing: "bus"`), OSRM, and OSM-DE,
 * scoring all candidates to choose the cleanest legal road path.
 */
async function calculateMainRoadBusRoute(
  waypoints: Array<[number, number]>,
  corridorCode?: string,
  options?: { hubIndexes?: number[]; fallbackWaypoints?: Array<[number, number]> }
): Promise<{
  geometry: Array<[number, number]>;
  distanceKm: number;
  durationMin: number;
  source: string;
  uturnCount: number;
  trafficFlowVerified: boolean;
}> {
  if (waypoints.length < 2) {
    return {
      geometry: waypoints,
      distanceKm: 0,
      durationMin: 0,
      source: 'single-point',
      uturnCount: 0,
      trafficFlowVerified: true,
    };
  }

  const hubIdxKey = (options?.hubIndexes || []).join(',');
  const cacheKey = `${corridorCode || 'GEN'}:h=${hubIdxKey}:${waypoints
    .map((w) => `${w[0].toFixed(4)},${w[1].toFixed(4)}`)
    .join(';')}`;
  const cached = shuttleRouteCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      geometry: cached.geometry,
      distanceKm: cached.distanceKm,
      durationMin: cached.durationMin,
      source: cached.source,
      uturnCount: cached.uturnCount,
      trafficFlowVerified: cached.trafficFlowVerified,
    };
  }

  const best = await calculateTrafficFlowRoute({
    waypoints,
    mode: 'bus',
    unconstrainedIndexes: options?.hubIndexes || [],
    timeoutMs: 5500,
  });

  let resolved: {
    geometry: Array<[number, number]>;
    distanceKm: number;
    durationMin: number;
    source: string;
    uturnCount: number;
    trafficFlowVerified: boolean;
  };

  if (best) {
    resolved = {
      geometry: best.geometry,
      distanceKm: best.distanceKm,
      durationMin: best.durationMin,
      source: best.source,
      uturnCount: best.uturnCount,
      trafficFlowVerified: best.trafficFlowVerified,
    };
  } else {
    const fbPts = options?.fallbackWaypoints && options.fallbackWaypoints.length >= 2 ? options.fallbackWaypoints : waypoints;
    let totalKm = 0;
    for (let i = 0; i < fbPts.length - 1; i++) {
      totalKm += routeHaversineKm(fbPts[i][0], fbPts[i][1], fbPts[i + 1][0], fbPts[i + 1][1]);
    }
    const distanceKm = Math.max(1.2, Number((totalKm * 1.18).toFixed(1)));
    const durationMin = Math.max(5, Math.round((distanceKm / 34) * 60));
    resolved = {
      geometry: buildPiecewiseArterialGeometry(fbPts),
      distanceKm,
      durationMin,
      source: 'arterial-fallback',
      uturnCount: 0,
      trafficFlowVerified: false,
    };
  }

  if (shuttleRouteCache.size >= 400) {
    const firstKey = shuttleRouteCache.keys().next().value;
    if (firstKey) shuttleRouteCache.delete(firstKey);
  }
  shuttleRouteCache.set(cacheKey, {
    expiresAt: Date.now() + 6 * 60 * 60_000,
    ...resolved,
  });

  return resolved;
}

function ensureDefaultWavesForDate(db: AppDatabase, serviceDate: string) {
  const ins = db.prepare(`
    INSERT OR IGNORE INTO shuttle_waves (
      service_date, departure_time, direction, title, shift_code, is_ot_active,
      booking_deadline_days_before, booking_deadline_time, status
    )
    VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'OPEN')
  `);
  const updTitle = db.prepare(`
    UPDATE shuttle_waves
    SET title = ?, shift_code = ?
    WHERE service_date = ? AND departure_time = ? AND direction = ? AND status = 'OPEN'
  `);
  for (const w of DEFAULT_SHUTTLE_WAVES) {
    ins.run(
      serviceDate,
      w.departureTime,
      w.direction,
      w.title,
      w.shiftCode,
      DEFAULT_BOOKING_DEADLINE_DAYS_BEFORE,
      DEFAULT_BOOKING_DEADLINE_TIME
    );
    updTitle.run(w.title, w.shiftCode, serviceDate, w.departureTime, w.direction);
  }
  // Remove legacy 06:00 INBOUND wave only if it has zero orders and zero runs
  try {
    const legacy = db
      .prepare("SELECT id FROM shuttle_waves WHERE service_date = ? AND departure_time = '06:00' AND direction = 'INBOUND'")
      .get(serviceDate) as { id: number } | undefined;
    if (legacy) {
      const ordCount = (db.prepare('SELECT COUNT(*) as c FROM shuttle_orders WHERE wave_id = ?').get(legacy.id) as { c: number }).c;
      const runCount = (db.prepare('SELECT COUNT(*) as c FROM shuttle_schedule_runs WHERE wave_id = ?').get(legacy.id) as { c: number }).c;
      if (ordCount === 0 && runCount === 0) {
        db.prepare('DELETE FROM shuttle_waves WHERE id = ?').run(legacy.id);
      }
    }
  } catch {}
}

function loadShuttleCatalogRows(db: AppDatabase) {
  const corridors = db
    .prepare('SELECT * FROM shuttle_corridors ORDER BY sort_order ASC, id ASC')
    .all() as ShuttleCorridorRecord[];
  const stops = db
    .prepare(
      `SELECT st.*, sc.code as corridor_code, sc.name as corridor_name
       FROM shuttle_stops st
       JOIN shuttle_corridors sc ON sc.id = st.corridor_id
       ORDER BY st.is_hub DESC, sc.sort_order ASC, st.sequence_order ASC, st.id ASC`
    )
    .all() as ShuttleStopRecord[];
  const buses = db
    .prepare(
      `SELECT sb.*,
              u.nickname as driver_name,
              u.group_username as driver_username,
              COALESCE(NULLIF(TRIM(u.contact_number), ''), '') as driver_phone
       FROM shuttle_buses sb
       LEFT JOIN users u ON u.id = sb.driver_user_id
       ORDER BY sb.id ASC`
    )
    .all() as ShuttleBusRecord[];
  return { corridors, stops, buses };
}

function parseJsonArray<T>(raw: unknown, fallback: T[]): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

const DEFAULT_BOOKING_DEADLINE_DAYS_BEFORE = 1;
const DEFAULT_BOOKING_DEADLINE_TIME = '14:30';
const DEFAULT_CANCEL_CUTOFF_MINUTES = 60;
const MAX_ADVANCE_BOOKING_DAYS = 5;

function subtractDaysIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function diffDaysFromTodayWib(isoDate: string): number {
  const today = getTodayWibDateStr();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return 0;
  const [ty, tm, td] = today.split('-').map(Number);
  const [sy, sm, sd] = isoDate.split('-').map(Number);
  const todayUtc = Date.UTC(ty, tm - 1, td);
  const targetUtc = Date.UTC(sy, sm - 1, sd);
  return Math.round((targetUtc - todayUtc) / 86_400_000);
}

function isDateBeyondAdvanceLimit(isoDate: string, maxDays = MAX_ADVANCE_BOOKING_DAYS): boolean {
  return diffDaysFromTodayWib(isoDate) > maxDays;
}

function formatWibDateTime(ms: number): { date: string; time: string; iso: string } {
  const wib = new Date(ms + 7 * 3600_000);
  const date = `${wib.getUTCFullYear()}-${String(wib.getUTCMonth() + 1).padStart(2, '0')}-${String(wib.getUTCDate()).padStart(2, '0')}`;
  const time = `${String(wib.getUTCHours()).padStart(2, '0')}:${String(wib.getUTCMinutes()).padStart(2, '0')}`;
  return { date, time, iso: `${date}T${time}:00+07:00` };
}

function validateDirectionalStops(
  direction: string,
  pickStop: ShuttleStopRecord,
  dropStop: ShuttleStopRecord
): string | null {
  if (String(direction || 'OUTBOUND').toUpperCase() === 'OUTBOUND') {
    if (dropStop.is_hub) {
      return 'Outbound shifts depart SEIN-P toward an approved main-road drop-off stop';
    }
    if (!pickStop.is_hub && pickStop.corridor_id !== dropStop.corridor_id) {
      return 'Pick-up and drop-off stops must share SEIN-P or the same main-road corridor';
    }
  } else {
    if (!dropStop.is_hub) {
      return 'Inbound shifts must arrive at SEIN-P Main Factory Hub';
    }
    if (pickStop.is_hub) {
      return 'Inbound shifts must select an approved main-road pick-up stop outside SEIN-P';
    }
  }
  return null;
}

interface WaveBookingDeadlineInfo {
  mode: 'DAY_BEFORE' | 'MINUTES_BEFORE' | 'EXTENDED' | 'OFF';
  daysBefore: number;
  deadlineTime: string;
  cutoffMinutes: number;
  deadlineAtIso: string | null;
  deadlineLabel: string | null;
  extendedUntilIso: string | null;
  hasDeparted: boolean;
  isPastCutoff: boolean;
}

function resolveWaveBookingDeadline(wave: {
  service_date: string;
  departure_time: string;
  cutoff_minutes?: number | null;
  booking_deadline_days_before?: number | null;
  booking_deadline_time?: string | null;
  booking_deadline_extended_until?: string | null;
}): WaveBookingDeadlineInfo {
  const serviceDate = String(wave.service_date || '').trim();
  const departureTime = String(wave.departure_time || '').trim();
  const cutoffMinutes = Math.max(0, Number(wave.cutoff_minutes || 0));
  const rawDays =
    wave.booking_deadline_days_before !== undefined && wave.booking_deadline_days_before !== null
      ? Math.max(0, Math.min(14, Math.round(Number(wave.booking_deadline_days_before))))
      : DEFAULT_BOOKING_DEADLINE_DAYS_BEFORE;
  const rawTime =
    wave.booking_deadline_time !== undefined && wave.booking_deadline_time !== null
      ? String(wave.booking_deadline_time).trim().toUpperCase()
      : DEFAULT_BOOKING_DEADLINE_TIME;
  const depMs =
    /^\d{4}-\d{2}-\d{2}$/.test(serviceDate) && /^\d{2}:\d{2}$/.test(departureTime)
      ? new Date(`${serviceDate}T${departureTime}:00+07:00`).getTime()
      : Number.NaN;
  const hasDeparted = !Number.isNaN(depMs) && Date.now() >= depMs;

  // 0. FM/Admin active Extra Time extension overrides cutoff until extended_until (capped at departure time)
  const extRaw = wave.booking_deadline_extended_until ? String(wave.booking_deadline_extended_until).trim() : '';
  if (extRaw) {
    const extMs = new Date(extRaw).getTime();
    if (!Number.isNaN(extMs) && Date.now() < extMs && !hasDeparted) {
      const fmt = formatWibDateTime(extMs);
      return {
        mode: 'EXTENDED',
        daysBefore: rawDays,
        deadlineTime: rawTime,
        cutoffMinutes,
        deadlineAtIso: fmt.iso,
        deadlineLabel: `${fmt.date} ${fmt.time} WIB (Extra Time)`,
        extendedUntilIso: fmt.iso,
        hasDeparted,
        isPastCutoff: false,
      };
    }
  }

  // 1. Explicit minutes-before-departure override (e.g., 30m/60m/120m set by FM/Admin)
  if (cutoffMinutes > 0) {
    if (Number.isNaN(depMs)) {
      return {
        mode: 'MINUTES_BEFORE',
        daysBefore: 0,
        deadlineTime: 'OFF',
        cutoffMinutes,
        deadlineAtIso: null,
        deadlineLabel: `${cutoffMinutes}m before departure`,
        extendedUntilIso: null,
        hasDeparted: false,
        isPastCutoff: false,
      };
    }
    const deadMs = depMs - cutoffMinutes * 60_000;
    const isPast = Date.now() >= deadMs;
    const fmt = formatWibDateTime(deadMs);
    return {
      mode: 'MINUTES_BEFORE',
      daysBefore: 0,
      deadlineTime: 'OFF',
      cutoffMinutes,
      deadlineAtIso: fmt.iso,
      deadlineLabel: `${fmt.date} ${fmt.time} WIB (${cutoffMinutes}m before ${departureTime})`,
      extendedUntilIso: null,
      hasDeparted,
      isPastCutoff: isPast,
    };
  }

  // 2. Day-before (H-1) fixed WIB time deadline (DEFAULT: 1 day before at 14:30 WIB / 2:30 PM)
  if (rawDays > 0 && /^\d{2}:\d{2}$/.test(rawTime) && /^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) {
    const deadlineDate = subtractDaysIsoDate(serviceDate, rawDays);
    const deadlineIso = `${deadlineDate}T${rawTime}:00+07:00`;
    const deadlineMs = new Date(deadlineIso).getTime();
    const isPast = hasDeparted || (!Number.isNaN(deadlineMs) && Date.now() >= deadlineMs);
    return {
      mode: 'DAY_BEFORE',
      daysBefore: rawDays,
      deadlineTime: rawTime,
      cutoffMinutes: 0,
      deadlineAtIso: deadlineIso,
      deadlineLabel: `${deadlineDate} ${rawTime} WIB (H-${rawDays})`,
      extendedUntilIso: null,
      hasDeparted,
      isPastCutoff: isPast,
    };
  }

  // 3. Explicitly disabled by FM/Admin (still closes once bus departs)
  return {
    mode: 'OFF',
    daysBefore: 0,
    deadlineTime: 'OFF',
    cutoffMinutes: 0,
    deadlineAtIso: null,
    deadlineLabel: null,
    extendedUntilIso: null,
    hasDeparted,
    isPastCutoff: hasDeparted,
  };
}

function resolveWaveCancelDeadline(wave: { service_date: string; departure_time: string }): {
  cancelCutoffMinutes: number;
  cancelDeadlineAtIso: string | null;
  cancelDeadlineLabel: string | null;
  isPastCancelCutoff: boolean;
} {
  const serviceDate = String(wave.service_date || '').trim();
  const departureTime = String(wave.departure_time || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(serviceDate) || !/^\d{2}:\d{2}$/.test(departureTime)) {
    return {
      cancelCutoffMinutes: DEFAULT_CANCEL_CUTOFF_MINUTES,
      cancelDeadlineAtIso: null,
      cancelDeadlineLabel: null,
      isPastCancelCutoff: false,
    };
  }
  const depMs = new Date(`${serviceDate}T${departureTime}:00+07:00`).getTime();
  if (Number.isNaN(depMs)) {
    return {
      cancelCutoffMinutes: DEFAULT_CANCEL_CUTOFF_MINUTES,
      cancelDeadlineAtIso: null,
      cancelDeadlineLabel: null,
      isPastCancelCutoff: false,
    };
  }
  const cancelDeadMs = depMs - DEFAULT_CANCEL_CUTOFF_MINUTES * 60_000;
  const fmt = formatWibDateTime(cancelDeadMs);
  return {
    cancelCutoffMinutes: DEFAULT_CANCEL_CUTOFF_MINUTES,
    cancelDeadlineAtIso: fmt.iso,
    cancelDeadlineLabel: `${fmt.date} ${fmt.time} WIB (1h before ${departureTime})`,
    isPastCancelCutoff: Date.now() >= cancelDeadMs,
  };
}

function hydrateRunsForWaves(db: AppDatabase, waveIds: number[]): Map<number, Array<Record<string, any>>> {
  const result = new Map<number, Array<Record<string, any>>>();
  const uniqueIds = Array.from(new Set(waveIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)));
  for (const id of uniqueIds) result.set(id, []);
  if (uniqueIds.length === 0) return result;

  const placeholders = uniqueIds.map(() => '?').join(',');
  const waveRows = db
    .prepare(`SELECT id, departure_time, shift_code FROM shuttle_waves WHERE id IN (${placeholders})`)
    .all(...uniqueIds) as Array<{ id: number; departure_time?: string; shift_code?: string }>;
  const waveById = new Map(waveRows.map((w) => [Number(w.id), w]));

  const rateCards = db.prepare('SELECT * FROM shuttle_rate_cards WHERE is_active = 1').all() as ShuttleRateCardLite[];

  const rows = db
    .prepare(
      `SELECT r.*,
              sb.vendor_id, sb.vendor_name, sb.bus_category, sb.registration_plate,
              sb.replacement_plate as bus_default_replacement_plate,
              r.driver_user_id as run_driver_user_id,
              sb.driver_user_id as bus_default_driver_user_id,
              COALESCE(NULLIF(r.driver_assignment_mode, ''), CASE WHEN r.driver_user_id IS NOT NULL THEN 'SAVED' WHEN sb.driver_assignment_mode = 'POOL' OR sb.driver_user_id IS NULL THEN 'POOL' ELSE 'SAVED' END) as effective_driver_mode,
              CASE
                WHEN r.driver_assignment_mode = 'POOL' AND r.driver_user_id IS NULL THEN NULL
                ELSE COALESCE(r.driver_user_id, sb.driver_user_id)
              END as driver_user_id,
              sb.is_online as bus_is_online,
              sb.last_lat as bus_last_lat, sb.last_lon as bus_last_lon,
              sb.last_gps_at as bus_last_gps_at,
              u.nickname as driver_name,
              NULL as driver_phone
       FROM shuttle_schedule_runs r
       LEFT JOIN shuttle_buses sb ON sb.id = r.bus_id
       LEFT JOIN users u ON u.id = (
         CASE
           WHEN r.driver_assignment_mode = 'POOL' AND r.driver_user_id IS NULL THEN NULL
           ELSE COALESCE(r.driver_user_id, sb.driver_user_id)
         END
       )
       WHERE r.wave_id IN (${placeholders})
       ORDER BY r.wave_id ASC, r.id ASC`
    )
    .all(...uniqueIds) as Array<Record<string, any>>;

  const orderCountRows = db
    .prepare(
      `SELECT assigned_run_id,
              COALESCE(SUM(passenger_count), 0) as pax,
              COALESCE(SUM(CASE WHEN attendance_status = 'BOARDED' OR status = 'BOARDED' THEN passenger_count ELSE 0 END), 0) as boarded,
              COALESCE(SUM(CASE WHEN attendance_status = 'NO_SHOW' THEN passenger_count ELSE 0 END), 0) as no_show
       FROM shuttle_orders
       WHERE wave_id IN (${placeholders}) AND status != 'CANCELLED' AND assigned_run_id IS NOT NULL
       GROUP BY assigned_run_id`
    )
    .all(...uniqueIds) as Array<{ assigned_run_id: number; pax: number; boarded: number; no_show: number }>;

  const countByRun = new Map<number, { pax: number; boarded: number; no_show: number }>(
    orderCountRows.map((x) => [
      Number(x.assigned_run_id),
      { pax: Number(x.pax || 0), boarded: Number(x.boarded || 0), no_show: Number(x.no_show || 0) },
    ])
  );

  for (const r of rows) {
    const wId = Number(r.wave_id);
    const waveRow = waveById.get(wId);
    const counts = countByRun.get(Number(r.id)) || { pax: 0, boarded: 0, no_show: 0 };
    const rateRes = resolveRunRateFromCards({
      vendorId: r.vendor_id ? Number(r.vendor_id) : null,
      corridorCode: r.corridor_code,
      busCategory: r.bus_category || (Number(r.seat_capacity || 45) <= 32 ? 'MEDIUM_BUS' : 'BIG_BUS'),
      departureTime: waveRow?.departure_time,
      shiftCode: waveRow?.shift_code,
      rateCards,
    });
    const estRate = Number(r.unit_rate_idr || 0) > 0 ? Number(r.unit_rate_idr) : rateRes.unitRateIdr;
    const rawGeom = parseJsonArray<[number, number]>(r.geometry_json, []);
    const cleanGeom = rawGeom.length >= 5 ? pruneRouteSpurWrinkles(rawGeom).geometry : rawGeom;
    const driverMode: 'POOL' | 'SAVED' =
      String(r.effective_driver_mode || r.driver_assignment_mode || '').toUpperCase() === 'POOL' || !r.driver_user_id
        ? 'POOL'
        : 'SAVED';
    const list = result.get(wId) || [];
    list.push({
      ...r,
      bus_code: syncBusCodeCapacityLabel(String(r.bus_code || ''), Number(r.seat_capacity || 45)),
      driver_assignment_mode: driverMode,
      stop_ids: parseJsonArray<number>(r.stop_ids_json, []),
      geometry: cleanGeom,
      reached_stop_ids: parseJsonArray<number>(r.reached_stop_ids_json, []),
      passenger_count: counts.pax,
      boarded_count: counts.boarded,
      no_show_count: counts.no_show,
      estimated_rate_idr: estRate,
      effective_plate: r.replacement_plate || r.bus_default_replacement_plate || r.registration_plate || null,
      is_flexible_driver_override: Boolean(r.run_driver_user_id && Number(r.run_driver_user_id) !== Number(r.bus_default_driver_user_id || 0)),
    });
    result.set(wId, list);
  }

  return result;
}

function hydrateRunsForWave(db: AppDatabase, waveId: number): Array<Record<string, any>> {
  return hydrateRunsForWaves(db, [waveId]).get(Number(waveId)) || [];
}

export function registerShuttleRoutes(app: Express): void {
  // 1. Shuttle Catalog (Corridors, Approved Main-Road Stops, Charter Buses, Compliance Alerts & Vendors)
  app.get('/api/shuttle/catalog', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    const privileged = isPrivilegedRole(req.user!);
    const today = getTodayWibDateStr();

    const complianceAlerts: Array<{ bus_id: number; bus_code: string; doc_type: string; expiry_date: string; status: string; days_remaining: number | null }> = [];
    const enrichedBuses = buses.map((b: any) => {
      const stnk = evaluateComplianceStatus(b.stnk_expiry, today);
      const kir = evaluateComplianceStatus(b.kir_expiry, today);
      const sim = evaluateComplianceStatus(b.driver_sim_expiry, today);
      if (Number(b.is_active) === 1) {
        for (const [docType, exp, comp] of [
          ['STNK', b.stnk_expiry, stnk],
          ['KIR', b.kir_expiry, kir],
          ['SIM Driver', b.driver_sim_expiry, sim],
        ] as const) {
          if (comp.status === 'EXPIRED' || comp.status === 'EXPIRING_SOON') {
            complianceAlerts.push({
              bus_id: Number(b.id),
              bus_code: String(b.bus_code),
              doc_type: docType,
              expiry_date: String(exp),
              status: comp.status,
              days_remaining: comp.daysRemaining,
            });
          }
        }
      }
      return {
        ...b,
        stnk_status: stnk.status,
        kir_status: kir.status,
        sim_status: sim.status,
      };
    });

    const vendors = privileged ? db.prepare('SELECT * FROM shuttle_vendors ORDER BY id ASC').all() : [];

    res.json({
      corridors: corridors.map((c) => ({
        ...c,
        anchor_waypoints: parseJsonArray<[number, number]>(c.anchor_waypoints_json, []),
      })),
      stops: privileged ? stops : stops.filter((s) => Number(s.is_active) === 1),
      buses: privileged ? enrichedBuses : enrichedBuses.filter((b: any) => Number(b.is_active) === 1),
      vendors,
      complianceAlerts: privileged ? complianceAlerts : [],
      defaultWaves: DEFAULT_SHUTTLE_WAVES,
    });
  });

  // 2. PIC / Admin Approved Main-Road Stop Management
  app.post('/api/shuttle/stops', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const {
      corridor_id,
      corridor_code,
      name,
      short_label,
      sub_route_code,
      sub_route_label,
      road_name,
      road_type,
      latitude,
      longitude,
      sequence_order,
      est_minutes_from_hub,
      code,
    } = req.body ?? {};

    const cleanName = String(name || '').trim();
    const cleanRoad = String(road_name || '').trim();
    const cleanRoadType = String(road_type || 'PRIMARY_ARTERIAL').trim().toUpperCase();
    const lat = Number(latitude);
    const lon = Number(longitude);

    if (!cleanName || !cleanRoad) {
      res.status(400).json({ error: 'Stop name and main road name are required' });
      return;
    }
    if (!['TOLL_EXIT', 'PRIMARY_ARTERIAL', 'FACTORY_HUB'].includes(cleanRoadType)) {
      res.status(400).json({ error: 'Shuttle Bus stops are strictly restricted to TOLL_EXIT or PRIMARY_ARTERIAL main roads (narrow streets not allowed)' });
      return;
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -11 || lat > 6 || lon < 95 || lon > 141) {
      res.status(400).json({ error: 'Valid Indonesian coordinates are required for approved shuttle stop' });
      return;
    }

    let corrRow: { id: number; code: string } | undefined;
    if (corridor_id) {
      corrRow = db.prepare('SELECT id, code FROM shuttle_corridors WHERE id = ?').get(Number(corridor_id)) as any;
    } else if (corridor_code) {
      corrRow = db.prepare('SELECT id, code FROM shuttle_corridors WHERE code = ?').get(String(corridor_code).trim()) as any;
    }
    if (!corrRow) {
      res.status(400).json({ error: 'Valid main-road corridor is required' });
      return;
    }

    const baseCode = (
      String(code || cleanName)
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || `STOP_${Date.now()}`
    ).slice(0, 32);
    const existingCode = db.prepare('SELECT id FROM shuttle_stops WHERE code = ?').get(baseCode);
    const finalCode = existingCode ? `${baseCode}_${Date.now().toString().slice(-4)}` : baseCode;
    const finalShort = (String(short_label || cleanName).trim() || cleanName).toUpperCase().slice(0, 24);

    const ins = db
      .prepare(
        `INSERT INTO shuttle_stops (
          code, corridor_id, name, short_label, sub_route_code, sub_route_label,
          road_name, road_type, latitude, longitude, sequence_order, est_minutes_from_hub, is_hub, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`
      )
      .run(
        finalCode,
        corrRow.id,
        cleanName,
        finalShort,
        String(sub_route_code || finalCode).trim(),
        String(sub_route_label || finalShort).trim(),
        cleanRoad,
        cleanRoadType,
        lat,
        lon,
        Number.isFinite(Number(sequence_order)) ? Number(sequence_order) : 35,
        Number.isFinite(Number(est_minutes_from_hub)) ? Math.max(5, Math.round(Number(est_minutes_from_hub))) : 25
      );

    const created = db
      .prepare(
        `SELECT st.*, sc.code as corridor_code, sc.name as corridor_name
         FROM shuttle_stops st JOIN shuttle_corridors sc ON sc.id = st.corridor_id
         WHERE st.id = ?`
      )
      .get(Number(ins.lastInsertRowid));

    recordAudit(db, req.user, 'SHUTTLE_STOP_CREATED', 'SHUTTLE_STOP', Number(ins.lastInsertRowid), null, created);
    res.status(201).json({ stop: created });
  });

  app.patch('/api/shuttle/stops/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const stopId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_stops WHERE id = ?').get(stopId) as ShuttleStopRecord | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle stop not found' });
      return;
    }

    const { corridor_id, corridor_code, name, short_label, road_name, road_type, latitude, longitude, sequence_order, est_minutes_from_hub, is_active } = req.body ?? {};
    const nextRoadType = road_type ? String(road_type).trim().toUpperCase() : existing.road_type;
    if (!['TOLL_EXIT', 'PRIMARY_ARTERIAL', 'FACTORY_HUB'].includes(nextRoadType)) {
      res.status(400).json({ error: 'Shuttle stops must be on TOLL_EXIT or PRIMARY_ARTERIAL roads' });
      return;
    }
    const nextLat = latitude !== undefined ? Number(latitude) : existing.latitude;
    const nextLon = longitude !== undefined ? Number(longitude) : existing.longitude;
    if (!Number.isFinite(nextLat) || !Number.isFinite(nextLon) || nextLat < -11 || nextLat > 6 || nextLon < 95 || nextLon > 141) {
      res.status(400).json({ error: 'Valid Indonesian coordinates are required for approved shuttle stop' });
      return;
    }

    let nextCorridorId = existing.corridor_id;
    if (corridor_id !== undefined) {
      const cRow = db.prepare('SELECT id FROM shuttle_corridors WHERE id = ?').get(Number(corridor_id)) as { id: number } | undefined;
      if (cRow) nextCorridorId = cRow.id;
    } else if (corridor_code !== undefined && String(corridor_code).trim()) {
      const cRow = db.prepare('SELECT id FROM shuttle_corridors WHERE code = ?').get(String(corridor_code).trim()) as { id: number } | undefined;
      if (cRow) nextCorridorId = cRow.id;
    }

    const nextName = name !== undefined ? String(name).trim() : existing.name;
    const nextShort =
      short_label !== undefined
        ? String(short_label).trim().toUpperCase().slice(0, 24)
        : name !== undefined && nextName !== existing.name
        ? nextName.toUpperCase().slice(0, 24)
        : existing.short_label;

    db.prepare(
      `UPDATE shuttle_stops
       SET corridor_id = ?, name = ?, short_label = ?, road_name = ?, road_type = ?,
           latitude = ?, longitude = ?, sequence_order = ?, est_minutes_from_hub = ?, is_active = ?
       WHERE id = ?`
    ).run(
      nextCorridorId,
      nextName,
      nextShort,
      road_name !== undefined ? String(road_name).trim() : existing.road_name,
      nextRoadType,
      nextLat,
      nextLon,
      sequence_order !== undefined ? Number(sequence_order) : existing.sequence_order,
      est_minutes_from_hub !== undefined ? Math.max(0, Number(est_minutes_from_hub)) : existing.est_minutes_from_hub,
      is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active,
      stopId
    );

    const updated = db
      .prepare(
        `SELECT st.*, sc.code as corridor_code, sc.name as corridor_name
         FROM shuttle_stops st JOIN shuttle_corridors sc ON sc.id = st.corridor_id
         WHERE st.id = ?`
      )
      .get(stopId);
    recordAudit(db, req.user, 'SHUTTLE_STOP_UPDATED', 'SHUTTLE_STOP', stopId, existing, updated);
    res.json({ stop: updated });
  });

  app.delete('/api/shuttle/stops/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const stopId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_stops WHERE id = ?').get(stopId) as ShuttleStopRecord | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle stop not found' });
      return;
    }
    if (Number(existing.is_hub) === 1) {
      res.status(400).json({ error: 'Cannot delete the primary SEIN-P factory hub stop' });
      return;
    }
    const orderRef = db
      .prepare('SELECT COUNT(*) as c FROM shuttle_orders WHERE pickup_stop_id = ? OR dropoff_stop_id = ?')
      .get(stopId, stopId) as { c: number };
    const lateRef = db
      .prepare('SELECT COUNT(*) as c FROM shuttle_late_booking_requests WHERE pickup_stop_id = ? OR dropoff_stop_id = ?')
      .get(stopId, stopId) as { c: number };
    if ((orderRef?.c || 0) > 0 || (lateRef?.c || 0) > 0) {
      db.prepare('UPDATE shuttle_stops SET is_active = 0 WHERE id = ?').run(stopId);
      recordAudit(db, req.user, 'SHUTTLE_STOP_ARCHIVED', 'SHUTTLE_STOP', stopId, existing, { is_active: 0 });
      res.json({ deleted: false, archived: true, message: 'Stop has historical bookings and was disabled instead of permanently deleted.' });
      return;
    }
    db.prepare('DELETE FROM shuttle_stops WHERE id = ?').run(stopId);
    recordAudit(db, req.user, 'SHUTTLE_STOP_DELETED', 'SHUTTLE_STOP', stopId, existing, null);
    res.json({ deleted: true, archived: false });
  });

  // 3. Charter / Vendor Bus Registry Management
  app.post('/api/shuttle/buses', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const {
      bus_code,
      vendor_name,
      vendor_id,
      bus_category,
      seat_capacity,
      registration_plate,
      default_route_label,
      default_corridor_code,
      stnk_expiry,
      kir_expiry,
      driver_sim_expiry,
      replacement_plate,
      replacement_note,
    } = req.body ?? {};
    const cat = String(bus_category || 'BIG_BUS').toUpperCase() === 'MEDIUM_BUS' ? 'MEDIUM_BUS' : 'BIG_BUS';
    const cap = Math.max(8, Math.min(80, Math.round(Number(seat_capacity || (cat === 'MEDIUM_BUS' ? 29 : 45)))));
    const codeClean = syncBusCodeCapacityLabel(String(bus_code || '').trim(), cap);
    if (!codeClean) {
      res.status(400).json({ error: 'NO BUS code is required (e.g. 36 XO)' });
      return;
    }
    const existing = db.prepare('SELECT id FROM shuttle_buses WHERE UPPER(TRIM(bus_code)) = UPPER(?)').get(codeClean);
    if (existing) {
      res.status(409).json({ error: `Bus code ${codeClean} already exists` });
      return;
    }

    let resolvedVendorId = vendor_id ? Number(vendor_id) : null;
    let resolvedVendorName = String(vendor_name || 'Charter Bus').trim();
    if (resolvedVendorId) {
      const vRow = db.prepare('SELECT id, name FROM shuttle_vendors WHERE id = ?').get(resolvedVendorId) as { id: number; name: string } | undefined;
      if (vRow) resolvedVendorName = vRow.name;
    } else if (resolvedVendorName) {
      const vRow = db.prepare('SELECT id, name FROM shuttle_vendors WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))').get(resolvedVendorName) as
        | { id: number; name: string }
        | undefined;
      if (vRow) resolvedVendorId = vRow.id;
    }

    const ins = db
      .prepare(
        `INSERT INTO shuttle_buses (
          bus_code, vendor_name, vendor_id, bus_category, seat_capacity, driver_assignment_mode, registration_plate,
          default_route_label, default_corridor_code, stnk_expiry, kir_expiry, driver_sim_expiry,
          replacement_plate, replacement_note, is_active
        ) VALUES (?, ?, ?, ?, ?, 'POOL', ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        codeClean,
        resolvedVendorName,
        resolvedVendorId,
        cat,
        cap,
        registration_plate ? String(registration_plate).trim().toUpperCase() : null,
        default_route_label ? String(default_route_label).trim().toUpperCase() : null,
        default_corridor_code ? String(default_corridor_code).trim() : null,
        stnk_expiry ? String(stnk_expiry).trim() : null,
        kir_expiry ? String(kir_expiry).trim() : null,
        driver_sim_expiry ? String(driver_sim_expiry).trim() : null,
        replacement_plate ? String(replacement_plate).trim().toUpperCase() : null,
        replacement_note ? String(replacement_note).trim() : null
      );

    const bus = db.prepare('SELECT * FROM shuttle_buses WHERE id = ?').get(Number(ins.lastInsertRowid));
    recordAudit(db, req.user, 'SHUTTLE_BUS_CREATED', 'SHUTTLE_BUS', Number(ins.lastInsertRowid), null, bus);
    res.status(201).json({ bus });
  });

  app.patch('/api/shuttle/buses/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const busId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_buses WHERE id = ?').get(busId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle bus not found' });
      return;
    }
    const {
      bus_code,
      vendor_name,
      vendor_id,
      bus_category,
      seat_capacity,
      registration_plate,
      default_route_label,
      default_corridor_code,
      stnk_expiry,
      kir_expiry,
      driver_sim_expiry,
      replacement_plate,
      replacement_note,
      driver_user_id,
      driver_assignment_mode,
      is_active,
    } = req.body ?? {};
    const nextCat = bus_category ? (String(bus_category).toUpperCase() === 'MEDIUM_BUS' ? 'MEDIUM_BUS' : 'BIG_BUS') : existing.bus_category;
    const nextCap = seat_capacity !== undefined ? Math.max(8, Math.min(80, Math.round(Number(seat_capacity)))) : existing.seat_capacity;
    const rawNextCode = bus_code !== undefined && String(bus_code).trim() ? String(bus_code).trim() : existing.bus_code;
    const nextBusCode = syncBusCodeCapacityLabel(rawNextCode, nextCap);

    const requestedPool = String(driver_assignment_mode || '').toUpperCase() === 'POOL';
    const nextDriverId = requestedPool
      ? null
      : driver_user_id !== undefined
      ? driver_user_id
        ? Number(driver_user_id)
        : null
      : existing.driver_user_id ?? null;
    const nextDriverMode: 'POOL' | 'SAVED' = nextDriverId ? 'SAVED' : 'POOL';

    const hasDriverChange =
      (driver_user_id !== undefined || driver_assignment_mode !== undefined) &&
      (nextDriverId !== (existing.driver_user_id ? Number(existing.driver_user_id) : null) ||
        nextDriverMode !== String(existing.driver_assignment_mode || (existing.driver_user_id ? 'SAVED' : 'POOL')).toUpperCase());

    const isFmOrAdmin = req.user!.role === 'ADM' || req.user!.role === 'FM';
    if (
      !isFmOrAdmin &&
      (nextCap !== Number(existing.seat_capacity) ||
        nextCat !== existing.bus_category ||
        nextBusCode !== existing.bus_code ||
        hasDriverChange)
    ) {
      res.status(403).json({ error: 'Only Fleet Manager or Admin can modify bus code, seat capacity, category, or driver assignment' });
      return;
    }

    if (nextBusCode !== existing.bus_code) {
      const dupCode = db
        .prepare('SELECT id FROM shuttle_buses WHERE UPPER(TRIM(bus_code)) = UPPER(?) AND id != ?')
        .get(nextBusCode, busId);
      if (dupCode) {
        res.status(409).json({ error: `Bus code "${nextBusCode}" is already used by another bus` });
        return;
      }
    }

    if (hasDriverChange && nextDriverId) {
      const drvCheck = db
        .prepare("SELECT id FROM users WHERE id = ? AND role = 'DRV' AND COALESCE(driver_kind, 'COMPANY_CAR') = 'SHUTTLE_BUS' AND is_active = 1")
        .get(nextDriverId);
      if (!drvCheck) {
        res.status(400).json({ error: 'Selected driver is not an active Shuttle Bus driver account' });
        return;
      }
    }

    let nextVendorId = vendor_id !== undefined ? (vendor_id ? Number(vendor_id) : null) : existing.vendor_id ?? null;
    let nextVendorName = vendor_name !== undefined ? String(vendor_name).trim() : existing.vendor_name;
    if (vendor_id !== undefined && nextVendorId) {
      const vRow = db.prepare('SELECT id, name FROM shuttle_vendors WHERE id = ?').get(nextVendorId) as { id: number; name: string } | undefined;
      if (vRow) nextVendorName = vRow.name;
    }

    runInTransaction(db, () => {
      if (hasDriverChange) {
        // Detach any user previously linked to this bus
        db.prepare("UPDATE users SET shuttle_bus_id = NULL WHERE shuttle_bus_id = ? AND driver_kind = 'SHUTTLE_BUS'").run(busId);
        if (nextDriverId) {
          // Detach this driver from any other bus and mark that other bus as POOL
          db.prepare("UPDATE shuttle_buses SET driver_user_id = NULL, driver_assignment_mode = 'POOL' WHERE driver_user_id = ? AND id != ?").run(
            nextDriverId,
            busId
          );
          db.prepare('UPDATE users SET shuttle_bus_id = ? WHERE id = ?').run(busId, nextDriverId);
        }
      }

      db.prepare(
        `UPDATE shuttle_buses
         SET bus_code = ?, vendor_name = ?, vendor_id = ?, bus_category = ?, seat_capacity = ?,
             driver_user_id = ?, driver_assignment_mode = ?, registration_plate = ?, default_route_label = ?, default_corridor_code = ?,
             stnk_expiry = ?, kir_expiry = ?, driver_sim_expiry = ?,
             replacement_plate = ?, replacement_note = ?,
             is_active = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        nextBusCode,
        nextVendorName,
        nextVendorId,
        nextCat,
        nextCap,
        nextDriverId,
        nextDriverMode,
        registration_plate !== undefined ? String(registration_plate).trim().toUpperCase() || null : existing.registration_plate ?? null,
        default_route_label !== undefined ? String(default_route_label).trim().toUpperCase() || null : existing.default_route_label ?? null,
        default_corridor_code !== undefined ? String(default_corridor_code).trim() || null : existing.default_corridor_code ?? null,
        stnk_expiry !== undefined ? String(stnk_expiry).trim() || null : existing.stnk_expiry ?? null,
        kir_expiry !== undefined ? String(kir_expiry).trim() || null : existing.kir_expiry ?? null,
        driver_sim_expiry !== undefined ? String(driver_sim_expiry).trim() || null : existing.driver_sim_expiry ?? null,
        replacement_plate !== undefined ? String(replacement_plate).trim().toUpperCase() || null : existing.replacement_plate ?? null,
        replacement_note !== undefined ? String(replacement_note).trim() || null : existing.replacement_note ?? null,
        is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active,
        busId
      );

      // Keep upcoming SCHEDULED runs aligned with Admin's updated seat_capacity, bus_code, and saved driver config
      if (nextCap !== Number(existing.seat_capacity) || nextBusCode !== existing.bus_code) {
        db.prepare(
          `UPDATE shuttle_schedule_runs
           SET seat_capacity = ?, bus_code = ?, updated_at = datetime('now')
           WHERE bus_id = ? AND trip_status = 'SCHEDULED'`
        ).run(nextCap, nextBusCode, busId);
      }
      if (hasDriverChange) {
        db.prepare(
          `UPDATE shuttle_schedule_runs
           SET driver_user_id = ?, driver_assignment_mode = ?, updated_at = datetime('now')
           WHERE bus_id = ? AND trip_status = 'SCHEDULED'`
        ).run(nextDriverId, nextDriverMode, busId);
      }
    });
    const updated = db
      .prepare(
        `SELECT sb.*, u.nickname as driver_name
         FROM shuttle_buses sb
         LEFT JOIN users u ON u.id = sb.driver_user_id
         WHERE sb.id = ?`
      )
      .get(busId);
    recordAudit(db, req.user, 'SHUTTLE_BUS_UPDATED', 'SHUTTLE_BUS', busId, existing, updated);
    liveEvents.emit('update', { type: 'SHUTTLE_BUS_UPDATED', busId });
    res.json({ bus: updated });
  });

  // 4. Separate Bus Driver Login Accounts (isolated from driver_profiles / company cars, uses role='DRV' + driver_kind='SHUTTLE_BUS')
  app.get('/api/shuttle/bus-drivers', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (_req: Request, res: Response) => {
    const db = getDb();
    const approvedDrivers = db
      .prepare(
        `SELECT u.id, u.nickname, u.group_username, u.role, u.driver_kind, u.shuttle_bus_id,
                u.contact_number, u.is_active, u.approval_status, u.created_at,
                sb.bus_code, sb.vendor_name, sb.seat_capacity, sb.default_route_label,
                sb.is_online, sb.last_lat, sb.last_lon, sb.last_gps_at, sb.last_phone_state
         FROM users u
         LEFT JOIN shuttle_buses sb ON sb.id = COALESCE(u.shuttle_bus_id, (SELECT id FROM shuttle_buses WHERE driver_user_id = u.id LIMIT 1))
         WHERE u.role = 'DRV' AND COALESCE(u.driver_kind, 'COMPANY_CAR') = 'SHUTTLE_BUS'
           AND COALESCE(u.approval_status, 'APPROVED') = 'APPROVED'
         ORDER BY u.id ASC`
      )
      .all();

    const pendingBusDrivers = db
      .prepare(
        `SELECT u.id, u.nickname, u.group_username, u.role, u.driver_kind, u.shuttle_bus_id,
                u.contact_number, u.is_active, u.approval_status, u.created_at,
                (SELECT ae.new_values_json FROM audit_events ae
                 WHERE ae.entity_type = 'USER' AND ae.entity_id = CAST(u.id AS TEXT) AND ae.action = 'USER_REGISTERED_PENDING'
                 ORDER BY ae.id DESC LIMIT 1) as reg_audit_json
         FROM users u
         WHERE u.role = 'DRV' AND COALESCE(u.driver_kind, 'COMPANY_CAR') = 'SHUTTLE_BUS'
           AND u.approval_status = 'PENDING_APPROVAL'
         ORDER BY u.id DESC`
      )
      .all()
      .map((row: any) => {
        let vendorNote: string | null = null;
        if (row.reg_audit_json) {
          try {
            const parsed = JSON.parse(String(row.reg_audit_json));
            if (parsed?.vendor_note) vendorNote = String(parsed.vendor_note);
          } catch {}
        }
        const { reg_audit_json: _ignore, ...rest } = row;
        return { ...rest, vendor_note: vendorNote };
      });

    res.json({
      busDrivers: approvedDrivers,
      pendingBusDrivers,
      pendingCount: pendingBusDrivers.length,
    });
  });

  // Fleet Manager / Admin 1-Click Approval or Rejection for Self-Registered Shuttle Bus Drivers
  app.post('/api/shuttle/bus-drivers/:id/decision', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const targetUserId = Number(req.params.id);
    const decisionRaw = String(req.body?.decision || '').trim().toUpperCase();
    if (!['APPROVE', 'APPROVED', 'REJECT', 'REJECTED'].includes(decisionRaw)) {
      res.status(400).json({ error: 'decision must be APPROVE or REJECT' });
      return;
    }
    const isApprove = decisionRaw === 'APPROVE' || decisionRaw === 'APPROVED';
    const rawBusId = req.body?.shuttle_bus_id;
    const requestedBusId = rawBusId === null || rawBusId === '' || rawBusId === undefined ? null : Number(rawBusId);
    const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 240) : null;

    const targetUser = db
      .prepare('SELECT id, nickname, group_username, role, driver_kind, shuttle_bus_id, approval_status, is_active, contact_number FROM users WHERE id = ?')
      .get(targetUserId) as any;

    if (!targetUser) {
      res.status(404).json({ error: 'Driver registration not found' });
      return;
    }
    if (targetUser.role !== 'DRV' || (targetUser.driver_kind !== 'SHUTTLE_BUS' && targetUser.approval_status !== 'PENDING_APPROVAL')) {
      res.status(400).json({ error: 'Target account is not a pending Shuttle Bus driver registration' });
      return;
    }

    let resolvedBus: { id: number; bus_code: string; vendor_name: string | null } | undefined;
    if (isApprove && requestedBusId) {
      resolvedBus = db
        .prepare('SELECT id, bus_code, vendor_name FROM shuttle_buses WHERE id = ? AND is_active = 1')
        .get(requestedBusId) as any;
      if (!resolvedBus) {
        res.status(404).json({ error: 'Selected shuttle bus not found or inactive' });
        return;
      }
    }

    runInTransaction(db, () => {
      if (isApprove) {
        if (resolvedBus) {
          db.prepare("UPDATE users SET shuttle_bus_id = NULL WHERE shuttle_bus_id = ? AND driver_kind = 'SHUTTLE_BUS' AND id != ?").run(
            resolvedBus.id,
            targetUserId
          );
          db.prepare("UPDATE shuttle_buses SET driver_user_id = ?, driver_assignment_mode = 'SAVED', updated_at = datetime('now') WHERE id = ?").run(
            targetUserId,
            resolvedBus.id
          );
          db.prepare(
            "UPDATE shuttle_schedule_runs SET driver_user_id = ?, driver_assignment_mode = 'SAVED', updated_at = datetime('now') WHERE bus_id = ? AND driver_user_id IS NULL AND trip_status = 'SCHEDULED'"
          ).run(targetUserId, resolvedBus.id);
        }
        db.prepare(
          `UPDATE users
           SET role = 'DRV',
               driver_kind = 'SHUTTLE_BUS',
               shuttle_bus_id = ?,
               approval_status = 'APPROVED',
               approved_by = ?,
               approved_at = datetime('now'),
               rejection_reason = NULL,
               is_active = 1
           WHERE id = ?`
        ).run(resolvedBus ? resolvedBus.id : null, req.user!.id, targetUserId);
      } else {
        db.prepare("UPDATE shuttle_buses SET driver_user_id = NULL, driver_assignment_mode = 'POOL' WHERE driver_user_id = ?").run(targetUserId);
        db.prepare(
          `UPDATE users
           SET shuttle_bus_id = NULL,
               approval_status = 'REJECTED',
               rejection_reason = ?
           WHERE id = ?`
        ).run(reason || 'Declined by Fleet Manager / Administrator', targetUserId);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetUserId);
      }
    });

    const updated = db
      .prepare(
        `SELECT u.id, u.nickname, u.group_username, u.role, u.driver_kind, u.shuttle_bus_id,
                u.contact_number, u.is_active, u.approval_status, sb.bus_code, sb.vendor_name
         FROM users u
         LEFT JOIN shuttle_buses sb ON sb.id = u.shuttle_bus_id
         WHERE u.id = ?`
      )
      .get(targetUserId) as any;

    recordAudit(
      db,
      req.user,
      isApprove ? 'SHUTTLE_BUS_DRIVER_APPROVED' : 'SHUTTLE_BUS_DRIVER_REJECTED',
      'USER',
      targetUserId,
      targetUser,
      updated
    );

    sendUserNotification(db, {
      userId: targetUserId,
      triggerType: isApprove ? 'ACCOUNT_APPROVED' : 'ACCOUNT_REJECTED',
      title: isApprove ? 'Shuttle Bus Driver Account Approved' : 'Shuttle Bus Driver Registration Declined',
      body: isApprove
        ? resolvedBus
          ? `Welcome ${targetUser.nickname}! Your Shuttle Bus Driver account (@${targetUser.group_username}) is approved and assigned to Bus ${resolvedBus.bus_code}.`
          : `Welcome ${targetUser.nickname}! Your Shuttle Bus Driver account (@${targetUser.group_username}) is approved in the Flexible Bus Pool.`
        : `Your Shuttle Bus Driver registration was declined${reason ? `: ${reason}` : '.'}`,
      relatedEntityType: 'USER',
      relatedEntityId: targetUserId,
    });

    liveEvents.emit('update', {
      type: isApprove ? 'SHUTTLE_BUS_DRIVER_APPROVED' : 'SHUTTLE_BUS_DRIVER_REJECTED',
      userId: targetUserId,
      busId: resolvedBus?.id ?? null,
    });

    res.json({
      success: true,
      decision: isApprove ? 'APPROVED' : 'REJECTED',
      busDriver: updated,
    });
  });

  app.post('/api/shuttle/bus-drivers', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const { nickname, group_username, password, shuttle_bus_id, bus_code } = req.body ?? {};
    const cleanNick = String(nickname || '').trim();
    const cleanUser = String(group_username || '').trim();
    const cleanPass = String(password || '').trim();

    if (!cleanNick || !cleanUser || cleanPass.length < 6) {
      res.status(400).json({ error: 'Driver name, username, and password (min 6 chars) are required' });
      return;
    }

    const dup = db.prepare('SELECT id FROM users WHERE LOWER(group_username) = LOWER(?)').get(cleanUser);
    if (dup) {
      res.status(409).json({ error: `Username "${cleanUser}" is already taken` });
      return;
    }

    let resolvedBus: { id: number; bus_code: string } | undefined;
    if (shuttle_bus_id) {
      resolvedBus = db.prepare('SELECT id, bus_code FROM shuttle_buses WHERE id = ?').get(Number(shuttle_bus_id)) as any;
    } else if (bus_code) {
      resolvedBus = db.prepare('SELECT id, bus_code FROM shuttle_buses WHERE UPPER(TRIM(bus_code)) = UPPER(?)').get(String(bus_code).trim()) as any;
    }

    const driverDeptId = findDriverGroupId(db) ?? 1;
    let newUserId = 0;

    runInTransaction(db, () => {
      if (resolvedBus) {
        // Detach any previously linked bus driver from that bus so 1 bus has 1 active login cleanly
        db.prepare("UPDATE users SET shuttle_bus_id = NULL WHERE shuttle_bus_id = ? AND driver_kind = 'SHUTTLE_BUS'").run(resolvedBus.id);
      }

      const ins = db
        .prepare(
          `INSERT INTO users (
            nickname, group_username, password_hash, role, driver_kind, shuttle_bus_id,
            is_department_admin, department_id, approval_status, approved_by, approved_at, is_active, contact_number
          ) VALUES (?, ?, ?, 'DRV', 'SHUTTLE_BUS', ?, 0, ?, 'APPROVED', ?, datetime('now'), 1, NULL)`
        )
        .run(
          cleanNick,
          cleanUser,
          hashPassword(cleanPass),
          resolvedBus ? resolvedBus.id : null,
          driverDeptId,
          req.user!.id
        );
      newUserId = Number(ins.lastInsertRowid);

      if (resolvedBus) {
        db.prepare("UPDATE shuttle_buses SET driver_user_id = ?, driver_assignment_mode = 'SAVED', updated_at = datetime('now') WHERE id = ?").run(
          newUserId,
          resolvedBus.id
        );
        db.prepare(
          "UPDATE shuttle_schedule_runs SET driver_user_id = ?, driver_assignment_mode = 'SAVED', updated_at = datetime('now') WHERE bus_id = ? AND driver_user_id IS NULL AND trip_status = 'SCHEDULED'"
        ).run(newUserId, resolvedBus.id);
      }
    });

    const created = db
      .prepare(
        `SELECT u.id, u.nickname, u.group_username, u.role, u.driver_kind, u.shuttle_bus_id,
                NULL as contact_number, u.is_active, sb.bus_code, sb.vendor_name
         FROM users u
         LEFT JOIN shuttle_buses sb ON sb.id = u.shuttle_bus_id
         WHERE u.id = ?`
      )
      .get(newUserId);

    recordAudit(db, req.user, 'SHUTTLE_BUS_DRIVER_CREATED', 'USER', newUserId, null, created);
    res.status(201).json({ busDriver: created });
  });

  app.patch('/api/shuttle/bus-drivers/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const targetUserId = Number(req.params.id);
    const existing = db
      .prepare("SELECT * FROM users WHERE id = ? AND role = 'DRV' AND COALESCE(driver_kind, 'COMPANY_CAR') = 'SHUTTLE_BUS'")
      .get(targetUserId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle Bus driver account not found' });
      return;
    }

    const { nickname, password, shuttle_bus_id, is_active } = req.body ?? {};
    runInTransaction(db, () => {
      const nextBusId = shuttle_bus_id !== undefined ? (shuttle_bus_id ? Number(shuttle_bus_id) : null) : existing.shuttle_bus_id;
      if (shuttle_bus_id !== undefined) {
        db.prepare("UPDATE shuttle_buses SET driver_user_id = NULL, driver_assignment_mode = 'POOL' WHERE driver_user_id = ?").run(targetUserId);
        if (nextBusId) {
          db.prepare("UPDATE users SET shuttle_bus_id = NULL WHERE shuttle_bus_id = ? AND driver_kind = 'SHUTTLE_BUS' AND id != ?").run(
            nextBusId,
            targetUserId
          );
          db.prepare("UPDATE shuttle_buses SET driver_user_id = ?, driver_assignment_mode = 'SAVED', updated_at = datetime('now') WHERE id = ?").run(
            targetUserId,
            nextBusId
          );
          db.prepare(
            "UPDATE shuttle_schedule_runs SET driver_user_id = ?, driver_assignment_mode = 'SAVED', updated_at = datetime('now') WHERE bus_id = ? AND driver_user_id IS NULL AND trip_status = 'SCHEDULED'"
          ).run(targetUserId, nextBusId);
        }
      }
      const nextIsActive = is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active;
      const passwordChanged = Boolean(password && String(password).trim().length >= 6);
      db.prepare(
        `UPDATE users
         SET nickname = ?, contact_number = NULL, shuttle_bus_id = ?, is_active = ?
         WHERE id = ?`
      ).run(
        nickname !== undefined ? String(nickname).trim() : existing.nickname,
        nextBusId,
        nextIsActive,
        targetUserId
      );
      if (passwordChanged) {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(password).trim()), targetUserId);
      }
      if (passwordChanged || nextIsActive === 0) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetUserId);
      }
    });

    const updated = db
      .prepare(
        `SELECT u.id, u.nickname, u.group_username, u.role, u.driver_kind, u.shuttle_bus_id,
                NULL as contact_number, u.is_active, sb.bus_code, sb.vendor_name
         FROM users u
         LEFT JOIN shuttle_buses sb ON sb.id = u.shuttle_bus_id
         WHERE u.id = ?`
      )
      .get(targetUserId);
    res.json({ busDriver: updated });
  });

  // 5. Main-Road-Only Bus Route Geometry Endpoint
  app.get('/api/shuttle/route-geometry', requireAuth, async (req: Request, res: Response) => {
    const db = getDb();
    const stopIdsParam = String(req.query.stopIds || '').trim();
    const direction = String(req.query.direction || 'OUTBOUND').toUpperCase() === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';
    const rawIds = stopIdsParam
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);

    if (rawIds.length === 0) {
      res.status(400).json({ error: 'stopIds comma-separated parameter is required' });
      return;
    }

    const { corridors, stops } = loadShuttleCatalogRows(db);
    const stopMap = new Map<number, ShuttleStopRecord>(stops.map((s) => [s.id, s]));
    const hubStop = stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P');
    const selectedStops = rawIds.map((id) => stopMap.get(id)).filter(Boolean) as ShuttleStopRecord[];
    const orderedStops = sortCorridorStopsForDirection(selectedStops, hubStop, direction);
    const primaryNonHub = orderedStops.find((s) => !s.is_hub);
    const corridor = corridors.find((c) => c.code === primaryNonHub?.corridor_code);
    const anchorWaypoints = corridor ? parseJsonArray<[number, number]>(corridor.anchor_waypoints_json, []) : [];
    const controlWaypoints = buildMainRoadControlWaypoints({ orderedStops, anchorWaypoints });
    const directStopWaypoints: Array<[number, number]> = orderedStops
      .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
      .map((s) => [Number(s.latitude), Number(s.longitude)]);
    const hubIndexes = orderedStops
      .map((s, idx) => (Number(s.is_hub) === 1 || s.code === 'SEIN_P' ? idx : -1))
      .filter((idx) => idx >= 0);

    const routed = await calculateMainRoadBusRoute(directStopWaypoints, corridor?.code, {
      hubIndexes,
      fallbackWaypoints: controlWaypoints,
    });
    res.json({
      direction,
      corridorCode: corridor?.code || null,
      orderedStops,
      controlWaypoints: directStopWaypoints,
      ...routed,
    });
  });

  // 6. Destination / Route Checker ("Does the Shuttle Bus pass through my home/destination?")
  app.get('/api/shuttle/check-destination', requireAuth, async (req: Request, res: Response) => {
    const db = getDb();
    const query = String(req.query.q || '').trim();
    const stopId = req.query.stop_id ? Number(req.query.stop_id) : null;
    const rawLat = req.query.lat !== undefined && req.query.lat !== '' ? Number(req.query.lat) : NaN;
    const rawLon = req.query.lon !== undefined && req.query.lon !== '' ? Number(req.query.lon) : NaN;
    const serviceDate = String(req.query.service_date || getTodayWibDateStr()).trim();
    const departureTime = String(req.query.departure_time || '').trim();
    const direction = String(req.query.direction || 'OUTBOUND').toUpperCase() === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';

    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    let activeRuns: ShuttleRunView[] = [];

    if (departureTime) {
      const wave = db
        .prepare('SELECT id FROM shuttle_waves WHERE service_date = ? AND departure_time = ? AND direction = ? LIMIT 1')
        .get(serviceDate, departureTime, direction) as { id: number } | undefined;
      if (wave) {
        activeRuns = hydrateRunsForWave(db, wave.id) as unknown as ShuttleRunView[];
      }
    } else {
      const waves = db
        .prepare('SELECT id FROM shuttle_waves WHERE service_date = ? AND direction = ? ORDER BY departure_time ASC')
        .all(serviceDate, direction) as Array<{ id: number }>;
      const runsByWave = hydrateRunsForWaves(db, waves.map((w) => Number(w.id)));
      for (const w of waves) {
        activeRuns.push(...((runsByWave.get(Number(w.id)) || []) as unknown as ShuttleRunView[]));
      }
    }

    // Resolve destination coordinates if user passed lat/lon or typed a home neighborhood/address not literally named in shuttle_stops
    let resolvedLocation: ResolvedDestinationPlace | null = null;
    if (Number.isFinite(rawLat) && Number.isFinite(rawLon) && rawLat >= -11.5 && rawLat <= 6.5 && rawLon >= 94.5 && rawLon <= 141.5) {
      resolvedLocation = {
        name: query || 'Lokasi Anda Saat Ini',
        address: `Koordinat (${rawLat.toFixed(5)}, ${rawLon.toFixed(5)})`,
        lat: rawLat,
        lon: rawLon,
        source: 'USER_GPS',
      };
    } else if (!stopId && query.length >= 2) {
      const qLower = query.toLowerCase();
      const hasDirectStop = stops.some((s) => {
        if (s.is_hub || Number(s.is_active) !== 1) return false;
        const hay = `${s.name} ${s.short_label} ${s.road_name} ${s.sub_route_label || ''} ${s.code}`.toLowerCase();
        return hay.includes(qLower) || qLower.split(/\s+/).every((tok) => tok.length >= 2 && hay.includes(tok));
      });
      if (!hasDirectStop) {
        // 1. Curated Greater Bekasi / Cikarang / Karawang / Jakarta Residential Areas
        resolvedLocation = findShuttleAreaDirectoryMatch(query);

        // 2. Nationwide Indonesian POI Directory
        if (!resolvedLocation) {
          const poiMatches = searchIndonesianPois(query, 5);
          if (poiMatches.length > 0) {
            const top = poiMatches[0];
            resolvedLocation = {
              name: top.name,
              address: top.address,
              lat: Number(top.lat),
              lon: Number(top.lon),
              source: 'POI_INDEX',
            };
          }
        }

        // 3. Live Geocoder Fallback (Parallel ArcGIS World Geocoder score>=72 + OSM Nominatim biased near SEIN-P Jababeka)
        if (!resolvedLocation) {
          try {
            const arcPromise = (async (): Promise<ResolvedDestinationPlace> => {
              const url = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?SingleLine=${encodeURIComponent(
                query
              )}&countryCode=IDN&location=107.1356,-6.2875&maxLocations=5&outFields=PlaceName,Place_addr,Match_addr&f=pjson`;
              const resp = await fetch(url, {
                headers: { Accept: 'application/json' },
                signal: AbortSignal.timeout(3000),
              });
              if (!resp.ok) throw new Error('ArcGIS failed');
              const data = (await resp.json()) as { candidates?: Array<any> };
              const cand = (Array.isArray(data.candidates) ? data.candidates : []).find((c) => Number(c?.score ?? 100) >= 72);
              const lat = Number(cand?.location?.y);
              const lon = Number(cand?.location?.x);
              if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -11.5 || lat > 6.5 || lon < 94.5 || lon > 141.5) {
                throw new Error('No valid ArcGIS candidate');
              }
              return {
                name: String(cand.attributes?.PlaceName || cand.address?.split(',')[0] || query).trim(),
                address: String(cand.attributes?.Place_addr || cand.attributes?.Match_addr || cand.address || query).trim(),
                lat,
                lon,
                source: 'GEOCODER',
              };
            })();

            const nomPromise = (async (): Promise<ResolvedDestinationPlace> => {
              const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=id&limit=3&q=${encodeURIComponent(
                query
              )}`;
              const resp = await fetch(url, {
                headers: {
                  'User-Agent': 'GalaxyFleet/2.0 (Corporate Fleet Management System)',
                  'Accept-Language': 'id,en',
                },
                signal: AbortSignal.timeout(3000),
              });
              if (!resp.ok) throw new Error('Nominatim failed');
              const data = (await resp.json()) as Array<any>;
              const item = Array.isArray(data) ? data[0] : null;
              const lat = Number(item?.lat);
              const lon = Number(item?.lon);
              if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -11.5 || lat > 6.5 || lon < 94.5 || lon > 141.5) {
                throw new Error('No valid Nominatim candidate');
              }
              const display = String(item.display_name || query).trim();
              return {
                name: String(item.name || display.split(',')[0] || query).trim(),
                address: display,
                lat,
                lon,
                source: 'GEOCODER',
              };
            })();

            resolvedLocation = await Promise.any([arcPromise, nomPromise]);
          } catch {
            // offline / timeout gracefully ignored
          }
        }
      }
    }

    const result = checkDestinationRouteMatch({
      query,
      stopId,
      resolvedLocation,
      stops,
      buses,
      activeRuns,
      direction,
    });

    // Attach main-road geometry preview for the primary recommended stop/corridor
    let previewGeometry: Array<[number, number]> = [];
    let previewCorridorStops: ShuttleStopRecord[] = [];
    if (result.passesThroughActiveRuns.length > 0 && Array.isArray(result.passesThroughActiveRuns[0].geometry)) {
      previewGeometry = result.passesThroughActiveRuns[0].geometry;
      const sIds = new Set(result.passesThroughActiveRuns[0].stop_ids || []);
      const hub = stops.find((s) => Number(s.is_hub) === 1);
      previewCorridorStops = sortCorridorStopsForDirection(
        stops.filter((s) => sIds.has(s.id) && !s.is_hub),
        hub,
        direction
      );
    } else if (result.recommendedBus && result.recommendedBus.corridorStops.length > 0) {
      previewCorridorStops = result.recommendedBus.corridorStops;
      const firstNonHub = previewCorridorStops.find((s) => !s.is_hub);
      const corr = corridors.find((c) => c.code === firstNonHub?.corridor_code);
      const anchorWaypoints = corr ? parseJsonArray<[number, number]>(corr.anchor_waypoints_json, []) : [];
      const fallbackWps = buildMainRoadControlWaypoints({ orderedStops: previewCorridorStops, anchorWaypoints });
      const directWps: Array<[number, number]> = previewCorridorStops
        .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
        .map((s) => [Number(s.latitude), Number(s.longitude)]);
      const hubIndexes = previewCorridorStops
        .map((s, idx) => (Number(s.is_hub) === 1 || s.code === 'SEIN_P' ? idx : -1))
        .filter((idx) => idx >= 0);
      const routed = await calculateMainRoadBusRoute(directWps, corr?.code, {
        hubIndexes,
        fallbackWaypoints: fallbackWps,
      });
      previewGeometry = routed.geometry;
    } else if (result.passesThroughStandardBuses.length > 0) {
      previewCorridorStops = result.passesThroughStandardBuses[0].corridorStops;
      const firstNonHub = previewCorridorStops.find((s) => !s.is_hub);
      const corr = corridors.find((c) => c.code === firstNonHub?.corridor_code);
      const anchorWaypoints = corr ? parseJsonArray<[number, number]>(corr.anchor_waypoints_json, []) : [];
      const fallbackWps = buildMainRoadControlWaypoints({ orderedStops: previewCorridorStops, anchorWaypoints });
      const directWps: Array<[number, number]> = previewCorridorStops
        .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
        .map((s) => [Number(s.latitude), Number(s.longitude)]);
      const hubIndexes = previewCorridorStops
        .map((s, idx) => (Number(s.is_hub) === 1 || s.code === 'SEIN_P' ? idx : -1))
        .filter((idx) => idx >= 0);
      const routed = await calculateMainRoadBusRoute(directWps, corr?.code, {
        hubIndexes,
        fallbackWaypoints: fallbackWps,
      });
      previewGeometry = routed.geometry;
    }

    res.json({
      service_date: serviceDate,
      direction,
      ...result,
      previewStops: previewCorridorStops,
      previewGeometry,
    });
  });

  // 7. Waves, Runs & Orders Listing
  app.get('/api/shuttle/waves', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const privileged = isPrivilegedRole(user);
    const serviceDate = String(req.query.service_date || getTodayWibDateStr()).trim();
    ensureDefaultWavesForDate(db, serviceDate);

    const waves = db
      .prepare('SELECT * FROM shuttle_waves WHERE service_date = ? ORDER BY departure_time ASC, direction ASC, id ASC')
      .all(serviceDate) as Array<Record<string, any>>;

    const { stops } = loadShuttleCatalogRows(db);
    const stopById = new Map<number, ShuttleStopRecord>(stops.map((s) => [s.id, s]));

    const waveIds = waves.map((w) => Number(w.id));
    const runsByWave = hydrateRunsForWaves(db, waveIds);

    const ordersByWave = new Map<number, Array<Record<string, any>>>();
    if (waveIds.length > 0) {
      const placeholders = waveIds.map(() => '?').join(',');
      const batchOrders = db
        .prepare(
          `SELECT o.*,
                  u.nickname as user_nickname, u.group_username,
                  d.name as department_name,
                  ps.name as pickup_stop_name, ps.short_label as pickup_short_label, ps.road_name as pickup_road_name,
                  ds.name as dropoff_stop_name, ds.short_label as dropoff_short_label, ds.road_name as dropoff_road_name,
                  r.bus_code as assigned_bus_code, r.route_label as assigned_route_label
           FROM shuttle_orders o
           JOIN users u ON u.id = o.user_id
           LEFT JOIN departments d ON d.id = u.department_id
           JOIN shuttle_stops ps ON ps.id = o.pickup_stop_id
           JOIN shuttle_stops ds ON ds.id = o.dropoff_stop_id
           LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
           WHERE o.wave_id IN (${placeholders}) AND o.status != 'CANCELLED'
           ORDER BY o.id ASC`
        )
        .all(...waveIds) as Array<Record<string, any>>;
      for (const ord of batchOrders) {
        const wid = Number(ord.wave_id);
        const list = ordersByWave.get(wid) || [];
        list.push(ord);
        ordersByWave.set(wid, list);
      }
    }

    const allDateRuns = db
      .prepare(
        `SELECT r.wave_id, w2.departure_time, w2.direction, r.bus_id, r.bus_code, r.route_label, r.trip_status
         FROM shuttle_schedule_runs r
         JOIN shuttle_waves w2 ON w2.id = r.wave_id
         WHERE w2.service_date = ? AND r.bus_id IS NOT NULL`
      )
      .all(serviceDate) as Array<any>;

    const userIdsToLookup = Array.from(
      new Set(
        waves
          .flatMap((w) => [w.batch_submitted_by, w.batch_approved_by])
          .map((id) => Number(id))
          .filter((id) => Number.isFinite(id) && id > 0)
      )
    );
    const userNicknameMap = new Map<number, string>();
    if (userIdsToLookup.length > 0) {
      const uPlaceholders = userIdsToLookup.map(() => '?').join(',');
      const uRows = db
        .prepare(`SELECT id, nickname FROM users WHERE id IN (${uPlaceholders})`)
        .all(...userIdsToLookup) as Array<{ id: number; nickname: string }>;
      for (const uRow of uRows) {
        userNicknameMap.set(Number(uRow.id), uRow.nickname);
      }
    }

    const enrichedWaves = waves.map((w) => {
      const wid = Number(w.id);
      const runs = runsByWave.get(wid) || [];
      const allOrders = ordersByWave.get(wid) || [];

      const myOrders = allOrders.filter((o) => Number(o.user_id) === user.id);
      const busDriverOrders =
        user.role === 'DRV'
          ? allOrders.filter((o) => {
              const run = runs.find((r: any) => Number(r.id) === Number(o.assigned_run_id));
              if (!run) return false;
              if (run.run_driver_user_id != null) {
                return Number(run.run_driver_user_id) === Number(user.id);
              }
              return (
                Boolean(user.shuttle_bus_id && Number(run.bus_id) === Number(user.shuttle_bus_id)) ||
                Number(run.driver_user_id) === Number(user.id)
              );
            })
          : [];

      // Demand summary per stop
      const stopDemandMap = new Map<number, { stop_id: number; stop_name: string; short_label: string; corridor_code: string; pax: number }>();
      for (const o of allOrders) {
        const targetId = w.direction === 'OUTBOUND' ? Number(o.dropoff_stop_id) : Number(o.pickup_stop_id);
        const st = stopById.get(targetId);
        if (!st || st.is_hub) continue;
        const row = stopDemandMap.get(targetId) || {
          stop_id: targetId,
          stop_name: st.name,
          short_label: st.short_label,
          corridor_code: st.corridor_code || '',
          pax: 0,
        };
        row.pax += Math.max(1, Number(o.passenger_count || 1));
        stopDemandMap.set(targetId, row);
      }

      const totalPassengers = allOrders.reduce((acc, o) => acc + Math.max(1, Number(o.passenger_count || 1)), 0);
      const stopDemandList = Array.from(stopDemandMap.values());
      const maxStopDemand = stopDemandList.reduce((m, s) => Math.max(m, Number(s.pax || 0)), 0);
      const defMeta = DEFAULT_SHUTTLE_WAVES.find(
        (dw) => dw.departureTime === String(w.departure_time) && dw.direction === String(w.direction)
      );
      const isOtConditional = Boolean(defMeta?.isOtConditional || (String(w.departure_time) === '19:00' && String(w.direction) === 'OUTBOUND'));
      const isOtActive = Number(w.is_ot_active || 0) === 1;
      const otEligible = !isOtConditional || isOtActive || maxStopDemand > 7;
      const otStatusNote = !isOtConditional
        ? defMeta?.ruleNote || 'Pemesan < 7 org per tujuan digabung satu arah'
        : isOtActive
        ? 'Jadwal OT Aktif (PIC)'
        : maxStopDemand > 7
        ? `Aktif Otomatis (${maxStopDemand} pemesan > 7 pada 1 titik tujuan)`
        : `Menunggu Jadwal OT atau > 7 pemesan pada 1 tujuan (saat ini maks ${maxStopDemand} org)`;

      const deadlineInfo = resolveWaveBookingDeadline(w as any);
      const cancelInfo = resolveWaveCancelDeadline({
        service_date: String(w.service_date),
        departure_time: String(w.departure_time),
      });
      const cutoffMinutes = deadlineInfo.cutoffMinutes;
      const pastCutoff = deadlineInfo.isPastCutoff;
      const hasLockedRuns = runs.some((r: any) => ['IN_PROGRESS', 'COMPLETED'].includes(String(r.trip_status || '').toUpperCase()));
      const extraBusCount = runs.filter((r: any) => Number(r.is_extra_bus || 0) === 1 || !r.bus_id).length;
      const estimatedBatchCostIdr = runs.reduce((acc: number, r: any) => acc + Number(r.estimated_rate_idr || 0), 0);

      // Adjacent wave bus conflict check across same service_date
      const otherRunsOnDate = allDateRuns.filter((r) => Number(r.wave_id) !== wid);
      const adjacentConflicts = detectAdjacentWaveBusConflicts({
        targetWaveId: wid,
        targetDepartureTime: String(w.departure_time),
        targetBusIds: runs.map((r: any) => Number(r.bus_id)).filter((id: number) => id > 0),
        otherWaveRuns: otherRunsOnDate,
      });

      const batchSubmitter = w.batch_submitted_by ? userNicknameMap.get(Number(w.batch_submitted_by)) || null : null;
      const batchApprover = w.batch_approved_by ? userNicknameMap.get(Number(w.batch_approved_by)) || null : null;
      const otStatusType = !isOtConditional
        ? null
        : isOtActive
        ? 'ACTIVE_PIC'
        : maxStopDemand > 7
        ? 'ACTIVE_DEMAND'
        : 'WAITING_OT';

      return {
        ...w,
        shift_code: w.shift_code || defMeta?.shiftCode || 'SHIFT_1',
        shift_label: defMeta?.shiftLabel || (w.direction === 'INBOUND' ? 'Berangkat' : 'Pulang'),
        rule_note: defMeta?.ruleNote || 'Pemesan < 7 org per tujuan digabung satu arah',
        is_ot_conditional: isOtConditional,
        is_ot_active: isOtActive ? 1 : 0,
        ot_status_type: otStatusType,
        cutoff_minutes: cutoffMinutes,
        booking_deadline_mode: deadlineInfo.mode,
        booking_deadline_days_before: deadlineInfo.daysBefore,
        booking_deadline_time: deadlineInfo.deadlineTime,
        booking_deadline_at: deadlineInfo.deadlineAtIso,
        booking_deadline_label: deadlineInfo.deadlineLabel,
        booking_deadline_extended_until: deadlineInfo.extendedUntilIso,
        has_departed: deadlineInfo.hasDeparted,
        is_past_cutoff: pastCutoff,
        cancel_cutoff_minutes: cancelInfo.cancelCutoffMinutes,
        cancel_deadline_at: cancelInfo.cancelDeadlineAtIso,
        cancel_deadline_label: cancelInfo.cancelDeadlineLabel,
        is_past_cancel_cutoff: cancelInfo.isPastCancelCutoff,
        has_locked_runs: hasLockedRuns,
        extra_bus_count: extraBusCount,
        adjacent_conflicts: adjacentConflicts,
        batch_approval_status: String(w.batch_approval_status || 'DRAFT'),
        batch_submitted_by_name: batchSubmitter,
        batch_approved_by_name: batchApprover,
        estimated_batch_cost_idr: estimatedBatchCostIdr,
        max_stop_demand: maxStopDemand,
        ot_eligible: otEligible,
        ot_status_note: otStatusNote,
        total_orders: allOrders.length,
        total_passengers: totalPassengers,
        stop_demand: stopDemandList,
        runs,
        my_orders: myOrders,
        orders: privileged ? allOrders : user.role === 'DRV' ? busDriverOrders : myOrders,
      };
    });

    res.json({ service_date: serviceDate, waves: enrichedWaves });
  });

  app.post('/api/shuttle/waves', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const {
      service_date,
      departure_time,
      direction,
      title,
      shift_code,
      is_ot_active,
      cutoff_minutes,
      booking_deadline_days_before,
      booking_deadline_time,
    } = req.body ?? {};
    const dateStr = String(service_date || getTodayWibDateStr()).trim();
    const depTime = String(departure_time || '').trim();
    const dir = String(direction || 'OUTBOUND').toUpperCase() === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !/^\d{2}:\d{2}$/.test(depTime)) {
      res.status(400).json({ error: 'Valid service_date (YYYY-MM-DD) and departure_time (HH:MM) are required' });
      return;
    }

    const existing = db
      .prepare('SELECT * FROM shuttle_waves WHERE service_date = ? AND departure_time = ? AND direction = ?')
      .get(dateStr, depTime, dir);
    if (existing) {
      res.json({ wave: existing, alreadyExists: true });
      return;
    }

    const defaultTitle =
      String(title || '').trim() ||
      `${dir === 'INBOUND' ? 'Berangkat' : 'Pulang'} (${depTime} WIB)`;
    const cutMin = Math.max(0, Math.min(240, Math.round(Number(cutoff_minutes || 0))));
    const deadlineDays =
      booking_deadline_days_before !== undefined
        ? Math.max(0, Math.min(14, Math.round(Number(booking_deadline_days_before))))
        : DEFAULT_BOOKING_DEADLINE_DAYS_BEFORE;
    const rawDeadlineTime =
      booking_deadline_time !== undefined ? String(booking_deadline_time).trim().toUpperCase() : DEFAULT_BOOKING_DEADLINE_TIME;
    const deadlineTime = rawDeadlineTime === 'OFF' || /^\d{2}:\d{2}$/.test(rawDeadlineTime) ? rawDeadlineTime : DEFAULT_BOOKING_DEADLINE_TIME;

    const ins = db
      .prepare(
        `INSERT INTO shuttle_waves (service_date, departure_time, direction, title, shift_code, is_ot_active, cutoff_minutes, booking_deadline_days_before, booking_deadline_time, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`
      )
      .run(dateStr, depTime, dir, defaultTitle, String(shift_code || 'SHIFT_1'), is_ot_active ? 1 : 0, cutMin, deadlineDays, deadlineTime);

    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(Number(ins.lastInsertRowid));
    recordAudit(db, req.user, 'SHUTTLE_WAVE_CREATED', 'SHUTTLE_WAVE', Number(ins.lastInsertRowid), null, wave);
    res.status(201).json({ wave });
  });

  app.patch('/api/shuttle/waves/:waveId/ot-status', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }
    const nextOt = req.body?.is_ot_active ? 1 : 0;
    db.prepare('UPDATE shuttle_waves SET is_ot_active = ? WHERE id = ?').run(nextOt, waveId);
    const updated = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId);
    recordAudit(db, req.user, 'SHUTTLE_WAVE_OT_TOGGLED', 'SHUTTLE_WAVE', waveId, { is_ot_active: wave.is_ot_active }, { is_ot_active: nextOt });
    liveEvents.emit('update', { type: 'SHUTTLE_WAVE_OT_UPDATED', waveId, is_ot_active: nextOt });
    res.json({ wave: updated });
  });

  app.patch('/api/shuttle/waves/:waveId/settings', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }
    const nextCutoff =
      req.body?.cutoff_minutes !== undefined
        ? Math.max(0, Math.min(240, Math.round(Number(req.body.cutoff_minutes))))
        : Number(wave.cutoff_minutes || 0);
    const nextDeadlineDays =
      req.body?.booking_deadline_days_before !== undefined
        ? Math.max(0, Math.min(14, Math.round(Number(req.body.booking_deadline_days_before))))
        : wave.booking_deadline_days_before !== undefined && wave.booking_deadline_days_before !== null
        ? Number(wave.booking_deadline_days_before)
        : DEFAULT_BOOKING_DEADLINE_DAYS_BEFORE;
    const rawTime =
      req.body?.booking_deadline_time !== undefined
        ? String(req.body.booking_deadline_time).trim().toUpperCase()
        : String(wave.booking_deadline_time || DEFAULT_BOOKING_DEADLINE_TIME).trim().toUpperCase();
    const nextDeadlineTime = rawTime === 'OFF' || /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : DEFAULT_BOOKING_DEADLINE_TIME;
    const nextNotes = req.body?.notes !== undefined ? String(req.body.notes).trim() || null : wave.notes;

    db.prepare(
      'UPDATE shuttle_waves SET cutoff_minutes = ?, booking_deadline_days_before = ?, booking_deadline_time = ?, booking_deadline_extended_until = NULL, notes = ? WHERE id = ?'
    ).run(nextCutoff, nextDeadlineDays, nextDeadlineTime, nextNotes, waveId);
    const updated = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId);
    recordAudit(db, req.user, 'SHUTTLE_WAVE_SETTINGS_UPDATED', 'SHUTTLE_WAVE', waveId, wave, updated);
    liveEvents.emit('update', { type: 'SHUTTLE_WAVE_UPDATED', waveId });
    res.json({ wave: updated });
  });

  // Emergency Production Extra Time: Admin / Fleet Manager temporarily reopens booking window on a wave
  app.post('/api/shuttle/waves/:waveId/extend-deadline', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }

    const extraMinutes = req.body?.extra_minutes !== undefined ? Math.round(Number(req.body.extra_minutes)) : null;
    const rawUntil = req.body?.extended_until ? String(req.body.extended_until).trim() : '';

    if (extraMinutes === 0 || req.body?.clear === true) {
      db.prepare('UPDATE shuttle_waves SET booking_deadline_extended_until = NULL WHERE id = ?').run(waveId);
      const updated = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
      recordAudit(db, req.user, 'SHUTTLE_WAVE_DEADLINE_EXTENSION_CLEARED', 'SHUTTLE_WAVE', waveId, wave, updated);
      liveEvents.emit('update', { type: 'SHUTTLE_WAVE_UPDATED', waveId });
      res.json({ wave: updated, deadline: resolveWaveBookingDeadline(updated) });
      return;
    }

    const depMs = new Date(`${wave.service_date}T${wave.departure_time}:00+07:00`).getTime();
    if (!Number.isNaN(depMs) && Date.now() >= depMs) {
      res.status(409).json({ error: 'Cannot extend booking window after bus departure time' });
      return;
    }

    let targetMs: number;
    if (rawUntil) {
      targetMs = new Date(rawUntil).getTime();
      if (Number.isNaN(targetMs) || targetMs <= Date.now()) {
        res.status(400).json({ error: 'extended_until must be a valid future timestamp' });
        return;
      }
    } else {
      const mins = Math.max(15, Math.min(720, extraMinutes || 60));
      targetMs = Date.now() + mins * 60_000;
    }
    if (!Number.isNaN(depMs)) {
      targetMs = Math.min(targetMs, depMs);
    }

    const fmt = formatWibDateTime(targetMs);
    db.prepare('UPDATE shuttle_waves SET booking_deadline_extended_until = ? WHERE id = ?').run(fmt.iso, waveId);
    const updated = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    recordAudit(db, req.user, 'SHUTTLE_WAVE_DEADLINE_EXTENDED', 'SHUTTLE_WAVE', waveId, wave, updated);
    liveEvents.emit('update', { type: 'SHUTTLE_WAVE_UPDATED', waveId, extended_until: fmt.iso });
    res.json({ wave: updated, deadline: resolveWaveBookingDeadline(updated) });
  });

  // B1: 1-Click Clone Schedule / Wave Template to next day or Mon-Fri workweek
  app.post('/api/shuttle/waves/:waveId/clone', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const srcWave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!srcWave) {
      res.status(404).json({ error: 'Source shuttle wave not found' });
      return;
    }
    const rawDates: string[] = Array.isArray(req.body?.target_dates)
      ? req.body.target_dates.map((d: any) => String(d).trim()).filter((d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      : [];
    const copyRuns = req.body?.copy_runs !== false;
    if (rawDates.length === 0 || rawDates.length > 14) {
      res.status(400).json({ error: 'Provide 1 to 14 valid YYYY-MM-DD target_dates to clone into' });
      return;
    }

    const srcRuns = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE wave_id = ? ORDER BY id ASC').all(waveId) as Array<any>;
    const clonedWaves: Array<any> = [];

    runInTransaction(db, () => {
      for (const targetDate of rawDates) {
        if (targetDate === srcWave.service_date) continue;
        ensureDefaultWavesForDate(db, targetDate);
        let dstWave = db
          .prepare('SELECT * FROM shuttle_waves WHERE service_date = ? AND departure_time = ? AND direction = ?')
          .get(targetDate, srcWave.departure_time, srcWave.direction) as any;
        const srcDays =
          srcWave.booking_deadline_days_before !== undefined && srcWave.booking_deadline_days_before !== null
            ? Number(srcWave.booking_deadline_days_before)
            : DEFAULT_BOOKING_DEADLINE_DAYS_BEFORE;
        const srcTime = String(srcWave.booking_deadline_time || DEFAULT_BOOKING_DEADLINE_TIME);
        if (!dstWave) {
          const insW = db
            .prepare(
              `INSERT INTO shuttle_waves (service_date, departure_time, direction, title, shift_code, is_ot_active, cutoff_minutes, booking_deadline_days_before, booking_deadline_time, status)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`
            )
            .run(
              targetDate,
              srcWave.departure_time,
              srcWave.direction,
              srcWave.title,
              srcWave.shift_code || 'SHIFT_1',
              srcWave.is_ot_active ? 1 : 0,
              Number(srcWave.cutoff_minutes || 0),
              srcDays,
              srcTime
            );
          dstWave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(Number(insW.lastInsertRowid));
        } else {
          db.prepare(
            'UPDATE shuttle_waves SET is_ot_active = ?, cutoff_minutes = ?, booking_deadline_days_before = ?, booking_deadline_time = ? WHERE id = ?'
          ).run(
            srcWave.is_ot_active ? 1 : 0,
            Number(srcWave.cutoff_minutes || 0),
            srcDays,
            srcTime,
            dstWave.id
          );
        }

        // Only clone runs if destination wave has no locked/active runs
        const dstLocked = (
          db
            .prepare("SELECT COUNT(*) as c FROM shuttle_schedule_runs WHERE wave_id = ? AND trip_status IN ('IN_PROGRESS', 'COMPLETED')")
            .get(dstWave.id) as { c: number }
        ).c;

        if (copyRuns && srcRuns.length > 0 && dstLocked === 0) {
          db.prepare("UPDATE shuttle_orders SET assigned_run_id = NULL, status = 'ORDERED' WHERE wave_id = ? AND status != 'CANCELLED'").run(dstWave.id);
          db.prepare('DELETE FROM shuttle_schedule_runs WHERE wave_id = ?').run(dstWave.id);
          const insRun = db.prepare(
            `INSERT INTO shuttle_schedule_runs (
              wave_id, bus_id, bus_code, route_label, corridor_code, direction,
              seat_capacity, stop_ids_json, geometry_json, distance_km, duration_min,
              is_extra_bus, unit_rate_idr, fm_run_status, status, trip_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'DRAFT', 'SCHEDULED')`
          );
          for (const r of srcRuns) {
            insRun.run(
              dstWave.id,
              r.bus_id,
              r.bus_code,
              r.route_label,
              r.corridor_code,
              r.direction,
              r.seat_capacity,
              r.stop_ids_json,
              r.geometry_json,
              r.distance_km,
              r.duration_min,
              r.is_extra_bus || 0,
              r.unit_rate_idr || 0
            );
          }
          db.prepare("UPDATE shuttle_waves SET status = 'DRAFTED', batch_approval_status = 'DRAFT' WHERE id = ?").run(dstWave.id);
        }
        clonedWaves.push({ id: dstWave.id, service_date: targetDate, runs_cloned: copyRuns && dstLocked === 0 ? srcRuns.length : 0 });
      }
    });

    recordAudit(db, req.user, 'SHUTTLE_WAVE_CLONED', 'SHUTTLE_WAVE', waveId, null, { target_dates: rawDates, cloned: clonedWaves.length });
    res.json({ clonedWaves });
  });

  // 8. Employee Order Seat (Strictly Main-Road Approved Stops Only, Strictly 1 Seat Per Account; Drivers Blocked to Prevent Fraud)
  app.post('/api/shuttle/orders', requireAuth, requireRoles(['EMP', 'ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { wave_id, service_date, departure_time, direction, pickup_stop_id, dropoff_stop_id, passenger_count, notes, replace_existing } =
      req.body ?? {};

    const pickId = Number(pickup_stop_id);
    const dropId = Number(dropoff_stop_id);
    if (passenger_count !== undefined && passenger_count !== null && Number(passenger_count) !== 1) {
      res.status(400).json({ error: 'Maksimal 1 kursi per akun untuk setiap keberangkatan Shuttle Bus (1 seat per account limit).' });
      return;
    }
    const paxCount = 1;

    if (!Number.isInteger(pickId) || !Number.isInteger(dropId) || pickId <= 0 || dropId <= 0) {
      res.status(400).json({ error: 'Approved main-road pick-up and drop-off stops are required' });
      return;
    }
    if (pickId === dropId) {
      res.status(400).json({ error: 'Pick-up stop and drop-off stop cannot be identical' });
      return;
    }

    const pickStop = db
      .prepare('SELECT st.*, sc.code as corridor_code FROM shuttle_stops st JOIN shuttle_corridors sc ON sc.id = st.corridor_id WHERE st.id = ? AND st.is_active = 1')
      .get(pickId) as ShuttleStopRecord | undefined;
    const dropStop = db
      .prepare('SELECT st.*, sc.code as corridor_code FROM shuttle_stops st JOIN shuttle_corridors sc ON sc.id = st.corridor_id WHERE st.id = ? AND st.is_active = 1')
      .get(dropId) as ShuttleStopRecord | undefined;

    if (!pickStop || !dropStop) {
      res.status(400).json({ error: 'Only active pre-approved main-road shuttle stops may be selected (narrow roads are prohibited)' });
      return;
    }

    let wave: any = null;
    if (wave_id) {
      wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(Number(wave_id));
    } else {
      const sDate = String(service_date || getTodayWibDateStr()).trim();
      const dTime = String(departure_time || '16:35').trim();
      const dir = String(direction || (pickStop.is_hub ? 'OUTBOUND' : 'INBOUND')).toUpperCase() === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';
      ensureDefaultWavesForDate(db, sDate);
      wave = db
        .prepare('SELECT * FROM shuttle_waves WHERE service_date = ? AND departure_time = ? AND direction = ?')
        .get(sDate, dTime, dir);
      if (!wave) {
        const insW = db
          .prepare("INSERT INTO shuttle_waves (service_date, departure_time, direction, title, status) VALUES (?, ?, ?, ?, 'OPEN')")
          .run(sDate, dTime, dir, `Shuttle Wave (${dTime} WIB)`);
        wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(Number(insW.lastInsertRowid));
      }
    }

    if (!wave) {
      res.status(404).json({ error: 'Shuttle departure wave not found' });
      return;
    }

    // A3: 5-day advance limit + Booking deadline enforcement (default: H-1 14:30 WIB / 2:30 PM day before)
    const privileged = isPrivilegedRole(user);
    if (!privileged && isDateBeyondAdvanceLimit(String(wave.service_date), MAX_ADVANCE_BOOKING_DAYS)) {
      res.status(400).json({
        error: `Bookings can be made at most ${MAX_ADVANCE_BOOKING_DAYS} days in advance.`,
        advanceLimitExceeded: true,
        maxAdvanceDays: MAX_ADVANCE_BOOKING_DAYS,
      });
      return;
    }

    const waveDeadline = resolveWaveBookingDeadline(wave);
    if (!privileged && waveDeadline.isPastCutoff) {
      res.status(409).json({
        error:
          waveDeadline.mode === 'DAY_BEFORE'
            ? `Pemesanan ditutup! Batas pesan untuk ${wave.service_date} (${wave.departure_time} WIB) adalah ${waveDeadline.deadlineLabel}.`
            : `Pemesanan ditutup ${waveDeadline.cutoffMinutes} menit sebelum keberangkatan (${wave.departure_time} WIB).`,
        cutoffBlocked: true,
        booking_deadline_at: waveDeadline.deadlineAtIso,
        booking_deadline_label: waveDeadline.deadlineLabel,
      });
      return;
    }

    // Validate directional stop rules against wave.direction
    const dirErr = validateDirectionalStops(String(wave.direction), pickStop, dropStop);
    if (dirErr) {
      res.status(400).json({ error: dirErr });
      return;
    }

    const existingOrder = db
      .prepare("SELECT * FROM shuttle_orders WHERE wave_id = ? AND user_id = ? AND status != 'CANCELLED' ORDER BY id DESC LIMIT 1")
      .get(Number(wave.id), user.id) as any;

    if (existingOrder && !replace_existing) {
      res.status(409).json({
        error: 'You already have an active Shuttle Bus order for this departure wave',
        existingOrder,
      });
      return;
    }

    if (existingOrder?.assigned_run_id) {
      const assignedRun = db.prepare('SELECT trip_status FROM shuttle_schedule_runs WHERE id = ?').get(Number(existingOrder.assigned_run_id)) as
        | { trip_status?: string }
        | undefined;
      if (assignedRun && ['IN_PROGRESS', 'COMPLETED'].includes(String(assignedRun.trip_status || '').toUpperCase())) {
        res.status(409).json({ error: 'Pesanan tidak dapat diubah karena bus sudah berangkat atau trip telah selesai.' });
        return;
      }
    }

    // If wave is already drafted/published, check if an active SCHEDULED run serves the target stop with spare seats
    const targetStopId = wave.direction === 'OUTBOUND' ? dropStop.id : pickStop.id;
    const candidateRuns = hydrateRunsForWave(db, Number(wave.id));
    const matchingRun = candidateRuns.find(
      (r: any) =>
        String(r.trip_status || 'SCHEDULED').toUpperCase() === 'SCHEDULED' &&
        Array.isArray(r.stop_ids) &&
        r.stop_ids.includes(targetStopId) &&
        Number(r.passenger_count || 0) + paxCount <= Number(r.seat_capacity || 45)
    );
    const hasFullMatchingRun =
      !matchingRun &&
      candidateRuns.some(
        (r: any) =>
          String(r.trip_status || 'SCHEDULED').toUpperCase() === 'SCHEDULED' &&
          Array.isArray(r.stop_ids) &&
          r.stop_ids.includes(targetStopId) &&
          Number(r.passenger_count || 0) + paxCount > Number(r.seat_capacity || 45)
      );
    const nextOrderStatus = matchingRun ? 'ASSIGNED' : hasFullMatchingRun ? 'WAITLISTED' : 'ORDERED';
    const waitlistPos = hasFullMatchingRun
      ? (
          db
            .prepare("SELECT COUNT(*) as c FROM shuttle_orders WHERE wave_id = ? AND status = 'WAITLISTED'")
            .get(Number(wave.id)) as { c: number }
        ).c + 1
      : null;

    let orderId = 0;
    if (existingOrder && replace_existing) {
      const ticketCode = existingOrder.ticket_code || `GF-SHT-${String(existingOrder.id).padStart(6, '0')}`;
      db.prepare(
        `UPDATE shuttle_orders
         SET pickup_stop_id = ?, dropoff_stop_id = ?, passenger_count = ?, notes = ?,
             assigned_run_id = ?, status = ?, waitlist_position = ?, ticket_code = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        pickStop.id,
        dropStop.id,
        paxCount,
        notes ? String(notes).trim() : null,
        matchingRun ? matchingRun.id : null,
        nextOrderStatus,
        waitlistPos,
        ticketCode,
        existingOrder.id
      );
      orderId = Number(existingOrder.id);
    } else {
      const ins = db
        .prepare(
          `INSERT INTO shuttle_orders (
            wave_id, service_date, departure_time, direction, user_id,
            passenger_count, pickup_stop_id, dropoff_stop_id, notes, status, assigned_run_id, waitlist_position, attendance_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`
        )
        .run(
          Number(wave.id),
          wave.service_date,
          wave.departure_time,
          wave.direction,
          user.id,
          paxCount,
          pickStop.id,
          dropStop.id,
          notes ? String(notes).trim() : null,
          nextOrderStatus,
          matchingRun ? matchingRun.id : null,
          waitlistPos
        );
      orderId = Number(ins.lastInsertRowid);
      const ticketCode = `GF-SHT-${String(orderId).padStart(6, '0')}`;
      db.prepare('UPDATE shuttle_orders SET ticket_code = ? WHERE id = ?').run(ticketCode, orderId);
    }

    const order = db
      .prepare(
        `SELECT o.*,
                ps.name as pickup_stop_name, ps.short_label as pickup_short_label, ps.road_name as pickup_road_name,
                ds.name as dropoff_stop_name, ds.short_label as dropoff_short_label, ds.road_name as dropoff_road_name,
                r.bus_code as assigned_bus_code, r.route_label as assigned_route_label
         FROM shuttle_orders o
         JOIN shuttle_stops ps ON ps.id = o.pickup_stop_id
         JOIN shuttle_stops ds ON ds.id = o.dropoff_stop_id
         LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
         WHERE o.id = ?`
      )
      .get(orderId);

    liveEvents.emit('update', { type: 'SHUTTLE_ORDER_UPDATED', waveId: Number(wave.id), userId: user.id });
    res.status(existingOrder ? 200 : 201).json({ order, waitlisted: nextOrderStatus === 'WAITLISTED' });
  });

  // B1: Recurring Employee Seat Booking (e.g., Mon-Fri Workweek, strictly 1 seat/account/wave)
  app.post('/api/shuttle/orders/recurring', requireAuth, requireRoles(['EMP', 'ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { service_dates, departure_time, direction, pickup_stop_id, dropoff_stop_id, notes } = req.body ?? {};
    const dates: string[] = Array.isArray(service_dates)
      ? Array.from(new Set(service_dates.map((d: any) => String(d).trim()).filter((d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d))))
      : [];
    const depTime = String(departure_time || '').trim();
    const dir = String(direction || 'OUTBOUND').toUpperCase() === 'INBOUND' ? 'INBOUND' : 'OUTBOUND';
    const pickId = Number(pickup_stop_id);
    const dropId = Number(dropoff_stop_id);

    if (dates.length === 0 || dates.length > 7 || !/^\d{2}:\d{2}$/.test(depTime)) {
      res.status(400).json({ error: 'Provide 1 to 7 valid dates and departure_time (HH:MM)' });
      return;
    }
    if (!Number.isInteger(pickId) || !Number.isInteger(dropId) || pickId === dropId) {
      res.status(400).json({ error: 'Valid distinct main-road pick-up and drop-off stops are required' });
      return;
    }
    const pickStop = db.prepare('SELECT * FROM shuttle_stops WHERE id = ? AND is_active = 1').get(pickId) as ShuttleStopRecord | undefined;
    const dropStop = db.prepare('SELECT * FROM shuttle_stops WHERE id = ? AND is_active = 1').get(dropId) as ShuttleStopRecord | undefined;
    if (!pickStop || !dropStop) {
      res.status(400).json({ error: 'Only active pre-approved main-road shuttle stops may be selected' });
      return;
    }
    const recDirErr = validateDirectionalStops(dir, pickStop, dropStop);
    if (recDirErr) {
      res.status(400).json({ error: recDirErr });
      return;
    }

    const booked: Array<{ date: string; order_id: number; ticket_code: string; status: string }> = [];
    const skipped: Array<{ date: string; reason: string }> = [];

    runInTransaction(db, () => {
      for (const sDate of dates) {
        if (!isPrivilegedRole(user) && isDateBeyondAdvanceLimit(sDate, MAX_ADVANCE_BOOKING_DAYS)) {
          skipped.push({ date: sDate, reason: `Exceeds ${MAX_ADVANCE_BOOKING_DAYS}-day advance booking limit` });
          continue;
        }
        ensureDefaultWavesForDate(db, sDate);
        const wave = db
          .prepare('SELECT * FROM shuttle_waves WHERE service_date = ? AND departure_time = ? AND direction = ?')
          .get(sDate, depTime, dir) as any;
        if (!wave) {
          skipped.push({ date: sDate, reason: 'Wave not found' });
          continue;
        }
        const recDeadline = resolveWaveBookingDeadline(wave);
        if (!isPrivilegedRole(user) && recDeadline.isPastCutoff) {
          skipped.push({
            date: sDate,
            reason: recDeadline.deadlineLabel
              ? `Past booking deadline (${recDeadline.deadlineLabel})`
              : 'Past cut-off time',
          });
          continue;
        }
        const existing = db
          .prepare("SELECT * FROM shuttle_orders WHERE wave_id = ? AND user_id = ? AND status != 'CANCELLED' ORDER BY id DESC LIMIT 1")
          .get(Number(wave.id), user.id) as any;
        if (existing) {
          skipped.push({ date: sDate, reason: 'Already booked (1 seat/account limit)' });
          continue;
        }
        const ins = db
          .prepare(
            `INSERT INTO shuttle_orders (
              wave_id, service_date, departure_time, direction, user_id,
              passenger_count, pickup_stop_id, dropoff_stop_id, notes, status, attendance_status
            ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'ORDERED', 'PENDING')`
          )
          .run(Number(wave.id), sDate, depTime, dir, user.id, pickStop.id, dropStop.id, notes ? String(notes).trim() : null);
        const oid = Number(ins.lastInsertRowid);
        const tCode = `GF-SHT-${String(oid).padStart(6, '0')}`;
        db.prepare('UPDATE shuttle_orders SET ticket_code = ? WHERE id = ?').run(tCode, oid);
        booked.push({ date: sDate, order_id: oid, ticket_code: tCode, status: 'ORDERED' });
      }
    });

    liveEvents.emit('update', { type: 'SHUTTLE_RECURRING_ORDER_CREATED', userId: user.id, count: booked.length });
    res.status(201).json({ booked, skipped });
  });

  app.delete('/api/shuttle/orders/:id', requireAuth, requireRoles(['EMP', 'ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const orderId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_orders WHERE id = ?').get(orderId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle order not found' });
      return;
    }
    const privileged = isPrivilegedRole(req.user!);
    if (Number(existing.user_id) !== req.user!.id && !privileged) {
      res.status(403).json({ error: 'Not authorized to cancel this shuttle order' });
      return;
    }
    if (!privileged && existing.assigned_run_id) {
      const assignedRun = db.prepare('SELECT trip_status FROM shuttle_schedule_runs WHERE id = ?').get(Number(existing.assigned_run_id)) as
        | { trip_status?: string }
        | undefined;
      if (assignedRun && ['IN_PROGRESS', 'COMPLETED'].includes(String(assignedRun.trip_status || '').toUpperCase())) {
        res.status(409).json({ error: 'Tidak dapat membatalkan pesanan karena bus sudah berangkat atau trip telah selesai.' });
        return;
      }
    }
    if (!privileged) {
      const wave = db
        .prepare('SELECT service_date, departure_time FROM shuttle_waves WHERE id = ?')
        .get(Number(existing.wave_id)) as any;
      if (wave) {
        const cancelDeadline = resolveWaveCancelDeadline({
          service_date: String(wave.service_date),
          departure_time: String(wave.departure_time),
        });
        if (cancelDeadline.isPastCancelCutoff) {
          res.status(409).json({
            error: `Pembatalan ditutup maksimal 1 jam sebelum bus berangkat (${cancelDeadline.cancelDeadlineLabel}).`,
            cutoffBlocked: true,
            cancel_deadline_at: cancelDeadline.cancelDeadlineAtIso,
            cancel_deadline_label: cancelDeadline.cancelDeadlineLabel,
          });
          return;
        }
      }
    }

    const freedRunId = existing.assigned_run_id ? Number(existing.assigned_run_id) : null;
    let promotedOrder: any = null;

    runInTransaction(db, () => {
      db.prepare("UPDATE shuttle_orders SET status = 'CANCELLED', assigned_run_id = NULL, waitlist_position = NULL, updated_at = datetime('now') WHERE id = ?").run(
        orderId
      );

      // Auto-promote earliest WAITLISTED passenger for this run if a seat just opened up!
      if (freedRunId) {
        const freedRun = db
          .prepare("SELECT * FROM shuttle_schedule_runs WHERE id = ? AND trip_status = 'SCHEDULED'")
          .get(freedRunId) as any;
        if (freedRun) {
          const stopIds = parseJsonArray<number>(freedRun.stop_ids_json, []);
          const currentPax = (
            db
              .prepare("SELECT COALESCE(SUM(passenger_count), 0) as c FROM shuttle_orders WHERE assigned_run_id = ? AND status != 'CANCELLED'")
              .get(freedRunId) as { c: number }
          ).c;
          if (currentPax < Number(freedRun.seat_capacity || 45)) {
            const waitlisted = db
              .prepare(
                `SELECT * FROM shuttle_orders
                 WHERE wave_id = ? AND status = 'WAITLISTED'
                 ORDER BY COALESCE(waitlist_position, 9999) ASC, id ASC`
              )
              .all(Number(existing.wave_id)) as Array<any>;
            const candidate = waitlisted.find((w) => {
              const targetStop = freedRun.direction === 'OUTBOUND' ? Number(w.dropoff_stop_id) : Number(w.pickup_stop_id);
              return stopIds.includes(targetStop);
            });
            if (candidate) {
              db.prepare(
                `UPDATE shuttle_orders
                 SET status = 'ASSIGNED', assigned_run_id = ?, waitlist_position = NULL, updated_at = datetime('now')
                 WHERE id = ?`
              ).run(freedRunId, candidate.id);
              promotedOrder = { ...candidate, bus_code: freedRun.bus_code, route_label: freedRun.route_label };
            }
          }
        }
      }
    });

    if (promotedOrder) {
      sendUserNotification(db, {
        userId: Number(promotedOrder.user_id),
        triggerType: 'SHUTTLE_WAITLIST_PROMOTED',
        title: `Seat Confirmed from Waitlist: Bus ${promotedOrder.bus_code}`,
        body: `A seat opened up! You are now confirmed on Bus ${promotedOrder.bus_code} (${promotedOrder.route_label}) on ${promotedOrder.service_date} ${promotedOrder.departure_time} WIB.`,
        relatedEntityType: 'SHUTTLE_WAVE',
        relatedEntityId: Number(existing.wave_id),
      });
    }

    liveEvents.emit('update', {
      type: 'SHUTTLE_ORDER_CANCELLED',
      waveId: Number(existing.wave_id),
      userId: req.user!.id,
      promotedOrderId: promotedOrder ? Number(promotedOrder.id) : null,
    });
    res.json({ success: true, promoted_order_id: promotedOrder ? Number(promotedOrder.id) : null });
  });

  // 8b. Emergency Production Late-Booking Exception Requests (Requires Admin / Fleet Manager approval)
  app.post('/api/shuttle/late-requests', requireAuth, requireRoles(['EMP', 'ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { wave_id, pickup_stop_id, dropoff_stop_id, reason } = req.body ?? {};
    const waveId = Number(wave_id);
    const pickId = Number(pickup_stop_id);
    const dropId = Number(dropoff_stop_id);
    const cleanReason = String(reason || '').trim();

    if (!Number.isInteger(waveId) || !Number.isInteger(pickId) || !Number.isInteger(dropId) || pickId === dropId) {
      res.status(400).json({ error: 'Valid wave_id and distinct pick-up / drop-off stops are required' });
      return;
    }
    if (cleanReason.length < 4 || cleanReason.length > 300) {
      res.status(400).json({ error: 'Please provide a brief emergency production reason (4–300 characters)' });
      return;
    }

    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle departure wave not found' });
      return;
    }
    const deadline = resolveWaveBookingDeadline(wave);
    if (deadline.hasDeparted) {
      res.status(409).json({ error: 'Cannot request a late seat after bus departure time' });
      return;
    }

    const pickStop = db.prepare('SELECT * FROM shuttle_stops WHERE id = ? AND is_active = 1').get(pickId) as ShuttleStopRecord | undefined;
    const dropStop = db.prepare('SELECT * FROM shuttle_stops WHERE id = ? AND is_active = 1').get(dropId) as ShuttleStopRecord | undefined;
    if (!pickStop || !dropStop) {
      res.status(400).json({ error: 'Only active pre-approved main-road shuttle stops may be selected' });
      return;
    }
    const dirErr = validateDirectionalStops(String(wave.direction), pickStop, dropStop);
    if (dirErr) {
      res.status(400).json({ error: dirErr });
      return;
    }

    const existingOrder = db
      .prepare("SELECT id FROM shuttle_orders WHERE wave_id = ? AND user_id = ? AND status != 'CANCELLED' LIMIT 1")
      .get(waveId, user.id) as { id: number } | undefined;
    if (existingOrder) {
      res.status(409).json({ error: 'You already have an active shuttle seat on this departure wave' });
      return;
    }

    const existingPending = db
      .prepare("SELECT id FROM shuttle_late_booking_requests WHERE wave_id = ? AND user_id = ? AND status = 'PENDING' LIMIT 1")
      .get(waveId, user.id) as { id: number } | undefined;
    if (existingPending) {
      res.status(409).json({ error: 'You already have a pending emergency late-booking request for this wave' });
      return;
    }

    const ins = db
      .prepare(
        `INSERT INTO shuttle_late_booking_requests (
          wave_id, service_date, departure_time, direction, user_id,
          pickup_stop_id, dropoff_stop_id, reason, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`
      )
      .run(waveId, wave.service_date, wave.departure_time, wave.direction, user.id, pickStop.id, dropStop.id, cleanReason);
    const reqId = Number(ins.lastInsertRowid);
    const created = db.prepare('SELECT * FROM shuttle_late_booking_requests WHERE id = ?').get(reqId);

    // Notify Admin & Fleet Manager for approval
    const approvers = db
      .prepare("SELECT id FROM users WHERE role IN ('ADM', 'FM') AND is_active = 1")
      .all() as Array<{ id: number }>;
    for (const appr of approvers) {
      sendUserNotification(db, {
        userId: Number(appr.id),
        triggerType: 'SHUTTLE_LATE_REQUEST_CREATED',
        title: `Emergency Late Shuttle Request: ${user.nickname}`,
        body: `${user.nickname} requested an emergency seat on ${wave.service_date} ${wave.departure_time} WIB (${pickStop.short_label || pickStop.name} → ${dropStop.short_label || dropStop.name}). Reason: ${cleanReason}`,
        relatedEntityType: 'SHUTTLE_LATE_REQUEST',
        relatedEntityId: reqId,
      });
    }

    recordAudit(db, user, 'SHUTTLE_LATE_REQUEST_CREATED', 'SHUTTLE_LATE_REQUEST', reqId, null, created);
    liveEvents.emit('update', { type: 'SHUTTLE_LATE_REQUEST_CREATED', requestId: reqId, waveId });
    res.status(201).json({ request: created });
  });

  app.get('/api/shuttle/late-requests', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const privileged = isPrivilegedRole(user);
    const statusFilter = req.query.status ? String(req.query.status).trim().toUpperCase() : '';
    const dateFilter = req.query.service_date ? String(req.query.service_date).trim() : '';

    const clauses: string[] = [];
    const params: any[] = [];
    if (!privileged) {
      clauses.push('lr.user_id = ?');
      params.push(user.id);
    }
    if (statusFilter && ['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter)) {
      clauses.push('lr.status = ?');
      params.push(statusFilter);
    }
    if (dateFilter && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
      clauses.push('lr.service_date = ?');
      params.push(dateFilter);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    const rows = db
      .prepare(
        `SELECT lr.*,
                u.nickname as passenger_name, u.group_username as passenger_username, d.name as department_name,
                ps.name as pickup_stop_name, ps.short_label as pickup_stop_short,
                ds.name as dropoff_stop_name, ds.short_label as dropoff_stop_short,
                dec.nickname as decided_by_name
         FROM shuttle_late_booking_requests lr
         JOIN users u ON u.id = lr.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         JOIN shuttle_stops ps ON ps.id = lr.pickup_stop_id
         JOIN shuttle_stops ds ON ds.id = lr.dropoff_stop_id
         LEFT JOIN users dec ON dec.id = lr.decided_by
         ${whereSql}
         ORDER BY CASE WHEN lr.status = 'PENDING' THEN 0 ELSE 1 END, lr.id DESC
         LIMIT 100`
      )
      .all(...params);
    res.json({ requests: rows });
  });

  app.post('/api/shuttle/late-requests/:id/decide', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const reqId = Number(req.params.id);
    const decision = String(req.body?.decision || '').trim().toUpperCase();
    const note = req.body?.note ? String(req.body.note).trim() : null;

    if (decision !== 'APPROVE' && decision !== 'REJECT') {
      res.status(400).json({ error: 'decision must be APPROVE or REJECT' });
      return;
    }

    const lr = db.prepare('SELECT * FROM shuttle_late_booking_requests WHERE id = ?').get(reqId) as any;
    if (!lr) {
      res.status(404).json({ error: 'Late booking request not found' });
      return;
    }
    if (lr.status !== 'PENDING') {
      res.status(409).json({ error: `Request already ${lr.status.toLowerCase()}` });
      return;
    }

    let createdOrder: any = null;
    const nextStatus = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';

    runInTransaction(db, () => {
      let createdOrderId: number | null = null;
      if (decision === 'APPROVE') {
        const existingOrd = db
          .prepare("SELECT * FROM shuttle_orders WHERE wave_id = ? AND user_id = ? AND status != 'CANCELLED' LIMIT 1")
          .get(Number(lr.wave_id), Number(lr.user_id)) as any;
        if (existingOrd) {
          createdOrderId = Number(existingOrd.id);
          createdOrder = existingOrd;
        } else {
          const ins = db
            .prepare(
              `INSERT INTO shuttle_orders (
                wave_id, service_date, departure_time, direction, user_id,
                passenger_count, pickup_stop_id, dropoff_stop_id, notes, status, attendance_status
              ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'ORDERED', 'PENDING')`
            )
            .run(
              Number(lr.wave_id),
              lr.service_date,
              lr.departure_time,
              lr.direction,
              Number(lr.user_id),
              Number(lr.pickup_stop_id),
              Number(lr.dropoff_stop_id),
              `[EMERGENCY APPROVED] ${lr.reason}`
            );
          createdOrderId = Number(ins.lastInsertRowid);
          const tCode = `GF-SHT-${String(createdOrderId).padStart(6, '0')}`;
          db.prepare('UPDATE shuttle_orders SET ticket_code = ? WHERE id = ?').run(tCode, createdOrderId);
          createdOrder = db.prepare('SELECT * FROM shuttle_orders WHERE id = ?').get(createdOrderId);
        }
      }

      db.prepare(
        `UPDATE shuttle_late_booking_requests
         SET status = ?, decided_by = ?, decided_at = datetime('now'), decision_note = ?, created_order_id = ?
         WHERE id = ?`
      ).run(nextStatus, req.user!.id, note, createdOrderId, reqId);
    });

    const updated = db.prepare('SELECT * FROM shuttle_late_booking_requests WHERE id = ?').get(reqId);
    sendUserNotification(db, {
      userId: Number(lr.user_id),
      triggerType: decision === 'APPROVE' ? 'SHUTTLE_LATE_REQUEST_APPROVED' : 'SHUTTLE_LATE_REQUEST_REJECTED',
      title:
        decision === 'APPROVE'
          ? `Emergency Shuttle Seat Approved (${lr.departure_time} WIB)`
          : `Emergency Shuttle Request Declined (${lr.departure_time} WIB)`,
      body:
        decision === 'APPROVE'
          ? `Your emergency shuttle seat for ${lr.service_date} ${lr.departure_time} WIB has been approved by ${req.user!.nickname}.${createdOrder?.ticket_code ? ` Ticket: ${createdOrder.ticket_code}` : ''}`
          : `Your emergency shuttle request for ${lr.service_date} ${lr.departure_time} WIB was declined by ${req.user!.nickname}.${note ? ` Note: ${note}` : ''}`,
      relatedEntityType: 'SHUTTLE_LATE_REQUEST',
      relatedEntityId: reqId,
    });

    recordAudit(db, req.user, `SHUTTLE_LATE_REQUEST_${nextStatus}`, 'SHUTTLE_LATE_REQUEST', reqId, lr, updated);
    liveEvents.emit('update', { type: `SHUTTLE_LATE_REQUEST_${nextStatus}`, requestId: reqId, waveId: Number(lr.wave_id) });
    res.json({ request: updated, order: createdOrder });
  });

  // 9. Smart Auto-Drafting Engine for PIC
  app.post('/api/shuttle/waves/:waveId/auto-draft', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), async (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }

    // A2: Protect active / completed runs (billing & GPS proof) from accidental wipe on re-draft
    const lockedCount = (
      db
        .prepare("SELECT COUNT(*) as c FROM shuttle_schedule_runs WHERE wave_id = ? AND trip_status IN ('IN_PROGRESS', 'COMPLETED')")
        .get(waveId) as { c: number }
    ).c;
    if (lockedCount > 0) {
      res.status(409).json({
        error: 'Gelombang ini memiliki bus yang sedang berjalan atau selesai (bukti ritase & GPS terkunci). Auto-Draft ulang diblokir untuk melindungi data tagihan.',
        lockedRunsCount: lockedCount,
      });
      return;
    }

    const dedicatedThreshold = req.body?.dedicated_threshold !== undefined ? Number(req.body.dedicated_threshold) : 7;
    if (req.body?.is_ot_active !== undefined) {
      db.prepare('UPDATE shuttle_waves SET is_ot_active = ? WHERE id = ?').run(req.body.is_ot_active ? 1 : 0, waveId);
      wave.is_ot_active = req.body.is_ot_active ? 1 : 0;
    }

    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    const rateCards = db.prepare('SELECT * FROM shuttle_rate_cards WHERE is_active = 1').all() as ShuttleRateCardLite[];
    const busMapAll = new Map<number, any>(buses.map((b: any) => [Number(b.id), b]));
    const orders = db
      .prepare("SELECT * FROM shuttle_orders WHERE wave_id = ? AND status NOT IN ('CANCELLED', 'WAITLISTED') ORDER BY id ASC")
      .all(waveId) as ShuttleOrderRecord[];

    // 19:00 OT wave rule: operates only when OT schedule is active OR >7 passengers booked for a single destination stop
    const is1900OtWave = String(wave.departure_time) === '19:00' && String(wave.direction) === 'OUTBOUND';
    if (is1900OtWave && Number(wave.is_ot_active || 0) !== 1) {
      const stopPax = new Map<number, number>();
      for (const o of orders) {
        const targetId = Number(o.dropoff_stop_id);
        stopPax.set(targetId, (stopPax.get(targetId) || 0) + Math.max(1, Number(o.passenger_count || 1)));
      }
      const maxStopDemand = Math.max(0, ...Array.from(stopPax.values()));
      if (maxStopDemand <= 7) {
        runInTransaction(db, () => {
          db.prepare(
            "UPDATE shuttle_orders SET assigned_run_id = NULL, status = 'ORDERED' WHERE wave_id = ? AND status NOT IN ('CANCELLED', 'WAITLISTED')"
          ).run(waveId);
          db.prepare('DELETE FROM shuttle_schedule_runs WHERE wave_id = ?').run(waveId);
          db.prepare("UPDATE shuttle_waves SET status = 'OPEN', batch_approval_status = 'DRAFT' WHERE id = ?").run(waveId);
        });
        res.json({
          wave_id: waveId,
          runs: [],
          summaryCount: 0,
          otBlocked: true,
          maxStopDemand,
          message:
            'Bus 19:00 hanya beroperasi jika jadwal OT aktif atau terdapat lebih dari 7 pemesan untuk satu titik tujuan.',
        });
        return;
      }
    }

    const draftedRuns = autoDraftShuttleWaveRuns({
      orders,
      stops,
      corridors,
      buses,
      direction: wave.direction as ShuttleDirection,
      dedicatedThreshold: Number.isFinite(dedicatedThreshold) && dedicatedThreshold > 0 ? dedicatedThreshold : 7,
    });

    const stopMap = new Map<number, ShuttleStopRecord>(stops.map((s) => [s.id, s]));
    const corrMap = new Map<string, ShuttleCorridorRecord>(corridors.map((c) => [c.code, c]));

    // Compute strict main-road bus geometry & rate card snapshot for each drafted run before persisting
    const enrichedDrafts = await Promise.all(
      draftedRuns.map(async (draft) => {
        const orderedStops = draft.stopIds.map((id) => stopMap.get(id)).filter(Boolean) as ShuttleStopRecord[];
        const corr = corrMap.get(draft.corridorCode);
        const anchorWaypoints = corr ? parseJsonArray<[number, number]>(corr.anchor_waypoints_json, []) : [];
        const controlWaypoints = buildMainRoadControlWaypoints({ orderedStops, anchorWaypoints });
        const directStopWaypoints: Array<[number, number]> = orderedStops
          .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
          .map((s) => [Number(s.latitude), Number(s.longitude)]);
        const hubIndexes = orderedStops
          .map((s, idx) => (Number(s.is_hub) === 1 || s.code === 'SEIN_P' ? idx : -1))
          .filter((idx) => idx >= 0);
        const routed = await calculateMainRoadBusRoute(directStopWaypoints, draft.corridorCode, {
          hubIndexes,
          fallbackWaypoints: controlWaypoints,
        });
        const busObj = draft.busId ? busMapAll.get(Number(draft.busId)) : null;
        const rateRes = resolveRunRateFromCards({
          vendorId: busObj?.vendor_id ? Number(busObj.vendor_id) : null,
          corridorCode: draft.corridorCode,
          busCategory: busObj?.bus_category || (draft.seatCapacity <= 32 ? 'MEDIUM_BUS' : 'BIG_BUS'),
          departureTime: wave.departure_time,
          shiftCode: wave.shift_code,
          rateCards,
        });
        const savedBusDriverId =
          busObj && String(busObj.driver_assignment_mode || '').toUpperCase() !== 'POOL' && busObj.driver_user_id
            ? Number(busObj.driver_user_id)
            : null;
        const savedDriverMode: 'POOL' | 'SAVED' = savedBusDriverId ? 'SAVED' : 'POOL';
        return {
          ...draft,
          busCode: syncBusCodeCapacityLabel(draft.busCode, draft.seatCapacity),
          driverUserId: savedBusDriverId,
          driverAssignmentMode: savedDriverMode,
          geometry: routed.geometry,
          distanceKm: routed.distanceKm,
          durationMin: routed.durationMin,
          unitRateIdr: rateRes.unitRateIdr,
        };
      })
    );

    runInTransaction(db, () => {
      db.prepare(
        "UPDATE shuttle_orders SET assigned_run_id = NULL, status = 'ORDERED' WHERE wave_id = ? AND status NOT IN ('CANCELLED', 'WAITLISTED')"
      ).run(waveId);
      db.prepare('DELETE FROM shuttle_schedule_runs WHERE wave_id = ?').run(waveId);

      const insRun = db.prepare(
        `INSERT INTO shuttle_schedule_runs (
          wave_id, bus_id, bus_code, route_label, corridor_code, direction,
          seat_capacity, driver_user_id, driver_assignment_mode, stop_ids_json, geometry_json, distance_km, duration_min,
          is_extra_bus, unit_rate_idr, fm_run_status, status, trip_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'DRAFT', 'SCHEDULED')`
      );
      const assignOrder = db.prepare(
        `UPDATE shuttle_orders
         SET assigned_run_id = ?,
             status = CASE WHEN attendance_status = 'BOARDED' THEN 'BOARDED' ELSE 'ASSIGNED' END,
             waitlist_position = NULL,
             updated_at = datetime('now')
         WHERE id = ?`
      );

      for (const dr of enrichedDrafts) {
        const runRes = insRun.run(
          waveId,
          dr.busId,
          dr.busCode,
          dr.routeLabel,
          dr.corridorCode,
          dr.direction,
          dr.seatCapacity,
          dr.driverUserId,
          dr.driverAssignmentMode,
          JSON.stringify(dr.stopIds),
          JSON.stringify(dr.geometry),
          dr.distanceKm,
          dr.durationMin,
          dr.isExtraBus ? 1 : 0,
          dr.unitRateIdr
        );
        const runId = Number(runRes.lastInsertRowid);
        for (const oid of dr.orderIds) {
          assignOrder.run(runId, oid);
        }
      }

      db.prepare("UPDATE shuttle_waves SET status = 'DRAFTED', batch_approval_status = 'DRAFT' WHERE id = ?").run(waveId);
    });

    const runs = hydrateRunsForWave(db, waveId);
    const otherRunsOnDate = db
      .prepare(
        `SELECT r.wave_id, w2.departure_time, w2.direction, r.bus_id, r.bus_code, r.route_label, r.trip_status
         FROM shuttle_schedule_runs r
         JOIN shuttle_waves w2 ON w2.id = r.wave_id
         WHERE w2.service_date = ? AND r.wave_id != ? AND r.bus_id IS NOT NULL`
      )
      .all(String(wave.service_date), waveId) as Array<any>;
    const adjacentConflicts = detectAdjacentWaveBusConflicts({
      targetWaveId: waveId,
      targetDepartureTime: String(wave.departure_time),
      targetBusIds: runs.map((r: any) => Number(r.bus_id)).filter((id: number) => id > 0),
      otherWaveRuns: otherRunsOnDate,
    });
    const extraBusCount = runs.filter((r: any) => Number(r.is_extra_bus || 0) === 1 || !r.bus_id).length;

    recordAudit(db, req.user, 'SHUTTLE_WAVE_AUTODRAFTED', 'SHUTTLE_WAVE', waveId, null, {
      runCount: runs.length,
      extraBusCount,
      adjacentConflicts: adjacentConflicts.length,
    });
    liveEvents.emit('update', { type: 'SHUTTLE_WAVE_DRAFTED', waveId });
    res.json({ wave_id: waveId, runs, summaryCount: runs.length, extraBusCount, adjacentConflicts });
  });

  // 10. PIC Manual Overrides (edit bus, route title, stops, or reassign orders — blocks duplicate bus & protects locked runs)
  app.put('/api/shuttle/waves/:waveId/runs', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), async (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }

    const incomingRuns = Array.isArray(req.body?.runs) ? req.body.runs : [];

    // A2: Protect existing IN_PROGRESS / COMPLETED runs from being wiped or modified
    const lockedExisting = db
      .prepare("SELECT * FROM shuttle_schedule_runs WHERE wave_id = ? AND trip_status IN ('IN_PROGRESS', 'COMPLETED')")
      .all(waveId) as Array<any>;
    if (lockedExisting.length > 0) {
      const incomingIds = new Set(incomingRuns.map((r: any) => Number(r.id)).filter((n: number) => n > 0));
      for (const lr of lockedExisting) {
        if (!incomingIds.has(Number(lr.id))) {
          res.status(409).json({
            error: `Bus ${lr.bus_code} sudah ${lr.trip_status} dan terkunci sebagai bukti operasional/tagihan, tidak dapat dihapus.`,
          });
          return;
        }
      }
    }

    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    const rateCards = db.prepare('SELECT * FROM shuttle_rate_cards WHERE is_active = 1').all() as ShuttleRateCardLite[];
    const stopMap = new Map<number, ShuttleStopRecord>(stops.map((s) => [s.id, s]));
    const busMap = new Map<number, any>(buses.map((b: any) => [b.id, b]));
    const busByCode = new Map<string, any>(buses.map((b: any) => [b.bus_code.toUpperCase(), b]));
    const hubStop = stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P');

    // A4: Reject duplicate physical bus_id or duplicate flexible driver_user_id within the same departure wave
    const seenBusIds = new Set<number>();
    const seenDriverIds = new Set<number>();
    for (const item of incomingRuns) {
      const busObj =
        (item.bus_id ? busMap.get(Number(item.bus_id)) : undefined) ||
        (item.bus_code ? busByCode.get(String(item.bus_code).trim().toUpperCase()) : undefined);
      const bid = busObj ? Number(busObj.id) : item.bus_id ? Number(item.bus_id) : null;
      if (bid && bid > 0) {
        if (seenBusIds.has(bid)) {
          res.status(400).json({
            error: `Bus ${busObj?.bus_code || bid} ditugaskan ganda dalam gelombang keberangkatan yang sama. Pilih bus berbeda atau tandai Extra Bus.`,
            duplicateBusId: bid,
          });
          return;
        }
        seenBusIds.add(bid);
      }
      const isExplicitPool = String(item.driver_assignment_mode || '').toUpperCase() === 'POOL';
      const explicitDrvId = isExplicitPool
        ? null
        : item.run_driver_user_id !== undefined
        ? item.run_driver_user_id
          ? Number(item.run_driver_user_id)
          : null
        : item.driver_user_id !== undefined
        ? item.driver_user_id
          ? Number(item.driver_user_id)
          : null
        : null;
      const effDrvId = isExplicitPool
        ? null
        : explicitDrvId || (busObj && String(busObj.driver_assignment_mode || '').toUpperCase() !== 'POOL' && busObj.driver_user_id ? Number(busObj.driver_user_id) : null);
      if (effDrvId && effDrvId > 0) {
        if (seenDriverIds.has(effDrvId)) {
          res.status(400).json({
            error: 'Supir bus yang sama ditugaskan pada dua bus berbeda di jam keberangkatan yang sama. Pilih supir berbeda.',
            duplicateDriverId: effDrvId,
          });
          return;
        }
        seenDriverIds.add(effDrvId);
      }
    }

    const lockedIdSet = new Set<number>(lockedExisting.map((lr) => Number(lr.id)));
    const unlockedIncoming = incomingRuns.filter((item: any) => !lockedIdSet.has(Number(item.id)));

    const isFmOrAdmin = req.user!.role === 'ADM' || req.user!.role === 'FM';
    if (!isFmOrAdmin) {
      res.status(403).json({ error: 'Only Fleet Manager or Admin can arrange bus assignment, bus code, driver, or stops' });
      return;
    }

    const prepared = await Promise.all(
      unlockedIncoming.map(async (item: any) => {
        const busObj =
          (item.bus_id ? busMap.get(Number(item.bus_id)) : undefined) ||
          (item.bus_code ? busByCode.get(String(item.bus_code).trim().toUpperCase()) : undefined);
        const busId = busObj ? busObj.id : item.bus_id ? Number(item.bus_id) : null;
        const seatCap = Math.max(8, Math.min(80, Math.round(Number(item.seat_capacity || busObj?.seat_capacity || 45))));
        const customBusCode = item.bus_code !== undefined ? String(item.bus_code).trim() : '';
        const busCode = syncBusCodeCapacityLabel(customBusCode || String(busObj?.bus_code || 'EXTRA-BUS').trim(), seatCap);
        const isExplicitPool = String(item.driver_assignment_mode || '').toUpperCase() === 'POOL';
        const runDriverUserId = isExplicitPool
          ? null
          : item.run_driver_user_id !== undefined
          ? item.run_driver_user_id
            ? Number(item.run_driver_user_id)
            : null
          : item.driver_user_id !== undefined
          ? item.driver_user_id
            ? Number(item.driver_user_id)
            : null
          : busObj && String(busObj.driver_assignment_mode || '').toUpperCase() !== 'POOL' && busObj.driver_user_id
          ? Number(busObj.driver_user_id)
          : null;
        const driverAssignmentMode: 'POOL' | 'SAVED' = isExplicitPool || !runDriverUserId ? 'POOL' : 'SAVED';
        const saveAsBusDefault = Boolean(item.save_as_bus_default);
        const rawStopIds: number[] = Array.isArray(item.stop_ids) ? item.stop_ids.map(Number).filter(Boolean) : [];
        const nonHubStops = rawStopIds.map((id) => stopMap.get(id)).filter((s): s is ShuttleStopRecord => Boolean(s && !s.is_hub));
        const orderedStops = item.preserve_stop_order
          ? hubStop
            ? wave.direction === 'OUTBOUND'
              ? [hubStop, ...nonHubStops]
              : [...nonHubStops, hubStop]
            : nonHubStops
          : sortCorridorStopsForDirection(nonHubStops, hubStop, wave.direction);
        const corrCode = String(item.corridor_code || nonHubStops[0]?.corridor_code || busObj?.default_corridor_code || 'HUB');
        const corr = corridors.find((c) => c.code === corrCode);
        const anchorWaypoints = corr ? parseJsonArray<[number, number]>(corr.anchor_waypoints_json, []) : [];
        const controlWaypoints = buildMainRoadControlWaypoints({ orderedStops, anchorWaypoints });
        const directStopWaypoints: Array<[number, number]> = orderedStops
          .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
          .map((s) => [Number(s.latitude), Number(s.longitude)]);
        const hubIndexes = orderedStops
          .map((s, idx) => (Number(s.is_hub) === 1 || s.code === 'SEIN_P' ? idx : -1))
          .filter((idx) => idx >= 0);
        const routed =
          directStopWaypoints.length >= 2
            ? await calculateMainRoadBusRoute(directStopWaypoints, corrCode, {
                hubIndexes,
                fallbackWaypoints: controlWaypoints,
              })
            : { geometry: [], distanceKm: 0, durationMin: 0 };
        const rateRes = resolveRunRateFromCards({
          vendorId: busObj?.vendor_id ? Number(busObj.vendor_id) : null,
          corridorCode: corrCode,
          busCategory: seatCap <= 32 ? 'MEDIUM_BUS' : busObj?.bus_category || 'BIG_BUS',
          departureTime: wave.departure_time,
          shiftCode: wave.shift_code,
          rateCards,
        });

        return {
          id: item.id ? Number(item.id) : null,
          busId,
          busCode,
          routeLabel: String(item.route_label || busObj?.default_route_label || 'CUSTOM ROUTE').trim().toUpperCase(),
          corridorCode: corrCode,
          seatCapacity: seatCap,
          driverUserId: runDriverUserId,
          driverAssignmentMode,
          saveAsBusDefault,
          stopIds: orderedStops.map((s) => s.id),
          geometry: routed.geometry,
          distanceKm: routed.distanceKm,
          durationMin: routed.durationMin,
          isExtraBus: !busId || Boolean(item.is_extra_bus) ? 1 : 0,
          replacementPlate: item.replacement_plate ? String(item.replacement_plate).trim().toUpperCase() : null,
          replacementNote: item.replacement_note ? String(item.replacement_note).trim() : null,
          unitRateIdr: rateRes.unitRateIdr,
          orderIds: Array.isArray(item.order_ids) ? item.order_ids.map(Number).filter(Boolean) : [],
        };
      })
    );

    runInTransaction(db, () => {
      if (lockedExisting.length === 0) {
        db.prepare(
          "UPDATE shuttle_orders SET assigned_run_id = NULL, status = 'ORDERED' WHERE wave_id = ? AND status NOT IN ('CANCELLED', 'WAITLISTED')"
        ).run(waveId);
        db.prepare('DELETE FROM shuttle_schedule_runs WHERE wave_id = ?').run(waveId);
      } else {
        // Keep locked runs and their assigned orders intact; only replace SCHEDULED runs
        const unlockedRunIds = (
          db
            .prepare("SELECT id FROM shuttle_schedule_runs WHERE wave_id = ? AND trip_status = 'SCHEDULED'")
            .all(waveId) as Array<{ id: number }>
        ).map((x) => x.id);
        for (const urId of unlockedRunIds) {
          db.prepare(
            "UPDATE shuttle_orders SET assigned_run_id = NULL, status = 'ORDERED' WHERE assigned_run_id = ? AND status NOT IN ('CANCELLED', 'WAITLISTED')"
          ).run(urId);
          db.prepare('DELETE FROM shuttle_schedule_runs WHERE id = ?').run(urId);
        }
      }

      const insRun = db.prepare(
        `INSERT INTO shuttle_schedule_runs (
          wave_id, bus_id, bus_code, route_label, corridor_code, direction,
          seat_capacity, driver_user_id, driver_assignment_mode, stop_ids_json, geometry_json, distance_km, duration_min,
          is_extra_bus, replacement_plate, replacement_note, unit_rate_idr, fm_run_status, status, trip_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, 'SCHEDULED')`
      );
      const assignOrder = db.prepare(
        `UPDATE shuttle_orders
         SET assigned_run_id = ?,
             status = CASE WHEN attendance_status = 'BOARDED' THEN 'BOARDED' ELSE 'ASSIGNED' END,
             waitlist_position = NULL,
             updated_at = datetime('now')
         WHERE id = ? AND wave_id = ?`
      );

      for (const p of prepared) {
        const runStatus = wave.status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT';
        // Sync bus seat_capacity (so bus dropdown "(XXp)" always reflects Admin's Capacity input)
        if (p.busId) {
          db.prepare("UPDATE shuttle_buses SET seat_capacity = ?, updated_at = datetime('now') WHERE id = ?").run(p.seatCapacity, p.busId);
          if (p.saveAsBusDefault) {
            db.prepare("UPDATE users SET shuttle_bus_id = NULL WHERE shuttle_bus_id = ? AND driver_kind = 'SHUTTLE_BUS'").run(p.busId);
            if (p.driverUserId && p.driverAssignmentMode === 'SAVED') {
              db.prepare("UPDATE shuttle_buses SET driver_user_id = NULL, driver_assignment_mode = 'POOL' WHERE driver_user_id = ? AND id != ?").run(
                p.driverUserId,
                p.busId
              );
              db.prepare('UPDATE users SET shuttle_bus_id = ? WHERE id = ?').run(p.busId, p.driverUserId);
            }
            db.prepare(
              "UPDATE shuttle_buses SET driver_user_id = ?, driver_assignment_mode = ?, updated_at = datetime('now') WHERE id = ?"
            ).run(p.driverAssignmentMode === 'POOL' ? null : p.driverUserId, p.driverAssignmentMode, p.busId);
          }
        }
        const resRun = insRun.run(
          waveId,
          p.busId,
          p.busCode,
          p.routeLabel,
          p.corridorCode,
          wave.direction,
          p.seatCapacity,
          p.driverAssignmentMode === 'POOL' ? null : p.driverUserId,
          p.driverAssignmentMode,
          JSON.stringify(p.stopIds),
          JSON.stringify(p.geometry),
          p.distanceKm,
          p.durationMin,
          p.isExtraBus,
          p.replacementPlate,
          p.replacementNote,
          p.unitRateIdr,
          runStatus
        );
        const runId = Number(resRun.lastInsertRowid);
        for (const oid of p.orderIds) {
          assignOrder.run(runId, oid, waveId);
        }
      }

      if (wave.status === 'OPEN') {
        db.prepare("UPDATE shuttle_waves SET status = 'DRAFTED', batch_approval_status = 'DRAFT' WHERE id = ?").run(waveId);
      } else if (wave.batch_approval_status === 'REVISION_REQUESTED') {
        db.prepare("UPDATE shuttle_waves SET batch_approval_status = 'DRAFT' WHERE id = ?").run(waveId);
      }
    });

    const runs = hydrateRunsForWave(db, waveId);
    const otherRunsOnDate = db
      .prepare(
        `SELECT r.wave_id, w2.departure_time, w2.direction, r.bus_id, r.bus_code, r.route_label, r.trip_status
         FROM shuttle_schedule_runs r
         JOIN shuttle_waves w2 ON w2.id = r.wave_id
         WHERE w2.service_date = ? AND r.wave_id != ? AND r.bus_id IS NOT NULL`
      )
      .all(String(wave.service_date), waveId) as Array<any>;
    const adjacentConflicts = detectAdjacentWaveBusConflicts({
      targetWaveId: waveId,
      targetDepartureTime: String(wave.departure_time),
      targetBusIds: runs.map((r: any) => Number(r.bus_id)).filter((id: number) => id > 0),
      otherWaveRuns: otherRunsOnDate,
    });

    liveEvents.emit('update', { type: 'SHUTTLE_RUNS_UPDATED', waveId });
    res.json({ wave_id: waveId, runs, adjacentConflicts });
  });

  // AI Route Merging & Efficiency Insights for FM & PIC (Built-in Smart Optimizer + optional Gemini API enhancement)
  app.get('/api/shuttle/waves/:waveId/ai-merge-insights', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), async (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db
      .prepare(
        `SELECT w.*, u.nickname as ai_merge_decided_by_name
         FROM shuttle_waves w
         LEFT JOIN users u ON u.id = w.ai_merge_decided_by
         WHERE w.id = ?`
      )
      .get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }

    const runs = hydrateRunsForWave(db, waveId);
    const { stops } = loadShuttleCatalogRows(db);
    const activeOrders = db
      .prepare("SELECT id, assigned_run_id FROM shuttle_orders WHERE wave_id = ? AND status != 'CANCELLED'")
      .all(waveId) as Array<{ id: number; assigned_run_id: number | null }>;
    const ordersByRunId = new Map<number, number[]>();
    for (const o of activeOrders) {
      if (!o.assigned_run_id) continue;
      const rid = Number(o.assigned_run_id);
      const list = ordersByRunId.get(rid) || [];
      list.push(Number(o.id));
      ordersByRunId.set(rid, list);
    }

    const insight = analyzeWaveRouteMerging({
      waveId,
      direction: wave.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND',
      departureTime: String(wave.departure_time || ''),
      runs: runs.map((r: any) => ({
        id: Number(r.id),
        bus_id: r.bus_id ? Number(r.bus_id) : null,
        bus_code: String(r.bus_code || ''),
        route_label: String(r.route_label || ''),
        corridor_code: String(r.corridor_code || ''),
        seat_capacity: Number(r.seat_capacity || 45),
        passenger_count: Number(r.passenger_count || 0),
        trip_status: String(r.trip_status || 'SCHEDULED'),
        stop_ids: Array.isArray(r.stop_ids) ? r.stop_ids.map(Number) : [],
        order_ids: ordersByRunId.get(Number(r.id)) || [],
        estimated_rate_idr: Number(r.estimated_rate_idr || 0),
        driver_user_id: r.driver_user_id ? Number(r.driver_user_id) : null,
        driver_name: r.driver_name || null,
      })),
      stops,
      ordersByRunId,
    });

    // Optional live Gemini API narrative enhancement when GEMINI_API_KEY is set on cPanel (non-blocking 3s timeout)
    // Cached for 6 hours per SHA-256 wave+suggestions fingerprint so repeated refreshes waste ZERO LLM calls!
    const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
    if (geminiKey && insight.suggestions.length > 0 && req.query.skip_llm !== '1') {
      const promptFingerprint = crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            w: waveId,
            t: wave.departure_time,
            d: wave.direction,
            b: insight.baselineBusCount,
            o: insight.optimizedBusCount,
            s: insight.suggestions.map((s) => [s.sourceBusCodes, s.mergedRouteLabel, s.combinedPassengers, s.estimatedDetourKm]),
          })
        )
        .digest('hex');

      const cachedNar = geminiNarrativeCache.get(promptFingerprint);
      if (cachedNar && cachedNar.expiresAt > Date.now()) {
        insight.aiSummaryEn = cachedNar.en;
        insight.aiSummaryId = cachedNar.id;
        insight.engine = 'GEMINI_ENHANCED';
      } else {
        try {
          const compactPrompt = `You are a corporate Shuttle Bus Fleet Manager advisor. Given this wave (${wave.departure_time} WIB ${wave.direction}), baseline ${insight.baselineBusCount} buses (${insight.baselineLoadFactorPct}% load) can be merged into ${insight.optimizedBusCount} buses (${insight.optimizedLoadFactorPct}% load), saving Rp ${insight.potentialSavingsIdr.toLocaleString('id-ID')}. Suggestions: ${insight.suggestions
            .map((s) => `${s.sourceBusCodes[0]}+${s.sourceBusCodes[1]} -> ${s.mergedRouteLabel} (${s.combinedPassengers}/${s.targetSeatCapacity} pax, +${s.estimatedDetourKm}km/+${s.estimatedExtraMinutes}min)`)
            .join('; ')}. Return JSON ONLY: {"en":"1 concise executive sentence","id":"1 kalimat ringkas eksekutif dalam Bahasa Indonesia"}.`;
          const resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{ parts: [{ text: compactPrompt }] }],
                generationConfig: { temperature: 0.2, maxOutputTokens: 200 },
              }),
              signal: AbortSignal.timeout(3000),
            }
          );
          if (resp.ok) {
            const data = (await resp.json()) as any;
            const rawText = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
            const jsonMatch = rawText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              const parsed = JSON.parse(jsonMatch[0]);
              if (typeof parsed.en === 'string' && parsed.en.trim()) insight.aiSummaryEn = parsed.en.trim();
              if (typeof parsed.id === 'string' && parsed.id.trim()) insight.aiSummaryId = parsed.id.trim();
              insight.engine = 'GEMINI_ENHANCED';
              if (geminiNarrativeCache.size >= 150) {
                const firstKey = geminiNarrativeCache.keys().next().value;
                if (firstKey) geminiNarrativeCache.delete(firstKey);
              }
              geminiNarrativeCache.set(promptFingerprint, {
                expiresAt: Date.now() + 6 * 60 * 60_000,
                en: insight.aiSummaryEn,
                id: insight.aiSummaryId,
              });
            }
          }
        } catch {
          // Fallback seamlessly to SMART_LOCAL built-in optimizer
        }
      }
    }

    res.json({
      insight,
      waveDecision: {
        status: String(wave.ai_merge_decision || 'PENDING'),
        note: wave.ai_merge_decision_note || null,
        decided_by: wave.ai_merge_decided_by || null,
        decided_by_name: wave.ai_merge_decided_by_name || null,
        decided_at: wave.ai_merge_decided_at || null,
      },
    });
  });

  // FM / Admin PIC Decision: Accept AI Route Merge OR Keep Routes Separate (No Merge)
  app.post('/api/shuttle/waves/:waveId/ai-merge-decision', requireAuth, requireRoles(['ADM', 'FM']), async (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }

    const action = String(req.body?.action || '').trim().toUpperCase();
    const note = req.body?.note ? String(req.body.note).trim() : null;

    if (action !== 'ACCEPT_MERGE' && action !== 'KEEP_SEPARATE') {
      res.status(400).json({ error: 'action must be ACCEPT_MERGE or KEEP_SEPARATE' });
      return;
    }

    if (action === 'KEEP_SEPARATE') {
      db.prepare(
        `UPDATE shuttle_waves
         SET ai_merge_decision = 'KEPT_SEPARATE', ai_merge_decision_note = ?, ai_merge_decided_by = ?, ai_merge_decided_at = datetime('now')
         WHERE id = ?`
      ).run(note || 'PIC chose to keep bus routes separate without merging', req.user!.id, waveId);

      const updatedWave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId);
      const runs = hydrateRunsForWave(db, waveId);
      recordAudit(db, req.user, 'SHUTTLE_AI_MERGE_KEPT_SEPARATE', 'SHUTTLE_WAVE', waveId, null, { action, note });
      liveEvents.emit('update', { type: 'SHUTTLE_RUNS_UPDATED', waveId });
      res.json({ success: true, decision: 'KEPT_SEPARATE', wave: updatedWave, runs });
      return;
    }

    // ACCEPT_MERGE: merge the 2 specified runs cleanly into 1 combined bus run
    const sourceRunIds: number[] = Array.isArray(req.body?.source_run_ids)
      ? req.body.source_run_ids.map(Number).filter((n: number) => Number.isFinite(n) && n > 0)
      : [];
    if (sourceRunIds.length < 2) {
      res.status(400).json({ error: 'source_run_ids must contain 2 run IDs to merge' });
      return;
    }

    const runA = db
      .prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ? AND wave_id = ?')
      .get(sourceRunIds[0], waveId) as any;
    const runB = db
      .prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ? AND wave_id = ?')
      .get(sourceRunIds[1], waveId) as any;
    if (!runA || !runB || Number(runA.id) === Number(runB.id)) {
      res.status(404).json({ error: 'One or both shuttle runs to merge were not found on this wave' });
      return;
    }
    if (
      ['IN_PROGRESS', 'COMPLETED'].includes(String(runA.trip_status || '').toUpperCase()) ||
      ['IN_PROGRESS', 'COMPLETED'].includes(String(runB.trip_status || '').toUpperCase())
    ) {
      res.status(409).json({ error: 'Cannot merge a bus run that is already IN_PROGRESS or COMPLETED' });
      return;
    }

    const keepRun = Number(runA.seat_capacity || 45) >= Number(runB.seat_capacity || 45) ? runA : runB;
    const dropRun = keepRun.id === runA.id ? runB : runA;

    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    const rateCards = db.prepare('SELECT * FROM shuttle_rate_cards WHERE is_active = 1').all() as ShuttleRateCardLite[];
    const stopMap = new Map<number, ShuttleStopRecord>(stops.map((s) => [s.id, s]));
    const hubStop = stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P');

    const stopsA = parseJsonArray<number>(keepRun.stop_ids_json, []);
    const stopsB = parseJsonArray<number>(dropRun.stop_ids_json, []);
    const mergedNonHubStops = Array.from(new Set([...stopsA, ...stopsB].map(Number)))
      .map((id) => stopMap.get(id))
      .filter((s): s is ShuttleStopRecord => Boolean(s && !s.is_hub));
    const orderedStops = sortCorridorStopsForDirection(mergedNonHubStops, hubStop, wave.direction);

    const corrCode = String(keepRun.corridor_code || mergedNonHubStops[0]?.corridor_code || 'HUB');
    const corr = corridors.find((c) => c.code === corrCode);
    const anchorWaypoints = corr ? parseJsonArray<[number, number]>(corr.anchor_waypoints_json, []) : [];
    const controlWaypoints = buildMainRoadControlWaypoints({ orderedStops, anchorWaypoints });
    const directStopWaypoints: Array<[number, number]> = orderedStops
      .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
      .map((s) => [Number(s.latitude), Number(s.longitude)]);
    const hubIndexes = orderedStops
      .map((s, idx) => (Number(s.is_hub) === 1 || s.code === 'SEIN_P' ? idx : -1))
      .filter((idx) => idx >= 0);
    const routed =
      directStopWaypoints.length >= 2
        ? await calculateMainRoadBusRoute(directStopWaypoints, corrCode, {
            hubIndexes,
            fallbackWaypoints: controlWaypoints,
          })
        : { geometry: [], distanceKm: 0, durationMin: 0 };

    const mergedRouteLabel = String(
      req.body?.merged_route_label ||
        (String(keepRun.route_label).toUpperCase() === String(dropRun.route_label).toUpperCase()
          ? keepRun.route_label
          : `${keepRun.route_label} + ${dropRun.route_label}`.slice(0, 64))
    )
      .trim()
      .toUpperCase();
    const mergedBusCode = String(req.body?.merged_bus_code || keepRun.bus_code).trim();
    const busObj = (keepRun.bus_id ? buses.find((b: any) => Number(b.id) === Number(keepRun.bus_id)) : null) as any;
    const seatCap = Math.max(8, Math.min(80, Math.round(Number(keepRun.seat_capacity || busObj?.seat_capacity || 45))));
    const rateRes = resolveRunRateFromCards({
      vendorId: busObj?.vendor_id ? Number(busObj.vendor_id) : null,
      corridorCode: corrCode,
      busCategory: seatCap <= 32 ? 'MEDIUM_BUS' : busObj?.bus_category || 'BIG_BUS',
      departureTime: wave.departure_time,
      shiftCode: wave.shift_code,
      rateCards,
    });

    runInTransaction(db, () => {
      db.prepare(
        `UPDATE shuttle_schedule_runs
         SET bus_code = ?, route_label = ?, stop_ids_json = ?, geometry_json = ?,
             distance_km = ?, duration_min = ?, unit_rate_idr = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        mergedBusCode,
        mergedRouteLabel,
        JSON.stringify(orderedStops.map((s) => s.id)),
        JSON.stringify(routed.geometry),
        routed.distanceKm,
        routed.durationMin,
        rateRes.unitRateIdr,
        keepRun.id
      );

      // Reassign all orders from dropped run into kept merged run
      db.prepare("UPDATE shuttle_orders SET assigned_run_id = ?, updated_at = datetime('now') WHERE assigned_run_id = ? AND wave_id = ?").run(
        keepRun.id,
        dropRun.id,
        waveId
      );
      db.prepare('DELETE FROM shuttle_schedule_runs WHERE id = ?').run(dropRun.id);

      db.prepare(
        `UPDATE shuttle_waves
         SET ai_merge_decision = 'ACCEPTED_MERGE', ai_merge_decision_note = ?, ai_merge_decided_by = ?, ai_merge_decided_at = datetime('now')
         WHERE id = ?`
      ).run(note || `Merged ${keepRun.bus_code} + ${dropRun.bus_code} -> ${mergedBusCode} (${mergedRouteLabel})`, req.user!.id, waveId);
    });

    const updatedWave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId);
    const runs = hydrateRunsForWave(db, waveId);
    recordAudit(db, req.user, 'SHUTTLE_AI_MERGE_ACCEPTED', 'SHUTTLE_WAVE', waveId, { runA: keepRun.bus_code, runB: dropRun.bus_code }, { mergedBusCode, mergedRouteLabel });
    liveEvents.emit('update', { type: 'SHUTTLE_RUNS_UPDATED', waveId });
    res.json({ success: true, decision: 'ACCEPTED_MERGE', mergedRunId: keepRun.id, wave: updatedWave, runs });
  });

  // Direct Quick-Update for FM & Admin: edit per-run seat_capacity & flexible driver_user_id placement without rebuilding the wave
  app.patch('/api/shuttle/runs/:runId', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const runId = Number(req.params.runId);
    const existing = db
      .prepare(
        `SELECT r.*, w.service_date, w.departure_time
         FROM shuttle_schedule_runs r
         JOIN shuttle_waves w ON w.id = r.wave_id
         WHERE r.id = ?`
      )
      .get(runId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle run not found' });
      return;
    }

    const b = req.body ?? {};
    const nextCap =
      b.seat_capacity !== undefined
        ? Math.max(8, Math.min(80, Math.round(Number(b.seat_capacity))))
        : Number(existing.seat_capacity || 45);
    const rawBusCode = b.bus_code !== undefined && String(b.bus_code).trim() ? String(b.bus_code).trim() : existing.bus_code;
    const nextBusCode = syncBusCodeCapacityLabel(rawBusCode, nextCap);
    const nextRouteLabel = b.route_label !== undefined ? String(b.route_label).trim().toUpperCase() : existing.route_label;

    const requestedPool = String(b.driver_assignment_mode || '').toUpperCase() === 'POOL';
    const nextDriverId = requestedPool
      ? null
      : b.driver_user_id !== undefined
      ? b.driver_user_id
        ? Number(b.driver_user_id)
        : null
      : existing.driver_user_id ?? null;
    const nextDriverMode: 'POOL' | 'SAVED' = requestedPool || !nextDriverId ? 'POOL' : 'SAVED';
    const driverConfigSubmitted = b.driver_user_id !== undefined || b.driver_assignment_mode !== undefined;
    const saveAsBusDefault = b.save_as_bus_default !== undefined ? Boolean(b.save_as_bus_default) : driverConfigSubmitted;

    if (nextDriverId) {
      const drv = db
        .prepare("SELECT id, nickname FROM users WHERE id = ? AND role = 'DRV' AND COALESCE(driver_kind, 'COMPANY_CAR') = 'SHUTTLE_BUS' AND is_active = 1")
        .get(nextDriverId) as { id: number; nickname: string } | undefined;
      if (!drv) {
        res.status(400).json({ error: 'Selected driver is not an active Shuttle Bus driver account' });
        return;
      }
      // Prevent assigning same driver to two runs on the same wave
      const dupDrv = db
        .prepare(
          `SELECT r.id, r.bus_code FROM shuttle_schedule_runs r
           LEFT JOIN shuttle_buses sb ON sb.id = r.bus_id
           WHERE r.wave_id = ? AND r.id != ?
             AND (CASE WHEN r.driver_assignment_mode = 'POOL' AND r.driver_user_id IS NULL THEN NULL ELSE COALESCE(r.driver_user_id, sb.driver_user_id) END) = ?`
        )
        .get(existing.wave_id, runId, nextDriverId) as { id: number; bus_code: string } | undefined;
      if (dupDrv) {
        res.status(409).json({
          error: `Supir ${drv.nickname} sudah ditugaskan pada bus ${dupDrv.bus_code} di gelombang ini.`,
        });
        return;
      }
    }

    runInTransaction(db, () => {
      db.prepare(
        `UPDATE shuttle_schedule_runs
         SET bus_code = ?, seat_capacity = ?, route_label = ?, driver_user_id = ?, driver_assignment_mode = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextBusCode, nextCap, nextRouteLabel, nextDriverMode === 'POOL' ? null : nextDriverId, nextDriverMode, runId);

      // Sync seat_capacity (and bus_code suffix) back to shuttle_buses so "(XXp)" always matches Admin's Capacity input
      if (existing.bus_id) {
        const busRow = db.prepare('SELECT id, bus_code FROM shuttle_buses WHERE id = ?').get(Number(existing.bus_id)) as
          | { id: number; bus_code: string }
          | undefined;
        if (busRow) {
          const syncedMasterCode = syncBusCodeCapacityLabel(busRow.bus_code, nextCap);
          db.prepare("UPDATE shuttle_buses SET seat_capacity = ?, bus_code = ?, updated_at = datetime('now') WHERE id = ?").run(
            nextCap,
            syncedMasterCode,
            busRow.id
          );
          if (saveAsBusDefault && driverConfigSubmitted) {
            db.prepare("UPDATE users SET shuttle_bus_id = NULL WHERE shuttle_bus_id = ? AND driver_kind = 'SHUTTLE_BUS'").run(busRow.id);
            if (nextDriverId && nextDriverMode === 'SAVED') {
              db.prepare("UPDATE shuttle_buses SET driver_user_id = NULL, driver_assignment_mode = 'POOL' WHERE driver_user_id = ? AND id != ?").run(
                nextDriverId,
                busRow.id
              );
              db.prepare('UPDATE users SET shuttle_bus_id = ? WHERE id = ?').run(busRow.id, nextDriverId);
            }
            db.prepare(
              "UPDATE shuttle_buses SET driver_user_id = ?, driver_assignment_mode = ?, updated_at = datetime('now') WHERE id = ?"
            ).run(nextDriverMode === 'POOL' ? null : nextDriverId, nextDriverMode, busRow.id);
          }
        }
      }
    });

    // If run is already published and a flexible driver was newly assigned, notify them immediately
    if (existing.status === 'PUBLISHED' && nextDriverId && Number(nextDriverId) !== Number(existing.driver_user_id || 0)) {
      sendUserNotification(db, {
        userId: nextDriverId,
        triggerType: 'DISPATCH_ORDER',
        title: `Penempatan Fleksibel Bus ${nextBusCode} • ${existing.departure_time} WIB`,
        body: `Anda ditugaskan mengemudikan Bus ${nextBusCode} (${nextRouteLabel}, ${nextCap} kursi) pada ${existing.service_date} ${existing.departure_time} WIB.`,
        relatedEntityType: 'SHUTTLE_RUN',
        relatedEntityId: runId,
      });
    }

    const hydrated = hydrateRunsForWave(db, Number(existing.wave_id)).find((r: any) => Number(r.id) === runId);
    recordAudit(db, req.user, 'SHUTTLE_RUN_UPDATED', 'SHUTTLE_RUN', runId, existing, hydrated);
    liveEvents.emit('update', { type: 'SHUTTLE_RUN_UPDATED', runId, waveId: existing.wave_id });
    res.json({ run: hydrated });
  });

  // B3: Temporary Substitute / Replacement Bus Plate Logging on a specific Run
  app.patch('/api/shuttle/runs/:runId/replacement-bus', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const runId = Number(req.params.runId);
    const existing = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ?').get(runId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle run not found' });
      return;
    }
    const plate = req.body?.replacement_plate ? String(req.body.replacement_plate).trim().toUpperCase() : null;
    const note = req.body?.replacement_note ? String(req.body.replacement_note).trim() : null;
    db.prepare("UPDATE shuttle_schedule_runs SET replacement_plate = ?, replacement_note = ?, updated_at = datetime('now') WHERE id = ?").run(
      plate,
      note,
      runId
    );
    const updated = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ?').get(runId);
    recordAudit(db, req.user, 'SHUTTLE_RUN_REPLACEMENT_BUS', 'SHUTTLE_RUN', runId, existing, updated);
    liveEvents.emit('update', { type: 'SHUTTLE_RUN_UPDATED', runId });
    res.json({ run: updated });
  });

  // =========================================================================
  // 10b. FLEET MANAGER BATCH ROUTE & BUS APPROVAL WORKFLOW (Decision #4)
  //      PIC drafts route/bus batch -> submits to Fleet Manager so FM knows
  //      exact routes & buses required -> FM approves batch (or requests revision)
  // =========================================================================
  app.get('/api/shuttle/batch-approvals', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const statusFilter = req.query.status ? String(req.query.status).trim().toUpperCase() : null;
    const waves = statusFilter
      ? (db
          .prepare(
            `SELECT w.*, u1.nickname as submitted_by_name, u2.nickname as approved_by_name
             FROM shuttle_waves w
             LEFT JOIN users u1 ON u1.id = w.batch_submitted_by
             LEFT JOIN users u2 ON u2.id = w.batch_approved_by
             WHERE w.batch_approval_status = ?
             ORDER BY w.service_date DESC, w.departure_time ASC
             LIMIT 50`
          )
          .all(statusFilter) as Array<any>)
      : (db
          .prepare(
            `SELECT w.*, u1.nickname as submitted_by_name, u2.nickname as approved_by_name
             FROM shuttle_waves w
             LEFT JOIN users u1 ON u1.id = w.batch_submitted_by
             LEFT JOIN users u2 ON u2.id = w.batch_approved_by
             WHERE w.batch_approval_status IN ('PENDING_FM_APPROVAL', 'FM_APPROVED', 'REVISION_REQUESTED')
                OR EXISTS (SELECT 1 FROM shuttle_schedule_runs r WHERE r.wave_id = w.id)
             ORDER BY CASE WHEN w.batch_approval_status = 'PENDING_FM_APPROVAL' THEN 0 ELSE 1 END,
                      w.service_date DESC, w.departure_time ASC
             LIMIT 50`
          )
          .all() as Array<any>);

    const runsByWave = hydrateRunsForWaves(db, waves.map((w) => Number(w.id)));
    const batches = waves.map((w) => {
      const runs = runsByWave.get(Number(w.id)) || [];
      const totalPax = runs.reduce((a, r) => a + Number(r.passenger_count || 0), 0);
      const totalCap = runs.reduce((a, r) => a + Number(r.seat_capacity || 45), 0);
      const estCostIdr = runs.reduce((a, r) => a + Number(r.estimated_rate_idr || 0), 0);
      return {
        ...w,
        runs,
        bus_count: runs.length,
        total_passengers: totalPax,
        total_capacity: totalCap,
        load_factor_pct: totalCap > 0 ? Math.round((totalPax / totalCap) * 100) : 0,
        estimated_batch_cost_idr: estCostIdr,
      };
    });

    res.json({
      pendingCount: batches.filter((b) => b.batch_approval_status === 'PENDING_FM_APPROVAL').length,
      batches,
    });
  });

  app.post('/api/shuttle/waves/:waveId/submit-batch', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }
    const runs = hydrateRunsForWave(db, waveId);
    if (runs.length === 0) {
      res.status(400).json({ error: 'Tidak ada bus/rute yang di-draft pada gelombang ini untuk diajukan ke Fleet Manager.' });
      return;
    }

    const note = req.body?.note ? String(req.body.note).trim() : null;
    runInTransaction(db, () => {
      db.prepare(
        `UPDATE shuttle_waves
         SET batch_approval_status = 'PENDING_FM_APPROVAL',
             batch_submitted_by = ?,
             batch_submitted_at = datetime('now'),
             batch_approval_note = COALESCE(?, batch_approval_note)
         WHERE id = ?`
      ).run(req.user!.id, note, waveId);
      db.prepare("UPDATE shuttle_schedule_runs SET fm_run_status = 'PENDING', updated_at = datetime('now') WHERE wave_id = ?").run(waveId);
    });

    // Notify all active Fleet Managers (FM) with the exact list of required buses & routes
    const fmUsers = db.prepare("SELECT id FROM users WHERE role = 'FM' AND is_active = 1").all() as Array<{ id: number }>;
    const routeSummary = runs.map((r: any) => `${r.bus_code} (${r.route_label}: ${r.passenger_count || 0}/${r.seat_capacity} pax)`).join('; ');
    for (const fm of fmUsers) {
      sendUserNotification(db, {
        userId: Number(fm.id),
        triggerType: 'SHUTTLE_BATCH_APPROVAL_REQUIRED',
        title: `Approval Batch Bus Diperlukan: ${wave.service_date} ${wave.departure_time} WIB (${runs.length} Bus)`,
        body: `PIC mengajukan ${runs.length} bus untuk review Fleet Manager: ${routeSummary.slice(0, 320)}`,
        relatedEntityType: 'SHUTTLE_WAVE',
        relatedEntityId: waveId,
      });
    }

    const updated = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId);
    recordAudit(db, req.user, 'SHUTTLE_BATCH_SUBMITTED_FOR_FM', 'SHUTTLE_WAVE', waveId, null, {
      busCount: runs.length,
      notifiedFleetManagers: fmUsers.length,
    });
    liveEvents.emit('update', { type: 'SHUTTLE_BATCH_SUBMITTED', waveId });
    res.json({ wave: updated, runs, notifiedFleetManagers: fmUsers.length });
  });

  app.post('/api/shuttle/waves/:waveId/fm-review', requireAuth, requireRoles(['FM', 'ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }
    const decision = String(req.body?.decision || 'APPROVE').toUpperCase();
    const note = req.body?.note ? String(req.body.note).trim() : null;
    const runDecisions: Array<{ run_id: number; fm_run_status: string }> = Array.isArray(req.body?.run_decisions) ? req.body.run_decisions : [];

    if (!['APPROVE', 'REVISION'].includes(decision)) {
      res.status(400).json({ error: 'decision must be APPROVE or REVISION' });
      return;
    }

    const nextStatus = decision === 'APPROVE' ? 'FM_APPROVED' : 'REVISION_REQUESTED';
    runInTransaction(db, () => {
      db.prepare(
        `UPDATE shuttle_waves
         SET batch_approval_status = ?,
             batch_approved_by = ?,
             batch_approved_at = datetime('now'),
             batch_approval_note = ?
         WHERE id = ?`
      ).run(nextStatus, req.user!.id, note, waveId);

      if (runDecisions.length > 0) {
        const updRun = db.prepare("UPDATE shuttle_schedule_runs SET fm_run_status = ?, updated_at = datetime('now') WHERE id = ? AND wave_id = ?");
        for (const rd of runDecisions) {
          const st = String(rd.fm_run_status || 'APPROVED').toUpperCase();
          if (['APPROVED', 'REJECTED', 'PENDING'].includes(st)) {
            updRun.run(st, Number(rd.run_id), waveId);
          }
        }
      } else {
        db.prepare("UPDATE shuttle_schedule_runs SET fm_run_status = ?, updated_at = datetime('now') WHERE wave_id = ?").run(
          decision === 'APPROVE' ? 'APPROVED' : 'PENDING',
          waveId
        );
      }
    });

    if (wave.batch_submitted_by && Number(wave.batch_submitted_by) !== req.user!.id) {
      sendUserNotification(db, {
        userId: Number(wave.batch_submitted_by),
        triggerType: decision === 'APPROVE' ? 'SHUTTLE_BATCH_APPROVED' : 'SHUTTLE_BATCH_REVISION',
        title:
          decision === 'APPROVE'
            ? `Batch Bus Disetujui FM: ${wave.service_date} ${wave.departure_time} WIB`
            : `Revisi Batch Bus Diminta FM: ${wave.service_date} ${wave.departure_time} WIB`,
        body:
          note ||
          (decision === 'APPROVE'
            ? 'Fleet Manager menyetujui daftar rute dan bus pada batch ini. Siap dipublikasikan.'
            : 'Fleet Manager meminta penyesuaian rute/armada pada batch ini.'),
        relatedEntityType: 'SHUTTLE_WAVE',
        relatedEntityId: waveId,
      });
    }

    recordAudit(
      db,
      req.user,
      decision === 'APPROVE' ? 'SHUTTLE_BATCH_FM_APPROVED' : 'SHUTTLE_BATCH_FM_REVISION',
      'SHUTTLE_WAVE',
      waveId,
      { batch_approval_status: wave.batch_approval_status },
      { batch_approval_status: nextStatus, note }
    );
    liveEvents.emit('update', { type: 'SHUTTLE_BATCH_REVIEWED', waveId, decision });

    const updatedWave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId);
    res.json({ wave: updatedWave, runs: hydrateRunsForWave(db, waveId) });
  });

  // 11. 1-Click Publish Schedule (requires FM Batch Approval for non-FM/ADM; FM/ADM auto-approves on publish)
  app.post('/api/shuttle/waves/:waveId/publish', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }

    const isFmOrAdmin = req.user!.role === 'FM' || req.user!.role === 'ADM';
    if (!isFmOrAdmin && String(wave.batch_approval_status || 'DRAFT') !== 'FM_APPROVED') {
      res.status(409).json({
        error: 'Batch rute & bus ini belum disetujui Fleet Manager. Klik "Ajukan Approval FM" terlebih dahulu.',
        requiresFmBatchApproval: true,
      });
      return;
    }

    const runs = hydrateRunsForWave(db, waveId);
    runInTransaction(db, () => {
      if (isFmOrAdmin && String(wave.batch_approval_status || 'DRAFT') !== 'FM_APPROVED') {
        db.prepare(
          `UPDATE shuttle_waves
           SET batch_approval_status = 'FM_APPROVED', batch_approved_by = ?, batch_approved_at = datetime('now')
           WHERE id = ?`
        ).run(req.user!.id, waveId);
        db.prepare("UPDATE shuttle_schedule_runs SET fm_run_status = 'APPROVED' WHERE wave_id = ? AND fm_run_status = 'PENDING'").run(waveId);
      }
      db.prepare("UPDATE shuttle_schedule_runs SET status = 'PUBLISHED', updated_at = datetime('now') WHERE wave_id = ? AND fm_run_status != 'REJECTED'").run(
        waveId
      );
      db.prepare("UPDATE shuttle_waves SET status = 'PUBLISHED', published_at = datetime('now'), published_by = ? WHERE id = ?").run(
        req.user!.id,
        waveId
      );
    });

    // Notify booked employees with their assigned NO BUS & Route
    const assignedOrders = db
      .prepare(
        `SELECT o.id, o.user_id, o.ticket_code, ps.name as pickup_name, ds.name as dropoff_name,
                r.bus_code, r.route_label
         FROM shuttle_orders o
         JOIN shuttle_stops ps ON ps.id = o.pickup_stop_id
         JOIN shuttle_stops ds ON ds.id = o.dropoff_stop_id
         LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
         WHERE o.wave_id = ? AND o.status != 'CANCELLED'`
      )
      .all(waveId) as Array<any>;

    const notifiedDrivers = new Set<number>();
    for (const o of assignedOrders) {
      const busText = o.bus_code ? `Bus ${o.bus_code} (${o.route_label})` : 'Shuttle Bus';
      sendUserNotification(db, {
        userId: Number(o.user_id),
        triggerType: 'SHUTTLE_SCHEDULE_PUBLISHED',
        title: `Shuttle Bus Confirmed: ${o.bus_code || 'Assigned'} • ${wave.departure_time} WIB`,
        body: `You are assigned to ${busText} on ${wave.service_date} (${o.pickup_name} -> ${o.dropoff_name})${o.ticket_code ? ` • Ticket: ${o.ticket_code}` : ''}.`,
        relatedEntityType: 'SHUTTLE_WAVE',
        relatedEntityId: waveId,
      });
    }

    // Notify each assigned Bus Driver (triggers Android dispatch alarm/notification)
    for (const r of runs) {
      if (r.driver_user_id && !notifiedDrivers.has(Number(r.driver_user_id))) {
        notifiedDrivers.add(Number(r.driver_user_id));
        sendUserNotification(db, {
          userId: Number(r.driver_user_id),
          triggerType: 'DISPATCH_ORDER',
          title: `Shuttle Dispatch: Bus ${r.bus_code} • ${wave.departure_time} WIB`,
          body: `Route ${r.route_label} (${r.passenger_count || 0} passengers) on ${wave.service_date} ${wave.departure_time} WIB.`,
          relatedEntityType: 'SHUTTLE_RUN',
          relatedEntityId: Number(r.id),
        });
      }
    }

    recordAudit(db, req.user, 'SHUTTLE_WAVE_PUBLISHED', 'SHUTTLE_WAVE', waveId, null, {
      runCount: runs.length,
      notifiedPassengers: assignedOrders.length,
      notifiedDrivers: notifiedDrivers.size,
    });
    liveEvents.emit('update', { type: 'SHUTTLE_WAVE_PUBLISHED', waveId });

    res.json({
      success: true,
      wave_id: waveId,
      runs: hydrateRunsForWave(db, waveId),
      notifiedPassengers: assignedOrders.length,
      notifiedDrivers: notifiedDrivers.size,
    });
  });

  const haversineKmLocal = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };

  const isFlexiblePoolShuttleDriver = (db: AppDatabase, user: Express.Request['user']): boolean => {
    if (!user || user.role !== 'DRV') return false;
    if (user.driver_kind && user.driver_kind !== 'SHUTTLE_BUS') return false;
    if (user.shuttle_bus_id) return false;
    const owned = db
      .prepare("SELECT id FROM shuttle_buses WHERE driver_user_id = ? AND COALESCE(driver_assignment_mode, 'SAVED') != 'POOL' LIMIT 1")
      .get(user.id);
    return !owned;
  };

  const canDriverOperateShuttleRun = (db: AppDatabase, user: Express.Request['user'], run: any): boolean => {
    if (!user) return false;
    if (user.role === 'ADM' || user.role === 'FM') return true;
    if (user.role !== 'DRV') return false;
    if (user.driver_kind && user.driver_kind !== 'SHUTTLE_BUS') return false;
    // Explicit run driver assignment takes precedence
    if (run.driver_user_id != null) {
      return Number(run.driver_user_id) === Number(user.id);
    }
    const runMode = String(run.driver_assignment_mode || '').toUpperCase();
    // Explicit POOL run (open to any Flexible Pool shuttle driver)
    if (runMode === 'POOL') {
      if (isFlexiblePoolShuttleDriver(db, user)) return true;
    }
    // Check driver's currently selected active bus OR saved default bus assignment
    if (runMode !== 'POOL' && user.shuttle_bus_id && Number(run.bus_id) === Number(user.shuttle_bus_id)) {
      return true;
    }
    if (run.bus_id) {
      const bus = db
        .prepare('SELECT driver_user_id, driver_assignment_mode FROM shuttle_buses WHERE id = ?')
        .get(run.bus_id) as { driver_user_id: number | null; driver_assignment_mode?: string | null } | undefined;
      if (runMode !== 'POOL' && bus?.driver_user_id && Number(bus.driver_user_id) === Number(user.id)) {
        return true;
      }
      if ((!bus?.driver_user_id || String(bus.driver_assignment_mode || '').toUpperCase() === 'POOL') && isFlexiblePoolShuttleDriver(db, user)) {
        return true;
      }
    }
    return false;
  };

  // 12. Dedicated Bus Driver Endpoints (Flexible Bus Placement, My Assigned Runs, Live GPS Status, Start/Reach-Stop/Complete)
  app.get('/api/shuttle/driver/my-runs', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    if (user.role === 'DRV' && user.driver_kind && user.driver_kind !== 'SHUTTLE_BUS') {
      res.status(403).json({ error: 'Shuttle bus driver endpoints require a SHUTTLE_BUS driver account.' });
      return;
    }
    const explicitBusId = req.query.bus_id ? Number(req.query.bus_id) : null;
    const serviceDate = req.query.service_date ? String(req.query.service_date).trim() : null;

    const availableBuses = db
      .prepare(
        `SELECT id, bus_code, vendor_name, bus_category, seat_capacity, registration_plate, replacement_plate,
                default_route_label, default_corridor_code, driver_user_id, driver_assignment_mode, is_online, last_lat, last_lon, last_gps_at
         FROM shuttle_buses
         WHERE is_active = 1
         ORDER BY id ASC`
      )
      .all() as Array<ShuttleBusRecord & { replacement_plate?: string | null }>;

    const busIdsOwnedByDriver = new Set<number>();
    if (user.shuttle_bus_id) {
      busIdsOwnedByDriver.add(Number(user.shuttle_bus_id));
    }
    for (const b of availableBuses) {
      if (b.driver_user_id && Number(b.driver_user_id) === Number(user.id) && String(b.driver_assignment_mode || 'SAVED').toUpperCase() !== 'POOL') {
        busIdsOwnedByDriver.add(Number(b.id));
      }
    }
    const isPoolDriver = user.role === 'DRV' && busIdsOwnedByDriver.size === 0;

    if (explicitBusId && user.role === 'DRV') {
      const hasAssignedRunOnBus = Boolean(
        db
          .prepare("SELECT 1 FROM shuttle_schedule_runs WHERE bus_id = ? AND driver_user_id = ? AND status = 'PUBLISHED' LIMIT 1")
          .get(explicitBusId, user.id)
      );
      const isOpenPoolBus =
        isPoolDriver &&
        Boolean(
          db
            .prepare("SELECT 1 FROM shuttle_buses WHERE id = ? AND (driver_user_id IS NULL OR driver_assignment_mode = 'POOL') LIMIT 1")
            .get(explicitBusId)
        );
      if (!busIdsOwnedByDriver.has(explicitBusId) && !hasAssignedRunOnBus && !isOpenPoolBus) {
        res.status(403).json({ error: 'You are not authorized to access passenger manifests for another shuttle bus.' });
        return;
      }
    }

    // Driver's default / currently selected bus (optional for Flexible Pool Drivers)
    const linkedBus = explicitBusId
      ? (db.prepare('SELECT * FROM shuttle_buses WHERE id = ?').get(explicitBusId) as ShuttleBusRecord | undefined)
      : user.shuttle_bus_id
      ? (db.prepare('SELECT * FROM shuttle_buses WHERE id = ?').get(Number(user.shuttle_bus_id)) as ShuttleBusRecord | undefined)
      : (db.prepare('SELECT * FROM shuttle_buses WHERE driver_user_id = ? LIMIT 1').get(user.id) as ShuttleBusRecord | undefined);
    if (linkedBus?.id && (user.role !== 'DRV' || !explicitBusId)) {
      busIdsOwnedByDriver.add(Number(linkedBus.id));
    }

    const { stops } = loadShuttleCatalogRows(db);
    const stopById = new Map<number, ShuttleStopRecord>(stops.map((s) => [s.id, s]));

    let runRows: Array<any> = [];
    if (explicitBusId) {
      runRows = serviceDate
        ? (db
            .prepare(
              `SELECT r.*, w.service_date, w.departure_time, w.title as wave_title, w.shift_code,
                      sb.vendor_name, sb.bus_category, sb.registration_plate, sb.replacement_plate as bus_replacement_plate,
                      sb.driver_assignment_mode as bus_driver_assignment_mode,
                      sb.is_online as bus_is_online, sb.last_lat as bus_last_lat, sb.last_lon as bus_last_lon, sb.last_gps_at as bus_last_gps_at
               FROM shuttle_schedule_runs r
               JOIN shuttle_waves w ON w.id = r.wave_id
               LEFT JOIN shuttle_buses sb ON sb.id = r.bus_id
               WHERE r.bus_id = ? AND w.service_date = ? AND r.status = 'PUBLISHED'
               ORDER BY w.departure_time ASC, r.id ASC`
            )
            .all(explicitBusId, serviceDate) as Array<any>)
        : (db
            .prepare(
              `SELECT r.*, w.service_date, w.departure_time, w.title as wave_title, w.shift_code,
                      sb.vendor_name, sb.bus_category, sb.registration_plate, sb.replacement_plate as bus_replacement_plate,
                      sb.driver_assignment_mode as bus_driver_assignment_mode,
                      sb.is_online as bus_is_online, sb.last_lat as bus_last_lat, sb.last_lon as bus_last_lon, sb.last_gps_at as bus_last_gps_at
               FROM shuttle_schedule_runs r
               JOIN shuttle_waves w ON w.id = r.wave_id
               LEFT JOIN shuttle_buses sb ON sb.id = r.bus_id
               WHERE r.bus_id = ? AND r.status = 'PUBLISHED'
               ORDER BY CASE WHEN r.trip_status = 'IN_PROGRESS' THEN 0 WHEN r.trip_status = 'SCHEDULED' THEN 1 ELSE 2 END,
                        w.service_date DESC, w.departure_time ASC, r.id ASC
               LIMIT 25`
            )
            .all(explicitBusId) as Array<any>);
    } else {
      // Flexible driver placement:
      // - Fixed bus driver sees runs explicitly assigned to them OR runs on their linked bus (not overridden to POOL or another driver).
      // - Flexible Pool driver sees runs explicitly assigned to them PLUS open Driver Pool runs (driver_user_id IS NULL and mode='POOL').
      const busIdList = Array.from(busIdsOwnedByDriver);
      const busClause =
        busIdList.length > 0
          ? `(r.driver_user_id = ? OR (r.driver_user_id IS NULL AND COALESCE(r.driver_assignment_mode, 'SAVED') != 'POOL' AND r.bus_id IN (${busIdList
              .map(() => '?')
              .join(',')})))`
          : `(r.driver_user_id = ? OR (r.driver_user_id IS NULL AND (r.driver_assignment_mode = 'POOL' OR (sb.driver_user_id IS NULL AND COALESCE(sb.driver_assignment_mode, 'POOL') = 'POOL'))))`;
      const baseParams: any[] = [user.id, ...busIdList];

      runRows = serviceDate
        ? (db
            .prepare(
              `SELECT r.*, w.service_date, w.departure_time, w.title as wave_title, w.shift_code,
                      sb.vendor_name, sb.bus_category, sb.registration_plate, sb.replacement_plate as bus_replacement_plate,
                      sb.driver_assignment_mode as bus_driver_assignment_mode,
                      sb.is_online as bus_is_online, sb.last_lat as bus_last_lat, sb.last_lon as bus_last_lon, sb.last_gps_at as bus_last_gps_at
               FROM shuttle_schedule_runs r
               JOIN shuttle_waves w ON w.id = r.wave_id
               LEFT JOIN shuttle_buses sb ON sb.id = r.bus_id
               WHERE ${busClause} AND w.service_date = ? AND r.status = 'PUBLISHED'
               ORDER BY w.departure_time ASC, r.id ASC`
            )
            .all(...baseParams, serviceDate) as Array<any>)
        : (db
            .prepare(
              `SELECT r.*, w.service_date, w.departure_time, w.title as wave_title, w.shift_code,
                      sb.vendor_name, sb.bus_category, sb.registration_plate, sb.replacement_plate as bus_replacement_plate,
                      sb.driver_assignment_mode as bus_driver_assignment_mode,
                      sb.is_online as bus_is_online, sb.last_lat as bus_last_lat, sb.last_lon as bus_last_lon, sb.last_gps_at as bus_last_gps_at
               FROM shuttle_schedule_runs r
               JOIN shuttle_waves w ON w.id = r.wave_id
               LEFT JOIN shuttle_buses sb ON sb.id = r.bus_id
               WHERE ${busClause} AND r.status = 'PUBLISHED'
               ORDER BY CASE WHEN r.trip_status = 'IN_PROGRESS' THEN 0 WHEN r.trip_status = 'SCHEDULED' THEN 1 ELSE 2 END,
                        w.service_date DESC, w.departure_time ASC, r.id ASC
               LIMIT 25`
            )
            .all(...baseParams) as Array<any>);
    }

    // Resolve active operating bus: explicit -> linkedBus -> active/next flexibly assigned run's bus
    let activeBus: ShuttleBusRecord | null = linkedBus || null;
    const primaryRun = runRows.find((r) => r.trip_status === 'IN_PROGRESS') || runRows.find((r) => r.trip_status === 'SCHEDULED') || runRows[0];
    if (!activeBus && primaryRun?.bus_id) {
      activeBus = (db.prepare('SELECT * FROM shuttle_buses WHERE id = ?').get(Number(primaryRun.bus_id)) as ShuttleBusRecord | undefined) || null;
    }

    const runs = runRows.map((r) => {
      const stopIds = parseJsonArray<number>(r.stop_ids_json, []);
      const reachedStopIds = parseJsonArray<number>(r.reached_stop_ids_json, []);
      const orders = db
        .prepare(
          `SELECT o.*, u.nickname as passenger_name, NULL as passenger_phone, d.name as department_name
           FROM shuttle_orders o
           JOIN users u ON u.id = o.user_id
           LEFT JOIN departments d ON d.id = u.department_id
           WHERE o.assigned_run_id = ? AND o.status != 'CANCELLED'
           ORDER BY o.id ASC`
        )
        .all(Number(r.id)) as Array<any>;

      const totalRunPax = orders.reduce((a, o) => a + Math.max(1, Number(o.passenger_count || 1)), 0);
      const totalRunBoardedPax = orders
        .filter((o) => String(o.attendance_status || o.status || '').toUpperCase() === 'BOARDED')
        .reduce((a, o) => a + Math.max(1, Number(o.passenger_count || 1)), 0);

      const orderedStops = stopIds
        .map((id, idx) => {
          const st = stopById.get(id);
          if (!st) return null;
          const isHubStop = Number(st.is_hub) === 1;
          const stopPassengers = isHubStop
            ? []
            : orders.filter((o) =>
                r.direction === 'OUTBOUND' ? Number(o.dropoff_stop_id) === st.id : Number(o.pickup_stop_id) === st.id
              );
          const paxCount = isHubStop
            ? totalRunPax
            : stopPassengers.reduce((a, p) => a + Math.max(1, Number(p.passenger_count || 1)), 0);
          const boardedPaxCount = isHubStop
            ? totalRunBoardedPax
            : stopPassengers
                .filter((p) => String(p.attendance_status || p.status || '').toUpperCase() === 'BOARDED')
                .reduce((a, p) => a + Math.max(1, Number(p.passenger_count || 1)), 0);
          const stopAction: 'PICKUP' | 'DROPOFF' | 'PASS_THROUGH' = isHubStop
            ? r.direction === 'OUTBOUND'
              ? 'PICKUP'
              : 'DROPOFF'
            : paxCount > 0
            ? r.direction === 'OUTBOUND'
              ? 'DROPOFF'
              : 'PICKUP'
            : 'PASS_THROUGH';

          return {
            ...st,
            stop_index: idx,
            is_reached: reachedStopIds.includes(st.id),
            stop_action: stopAction,
            passengers: stopPassengers,
            pax_count: paxCount,
            boarded_pax_count: boardedPaxCount,
          };
        })
        .filter(Boolean);

      const rawGeom = parseJsonArray<[number, number]>(r.geometry_json, []);
      const cleanGeom = rawGeom.length >= 5 ? pruneRouteSpurWrinkles(rawGeom).geometry : rawGeom;
      return {
        ...r,
        bus_code: syncBusCodeCapacityLabel(String(r.bus_code || ''), Number(r.seat_capacity || 45)),
        driver_assignment_mode: String(r.driver_assignment_mode || (r.driver_user_id ? 'SAVED' : 'POOL')).toUpperCase(),
        is_driver_pool_run: r.driver_user_id == null && (String(r.driver_assignment_mode || '').toUpperCase() === 'POOL' || String(r.bus_driver_assignment_mode || '').toUpperCase() === 'POOL'),
        effective_plate: r.replacement_plate || r.bus_replacement_plate || r.registration_plate || null,
        is_flexible_assignment: r.driver_user_id != null && Number(r.driver_user_id) === Number(user.id),
        stop_ids: stopIds,
        reached_stop_ids: reachedStopIds,
        geometry: cleanGeom,
        ordered_stops: orderedStops,
        orders,
        passenger_count: totalRunPax,
      };
    });

    res.json({
      bus: activeBus,
      linked_bus_id: user.shuttle_bus_id ? Number(user.shuttle_bus_id) : null,
      is_flexible_pool_driver: !user.shuttle_bus_id,
      runs,
      availableBuses,
    });
  });

  // Flexible Bus Driver Placement: switch active operating bus (or return to Flexible Pool mode with null)
  app.post('/api/shuttle/driver/switch-bus', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    if (user.role === 'DRV' && user.driver_kind && user.driver_kind !== 'SHUTTLE_BUS') {
      res.status(403).json({ error: 'Only shuttle bus drivers can select or switch an active shuttle bus.' });
      return;
    }
    const targetUserId =
      (user.role === 'ADM' || user.role === 'FM') && req.body?.driver_user_id
        ? Number(req.body.driver_user_id)
        : Number(user.id);
    const nextBusId =
      req.body?.shuttle_bus_id === null || req.body?.shuttle_bus_id === '' || req.body?.shuttle_bus_id === undefined
        ? null
        : Number(req.body.shuttle_bus_id);

    let bus: any = null;
    if (nextBusId !== null) {
      bus = db.prepare('SELECT * FROM shuttle_buses WHERE id = ? AND is_active = 1').get(nextBusId);
      if (!bus) {
        res.status(404).json({ error: 'Selected shuttle bus not found or inactive' });
        return;
      }
      if (user.role === 'DRV') {
        const activeRun = db
          .prepare(
            `SELECT r.id, r.bus_code, COALESCE(r.driver_user_id, sb.driver_user_id) as active_driver_id
             FROM shuttle_schedule_runs r
             LEFT JOIN shuttle_buses sb ON sb.id = r.bus_id
             WHERE r.bus_id = ? AND r.trip_status = 'IN_PROGRESS'
             LIMIT 1`
          )
          .get(nextBusId) as { id: number; bus_code: string; active_driver_id: number | null } | undefined;
        if (activeRun && activeRun.active_driver_id && Number(activeRun.active_driver_id) !== Number(targetUserId)) {
          res.status(409).json({
            error: `Bus ${activeRun.bus_code} is currently operating an active trip under another driver`,
          });
          return;
        }
      }
    }

    db.prepare('UPDATE users SET shuttle_bus_id = ? WHERE id = ?').run(nextBusId, targetUserId);
    recordAudit(db, user, 'SHUTTLE_DRIVER_SWITCH_BUS', 'USER', targetUserId, { prev_bus_id: user.shuttle_bus_id || null }, { shuttle_bus_id: nextBusId });
    liveEvents.emit('update', { type: 'SHUTTLE_DRIVER_SWITCH_BUS', userId: targetUserId, busId: nextBusId });
    res.json({ success: true, shuttle_bus_id: nextBusId, bus });
  });

  app.post('/api/shuttle/driver/status', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    if (user.role === 'DRV' && user.driver_kind && user.driver_kind !== 'SHUTTLE_BUS') {
      res.status(403).json({ error: 'Only shuttle bus drivers can report shuttle bus GPS status.' });
      return;
    }
    const explicitBusId = req.body?.shuttle_bus_id ? Number(req.body.shuttle_bus_id) : null;
    if (explicitBusId && user.role === 'DRV') {
      const ownsBus =
        (user.shuttle_bus_id && Number(user.shuttle_bus_id) === explicitBusId) ||
        Boolean(db.prepare('SELECT 1 FROM shuttle_buses WHERE id = ? AND driver_user_id = ?').get(explicitBusId, user.id)) ||
        Boolean(
          db
            .prepare(
              "SELECT 1 FROM shuttle_schedule_runs WHERE bus_id = ? AND driver_user_id = ? AND status = 'PUBLISHED' AND trip_status IN ('IN_PROGRESS', 'SCHEDULED') LIMIT 1"
            )
            .get(explicitBusId, user.id)
        );
      if (!ownsBus) {
        res.status(403).json({ error: 'You are not authorized to update GPS status for another shuttle bus.' });
        return;
      }
    }
    let busId = explicitBusId;
    if (!busId) {
      // Check active flexible run assigned to this driver first
      const activeRun = db
        .prepare(
          `SELECT bus_id FROM shuttle_schedule_runs
           WHERE driver_user_id = ? AND status = 'PUBLISHED' AND trip_status IN ('IN_PROGRESS', 'SCHEDULED') AND bus_id IS NOT NULL
           ORDER BY CASE WHEN trip_status = 'IN_PROGRESS' THEN 0 ELSE 1 END, id DESC
           LIMIT 1`
        )
        .get(user.id) as { bus_id: number } | undefined;
      busId = activeRun?.bus_id ? Number(activeRun.bus_id) : null;
    }
    if (!busId && user.shuttle_bus_id) {
      busId = Number(user.shuttle_bus_id);
    }
    if (!busId) {
      const defaultBus = db.prepare('SELECT id FROM shuttle_buses WHERE driver_user_id = ? LIMIT 1').get(user.id) as { id: number } | undefined;
      busId = defaultBus?.id ? Number(defaultBus.id) : null;
    }
    if (!busId) {
      res.status(400).json({ error: 'Pilih armada bus aktif terlebih dahulu atau tunggu penugasan rute fleksibel dari FM/Admin.' });
      return;
    }
    const isOnline = req.body?.is_online ? 1 : 0;
    const lat = req.body?.latitude !== undefined ? Number(req.body.latitude) : null;
    const lon = req.body?.longitude !== undefined ? Number(req.body.longitude) : null;
    const nowIso = new Date().toISOString();

    if (lat !== null && lon !== null && Number.isFinite(lat) && Number.isFinite(lon)) {
      db.prepare(
        `UPDATE shuttle_buses
         SET is_online = ?, last_lat = ?, last_lon = ?, last_gps_at = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(isOnline, lat, lon, nowIso, busId);
    } else {
      db.prepare("UPDATE shuttle_buses SET is_online = ?, updated_at = datetime('now') WHERE id = ?").run(isOnline, busId);
    }

    const updated = db.prepare('SELECT * FROM shuttle_buses WHERE id = ?').get(busId);
    liveEvents.emit('update', { type: 'SHUTTLE_GPS_UPDATED', busId });
    res.json({ bus: updated });
  });

  app.post('/api/shuttle/runs/:runId/start', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const runId = Number(req.params.runId);
    const run = db.prepare('SELECT r.*, w.service_date, w.departure_time FROM shuttle_schedule_runs r JOIN shuttle_waves w ON w.id = r.wave_id WHERE r.id = ?').get(runId) as any;
    if (!run) {
      res.status(404).json({ error: 'Shuttle run not found' });
      return;
    }
    if (!canDriverOperateShuttleRun(db, req.user, run)) {
      res.status(403).json({ error: 'You can only start runs assigned to you or your active shuttle bus' });
      return;
    }

    const nowIso = new Date().toISOString();
    const lat = req.body?.latitude !== undefined ? Number(req.body.latitude) : null;
    const lon = req.body?.longitude !== undefined ? Number(req.body.longitude) : null;

    const claimDriverId = req.user?.role === 'DRV' && run.driver_user_id == null ? req.user.id : run.driver_user_id ?? null;
    db.prepare(
      `UPDATE shuttle_schedule_runs
       SET trip_status = 'IN_PROGRESS',
           status = 'PUBLISHED',
           driver_user_id = COALESCE(driver_user_id, ?),
           started_at = COALESCE(started_at, ?),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(claimDriverId, nowIso, runId);

    if (run.bus_id) {
      if (lat !== null && lon !== null && Number.isFinite(lat) && Number.isFinite(lon)) {
        db.prepare(
          "UPDATE shuttle_buses SET is_online = 1, last_lat = ?, last_lon = ?, last_gps_at = ?, updated_at = datetime('now') WHERE id = ?"
        ).run(lat, lon, nowIso, run.bus_id);
      } else {
        db.prepare("UPDATE shuttle_buses SET is_online = 1, updated_at = datetime('now') WHERE id = ?").run(run.bus_id);
      }
    }

    const passengers = db
      .prepare("SELECT user_id FROM shuttle_orders WHERE assigned_run_id = ? AND status != 'CANCELLED'")
      .all(runId) as Array<{ user_id: number }>;
    for (const p of passengers) {
      sendUserNotification(db, {
        userId: Number(p.user_id),
        triggerType: 'SHUTTLE_DEPARTED',
        title: `Shuttle Bus ${run.bus_code} Departed`,
        body: `Bus ${run.bus_code} (${run.route_label}) is now en route on main roads. Track live GPS in Shuttle Bus.`,
        relatedEntityType: 'SHUTTLE_RUN',
        relatedEntityId: runId,
      });
    }

    liveEvents.emit('update', { type: 'SHUTTLE_RUN_STARTED', runId, busId: run.bus_id });
    const updated = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ?').get(runId);
    res.json({ run: updated });
  });

  app.post('/api/shuttle/runs/:runId/reach-stop', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const runId = Number(req.params.runId);
    const stopId = Number(req.body?.stop_id);
    const run = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ?').get(runId) as any;
    if (!run) {
      res.status(404).json({ error: 'Shuttle run not found' });
      return;
    }
    if (!canDriverOperateShuttleRun(db, req.user, run)) {
      res.status(403).json({ error: 'You can only update stops for runs assigned to you or your active shuttle bus' });
      return;
    }
    if (!stopId) {
      res.status(400).json({ error: 'stop_id is required' });
      return;
    }

    const stopIds = parseJsonArray<number>(run.stop_ids_json, []);
    const reached = parseJsonArray<number>(run.reached_stop_ids_json, []);
    if (!reached.includes(stopId)) reached.push(stopId);
    const nextIdx = Math.max(Number(run.current_stop_index || 0), stopIds.indexOf(stopId) + 1);

    db.prepare(
      `UPDATE shuttle_schedule_runs
       SET reached_stop_ids_json = ?, current_stop_index = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(JSON.stringify(reached), nextIdx, runId);

    liveEvents.emit('update', { type: 'SHUTTLE_STOP_REACHED', runId, stopId });
    res.json({
      run: {
        ...run,
        reached_stop_ids: reached,
        current_stop_index: nextIdx,
      },
    });
  });

  // A5 & B2: 1-Tap / Ticket Code Boarding Check-In & No-Show Tracking
  app.post('/api/shuttle/runs/:runId/attendance', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const runId = Number(req.params.runId);
    const run = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ?').get(runId) as any;
    if (!run) {
      res.status(404).json({ error: 'Shuttle run not found' });
      return;
    }
    if (!canDriverOperateShuttleRun(db, req.user, run)) {
      res.status(403).json({ error: 'You can only check in passengers for your assigned bus run' });
      return;
    }

    const orderId = req.body?.order_id ? Number(req.body.order_id) : null;
    const ticketCode = req.body?.ticket_code ? String(req.body.ticket_code).trim().toUpperCase() : null;
    const attendance = String(req.body?.attendance_status || 'BOARDED').toUpperCase();
    if (!['BOARDED', 'NO_SHOW', 'PENDING'].includes(attendance)) {
      res.status(400).json({ error: 'attendance_status must be BOARDED, NO_SHOW, or PENDING' });
      return;
    }

    const order = orderId
      ? (db.prepare("SELECT * FROM shuttle_orders WHERE id = ? AND assigned_run_id = ? AND status != 'CANCELLED'").get(orderId, runId) as any)
      : ticketCode
      ? (db
          .prepare("SELECT * FROM shuttle_orders WHERE UPPER(ticket_code) = ? AND assigned_run_id = ? AND status != 'CANCELLED'")
          .get(ticketCode, runId) as any)
      : null;

    if (!order) {
      res.status(404).json({ error: 'Penumpang / kode tiket tidak ditemukan pada bus ini.' });
      return;
    }

    const nextOrderStatus = attendance === 'BOARDED' ? 'BOARDED' : 'ASSIGNED';
    const boardedAt = attendance === 'BOARDED' ? new Date().toISOString() : null;
    db.prepare(
      `UPDATE shuttle_orders
       SET attendance_status = ?, status = ?, boarded_at = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(attendance, nextOrderStatus, boardedAt, order.id);

    const updated = db.prepare('SELECT * FROM shuttle_orders WHERE id = ?').get(order.id);
    liveEvents.emit('update', { type: 'SHUTTLE_ATTENDANCE_UPDATED', runId, orderId: order.id, attendance });
    res.json({ order: updated });
  });

  app.post('/api/shuttle/runs/:runId/complete', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const runId = Number(req.params.runId);
    const run = db
      .prepare('SELECT r.*, w.service_date, w.departure_time, w.shift_code FROM shuttle_schedule_runs r JOIN shuttle_waves w ON w.id = r.wave_id WHERE r.id = ?')
      .get(runId) as any;
    if (!run) {
      res.status(404).json({ error: 'Shuttle run not found' });
      return;
    }
    if (!canDriverOperateShuttleRun(db, req.user, run)) {
      res.status(403).json({ error: 'You can only complete runs assigned to you or your active shuttle bus' });
      return;
    }
    const nowIso = new Date().toISOString();
    const slaLateMinutes = computeRunSlaLateMinutes({
      serviceDate: String(run.service_date),
      departureTime: String(run.departure_time),
      direction: String(run.direction),
      shiftCode: String(run.shift_code || 'SHIFT_1'),
      startedAt: run.started_at,
      completedAt: nowIso,
    });

    // If driver actively checked in at least 1 passenger (or explicitly passed mark_remaining_as='NO_SHOW'),
    // mark remaining unchecked passengers as NO_SHOW instead of blindly assuming everyone boarded!
    const checkedCount = (
      db
        .prepare("SELECT COUNT(*) as c FROM shuttle_orders WHERE assigned_run_id = ? AND status != 'CANCELLED' AND attendance_status != 'PENDING'")
        .get(runId) as { c: number }
    ).c;
    const markRemainingAsNoShow =
      String(req.body?.mark_remaining_as || '').toUpperCase() === 'NO_SHOW' ||
      (checkedCount > 0 && String(req.body?.mark_remaining_as || '').toUpperCase() !== 'BOARDED');

    runInTransaction(db, () => {
      db.prepare(
        `UPDATE shuttle_schedule_runs
         SET trip_status = 'COMPLETED', completed_at = ?, sla_late_minutes = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nowIso, slaLateMinutes, runId);

      if (markRemainingAsNoShow) {
        db.prepare(
          `UPDATE shuttle_orders
           SET attendance_status = 'NO_SHOW', updated_at = datetime('now')
           WHERE assigned_run_id = ? AND status != 'CANCELLED' AND attendance_status = 'PENDING'`
        ).run(runId);
      } else {
        db.prepare(
          `UPDATE shuttle_orders
           SET status = 'BOARDED', attendance_status = 'BOARDED', boarded_at = COALESCE(boarded_at, ?), updated_at = datetime('now')
           WHERE assigned_run_id = ? AND status != 'CANCELLED' AND attendance_status = 'PENDING'`
        ).run(nowIso, runId);
      }
    });
    liveEvents.emit('update', { type: 'SHUTTLE_RUN_COMPLETED', runId, slaLateMinutes });
    const updated = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ?').get(runId);
    res.json({ run: updated });
  });

  // 12b. Shuttle Bus Delay / Breakdown Emergency Broadcast (notifies all booked passengers + FM/Admins)
  app.post('/api/shuttle/runs/:runId/incident', requireAuth, requireRoles(['DRV', 'ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const runId = Number(req.params.runId);
    const run = db
      .prepare('SELECT r.*, w.service_date, w.departure_time FROM shuttle_schedule_runs r JOIN shuttle_waves w ON w.id = r.wave_id WHERE r.id = ?')
      .get(runId) as any;
    if (!run) {
      res.status(404).json({ error: 'Shuttle run not found' });
      return;
    }
    if (req.user!.role === 'DRV' && !canDriverOperateShuttleRun(db, req.user, run)) {
      res.status(403).json({ error: 'You can only report incidents for runs assigned to you or your active shuttle bus' });
      return;
    }

    const rawStatus = String(req.body?.incident_status || 'DELAYED').trim().toUpperCase();
    const incidentStatus = ['NORMAL', 'DELAYED', 'BREAKDOWN', 'RESOLVED'].includes(rawStatus) ? rawStatus : 'DELAYED';
    const delayMinutes = incidentStatus === 'NORMAL' || incidentStatus === 'RESOLVED' ? 0 : Math.max(0, Math.min(240, Math.round(Number(req.body?.delay_minutes || 0))));
    const delayReason = incidentStatus === 'NORMAL' ? null : String(req.body?.delay_reason || '').trim().slice(0, 280) || null;
    const replacementPlate =
      req.body?.replacement_plate !== undefined
        ? String(req.body.replacement_plate || '').trim().toUpperCase() || null
        : run.replacement_plate || null;
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE shuttle_schedule_runs
       SET incident_status = ?, delay_minutes = ?, delay_reason = ?, replacement_plate = ?,
           incident_reported_at = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(incidentStatus, delayMinutes, delayReason, replacementPlate, incidentStatus === 'NORMAL' ? null : nowIso, runId);

    const passengers = db
      .prepare("SELECT user_id FROM shuttle_orders WHERE assigned_run_id = ? AND status != 'CANCELLED'")
      .all(runId) as Array<{ user_id: number }>;

    const statusHeadline =
      incidentStatus === 'BREAKDOWN'
        ? `Shuttle Alert: Bus ${run.bus_code} Breakdown / Penggantian Armada`
        : incidentStatus === 'RESOLVED' || incidentStatus === 'NORMAL'
        ? `Shuttle Update: Bus ${run.bus_code} Back on Track`
        : `Shuttle Delay: Bus ${run.bus_code}${delayMinutes ? ` (+${delayMinutes} min)` : ''}`;

    const bodyParts: string[] = [`Bus ${run.bus_code} (${run.route_label} • ${run.departure_time} WIB)`];
    if (delayReason) bodyParts.push(delayReason);
    if (delayMinutes > 0) bodyParts.push(`Est. delay +${delayMinutes} min.`);
    if (replacementPlate) bodyParts.push(`Substitute Plate: ${replacementPlate}.`);
    const bodyText = bodyParts.join(' • ');

    for (const p of passengers) {
      sendUserNotification(db, {
        userId: Number(p.user_id),
        triggerType: incidentStatus === 'BREAKDOWN' ? 'SHUTTLE_BREAKDOWN_ALERT' : 'SHUTTLE_DELAY_ALERT',
        title: statusHeadline,
        body: bodyText,
        relatedEntityType: 'SHUTTLE_RUN',
        relatedEntityId: runId,
      });
    }

    if (incidentStatus === 'BREAKDOWN' || incidentStatus === 'DELAYED') {
      const managers = db
        .prepare("SELECT id FROM users WHERE role IN ('FM', 'ADM') AND is_active = 1 AND id != ?")
        .all(req.user!.id) as Array<{ id: number }>;
      for (const m of managers) {
        sendUserNotification(db, {
          userId: Number(m.id),
          triggerType: incidentStatus === 'BREAKDOWN' ? 'SHUTTLE_BREAKDOWN_ALERT' : 'SHUTTLE_DELAY_ALERT',
          title: statusHeadline,
          body: `${req.user!.nickname}: ${bodyText}`,
          relatedEntityType: 'SHUTTLE_RUN',
          relatedEntityId: runId,
        });
      }
    }

    recordAudit(db, req.user, 'SHUTTLE_RUN_INCIDENT_REPORTED', 'SHUTTLE_RUN', runId, { incident_status: run.incident_status }, {
      incident_status: incidentStatus,
      delay_minutes: delayMinutes,
      delay_reason: delayReason,
      replacement_plate: replacementPlate,
      notifiedPassengers: passengers.length,
    });
    liveEvents.emit('update', { type: 'SHUTTLE_INCIDENT_UPDATED', runId, incidentStatus, delayMinutes });

    const updated = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ?').get(runId);
    res.json({ run: updated, notifiedPassengers: passengers.length });
  });

  // 12b. Fixed Permanent Route QR Directory & Passenger Scan-to-Board (Each individual route like CAKUNG, BLOK M, JATINEGARA has its own permanent QR)
  const slugifyRouteCode = (val: unknown): string =>
    String(val || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

  const PROXIMITY_BOARDING_RADIUS_M = 150;
  const BUS_GPS_FRESH_MS = 5 * 60_000;

  const generateQrToken = (): string => crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6);

  const parseSqliteOrIsoMs = (raw: string | null | undefined): number => {
    if (!raw) return NaN;
    const s = String(raw).trim();
    if (!s) return NaN;
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
      return Date.parse(s.replace(' ', 'T') + 'Z');
    }
    return Date.parse(s);
  };

  const buildDefaultRouteQrSeedList = (
    corridors: ShuttleCorridorRecord[],
    _stops: ShuttleStopRecord[],
    buses: any[]
  ) => {
    const corridorByCode = new Map<string, ShuttleCorridorRecord>(
      corridors.map((c) => [String(c.code || '').toUpperCase(), c])
    );
    const seenRouteCodes = new Set<string>();
    const list: Array<{
      route_code: string;
      route_name: string;
      default_bus_code: string | null;
      bus_id: number | null;
      corridor_code: string;
      corridor_name: string;
      route_qr_code: string;
    }> = [];

    for (const b of buses) {
      if (Number(b.is_active ?? 1) !== 1) continue;
      const routeName = String(b.default_route_label || '').trim().toUpperCase();
      const rawSubCode = String(b.default_sub_route_code || '').trim().toUpperCase();
      const routeCode = slugifyRouteCode(rawSubCode || routeName);
      if (!routeCode || seenRouteCodes.has(routeCode)) continue;
      seenRouteCodes.add(routeCode);

      const corrCode = String(b.default_corridor_code || 'HUB').toUpperCase();
      const corr = corridorByCode.get(corrCode);

      list.push({
        route_code: routeCode,
        route_name: routeName || routeCode,
        default_bus_code: b.bus_code ? String(b.bus_code).trim() : null,
        bus_id: b.id ? Number(b.id) : null,
        corridor_code: corrCode,
        corridor_name: corr?.name || routeName || corrCode,
        route_qr_code: `GF-ROUTE:${routeCode}`,
      });
    }

    for (const c of corridors) {
      const cCode = String(c.code || '').toUpperCase();
      if (cCode === 'HUB' || seenRouteCodes.has(cCode)) continue;
      const hasBusInCorridor = list.some((item) => item.corridor_code === cCode);
      if (hasBusInCorridor) continue;
      seenRouteCodes.add(cCode);
      list.push({
        route_code: cCode,
        route_name: c.name,
        default_bus_code: null,
        bus_id: null,
        corridor_code: cCode,
        corridor_name: c.name,
        route_qr_code: `GF-ROUTE:${cCode}`,
      });
    }

    return list;
  };

  interface PersistedRouteQrView {
    id: number;
    route_code: string;
    route_name: string;
    default_bus_code: string | null;
    bus_id: number | null;
    corridor_code: string;
    corridor_name: string;
    qr_version: number;
    qr_token: string;
    route_qr_code: string;
    is_active: number;
    regenerated_at: string;
    stop_count: number;
    stop_names: string[];
  }

  const syncAndLoadRouteQrs = (
    db: AppDatabase,
    corridors: ShuttleCorridorRecord[],
    stops: ShuttleStopRecord[],
    buses: any[]
  ): { activeQrs: PersistedRouteQrView[]; allQrs: PersistedRouteQrView[] } => {
    const existingCount = (db.prepare('SELECT COUNT(*) as c FROM shuttle_route_qrs').get() as { c: number }).c;
    if (existingCount === 0) {
      const seeds = buildDefaultRouteQrSeedList(corridors, stops, buses);
      const ins = db.prepare(`
        INSERT OR IGNORE INTO shuttle_route_qrs (
          route_code, route_name, corridor_code, default_bus_code, bus_id, qr_version, qr_token, route_qr_code, is_active
        ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 1)
      `);
      for (const s of seeds) {
        ins.run(s.route_code, s.route_name, s.corridor_code, s.default_bus_code, s.bus_id, generateQrToken(), s.route_qr_code);
      }
    }

    const corridorByCode = new Map<string, ShuttleCorridorRecord>(
      corridors.map((c) => [String(c.code || '').toUpperCase(), c])
    );
    const busById = new Map<number, any>(buses.map((b) => [Number(b.id), b]));

    const rows = db
      .prepare('SELECT * FROM shuttle_route_qrs ORDER BY is_active DESC, id ASC')
      .all() as Array<any>;

    const allQrs: PersistedRouteQrView[] = rows.map((r) => {
      const routeCode = String(r.route_code || '').toUpperCase();
      const corrCode = String(r.corridor_code || 'HUB').toUpperCase();
      const corr = corridorByCode.get(corrCode);
      const linkedBus = r.bus_id ? busById.get(Number(r.bus_id)) : null;
      const subStops = stops.filter(
        (s) =>
          !s.is_hub &&
          (slugifyRouteCode((s as any).sub_route_code) === routeCode ||
            slugifyRouteCode((s as any).sub_route_label) === routeCode)
      );
      const fallbackCorrStops =
        subStops.length > 0
          ? subStops
          : stops.filter((s) => !s.is_hub && String(s.corridor_code || '').toUpperCase() === corrCode);

      return {
        id: Number(r.id),
        route_code: routeCode,
        route_name: String(r.route_name || routeCode),
        default_bus_code: linkedBus?.bus_code ? String(linkedBus.bus_code).trim() : r.default_bus_code ? String(r.default_bus_code).trim() : null,
        bus_id: r.bus_id ? Number(r.bus_id) : null,
        corridor_code: corrCode,
        corridor_name: corr?.name || String(r.route_name || corrCode),
        qr_version: Number(r.qr_version || 1),
        qr_token: String(r.qr_token || ''),
        route_qr_code: String(r.route_qr_code || `GF-ROUTE:${routeCode}`),
        is_active: Number(r.is_active ?? 1),
        regenerated_at: String(r.regenerated_at || r.updated_at || ''),
        stop_count: fallbackCorrStops.length,
        stop_names: fallbackCorrStops.map((s) => s.short_label || s.name),
      };
    });

    return {
      activeQrs: allQrs.filter((q) => q.is_active === 1),
      allQrs,
    };
  };

  // Evaluate passenger GPS proximity to assigned bus AND detect wrong-bus conflicts (150m radius)
  const evaluatePassengerBusProximity = (params: {
    db: AppDatabase;
    order: any;
    passengerLat: number;
    passengerLon: number;
    buses: any[];
    activeQrs: PersistedRouteQrView[];
    stopMap: Map<number, ShuttleStopRecord>;
  }) => {
    const { order, passengerLat, passengerLon, buses, activeQrs, stopMap } = params;
    const nowMs = Date.now();
    const targetStopId = order.direction === 'OUTBOUND' ? Number(order.dropoff_stop_id) : Number(order.pickup_stop_id);
    const targetStop = stopMap.get(targetStopId) as any;

    const assignedBusId = order.assigned_bus_id ? Number(order.assigned_bus_id) : null;
    const assignedBusCode = order.assigned_bus_code ? String(order.assigned_bus_code).trim().toUpperCase() : null;

    // Identify passenger's booked/assigned physical bus
    let assignedBus =
      (assignedBusId ? buses.find((b) => Number(b.id) === assignedBusId) : null) ||
      (assignedBusCode ? buses.find((b) => String(b.bus_code || '').trim().toUpperCase() === assignedBusCode) : null) ||
      null;

    // If order isn't linked to a run yet, check default bus for passenger's booked sub-route
    if (!assignedBus && targetStop) {
      const subSlug = slugifyRouteCode(targetStop.sub_route_code || targetStop.sub_route_label);
      assignedBus =
        buses.find(
          (b) =>
            Number(b.is_active ?? 1) === 1 &&
            (slugifyRouteCode(b.default_sub_route_code) === subSlug ||
              slugifyRouteCode(b.default_route_label) === subSlug)
        ) || null;
    }

    const busDistanceInfo = (b: any) => {
      const lat = b?.last_lat != null ? Number(b.last_lat) : NaN;
      const lon = b?.last_lon != null ? Number(b.last_lon) : NaN;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return { distanceM: null as number | null, fresh: false, online: Number(b?.is_online || 0) === 1 };
      }
      const gpsMs = parseSqliteOrIsoMs(b?.last_gps_at);
      const fresh = Number(b?.is_online || 0) === 1 && Number.isFinite(gpsMs) && nowMs - gpsMs <= BUS_GPS_FRESH_MS;
      const distanceM = Math.round(routeHaversineKm(passengerLat, passengerLon, lat, lon) * 1000);
      return { distanceM, fresh, online: Number(b?.is_online || 0) === 1 };
    };

    const assignedInfo = assignedBus ? busDistanceInfo(assignedBus) : { distanceM: null, fresh: false, online: false };

    // Scan all online buses with fresh live GPS to find the physically nearest bus
    const freshBuses = buses
      .filter((b) => Number(b.is_active ?? 1) === 1)
      .map((b) => {
        const info = busDistanceInfo(b);
        return { bus: b, ...info };
      })
      .filter((x) => x.fresh && x.distanceM !== null)
      .sort((a, b) => (a.distanceM as number) - (b.distanceM as number));

    const nearest = freshBuses[0] || null;
    const assignedBusIdResolved = assignedBus ? Number(assignedBus.id) : null;
    const nearestMatchesAssigned = Boolean(
      nearest && assignedBusIdResolved && Number(nearest.bus.id) === assignedBusIdResolved
    );

    const withinProximity = Boolean(
      assignedBus && assignedInfo.fresh && assignedInfo.distanceM !== null && assignedInfo.distanceM <= PROXIMITY_BOARDING_RADIUS_M
    );

    // Wrong-bus conflict trap:
    // 1) Passenger is within 150m of a DIFFERENT bus while their assigned bus is >150m away or offline
    // 2) Passenger is physically inside a DIFFERENT bus (<=35m) while assigned bus is >=40m farther away
    let wrongBusConflict = false;
    let conflictReason: string | null = null;
    if (nearest && !nearestMatchesAssigned && (nearest.distanceM as number) <= PROXIMITY_BOARDING_RADIUS_M) {
      const assignedFarOrOffline = !withinProximity;
      const physicallyInsideOtherBus =
        withinProximity &&
        (nearest.distanceM as number) <= 35 &&
        assignedInfo.distanceM !== null &&
        assignedInfo.distanceM - (nearest.distanceM as number) >= 40;
      if (assignedFarOrOffline || physicallyInsideOtherBus) {
        wrongBusConflict = true;
        const nearestLabel = `${nearest.bus.bus_code} (${nearest.bus.default_route_label || nearest.bus.default_corridor_code || 'Other Route'})`;
        const bookedLabel = assignedBus
          ? `${assignedBus.bus_code} (${order.assigned_route_label || assignedBus.default_route_label || 'Your Bus'})`
          : order.assigned_route_label || targetStop?.name || 'your booked bus';
        conflictReason = `You are closest to Bus ${nearestLabel} (${nearest.distanceM}m), not your booked ${bookedLabel}${assignedInfo.distanceM !== null ? ` (${assignedInfo.distanceM}m away)` : ' (GPS offline)'}.`;
      }
    }

    // Resolve active system-generated Route QR bound to the passenger's assigned bus/route
    const matchedQr =
      activeQrs.find((q) => assignedBusIdResolved && q.bus_id && Number(q.bus_id) === assignedBusIdResolved) ||
      activeQrs.find(
        (q) =>
          assignedBus?.bus_code &&
          q.default_bus_code &&
          slugifyRouteCode(q.default_bus_code) === slugifyRouteCode(assignedBus.bus_code)
      ) ||
      activeQrs.find(
        (q) =>
          targetStop &&
          (q.route_code === slugifyRouteCode(targetStop.sub_route_code) ||
            q.route_code === slugifyRouteCode(targetStop.sub_route_label))
      ) ||
      null;

    const alreadyBoarded = String(order.attendance_status || '').toUpperCase() === 'BOARDED';
    const canExpressBoard = !alreadyBoarded && withinProximity && !wrongBusConflict;
    const canUploadQr = !alreadyBoarded && withinProximity && !wrongBusConflict;

    return {
      radius_m: PROXIMITY_BOARDING_RADIUS_M,
      assigned_bus_id: assignedBusIdResolved,
      assigned_bus_code: assignedBus?.bus_code || order.assigned_bus_code || null,
      assigned_route_label: order.assigned_route_label || assignedBus?.default_route_label || targetStop?.sub_route_label || null,
      distance_to_assigned_bus_m: assignedInfo.distanceM,
      bus_gps_fresh: assignedInfo.fresh,
      within_proximity: withinProximity,
      wrong_bus_conflict: wrongBusConflict,
      conflict_reason: conflictReason,
      nearest_bus: nearest
        ? {
            bus_id: Number(nearest.bus.id),
            bus_code: String(nearest.bus.bus_code),
            route_label: String(nearest.bus.default_route_label || nearest.bus.default_corridor_code || ''),
            distance_m: nearest.distanceM as number,
            matches_assigned_bus: nearestMatchesAssigned,
          }
        : null,
      can_express_board: canExpressBoard,
      can_upload_qr: canUploadQr,
      active_route_qr_code: matchedQr?.route_qr_code || null,
      active_route_qr_version: matchedQr?.qr_version || null,
    };
  };

  app.get('/api/shuttle/route-qrs', requireAuth, (_req: Request, res: Response) => {
    const db = getDb();
    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    const { activeQrs } = syncAndLoadRouteQrs(db, corridors, stops, buses);
    res.json({ routeQrs: activeQrs, proximityRadiusM: PROXIMITY_BOARDING_RADIUS_M });
  });

  // System Admin & FM: Create a new Route/Bus Boarding QR
  app.post('/api/shuttle/route-qrs', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    syncAndLoadRouteQrs(db, corridors, stops, buses);

    const routeName = String(req.body?.route_name || '').trim().toUpperCase();
    const rawCode = String(req.body?.route_code || routeName).trim();
    const routeCode = slugifyRouteCode(rawCode);
    const corridorCode = String(req.body?.corridor_code || 'HUB').trim().toUpperCase();
    const busId = req.body?.bus_id ? Number(req.body.bus_id) : null;
    const busRow = busId ? buses.find((b: any) => Number(b.id) === busId) : null;
    const defaultBusCode = req.body?.default_bus_code
      ? String(req.body.default_bus_code).trim().toUpperCase()
      : busRow?.bus_code
      ? String(busRow.bus_code).trim()
      : null;

    if (!routeName || routeName.length < 2 || !routeCode) {
      res.status(400).json({ error: 'Valid route_name is required (min 2 characters)' });
      return;
    }

    const existing = db.prepare('SELECT * FROM shuttle_route_qrs WHERE route_code = ?').get(routeCode) as any;
    const token = generateQrToken();
    let qrId: number;

    if (existing) {
      if (Number(existing.is_active) === 1) {
        res.status(409).json({ error: `Active Route QR for "${routeCode}" already exists. Use Regenerate to rotate its QR token.` });
        return;
      }
      const nextVersion = Number(existing.qr_version || 1) + 1;
      const nextCode = `GF-ROUTE:${routeCode}:V${nextVersion}-${token}`;
      db.prepare(
        `UPDATE shuttle_route_qrs
         SET route_name = ?, corridor_code = ?, default_bus_code = ?, bus_id = ?,
             qr_version = ?, qr_token = ?, route_qr_code = ?, is_active = 1,
             regenerated_by = ?, regenerated_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      ).run(routeName, corridorCode, defaultBusCode, busRow ? Number(busRow.id) : null, nextVersion, token, nextCode, req.user!.id, existing.id);
      qrId = Number(existing.id);
    } else {
      const nextCode = `GF-ROUTE:${routeCode}:V1-${token}`;
      const ins = db
        .prepare(
          `INSERT INTO shuttle_route_qrs (
            route_code, route_name, corridor_code, default_bus_code, bus_id,
            qr_version, qr_token, route_qr_code, is_active, regenerated_by, regenerated_at
          ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 1, ?, datetime('now'))`
        )
        .run(routeCode, routeName, corridorCode, defaultBusCode, busRow ? Number(busRow.id) : null, token, nextCode, req.user!.id);
      qrId = Number(ins.lastInsertRowid);
    }

    const { activeQrs } = syncAndLoadRouteQrs(db, corridors, stops, buses);
    const created = activeQrs.find((q) => q.id === qrId) || null;
    recordAudit(db, req.user!, 'SHUTTLE_ROUTE_QR_CREATED', 'SHUTTLE_ROUTE_QR', qrId, null, created);
    liveEvents.emit('update', { type: 'SHUTTLE_ROUTE_QRS_UPDATED', qrId });
    res.status(201).json({ routeQr: created, routeQrs: activeQrs });
  });

  // System Admin & FM: Regenerate (Rotate) a Route/Bus QR — immediately invalidates the old printed QR!
  app.post('/api/shuttle/route-qrs/:id/regenerate', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    syncAndLoadRouteQrs(db, corridors, stops, buses);

    const qrId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_route_qrs WHERE id = ?').get(qrId) as any;
    if (!existing || Number(existing.is_active) !== 1) {
      res.status(404).json({ error: 'Active Route QR not found' });
      return;
    }

    const nextVersion = Number(existing.qr_version || 1) + 1;
    const nextToken = generateQrToken();
    const routeName = req.body?.route_name ? String(req.body.route_name).trim().toUpperCase() : String(existing.route_name);
    const corridorCode = req.body?.corridor_code ? String(req.body.corridor_code).trim().toUpperCase() : String(existing.corridor_code);
    const hasBusIdField = req.body && Object.prototype.hasOwnProperty.call(req.body, 'bus_id');
    const busId = hasBusIdField ? (req.body.bus_id ? Number(req.body.bus_id) : null) : existing.bus_id ? Number(existing.bus_id) : null;
    const busRow = busId ? buses.find((b: any) => Number(b.id) === busId) : null;
    const defaultBusCode = req.body?.default_bus_code !== undefined
      ? req.body.default_bus_code
        ? String(req.body.default_bus_code).trim().toUpperCase()
        : null
      : busRow?.bus_code
      ? String(busRow.bus_code).trim()
      : existing.default_bus_code || null;

    const nextQrCode = `GF-ROUTE:${String(existing.route_code).toUpperCase()}:V${nextVersion}-${nextToken}`;
    db.prepare(
      `UPDATE shuttle_route_qrs
       SET route_name = ?, corridor_code = ?, default_bus_code = ?, bus_id = ?,
           qr_version = ?, qr_token = ?, route_qr_code = ?,
           regenerated_by = ?, regenerated_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ?`
    ).run(routeName, corridorCode, defaultBusCode, busRow ? Number(busRow.id) : null, nextVersion, nextToken, nextQrCode, req.user!.id, qrId);

    const { activeQrs } = syncAndLoadRouteQrs(db, corridors, stops, buses);
    const updated = activeQrs.find((q) => q.id === qrId) || null;
    recordAudit(
      db,
      req.user!,
      'SHUTTLE_ROUTE_QR_REGENERATED',
      'SHUTTLE_ROUTE_QR',
      qrId,
      { route_qr_code: existing.route_qr_code, qr_version: existing.qr_version },
      { route_qr_code: nextQrCode, qr_version: nextVersion }
    );
    liveEvents.emit('update', { type: 'SHUTTLE_ROUTE_QRS_UPDATED', qrId });
    res.json({
      success: true,
      invalidatedQrCode: existing.route_qr_code,
      routeQr: updated,
      routeQrs: activeQrs,
    });
  });

  // System Admin & FM: Delete (Deactivate) a Route/Bus QR — immediately blocks future scans/uploads!
  app.delete('/api/shuttle/route-qrs/:id', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    syncAndLoadRouteQrs(db, corridors, stops, buses);

    const qrId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_route_qrs WHERE id = ?').get(qrId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Route QR not found' });
      return;
    }

    db.prepare("UPDATE shuttle_route_qrs SET is_active = 0, updated_at = datetime('now') WHERE id = ?").run(qrId);
    const { activeQrs } = syncAndLoadRouteQrs(db, corridors, stops, buses);
    recordAudit(db, req.user!, 'SHUTTLE_ROUTE_QR_DELETED', 'SHUTTLE_ROUTE_QR', qrId, existing, { is_active: 0 });
    liveEvents.emit('update', { type: 'SHUTTLE_ROUTE_QRS_UPDATED', qrId });
    res.json({ success: true, deletedId: qrId, routeQrs: activeQrs });
  });

  // Passenger Proximity Status (checks 150m GPS radius to assigned bus & detects wrong-bus conflict)
  app.get('/api/shuttle/passenger/proximity-status', requireAuth, requireRoles(['EMP', 'ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const passengerLat = Number(req.query.lat);
    const passengerLon = Number(req.query.lon);
    const serviceDate = String(req.query.service_date || getTodayWibDateStr()).trim();

    if (
      !Number.isFinite(passengerLat) ||
      !Number.isFinite(passengerLon) ||
      passengerLat < -11.5 ||
      passengerLat > 6.5 ||
      passengerLon < 94.5 ||
      passengerLon > 141.5
    ) {
      res.status(400).json({ error: 'Valid passenger GPS coordinates (lat, lon) are required' });
      return;
    }

    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    const stopMap = new Map<number, ShuttleStopRecord>(stops.map((s) => [Number(s.id), s]));
    const { activeQrs } = syncAndLoadRouteQrs(db, corridors, stops, buses);

    const orders = db
      .prepare(
        `SELECT o.*, w.service_date, w.departure_time, w.direction,
                r.bus_id as assigned_bus_id, r.bus_code as assigned_bus_code,
                r.route_label as assigned_route_label, r.corridor_code as assigned_corridor_code,
                r.stop_ids_json as assigned_stop_ids_json
         FROM shuttle_orders o
         JOIN shuttle_waves w ON w.id = o.wave_id
         LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
         WHERE o.user_id = ? AND w.service_date = ? AND o.status NOT IN ('CANCELLED', 'WAITLISTED')
         ORDER BY w.departure_time ASC`
      )
      .all(user.id, serviceDate) as Array<any>;

    const items = orders.map((order) => ({
      order_id: Number(order.id),
      attendance_status: String(order.attendance_status || 'PENDING').toUpperCase(),
      ...evaluatePassengerBusProximity({
        db,
        order,
        passengerLat,
        passengerLon,
        buses,
        activeQrs,
        stopMap,
      }),
    }));

    res.json({
      service_date: serviceDate,
      radius_m: PROXIMITY_BOARDING_RADIUS_M,
      items,
    });
  });

  // Passenger 1-Tap GPS Proximity Express Boarding (strictly verified <= 150m to assigned bus, zero wrong-bus conflict)
  app.post('/api/shuttle/passenger/proximity-board', requireAuth, requireRoles(['EMP', 'ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const requestedOrderId = req.body?.order_id ? Number(req.body.order_id) : null;
    const serviceDate = String(req.body?.service_date || getTodayWibDateStr()).trim();
    const passengerLat = Number(req.body?.passenger_lat ?? req.body?.lat);
    const passengerLon = Number(req.body?.passenger_lon ?? req.body?.lon);

    if (
      !Number.isFinite(passengerLat) ||
      !Number.isFinite(passengerLon) ||
      passengerLat < -11.5 ||
      passengerLat > 6.5 ||
      passengerLon < 94.5 ||
      passengerLon > 141.5
    ) {
      res.status(400).json({ error: 'Live passenger GPS coordinates are required for proximity boarding.' });
      return;
    }

    const activeOrders = (
      requestedOrderId
        ? db
            .prepare(
              `SELECT o.*, w.service_date, w.departure_time, w.direction,
                      r.bus_id as assigned_bus_id, r.bus_code as assigned_bus_code,
                      r.route_label as assigned_route_label, r.corridor_code as assigned_corridor_code,
                      r.stop_ids_json as assigned_stop_ids_json
               FROM shuttle_orders o
               JOIN shuttle_waves w ON w.id = o.wave_id
               LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
               WHERE o.id = ? AND o.user_id = ? AND o.status NOT IN ('CANCELLED', 'WAITLISTED')`
            )
            .all(requestedOrderId, user.id)
        : db
            .prepare(
              `SELECT o.*, w.service_date, w.departure_time, w.direction,
                      r.bus_id as assigned_bus_id, r.bus_code as assigned_bus_code,
                      r.route_label as assigned_route_label, r.corridor_code as assigned_corridor_code,
                      r.stop_ids_json as assigned_stop_ids_json
               FROM shuttle_orders o
               JOIN shuttle_waves w ON w.id = o.wave_id
               LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
               WHERE o.user_id = ? AND w.service_date = ? AND o.status NOT IN ('CANCELLED', 'WAITLISTED')
               ORDER BY CASE WHEN o.attendance_status = 'PENDING' THEN 0 ELSE 1 END, w.departure_time ASC`
            )
            .all(user.id, serviceDate)
    ) as Array<any>;

    if (activeOrders.length === 0) {
      res.status(404).json({ error: 'No active shuttle bus booking found for proximity boarding.' });
      return;
    }

    const order = activeOrders[0];
    const alreadyBoarded = String(order.attendance_status || '').toUpperCase() === 'BOARDED';
    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    const stopMap = new Map<number, ShuttleStopRecord>(stops.map((s) => [Number(s.id), s]));
    const { activeQrs } = syncAndLoadRouteQrs(db, corridors, stops, buses);

    const prox = evaluatePassengerBusProximity({
      db,
      order,
      passengerLat,
      passengerLon,
      buses,
      activeQrs,
      stopMap,
    });

    if (prox.wrong_bus_conflict) {
      res.status(409).json({
        error: prox.conflict_reason || 'Wrong bus proximity detected! You must be inside or beside your booked bus.',
        wrongBusProximity: true,
        proximity: prox,
      });
      return;
    }

    if (!alreadyBoarded && !prox.within_proximity) {
      const distText =
        prox.distance_to_assigned_bus_m !== null
          ? `${prox.distance_to_assigned_bus_m}m away from Bus ${prox.assigned_bus_code || 'Assigned Bus'}`
          : `Bus ${prox.assigned_bus_code || 'Assigned Bus'} live GPS is currently offline`;
      res.status(403).json({
        error: `Proximity boarding requires being within ${PROXIMITY_BOARDING_RADIUS_M}m of your assigned bus (${distText}). Please move closer or scan the Bus QR with your camera.`,
        proximityBlocked: true,
        proximity: prox,
      });
      return;
    }

    if (!alreadyBoarded) {
      db.prepare(
        `UPDATE shuttle_orders
         SET attendance_status = 'BOARDED', boarded_at = datetime('now'), status = 'BOARDED',
             boarding_method = 'GPS_EXPRESS', boarding_distance_m = ?, boarding_lat = ?, boarding_lon = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(prox.distance_to_assigned_bus_m, passengerLat, passengerLon, order.id);

      recordAudit(db, user, 'SHUTTLE_PASSENGER_BOARDED_BY_GPS_EXPRESS', 'SHUTTLE_ORDER', Number(order.id), null, {
        bus_code: prox.assigned_bus_code,
        distance_m: prox.distance_to_assigned_bus_m,
        radius_m: PROXIMITY_BOARDING_RADIUS_M,
        run_id: order.assigned_run_id || null,
      });
      liveEvents.emit('update', {
        type: 'SHUTTLE_ATTENDANCE_UPDATED',
        runId: order.assigned_run_id || null,
        orderId: Number(order.id),
      });
    }

    const updatedOrder = db
      .prepare(
        `SELECT o.*, r.bus_code as assigned_bus_code, r.route_label as assigned_route_label
         FROM shuttle_orders o
         LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
         WHERE o.id = ?`
      )
      .get(order.id);

    res.json({
      success: true,
      alreadyBoarded,
      boarding_method: 'GPS_EXPRESS',
      boarding_distance_m: prox.distance_to_assigned_bus_m,
      order: updatedOrder,
      proximity: prox,
    });
  });

  app.post('/api/shuttle/passenger/scan-route-qr', requireAuth, requireRoles(['EMP', 'ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const rawQr = String(req.body?.route_qr_code || req.body?.qr_code || '').trim();
    const serviceDate = String(req.body?.service_date || getTodayWibDateStr()).trim();
    const requestedOrderId = req.body?.order_id ? Number(req.body.order_id) : null;
    const boardingMethodRaw = String(req.body?.boarding_method || 'QR_CAMERA').trim().toUpperCase();
    const boardingMethod: 'QR_CAMERA' | 'QR_UPLOAD' = boardingMethodRaw === 'QR_UPLOAD' ? 'QR_UPLOAD' : 'QR_CAMERA';
    const passengerLat = req.body?.passenger_lat !== undefined && req.body?.passenger_lat !== null ? Number(req.body.passenger_lat) : NaN;
    const passengerLon = req.body?.passenger_lon !== undefined && req.body?.passenger_lon !== null ? Number(req.body.passenger_lon) : NaN;
    const hasPassengerGps =
      Number.isFinite(passengerLat) &&
      Number.isFinite(passengerLon) &&
      passengerLat >= -11.5 &&
      passengerLat <= 6.5 &&
      passengerLon >= 94.5 &&
      passengerLon <= 141.5;

    if (!rawQr) {
      res.status(400).json({ error: 'Route QR code is required' });
      return;
    }

    if (boardingMethod === 'QR_UPLOAD' && !hasPassengerGps) {
      res.status(400).json({
        error: 'Live passenger GPS is required to upload a Bus QR image (must be within 150m of your assigned bus).',
        proximityRequired: true,
      });
      return;
    }

    const { corridors, stops, buses } = loadShuttleCatalogRows(db);
    const stopMap = new Map<number, ShuttleStopRecord>(stops.map((s) => [Number(s.id), s]));
    const { activeQrs, allQrs } = syncAndLoadRouteQrs(db, corridors, stops, buses);
    const nonHubCorridors = corridors.filter((c) => String(c.code || '').toUpperCase() !== 'HUB');

    const rawUpper = rawQr.toUpperCase().trim();

    // Parse versioned or unversioned GF-ROUTE payload:
    //   e.g. "GF-ROUTE:CAKUNG:V2-7K3M9Q" -> baseCode = "CAKUNG", suppliedVersionToken = "V2-7K3M9Q"
    //   or legacy v1: "GF-ROUTE:CAKUNG"  -> baseCode = "CAKUNG", suppliedVersionToken = null
    const strippedPrefix = rawUpper.replace(/^GF-ROUTE:/, '').trim();
    const versionSplitMatch = strippedPrefix.match(/^([A-Z0-9_]+):(V(\d+)-[A-Z0-9]+)$/);
    const baseCodeNorm = versionSplitMatch ? versionSplitMatch[1] : slugifyRouteCode(strippedPrefix);
    const suppliedVersionTag = versionSplitMatch ? versionSplitMatch[2] : null;

    // 1. Exact match against active system-generated Route QRs first
    let matchedRoute = activeQrs.find((r) => r.route_qr_code.toUpperCase() === rawUpper);

    // 2. Check if the scanned QR corresponds to a DELETED or REGENERATED (rotated/expired) Route QR!
    if (!matchedRoute) {
      const sameRouteRow = allQrs.find(
        (r) =>
          r.route_code === baseCodeNorm ||
          slugifyRouteCode(r.route_name) === baseCodeNorm ||
          r.route_qr_code.toUpperCase() === rawUpper
      );

      if (sameRouteRow) {
        if (sameRouteRow.is_active !== 1) {
          res.status(410).json({
            error: `Route QR for ${sameRouteRow.route_name} has been deleted by Fleet Manager/Admin and is no longer valid.`,
            qrDeleted: true,
          });
          return;
        }
        // If Admin/FM regenerated (qr_version >= 2) OR the caller supplied a stale/mismatched version token -> REJECT!
        if (sameRouteRow.qr_version >= 2 || (suppliedVersionTag && sameRouteRow.route_qr_code.toUpperCase() !== rawUpper)) {
          res.status(409).json({
            error: `This Route QR for ${sameRouteRow.route_name} has expired because Fleet Manager/Admin regenerated a fresh QR (v${sameRouteRow.qr_version}). Please scan or upload the latest QR generated by the system.`,
            qrExpired: true,
            currentVersion: sameRouteRow.qr_version,
          });
          return;
        }
        // If QR_UPLOAD, require exact system-generated route_qr_code (no fuzzy text!)
        if (boardingMethod === 'QR_UPLOAD') {
          if (sameRouteRow.route_qr_code.toUpperCase() !== rawUpper) {
            res.status(400).json({
              error: 'Only an exact, fresh system-generated Bus Route QR image may be uploaded.',
              invalidSystemQr: true,
            });
            return;
          }
        }
        matchedRoute = sameRouteRow;
      }
    }

    // 3. For QR_UPLOAD: strictly ONLY accept verified active system-generated QRs (prevent fake/forged manifests!)
    if (boardingMethod === 'QR_UPLOAD' && !matchedRoute) {
      res.status(404).json({
        error: `Uploaded QR "${rawQr}" is not an active system-generated GalaxyFleet Bus QR. Only fresh system-generated QRs are accepted.`,
        invalidSystemQr: true,
      });
      return;
    }

    // 4. For camera/manual scan: allow backward-compatible macro-corridor match when route isn't deleted/rotated
    let matchedCorridorOnly: ShuttleCorridorRecord | undefined;
    if (!matchedRoute) {
      matchedCorridorOnly = nonHubCorridors.find(
        (c) => String(c.code).toUpperCase() === strippedPrefix || String(c.code).toUpperCase() === baseCodeNorm
      );
    }

    if (!matchedRoute && !matchedCorridorOnly && baseCodeNorm.length >= 3 && !suppliedVersionTag) {
      matchedRoute = activeQrs.find((r) => {
        if (r.qr_version >= 2) return false; // Never fuzzy-match rotated QRs
        const hay = `${r.route_code} ${r.route_name} ${r.default_bus_code || ''}`.toUpperCase();
        return hay.includes(strippedPrefix) || slugifyRouteCode(hay).includes(baseCodeNorm);
      });
      if (!matchedRoute) {
        matchedCorridorOnly = nonHubCorridors.find((c) => {
          const hay = `${c.code} ${c.name}`.toUpperCase();
          return hay.includes(strippedPrefix) || slugifyRouteCode(hay).includes(baseCodeNorm);
        });
      }
    }

    if (!matchedRoute && !matchedCorridorOnly) {
      res.status(404).json({ error: `Route QR "${rawQr}" is not recognized. Please scan an official GalaxyFleet Route QR.` });
      return;
    }

    const scannedRouteCode = matchedRoute ? matchedRoute.route_code : String(matchedCorridorOnly!.code).toUpperCase();
    const scannedRouteName = matchedRoute ? matchedRoute.route_name : matchedCorridorOnly!.name;
    const scannedCorridorCode = matchedRoute ? matchedRoute.corridor_code : String(matchedCorridorOnly!.code).toUpperCase();
    const scannedQrCode = matchedRoute ? matchedRoute.route_qr_code : `GF-ROUTE:${scannedRouteCode}`;

    // Load passenger's active bookings for the service date (or specific order_id)
    const activeOrders = (
      requestedOrderId
        ? db
            .prepare(
              `SELECT o.*, w.service_date, w.departure_time, w.direction,
                      r.bus_id as assigned_bus_id, r.bus_code as assigned_bus_code, r.route_label as assigned_route_label,
                      r.corridor_code as assigned_corridor_code, r.stop_ids_json as assigned_stop_ids_json,
                      ps.name as pickup_stop_name, ds.name as dropoff_stop_name
               FROM shuttle_orders o
               JOIN shuttle_waves w ON w.id = o.wave_id
               LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
               JOIN shuttle_stops ps ON ps.id = o.pickup_stop_id
               JOIN shuttle_stops ds ON ds.id = o.dropoff_stop_id
               WHERE o.id = ? AND o.user_id = ? AND o.status NOT IN ('CANCELLED', 'WAITLISTED')`
            )
            .all(requestedOrderId, user.id)
        : db
            .prepare(
              `SELECT o.*, w.service_date, w.departure_time, w.direction,
                      r.bus_id as assigned_bus_id, r.bus_code as assigned_bus_code, r.route_label as assigned_route_label,
                      r.corridor_code as assigned_corridor_code, r.stop_ids_json as assigned_stop_ids_json,
                      ps.name as pickup_stop_name, ds.name as dropoff_stop_name
               FROM shuttle_orders o
               JOIN shuttle_waves w ON w.id = o.wave_id
               LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
               JOIN shuttle_stops ps ON ps.id = o.pickup_stop_id
               JOIN shuttle_stops ds ON ds.id = o.dropoff_stop_id
               WHERE o.user_id = ? AND w.service_date = ? AND o.status NOT IN ('CANCELLED', 'WAITLISTED')
               ORDER BY CASE WHEN o.attendance_status = 'PENDING' THEN 0 ELSE 1 END, w.departure_time ASC`
            )
            .all(user.id, serviceDate)
    ) as Array<any>;

    if (activeOrders.length === 0) {
      res.status(404).json({
        error: 'You have no active shuttle bus booking for this date. Please book a seat first before scanning.',
      });
      return;
    }

    const orderMatchesScannedQr = (o: any): boolean => {
      const targetStopId = o.direction === 'OUTBOUND' ? Number(o.dropoff_stop_id) : Number(o.pickup_stop_id);
      const targetStop = stopMap.get(targetStopId) as any;
      const runStopIds = parseJsonArray<number>(o.assigned_stop_ids_json, []);

      if (matchedRoute) {
        const targetSubCode = slugifyRouteCode(targetStop?.sub_route_code);
        const targetSubLabel = slugifyRouteCode(targetStop?.sub_route_label);
        const routeNameSlug = slugifyRouteCode(matchedRoute.route_name);

        if (o.assigned_run_id) {
          const assignedLabelSlug = slugifyRouteCode(o.assigned_route_label);
          if (matchedRoute.bus_id && o.assigned_bus_id && Number(matchedRoute.bus_id) === Number(o.assigned_bus_id)) {
            return true;
          }
          if (
            matchedRoute.default_bus_code &&
            slugifyRouteCode(o.assigned_bus_code) === slugifyRouteCode(matchedRoute.default_bus_code)
          ) {
            return true;
          }
          if (
            assignedLabelSlug &&
            (assignedLabelSlug.includes(matchedRoute.route_code) ||
              (routeNameSlug.length >= 3 && assignedLabelSlug.includes(routeNameSlug)))
          ) {
            return true;
          }
          for (const sid of runStopIds) {
            const st = stopMap.get(Number(sid)) as any;
            if (!st || st.is_hub) continue;
            if (
              slugifyRouteCode(st.sub_route_code) === matchedRoute.route_code ||
              slugifyRouteCode(st.sub_route_label) === matchedRoute.route_code
            ) {
              return true;
            }
          }
          return false;
        }

        if (targetSubCode === matchedRoute.route_code || targetSubLabel === matchedRoute.route_code) {
          return true;
        }
        if (
          !targetSubCode &&
          String(targetStop?.corridor_code || '').toUpperCase() === matchedRoute.corridor_code
        ) {
          return true;
        }
        return false;
      }

      if (String(o.assigned_corridor_code || '').toUpperCase() === scannedCorridorCode) return true;
      const targetStopCorridor = String(targetStop?.corridor_code || '').toUpperCase();
      if (targetStopCorridor === scannedCorridorCode) return true;
      for (const sid of runStopIds) {
        const st = stopMap.get(Number(sid));
        if (st && !st.is_hub && String(st.corridor_code || '').toUpperCase() === scannedCorridorCode) return true;
      }
      return false;
    };

    const matchedOrder =
      activeOrders.find((o) => orderMatchesScannedQr(o) && String(o.attendance_status || 'PENDING').toUpperCase() !== 'BOARDED') ||
      activeOrders.find((o) => orderMatchesScannedQr(o));

    if (!matchedOrder) {
      const first = activeOrders[0];
      const bookedStopLabel = first.direction === 'INBOUND' ? first.pickup_stop_name : first.dropoff_stop_name;
      const bookedLabel = first.assigned_route_label || bookedStopLabel;
      res.status(409).json({
        error: `Wrong bus route! You scanned ${scannedRouteName}, but your booking is for ${bookedLabel} (${first.assigned_bus_code || 'Assigned Bus'}).`,
        wrongRoute: true,
        scannedRouteCode,
        scannedRouteName,
        scannedCorridorCode,
        scannedCorridorName: scannedRouteName,
        bookedBusCode: first.assigned_bus_code || null,
        bookedRouteLabel: bookedLabel || null,
      });
      return;
    }

    // Anti-Fraud 150m GPS Proximity & Same-Bus Verification:
    // - Strictly REQUIRED for QR_UPLOAD (blocks uploading from home or uploading another bus's QR while inside Cakung Bus!)
    // - Also enforced if GPS is supplied on QR_CAMERA and a wrong-bus conflict is detected
    let boardingDistanceM: number | null = null;
    if (hasPassengerGps) {
      const prox = evaluatePassengerBusProximity({
        db,
        order: matchedOrder,
        passengerLat,
        passengerLon,
        buses,
        activeQrs,
        stopMap,
      });
      boardingDistanceM = prox.distance_to_assigned_bus_m;

      if (prox.wrong_bus_conflict) {
        res.status(409).json({
          error: prox.conflict_reason || 'Wrong bus proximity detected! You cannot upload or scan another bus QR while inside a different bus.',
          wrongBusProximity: true,
          proximity: prox,
        });
        return;
      }

      if (boardingMethod === 'QR_UPLOAD' && !prox.within_proximity) {
        const distText =
          prox.distance_to_assigned_bus_m !== null
            ? `${prox.distance_to_assigned_bus_m}m away from Bus ${prox.assigned_bus_code || 'Assigned Bus'}`
            : `Bus ${prox.assigned_bus_code || 'Assigned Bus'} GPS is currently offline`;
        res.status(403).json({
          error: `QR Upload is only open within ${PROXIMITY_BOARDING_RADIUS_M}m of your assigned bus (${distText}). Please move closer to your bus or scan live with your camera.`,
          proximityBlocked: true,
          proximity: prox,
        });
        return;
      }
    }

    const alreadyBoarded = String(matchedOrder.attendance_status || '').toUpperCase() === 'BOARDED';
    if (!alreadyBoarded) {
      db.prepare(
        `UPDATE shuttle_orders
         SET attendance_status = 'BOARDED', boarded_at = datetime('now'), status = 'BOARDED',
             boarding_method = ?, boarding_distance_m = ?, boarding_lat = ?, boarding_lon = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        boardingMethod,
        boardingDistanceM,
        hasPassengerGps ? passengerLat : null,
        hasPassengerGps ? passengerLon : null,
        matchedOrder.id
      );

      recordAudit(
        db,
        user,
        boardingMethod === 'QR_UPLOAD' ? 'SHUTTLE_PASSENGER_BOARDED_BY_QR_UPLOAD' : 'SHUTTLE_PASSENGER_BOARDED_BY_ROUTE_QR',
        'SHUTTLE_ORDER',
        Number(matchedOrder.id),
        null,
        {
          route_qr_code: scannedQrCode,
          route_code: scannedRouteCode,
          corridor_code: scannedCorridorCode,
          boarding_method: boardingMethod,
          boarding_distance_m: boardingDistanceM,
          run_id: matchedOrder.assigned_run_id || null,
        }
      );
      liveEvents.emit('update', {
        type: 'SHUTTLE_ATTENDANCE_UPDATED',
        runId: matchedOrder.assigned_run_id || null,
        orderId: Number(matchedOrder.id),
      });
    }

    const updatedOrder = db
      .prepare(
        `SELECT o.*, r.bus_code as assigned_bus_code, r.route_label as assigned_route_label
         FROM shuttle_orders o
         LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
         WHERE o.id = ?`
      )
      .get(matchedOrder.id);

    res.json({
      success: true,
      alreadyBoarded,
      boarding_method: boardingMethod,
      boarding_distance_m: boardingDistanceM,
      order: updatedOrder,
      route: {
        code: scannedRouteCode,
        name: scannedRouteName,
        corridor_code: scannedCorridorCode,
        route_qr_code: scannedQrCode,
        qr_version: matchedRoute?.qr_version || 1,
      },
      corridor: {
        code: scannedRouteCode,
        name: scannedRouteName,
        route_qr_code: scannedQrCode,
      },
    });
  });

  // 13. Live Shuttle Bus GPS Positions (for Employees, PIC Console & Admin Fleet Map)
  app.get('/api/shuttle/live-positions', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const privileged = isPrivilegedRole(user);
    const serviceDate = String(req.query.service_date || getTodayWibDateStr()).trim();

    const rows = db
      .prepare(
        `SELECT sb.*,
                COALESCE(r.driver_user_id, sb.driver_user_id) as effective_driver_user_id,
                r.driver_user_id as run_driver_user_id,
                u.nickname as driver_name,
                u.group_username as driver_username,
                COALESCE(NULLIF(TRIM(u.contact_number), ''), '') as driver_phone,
                r.id as active_run_id,
                r.seat_capacity as active_seat_capacity,
                r.replacement_plate as run_replacement_plate,
                r.route_label as active_route_label,
                r.trip_status as active_trip_status,
                r.incident_status as active_incident_status,
                r.delay_minutes as active_delay_minutes,
                r.delay_reason as active_delay_reason,
                r.stop_ids_json as active_stop_ids_json,
                w.departure_time as active_departure_time,
                w.direction as active_direction
         FROM shuttle_buses sb
         LEFT JOIN shuttle_schedule_runs r ON r.bus_id = sb.id AND r.status = 'PUBLISHED' AND r.trip_status IN ('IN_PROGRESS', 'SCHEDULED')
         LEFT JOIN shuttle_waves w ON w.id = r.wave_id AND w.service_date = ?
         LEFT JOIN users u ON u.id = COALESCE(r.driver_user_id, sb.driver_user_id)
         WHERE sb.is_active = 1
         ORDER BY sb.id ASC`
      )
      .all(serviceDate) as Array<any>;

    // Deduplicate by bus id (prioritize IN_PROGRESS run)
    const byBus = new Map<number, any>();
    for (const row of rows) {
      const prev = byBus.get(Number(row.id));
      if (!prev || (row.active_trip_status === 'IN_PROGRESS' && prev.active_trip_status !== 'IN_PROGRESS')) {
        byBus.set(Number(row.id), row);
      }
    }

    const buses = Array.from(byBus.values())
      .filter((b) => privileged || Number(b.is_online) === 1 || b.active_run_id != null)
      .map((b) => ({
        id: b.id,
        bus_code: b.bus_code,
        vendor_name: b.vendor_name,
        bus_category: b.bus_category,
        seat_capacity: Number(b.active_seat_capacity || b.seat_capacity || 45),
        registration_plate: b.registration_plate,
        effective_plate: b.run_replacement_plate || b.replacement_plate || b.registration_plate,
        default_route_label: b.default_route_label,
        is_online: Number(b.is_online || 0),
        last_lat: b.last_lat,
        last_lon: b.last_lon,
        last_gps_at: b.last_gps_at,
        last_phone_state: b.last_phone_state,
        driver_user_id: b.effective_driver_user_id ? Number(b.effective_driver_user_id) : null,
        run_driver_user_id: b.run_driver_user_id ? Number(b.run_driver_user_id) : null,
        is_flexible_driver_override: b.run_driver_user_id != null && Number(b.run_driver_user_id) !== Number(b.driver_user_id || 0),
        driver_name: b.driver_name || null,
        driver_phone: privileged ? b.driver_phone || '' : '',
        active_run_id: b.active_run_id || null,
        active_route_label: b.active_route_label || b.default_route_label,
        active_trip_status: b.active_trip_status || 'IDLE',
        active_incident_status: b.active_incident_status || 'NORMAL',
        active_delay_minutes: Number(b.active_delay_minutes || 0),
        active_delay_reason: b.active_delay_reason || null,
        active_departure_time: b.active_departure_time || null,
        active_direction: b.active_direction || null,
        active_stop_ids: parseJsonArray<number>(b.active_stop_ids_json, []),
      }));

    res.json({ buses });
  });

  // 13b. Passenger Live Bus Tracking (Every booked passenger tracks their exact assigned bus, driver, ETA & GPS)
  app.get('/api/shuttle/my-bus-tracking', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const serviceDate = String(req.query.service_date || getTodayWibDateStr()).trim();
    const orderIdFilter = req.query.order_id ? Number(req.query.order_id) : null;

    const { stops } = loadShuttleCatalogRows(db);
    const stopById = new Map<number, ShuttleStopRecord>(stops.map((s) => [s.id, s]));

    const orderRows = db
      .prepare(
        `SELECT o.*,
                w.service_date, w.departure_time, w.direction, w.shift_code, w.title as wave_title, w.status as wave_status,
                r.id as run_id, r.bus_id as run_bus_id, r.bus_code as run_bus_code, r.route_label as run_route_label,
                r.seat_capacity as run_seat_capacity, r.trip_status as run_trip_status, r.status as run_status,
                r.incident_status as run_incident_status, r.delay_minutes as run_delay_minutes,
                r.delay_reason as run_delay_reason, r.incident_reported_at as run_incident_reported_at,
                r.stop_ids_json as run_stop_ids_json, r.reached_stop_ids_json as run_reached_stop_ids_json,
                r.geometry_json as run_geometry_json, r.replacement_plate as run_replacement_plate,
                r.driver_user_id as run_driver_user_id, r.started_at as run_started_at, r.completed_at as run_completed_at,
                sb.vendor_name as bus_vendor_name, sb.bus_category as bus_category,
                sb.registration_plate as bus_registration_plate, sb.replacement_plate as bus_replacement_plate,
                sb.seat_capacity as bus_seat_capacity, sb.driver_user_id as bus_default_driver_user_id,
                sb.is_online as bus_is_online, sb.last_lat as bus_last_lat, sb.last_lon as bus_last_lon, sb.last_gps_at as bus_last_gps_at,
                COALESCE(r.driver_user_id, sb.driver_user_id) as effective_driver_user_id,
                du.nickname as driver_name,
                COALESCE(NULLIF(TRIM(du.contact_number), ''), '') as driver_phone
         FROM shuttle_orders o
         JOIN shuttle_waves w ON w.id = o.wave_id
         LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
         LEFT JOIN shuttle_buses sb ON sb.id = r.bus_id
         LEFT JOIN users du ON du.id = COALESCE(r.driver_user_id, sb.driver_user_id)
         WHERE o.user_id = ? AND w.service_date = ? AND o.status != 'CANCELLED'
         ${orderIdFilter ? 'AND o.id = ?' : ''}
         ORDER BY w.departure_time ASC, o.id ASC`
      )
      .all(...(orderIdFilter ? [user.id, serviceDate, orderIdFilter] : [user.id, serviceDate])) as Array<any>;

    const nowMs = Date.now();
    const trackedOrders = orderRows.map((row) => {
      const pickupStop = stopById.get(Number(row.pickup_stop_id)) || null;
      const dropoffStop = stopById.get(Number(row.dropoff_stop_id)) || null;
      const targetStop = row.direction === 'INBOUND' ? pickupStop : dropoffStop;

      const stopIds = parseJsonArray<number>(row.run_stop_ids_json, []);
      const reachedStopIds = parseJsonArray<number>(row.run_reached_stop_ids_json, []);
      const orderedStops = stopIds
        .map((id, idx) => {
          const st = stopById.get(id);
          if (!st) return null;
          return {
            id: st.id,
            code: st.code,
            name: st.name,
            road_name: st.road_name,
            lat: st.latitude,
            lon: st.longitude,
            stop_index: idx,
            is_reached: reachedStopIds.includes(st.id),
            is_my_stop: targetStop ? st.id === targetStop.id : false,
          };
        })
        .filter(Boolean) as Array<any>;

      const remainingStops = orderedStops.filter((s) => !s.is_reached);
      const nextStop = remainingStops[0] || null;

      const lat = row.bus_last_lat != null ? Number(row.bus_last_lat) : null;
      const lon = row.bus_last_lon != null ? Number(row.bus_last_lon) : null;
      const hasCoords = lat !== null && lon !== null && Number.isFinite(lat) && Number.isFinite(lon);

      let freshnessSeconds: number | null = null;
      if (row.bus_last_gps_at) {
        const ts = Date.parse(String(row.bus_last_gps_at));
        if (!Number.isNaN(ts)) {
          freshnessSeconds = Math.max(0, Math.round((nowMs - ts) / 1000));
        }
      }

      const isOnline = Number(row.bus_is_online || 0) === 1;
      const gpsStatus: 'LIVE' | 'STALE' | 'OFFLINE' =
        isOnline && hasCoords && (freshnessSeconds === null || freshnessSeconds <= 300)
          ? 'LIVE'
          : hasCoords
          ? 'STALE'
          : 'OFFLINE';

      let distanceToMyStopKm: number | null = null;
      let etaToMyStopMinutes: number | null = null;
      if (hasCoords && targetStop) {
        const directKm = haversineKmLocal(lat!, lon!, Number(targetStop.latitude), Number(targetStop.longitude));
        const roadKm = Number((directKm * 1.25).toFixed(2));
        distanceToMyStopKm = roadKm;
        etaToMyStopMinutes = Math.max(1, Math.round((roadKm / 32) * 60));
      }

      const paxCount = row.run_id
        ? (
            db
              .prepare("SELECT COALESCE(SUM(passenger_count), 0) as c FROM shuttle_orders WHERE assigned_run_id = ? AND status != 'CANCELLED'")
              .get(Number(row.run_id)) as { c: number }
          ).c
        : 0;

      return {
        order_id: Number(row.id),
        ticket_code: row.ticket_code || null,
        status: row.status,
        waitlist_position: row.waitlist_position != null ? Number(row.waitlist_position) : null,
        attendance_status: row.attendance_status || 'PENDING',
        wave_id: Number(row.wave_id),
        service_date: row.service_date,
        departure_time: row.departure_time,
        direction: row.direction,
        shift_code: row.shift_code || 'SHIFT_1',
        wave_title: row.wave_title,
        wave_status: row.wave_status,
        pickup_stop: pickupStop,
        dropoff_stop: dropoffStop,
        target_stop: targetStop,
        assigned_run: row.run_id
          ? {
              id: Number(row.run_id),
              bus_id: row.run_bus_id ? Number(row.run_bus_id) : null,
              bus_code: row.run_bus_code,
              vendor_name: row.bus_vendor_name || null,
              bus_category: row.bus_category || 'BIG_BUS',
              seat_capacity: Number(row.run_seat_capacity || row.bus_seat_capacity || 45),
              passenger_count: Number(paxCount || 0),
              registration_plate: row.bus_registration_plate || null,
              effective_plate: row.run_replacement_plate || row.bus_replacement_plate || row.bus_registration_plate || null,
              route_label: row.run_route_label,
              trip_status: row.run_trip_status || 'SCHEDULED',
              run_status: row.run_status,
              incident_status: row.run_incident_status || 'NORMAL',
              delay_minutes: Number(row.run_delay_minutes || 0),
              delay_reason: row.run_delay_reason || null,
              incident_reported_at: row.run_incident_reported_at || null,
              driver_user_id: row.effective_driver_user_id ? Number(row.effective_driver_user_id) : null,
              driver_name: row.driver_name || null,
              driver_phone: row.driver_phone || '',
              is_flexible_driver_override:
                row.run_driver_user_id != null && Number(row.run_driver_user_id) !== Number(row.bus_default_driver_user_id || 0),
              started_at: row.run_started_at || null,
              completed_at: row.run_completed_at || null,
              geometry: parseJsonArray<[number, number]>(row.run_geometry_json, []),
              ordered_stops: orderedStops,
              reached_stop_ids: reachedStopIds,
              next_stop_name: nextStop?.name || null,
              stops_remaining: remainingStops.length,
            }
          : null,
        live_gps: {
          is_online: isOnline ? 1 : 0,
          gps_status: gpsStatus,
          lat,
          lon,
          last_gps_at: row.bus_last_gps_at || null,
          freshness_seconds: freshnessSeconds,
          distance_to_my_stop_km: distanceToMyStopKm,
          eta_to_my_stop_minutes: etaToMyStopMinutes,
        },
      };
    });

    res.json({ service_date: serviceDate, tracked_orders: trackedOrders });
  });

  // 14. JADWAL KEBERANGKATAN BUS Board PDF/HTML + Passenger Manifest PDF/CSV Exports
  app.get('/api/shuttle/waves/:waveId/board-pdf', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }

    const format = String(req.query.format || 'html').toLowerCase();
    const runs = hydrateRunsForWave(db, waveId);
    const headerDateLine = formatIndonesianBoardDate(String(wave.service_date), String(wave.departure_time));

    if (format === 'pdf') {
      const lines: PdfLine[] = [
        { text: 'JADWAL KEBERANGKATAN BUS', size: 17, bold: true, color: [0, 0.447, 0.871] },
        { text: headerDateLine, size: 13, bold: true, gapBefore: 4 },
        { text: `PT Samsung Electronics Indonesia (SEIN-P) | ${wave.title}`, size: 9.5, color: [0.35, 0.42, 0.52], gapBefore: 4 },
        { text: 'NO BUS          RUTE BUS', size: 11, bold: true, gapBefore: 14 },
      ];
      if (runs.length === 0) {
        lines.push({ text: 'Belum ada jadwal bus yang dibuat untuk gelombang ini.', gapBefore: 8, color: [0.4, 0.45, 0.55] });
      } else {
        runs.forEach((r: any) => {
          lines.push({
            text: `${String(r.bus_code).padEnd(10, ' ')}  |  ${String(r.route_label).toUpperCase()}  (${r.passenger_count || 0}/${r.seat_capacity || 45} Pax)`,
            size: 10.5,
            bold: true,
            gapBefore: 4,
          });
        });
      }
      const pdf = buildSimplePdf(lines, 'GalaxyFleet Shuttle Bus Schedule Board');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="jadwal_bus_${wave.service_date}_${wave.departure_time.replace(':', '')}.pdf"`);
      res.send(pdf);
      return;
    }

    const esc = (v: unknown) =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const renderTable = (slice: any[]) => `
      <table class="board-table">
        <thead>
          <tr><th style="width:28%;">NO BUS</th><th>RUTE BUS</th></tr>
        </thead>
        <tbody>
          ${slice
            .map(
              (r) => `
            <tr>
              <td class="col-bus">${esc(r.bus_code)}</td>
              <td class="col-route">${esc(String(r.route_label || '').toUpperCase())}</td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    let gridHtml = '';
    if (runs.length === 0) {
      gridHtml = `<div class="empty-msg">Belum ada jadwal keberangkatan bus yang di-draft atau dipublikasikan pada gelombang ini.</div>`;
    } else if (runs.length > 6) {
      const mid = Math.ceil(runs.length / 2);
      gridHtml = `<div class="two-cols">${renderTable(runs.slice(0, mid))}${renderTable(runs.slice(mid))}</div>`;
    } else {
      gridHtml = `<div class="single-col">${renderTable(runs)}</div>`;
    }

    const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>JADWAL KEBERANGKATAN BUS - ${esc(headerDateLine)}</title>
  <style>
    @page { size: A4 landscape; margin: 10mm; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 16px; font-family: "Segoe UI", Arial, sans-serif; background: #e2e8f0; color: #0f172a; }
    .toolbar { max-width: 1060px; margin: 0 auto 12px; display: flex; justify-content: space-between; align-items: center; gap: 10px; background: #0f172a; color: #fff; padding: 10px 14px; border-radius: 10px; }
    .btn { border: none; border-radius: 8px; padding: 8px 14px; font-size: 13px; font-weight: 800; cursor: pointer; }
    .btn-primary { background: #0072de; color: #fff; }
    .btn-secondary { background: #334155; color: #fff; }
    .poster {
      max-width: 1060px; margin: 0 auto; border-radius: 14px; overflow: hidden;
      background: linear-gradient(135deg, #0b1b36 0%, #0f3a75 55%, #1e293b 100%);
      color: #ffffff; padding: 26px 28px; box-shadow: 0 10px 28px rgba(15, 23, 42, 0.28);
    }
    .poster-title { text-align: center; font-size: 26px; font-weight: 900; letter-spacing: 0.03em; margin: 0 0 6px; text-shadow: 0 2px 6px rgba(0,0,0,0.45); }
    .poster-date { text-align: center; font-size: 22px; font-weight: 900; margin: 0 0 22px; color: #dbeafe; text-shadow: 0 2px 6px rgba(0,0,0,0.45); }
    .two-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 22px; align-items: start; }
    .single-col { max-width: 780px; margin: 0 auto; }
    .board-table { width: 100%; border-collapse: collapse; background: rgba(15, 23, 42, 0.42); }
    .board-table th, .board-table td { border: 2px solid rgba(255, 255, 255, 0.85); padding: 11px 14px; text-align: center; font-weight: 900; font-size: 16px; }
    .board-table th { background: rgba(0, 114, 222, 0.55); font-size: 17px; letter-spacing: 0.04em; }
    .col-route { letter-spacing: 0.02em; }
    .poster-foot { margin-top: 14px; display: flex; justify-content: space-between; font-size: 11px; color: #cbd5e1; }
    .empty-msg { text-align: center; padding: 36px; border: 2px dashed rgba(255,255,255,0.45); border-radius: 10px; font-weight: 700; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .toolbar { display: none !important; }
      .poster { box-shadow: none; max-width: 100%; border-radius: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div style="font-weight:800;font-size:13px;">JADWAL KEBERANGKATAN BUS • ${runs.length} Armada • ${esc(wave.service_date)}</div>
    <div style="display:flex;gap:8px;">
      <button type="button" id="gf-report-print" data-gf-action="print" class="btn btn-primary">Print / Save PDF</button>
      <button type="button" id="gf-report-close" data-gf-action="close" class="btn btn-secondary">Close</button>
    </div>
  </div>
  <div class="poster">
    <h1 class="poster-title">JADWAL KEBERANGKATAN BUS</h1>
    <div class="poster-date">${esc(headerDateLine)}</div>
    ${gridHtml}
    <div class="poster-foot">
      <span>PT Samsung Electronics Indonesia (SEIN-P) • Main-Road Shuttle Dispatch</span>
      <span>Wave Status: ${esc(wave.status)} • Total Bus: ${runs.length}</span>
    </div>
  </div>
${REPORT_PAGE_TOOLBAR_SCRIPT}
</body>
</html>`;

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });

  app.get('/api/shuttle/waves/:waveId/manifest-pdf', requireAuth, requireRoles(['ADM', 'FM', 'HWS', 'DRV']), (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const busIdFilter = req.query.bus_id ? Number(req.query.bus_id) : null;
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }

    const allHydratedRuns = hydrateRunsForWave(db, waveId).filter((r: any) => !busIdFilter || Number(r.bus_id) === busIdFilter);
    const runs =
      req.user!.role === 'DRV'
        ? allHydratedRuns.filter((r: any) =>
            canDriverOperateShuttleRun(db, req.user, {
              bus_id: r.bus_id,
              driver_user_id: r.run_driver_user_id ?? null,
            })
          )
        : allHydratedRuns;
    const allowedRunIds = new Set<number>(runs.map((r: any) => Number(r.id)));
    const allOrders = db
      .prepare(
        `SELECT o.*, u.nickname as passenger_name, u.group_username, d.name as department_name,
                ps.name as pickup_stop_name, ds.name as dropoff_stop_name
         FROM shuttle_orders o
         JOIN users u ON u.id = o.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         JOIN shuttle_stops ps ON ps.id = o.pickup_stop_id
         JOIN shuttle_stops ds ON ds.id = o.dropoff_stop_id
         WHERE o.wave_id = ? AND o.status != 'CANCELLED'
         ORDER BY o.assigned_run_id ASC, o.id ASC`
      )
      .all(waveId) as Array<any>;
    const orders = req.user!.role === 'DRV' ? allOrders.filter((o) => allowedRunIds.has(Number(o.assigned_run_id))) : allOrders;

    const allowUnmaskedDept = canSeeUnmaskedDepartment(req.user);
    const displayDept = (raw: unknown) => {
      const clean = String(raw || '').trim();
      if (!clean) return '-';
      return allowUnmaskedDept ? clean : maskDepartmentName(clean);
    };

    const format = String(req.query.format || 'html').toLowerCase();
    if (format === 'pdf') {
      const lines: PdfLine[] = [
        { text: 'GALAXYFLEET SHUTTLE BUS PASSENGER MANIFEST', size: 15, bold: true, color: [0, 0.447, 0.871] },
        { text: `${wave.service_date} • ${wave.departure_time} WIB • ${wave.direction}`, size: 10, bold: true },
      ];
      if (runs.length === 0) {
        lines.push({ text: 'No shuttle runs drafted/published for this wave yet.', gapBefore: 10, color: [0.4, 0.45, 0.55] });
      }
      for (const r of runs) {
        const rOrders = orders.filter((o) => Number(o.assigned_run_id) === Number(r.id));
        const paxSum = rOrders.reduce((acc, o) => acc + Math.max(1, Number(o.passenger_count || 1)), 0);
        lines.push({
          text: `NO BUS ${r.bus_code} - ${r.route_label} (${paxSum}/${r.seat_capacity} seats)${r.driver_name ? ` | Driver: ${r.driver_name}` : ''}`,
          size: 11,
          bold: true,
          gapBefore: 12,
          color: [0, 0.447, 0.871],
        });
        if (rOrders.length === 0) {
          lines.push({ text: '- No passengers assigned yet', size: 9, color: [0.4, 0.45, 0.55] });
        }
        rOrders.forEach((o, i) => {
          lines.push({
            text: `${i + 1}. ${o.passenger_name} (${displayDept(o.department_name)}) x${o.passenger_count || 1} | ${o.pickup_stop_name} -> ${o.dropoff_stop_name}`,
            size: 9,
          });
        });
      }
      const pdf = buildSimplePdf(lines, 'GalaxyFleet Shuttle Bus Passenger Manifest');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="shuttle_manifest_${wave.service_date}_${wave.departure_time.replace(':', '')}.pdf"`);
      res.send(pdf);
      return;
    }

    const esc = (v: unknown) =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    const runSections = runs
      .map((r: any) => {
        const rOrders = orders.filter((o) => Number(o.assigned_run_id) === Number(r.id));
        const paxSum = rOrders.reduce((acc, o) => acc + Math.max(1, Number(o.passenger_count || 1)), 0);
        return `
        <div class="run-card">
          <div class="run-head">
            <div><span class="bus-pill">${esc(r.bus_code)}</span> <strong>${esc(r.route_label)}</strong></div>
            <div>${paxSum} / ${esc(r.seat_capacity)} Kursi ${r.driver_name ? `• Driver: ${esc(r.driver_name)}` : ''}</div>
          </div>
          <table>
            <thead><tr><th>#</th><th>Nama Karyawan</th><th>Group / Dept</th><th>Pax</th><th>Pick-Up (Main Road)</th><th>Drop-Off (Main Road)</th></tr></thead>
            <tbody>
              ${
                rOrders.length === 0
                  ? `<tr><td colspan="6" style="text-align:center;color:#64748b;">Belum ada penumpang di bus ini.</td></tr>`
                  : rOrders
                      .map(
                        (o, i) => `
                  <tr>
                    <td>${i + 1}</td>
                    <td><strong>${esc(o.passenger_name)}</strong></td>
                    <td>${esc(displayDept(o.department_name))}</td>
                    <td>${esc(o.passenger_count || 1)}</td>
                    <td>${esc(o.pickup_stop_name)}</td>
                    <td>${esc(o.dropoff_stop_name)}</td>
                  </tr>
                `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      `;
      })
      .join('');

    const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Shuttle Bus Manifest - ${esc(wave.service_date)} ${esc(wave.departure_time)}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, sans-serif; color: #0f172a; background: #f1f5f9; margin: 0; padding: 14px; font-size: 11px; }
    .toolbar { max-width: 820px; margin: 0 auto 12px; display: flex; justify-content: space-between; align-items: center; background: #0f172a; color: #fff; padding: 10px 14px; border-radius: 8px; }
    .btn { border: none; border-radius: 6px; padding: 7px 12px; font-size: 12px; font-weight: 800; cursor: pointer; }
    .btn-primary { background: #0072de; color: #fff; }
    .btn-secondary { background: #334155; color: #fff; }
    .sheet { max-width: 820px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px; }
    .head { border-bottom: 2px solid #0072de; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; }
    .run-card { border: 1px solid #cbd5e1; border-radius: 8px; margin-bottom: 12px; overflow: hidden; }
    .run-head { background: #eff6ff; padding: 8px 10px; display: flex; justify-content: space-between; font-size: 11.5px; color: #1e3a8a; }
    .bus-pill { background: #0072de; color: #fff; padding: 2px 7px; border-radius: 4px; font-weight: 800; margin-right: 6px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border-top: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; }
    th { background: #f8fafc; font-size: 10px; text-transform: uppercase; color: #475569; }
    @media print { body { background: #fff; padding: 0; } .toolbar { display: none !important; } .sheet { border: none; max-width: 100%; padding: 0; } }
  </style>
</head>
<body>
  <div class="toolbar">
    <div style="font-weight:800;">Manifest Penumpang Shuttle Bus • ${esc(wave.service_date)} ${esc(wave.departure_time)} WIB</div>
    <div style="display:flex;gap:8px;">
      <button type="button" id="gf-report-print" data-gf-action="print" class="btn btn-primary">Print / Save PDF</button>
      <button type="button" id="gf-report-close" data-gf-action="close" class="btn btn-secondary">Close</button>
    </div>
  </div>
  <div class="sheet">
    <div class="head">
      <div>
        <div style="font-size:15px;font-weight:800;color:#0072de;">MANIFES PENUMPANG SHUTTLE BUS SEIN-P</div>
        <div style="color:#475569;">Tanggal: ${esc(wave.service_date)} • Jam: ${esc(wave.departure_time)} WIB (${esc(wave.direction)})</div>
      </div>
      <div style="text-align:right;font-weight:700;">Total Armada: ${runs.length}<br/>Status: ${esc(wave.status)}</div>
    </div>
    ${runSections || '<div style="padding:20px;text-align:center;color:#64748b;">Belum ada jadwal armada untuk manifest ini.</div>'}
  </div>
${REPORT_PAGE_TOOLBAR_SCRIPT}
</body>
</html>`;

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });

  app.get('/api/shuttle/waves/:waveId/manifest.csv', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const waveId = Number(req.params.waveId);
    const wave = db.prepare('SELECT * FROM shuttle_waves WHERE id = ?').get(waveId) as any;
    if (!wave) {
      res.status(404).json({ error: 'Shuttle wave not found' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT r.bus_code, r.replacement_plate, r.route_label, u.nickname as passenger_name, d.name as department_name,
                o.ticket_code, o.passenger_count, ps.name as pickup_stop, ds.name as dropoff_stop, o.status, o.attendance_status
         FROM shuttle_orders o
         JOIN users u ON u.id = o.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         JOIN shuttle_stops ps ON ps.id = o.pickup_stop_id
         JOIN shuttle_stops ds ON ds.id = o.dropoff_stop_id
         LEFT JOIN shuttle_schedule_runs r ON r.id = o.assigned_run_id
         WHERE o.wave_id = ? AND o.status != 'CANCELLED'
         ORDER BY r.bus_code ASC, o.id ASC`
      )
      .all(waveId) as Array<any>;

    const allowUnmaskedCsvDept = canSeeUnmaskedDepartment(req.user);
    const csvCell = (val: unknown) => {
      const raw = String(val ?? '');
      const safe = /^[=+@\t\r]/.test(raw) || (/^-.+/.test(raw) && !/^-\d+(\.\d+)?$/.test(raw)) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const csvLines = [
      ['Service Date', 'Departure Time', 'Direction', 'NO BUS', 'Replacement Plate', 'RUTE BUS', 'Ticket Code', 'Passenger', 'Group', 'Seats', 'Pick-Up Stop', 'Drop-Off Stop', 'Status', 'Attendance']
        .map(csvCell)
        .join(','),
      ...rows.map((r) =>
        [
          wave.service_date,
          wave.departure_time,
          wave.direction,
          r.bus_code || 'UNASSIGNED',
          r.replacement_plate || '-',
          r.route_label || '-',
          r.ticket_code || '-',
          r.passenger_name,
          r.department_name ? (allowUnmaskedCsvDept ? r.department_name : maskDepartmentName(r.department_name)) : '-',
          r.passenger_count || 1,
          r.pickup_stop,
          r.dropoff_stop,
          r.status,
          r.attendance_status || 'PENDING',
        ]
          .map(csvCell)
          .join(',')
      ),
    ];

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="shuttle_manifest_${wave.service_date}_${wave.departure_time.replace(':', '')}.csv"`);
    res.send('\uFEFF' + csvLines.join('\n'));
  });

  // Register Vendor, Rate Card, Purchase Order, BAP, 3-Way Match Invoice & Load Factor Analytics routes
  registerShuttleBillingRoutes(app);
}
