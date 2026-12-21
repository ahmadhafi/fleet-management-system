/**
 * Official SEIN-P Shuttle Bus Catalog:
 * - Main-road-only corridors & toll/arterial stops (zero narrow residential streets)
 * - 14 charter/vendor buses matching SEIN-P departure boards (L-series Lancar Trans & XO/MB Starbus)
 * - Default morning inbound & afternoon/overtime outbound waves
 *
 * Pure TypeScript (no DOM or Leaflet imports) so both UI and Node tests can import directly.
 */

export type ShuttleRoadType = 'FACTORY_HUB' | 'TOLL_EXIT' | 'PRIMARY_ARTERIAL';
export type ShuttleDirection = 'INBOUND' | 'OUTBOUND';
export type ShuttleBusCategory = 'BIG_BUS' | 'MEDIUM_BUS';

export interface ShuttleCorridorDef {
  code: string;
  name: string;
  superRegion: string;
  /** Ordered highway/arterial control waypoints from SEIN-P toward corridor stops */
  anchorWaypoints: Array<[number, number]>;
  sortOrder: number;
}

export interface ShuttleStopDef {
  code: string;
  name: string;
  shortLabel: string;
  corridorCode: string;
  subRouteCode: string;
  subRouteLabel: string;
  roadName: string;
  roadType: ShuttleRoadType;
  lat: number;
  lon: number;
  sequenceOrder: number;
  estMinutesFromHub: number;
  isHub?: boolean;
}

export interface ShuttleBusDef {
  busCode: string;
  vendorName: string;
  busCategory: ShuttleBusCategory;
  seatCapacity: number;
  registrationPlate: string;
  defaultRouteLabel: string;
  defaultCorridorCode: string;
  defaultSubRouteCode: string;
}

export interface ShuttleDefaultWaveDef {
  departureTime: string;
  direction: ShuttleDirection;
  title: string;
  shiftCode: 'SHIFT_1' | 'SHIFT_1_OT' | 'SHIFT_2_MAIN_PROD' | 'SHIFT_2_SMD';
  shiftLabel: string;
  ruleNote: string;
  isOtConditional?: boolean;
}

export const SEIN_P_HUB_COORDS: [number, number] = [-6.287549, 107.1356063];

export const DEFAULT_SHUTTLE_CORRIDORS: ShuttleCorridorDef[] = [
  {
    code: 'HUB',
    name: 'Samsung Factory Hub (SEIN-P Jababeka)',
    superRegion: 'Jababeka Hub',
    anchorWaypoints: [SEIN_P_HUB_COORDS],
    sortOrder: 0,
  },
  {
    code: 'CIKARANG_TAMBUN',
    name: 'Cikarang – Cibitung – Tambun (Pantura Barat)',
    superRegion: 'Bekasi Timur / Cikarang Pantura',
    anchorWaypoints: [
      SEIN_P_HUB_COORDS,
      [-6.2862, 107.1476], // Jl. Jababeka Raya / Cikarang Baru main intersection
      [-6.2654, 107.1432], // Jl. RE Martadinata / Pantura Cikarang
      [-6.2602, 107.0992], // Jl. Teuku Umar (Pantura Cibitung)
      [-6.2564, 107.0642], // Jl. Sultan Hasanudin (Pantura Tambun)
    ],
    sortOrder: 1,
  },
  {
    code: 'PANTURA_KARAWANG',
    name: 'Pasir Gombong – Lemah Abang – Pilar – Karawang',
    superRegion: 'Cikarang Timur & Karawang',
    anchorWaypoints: [
      SEIN_P_HUB_COORDS,
      [-6.2825, 107.1525], // Jl. Raya Industri Pasir Gombong
      [-6.2718, 107.1755], // Jl. Urip Sumoharjo / Pantura Lemah Abang
      [-6.2625, 107.1592], // Jl. Gatot Subroto Pilar
      [-6.2988, 107.2835], // Tol Karawang Barat / Pantura Karawang
    ],
    sortOrder: 2,
  },
  {
    code: 'CIBARUSAH',
    name: 'Cibarusah Main Arterial',
    superRegion: 'Cikarang Selatan & Cibarusah',
    anchorWaypoints: [
      SEIN_P_HUB_COORDS,
      [-6.3085, 107.1362], // Jl. MH Thamrin Lippo Cikarang main avenue
      [-6.3365, 107.1292], // Jl. Raya Cikarang - Cibarusah (EJIP/Kandang Roda)
      [-6.3945, 107.0985], // Jl. Raya Cibarusah Pasar Cibarusah
    ],
    sortOrder: 3,
  },
  {
    code: 'BEKASI_TIMUR',
    name: 'Tol Bekasi Timur – Depsos – Bulak – Goro',
    superRegion: 'Bekasi Timur Corridor (Tol Cikampek)',
    anchorWaypoints: [
      SEIN_P_HUB_COORDS,
      [-6.3065, 107.1435], // Gerbang Tol Cikarang Barat (Cikampek Toll Entrance)
      [-6.2614, 107.0185], // Gerbang Tol Bekasi Timur (Exit KM 16)
      [-6.2568, 107.0195], // Jl. HM Joyomartono (Depsos / Bulak)
      [-6.2512, 107.0145], // Jl. Cut Mutia / Jl. Siliwangi (Bulak Kapal - Goro)
    ],
    sortOrder: 4,
  },
  {
    code: 'BEKASI_BARAT_CAKUNG',
    name: 'Tol Bekasi Barat – Kranji – Alexindo – Jatibening – Cakung',
    superRegion: 'Bekasi Barat / Cakung Corridor (Tol Cikampek)',
    anchorWaypoints: [
      SEIN_P_HUB_COORDS,
      [-6.3065, 107.1435], // Gerbang Tol Cikarang Barat
      [-6.2514, 106.9896], // Gerbang Tol Bekasi Barat (Exit KM 12)
      [-6.2556, 106.9562], // Gerbang Tol Jatibening (Exit KM 8)
      [-6.2248, 106.9708], // Jl. Jend. Sudirman Kranji / Sultan Agung Alexindo
      [-6.1912, 106.9518], // Jl. Raya Bekasi Cakung
    ],
    sortOrder: 5,
  },
  {
    code: 'JAKARTA_MAIN',
    name: 'UKI – Pasar Rebo – Jatinegara – Blok M',
    superRegion: 'Jakarta Corridor (Tol Dalam Kota & JORR)',
    anchorWaypoints: [
      SEIN_P_HUB_COORDS,
      [-6.3065, 107.1435], // Gerbang Tol Cikarang Barat
      [-6.2512, 106.8732], // Tol Cikampek / Halim PK
      [-6.2498, 106.8705], // Simpang Cawang UKI
      [-6.3045, 106.8672], // Pasar Rebo (JORR TB Simatupang)
      [-6.2156, 106.8701], // Jatinegara (Jl. Jatinegara Timur / By Pass)
      [-6.2443, 106.7985], // Blok M Terminal / Jl. Sisingamangaraja
    ],
    sortOrder: 6,
  },
];

