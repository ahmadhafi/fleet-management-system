import type { Express, Request, Response } from 'express';
import { getDb, runInTransaction, type AppDatabase } from './db.ts';
import { requireAuth, requireRoles } from './auth.ts';
import { recordAudit } from './audit.ts';
import { liveEvents } from './events.ts';
import { buildSimplePdf, REPORT_PAGE_TOOLBAR_SCRIPT, type PdfLine } from './simple-pdf.ts';
import {
  computeDownsizeRecommendations,
  computeIndonesianShuttleTax,
  computeRunSlaLateMinutes,
  evaluateComplianceStatus,
  formatIdr,
  resolveRunRateFromCards,
  type ShuttleBillingMode,
  type ShuttlePpnMode,
  type ShuttleRateCardLite,
} from '../utils/shuttleBilling.ts';

function getTodayWibDateStr(): string {
  const wib = new Date(Date.now() + 7 * 3600_000);
  return `${wib.getUTCFullYear()}-${String(wib.getUTCMonth() + 1).padStart(2, '0')}-${String(wib.getUTCDate()).padStart(2, '0')}`;
}

function getCurrentWibMonthStr(): string {
  return getTodayWibDateStr().slice(0, 7);
}

function getMonthDateRange(monthStr: string): { start: string; end: string } {
  const clean = /^\d{4}-\d{2}$/.test(monthStr) ? monthStr : getCurrentWibMonthStr();
  const [y, m] = clean.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    start: `${clean}-01`,
    end: `${clean}-${String(lastDay).padStart(2, '0')}`,
  };
}

function escHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function csvCell(v: unknown): string {
  const raw = String(v ?? '');
  const safe = /^[=+@\t\r]/.test(raw) || (/^-.+/.test(raw) && !/^-\d+(\.\d+)?$/.test(raw)) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export interface BapRunRow {
  run_id: number;
  wave_id: number;
  service_date: string;
  departure_time: string;
  direction: string;
  shift_code: string;
  bus_id: number | null;
  bus_code: string;
  registration_plate: string | null;
  replacement_plate: string | null;
  bus_category: string;
  vendor_id: number | null;
  vendor_name: string;
  route_label: string;
  corridor_code: string | null;
  seat_capacity: number;
  passenger_count: number;
  boarded_count: number;
  no_show_count: number;
  trip_status: string;
  started_at: string | null;
  completed_at: string | null;
  distance_km: number;
  gps_points_count: number;
  sla_late_minutes: number;
  billing_status: string;
  billing_note: string | null;
  billing_mode: 'PER_TRIP' | 'MONTHLY_FIXED';
  billing_type: string;
  unit_rate_idr: number;
  penalty_idr: number;
  net_amount_idr: number;
  evidence_flag: 'VALID_BILLABLE' | 'SLA_LATE' | 'NO_GPS_EVIDENCE' | 'NOT_COMPLETED' | 'EXCLUDED';
  billable: boolean;
}

export function buildBapData(
  db: AppDatabase,
  params: { vendorId?: number | null; periodStart: string; periodEnd: string; preferredBillingMode?: ShuttleBillingMode | null }
): {
  vendor: any | null;
  periodStart: string;
  periodEnd: string;
  items: BapRunRow[];
  summary: {
    totalRuns: number;
    billableRuns: number;
    excludedRuns: number;
    slaLateRuns: number;
    noGpsRuns: number;
    notCompletedRuns: number;
    grossAmountIdr: number;
    slaPenaltyIdr: number;
    netBeforeTaxIdr: number;
  };
} {
  const { vendorId, periodStart, periodEnd, preferredBillingMode } = params;
  const vendor = vendorId ? (db.prepare('SELECT * FROM shuttle_vendors WHERE id = ?').get(vendorId) as any) : null;
  const rateCards = db.prepare('SELECT * FROM shuttle_rate_cards WHERE is_active = 1 ORDER BY id ASC').all() as ShuttleRateCardLite[];
  const vendorsAll = db.prepare('SELECT * FROM shuttle_vendors').all() as Array<any>;
  const vendorById = new Map<number, any>(vendorsAll.map((v) => [Number(v.id), v]));
  const vendorByName = new Map<string, any>(vendorsAll.map((v) => [String(v.name).toLowerCase(), v]));

  const whereVendor = vendorId
    ? `AND (sb.vendor_id = ? OR LOWER(TRIM(COALESCE(sb.vendor_name, ''))) = LOWER(TRIM(?)))`
    : '';
  const queryArgs = vendorId
    ? [periodStart, periodEnd, vendorId, vendor?.name || '']
    : [periodStart, periodEnd];

  const rows = db
    .prepare(
      `SELECT r.*,
              w.service_date, w.departure_time, w.direction, w.shift_code,
              sb.vendor_id, sb.vendor_name, sb.bus_category, sb.registration_plate,
              (SELECT COUNT(*) FROM shuttle_bus_location_reports g
                WHERE g.shuttle_bus_id = r.bus_id
                  AND (g.run_id = r.id OR substr(g.server_receipt_time, 1, 10) = w.service_date)
              ) as gps_points_count,
              (SELECT COALESCE(SUM(passenger_count), 0) FROM shuttle_orders o
                WHERE o.assigned_run_id = r.id AND o.status != 'CANCELLED'
              ) as passenger_count,
              (SELECT COALESCE(SUM(passenger_count), 0) FROM shuttle_orders o
                WHERE o.assigned_run_id = r.id AND o.status != 'CANCELLED' AND (o.attendance_status = 'BOARDED' OR o.status = 'BOARDED')
              ) as boarded_count,
              (SELECT COALESCE(SUM(passenger_count), 0) FROM shuttle_orders o
                WHERE o.assigned_run_id = r.id AND o.status != 'CANCELLED' AND o.attendance_status = 'NO_SHOW'
              ) as no_show_count
       FROM shuttle_schedule_runs r
       JOIN shuttle_waves w ON w.id = r.wave_id
       LEFT JOIN shuttle_buses sb ON sb.id = r.bus_id
       WHERE r.status = 'PUBLISHED'
         AND w.service_date >= ?
         AND w.service_date <= ?
         ${whereVendor}
       ORDER BY w.service_date ASC, w.departure_time ASC, r.bus_code ASC`
    )
    .all(...queryArgs) as Array<any>;

  const items: BapRunRow[] = rows.map((r) => {
    const resolvedVendor =
      (r.vendor_id ? vendorById.get(Number(r.vendor_id)) : null) ||
      (r.vendor_name ? vendorByName.get(String(r.vendor_name).toLowerCase()) : null) ||
      vendor ||
      null;
    const effVendorId = resolvedVendor ? Number(resolvedVendor.id) : null;
    const penaltyPerLate = Number(resolvedVendor?.sla_penalty_per_late_idr ?? 50_000);

    const computedLate =
      Number(r.sla_late_minutes || 0) > 0
        ? Number(r.sla_late_minutes)
        : computeRunSlaLateMinutes({
            serviceDate: r.service_date,
            departureTime: r.departure_time,
            direction: r.direction,
            shiftCode: r.shift_code,
            startedAt: r.started_at,
            completedAt: r.completed_at,
          });

    const rateRes = resolveRunRateFromCards({
      vendorId: effVendorId,
      corridorCode: r.corridor_code,
      busCategory: r.bus_category || (Number(r.seat_capacity || 45) <= 32 ? 'MEDIUM_BUS' : 'BIG_BUS'),
      departureTime: r.departure_time,
      shiftCode: r.shift_code,
      rateCards,
      preferredBillingMode: preferredBillingMode ?? (resolvedVendor?.default_billing_mode as ShuttleBillingMode | undefined) ?? null,
    });

    const unitRate = Number(r.unit_rate_idr || 0) > 0 ? Number(r.unit_rate_idr) : rateRes.unitRateIdr;
    const gpsPoints = Number(r.gps_points_count || 0);
    const isCompleted = String(r.trip_status || '').toUpperCase() === 'COMPLETED';
    const manualStatus = String(r.billing_status || 'UNVERIFIED').toUpperCase();

    let evidenceFlag: BapRunRow['evidence_flag'] = 'VALID_BILLABLE';
    let billable = true;

    if (manualStatus === 'EXCLUDED') {
      evidenceFlag = 'EXCLUDED';
      billable = false;
    } else if (manualStatus === 'BILLABLE' || manualStatus === 'INVOICED') {
      evidenceFlag = computedLate > 0 ? 'SLA_LATE' : 'VALID_BILLABLE';
      billable = true;
    } else {
      // Auto-evaluate unverified runs
      if (!isCompleted) {
        evidenceFlag = 'NOT_COMPLETED';
        billable = false;
      } else if (gpsPoints === 0) {
        evidenceFlag = 'NO_GPS_EVIDENCE';
        billable = true; // Completed by driver but flagged for PIC review
      } else if (computedLate > 0) {
        evidenceFlag = 'SLA_LATE';
        billable = true;
      } else {
        evidenceFlag = 'VALID_BILLABLE';
        billable = true;
      }
    }

    const penaltyIdr = billable && computedLate > 0 ? penaltyPerLate : 0;
    const netAmt = billable ? Math.max(0, unitRate - penaltyIdr) : 0;

    return {
      run_id: Number(r.id),
      wave_id: Number(r.wave_id),
      service_date: String(r.service_date),
      departure_time: String(r.departure_time),
      direction: String(r.direction),
      shift_code: String(r.shift_code || 'SHIFT_1'),
      bus_id: r.bus_id ? Number(r.bus_id) : null,
      bus_code: String(r.bus_code),
      registration_plate: r.registration_plate || null,
      replacement_plate: r.replacement_plate || null,
      bus_category: String(r.bus_category || 'BIG_BUS'),
      vendor_id: effVendorId,
      vendor_name: String(resolvedVendor?.name || r.vendor_name || 'Charter Bus'),
      route_label: String(r.route_label),
      corridor_code: r.corridor_code || null,
      seat_capacity: Number(r.seat_capacity || 45),
      passenger_count: Number(r.passenger_count || 0),
      boarded_count: Number(r.boarded_count || 0),
      no_show_count: Number(r.no_show_count || 0),
      trip_status: String(r.trip_status || 'SCHEDULED'),
      started_at: r.started_at || null,
      completed_at: r.completed_at || null,
      distance_km: Number(r.distance_km || 0),
      gps_points_count: gpsPoints,
      sla_late_minutes: computedLate,
      billing_status: manualStatus,
      billing_note: r.billing_note || null,
      billing_mode: rateRes.billingMode,
      billing_type: rateRes.billingType,
      unit_rate_idr: unitRate,
      penalty_idr: penaltyIdr,
      net_amount_idr: netAmt,
      evidence_flag: evidenceFlag,
      billable,
    };
  });

  const billableItems = items.filter((i) => i.billable);
  const grossAmountIdr = billableItems.reduce((a, i) => a + i.unit_rate_idr, 0);
  const slaPenaltyIdr = billableItems.reduce((a, i) => a + i.penalty_idr, 0);

  return {
    vendor,
    periodStart,
    periodEnd,
    items,
    summary: {
      totalRuns: items.length,
      billableRuns: billableItems.length,
      excludedRuns: items.filter((i) => !i.billable).length,
      slaLateRuns: items.filter((i) => i.sla_late_minutes > 0).length,
      noGpsRuns: items.filter((i) => i.evidence_flag === 'NO_GPS_EVIDENCE').length,
      notCompletedRuns: items.filter((i) => i.evidence_flag === 'NOT_COMPLETED').length,
      grossAmountIdr,
      slaPenaltyIdr,
      netBeforeTaxIdr: Math.max(0, grossAmountIdr - slaPenaltyIdr),
    },
  };
}

export function registerShuttleBillingRoutes(app: Express): void {
  // =========================================================================
  // 1. VENDOR (PO BUS) MASTER & CONTRACT MANAGEMENT
  // =========================================================================
  app.get('/api/shuttle/vendors', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (_req: Request, res: Response) => {
    const db = getDb();
    const today = getTodayWibDateStr();
    const vendors = db.prepare('SELECT * FROM shuttle_vendors ORDER BY id ASC').all() as Array<any>;
    const busCounts = db
      .prepare('SELECT vendor_id, COUNT(*) as c FROM shuttle_buses WHERE is_active = 1 AND vendor_id IS NOT NULL GROUP BY vendor_id')
      .all() as Array<{ vendor_id: number; c: number }>;
    const countMap = new Map<number, number>(busCounts.map((r) => [Number(r.vendor_id), Number(r.c)]));

    const enriched = vendors.map((v) => {
      const contractComp = evaluateComplianceStatus(v.contract_end, today);
      return {
        ...v,
        active_bus_count: countMap.get(Number(v.id)) || 0,
        contract_status: contractComp.status,
        contract_days_remaining: contractComp.daysRemaining,
      };
    });
    res.json({ vendors: enriched });
  });

  app.post('/api/shuttle/vendors', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const b = req.body ?? {};
    const cleanName = String(b.name || '').trim();
    if (!cleanName) {
      res.status(400).json({ error: 'Vendor (PO Bus) name is required' });
      return;
    }
    const rawCode = String(b.code || `PO-${cleanName.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8)}`).trim().toUpperCase();
    const dup = db.prepare('SELECT id FROM shuttle_vendors WHERE UPPER(code) = UPPER(?)').get(rawCode);
    const code = dup ? `${rawCode}-${Date.now().toString().slice(-3)}` : rawCode;
    const billingMode: ShuttleBillingMode =
      b.default_billing_mode === 'PER_TRIP' || b.default_billing_mode === 'MONTHLY_FIXED' ? b.default_billing_mode : 'HYBRID';
    const ppnMode: ShuttlePpnMode =
      b.default_ppn_mode === 'EXEMPT_PUBLIC_TRANSPORT' || b.default_ppn_mode === 'PPN_12' ? b.default_ppn_mode : 'PPN_11';
    const npwp = b.npwp ? String(b.npwp).trim() : null;
    const hasNpwp = b.has_npwp !== undefined ? (b.has_npwp ? 1 : 0) : npwp ? 1 : 0;

    const ins = db
      .prepare(
        `INSERT INTO shuttle_vendors (
          code, name, legal_name, npwp, has_npwp, pic_name, pic_phone, email,
          bank_name, bank_account_no, bank_account_name,
          contract_number, contract_start, contract_end,
          default_billing_mode, default_ppn_mode, sla_penalty_per_late_idr, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        code,
        cleanName,
        b.legal_name ? String(b.legal_name).trim() : cleanName,
        npwp,
        hasNpwp,
        b.pic_name ? String(b.pic_name).trim() : null,
        b.pic_phone ? String(b.pic_phone).trim() : null,
        b.email ? String(b.email).trim() : null,
        b.bank_name ? String(b.bank_name).trim() : null,
        b.bank_account_no ? String(b.bank_account_no).trim() : null,
        b.bank_account_name ? String(b.bank_account_name).trim() : null,
        b.contract_number ? String(b.contract_number).trim() : null,
        b.contract_start ? String(b.contract_start).trim() : null,
        b.contract_end ? String(b.contract_end).trim() : null,
        billingMode,
        ppnMode,
        Math.max(0, Math.round(Number(b.sla_penalty_per_late_idr ?? 50_000)))
      );

    const created = db.prepare('SELECT * FROM shuttle_vendors WHERE id = ?').get(Number(ins.lastInsertRowid));
    recordAudit(db, req.user, 'SHUTTLE_VENDOR_CREATED', 'SHUTTLE_VENDOR', Number(ins.lastInsertRowid), null, created);
    res.status(201).json({ vendor: created });
  });

  app.patch('/api/shuttle/vendors/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_vendors WHERE id = ?').get(id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle vendor not found' });
      return;
    }
    const b = req.body ?? {};
    const billingMode =
      b.default_billing_mode === 'PER_TRIP' || b.default_billing_mode === 'MONTHLY_FIXED' || b.default_billing_mode === 'HYBRID'
        ? b.default_billing_mode
        : existing.default_billing_mode;
    const ppnMode =
      b.default_ppn_mode === 'EXEMPT_PUBLIC_TRANSPORT' || b.default_ppn_mode === 'PPN_11' || b.default_ppn_mode === 'PPN_12'
        ? b.default_ppn_mode
        : existing.default_ppn_mode;

    db.prepare(
      `UPDATE shuttle_vendors
       SET name = ?, legal_name = ?, npwp = ?, has_npwp = ?, pic_name = ?, pic_phone = ?, email = ?,
           bank_name = ?, bank_account_no = ?, bank_account_name = ?,
           contract_number = ?, contract_start = ?, contract_end = ?,
           default_billing_mode = ?, default_ppn_mode = ?, sla_penalty_per_late_idr = ?,
           is_active = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      b.name !== undefined ? String(b.name).trim() : existing.name,
      b.legal_name !== undefined ? String(b.legal_name).trim() : existing.legal_name,
      b.npwp !== undefined ? String(b.npwp).trim() || null : existing.npwp,
      b.has_npwp !== undefined ? (b.has_npwp ? 1 : 0) : existing.has_npwp,
      b.pic_name !== undefined ? String(b.pic_name).trim() || null : existing.pic_name,
      b.pic_phone !== undefined ? String(b.pic_phone).trim() || null : existing.pic_phone,
      b.email !== undefined ? String(b.email).trim() || null : existing.email,
      b.bank_name !== undefined ? String(b.bank_name).trim() || null : existing.bank_name,
      b.bank_account_no !== undefined ? String(b.bank_account_no).trim() || null : existing.bank_account_no,
      b.bank_account_name !== undefined ? String(b.bank_account_name).trim() || null : existing.bank_account_name,
      b.contract_number !== undefined ? String(b.contract_number).trim() || null : existing.contract_number,
      b.contract_start !== undefined ? String(b.contract_start).trim() || null : existing.contract_start,
      b.contract_end !== undefined ? String(b.contract_end).trim() || null : existing.contract_end,
      billingMode,
      ppnMode,
      b.sla_penalty_per_late_idr !== undefined ? Math.max(0, Math.round(Number(b.sla_penalty_per_late_idr))) : existing.sla_penalty_per_late_idr,
      b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active,
      id
    );

    const updated = db.prepare('SELECT * FROM shuttle_vendors WHERE id = ?').get(id);
    recordAudit(db, req.user, 'SHUTTLE_VENDOR_UPDATED', 'SHUTTLE_VENDOR', id, existing, updated);
    res.json({ vendor: updated });
  });

  // =========================================================================
  // 2. RATE CARDS (PER_TRIP & MONTHLY_FIXED + OT 19:00 + SHIFT 2)
  // =========================================================================
  app.get('/api/shuttle/rate-cards', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const vendorId = req.query.vendor_id ? Number(req.query.vendor_id) : null;
    const rows = vendorId
      ? db
          .prepare(
            `SELECT rc.*, v.name as vendor_name, v.code as vendor_code
             FROM shuttle_rate_cards rc
             JOIN shuttle_vendors v ON v.id = rc.vendor_id
             WHERE rc.vendor_id = ?
             ORDER BY rc.id ASC`
          )
          .all(vendorId)
      : db
          .prepare(
            `SELECT rc.*, v.name as vendor_name, v.code as vendor_code
             FROM shuttle_rate_cards rc
             JOIN shuttle_vendors v ON v.id = rc.vendor_id
             ORDER BY v.id ASC, rc.bus_category ASC, rc.billing_mode ASC, rc.id ASC`
          )
          .all();
    res.json({ rateCards: rows });
  });

  app.post('/api/shuttle/rate-cards', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const b = req.body ?? {};
    const vendorId = Number(b.vendor_id);
    if (!vendorId) {
      res.status(400).json({ error: 'vendor_id is required' });
      return;
    }
    const vendor = db.prepare('SELECT id FROM shuttle_vendors WHERE id = ?').get(vendorId);
    if (!vendor) {
      res.status(404).json({ error: 'Shuttle vendor not found' });
      return;
    }
    const busCat = String(b.bus_category || 'BIG_BUS').toUpperCase() === 'MEDIUM_BUS' ? 'MEDIUM_BUS' : 'BIG_BUS';
    const billingMode = String(b.billing_mode || 'PER_TRIP').toUpperCase() === 'MONTHLY_FIXED' ? 'MONTHLY_FIXED' : 'PER_TRIP';
    const baseRate = Math.max(0, Math.round(Number(b.base_rate_idr || 0)));
    if (baseRate <= 0) {
      res.status(400).json({ error: 'base_rate_idr must be greater than 0' });
      return;
    }

    const ins = db
      .prepare(
        `INSERT INTO shuttle_rate_cards (
          vendor_id, corridor_code, bus_category, billing_mode,
          base_rate_idr, ot_surcharge_idr, shift2_surcharge_idr,
          extra_trip_rate_idr, included_monthly_trips, effective_from, effective_to, notes, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        vendorId,
        b.corridor_code ? String(b.corridor_code).trim() : null,
        busCat,
        billingMode,
        baseRate,
        Math.max(0, Math.round(Number(b.ot_surcharge_idr || 0))),
        Math.max(0, Math.round(Number(b.shift2_surcharge_idr || 0))),
        Math.max(0, Math.round(Number(b.extra_trip_rate_idr || baseRate))),
        Math.max(1, Math.round(Number(b.included_monthly_trips || 44))),
        b.effective_from ? String(b.effective_from).trim() : null,
        b.effective_to ? String(b.effective_to).trim() : null,
        b.notes ? String(b.notes).trim() : null
      );

    const created = db
      .prepare('SELECT rc.*, v.name as vendor_name FROM shuttle_rate_cards rc JOIN shuttle_vendors v ON v.id = rc.vendor_id WHERE rc.id = ?')
      .get(Number(ins.lastInsertRowid));
    recordAudit(db, req.user, 'SHUTTLE_RATE_CARD_CREATED', 'SHUTTLE_RATE_CARD', Number(ins.lastInsertRowid), null, created);
    res.status(201).json({ rateCard: created });
  });

  app.patch('/api/shuttle/rate-cards/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_rate_cards WHERE id = ?').get(id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Rate card not found' });
      return;
    }
    const b = req.body ?? {};
    db.prepare(
      `UPDATE shuttle_rate_cards
       SET corridor_code = ?, bus_category = ?, billing_mode = ?,
           base_rate_idr = ?, ot_surcharge_idr = ?, shift2_surcharge_idr = ?,
           extra_trip_rate_idr = ?, included_monthly_trips = ?, notes = ?, is_active = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      b.corridor_code !== undefined ? (String(b.corridor_code).trim() || null) : existing.corridor_code,
      b.bus_category ? (String(b.bus_category).toUpperCase() === 'MEDIUM_BUS' ? 'MEDIUM_BUS' : 'BIG_BUS') : existing.bus_category,
      b.billing_mode ? (String(b.billing_mode).toUpperCase() === 'MONTHLY_FIXED' ? 'MONTHLY_FIXED' : 'PER_TRIP') : existing.billing_mode,
      b.base_rate_idr !== undefined ? Math.max(0, Math.round(Number(b.base_rate_idr))) : existing.base_rate_idr,
      b.ot_surcharge_idr !== undefined ? Math.max(0, Math.round(Number(b.ot_surcharge_idr))) : existing.ot_surcharge_idr,
      b.shift2_surcharge_idr !== undefined ? Math.max(0, Math.round(Number(b.shift2_surcharge_idr))) : existing.shift2_surcharge_idr,
      b.extra_trip_rate_idr !== undefined ? Math.max(0, Math.round(Number(b.extra_trip_rate_idr))) : existing.extra_trip_rate_idr,
      b.included_monthly_trips !== undefined ? Math.max(1, Math.round(Number(b.included_monthly_trips))) : existing.included_monthly_trips,
      b.notes !== undefined ? String(b.notes).trim() || null : existing.notes,
      b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active,
      id
    );
    const updated = db
      .prepare('SELECT rc.*, v.name as vendor_name FROM shuttle_rate_cards rc JOIN shuttle_vendors v ON v.id = rc.vendor_id WHERE rc.id = ?')
      .get(id);
    res.json({ rateCard: updated });
  });

  app.delete('/api/shuttle/rate-cards/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const id = Number(req.params.id);
    db.prepare('DELETE FROM shuttle_rate_cards WHERE id = ?').run(id);
    res.json({ success: true });
  });

  // =========================================================================
  // 3. PURCHASE ORDERS (PO SEWA BUS) + LIVE BURN-RATE TRACKER + PDF
  //    (Direct issue — no PO approval gate per user preference #4)
  // =========================================================================
  app.get('/api/shuttle/purchase-orders', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const periodMonth = req.query.period_month ? String(req.query.period_month).trim() : null;
    const vendorId = req.query.vendor_id ? Number(req.query.vendor_id) : null;

    const where: string[] = [];
    const args: any[] = [];
    if (periodMonth) {
      where.push('po.period_month = ?');
      args.push(periodMonth);
    }
    if (vendorId) {
      where.push('po.vendor_id = ?');
      args.push(vendorId);
    }
    const sqlWhere = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const pos = db
      .prepare(
        `SELECT po.*, v.name as vendor_name, v.code as vendor_code, v.npwp as vendor_npwp, v.has_npwp as vendor_has_npwp,
                u.nickname as issued_by_name
         FROM shuttle_purchase_orders po
         JOIN shuttle_vendors v ON v.id = po.vendor_id
         LEFT JOIN users u ON u.id = po.issued_by
         ${sqlWhere}
         ORDER BY po.period_month DESC, po.id DESC`
      )
      .all(...args) as Array<any>;

    const enriched = pos.map((po) => {
      const lines = db.prepare('SELECT * FROM shuttle_po_lines WHERE po_id = ? ORDER BY id ASC').all(po.id);
      const { start, end } = getMonthDateRange(po.period_month);
      const bap = buildBapData(db, {
        vendorId: Number(po.vendor_id),
        periodStart: start,
        periodEnd: end,
        preferredBillingMode: po.billing_mode as ShuttleBillingMode,
      });
      const usedTrips = bap.summary.billableRuns;
      const usedAmountIdr = bap.summary.netBeforeTaxIdr;
      const quotaTrips = Math.max(1, Number(po.total_quota_trips || 0));
      const budgetAmount = Math.max(1, Number(po.total_amount_idr || 0));
      const burnRateAmountPct = Math.round((usedAmountIdr / budgetAmount) * 100);
      const burnRateTripsPct = Math.round((usedTrips / quotaTrips) * 100);
      const burnRatePct = Math.max(burnRateAmountPct, burnRateTripsPct);
      const alertLevel = burnRatePct >= 100 ? 'EXCEEDED_100' : burnRatePct >= 80 ? 'WARNING_80' : 'OK';

      const tax = computeIndonesianShuttleTax({
        grossAmountIdr: Number(po.total_amount_idr || 0),
        slaPenaltyIdr: 0,
        ppnMode: (po.ppn_mode || 'PPN_11') as ShuttlePpnMode,
        hasNpwp: Number(po.vendor_has_npwp ?? 1) === 1,
      });

      return {
        ...po,
        lines,
        tax_preview: tax,
        burn_rate: {
          used_trips: usedTrips,
          quota_trips: Number(po.total_quota_trips || 0),
          used_amount_idr: usedAmountIdr,
          budget_amount_idr: Number(po.total_amount_idr || 0),
          burn_rate_pct: burnRatePct,
          alert_level: alertLevel,
        },
      };
    });

    res.json({ purchaseOrders: enriched });
  });

  app.post('/api/shuttle/purchase-orders', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const b = req.body ?? {};
    const vendorId = Number(b.vendor_id);
    if (!vendorId) {
      res.status(400).json({ error: 'vendor_id is required' });
      return;
    }
    const vendor = db.prepare('SELECT * FROM shuttle_vendors WHERE id = ?').get(vendorId) as any;
    if (!vendor) {
      res.status(404).json({ error: 'Shuttle vendor not found' });
      return;
    }

    const periodMonth = /^\d{4}-\d{2}$/.test(String(b.period_month || '').trim())
      ? String(b.period_month).trim()
      : getCurrentWibMonthStr();
    const billingMode: ShuttleBillingMode =
      b.billing_mode === 'PER_TRIP' || b.billing_mode === 'MONTHLY_FIXED' ? b.billing_mode : 'HYBRID';
    const ppnMode: ShuttlePpnMode =
      b.ppn_mode === 'EXEMPT_PUBLIC_TRANSPORT' || b.ppn_mode === 'PPN_12'
        ? b.ppn_mode
        : ((vendor.default_ppn_mode || 'PPN_11') as ShuttlePpnMode);
    const hasNpwp = Number(vendor.has_npwp ?? 1) === 1;
    const taxPreview = computeIndonesianShuttleTax({ grossAmountIdr: 100, ppnMode, hasNpwp });

    const seqCount = (
      db.prepare('SELECT COUNT(*) as c FROM shuttle_purchase_orders WHERE period_month = ?').get(periodMonth) as { c: number }
    ).c;
    const poNumber =
      String(b.po_number || '').trim() ||
      `PO-BUS/${periodMonth.replace('-', '')}/${String(vendor.code || 'VND').replace(/[^A-Z0-9]/g, '')}/${String(seqCount + 1).padStart(3, '0')}`;
    const title =
      String(b.title || '').trim() || `PO Sewa Shuttle Bus ${vendor.name} — ${periodMonth}`;

    // Build PO lines from caller or auto-generate from vendor's active fleet & rate cards
    let incomingLines: Array<any> = Array.isArray(b.lines) ? b.lines : [];
    if (incomingLines.length === 0) {
      const vendorBuses = db
        .prepare('SELECT * FROM shuttle_buses WHERE is_active = 1 AND (vendor_id = ? OR LOWER(vendor_name) = LOWER(?))')
        .all(vendorId, vendor.name) as Array<any>;
      const rateCards = db
        .prepare('SELECT * FROM shuttle_rate_cards WHERE vendor_id = ? AND is_active = 1')
        .all(vendorId) as ShuttleRateCardLite[];

      const bigCount = vendorBuses.filter((x) => x.bus_category !== 'MEDIUM_BUS').length;
      const medCount = vendorBuses.filter((x) => x.bus_category === 'MEDIUM_BUS').length;
      const workingDays = Math.max(1, Number(b.working_days || 22));
      const estOtTripsPerBus = Math.max(0, Number(b.est_ot_trips_per_bus ?? 4));

      const buildAutoLine = (cat: 'BIG_BUS' | 'MEDIUM_BUS', count: number) => {
        if (count <= 0) return;
        const lineMode: 'PER_TRIP' | 'MONTHLY_FIXED' = billingMode === 'MONTHLY_FIXED' ? 'MONTHLY_FIXED' : 'PER_TRIP';
        const rc =
          rateCards.find((c) => c.bus_category === cat && c.billing_mode === lineMode) ||
          rateCards.find((c) => c.bus_category === cat) ||
          null;
        if (lineMode === 'MONTHLY_FIXED') {
          const unitPrice = rc ? Number(rc.base_rate_idr) : cat === 'MEDIUM_BUS' ? 22_500_000 : 32_000_000;
          const otUnit = rc ? Number(rc.extra_trip_rate_idr || 600_000) + Number(rc.ot_surcharge_idr || 0) : 750_000;
          const otTrips = estOtTripsPerBus * count;
          incomingLines.push({
            rate_card_id: rc?.id || null,
            corridor_code: null,
            bus_category: cat,
            billing_mode: 'MONTHLY_FIXED',
            description: `${cat === 'BIG_BUS' ? 'Big Bus 45 Kursi' : 'Medium Bus 29 Kursi'} — Paket Bulanan (${count} unit × ${workingDays * 2} rit)`,
            qty_units: count,
            unit_price_idr: unitPrice,
            ot_trips_est: otTrips,
            ot_unit_price_idr: otUnit,
            quota_trips: count * Number(rc?.included_monthly_trips || workingDays * 2) + otTrips,
          });
        } else {
          const tripsEst = count * workingDays * 2;
          const unitPrice = rc ? Number(rc.base_rate_idr) : cat === 'MEDIUM_BUS' ? 600_000 : 850_000;
          const otUnit = unitPrice + Number(rc?.ot_surcharge_idr || 150_000);
          const otTrips = estOtTripsPerBus * count;
          incomingLines.push({
            rate_card_id: rc?.id || null,
            corridor_code: null,
            bus_category: cat,
            billing_mode: 'PER_TRIP',
            description: `${cat === 'BIG_BUS' ? 'Big Bus 45 Kursi' : 'Medium Bus 29 Kursi'} — Ritase Reguler (${count} unit × ${workingDays} hr × 2 PP)`,
            qty_units: tripsEst,
            unit_price_idr: unitPrice,
            ot_trips_est: otTrips,
            ot_unit_price_idr: otUnit,
            quota_trips: tripsEst + otTrips,
          });
        }
      };

      buildAutoLine('BIG_BUS', bigCount || (medCount === 0 ? 1 : 0));
      buildAutoLine('MEDIUM_BUS', medCount);
    }

    let totalAmount = 0;
    let totalQuotaTrips = 0;
    const normalizedLines = incomingLines.map((ln) => {
      const mode = String(ln.billing_mode || 'PER_TRIP').toUpperCase() === 'MONTHLY_FIXED' ? 'MONTHLY_FIXED' : 'PER_TRIP';
      const qty = Math.max(1, Math.round(Number(ln.qty_units || 1)));
      const unitPrice = Math.max(0, Math.round(Number(ln.unit_price_idr || 0)));
      const otTrips = Math.max(0, Math.round(Number(ln.ot_trips_est || 0)));
      const otPrice = Math.max(0, Math.round(Number(ln.ot_unit_price_idr || 0)));
      const lineTotal = qty * unitPrice + otTrips * otPrice;
      totalAmount += lineTotal;
      totalQuotaTrips += Number(ln.quota_trips || (mode === 'MONTHLY_FIXED' ? qty * 44 + otTrips : qty + otTrips));
      return {
        rate_card_id: ln.rate_card_id ? Number(ln.rate_card_id) : null,
        corridor_code: ln.corridor_code ? String(ln.corridor_code).trim() : null,
        bus_category: String(ln.bus_category || 'BIG_BUS').toUpperCase() === 'MEDIUM_BUS' ? 'MEDIUM_BUS' : 'BIG_BUS',
        billing_mode: mode,
        description: String(ln.description || 'Shuttle Bus Charter').trim(),
        qty_units: qty,
        unit_price_idr: unitPrice,
        ot_trips_est: otTrips,
        ot_unit_price_idr: otPrice,
        line_total_idr: lineTotal,
      };
    });

    const status = b.status === 'DRAFT' ? 'DRAFT' : 'ISSUED';
    let poId = 0;
    runInTransaction(db, () => {
      const ins = db
        .prepare(
          `INSERT INTO shuttle_purchase_orders (
            po_number, vendor_id, period_month, billing_mode, title, status,
            total_quota_trips, total_amount_idr, ppn_mode, ppn_rate, pph23_rate,
            notes, issued_by, issued_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
        )
        .run(
          poNumber,
          vendorId,
          periodMonth,
          billingMode,
          title,
          status,
          totalQuotaTrips,
          totalAmount,
          ppnMode,
          taxPreview.ppnRate,
          taxPreview.pph23Rate,
          b.notes ? String(b.notes).trim() : null,
          req.user!.id
        );
      poId = Number(ins.lastInsertRowid);
      const insLine = db.prepare(
        `INSERT INTO shuttle_po_lines (
          po_id, rate_card_id, corridor_code, bus_category, billing_mode,
          description, qty_units, unit_price_idr, ot_trips_est, ot_unit_price_idr, line_total_idr
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const ln of normalizedLines) {
        insLine.run(
          poId,
          ln.rate_card_id,
          ln.corridor_code,
          ln.bus_category,
          ln.billing_mode,
          ln.description,
          ln.qty_units,
          ln.unit_price_idr,
          ln.ot_trips_est,
          ln.ot_unit_price_idr,
          ln.line_total_idr
        );
      }
    });

    const created = db
      .prepare('SELECT po.*, v.name as vendor_name FROM shuttle_purchase_orders po JOIN shuttle_vendors v ON v.id = po.vendor_id WHERE po.id = ?')
      .get(poId);
    const lines = db.prepare('SELECT * FROM shuttle_po_lines WHERE po_id = ?').all(poId);
    recordAudit(db, req.user, 'SHUTTLE_PO_CREATED', 'SHUTTLE_PO', poId, null, { po_number: poNumber, total_amount_idr: totalAmount });
    liveEvents.emit('update', { type: 'SHUTTLE_PO_UPDATED', poId });
    res.status(201).json({ purchaseOrder: { ...(created as any), lines } });
  });

  app.patch('/api/shuttle/purchase-orders/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const poId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_purchase_orders WHERE id = ?').get(poId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Purchase Order not found' });
      return;
    }
    const b = req.body ?? {};
    const nextStatus = ['DRAFT', 'ISSUED', 'CLOSED', 'CANCELLED'].includes(String(b.status || '').toUpperCase())
      ? String(b.status).toUpperCase()
      : existing.status;
    db.prepare(
      `UPDATE shuttle_purchase_orders
       SET status = ?, notes = ?, title = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextStatus,
      b.notes !== undefined ? String(b.notes).trim() || null : existing.notes,
      b.title !== undefined ? String(b.title).trim() : existing.title,
      poId
    );
    const updated = db.prepare('SELECT * FROM shuttle_purchase_orders WHERE id = ?').get(poId);
    recordAudit(db, req.user, 'SHUTTLE_PO_UPDATED', 'SHUTTLE_PO', poId, existing, updated);
    res.json({ purchaseOrder: updated });
  });

  app.get('/api/shuttle/purchase-orders/:id/pdf', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const poId = Number(req.params.id);
    const po = db
      .prepare(
        `SELECT po.*, v.name as vendor_name, v.legal_name, v.npwp, v.has_npwp, v.pic_name, v.pic_phone,
                v.bank_name, v.bank_account_no, v.bank_account_name, v.contract_number
         FROM shuttle_purchase_orders po
         JOIN shuttle_vendors v ON v.id = po.vendor_id
         WHERE po.id = ?`
      )
      .get(poId) as any;
    if (!po) {
      res.status(404).json({ error: 'Purchase Order not found' });
      return;
    }
    const lines = db.prepare('SELECT * FROM shuttle_po_lines WHERE po_id = ? ORDER BY id ASC').all(poId) as Array<any>;
    const tax = computeIndonesianShuttleTax({
      grossAmountIdr: Number(po.total_amount_idr || 0),
      ppnMode: (po.ppn_mode || 'PPN_11') as ShuttlePpnMode,
      hasNpwp: Number(po.has_npwp ?? 1) === 1,
    });
    const format = String(req.query.format || 'html').toLowerCase();

    if (format === 'pdf') {
      const pdfLines: PdfLine[] = [
        { text: 'PURCHASE ORDER — SEWA SHUTTLE BUS SEIN-P', size: 15, bold: true, color: [0, 0.447, 0.871] },
        { text: `No. PO: ${po.po_number} | Periode: ${po.period_month} | Status: ${po.status}`, size: 10, bold: true, gapBefore: 4 },
        { text: `Vendor (PO Bus): ${po.legal_name || po.vendor_name} (NPWP: ${po.npwp || 'Non-NPWP'})`, size: 9.5, gapBefore: 4 },
        { text: `Skema Tagihan: ${po.billing_mode} | Kuota Ritase: ${po.total_quota_trips} trip`, size: 9.5 },
        { text: 'RINCIAN ITEM PO:', size: 10.5, bold: true, gapBefore: 10, color: [0, 0.447, 0.871] },
      ];
      lines.forEach((ln, i) => {
        pdfLines.push({
          text: `${i + 1}. ${ln.description} | Qty: ${ln.qty_units} x ${formatIdr(ln.unit_price_idr)} + OT ${ln.ot_trips_est} x ${formatIdr(ln.ot_unit_price_idr)} = ${formatIdr(ln.line_total_idr)}`,
          size: 8.8,
        });
      });
      pdfLines.push(
        { text: `DPP Subtotal: ${formatIdr(tax.dppAmountIdr)}`, size: 10, bold: true, gapBefore: 10 },
        { text: `PPN (${tax.ppnRate}%): ${formatIdr(tax.ppnAmountIdr)} | Potongan PPh 23 (${tax.pph23Rate}%): -${formatIdr(tax.pph23AmountIdr)}`, size: 9.5 },
        { text: `ESTIMASI NET PAYABLE: ${formatIdr(tax.netPayableIdr)}`, size: 11, bold: true, color: [0, 0.447, 0.871], gapBefore: 4 },
        { text: `Catatan Pajak: ${tax.taxLegalNote}`, size: 8.5, color: [0.35, 0.42, 0.52] }
      );
      const pdf = buildSimplePdf(pdfLines, `Purchase Order ${po.po_number}`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="PO_${po.po_number.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
      res.send(pdf);
      return;
    }

    const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="UTF-8" /><title>Purchase Order ${escHtml(po.po_number)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, sans-serif; color: #0f172a; background: #f1f5f9; margin: 0; padding: 14px; font-size: 11.5px; }
  .toolbar { max-width: 820px; margin: 0 auto 12px; display: flex; justify-content: space-between; align-items: center; background: #0f172a; color: #fff; padding: 10px 14px; border-radius: 8px; }
  .btn { border: none; border-radius: 6px; padding: 7px 12px; font-size: 12px; font-weight: 800; cursor: pointer; }
  .btn-primary { background: #0072de; color: #fff; } .btn-secondary { background: #334155; color: #fff; }
  .sheet { max-width: 820px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 20px; }
  .head { border-bottom: 2px solid #0072de; padding-bottom: 10px; margin-bottom: 14px; display: flex; justify-content: space-between; }
  .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 14px; }
  .box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px; background: #f8fafc; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border: 1px solid #cbd5e1; padding: 7px 8px; text-align: left; }
  th { background: #ebf5ff; color: #005bb5; font-size: 10.5px; text-transform: uppercase; }
  .num { text-align: right; white-space: nowrap; }
  .totals { margin-top: 12px; margin-left: auto; width: 340px; }
  .totals td { border: none; border-bottom: 1px solid #e2e8f0; padding: 5px 4px; }
  @media print { body { background: #fff; padding: 0; } .toolbar { display: none !important; } .sheet { border: none; max-width: 100%; padding: 0; } }
</style></head><body>
  <div class="toolbar">
    <div style="font-weight:800;">PURCHASE ORDER BUS • ${escHtml(po.po_number)}</div>
    <div style="display:flex;gap:8px;">
      <button type="button" id="gf-report-print" data-gf-action="print" class="btn btn-primary">Print / Save PDF</button>
      <button type="button" id="gf-report-close" data-gf-action="close" class="btn btn-secondary">Close</button>
    </div>
  </div>
  <div class="sheet">
    <div class="head">
      <div>
        <div style="font-size:17px;font-weight:900;color:#0072de;">PURCHASE ORDER (PO) SEWA SHUTTLE BUS</div>
        <div style="color:#475569;">PT Samsung Electronics Indonesia (SEIN-P Jababeka)</div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:14px;font-weight:900;">${escHtml(po.po_number)}</div>
        <div>Periode: <strong>${escHtml(po.period_month)}</strong> • Status: <strong>${escHtml(po.status)}</strong></div>
      </div>
    </div>
    <div class="meta-grid">
      <div class="box">
        <div style="font-weight:800;color:#005bb5;margin-bottom:4px;">VENDOR / PO BUS</div>
        <div><strong>${escHtml(po.legal_name || po.vendor_name)}</strong></div>
        <div>NPWP: ${escHtml(po.npwp || 'Non-NPWP')}</div>
        <div>PIC: ${escHtml(po.pic_name || '-')} (${escHtml(po.pic_phone || '-')})</div>
        <div>No. Kontrak: ${escHtml(po.contract_number || '-')}</div>
      </div>
      <div class="box">
        <div style="font-weight:800;color:#005bb5;margin-bottom:4px;">RINGKASAN KONTRAK & PEMBAYARAN</div>
        <div>Skema Tagihan: <strong>${escHtml(po.billing_mode)}</strong></div>
        <div>Kuota Ritase: <strong>${escHtml(po.total_quota_trips)} Ritase</strong></div>
        <div>Bank: ${escHtml(po.bank_name || '-')} — ${escHtml(po.bank_account_no || '-')}</div>
        <div>a.n. ${escHtml(po.bank_account_name || '-')}</div>
      </div>
    </div>
    <table>
      <thead><tr><th>#</th><th>Deskripsi Layanan</th><th>Skema</th><th class="num">Qty</th><th class="num">Harga Satuan</th><th class="num">Est. OT</th><th class="num">Total</th></tr></thead>
      <tbody>
        ${lines
          .map(
            (ln, i) => `<tr>
          <td>${i + 1}</td>
          <td><strong>${escHtml(ln.description)}</strong><div style="font-size:10px;color:#64748b;">${escHtml(ln.bus_category)}${ln.corridor_code ? ` • ${escHtml(ln.corridor_code)}` : ''}</div></td>
          <td>${escHtml(ln.billing_mode)}</td>
          <td class="num">${escHtml(ln.qty_units)}</td>
          <td class="num">${escHtml(formatIdr(ln.unit_price_idr))}</td>
          <td class="num">${escHtml(ln.ot_trips_est)} × ${escHtml(formatIdr(ln.ot_unit_price_idr))}</td>
          <td class="num"><strong>${escHtml(formatIdr(ln.line_total_idr))}</strong></td>
        </tr>`
          )
          .join('')}
      </tbody>
    </table>
    <table class="totals">
      <tr><td>Subtotal DPP</td><td class="num"><strong>${escHtml(formatIdr(tax.dppAmountIdr))}</strong></td></tr>
      <tr><td>PPN (${tax.ppnRate}%)</td><td class="num">${escHtml(formatIdr(tax.ppnAmountIdr))}</td></tr>
      <tr><td>Potongan PPh Pasal 23 (${tax.pph23Rate}%)</td><td class="num" style="color:#b91c1c;">-${escHtml(formatIdr(tax.pph23AmountIdr))}</td></tr>
      <tr style="font-size:13px;color:#005bb5;"><td><strong>Estimasi Net Payable</strong></td><td class="num"><strong>${escHtml(formatIdr(tax.netPayableIdr))}</strong></td></tr>
    </table>
    <div style="margin-top:8px;font-size:10.5px;color:#475569;">Dasar Pajak: ${escHtml(tax.taxLegalNote)}</div>
    ${po.notes ? `<div style="margin-top:8px;font-size:11px;">Catatan: ${escHtml(po.notes)}</div>` : ''}
  </div>
${REPORT_PAGE_TOOLBAR_SCRIPT}
</body></html>`;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });

  // =========================================================================
  // 4. BAP (BERITA ACARA PEMAKAIAN BUS / TRIP PROOF & RECONCILIATION)
  // =========================================================================
  app.get('/api/shuttle/bap', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const vendorId = req.query.vendor_id ? Number(req.query.vendor_id) : null;
    const periodMonth = String(req.query.period_month || getCurrentWibMonthStr()).trim();
    const range = getMonthDateRange(periodMonth);
    const periodStart = String(req.query.period_start || range.start).trim();
    const periodEnd = String(req.query.period_end || range.end).trim();

    const data = buildBapData(db, { vendorId, periodStart, periodEnd });
    res.json(data);
  });

  app.patch('/api/shuttle/runs/:runId/billing', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const runId = Number(req.params.runId);
    const existing = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ?').get(runId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle run not found' });
      return;
    }
    const b = req.body ?? {};
    const status = ['UNVERIFIED', 'BILLABLE', 'EXCLUDED', 'INVOICED'].includes(String(b.billing_status || '').toUpperCase())
      ? String(b.billing_status).toUpperCase()
      : existing.billing_status;
    const unitRate = b.unit_rate_idr !== undefined ? Math.max(0, Math.round(Number(b.unit_rate_idr))) : Number(existing.unit_rate_idr || 0);
    const lateMin = b.sla_late_minutes !== undefined ? Math.max(0, Math.round(Number(b.sla_late_minutes))) : Number(existing.sla_late_minutes || 0);

    db.prepare(
      `UPDATE shuttle_schedule_runs
       SET billing_status = ?, billing_note = ?, unit_rate_idr = ?, sla_late_minutes = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(status, b.billing_note !== undefined ? String(b.billing_note).trim() || null : existing.billing_note, unitRate, lateMin, runId);

    const updated = db.prepare('SELECT * FROM shuttle_schedule_runs WHERE id = ?').get(runId);
    recordAudit(db, req.user, 'SHUTTLE_RUN_BILLING_UPDATED', 'SHUTTLE_RUN', runId, existing, updated);
    res.json({ run: updated });
  });

  app.get('/api/shuttle/bap/pdf', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const vendorId = req.query.vendor_id ? Number(req.query.vendor_id) : null;
    const periodMonth = String(req.query.period_month || getCurrentWibMonthStr()).trim();
    const range = getMonthDateRange(periodMonth);
    const periodStart = String(req.query.period_start || range.start).trim();
    const periodEnd = String(req.query.period_end || range.end).trim();
    const format = String(req.query.format || 'html').toLowerCase();

    const data = buildBapData(db, { vendorId, periodStart, periodEnd });
    const vendorLabel = data.vendor ? `${data.vendor.legal_name || data.vendor.name}` : 'Semua Vendor PO Bus';

    if (format === 'pdf') {
      const lines: PdfLine[] = [
        { text: 'BERITA ACARA PEMAKAIAN SHUTTLE BUS (BAP RITASE)', size: 14, bold: true, color: [0, 0.447, 0.871] },
        { text: `Vendor: ${vendorLabel} | Periode: ${periodStart} s/d ${periodEnd}`, size: 10, bold: true, gapBefore: 4 },
        {
          text: `Total Run: ${data.summary.totalRuns} | Billable: ${data.summary.billableRuns} | Excluded: ${data.summary.excludedRuns} | SLA Telat: ${data.summary.slaLateRuns}`,
          size: 9.5,
          gapBefore: 4,
        },
        {
          text: `Subtotal Gross: ${formatIdr(data.summary.grossAmountIdr)} | Penalti SLA: -${formatIdr(data.summary.slaPenaltyIdr)} | DPP: ${formatIdr(data.summary.netBeforeTaxIdr)}`,
          size: 10,
          bold: true,
          color: [0, 0.447, 0.871],
          gapBefore: 6,
        },
      ];
      data.items.forEach((it, idx) => {
        lines.push({
          text: `${idx + 1}. ${it.service_date} ${it.departure_time} | ${it.bus_code} (${it.replacement_plate || it.registration_plate || '-'}) | ${it.route_label} | GPS:${it.gps_points_count} | ${it.evidence_flag} | ${formatIdr(it.net_amount_idr)}`,
          size: 8.2,
        });
      });
      const pdf = buildSimplePdf(lines, 'Berita Acara Pemakaian Shuttle Bus SEIN-P');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="BAP_Shuttle_${periodStart}_${periodEnd}.pdf"`);
      res.send(pdf);
      return;
    }

    const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="UTF-8" /><title>BAP Ritase Shuttle Bus ${escHtml(periodStart)} - ${escHtml(periodEnd)}</title>
