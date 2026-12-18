/**
 * Pure TypeScript Shuttle Bus Billing, Indonesian Tax (PPN & PPh 23),
 * SLA Late Calculation, Compliance Alert & Load Factor Analytics Engine.
 * Zero DOM or Leaflet imports so both frontend UI and Vitest tests can import directly.
 */

export type ShuttleBillingMode = 'PER_TRIP' | 'MONTHLY_FIXED' | 'HYBRID';
export type ShuttlePpnMode = 'EXEMPT_PUBLIC_TRANSPORT' | 'PPN_11' | 'PPN_12';
export type ComplianceStatus = 'VALID' | 'EXPIRING_SOON' | 'EXPIRED' | 'UNSET';

export interface IndonesianTaxInput {
  grossAmountIdr: number;
  slaPenaltyIdr?: number;
  ppnMode: ShuttlePpnMode;
  hasNpwp: boolean;
}

export interface IndonesianTaxBreakdown {
  grossAmountIdr: number;
  slaPenaltyIdr: number;
  dppAmountIdr: number;
  ppnMode: ShuttlePpnMode;
  ppnRate: number;
  ppnAmountIdr: number;
  pph23Rate: number;
  pph23AmountIdr: number;
  netPayableIdr: number;
  taxLegalNote: string;
}

/**
 * Indonesian prevailing tax rules for corporate charter / shuttle bus services:
 * - PPN:
 *   - EXEMPT_PUBLIC_TRANSPORT (0%): Jasa angkutan umum darat plat kuning bebas PPN (UU PPN / PMK).
 *   - PPN_11 (11%): Tarif efektif 12% x 11/12 DPP nilai lain untuk jasa non-mewah (PMK 131/2024).
 *   - PPN_12 (12%): Tarif standar 12% UU HPP jika tanpa DPP nilai lain.
 * - PPh Pasal 23:
 *   - 2% dari DPP untuk jasa sewa kendaraan / transportasi charter (vendor ber-NPWP).
 *   - 4% dari DPP jika vendor tidak memiliki NPWP (tarif 100% lebih tinggi, Pasal 23 ayat 1a UU PPh).
 */
export function computeIndonesianShuttleTax(input: IndonesianTaxInput): IndonesianTaxBreakdown {
  const grossAmountIdr = Math.max(0, Math.round(Number(input.grossAmountIdr || 0)));
  const slaPenaltyIdr = Math.max(0, Math.min(grossAmountIdr, Math.round(Number(input.slaPenaltyIdr || 0))));
  const dppAmountIdr = Math.max(0, grossAmountIdr - slaPenaltyIdr);

  const ppnMode: ShuttlePpnMode =
    input.ppnMode === 'EXEMPT_PUBLIC_TRANSPORT' || input.ppnMode === 'PPN_12' ? input.ppnMode : 'PPN_11';

  const ppnRate = ppnMode === 'EXEMPT_PUBLIC_TRANSPORT' ? 0 : ppnMode === 'PPN_12' ? 12 : 11;
  const pph23Rate = input.hasNpwp ? 2 : 4;

  const ppnAmountIdr = Math.round((dppAmountIdr * ppnRate) / 100);
  const pph23AmountIdr = Math.round((dppAmountIdr * pph23Rate) / 100);
  const netPayableIdr = Math.max(0, dppAmountIdr + ppnAmountIdr - pph23AmountIdr);

  const taxLegalNote =
    ppnMode === 'EXEMPT_PUBLIC_TRANSPORT'
      ? `Bebas PPN 0% (Angkutan Umum) • PPh 23 ${pph23Rate}% (${input.hasNpwp ? 'NPWP' : 'Non-NPWP'})`
      : ppnMode === 'PPN_12'
      ? `PPN 12% (UU HPP) • PPh 23 ${pph23Rate}% (${input.hasNpwp ? 'NPWP' : 'Non-NPWP'})`
      : `PPN 11% Efektif (PMK 131/2024: 12% × 11/12 DPP) • PPh 23 ${pph23Rate}% (${input.hasNpwp ? 'NPWP' : 'Non-NPWP'})`;

  return {
    grossAmountIdr,
    slaPenaltyIdr,
    dppAmountIdr,
    ppnMode,
    ppnRate,
    ppnAmountIdr,
    pph23Rate,
    pph23AmountIdr,
    netPayableIdr,
    taxLegalNote,
  };
}