export const DEFAULT_SHUTTLE_STOPS: ShuttleStopDef[] = [
  // HUB
  {
    code: 'SEIN_P',
    name: 'Samsung Electronics Indonesia Factory (SEIN-P Shelter)',
    shortLabel: 'SEIN-P',
    corridorCode: 'HUB',
    subRouteCode: 'HUB',
    subRouteLabel: 'SEIN-P Jababeka',
    roadName: 'Jl. Jababeka Raya Blok F.29-31 (Factory Main Gate)',
    roadType: 'FACTORY_HUB',
    lat: SEIN_P_HUB_COORDS[0],
    lon: SEIN_P_HUB_COORDS[1],
    sequenceOrder: 0,
    estMinutesFromHub: 0,
    isHub: true,
  },

  // 1. CIKARANG_TAMBUN Corridor — Individual Approved Pick-Up / Drop-Off Points
  {
    code: 'CIKARANG_BARU',
    name: 'Bundaran Jababeka (Cikarang Baru)',
    shortLabel: 'BUNDARAN JABABEKA',
    corridorCode: 'CIKARANG_TAMBUN',
    subRouteCode: 'CKR_BARU',
    subRouteLabel: 'CIKARANG BARU',
    roadName: 'Jl. Jababeka Raya (Bundaran Cikarang Baru)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2896,
    lon: 107.1528,
    sequenceOrder: 10,
    estMinutesFromHub: 8,
  },
  {
    code: 'PLAZA_JABABEKA',
    name: 'Plaza Jababeka',
    shortLabel: 'PLAZA JABABEKA',
    corridorCode: 'CIKARANG_TAMBUN',
    subRouteCode: 'CKR_BARU',
    subRouteLabel: 'CIKARANG BARU',
    roadName: 'Jl. Niaga Raya (Depan Plaza Jababeka)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2921,
    lon: 107.1562,
    sequenceOrder: 14,
    estMinutesFromHub: 10,
  },
  {
    code: 'SGC_CIKARANG',
    name: 'Sentra Grosir Cikarang (SGC)',
    shortLabel: 'SGC',
    corridorCode: 'CIKARANG_TAMBUN',
    subRouteCode: 'TERM_CKR_CBT',
    subRouteLabel: 'TERMINAL CIKARANG - CIBITUNG',
    roadName: 'Jl. RE Martadinata (Pantura Cikarang)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2591,
    lon: 107.1472,
    sequenceOrder: 20,
    estMinutesFromHub: 16,
  },
  {
    code: 'TERMINAL_CIKARANG',
    name: 'Terminal Bus Cikarang',
    shortLabel: 'TERMINAL CIKARANG',
    corridorCode: 'CIKARANG_TAMBUN',
    subRouteCode: 'TERM_CKR_CBT',
    subRouteLabel: 'TERMINAL CIKARANG - CIBITUNG',
    roadName: 'Jl. RE Martadinata (Halte Terminal Cikarang)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2572,
    lon: 107.1362,
    sequenceOrder: 30,
    estMinutesFromHub: 20,
  },
  {
    code: 'CIBITUNG',
    name: 'Exit Tol Cibitung',
    shortLabel: 'TOL CIBITUNG',
    corridorCode: 'CIKARANG_TAMBUN',
    subRouteCode: 'TERM_CKR_CBT',
    subRouteLabel: 'TERMINAL CIKARANG - CIBITUNG',
    roadName: 'Gerbang Tol Cibitung (Jl. Teuku Umar)',
    roadType: 'TOLL_EXIT',
    lat: -6.2625,
    lon: 107.0942,
    sequenceOrder: 38,
    estMinutesFromHub: 26,
  },
  {
    code: 'RAMAYANA_CIBITUNG',
    name: 'Simpang Ramayana Cibitung',
    shortLabel: 'RAMAYANA CIBITUNG',
    corridorCode: 'CIKARANG_TAMBUN',
    subRouteCode: 'TERM_CKR_CBT',
    subRouteLabel: 'TERMINAL CIKARANG - CIBITUNG',
    roadName: 'Jl. Teuku Umar (Depan Ramayana Cibitung)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2602,
    lon: 107.0992,
    sequenceOrder: 42,
    estMinutesFromHub: 28,
  },
  {
    code: 'TAMBUN',
    name: 'Halte Pasar Tambun',
    shortLabel: 'PASAR TAMBUN',
    corridorCode: 'CIKARANG_TAMBUN',
    subRouteCode: 'TAMBUN',
    subRouteLabel: 'TAMBUN',
    roadName: 'Jl. Sultan Hasanudin (Pasar Tambun)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2564,
    lon: 107.0642,
    sequenceOrder: 50,
    estMinutesFromHub: 35,
  },
  {
    code: 'NAGA_TAMBUN',
    name: 'Naga Swalayan Tambun',
    shortLabel: 'NAGA TAMBUN',
    corridorCode: 'CIKARANG_TAMBUN',
    subRouteCode: 'TAMBUN',
    subRouteLabel: 'TAMBUN',
    roadName: 'Jl. Sultan Hasanudin (Depan Naga Tambun)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2558,
    lon: 107.0588,
    sequenceOrder: 54,
    estMinutesFromHub: 37,
  },

  // 2. PANTURA_KARAWANG Corridor (covers 32 XO P. GOMBONG - L. ABANG, 35 XO SGC - PILAR - KARAWANG)
  {
    code: 'PASIR_GOMBONG',
    name: 'Pasir Gombong (Perempatan Jl. Industri)',
    shortLabel: 'P. GOMBONG',
    corridorCode: 'PANTURA_KARAWANG',
    subRouteCode: 'PGOMBONG_LABANG',
    subRouteLabel: 'P. GOMBONG – L. ABANG',
    roadName: 'Jl. Raya Industri Pasir Gombong (Main Arterial)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2784,
    lon: 107.1526,
    sequenceOrder: 10,
    estMinutesFromHub: 12,
  },
  {
    code: 'PILAR',
    name: 'Pilar Cikarang (Simpang Pilar Pantura)',
    shortLabel: 'PILAR',
    corridorCode: 'PANTURA_KARAWANG',
    subRouteCode: 'SGC_PILAR_KRW',
    subRouteLabel: 'SGC – PILAR - KARAWANG',
    roadName: 'Jl. Ki Hajar Dewantara – Pantura Pilar',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2584,
    lon: 107.1636,
    sequenceOrder: 20,
    estMinutesFromHub: 20,
  },
  {
    code: 'LEMAH_ABANG',
    name: 'Lemah Abang (Pertigaan Simpang Pantura)',
    shortLabel: 'L. ABANG',
    corridorCode: 'PANTURA_KARAWANG',
    subRouteCode: 'PGOMBONG_LABANG',
    subRouteLabel: 'P. GOMBONG – L. ABANG',
    roadName: 'Jl. Urip Sumoharjo (Pantura Lemah Abang)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2718,
    lon: 107.1755,
    sequenceOrder: 30,
    estMinutesFromHub: 25,
  },
  {
    code: 'KARAWANG',
    name: 'Karawang Barat (Resinda / Gerbang Tol Karawang Barat)',
    shortLabel: 'KARAWANG',
    corridorCode: 'PANTURA_KARAWANG',
    subRouteCode: 'SGC_PILAR_KRW',
    subRouteLabel: 'SGC – PILAR - KARAWANG',
    roadName: 'Jl. Tarumanegara – Exit Tol Karawang Barat',
    roadType: 'TOLL_EXIT',
    lat: -6.3025,
    lon: 107.2835,
    sequenceOrder: 40,
    estMinutesFromHub: 45,
  },

  // 3. CIBARUSAH Corridor (covers 05 XO CIBARUSAH)
  {
    code: 'LIPPO_THAMRIN',
    name: 'Lippo Cikarang (Jl. MH Thamrin – Halte Citywalk)',
    shortLabel: 'LIPPO THAMRIN',
    corridorCode: 'CIBARUSAH',
    subRouteCode: 'CIBARUSAH',
    subRouteLabel: 'CIBARUSAH',
    roadName: 'Jl. M.H. Thamrin (Main Lippo Avenue)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.3311,
    lon: 107.1361,
    sequenceOrder: 10,
    estMinutesFromHub: 15,
  },
  {
    code: 'KANDANG_RODA',
    name: 'Kandang Roda / Serang Cibarusah (Jalan Utama)',
    shortLabel: 'KANDANG RODA',
    corridorCode: 'CIBARUSAH',
    subRouteCode: 'CIBARUSAH',
    subRouteLabel: 'CIBARUSAH',
    roadName: 'Jl. Raya Cikarang – Cibarusah',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.3578,
    lon: 107.1145,
    sequenceOrder: 20,
    estMinutesFromHub: 24,
  },
  {
    code: 'CIBARUSAH',
    name: 'Cibarusah (Pertigaan Pasar / Terminal Cibarusah)',
    shortLabel: 'CIBARUSAH',
    corridorCode: 'CIBARUSAH',
    subRouteCode: 'CIBARUSAH',
    subRouteLabel: 'CIBARUSAH',
    roadName: 'Jl. Raya Cibarusah (Primary Arterial)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.3958,
    lon: 107.0942,
    sequenceOrder: 30,
    estMinutesFromHub: 35,
  },

  // 4. BEKASI_TIMUR Corridor — Individual Approved Pick-Up / Drop-Off Points
  {
    code: 'TOL_BEKASI_TIMUR',
    name: 'Exit Tol Bekasi Timur KM 16',
    shortLabel: 'TOL BEKASI TIMUR',
    corridorCode: 'BEKASI_TIMUR',
    subRouteCode: 'TIMUR_BULAK',
    subRouteLabel: 'TIMUR – BULAK',
    roadName: 'Jl. HM Joyomartono (Exit Tol Bekasi Timur KM 16)',
    roadType: 'TOLL_EXIT',
    lat: -6.2614,
    lon: 107.0185,
    sequenceOrder: 10,
    estMinutesFromHub: 24,
  },
  {
    code: 'BTC_BEKASI_TIMUR',
    name: 'BTC (Bekasi Trade Center)',
    shortLabel: 'BTC BEKASI',
    corridorCode: 'BEKASI_TIMUR',
    subRouteCode: 'TIMUR_BULAK',
    subRouteLabel: 'TIMUR – BULAK',
    roadName: 'Jl. HM Joyomartono (Depan BTC Mall)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2598,
    lon: 107.0189,
    sequenceOrder: 15,
    estMinutesFromHub: 26,
  },
  {
    code: 'DEPSOS',
    name: 'Halte Depsos Bekasi Timur',
    shortLabel: 'DEPSOS',
    corridorCode: 'BEKASI_TIMUR',
    subRouteCode: 'TIMUR_BULAK',
    subRouteLabel: 'TIMUR – BULAK',
    roadName: 'Jl. HM Joyomartono (Simpang Depsos)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2568,
    lon: 107.0195,
    sequenceOrder: 20,
    estMinutesFromHub: 28,
  },
  {
    code: 'TRANSMART_JUANDA',
    name: 'Transmart Bekasi Juanda',
    shortLabel: 'TRANSMART JUANDA',
    corridorCode: 'BEKASI_TIMUR',
    subRouteCode: 'TIMUR_BULAK',
    subRouteLabel: 'TIMUR – BULAK',
    roadName: 'Jl. Ir. H. Juanda (Depan Transmart)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2546,
    lon: 107.0178,
    sequenceOrder: 25,
    estMinutesFromHub: 30,
  },
  {
    code: 'BULAK_KAPAL',
    name: 'Simpang Bulak Kapal',
    shortLabel: 'BULAK KAPAL',
    corridorCode: 'BEKASI_TIMUR',
    subRouteCode: 'TIMUR_BULAK',
    subRouteLabel: 'TIMUR – BULAK',
    roadName: 'Jl. Ir. H. Juanda – Jl. Cut Mutia',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2528,
    lon: 107.0155,
    sequenceOrder: 30,
    estMinutesFromHub: 32,
  },
  {
    code: 'GORO_RAWALUMBU',
    name: 'Goro Rawalumbu',
    shortLabel: 'GORO',
    corridorCode: 'BEKASI_TIMUR',
    subRouteCode: 'TIMUR_GORO',
    subRouteLabel: 'TIMUR - GORO',
    roadName: 'Jl. Raya Siliwangi KM 4 (Goro Bekasi)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2675,
    lon: 106.9942,
    sequenceOrder: 40,
    estMinutesFromHub: 40,
  },

  // 5. BEKASI_BARAT_CAKUNG Corridor — Individual Approved Pick-Up / Drop-Off Points
  {
    code: 'JATI_BENING',
    name: 'Gerbang Tol Jatibening',
    shortLabel: 'JATI BENING',
    corridorCode: 'BEKASI_BARAT_CAKUNG',
    subRouteCode: 'JATIBENING_WARINGIN',
    subRouteLabel: 'JATI BENING – JATI WARINGIN',
    roadName: 'Jl. Kapin (Gerbang Tol Jatibening KM 8)',
    roadType: 'TOLL_EXIT',
    lat: -6.2556,
    lon: 106.9562,
    sequenceOrder: 10,
    estMinutesFromHub: 26,
  },
  {
    code: 'JATI_WARINGIN',
    name: 'Simpang Jati Waringin Kalimalang',
    shortLabel: 'JATI WARINGIN',
    corridorCode: 'BEKASI_BARAT_CAKUNG',
    subRouteCode: 'JATIBENING_WARINGIN',
    subRouteLabel: 'JATI BENING – JATI WARINGIN',
    roadName: 'Jl. Raya Jatiwaringin – Kalimalang',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2535,
    lon: 106.9125,
    sequenceOrder: 20,
    estMinutesFromHub: 34,
  },
  {
    code: 'TOL_BEKASI_BARAT',
    name: 'Exit Tol Bekasi Barat KM 12',
    shortLabel: 'TOL BEKASI BARAT',
    corridorCode: 'BEKASI_BARAT_CAKUNG',
    subRouteCode: 'BARAT_ALEXINDO',
    subRouteLabel: 'BARAT - ALEXINDO',
    roadName: 'Jl. Jend. Ahmad Yani (Exit Tol Bekasi Barat)',
    roadType: 'TOLL_EXIT',
    lat: -6.2514,
    lon: 106.9896,
    sequenceOrder: 30,
    estMinutesFromHub: 30,
  },
  {
    code: 'MEGA_BEKASI',
    name: 'Mega Bekasi Hypermall',
    shortLabel: 'MEGA BEKASI',
    corridorCode: 'BEKASI_BARAT_CAKUNG',
    subRouteCode: 'BARAT_ALEXINDO',
    subRouteLabel: 'BARAT - ALEXINDO',
    roadName: 'Jl. Jend. Ahmad Yani (Depan Mega Bekasi)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2484,
    lon: 106.9922,
    sequenceOrder: 33,
    estMinutesFromHub: 32,
  },
  {
    code: 'SUMMARECON_BEKASI',
    name: 'Summarecon Mall Bekasi',
    shortLabel: 'SUMMARECON BEKASI',
    corridorCode: 'BEKASI_BARAT_CAKUNG',
    subRouteCode: 'BARAT_ALEXINDO',
    subRouteLabel: 'BARAT - ALEXINDO',
    roadName: 'Jl. Boulevard Ahmad Yani (Summarecon)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2261,
    lon: 107.0011,
    sequenceOrder: 36,
    estMinutesFromHub: 35,
  },
  {
    code: 'KRANJI',
    name: 'Halte Stasiun Kranji',
    shortLabel: 'KRANJI',
    corridorCode: 'BEKASI_BARAT_CAKUNG',
    subRouteCode: 'BARAT_ALEXINDO',
    subRouteLabel: 'BARAT - ALEXINDO',
    roadName: 'Jl. Jend. Sudirman (Stasiun Kranji)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2248,
    lon: 106.9708,
    sequenceOrder: 40,
    estMinutesFromHub: 38,
  },
  {
    code: 'ALEXINDO',
    name: 'Alexindo Bekasi',
    shortLabel: 'ALEXINDO',
    corridorCode: 'BEKASI_BARAT_CAKUNG',
    subRouteCode: 'BARAT_ALEXINDO',
    subRouteLabel: 'BARAT - ALEXINDO',
    roadName: 'Jl. Raya Sultan Agung KM 28',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2125,
    lon: 106.9682,
    sequenceOrder: 50,
    estMinutesFromHub: 43,
  },
  {
    code: 'CAKUNG',
    name: 'Halte Tip Top Cakung',
    shortLabel: 'TIP TOP CAKUNG',
    corridorCode: 'BEKASI_BARAT_CAKUNG',
    subRouteCode: 'CAKUNG',
    subRouteLabel: 'CAKUNG',
    roadName: 'Jl. Raya Bekasi KM 25 (Tip Top Cakung)',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.1856,
    lon: 106.9425,
    sequenceOrder: 60,
    estMinutesFromHub: 48,
  },
  {
    code: 'TOL_CAKUNG_BARAT',
    name: 'Exit Tol Cakung Barat',
    shortLabel: 'TOL CAKUNG BARAT',
    corridorCode: 'BEKASI_BARAT_CAKUNG',
    subRouteCode: 'CAKUNG',
    subRouteLabel: 'CAKUNG',
    roadName: 'Gerbang Tol Cakung Barat (JORR)',
    roadType: 'TOLL_EXIT',
    lat: -6.1832,
    lon: 106.9354,
    sequenceOrder: 65,
    estMinutesFromHub: 50,
  },

  // 6. JAKARTA_MAIN Corridor (covers L 93 UKI - PASAR REBO, L36 JATINEGARA, L 50 BLOK M)
  {
    code: 'CAWANG_UKI',
    name: 'Cawang UKI (Halte TransJakarta / Tol Dalam Kota)',
    shortLabel: 'UKI',
    corridorCode: 'JAKARTA_MAIN',
    subRouteCode: 'UKI_PASAR_REBO',
    subRouteLabel: 'UKI – PASAR REBO',
    roadName: 'Jl. Mayjen Sutoyo – Simpang Cawang UKI',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2498,
    lon: 106.8705,
    sequenceOrder: 10,
    estMinutesFromHub: 42,
  },
  {
    code: 'PASAR_REBO',
    name: 'Pasar Rebo (Simpang TB Simatupang / Flyover)',
    shortLabel: 'PASAR REBO',
    corridorCode: 'JAKARTA_MAIN',
    subRouteCode: 'UKI_PASAR_REBO',
    subRouteLabel: 'UKI – PASAR REBO',
    roadName: 'Jl. TB Simatupang – Simpang Pasar Rebo',
    roadType: 'TOLL_EXIT',
    lat: -6.3045,
    lon: 106.8672,
    sequenceOrder: 20,
    estMinutesFromHub: 52,
  },
  {
    code: 'JATINEGARA',
    name: 'Jatinegara (Halte Stasiun / Terminal Kampung Melayu)',
    shortLabel: 'JATINEGARA',
    corridorCode: 'JAKARTA_MAIN',
    subRouteCode: 'JATINEGARA',
    subRouteLabel: 'JATINEGARA',
    roadName: 'Jl. Matraman Raya – Jl. Jatinegara Timur',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.2156,
    lon: 106.8701,
    sequenceOrder: 30,
    estMinutesFromHub: 55,
  },
  {
    code: 'BLOK_M',
    name: 'Blok M Jakarta (Terminal & Stasiun MRT Blok M)',
    shortLabel: 'BLOK M',
    corridorCode: 'JAKARTA_MAIN',
    subRouteCode: 'BLOK_M',
    subRouteLabel: 'BLOK M',
    roadName: 'Jl. Panglima Polim – Terminal Bus Blok M',
    roadType: 'PRIMARY_ARTERIAL',
    lat: -6.24432,
    lon: 106.79845,
    sequenceOrder: 40,
    estMinutesFromHub: 65,
  },
];

