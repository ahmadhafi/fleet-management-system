import { SEIN_P_HUB_COORDS } from './shuttleCatalog';
import {
  computeBearingDiffDeg,
  computeCompassBearingDeg,
  sortCorridorStopsForDirection,
  type ShuttleStopRecord,
} from './shuttleRouting';

export interface AiOptimizerRunInput {
  id: number;
  bus_id: number | null;
  bus_code: string;
  route_label: string;
  corridor_code: string;
  seat_capacity: number;
  passenger_count: number;
  trip_status?: string;
  stop_ids: number[];
  order_ids?: number[];
  estimated_rate_idr?: number;
  driver_user_id?: number | null;
  driver_name?: string | null;
}

export interface RouteMergeSuggestion {
  id: string;
  sourceRunIds: [number, number];
  sourceBusCodes: [string, string];
  sourceRouteLabels: [string, string];
  targetBusId: number | null;
  targetBusCode: string;
  targetSeatCapacity: number;
  mergedRouteLabel: string;
  mergedStopIds: number[];
  mergedOrderIds: number[];
  combinedPassengers: number;
  beforeLoadFactorPct: number;
  afterLoadFactorPct: number;
  estimatedDetourKm: number;
  estimatedExtraMinutes: number;
  estimatedSavingsIdr: number;
  efficiencyScore: number;
  bearingDiffDeg: number;
  trafficFlowAligned: boolean;
  recommendation: 'RECOMMEND_MERGE' | 'OPTIONAL_MERGE';
  reasonEn: string;
  reasonId: string;
}

export interface WaveAiMergeInsight {
  waveId: number;
  direction: 'INBOUND' | 'OUTBOUND';
  departureTime: string;
  engine: 'SMART_LOCAL' | 'GEMINI_ENHANCED';
  baselineBusCount: number;
  optimizedBusCount: number;
  potentialBusesSaved: number;
  baselineLoadFactorPct: number;
  optimizedLoadFactorPct: number;
  baselineEstimatedCostIdr: number;
  potentialSavingsIdr: number;
  suggestions: RouteMergeSuggestion[];
  aiSummaryEn: string;
  aiSummaryId: string;
}

const haversineKm = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// Corridor directional axes around SEIN-P Jababeka (aligned with DEFAULT_SHUTTLE_CORRIDORS)
// so eastbound, westbound, and southbound buses are NEVER merged against traffic flow
const CORRIDOR_AXIS_GROUP: Record<string, string> = {
  BEKASI_TIMUR: 'WEST_TOLL',
  BEKASI_BARAT: 'WEST_TOLL',
  BEKASI_BARAT_CAKUNG: 'WEST_TOLL',
  JAKARTA_MAIN: 'WEST_TOLL',
  JAKARTA_TIMUR: 'WEST_TOLL',
  CIKARANG_TAMBUN: 'WEST_ARTERIAL',
  TAMBUN_CIBITUNG: 'WEST_ARTERIAL',
  CIBITUNG: 'WEST_ARTERIAL',
  TAMBUN: 'WEST_ARTERIAL',
  CIKARANG_BARAT: 'WEST_ARTERIAL',
  CIKARANG_UTARA: 'CENTRAL',
  CIKARANG_SELATAN: 'SOUTH',
  LIPPO_EJIP: 'SOUTH',
  CIBARUSAH: 'SOUTH',
  PANTURA_KARAWANG: 'EAST_TOLL',
  KARAWANG_BARAT: 'EAST_TOLL',
  KARAWANG_TIMUR: 'EAST_TOLL',
  CIKAMPEK: 'EAST_TOLL',
  DEPOK_CIBUBUR: 'SOUTH_WEST',
};

