export type GanjilGenapStatus = 'EXEMPT_EV' | 'MATCH' | 'MISMATCH' | 'NOT_RESTRICTED';

export interface GanjilGenapEvaluation {
  isJakartaZone: boolean;
  isRestrictedWindow: boolean;
  dateParity: 'ODD' | 'EVEN';
  plateParity: 'ODD' | 'EVEN' | null;
  lastPlateDigit: number | null;
  status: GanjilGenapStatus;
  shortLabel: string;
  detail: string;
}

const JAKARTA_GANJIL_GENAP_KEYWORDS = [
  'jakarta',
  'dki',
  'sudirman',
  'thamrin',
  'kuningan',
  'scbd',
  'rasuna said',
  'gatot subroto',
  'senayan',
  'semanggi',
  'kemang',
  'menteng',
  'senopati',
  'pancoran',
  'cawang',
  'slipi',
  'tomang',
  'grogol',
  'fatmawati',
  'pondok indah',
  'pramuka',
  'gunung sahari',
  'hayam wuruk',
  'gajah mada',
  'plaza indonesia',
  'grand indonesia',
  'pacific place',
  'blok m',
  'monas',
  'kebayoran',
  'setiabudi',
  'tanah abang',
  'matraman',
  'salemba',
  'kramat',
  'mega kuningan',
  'kasablanka',
  'casablanca',
  'tb simatupang',
  'soekarno',
  'pantai indah kapuk',
  'kelapa gading',
];

export function extractLastPlateDigit(plate?: string | null): number | null {
  if (!plate) return null;
  const digits = String(plate).match(/\d/g);
  if (!digits || digits.length === 0) return null;
  return Number(digits[digits.length - 1]);
}

export function isJakartaGanjilGenapDestination(destination?: string | null): boolean {
  if (!destination) return false;
  const lower = destination.toLowerCase();
  return JAKARTA_GANJIL_GENAP_KEYWORDS.some((kw) => lower.includes(kw));
}

function getWibComponents(dateInput?: string | Date | null): {
  dayOfMonth: number;
  dayOfWeek: number;
  minutesOfDay: number;
} {
  const d = dateInput ? new Date(dateInput) : new Date();
  const safeTime = Number.isNaN(d.getTime()) ? Date.now() : d.getTime();
  // Convert to WIB (UTC+7) deterministically so server UTC and client local match Jakarta rules
  const wib = new Date(safeTime + 7 * 60 * 60 * 1000);
  return {
    dayOfMonth: wib.getUTCDate(),
    dayOfWeek: wib.getUTCDay(), // 0=Sun, 6=Sat
    minutesOfDay: wib.getUTCHours() * 60 + wib.getUTCMinutes(),
  };
}

function isMinutesInRestrictedHours(minutesOfDay: number): boolean {
  // Morning: 06:00–10:00 (360..600), Evening: 16:00–21:00 (960..1260)
  return (minutesOfDay >= 360 && minutesOfDay <= 600) || (minutesOfDay >= 960 && minutesOfDay <= 1260);
}

export function evaluateGanjilGenap(params: {
  destination?: string | null;
  startTime?: string | Date | null;
  endTime?: string | Date | null;
  registrationPlate?: string | null;
  energyType?: string | null;
}): GanjilGenapEvaluation {
  const isJakartaZone = isJakartaGanjilGenapDestination(params.destination);
  const startWib = getWibComponents(params.startTime);
  const endWib = params.endTime ? getWibComponents(params.endTime) : null;
  const isWeekday = startWib.dayOfWeek >= 1 && startWib.dayOfWeek <= 5;
  const isRestrictedWindow =
    isJakartaZone &&
    isWeekday &&
    (isMinutesInRestrictedHours(startWib.minutesOfDay) ||
      (endWib ? endWib.dayOfWeek >= 1 && endWib.dayOfWeek <= 5 && isMinutesInRestrictedHours(endWib.minutesOfDay) : false));

  const dateParity: 'ODD' | 'EVEN' = startWib.dayOfMonth % 2 === 1 ? 'ODD' : 'EVEN';
  const lastPlateDigit = extractLastPlateDigit(params.registrationPlate);
  const plateParity: 'ODD' | 'EVEN' | null =
    lastPlateDigit === null ? null : lastPlateDigit % 2 === 1 ? 'ODD' : 'EVEN';

  const isEv = String(params.energyType || '').toLowerCase() === 'electric';

  if (!isRestrictedWindow) {
    return {
      isJakartaZone,
      isRestrictedWindow: false,
      dateParity,
      plateParity,
      lastPlateDigit,
      status: isEv && isJakartaZone ? 'EXEMPT_EV' : 'NOT_RESTRICTED',
      shortLabel: isEv && isJakartaZone ? 'EV Exempt' : 'No Restriction',
      detail: isJakartaZone
        ? 'Outside Ganjil-Genap hours (06:00–10:00 / 16:00–21:00 Mon–Fri)'
        : 'Outside Jakarta Ganjil-Genap zone',
    };
  }

  if (isEv) {
    return {
      isJakartaZone,
      isRestrictedWindow: true,
      dateParity,
      plateParity,
      lastPlateDigit,
      status: 'EXEMPT_EV',
      shortLabel: 'EV Exempt',
      detail: `Electric Vehicle is exempt from Jakarta Ganjil-Genap (${dateParity === 'ODD' ? 'Odd' : 'Even'} date ${startWib.dayOfMonth})`,
    };
  }

  if (plateParity === null) {
    return {
      isJakartaZone,
      isRestrictedWindow: true,
      dateParity,
      plateParity: null,
      lastPlateDigit: null,
      status: 'NOT_RESTRICTED',
      shortLabel: 'Check Plate',
      detail: `Jakarta Ganjil-Genap active (${dateParity === 'ODD' ? 'Odd' : 'Even'} date ${startWib.dayOfMonth})`,
    };
  }

  if (plateParity === dateParity) {
    return {
      isJakartaZone,
      isRestrictedWindow: true,
      dateParity,
      plateParity,
      lastPlateDigit,
      status: 'MATCH',
      shortLabel: `${dateParity === 'ODD' ? 'Odd' : 'Even'} Match`,
      detail: `Plate ends in ${lastPlateDigit} (${plateParity === 'ODD' ? 'Odd' : 'Even'}) — matches date ${startWib.dayOfMonth}`,
    };
  }

  return {
    isJakartaZone,
    isRestrictedWindow: true,
    dateParity,
    plateParity,
    lastPlateDigit,
    status: 'MISMATCH',
    shortLabel: 'Ganjil-Genap Mismatch',
    detail: `Plate ends in ${lastPlateDigit} (${plateParity === 'ODD' ? 'Odd' : 'Even'}) conflicts with ${dateParity === 'ODD' ? 'Odd' : 'Even'} date ${startWib.dayOfMonth} (06:00–10:00 / 16:00–21:00 WIB)`,
  };
}