export const DEFAULT_SHUTTLE_BUSES: ShuttleBusDef[] = [
  // Left Column of 16:35 WIB Board
  {
    busCode: 'L36',
    vendorName: 'Lancar Trans',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7036 LT',
    defaultRouteLabel: 'JATINEGARA',
    defaultCorridorCode: 'JAKARTA_MAIN',
    defaultSubRouteCode: 'JATINEGARA',
  },
  {
    busCode: 'L 50',
    vendorName: 'Lancar Trans',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7050 LT',
    defaultRouteLabel: 'BLOK M',
    defaultCorridorCode: 'JAKARTA_MAIN',
    defaultSubRouteCode: 'BLOK_M',
  },
  {
    busCode: 'L 93',
    vendorName: 'Lancar Trans',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7093 LT',
    defaultRouteLabel: 'UKI – PASAR REBO',
    defaultCorridorCode: 'JAKARTA_MAIN',
    defaultSubRouteCode: 'UKI_PASAR_REBO',
  },
  {
    busCode: 'L 95',
    vendorName: 'Lancar Trans',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7095 LT',
    defaultRouteLabel: 'CAKUNG',
    defaultCorridorCode: 'BEKASI_BARAT_CAKUNG',
    defaultSubRouteCode: 'CAKUNG',
  },
  {
    busCode: '31 XO',
    vendorName: 'Starbus',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7310 XO',
    defaultRouteLabel: 'BARAT - ALEXINDO',
    defaultCorridorCode: 'BEKASI_BARAT_CAKUNG',
    defaultSubRouteCode: 'BARAT_ALEXINDO',
  },
  {
    busCode: '36 XO',
    vendorName: 'Starbus',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7360 XO',
    defaultRouteLabel: 'TIMUR – BULAK',
    defaultCorridorCode: 'BEKASI_TIMUR',
    defaultSubRouteCode: 'TIMUR_BULAK',
  },
  {
    busCode: '9 MB',
    vendorName: 'Starbus',
    busCategory: 'MEDIUM_BUS',
    seatCapacity: 29,
    registrationPlate: 'B 7009 MB',
    defaultRouteLabel: 'TIMUR - GORO',
    defaultCorridorCode: 'BEKASI_TIMUR',
    defaultSubRouteCode: 'TIMUR_GORO',
  },

  // Right Column of 16:35 WIB Board
  {
    busCode: '37 XO',
    vendorName: 'Starbus',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7370 XO',
    defaultRouteLabel: 'CIKARANG BARU',
    defaultCorridorCode: 'CIKARANG_TAMBUN',
    defaultSubRouteCode: 'CKR_BARU',
  },
  {
    busCode: '32 XO',
    vendorName: 'Starbus',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7320 XO',
    defaultRouteLabel: 'P. GOMBONG – L. ABANG',
    defaultCorridorCode: 'PANTURA_KARAWANG',
    defaultSubRouteCode: 'PGOMBONG_LABANG',
  },
  {
    busCode: '35 XO',
    vendorName: 'Starbus',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7350 XO',
    defaultRouteLabel: 'SGC – PILAR - KARAWANG',
    defaultCorridorCode: 'PANTURA_KARAWANG',
    defaultSubRouteCode: 'SGC_PILAR_KRW',
  },
  {
    busCode: '34 XO',
    vendorName: 'Starbus',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7340 XO',
    defaultRouteLabel: 'TAMBUN',
    defaultCorridorCode: 'CIKARANG_TAMBUN',
    defaultSubRouteCode: 'TAMBUN',
  },
  {
    busCode: '05 XO',
    vendorName: 'Starbus',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7050 XO',
    defaultRouteLabel: 'CIBARUSAH',
    defaultCorridorCode: 'CIBARUSAH',
    defaultSubRouteCode: 'CIBARUSAH',
  },
  {
    busCode: '14 XO',
    vendorName: 'Starbus',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7140 XO',
    defaultRouteLabel: 'JATI BENING – JATI WARINGIN',
    defaultCorridorCode: 'BEKASI_BARAT_CAKUNG',
    defaultSubRouteCode: 'JATIBENING_WARINGIN',
  },
  {
    busCode: '13 XO',
    vendorName: 'Starbus',
    busCategory: 'BIG_BUS',
    seatCapacity: 45,
    registrationPlate: 'B 7130 XO',
    defaultRouteLabel: 'TERMINAL CIKARANG - CIBITUNG',
    defaultCorridorCode: 'CIKARANG_TAMBUN',
    defaultSubRouteCode: 'TERM_CKR_CBT',
  },
];