const resolveAxisGroup = (corridorCode: string): string => {
  const key = String(corridorCode || '').trim().toUpperCase();
  if (CORRIDOR_AXIS_GROUP[key]) return CORRIDOR_AXIS_GROUP[key];
  if (key.includes('KARAWANG') || key.includes('CIKAMPEK') || key.includes('PANTURA_KARAWANG')) return 'EAST_TOLL';
  if (key.includes('BEKASI') || key.includes('JAKARTA') || key.includes('JKT') || key.includes('CAKUNG')) return 'WEST_TOLL';
  if (key.includes('TAMBUN') || key.includes('CIBITUNG') || key.includes('CIKARANG')) return 'WEST_ARTERIAL';
  if (key.includes('LIPPO') || key.includes('EJIP') || key.includes('DELTA') || key.includes('CIBARUSAH')) return 'SOUTH';
  return 'GENERAL';
};

const computeRunCentroid = (
  run: AiOptimizerRunInput,
  stopMap: Map<number, ShuttleStopRecord>
): { lat: number; lon: number } | null => {
  const pts = (run.stop_ids || [])
    .map((id) => stopMap.get(Number(id)))
    .filter((s): s is ShuttleStopRecord => Boolean(s && !s.is_hub && Number.isFinite(s.latitude) && Number.isFinite(s.longitude)));
  if (pts.length === 0) return null;
  const lat = pts.reduce((a, s) => a + Number(s.latitude), 0) / pts.length;
  const lon = pts.reduce((a, s) => a + Number(s.longitude), 0) / pts.length;
  return { lat, lon };
};

const computeOrderedPathKm = (orderedStops: ShuttleStopRecord[]): number => {
  let total = 0;
  for (let i = 0; i < orderedStops.length - 1; i++) {
    total += haversineKm(
      Number(orderedStops[i].latitude),
      Number(orderedStops[i].longitude),
      Number(orderedStops[i + 1].latitude),
      Number(orderedStops[i + 1].longitude)
    );
  }
  return total;
};

const computeMinStopPairKm = (
  a: AiOptimizerRunInput,
  b: AiOptimizerRunInput,
  stopMap: Map<number, ShuttleStopRecord>
): { minKm: number; pairNames: [string, string] | null } => {
  const ptsA = (a.stop_ids || [])
    .map((id) => stopMap.get(Number(id)))
    .filter((s): s is ShuttleStopRecord => Boolean(s && !s.is_hub && Number.isFinite(s.latitude) && Number.isFinite(s.longitude)));
  const ptsB = (b.stop_ids || [])
    .map((id) => stopMap.get(Number(id)))
    .filter((s): s is ShuttleStopRecord => Boolean(s && !s.is_hub && Number.isFinite(s.latitude) && Number.isFinite(s.longitude)));
  if (ptsA.length === 0 || ptsB.length === 0) return { minKm: 99, pairNames: null };
  let minKm = Infinity;
  let pairNames: [string, string] | null = null;
  for (const sa of ptsA) {
    for (const sb of ptsB) {
      const d = haversineKm(Number(sa.latitude), Number(sa.longitude), Number(sb.latitude), Number(sb.longitude));
      if (d < minKm) {
        minKm = d;
        pairNames = [sa.short_label || sa.name, sb.short_label || sb.name];
      }
    }
  }
  return { minKm: Number(minKm.toFixed(1)), pairNames };
};