export interface ShuttleRateCardLite {
  id: number;
  vendor_id: number;
  corridor_code?: string | null;
  bus_category: 'BIG_BUS' | 'MEDIUM_BUS' | string;
  billing_mode: 'PER_TRIP' | 'MONTHLY_FIXED' | string;
  base_rate_idr: number;
  ot_surcharge_idr: number;
  shift2_surcharge_idr: number;
  extra_trip_rate_idr: number;
  included_monthly_trips: number;
  is_active?: number;
}

export interface RunRateResolution {
  rateCardId: number | null;
  billingMode: 'PER_TRIP' | 'MONTHLY_FIXED';
  billingType: 'REGULAR' | 'OT_1900' | 'SHIFT_2' | 'MONTHLY_FIXED' | 'EXTRA_TRIP';
  unitRateIdr: number;
  monthlyFixedRateIdr: number;
  surchargeIdr: number;
}

export function resolveRunRateFromCards(params: {
  vendorId: number | null;
  corridorCode?: string | null;
  busCategory?: string | null;
  departureTime?: string | null;
  shiftCode?: string | null;
  rateCards: ShuttleRateCardLite[];
  preferredBillingMode?: ShuttleBillingMode | null;
}): RunRateResolution {
  const { vendorId, corridorCode, busCategory, departureTime, shiftCode, rateCards, preferredBillingMode } = params;
  const cat = String(busCategory || 'BIG_BUS').toUpperCase() === 'MEDIUM_BUS' ? 'MEDIUM_BUS' : 'BIG_BUS';
  const activeCards = rateCards.filter((rc) => Number(rc.is_active ?? 1) === 1 && (!vendorId || Number(rc.vendor_id) === Number(vendorId)));

  const matchCard = (modeFilter?: 'PER_TRIP' | 'MONTHLY_FIXED') => {
    const pool = modeFilter ? activeCards.filter((c) => c.billing_mode === modeFilter) : activeCards;
    return (
      pool.find((c) => c.corridor_code === corridorCode && c.bus_category === cat) ||
      pool.find((c) => !c.corridor_code && c.bus_category === cat) ||
      pool.find((c) => c.corridor_code === corridorCode) ||
      pool[0] ||
      null
    );
  };

  const card =
    preferredBillingMode === 'MONTHLY_FIXED'
      ? matchCard('MONTHLY_FIXED') || matchCard('PER_TRIP')
      : preferredBillingMode === 'PER_TRIP'
      ? matchCard('PER_TRIP') || matchCard('MONTHLY_FIXED')
      : matchCard('PER_TRIP') || matchCard('MONTHLY_FIXED');

  const isOt = String(departureTime || '') === '19:00' || String(shiftCode || '').toUpperCase().includes('OT');
  const isShift2 = String(shiftCode || '').toUpperCase().includes('SHIFT_2');

  if (!card) {
    const fallbackBase = cat === 'MEDIUM_BUS' ? 520_000 : 750_000;
    const surcharge = isOt ? 150_000 : isShift2 ? 100_000 : 0;
    return {
      rateCardId: null,
      billingMode: 'PER_TRIP',
      billingType: isOt ? 'OT_1900' : isShift2 ? 'SHIFT_2' : 'REGULAR',
      unitRateIdr: fallbackBase + surcharge,
      monthlyFixedRateIdr: 0,
      surchargeIdr: surcharge,
    };
  }

  const surchargeIdr = isOt
    ? Math.max(0, Number(card.ot_surcharge_idr || 0))
    : isShift2
    ? Math.max(0, Number(card.shift2_surcharge_idr || 0))
    : 0;

  if (card.billing_mode === 'MONTHLY_FIXED') {
    const includedTrips = Math.max(1, Number(card.included_monthly_trips || 44));
    const amortizedPerTrip = Math.round(Number(card.base_rate_idr || 0) / includedTrips);
    return {
      rateCardId: card.id,
      billingMode: 'MONTHLY_FIXED',
      billingType: isOt ? 'OT_1900' : 'MONTHLY_FIXED',
      unitRateIdr: isOt ? Math.max(Number(card.extra_trip_rate_idr || amortizedPerTrip), 0) + surchargeIdr : amortizedPerTrip,
      monthlyFixedRateIdr: Math.max(0, Number(card.base_rate_idr || 0)),
      surchargeIdr,
    };
  }

  const baseTrip = Math.max(0, Number(card.base_rate_idr || 0));
  return {
    rateCardId: card.id,
    billingMode: 'PER_TRIP',
    billingType: isOt ? 'OT_1900' : isShift2 ? 'SHIFT_2' : 'REGULAR',
    unitRateIdr: baseTrip + surchargeIdr,
    monthlyFixedRateIdr: 0,
    surchargeIdr,
  };
}