export const DEFAULT_SHUTTLE_WAVES: ShuttleDefaultWaveDef[] = [
  // Berangkat (INBOUND -> SEIN-P)
  {
    departureTime: '04:30',
    direction: 'INBOUND',
    title: 'Shift 1 Berangkat (Pick Up 04:30 • Tiba 06:30, Maks 07:00)',
    shiftCode: 'SHIFT_1',
    shiftLabel: 'Shift 1 (07:00–16:10)',
    ruleNote: 'Pick up ujung 04:30 WIB • Jaminan tiba SEIN-P 06:30 (maks 07:00)',
  },
  {
    departureTime: '18:00',
    direction: 'INBOUND',
    title: 'Shift 2 Main Prod Berangkat (Pick Up 18:00 • Shift 20:00–05:00)',
    shiftCode: 'SHIFT_2_MAIN_PROD',
    shiftLabel: 'Shift 2 Main Prod (20:00–05:00)',
    ruleNote: 'Pick up 2 jam sebelum shift 20:00 WIB • Target tiba 19:30',
  },
  {
    departureTime: '20:00',
    direction: 'INBOUND',
    title: 'Shift 2 SMD Berangkat (Pick Up 20:00 • Shift 22:00–07:00)',
    shiftCode: 'SHIFT_2_SMD',
    shiftLabel: 'Shift 2 SMD (22:00–07:00)',
    ruleNote: 'Pick up 2 jam sebelum shift 22:00 WIB • Target tiba 21:30',
  },

  // Pulang (OUTBOUND <- SEIN-P)
  {
    departureTime: '05:30',
    direction: 'OUTBOUND',
    title: 'Shift 2 Main Prod Pulang (05:30 WIB)',
    shiftCode: 'SHIFT_2_MAIN_PROD',
    shiftLabel: 'Shift 2 Main Prod (20:00–05:00)',
    ruleNote: 'Kepulangan Shift 2 Main Prod • Rute dari pesanan (<7 org digabung satu arah)',
  },
  {
    departureTime: '07:00',
    direction: 'OUTBOUND',
    title: 'Shift 2 SMD Pulang (07:00 WIB)',
    shiftCode: 'SHIFT_2_SMD',
    shiftLabel: 'Shift 2 SMD (22:00–07:00)',
    ruleNote: 'Kepulangan Shift 2 SMD • Rute dari pesanan (<7 org digabung satu arah)',
  },
  {
    departureTime: '16:35',
    direction: 'OUTBOUND',
    title: 'Shift 1 Pulang Normal (16:35 WIB)',
    shiftCode: 'SHIFT_1',
    shiftLabel: 'Shift 1 (07:00–16:10)',
    ruleNote: 'Jadwal normal Shift 1 • Pemesan < 7 org per tujuan digabung satu arah',
  },
  {
    departureTime: '19:00',
    direction: 'OUTBOUND',
    title: 'Shift 1 Pulang OT / Lembur (19:00 WIB)',
    shiftCode: 'SHIFT_1_OT',
    shiftLabel: 'Shift 1 OT',
    ruleNote: 'Aktif jika jadwal OT atau pemesan > 7 org pada satu titik tujuan',
    isOtConditional: true,
  },
];