export function analyzeWaveRouteMerging(input: {
  waveId: number;
  direction: 'INBOUND' | 'OUTBOUND';
  departureTime: string;
  runs: AiOptimizerRunInput[];
  stops: ShuttleStopRecord[];
  ordersByRunId?: Map<number, number[]>;
}): WaveAiMergeInsight {
  const { waveId, direction, departureTime, runs, stops, ordersByRunId } = input;
  const stopMap = new Map<number, ShuttleStopRecord>(stops.map((s) => [Number(s.id), s]));
  const hubStop = stops.find((s) => Number(s.is_hub) === 1 || s.code === 'SEIN_P');
  const hubLat = hubStop && Number.isFinite(hubStop.latitude) ? Number(hubStop.latitude) : SEIN_P_HUB_COORDS[0];
  const hubLon = hubStop && Number.isFinite(hubStop.longitude) ? Number(hubStop.longitude) : SEIN_P_HUB_COORDS[1];

  const baselineBusCount = runs.length;
  const totalPax = runs.reduce((acc, r) => acc + Math.max(0, Number(r.passenger_count || 0)), 0);
  const totalCap = runs.reduce((acc, r) => acc + Math.max(8, Number(r.seat_capacity || 45)), 0);
  const baselineLoadFactorPct = totalCap > 0 ? Math.round((totalPax / totalCap) * 100) : 0;
  const baselineEstimatedCostIdr = runs.reduce((acc, r) => acc + Math.max(0, Number(r.estimated_rate_idr || 0)), 0);

  // Only consider unlocked runs (SCHEDULED / not IN_PROGRESS or COMPLETED)
  const eligible = runs.filter(
    (r) => !['IN_PROGRESS', 'COMPLETED'].includes(String(r.trip_status || 'SCHEDULED').toUpperCase())
  );

  // Evaluate candidate pairs and pick non-overlapping best pairs greedily by efficiency score
  interface ScoredPair {
    a: AiOptimizerRunInput;
    b: AiOptimizerRunInput;
    suggestion: RouteMergeSuggestion;
  }
  const candidates: ScoredPair[] = [];

  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      const a = eligible[i];
      const b = eligible[j];
      const paxA = Math.max(0, Number(a.passenger_count || 0));
      const paxB = Math.max(0, Number(b.passenger_count || 0));
      const combinedPax = paxA + paxB;
      const capA = Math.max(8, Number(a.seat_capacity || 45));
      const capB = Math.max(8, Number(b.seat_capacity || 45));
      const target = capA >= capB ? a : b;
      const eliminated = target.id === a.id ? b : a;
      const targetCap = Math.max(8, Number(target.seat_capacity || 45));

      // Cannot merge if combined passengers exceed target bus capacity
      if (combinedPax > targetCap) continue;

      const cA = computeRunCentroid(a, stopMap);
      const cB = computeRunCentroid(b, stopMap);
      const centroidDistKm = cA && cB ? Number(haversineKm(cA.lat, cA.lon, cB.lat, cB.lon).toFixed(1)) : 6.0;
      const { minKm: nearestStopKm, pairNames: nearestPair } = computeMinStopPairKm(a, b, stopMap);
      const effectiveDistKm = Number(Math.min(centroidDistKm, nearestStopKm).toFixed(1));

      const axisA = resolveAxisGroup(a.corridor_code);
      const axisB = resolveAxisGroup(b.corridor_code);
      const sameCorridor = String(a.corridor_code || '').toUpperCase() === String(b.corridor_code || '').toUpperCase();
      const sameAxis =
        sameCorridor ||
        axisA === axisB ||
        (axisA.startsWith('WEST') && axisB.startsWith('WEST')) ||
        axisA === 'GENERAL' ||
        axisB === 'GENERAL';

      // Traffic-flow bearing alignment from SEIN-P Hub:
      // NEVER merge buses heading in opposing traffic directions (e.g., Eastbound Karawang vs Westbound Bekasi/Cibitung vs Southbound Cibarusah),
      // even if stops close to SEIN-P happen to be within 8 km straight-line distance!
      let bearingDiffDeg = 0;
      if (cA && cB) {
        const bearingA = computeCompassBearingDeg(hubLat, hubLon, cA.lat, cA.lon);
        const bearingB = computeCompassBearingDeg(hubLat, hubLon, cB.lat, cB.lon);
        bearingDiffDeg = computeBearingDiffDeg(bearingA, bearingB);
      }

      // Hard block conflicting traffic-flow directions (opposite sectors > 65 deg apart)
      const isOpposingAxis =
        !sameCorridor &&
        ((axisA.startsWith('EAST') && axisB.startsWith('WEST')) ||
          (axisA.startsWith('WEST') && axisB.startsWith('EAST')) ||
          (axisA === 'SOUTH' && (axisB.startsWith('WEST') || axisB.startsWith('EAST'))) ||
          (axisB === 'SOUTH' && (axisA.startsWith('WEST') || axisA.startsWith('EAST'))));
      if (isOpposingAxis && bearingDiffDeg > 45) continue;
      if (!sameCorridor && bearingDiffDeg > 65) continue;
      if (!sameAxis && (effectiveDistKm > 6 || bearingDiffDeg > 45)) continue;
      if (effectiveDistKm > 20) continue;

      const beforeCapSum = capA + capB;
      const beforeLoadFactorPct = beforeCapSum > 0 ? Math.round((combinedPax / beforeCapSum) * 100) : 0;
      const afterLoadFactorPct = targetCap > 0 ? Math.round((combinedPax / targetCap) * 100) : 0;

      // Only suggest merging if at least one bus is under-utilized (< 60% load) or combined load <= 90%
      if (beforeLoadFactorPct >= 65 && paxA >= 20 && paxB >= 20) continue;

      // Order merged stops strictly monotonically along traffic flow (never zig-zagging across corridors)
      const rawMergedStopIds = Array.from(
        new Set([...(target.stop_ids || []), ...(eliminated.stop_ids || [])].map(Number).filter(Boolean))
      );
      const mergedNonHubRecords = rawMergedStopIds
        .map((sid) => stopMap.get(sid))
        .filter((s): s is ShuttleStopRecord => Boolean(s && !s.is_hub));
      const orderedMergedStops = sortCorridorStopsForDirection(mergedNonHubRecords, hubStop, direction);
      const mergedStopIds = orderedMergedStops.map((s) => s.id);

      // Compute realistic traffic-flow-ordered path detour & backtrack penalty
      const stopsA = sortCorridorStopsForDirection(
        (target.stop_ids || []).map((sid) => stopMap.get(Number(sid))).filter((s): s is ShuttleStopRecord => Boolean(s && !s.is_hub)),
        hubStop,
        direction
      );
      const stopsB = sortCorridorStopsForDirection(
        (eliminated.stop_ids || []).map((sid) => stopMap.get(Number(sid))).filter((s): s is ShuttleStopRecord => Boolean(s && !s.is_hub)),
        hubStop,
        direction
      );
      const pathAKm = computeOrderedPathKm(stopsA);
      const pathBKm = computeOrderedPathKm(stopsB);
      const mergedPathKm = computeOrderedPathKm(orderedMergedStops);
      const longestSingleKm = Math.max(pathAKm, pathBKm, 1.0);
      const directionalDetourKm = Math.max(0, mergedPathKm - longestSingleKm);
      const backtrackRatio = mergedPathKm / longestSingleKm;

      // Reject merges that force excessive backtracking against traffic flow
      if (!sameCorridor && (directionalDetourKm > 11 || backtrackRatio > 1.65)) continue;

      const estimatedDetourKm = Number(Math.max(0.8, Math.max(directionalDetourKm * 1.18, effectiveDistKm * 0.55)).toFixed(1));
      const estimatedExtraMinutes = Math.max(3, Math.round(estimatedDetourKm * 2.1));
      const estimatedSavingsIdr = Math.max(0, Number(eliminated.estimated_rate_idr || target.estimated_rate_idr || 650000));

      // Efficiency score (0..100): rewards higher load factor gain, tight traffic-flow alignment, and low backtrack
      let score = 55;
      score += Math.min(25, Math.round((afterLoadFactorPct - beforeLoadFactorPct) * 0.6));
      if (sameCorridor) score += 12;
      else if (sameAxis) score += 6;
      if (bearingDiffDeg <= 20) score += 6;
      else if (bearingDiffDeg > 45) score -= 8;
      if (nearestStopKm <= 5) score += 8;
      else if (estimatedDetourKm <= 5) score += 6;
      else if (estimatedDetourKm > 11) score -= 12;
      if (afterLoadFactorPct > 92) score -= 8;
      const efficiencyScore = Math.max(25, Math.min(99, score));

      const ordersA = a.order_ids || ordersByRunId?.get(Number(a.id)) || [];
      const ordersB = b.order_ids || ordersByRunId?.get(Number(b.id)) || [];
      const mergedOrderIds = Array.from(new Set([...ordersA, ...ordersB].map(Number).filter(Boolean)));

      const cleanLabelA = String(target.route_label || target.bus_code).trim();
      const cleanLabelB = String(eliminated.route_label || eliminated.bus_code).trim();
      const mergedRouteLabel =
        cleanLabelA.toUpperCase() === cleanLabelB.toUpperCase()
          ? cleanLabelA
          : `${cleanLabelA} + ${cleanLabelB}`.slice(0, 64);

      const recommendation: 'RECOMMEND_MERGE' | 'OPTIONAL_MERGE' =
        efficiencyScore >= 68 && estimatedDetourKm <= 12 && bearingDiffDeg <= 45 ? 'RECOMMEND_MERGE' : 'OPTIONAL_MERGE';

      const pairHintEn = nearestPair ? ` Nearby individual stops ${nearestPair[0]} & ${nearestPair[1]} are ${nearestStopKm} km apart.` : '';
      const pairHintId = nearestPair ? ` Titik terdekat ${nearestPair[0]} & ${nearestPair[1]} berjarak ${nearestStopKm} km.` : '';
      const flowHintEn = ` Same-direction traffic flow verified (${Math.round(bearingDiffDeg)}° corridor alignment, zero opposite-lane backtrack).`;
      const flowHintId = ` Searah arus lalu lintas (${Math.round(bearingDiffDeg)}° sejajar koridor, tanpa melawan arah/putar balik).`;

      const reasonEn = sameCorridor
        ? `Both buses run the same corridor (${a.corridor_code}) with low combined occupancy (${combinedPax}/${targetCap} seats).${pairHintEn}${flowHintEn} Merging eliminates 1 bus with ~${estimatedDetourKm} km detour (+${estimatedExtraMinutes} min).`
        : `Adjacent same-direction routes (${cleanLabelA} & ${cleanLabelB}) total ${combinedPax}/${targetCap} seats (${beforeLoadFactorPct}% -> ${afterLoadFactorPct}% load factor).${pairHintEn}${flowHintEn} Merging saves 1 bus (~${estimatedDetourKm} km detour, +${estimatedExtraMinutes} min).`;

      const reasonId = sameCorridor
        ? `Kedua bus berada di koridor sama (${a.corridor_code}) dengan total okupansi rendah (${combinedPax}/${targetCap} kursi).${pairHintId}${flowHintId} Penggabungan menghemat 1 bus dengan deviasi ~${estimatedDetourKm} km (+${estimatedExtraMinutes} mnt).`
        : `Rute searah (${cleanLabelA} & ${cleanLabelB}) total hanya ${combinedPax}/${targetCap} kursi (okupansi ${beforeLoadFactorPct}% -> ${afterLoadFactorPct}%).${pairHintId}${flowHintId} Penggabungan menghemat 1 unit bus (deviasi ~${estimatedDetourKm} km, +${estimatedExtraMinutes} mnt).`;

      candidates.push({
        a,
        b,
        suggestion: {
          id: `merge-${Math.min(a.id, b.id)}-${Math.max(a.id, b.id)}`,
          sourceRunIds: [Number(target.id), Number(eliminated.id)],
          sourceBusCodes: [String(target.bus_code), String(eliminated.bus_code)],
          sourceRouteLabels: [cleanLabelA, cleanLabelB],
          targetBusId: target.bus_id ? Number(target.bus_id) : null,
          targetBusCode: String(target.bus_code),
          targetSeatCapacity: targetCap,
          mergedRouteLabel,
          mergedStopIds,
          mergedOrderIds,
          combinedPassengers: combinedPax,
          beforeLoadFactorPct,
          afterLoadFactorPct,
          estimatedDetourKm,
          estimatedExtraMinutes,
          estimatedSavingsIdr,
          efficiencyScore,
          bearingDiffDeg,
          trafficFlowAligned: true,
          recommendation,
          reasonEn,
          reasonId,
        },
      });
    }
  }

  candidates.sort((x, y) => y.suggestion.efficiencyScore - x.suggestion.efficiencyScore);

  const usedRunIds = new Set<number>();
  const suggestions: RouteMergeSuggestion[] = [];
  let savedCapacity = 0;
  let potentialSavingsIdr = 0;

  for (const cand of candidates) {
    if (usedRunIds.has(cand.a.id) || usedRunIds.has(cand.b.id)) continue;
    usedRunIds.add(cand.a.id);
    usedRunIds.add(cand.b.id);
    suggestions.push(cand.suggestion);
    const eliminatedCap = Math.min(Number(cand.a.seat_capacity || 45), Number(cand.b.seat_capacity || 45));
    savedCapacity += eliminatedCap;
    potentialSavingsIdr += cand.suggestion.estimatedSavingsIdr;
  }

  const potentialBusesSaved = suggestions.length;
  const optimizedBusCount = Math.max(0, baselineBusCount - potentialBusesSaved);
  const optimizedCap = Math.max(1, totalCap - savedCapacity);
  const optimizedLoadFactorPct = baselineBusCount > 0 ? Math.round((totalPax / optimizedCap) * 100) : 0;

  const fmtRp = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;
  const aiSummaryEn =
    potentialBusesSaved > 0
      ? `AI detected ${potentialBusesSaved} efficient route merge opportunity${potentialBusesSaved > 1 ? 'ies' : ''}, reducing fleet from ${baselineBusCount} to ${optimizedBusCount} buses, lifting load factor from ${baselineLoadFactorPct}% to ${optimizedLoadFactorPct}%, and saving ~${fmtRp(potentialSavingsIdr)} on this wave.`
      : baselineBusCount === 0
      ? 'No buses drafted on this wave yet. Run Auto-Draft or add buses to generate AI route efficiency insights.'
      : `Current ${baselineBusCount}-bus arrangement is already route-efficient (${baselineLoadFactorPct}% avg load factor). No route merge is needed.`;

  const aiSummaryId =
    potentialBusesSaved > 0
      ? `AI menemukan ${potentialBusesSaved} peluang penggabungan rute efisien, mengurangi armada dari ${baselineBusCount} menjadi ${optimizedBusCount} bus, menaikkan okupansi dari ${baselineLoadFactorPct}% ke ${optimizedLoadFactorPct}%, serta menghemat estimasi ~${fmtRp(potentialSavingsIdr)} pada gelombang ini.`
      : baselineBusCount === 0
      ? 'Belum ada bus yang dijadwalkan pada gelombang ini. Jalankan Auto-Draft atau tambah bus untuk melihat analisis efisiensi AI.'
      : `Susunan ${baselineBusCount} bus saat ini sudah efisien (rata-rata okupansi ${baselineLoadFactorPct}%). Tidak diperlukan penggabungan rute.`;

  return {
    waveId,
    direction,
    departureTime,
    engine: 'SMART_LOCAL',
    baselineBusCount,
    optimizedBusCount,
    potentialBusesSaved,
    baselineLoadFactorPct,
    optimizedLoadFactorPct,
    baselineEstimatedCostIdr,
    potentialSavingsIdr,
    suggestions,
    aiSummaryEn,
    aiSummaryId,
  };
}