/**
 * Computes SLA late minutes for a shuttle run in WIB (UTC+7):
 * - Shift 1 Berangkat (04:30 INBOUND): guaranteed arrival <= 07:00 WIB at SEIN-P.
 * - Shift 2 Main Prod Berangkat (18:00 INBOUND): arrival <= 20:00 WIB.
 * - Shift 2 SMD Berangkat (20:00 INBOUND): arrival <= 22:00 WIB.
 * - Outbound waves: departure start within +15 min of scheduled departure_time.
 */
export function computeRunSlaLateMinutes(params: {
  serviceDate: string;
  departureTime: string;
  direction: string;
  shiftCode?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}): number {
  const { serviceDate, departureTime, direction, shiftCode, startedAt, completedAt } = params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(serviceDate || ''))) return 0;

  const parseWibDateTime = (dateStr: string, hhmm: string): number => {
    const dt = new Date(`${dateStr}T${hhmm}:00+07:00`);
    return Number.isNaN(dt.getTime()) ? NaN : dt.getTime();
  };

  if (String(direction).toUpperCase() === 'INBOUND' && completedAt) {
    const actualMs = new Date(completedAt).getTime();
    if (Number.isNaN(actualMs)) return 0;
    const sc = String(shiftCode || '').toUpperCase();
    const slaTargetTime =
      sc === 'SHIFT_2_MAIN_PROD' ? '20:00' : sc === 'SHIFT_2_SMD' ? '22:00' : '07:00';
    const targetMs = parseWibDateTime(serviceDate, slaTargetTime);
    if (Number.isNaN(targetMs)) return 0;
    return actualMs > targetMs ? Math.round((actualMs - targetMs) / 60_000) : 0;
  }

  if (String(direction).toUpperCase() === 'OUTBOUND' && startedAt && /^\d{2}:\d{2}$/.test(String(departureTime || ''))) {
    const startMs = new Date(startedAt).getTime();
    const schedMs = parseWibDateTime(serviceDate, departureTime);
    if (Number.isNaN(startMs) || Number.isNaN(schedMs)) return 0;
    const graceMs = schedMs + 15 * 60_000;
    return startMs > graceMs ? Math.round((startMs - graceMs) / 60_000) : 0;
  }

  return 0;
}

export function evaluateComplianceStatus(expiryDateStr?: string | null, todayWibStr?: string): {
  status: ComplianceStatus;
  daysRemaining: number | null;
} {
  const clean = String(expiryDateStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return { status: 'UNSET', daysRemaining: null };
  }
  const today = todayWibStr || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const expMs = new Date(`${clean}T00:00:00+07:00`).getTime();
  const nowMs = new Date(`${today}T00:00:00+07:00`).getTime();
  if (Number.isNaN(expMs) || Number.isNaN(nowMs)) {
    return { status: 'UNSET', daysRemaining: null };
  }
  const days = Math.round((expMs - nowMs) / 86_400_000);
  if (days < 0) return { status: 'EXPIRED', daysRemaining: days };
  if (days <= 14) return { status: 'EXPIRING_SOON', daysRemaining: days };
  return { status: 'VALID', daysRemaining: days };
}

export interface RouteUtilizationInput {
  corridorCode: string;
  routeLabel: string;
  busCode: string;
  busCategory: string;
  seatCapacity: number;
  runCount: number;
  totalPassengers: number;
  boardedPassengers: number;
  noShowPassengers: number;
  estimatedRatePerTripIdr: number;
  mediumBusRatePerTripIdr?: number;
}

export interface DownsizeRecommendation {
  corridorCode: string;
  routeLabel: string;
  busCode: string;
  currentCategory: string;
  currentCapacity: number;
  avgPassengers: number;
  loadFactorPct: number;
  runCount: number;
  recommendedCategory: 'MEDIUM_BUS';
  recommendedCapacity: number;
  estMonthlySavingsIdr: number;
}