export interface ShuttleAreaDef {
  name: string;
  address: string;
  lat: number;
  lon: number;
  keywords: string[];
}

/**
 * Curated residential areas, housing complexes & landmarks across Cikarang, Bekasi, Karawang, and Jakarta
 * so employees can type their home area (even narrow residential streets/perumahan) and get an instant
 * nearest main-road stop + bus route recommendation.
 */
export const SHUTTLE_AREA_DIRECTORY: ShuttleAreaDef[] = [
  { name: 'Grand Wisata Bekasi', address: 'Lambangsari, Tambun Selatan, Bekasi', lat: -6.2785, lon: 107.0432, keywords: ['grand wisata', 'grandwisata', 'lambangsari', 'mustika jaya'] },
  { name: 'Metland Tambun', address: 'Jl. Sultan Hasanudin, Tambun Selatan, Bekasi', lat: -6.2562, lon: 107.0585, keywords: ['metland tambun', 'tambun selatan', 'mangunjaya', 'mekarsari'] },
  { name: 'Metland Cibitung', address: 'Wanajaya, Cibitung, Bekasi', lat: -6.2535, lon: 107.0878, keywords: ['metland cibitung', 'wanajaya', 'wancimekar', 'telaga murni'] },
  { name: 'Kawasan Industri MM2100', address: 'Cikarang Barat, Bekasi', lat: -6.298, lon: 107.0925, keywords: ['mm2100', 'mm 2100', 'gandamekar', 'cikarang barat'] },
  { name: 'EJIP / Hyundai / Delta Silicon', address: 'Cikarang Selatan, Bekasi', lat: -6.3315, lon: 107.129, keywords: ['ejip', 'hyundai', 'delta silicon', 'cikarang selatan', 'sukaresmi'] },
  { name: 'Meikarta / Orange County', address: 'Cibatu, Cikarang Selatan, Bekasi', lat: -6.342, lon: 107.152, keywords: ['meikarta', 'orange county', 'cibatu', 'central park meikarta'] },
  { name: 'Kota Deltamas / Cikarang Pusat', address: 'Sukamahi, Cikarang Pusat, Bekasi', lat: -6.368, lon: 107.1765, keywords: ['deltamas', 'kota deltamas', 'cikarang pusat', 'pemda bekasi', 'aeon deltamas'] },
  { name: 'Jababeka Residence / President University', address: 'Mekarmukti, Cikarang Utara, Bekasi', lat: -6.2848, lon: 107.1705, keywords: ['jababeka', 'president university', 'presuniv', 'mekarmukti', 'living plaza jababeka'] },
  { name: 'Summarecon Bekasi', address: 'Marga Mulya, Bekasi Utara', lat: -6.2261, lon: 107.0011, keywords: ['summarecon', 'summarecon bekasi', 'smb', 'marga mulya', 'bekasi utara'] },
  { name: 'Harapan Indah Bekasi', address: 'Medan Satria, Bekasi', lat: -6.1886, lon: 106.9746, keywords: ['harapan indah', 'kota harapan indah', 'khi', 'medan satria', 'pejuang'] },
  { name: 'Grand Galaxy City / Pekayon', address: 'Jaka Setia, Bekasi Selatan', lat: -6.2698, lon: 106.9748, keywords: ['galaxy', 'grand galaxy', 'pekayon', 'jaka setia', 'bekasi selatan'] },
  { name: 'Kemang Pratama Bekasi', address: 'Bojong Rawalumbu, Rawalumbu, Bekasi', lat: -6.2775, lon: 106.9922, keywords: ['kemang pratama', 'rawalumbu', 'bojong rawalumbu', 'narogong', 'bantargebang'] },
  { name: 'Perumnas 3 Bekasi Timur', address: 'Aren Jaya, Bekasi Timur', lat: -6.247, lon: 107.0245, keywords: ['perumnas 3', 'aren jaya', 'duren jaya', 'bekasi jaya', 'bekasi timur'] },
  { name: 'Mustika Jaya / Dukuh Zamrud', address: 'Mustika Jaya, Bekasi', lat: -6.296, lon: 107.0295, keywords: ['mustika jaya', 'dukuh zamrud', 'mutiara gading', 'vida bekasi', 'padurenan'] },
  { name: 'Jatiasih / Komsen Bekasi', address: 'Jatiasih, Kota Bekasi', lat: -6.2945, lon: 106.9602, keywords: ['jatiasih', 'jati asih', 'komsen', 'jatikramat', 'jatimekar', 'wibawa mukti'] },
  { name: 'Pondok Gede / Jatiwaringin', address: 'Pondok Gede, Bekasi', lat: -6.2835, lon: 106.9125, keywords: ['pondok gede', 'jatiwaringin', 'jati waringin', 'jatimakmur', 'jaticempaka'] },
  { name: 'Kalimalang / Pondok Kelapa / Duren Sawit', address: 'Duren Sawit, Jakarta Timur', lat: -6.2455, lon: 106.9255, keywords: ['kalimalang', 'pondok kelapa', 'duren sawit', 'pondok bambu', 'buaran', 'klender'] },
  { name: 'Bintara / Kranji Bekasi Barat', address: 'Bekasi Barat, Kota Bekasi', lat: -6.2295, lon: 106.9585, keywords: ['bintara', 'kranji', 'jakasampurna', 'kota baru', 'bekasi barat'] },
  { name: 'Perumnas 1 & 2 / Kayuringin Bekasi', address: 'Kayuringin Jaya, Bekasi Selatan', lat: -6.243, lon: 106.985, keywords: ['perumnas 1', 'perumnas 2', 'kayuringin', 'stadion patriot', 'mega bekasi', 'metropolitan mall'] },
  { name: 'Telukjambe / Galuh Mas Karawang', address: 'Telukjambe Timur, Karawang', lat: -6.3185, lon: 107.291, keywords: ['telukjambe', 'teluk jambe', 'galuh mas', 'resinda', 'karawang barat', 'karawang'] },
  { name: 'Klari / Kosambi / Karawang Timur', address: 'Klari, Karawang', lat: -6.3515, lon: 107.362, keywords: ['klari', 'kosambi', 'karawang timur', 'johar', 'tuparev'] },
  { name: 'Cikarang Utara / Karangasih / Waluya', address: 'Cikarang Utara, Bekasi', lat: -6.2565, lon: 107.163, keywords: ['cikarang utara', 'karangasih', 'waluya', 'pilar', 'sgc', 'sukaraya'] },
  { name: 'Setu / Serang Baru / Cibarusah', address: 'Serang Baru, Bekasi', lat: -6.3575, lon: 107.072, keywords: ['setu', 'serang baru', 'cibarusah', 'sukaragam', 'mega regency', 'telajung'] },
  { name: 'Tambun Utara / Babelan / Sriamur', address: 'Tambun Utara, Bekasi', lat: -6.212, lon: 107.058, keywords: ['tambun utara', 'babelan', 'sriamur', 'jejalen', 'satria jaya', 'vila gading harapan'] },
  { name: 'Cibubur / Ciracas / Cijantung', address: 'Ciracas, Jakarta Timur', lat: -6.336, lon: 106.878, keywords: ['cibubur', 'ciracas', 'cijantung', 'kalisari', 'susukan', 'kampung rambutan'] },
  { name: 'Kramat Jati / Cililitan / Halim', address: 'Kramat Jati, Jakarta Timur', lat: -6.265, lon: 106.8665, keywords: ['kramat jati', 'cililitan', 'pgc', 'halim', 'cawang', 'condet', 'tmii'] },
  { name: 'Rawamangun / Pulogadung / Kelapa Gading', address: 'Pulogadung, Jakarta Timur', lat: -6.1975, lon: 106.8905, keywords: ['rawamangun', 'pulogadung', 'pulo gadung', 'kelapa gading', 'sunter', 'penggilingan', 'pulogebang'] },
  { name: 'Kampung Melayu / Matraman / Tebet', address: 'Jatinegara, Jakarta Timur', lat: -6.224, lon: 106.866, keywords: ['kampung melayu', 'matraman', 'tebet', 'bidara cina', 'cipinang', 'manggarai'] },
  { name: 'Pancoran / Kalibata / Pasar Minggu', address: 'Pancoran, Jakarta Selatan', lat: -6.256, lon: 106.844, keywords: ['pancoran', 'kalibata', 'pasar minggu', 'pejaten', 'duren tiga', 'mampang'] },
  { name: 'Kuningan / Sudirman / Senayan / Kemang', address: 'Kebayoran Baru, Jakarta Selatan', lat: -6.238, lon: 106.814, keywords: ['kuningan', 'sudirman', 'senayan', 'kemang', 'kebayoran', 'pondok indah', 'fatmawati', 'cilandak', 'tb simatupang'] },
];