<style>
  @page { size: A4 landscape; margin: 10mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, sans-serif; color: #0f172a; background: #f1f5f9; margin: 0; padding: 14px; font-size: 10.5px; }
  .toolbar { max-width: 1060px; margin: 0 auto 12px; display: flex; justify-content: space-between; align-items: center; background: #0f172a; color: #fff; padding: 10px 14px; border-radius: 8px; }
  .btn { border: none; border-radius: 6px; padding: 7px 12px; font-size: 12px; font-weight: 800; cursor: pointer; }
  .btn-primary { background: #0072de; color: #fff; } .btn-secondary { background: #334155; color: #fff; }
  .sheet { max-width: 1060px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 18px; }
  .head { border-bottom: 2px solid #0072de; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 6px; text-align: left; }
  th { background: #ebf5ff; color: #005bb5; font-size: 9.5px; text-transform: uppercase; }
  .num { text-align: right; white-space: nowrap; }
  .sig { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 28px; text-align: center; }
  .sig-line { margin-top: 52px; border-top: 1px solid #0f172a; padding-top: 4px; font-weight: 700; }
  @media print { body { background: #fff; padding: 0; } .toolbar { display: none !important; } .sheet { border: none; max-width: 100%; padding: 0; } }
</style></head><body>
  <div class="toolbar">
    <div style="font-weight:800;">BERITA ACARA RITASE (BAP) • ${escHtml(vendorLabel)} (${escHtml(periodStart)} – ${escHtml(periodEnd)})</div>
    <div style="display:flex;gap:8px;">
      <button type="button" id="gf-report-print" data-gf-action="print" class="btn btn-primary">Print / Save PDF</button>
      <button type="button" id="gf-report-close" data-gf-action="close" class="btn btn-secondary">Close</button>
    </div>
  </div>
  <div class="sheet">
    <div class="head">
      <div>
        <div style="font-size:15px;font-weight:900;color:#0072de;">BERITA ACARA PEMAKAIAN SHUTTLE BUS (BAP RITASE)</div>
        <div>Vendor: <strong>${escHtml(vendorLabel)}</strong> • Periode: <strong>${escHtml(periodStart)} s/d ${escHtml(periodEnd)}</strong></div>
      </div>
      <div style="text-align:right;">
        <div>Ritase Billable: <strong>${data.summary.billableRuns} / ${data.summary.totalRuns}</strong></div>
        <div style="color:#005bb5;font-weight:900;">Total DPP: ${escHtml(formatIdr(data.summary.netBeforeTaxIdr))}</div>
      </div>
    </div>
    <table>
      <thead><tr><th>#</th><th>Tanggal & Jam</th><th>NO BUS / Plat</th><th>Vendor</th><th>Rute</th><th>Tipe</th><th class="num">Pax</th><th class="num">GPS</th><th>Status Bukti</th><th class="num">Tarif</th><th class="num">Penalti</th><th class="num">Netto</th></tr></thead>
      <tbody>
        ${
          data.items.length === 0
            ? `<tr><td colspan="12" style="text-align:center;color:#64748b;padding:18px;">Belum ada ritase terpublikasi pada periode ini.</td></tr>`
            : data.items
                .map(
                  (it, i) => `<tr>
          <td>${i + 1}</td>
          <td>${escHtml(it.service_date)} ${escHtml(it.departure_time)}</td>
          <td><strong>${escHtml(it.bus_code)}</strong><div style="font-size:9px;color:#64748b;">${escHtml(it.replacement_plate ? `Pengganti: ${it.replacement_plate}` : it.registration_plate || '-')}</div></td>
          <td>${escHtml(it.vendor_name)}</td>
          <td>${escHtml(it.route_label)}</td>
          <td>${escHtml(it.billing_type)}</td>
          <td class="num">${it.boarded_count || it.passenger_count}/${it.seat_capacity}</td>
          <td class="num">${it.gps_points_count}</td>
          <td><strong>${escHtml(it.evidence_flag)}</strong>${it.sla_late_minutes > 0 ? ` (+${it.sla_late_minutes}m)` : ''}</td>
          <td class="num">${escHtml(formatIdr(it.unit_rate_idr))}</td>
          <td class="num" style="color:#b91c1c;">${it.penalty_idr > 0 ? `-${escHtml(formatIdr(it.penalty_idr))}` : '-'}</td>
          <td class="num"><strong>${escHtml(formatIdr(it.net_amount_idr))}</strong></td>
        </tr>`
                )
                .join('')
        }
      </tbody>
    </table>
    <div class="sig">
      <div>Mengetahui, PIC Shuttle Bus SEIN-P<div class="sig-line">PT Samsung Electronics Indonesia</div></div>
      <div>Disetujui, Perwakilan PO Bus<div class="sig-line">${escHtml(vendorLabel)}</div></div>
    </div>
  </div>
${REPORT_PAGE_TOOLBAR_SCRIPT}
</body></html>`;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });

  // =========================================================================
  // 5. VENDOR INVOICES & 3-WAY MATCHING (PO <-> BAP <-> INVOICE) + INDONESIAN TAX
  //    (No multi-stage approval per user preference #4; direct verify & pay)
  // =========================================================================
  app.get('/api/shuttle/invoices', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const today = getTodayWibDateStr();
    const vendorId = req.query.vendor_id ? Number(req.query.vendor_id) : null;
    const periodMonth = req.query.period_month ? String(req.query.period_month).trim() : null;

    const where: string[] = [];
    const args: any[] = [];
    if (vendorId) {
      where.push('inv.vendor_id = ?');
      args.push(vendorId);
    }
    if (periodMonth) {
      where.push('inv.period_month = ?');
      args.push(periodMonth);
    }
    const sqlWhere = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const rows = db
      .prepare(
        `SELECT inv.*, v.name as vendor_name, v.code as vendor_code, v.npwp as vendor_npwp, v.has_npwp as vendor_has_npwp,
                po.po_number, po.total_amount_idr as po_budget_idr, po.total_quota_trips as po_quota_trips
         FROM shuttle_invoices inv
         JOIN shuttle_vendors v ON v.id = inv.vendor_id
         LEFT JOIN shuttle_purchase_orders po ON po.id = inv.po_id
         ${sqlWhere}
         ORDER BY inv.invoice_date DESC, inv.id DESC`
      )
      .all(...args) as Array<any>;

    const enriched = rows.map((inv) => {
      const items = db.prepare('SELECT * FROM shuttle_invoice_items WHERE invoice_id = ? ORDER BY service_date ASC, id ASC').all(inv.id);
      const aging = evaluateComplianceStatus(inv.due_date, today);
      const isOverdue = inv.payment_status !== 'PAID' && aging.daysRemaining !== null && aging.daysRemaining < 0;
      return {
        ...inv,
        items,
        days_until_due: aging.daysRemaining,
        is_overdue: isOverdue,
      };
    });

    res.json({ invoices: enriched });
  });

  app.post('/api/shuttle/invoices', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const b = req.body ?? {};
    const vendorId = Number(b.vendor_id);
    const invoiceNumber = String(b.invoice_number || '').trim();
    if (!vendorId || !invoiceNumber) {
      res.status(400).json({ error: 'vendor_id and invoice_number are required' });
      return;
    }
    const vendor = db.prepare('SELECT * FROM shuttle_vendors WHERE id = ?').get(vendorId) as any;
    if (!vendor) {
      res.status(404).json({ error: 'Shuttle vendor not found' });
      return;
    }
    const dupInv = db.prepare('SELECT id FROM shuttle_invoices WHERE UPPER(invoice_number) = UPPER(?)').get(invoiceNumber);
    if (dupInv) {
      res.status(409).json({ error: `Invoice number "${invoiceNumber}" already exists` });
      return;
    }

    const periodMonth = /^\d{4}-\d{2}$/.test(String(b.period_month || '').trim())
      ? String(b.period_month).trim()
      : getCurrentWibMonthStr();
    const range = getMonthDateRange(periodMonth);
    const periodStart = String(b.period_start || range.start).trim();
    const periodEnd = String(b.period_end || range.end).trim();
    const invoiceDate = String(b.invoice_date || getTodayWibDateStr()).trim();
    const dueDate =
      String(b.due_date || '').trim() ||
      new Date(new Date(`${invoiceDate}T00:00:00+07:00`).getTime() + 30 * 86_400_000).toISOString().slice(0, 10);

    let poRow: any = null;
    if (b.po_id) {
      poRow = db.prepare('SELECT * FROM shuttle_purchase_orders WHERE id = ?').get(Number(b.po_id));
    } else {
      poRow = db
        .prepare("SELECT * FROM shuttle_purchase_orders WHERE vendor_id = ? AND period_month = ? AND status != 'CANCELLED' ORDER BY id DESC LIMIT 1")
        .get(vendorId, periodMonth);
    }

    // Run live BAP trip-proof reconciliation for 3-Way Match
    const bap = buildBapData(db, {
      vendorId,
      periodStart,
      periodEnd,
      preferredBillingMode: (poRow?.billing_mode || vendor.default_billing_mode || 'HYBRID') as ShuttleBillingMode,
    });

    const systemVerifiedTrips = bap.summary.billableRuns;
    const systemExpectedGross = bap.summary.grossAmountIdr;
    const slaLateCount = bap.summary.slaLateRuns;
    const slaPenaltyIdr = b.sla_penalty_idr !== undefined ? Math.max(0, Math.round(Number(b.sla_penalty_idr))) : bap.summary.slaPenaltyIdr;

    const vendorClaimedTrips =
      b.vendor_claimed_trips !== undefined && b.vendor_claimed_trips !== ''
        ? Math.max(0, Math.round(Number(b.vendor_claimed_trips)))
        : systemVerifiedTrips;
    const vendorClaimedAmountIdr =
      b.vendor_claimed_amount_idr !== undefined && b.vendor_claimed_amount_idr !== ''
        ? Math.max(0, Math.round(Number(b.vendor_claimed_amount_idr)))
        : systemExpectedGross;

    const discrepancyTrips = vendorClaimedTrips - systemVerifiedTrips;
    const discrepancyAmountIdr = vendorClaimedAmountIdr - systemExpectedGross;

    // Indonesian Tax calculation uses verified/agreed DPP (or claimed if explicitly matching/override)
    const basisGross = b.use_claimed_as_dpp ? vendorClaimedAmountIdr : systemExpectedGross > 0 ? systemExpectedGross : vendorClaimedAmountIdr;
    const ppnMode: ShuttlePpnMode =
      b.ppn_mode === 'EXEMPT_PUBLIC_TRANSPORT' || b.ppn_mode === 'PPN_11' || b.ppn_mode === 'PPN_12'
        ? b.ppn_mode
        : ((poRow?.ppn_mode || vendor.default_ppn_mode || 'PPN_11') as ShuttlePpnMode);
    const hasNpwp = b.has_npwp !== undefined ? Boolean(b.has_npwp) : Number(vendor.has_npwp ?? 1) === 1;
    const tax = computeIndonesianShuttleTax({
      grossAmountIdr: basisGross,
      slaPenaltyIdr,
      ppnMode,
      hasNpwp,
    });

    let matchStatus: 'MATCHED' | 'DISCREPANCY' | 'OVER_PO' = 'MATCHED';
    if (poRow && Number(poRow.total_amount_idr || 0) > 0 && vendorClaimedAmountIdr > Number(poRow.total_amount_idr)) {
      matchStatus = 'OVER_PO';
    } else if (discrepancyTrips !== 0 || Math.abs(discrepancyAmountIdr) > 1000) {
      matchStatus = 'DISCREPANCY';
    }

    const paymentStatus = matchStatus === 'MATCHED' ? 'VERIFIED' : 'DISPUTED';

    let invoiceId = 0;
    runInTransaction(db, () => {
      const ins = db
        .prepare(
          `INSERT INTO shuttle_invoices (
            invoice_number, vendor_id, po_id, period_month, period_start, period_end,
            invoice_date, due_date, faktur_pajak_no, attachment_url,
            vendor_claimed_trips, vendor_claimed_amount_idr,
            system_verified_trips, system_expected_amount_idr,
            discrepancy_trips, discrepancy_amount_idr,
            sla_late_count, sla_penalty_idr,
            dpp_amount_idr, ppn_mode, ppn_rate, ppn_amount_idr,
            pph23_rate, pph23_amount_idr, net_payable_idr,
            match_status, payment_status, notes, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          invoiceNumber,
          vendorId,
          poRow ? poRow.id : null,
          periodMonth,
          periodStart,
          periodEnd,
          invoiceDate,
          dueDate,
          b.faktur_pajak_no ? String(b.faktur_pajak_no).trim() : null,
          b.attachment_url ? String(b.attachment_url).trim() : null,
          vendorClaimedTrips,
          vendorClaimedAmountIdr,
          systemVerifiedTrips,
          systemExpectedGross,
          discrepancyTrips,
          discrepancyAmountIdr,
          slaLateCount,
          slaPenaltyIdr,
          tax.dppAmountIdr,
          tax.ppnMode,
          tax.ppnRate,
          tax.ppnAmountIdr,
          tax.pph23Rate,
          tax.pph23AmountIdr,
          tax.netPayableIdr,
          matchStatus,
          paymentStatus,
          b.notes ? String(b.notes).trim() : null,
          req.user!.id
        );
      invoiceId = Number(ins.lastInsertRowid);

      const insItem = db.prepare(
        `INSERT INTO shuttle_invoice_items (
          invoice_id, run_id, service_date, departure_time, bus_code, route_label,
          billing_type, gps_points_count, sla_late_minutes, unit_amount_idr, penalty_idr, net_item_idr, included, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const it of bap.items) {
        insItem.run(
          invoiceId,
          it.run_id,
          it.service_date,
          it.departure_time,
          it.bus_code,
          it.route_label,
          it.billing_type,
          it.gps_points_count,
          it.sla_late_minutes,
          it.unit_rate_idr,
          it.penalty_idr,
          it.net_amount_idr,
          it.billable ? 1 : 0,
          it.evidence_flag
        );
        if (it.billable) {
          db.prepare("UPDATE shuttle_schedule_runs SET billing_status = 'INVOICED', unit_rate_idr = ? WHERE id = ?").run(
            it.unit_rate_idr,
            it.run_id
          );
        }
      }
    });

    const created = db
      .prepare('SELECT inv.*, v.name as vendor_name, po.po_number FROM shuttle_invoices inv JOIN shuttle_vendors v ON v.id = inv.vendor_id LEFT JOIN shuttle_purchase_orders po ON po.id = inv.po_id WHERE inv.id = ?')
      .get(invoiceId);
    const items = db.prepare('SELECT * FROM shuttle_invoice_items WHERE invoice_id = ?').all(invoiceId);
    recordAudit(db, req.user, 'SHUTTLE_INVOICE_CREATED', 'SHUTTLE_INVOICE', invoiceId, null, {
      invoice_number: invoiceNumber,
      match_status: matchStatus,
      net_payable_idr: tax.netPayableIdr,
    });
    liveEvents.emit('update', { type: 'SHUTTLE_INVOICE_UPDATED', invoiceId });
    res.status(201).json({ invoice: { ...(created as any), items }, tax });
  });

  app.patch('/api/shuttle/invoices/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM shuttle_invoices WHERE id = ?').get(id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Shuttle invoice not found' });
      return;
    }
    const b = req.body ?? {};
    const nextPayStatus = ['DRAFT', 'VERIFIED', 'PAID', 'DISPUTED'].includes(String(b.payment_status || '').toUpperCase())
      ? String(b.payment_status).toUpperCase()
      : existing.payment_status;
    const paidAt = nextPayStatus === 'PAID' ? String(b.paid_at || existing.paid_at || new Date().toISOString()) : existing.paid_at;

    db.prepare(
      `UPDATE shuttle_invoices
       SET payment_status = ?, paid_at = ?, payment_reference = ?, faktur_pajak_no = ?, attachment_url = ?, notes = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextPayStatus,
      paidAt,
      b.payment_reference !== undefined ? String(b.payment_reference).trim() || null : existing.payment_reference,
      b.faktur_pajak_no !== undefined ? String(b.faktur_pajak_no).trim() || null : existing.faktur_pajak_no,
      b.attachment_url !== undefined ? String(b.attachment_url).trim() || null : existing.attachment_url,
      b.notes !== undefined ? String(b.notes).trim() || null : existing.notes,
      id
    );

    const updated = db.prepare('SELECT * FROM shuttle_invoices WHERE id = ?').get(id);
    recordAudit(db, req.user, 'SHUTTLE_INVOICE_UPDATED', 'SHUTTLE_INVOICE', id, existing, updated);
    res.json({ invoice: updated });
  });

  app.get('/api/shuttle/invoices/:id/pdf', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const id = Number(req.params.id);
    const inv = db
      .prepare(
        `SELECT inv.*, v.name as vendor_name, v.legal_name, v.npwp, v.has_npwp, v.bank_name, v.bank_account_no, v.bank_account_name,
                po.po_number, po.total_amount_idr as po_budget_idr
         FROM shuttle_invoices inv
         JOIN shuttle_vendors v ON v.id = inv.vendor_id
         LEFT JOIN shuttle_purchase_orders po ON po.id = inv.po_id
         WHERE inv.id = ?`
      )
      .get(id) as any;
    if (!inv) {
      res.status(404).json({ error: 'Shuttle invoice not found' });
      return;
    }
    const items = db.prepare('SELECT * FROM shuttle_invoice_items WHERE invoice_id = ? ORDER BY service_date ASC, id ASC').all(id) as Array<any>;
    const format = String(req.query.format || 'html').toLowerCase();

    if (format === 'pdf') {
      const lines: PdfLine[] = [
        { text: 'LEMBAR VERIFIKASI INVOICE & 3-WAY MATCH SHUTTLE BUS', size: 14, bold: true, color: [0, 0.447, 0.871] },
        { text: `Invoice: ${inv.invoice_number} | PO: ${inv.po_number || '-'} | Status Match: ${inv.match_status}`, size: 10, bold: true, gapBefore: 4 },
        { text: `Vendor: ${inv.legal_name || inv.vendor_name} (NPWP: ${inv.npwp || 'Non-NPWP'})`, size: 9.5, gapBefore: 4 },
        { text: `Periode: ${inv.period_start} s/d ${inv.period_end} | Jatuh Tempo: ${inv.due_date} | Payment: ${inv.payment_status}`, size: 9.5 },
        { text: `Klaim Vendor: ${inv.vendor_claimed_trips} rit (${formatIdr(inv.vendor_claimed_amount_idr)})`, size: 9.5, gapBefore: 6 },
        { text: `Verifikasi Sistem BAP: ${inv.system_verified_trips} rit (${formatIdr(inv.system_expected_amount_idr)})`, size: 9.5 },
        { text: `Selisih (Discrepancy): ${inv.discrepancy_trips} rit (${formatIdr(inv.discrepancy_amount_idr)})`, size: 9.5, bold: true },
        { text: `DPP: ${formatIdr(inv.dpp_amount_idr)} | PPN (${inv.ppn_rate}%): +${formatIdr(inv.ppn_amount_idr)} | PPh 23 (${inv.pph23_rate}%): -${formatIdr(inv.pph23_amount_idr)}`, size: 9.5, gapBefore: 6 },
        { text: `NET PAYABLE: ${formatIdr(inv.net_payable_idr)}`, size: 11.5, bold: true, color: [0, 0.447, 0.871], gapBefore: 4 },
      ];
      const pdf = buildSimplePdf(lines, `Verifikasi Invoice ${inv.invoice_number}`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Invoice_Verify_${inv.invoice_number.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
      res.send(pdf);
      return;
    }

    const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="UTF-8" /><title>Verifikasi Invoice ${escHtml(inv.invoice_number)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, sans-serif; color: #0f172a; background: #f1f5f9; margin: 0; padding: 14px; font-size: 11px; }
  .toolbar { max-width: 820px; margin: 0 auto 12px; display: flex; justify-content: space-between; align-items: center; background: #0f172a; color: #fff; padding: 10px 14px; border-radius: 8px; }
  .btn { border: none; border-radius: 6px; padding: 7px 12px; font-size: 12px; font-weight: 800; cursor: pointer; }
  .btn-primary { background: #0072de; color: #fff; } .btn-secondary { background: #334155; color: #fff; }
  .sheet { max-width: 820px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 20px; }
  .head { border-bottom: 2px solid #0072de; padding-bottom: 10px; margin-bottom: 14px; display: flex; justify-content: space-between; }
  .grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 12px; }
  .kpi { border: 1px solid #cbd5e1; border-radius: 6px; padding: 9px; background: #f8fafc; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 7px; text-align: left; }
  th { background: #ebf5ff; color: #005bb5; font-size: 10px; text-transform: uppercase; }
  .num { text-align: right; white-space: nowrap; }
  @media print { body { background: #fff; padding: 0; } .toolbar { display: none !important; } .sheet { border: none; max-width: 100%; padding: 0; } }
</style></head><body>
  <div class="toolbar">
    <div style="font-weight:800;">VERIFIKASI INVOICE 3-WAY MATCH • ${escHtml(inv.invoice_number)}</div>
    <div style="display:flex;gap:8px;">
      <button type="button" id="gf-report-print" data-gf-action="print" class="btn btn-primary">Print / Save PDF</button>
      <button type="button" id="gf-report-close" data-gf-action="close" class="btn btn-secondary">Close</button>
    </div>
  </div>
  <div class="sheet">
    <div class="head">
      <div>
        <div style="font-size:16px;font-weight:900;color:#0072de;">LEMBAR VERIFIKASI INVOICE SHUTTLE BUS (3-WAY MATCH)</div>
        <div>Vendor: <strong>${escHtml(inv.legal_name || inv.vendor_name)}</strong> • NPWP: ${escHtml(inv.npwp || 'Non-NPWP')}</div>
        <div>Faktur Pajak: ${escHtml(inv.faktur_pajak_no || '-')} • Rekening: ${escHtml(inv.bank_name || '-')} ${escHtml(inv.bank_account_no || '-')}</div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:13px;font-weight:900;">${escHtml(inv.invoice_number)}</div>
        <div>Match: <strong>${escHtml(inv.match_status)}</strong> • Payment: <strong>${escHtml(inv.payment_status)}</strong></div>
        <div>Jatuh Tempo: ${escHtml(inv.due_date)}</div>
      </div>
    </div>
    <div class="grid3">
      <div class="kpi"><div style="font-size:10px;color:#64748b;">1. PURCHASE ORDER</div><strong>${escHtml(inv.po_number || 'Tanpa PO')}</strong><div>Plafon: ${escHtml(formatIdr(inv.po_budget_idr || 0))}</div></div>
      <div class="kpi"><div style="font-size:10px;color:#64748b;">2. BAP SISTEM (GPS/TRIP)</div><strong>${inv.system_verified_trips} Ritase Valid</strong><div>Nilai: ${escHtml(formatIdr(inv.system_expected_amount_idr))}</div></div>
      <div class="kpi"><div style="font-size:10px;color:#64748b;">3. TAGIHAN VENDOR</div><strong>${inv.vendor_claimed_trips} Ritase</strong><div>Klaim: ${escHtml(formatIdr(inv.vendor_claimed_amount_idr))}</div><div style="color:${inv.discrepancy_amount_idr !== 0 ? '#b91c1c' : '#005bb5'};font-weight:700;">Selisih: ${inv.discrepancy_trips} rit (${escHtml(formatIdr(inv.discrepancy_amount_idr))})</div></div>
    </div>
    <table>
      <thead><tr><th>Komponen Perhitungan Pajak & Pembayaran</th><th class="num">Nominal (IDR)</th></tr></thead>
      <tbody>
        <tr><td>Dasar Pengenaan Pajak (DPP setelah Penalti SLA ${escHtml(formatIdr(inv.sla_penalty_idr))})</td><td class="num"><strong>${escHtml(formatIdr(inv.dpp_amount_idr))}</strong></td></tr>
        <tr><td>PPN (${inv.ppn_rate}% — ${escHtml(inv.ppn_mode)})</td><td class="num">+ ${escHtml(formatIdr(inv.ppn_amount_idr))}</td></tr>
        <tr><td>Potongan PPh Pasal 23 (${inv.pph23_rate}%)</td><td class="num" style="color:#b91c1c;">- ${escHtml(formatIdr(inv.pph23_amount_idr))}</td></tr>
        <tr style="background:#ebf5ff;font-size:13px;color:#005bb5;"><td><strong>TOTAL NET PAYABLE KE VENDOR</strong></td><td class="num"><strong>${escHtml(formatIdr(inv.net_payable_idr))}</strong></td></tr>
      </tbody>
    </table>
    <div style="margin-top:14px;font-weight:800;color:#005bb5;">Rincian Ritase Terlampir (${items.length} baris)</div>
    <table>
      <thead><tr><th>Tanggal</th><th>Bus</th><th>Rute</th><th>Tipe</th><th class="num">GPS</th><th>Bukti</th><th class="num">Netto</th></tr></thead>
      <tbody>
        ${items
          .map(
            (it) => `<tr><td>${escHtml(it.service_date)} ${escHtml(it.departure_time)}</td><td>${escHtml(it.bus_code)}</td><td>${escHtml(it.route_label)}</td><td>${escHtml(it.billing_type)}</td><td class="num">${it.gps_points_count}</td><td>${escHtml(it.note || '-')}</td><td class="num">${escHtml(formatIdr(it.net_item_idr))}</td></tr>`
          )
          .join('')}
      </tbody>
    </table>
  </div>
${REPORT_PAGE_TOOLBAR_SCRIPT}
</body></html>`;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });

  app.get('/api/shuttle/invoices/export.csv', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const periodMonth = req.query.period_month ? String(req.query.period_month).trim() : null;
    const rows = periodMonth
      ? (db
          .prepare(
            `SELECT inv.*, v.name as vendor_name, v.npwp, po.po_number
             FROM shuttle_invoices inv
             JOIN shuttle_vendors v ON v.id = inv.vendor_id
             LEFT JOIN shuttle_purchase_orders po ON po.id = inv.po_id
             WHERE inv.period_month = ?
             ORDER BY inv.invoice_date DESC`
          )
          .all(periodMonth) as Array<any>)
      : (db
          .prepare(
            `SELECT inv.*, v.name as vendor_name, v.npwp, po.po_number
             FROM shuttle_invoices inv
             JOIN shuttle_vendors v ON v.id = inv.vendor_id
             LEFT JOIN shuttle_purchase_orders po ON po.id = inv.po_id
             ORDER BY inv.invoice_date DESC`
          )
          .all() as Array<any>);

    const headers = [
      'Invoice Number',
      'PO Number',
      'Vendor',
      'NPWP',
      'Period',
      'Invoice Date',
      'Due Date',
      'Faktur Pajak',
      'Claimed Trips',
      'Verified Trips',
      'Discrepancy Trips',
      'Claimed Amount IDR',
      'Verified Amount IDR',
      'SLA Penalty IDR',
      'DPP IDR',
      'PPN Rate %',
      'PPN IDR',
      'PPh 23 Rate %',
      'PPh 23 IDR',
      'Net Payable IDR',
      '3-Way Match',
      'Payment Status',
      'Payment Ref',
    ];
    const lines = [
      headers.map(csvCell).join(','),
      ...rows.map((r) =>
        [
          r.invoice_number,
          r.po_number || '-',
          r.vendor_name,
          r.npwp || 'Non-NPWP',
          r.period_month,
          r.invoice_date,
          r.due_date,
          r.faktur_pajak_no || '-',
          r.vendor_claimed_trips,
          r.system_verified_trips,
          r.discrepancy_trips,
          r.vendor_claimed_amount_idr,
          r.system_expected_amount_idr,
          r.sla_penalty_idr,
          r.dpp_amount_idr,
          r.ppn_rate,
          r.ppn_amount_idr,
          r.pph23_rate,
          r.pph23_amount_idr,
          r.net_payable_idr,
          r.match_status,
          r.payment_status,
          r.payment_reference || '-',
        ]
          .map(csvCell)
          .join(',')
      ),
    ];

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="shuttle_invoices_${periodMonth || 'all'}.csv"`);
    res.send('\uFEFF' + lines.join('\n'));
  });

  // =========================================================================
  // 6. LOAD FACTOR, NO-SHOW, SLA & DOWNSIZE RECOMMENDATION ANALYTICS (B4)
  // =========================================================================
  app.get('/api/shuttle/analytics/load-factor', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const periodMonth = String(req.query.period_month || getCurrentWibMonthStr()).trim();
    const range = getMonthDateRange(periodMonth);
    const periodStart = String(req.query.period_start || range.start).trim();
    const periodEnd = String(req.query.period_end || range.end).trim();

    const bap = buildBapData(db, { vendorId: null, periodStart, periodEnd });
    const rateCards = db.prepare('SELECT * FROM shuttle_rate_cards WHERE is_active = 1').all() as ShuttleRateCardLite[];

    const byBusRoute = new Map<
      string,
      {
        corridorCode: string;
        routeLabel: string;
        busCode: string;
        busCategory: string;
        seatCapacity: number;
        runCount: number;
        totalPassengers: number;
        boardedPassengers: number;
        noShowPassengers: number;
        lateRuns: number;
        totalCostIdr: number;
        vendorId: number | null;
      }
    >();

    let totalCap = 0;
    let totalPax = 0;
    let totalBoarded = 0;
    let totalNoShow = 0;
    let totalLate = 0;
    let totalEstimatedCostIdr = 0;

    for (const it of bap.items) {
      totalCap += Math.max(1, it.seat_capacity);
      totalPax += it.passenger_count;
      totalBoarded += it.boarded_count;
      totalNoShow += it.no_show_count;
      if (it.sla_late_minutes > 0) totalLate += 1;
      totalEstimatedCostIdr += it.net_amount_idr;

      const key = `${it.bus_code}::${it.corridor_code || 'GEN'}`;
      const agg = byBusRoute.get(key) || {
        corridorCode: it.corridor_code || 'GENERAL',
        routeLabel: it.route_label,
        busCode: it.bus_code,
        busCategory: it.bus_category,
        seatCapacity: it.seat_capacity,
        runCount: 0,
        totalPassengers: 0,
        boardedPassengers: 0,
        noShowPassengers: 0,
        lateRuns: 0,
        totalCostIdr: 0,
        vendorId: it.vendor_id,
      };
      agg.runCount += 1;
      agg.totalPassengers += it.passenger_count;
      agg.boardedPassengers += it.boarded_count;
      agg.noShowPassengers += it.no_show_count;
      if (it.sla_late_minutes > 0) agg.lateRuns += 1;
      agg.totalCostIdr += it.net_amount_idr;
      byBusRoute.set(key, agg);
    }

    const routes = Array.from(byBusRoute.values()).map((r) => {
      const avgPax = r.runCount > 0 ? r.totalPassengers / r.runCount : 0;
      const loadFactorPct = Math.round((avgPax / Math.max(1, r.seatCapacity)) * 100);
      const avgRate = r.runCount > 0 ? Math.round(r.totalCostIdr / r.runCount) : 850_000;
      const medRate = resolveRunRateFromCards({
        vendorId: r.vendorId,
        corridorCode: r.corridorCode,
        busCategory: 'MEDIUM_BUS',
        rateCards,
      }).unitRateIdr;
      return {
        ...r,
        avgPassengers: Number(avgPax.toFixed(1)),
        loadFactorPct,
        estimatedRatePerTripIdr: avgRate,
        mediumBusRatePerTripIdr: medRate,
      };
    });

    const downsizeRecommendations = computeDownsizeRecommendations(routes);
    const overallLoadFactorPct = totalCap > 0 ? Math.round((totalPax / totalCap) * 100) : 0;
    const noShowRatePct = totalPax > 0 ? Math.round((totalNoShow / totalPax) * 100) : 0;
    const onTimeSlaPct = bap.items.length > 0 ? Math.round(((bap.items.length - totalLate) / bap.items.length) * 100) : 100;

    // Repeat No-Show Employee / Department Reliability Report
    const topNoShowRows = db
      .prepare(
        `SELECT o.user_id,
                u.nickname as employee_name,
                u.group_username,
                COALESCE(d.name, 'General') as department_name,
                COUNT(*) as booked_count,
                SUM(CASE WHEN o.attendance_status = 'BOARDED' THEN 1 ELSE 0 END) as boarded_count,
                SUM(CASE WHEN o.attendance_status = 'NO_SHOW' THEN 1 ELSE 0 END) as no_show_count
         FROM shuttle_orders o
         JOIN users u ON u.id = o.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE o.service_date >= ? AND o.service_date <= ? AND o.status != 'CANCELLED'
         GROUP BY o.user_id
         HAVING no_show_count > 0
         ORDER BY no_show_count DESC, booked_count DESC
         LIMIT 20`
      )
      .all(periodStart, periodEnd) as Array<any>;

    const topNoShowPassengers = topNoShowRows.map((r) => ({
      user_id: Number(r.user_id),
      employee_name: r.employee_name,
      group_username: r.group_username,
      department_name: r.department_name,
      booked_count: Number(r.booked_count || 0),
      boarded_count: Number(r.boarded_count || 0),
      no_show_count: Number(r.no_show_count || 0),
      no_show_rate_pct: Number(r.booked_count) > 0 ? Math.round((Number(r.no_show_count) / Number(r.booked_count)) * 100) : 0,
    }));

    const totalWaitlisted = (
      db
        .prepare("SELECT COUNT(*) as c FROM shuttle_orders WHERE service_date >= ? AND service_date <= ? AND status = 'WAITLISTED'")
        .get(periodStart, periodEnd) as { c: number }
    ).c;

    res.json({
      periodStart,
      periodEnd,
      summary: {
        totalRuns: bap.items.length,
        totalPassengers: totalPax,
        totalBoarded,
        totalNoShow,
        totalWaitlisted,
        overallLoadFactorPct,
        noShowRatePct,
        onTimeSlaPct,
        totalEstimatedCostIdr,
        potentialMonthlySavingsIdr: downsizeRecommendations.reduce((a, r) => a + r.estMonthlySavingsIdr, 0),
      },
      routes: routes.sort((a, b) => a.loadFactorPct - b.loadFactorPct),
      downsizeRecommendations,
      topNoShowPassengers,
    });
  });
}