/**
 * Identifies BIG_BUS (45-seat) routes with avg < 22 passengers over >= 2 runs
 * that can safely downsize to MEDIUM_BUS (29-seat) to reduce charter PO costs.
 */
export function computeDownsizeRecommendations(rows: RouteUtilizationInput[]): DownsizeRecommendation[] {
  const recs: DownsizeRecommendation[] = [];
  for (const r of rows) {
    if (String(r.busCategory).toUpperCase() !== 'BIG_BUS' || r.seatCapacity <= 29) continue;
    if (r.runCount < 2) continue;
    const avgPax = r.totalPassengers / Math.max(1, r.runCount);
    const loadPct = Math.round((avgPax / Math.max(1, r.seatCapacity)) * 100);
    if (avgPax < 22) {
      const medRate = r.mediumBusRatePerTripIdr ?? Math.round(r.estimatedRatePerTripIdr * 0.72);
      const diffPerTrip = Math.max(0, r.estimatedRatePerTripIdr - medRate);
      // Assume ~44 trips/month (22 working days x 2 directions) or scaled from observed runs
      const estMonthlySavingsIdr = Math.round(diffPerTrip * Math.max(22, Math.min(44, r.runCount * 4)));
      recs.push({
        corridorCode: r.corridorCode,
        routeLabel: r.routeLabel,
        busCode: r.busCode,
        currentCategory: r.busCategory,
        currentCapacity: r.seatCapacity,
        avgPassengers: Number(avgPax.toFixed(1)),
        loadFactorPct: loadPct,
        runCount: r.runCount,
        recommendedCategory: 'MEDIUM_BUS',
        recommendedCapacity: 29,
        estMonthlySavingsIdr,
      });
    }
  }
  return recs.sort((a, b) => b.estMonthlySavingsIdr - a.estMonthlySavingsIdr);
}

export function formatIdr(amount: number): string {
  const n = Math.round(Number(amount || 0));
  return `Rp ${n.toLocaleString('id-ID')}`;
}

export interface VendorDispatchRunLine {
  bus_code: string;
  vendor_name?: string | null;
  route_label: string;
  seat_capacity?: number;
  passenger_count?: number;
  driver_name?: string | null;
  replacement_plate?: string | null;
  registration_plate?: string | null;
}

export function buildVendorDispatchSummaryText(params: {
  serviceDate: string;
  departureTime: string;
  direction: string;
  waveTitle?: string;
  runs: VendorDispatchRunLine[];
  vendorFilter?: string | null;
}): string {
  const dirLabel = params.direction === 'INBOUND' ? 'BERANGKAT (-> SEIN-P)' : 'PULANG (SEIN-P ->)';
  const filtered = params.vendorFilter
    ? params.runs.filter((r) => (r.vendor_name || 'Charter Bus') === params.vendorFilter)
    : params.runs;

  const grouped = new Map<string, VendorDispatchRunLine[]>();
  for (const r of filtered) {
    const vName = String(r.vendor_name || 'Charter Bus').trim();
    const list = grouped.get(vName) || [];
    list.push(r);
    grouped.set(vName, list);
  }

  const lines: string[] = [
    `*JADWAL SHUTTLE BUS SEIN-P*`,
    `Tanggal: ${params.serviceDate} | Jam: ${params.departureTime} WIB | ${dirLabel}`,
  ];
  if (params.waveTitle) {
    lines.push(`Gelombang: ${params.waveTitle}`);
  }
  lines.push(`Total Armada: ${filtered.length} Bus`);
  lines.push('');

  for (const [vendor, vRuns] of grouped.entries()) {
    lines.push(`*[PO: ${vendor}] (${vRuns.length} Bus)*`);
    vRuns.forEach((r, idx) => {
      const plate = r.replacement_plate ? `Plat Pengganti: ${r.replacement_plate}` : r.registration_plate || '-';
      const drv = r.driver_name || 'Pool Fleksibel';
      lines.push(
        `${idx + 1}. *${r.bus_code}* | ${String(r.route_label || '').toUpperCase()} | ${r.passenger_count || 0}/${r.seat_capacity || 45} Seat | Supir: ${drv} | ${plate}`
      );
    });
    lines.push('');
  }

  lines.push(`Mohon armada stand-by 15 menit sebelum jadwal & aktifkan GPS GalaxyFleet.`);
  return lines.join('\n');
}
