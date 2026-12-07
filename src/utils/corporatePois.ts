export interface CorporatePoi {
  label: string;
  name: string;
  tag: string;
  sub: string;
  address: string;
  lat: number;
  lon: number;
  mapsUrl?: string;
}

export const SAMSUNG_JABABEKA_FACILITY = {
  name: 'PT Samsung Electronics Indonesia (SEIN)',
  fullName: 'PT Samsung Electronics Indonesia - Jababeka Plant',
  address: 'Jl. Jababeka Raya Blok F. 29 No.31, Harja Mekar, Kec. Cikarang Utara, Kabupaten Bekasi, Jawa Barat 17530',
  shortAddress: 'Jl. Jababeka Raya Blok F. 29 No.31, Cikarang Utara',
  lat: -6.287549,
  lon: 107.1356063,
  mapsUrl: 'https://maps.app.goo.gl/3SNQBaMPZwVQCy857?g_st=ac',
};

export const QUICK_CORPORATE_POIS: CorporatePoi[] = [
  {
    label: 'PT ShinHeung Indonesia I (Lippo)',
    name: 'PT ShinHeung Indonesia I (Lippo)',
    tag: 'Lippo',
    sub: 'Cikarang Selatan, Bekasi',
    address: 'Jl. Inti I Blok C 3 No.2, Cibatu, Cikarang Selatan, Kabupaten Bekasi, Jawa Barat 17530',
    lat: -6.335926,
    lon: 107.135425,
    mapsUrl: 'https://maps.app.goo.gl/2s3r49HDxX31nbZNA?g_st=ac',
  },
  {
    label: 'PT ShinHeung Indonesia II (Jurong)',
    name: 'PT ShinHeung Indonesia II (Jurong)',
    tag: 'Jurong',
    sub: 'Jababeka III, Cikarang Utara',
    address: 'Kawasan Industri Jababeka III, Jl. Tekno Raya Blok A-5A, Pasir Gombong, Cikarang Utara, Bekasi 17530',
    lat: -6.282772,
    lon: 107.156785,
    mapsUrl: 'https://maps.app.goo.gl/MQyPAuSYpgE9aNdV6?g_st=ac',
  },
  {
    label: 'PT DaeHwa',
    name: 'PT DaeHwa',
    tag: 'DaeHwa',
    sub: 'Mekarmukti, Cikarang Utara',
    address: 'Jl. Industri Utara IV, Mekarmukti, Cikarang Utara, Kabupaten Bekasi, Jawa Barat 17530',
    lat: -6.298682,
    lon: 107.159264,
    mapsUrl: 'https://maps.app.goo.gl/Hqv5sC5WGR7M14ik7?g_st=ac',
  },
  {
    label: 'PT Longvin Indonesia',
    name: 'PT Longvin Indonesia',
    tag: 'Longvin',
    sub: 'Parungkuda, Sukabumi',
    address: 'Jl. Siliwangi Kp. Palagan, Bojong Kokosan, Parungkuda, Kabupaten Sukabumi, Jawa Barat 43157',
    lat: -6.826819,
    lon: 106.758685,
    mapsUrl: 'https://maps.app.goo.gl/kKjtkU2o8atKyMci9?g_st=ac',
  },
  {
    label: 'PT Samsung Electronics Indonesia Sales (SEIN-S)',
    name: 'PT Samsung Electronics Indonesia Sales (SEIN-S)',
    tag: 'SEIN-S',
    sub: 'Karet Tengsin, Jakarta Pusat',
    address: 'Jl. K.H. Mas Mansyur No.126, Karet Tengsin, Tanah Abang, Jakarta Pusat 10220',
    lat: -6.210764,
    lon: 106.817327,
    mapsUrl: 'https://maps.app.goo.gl/kfoE4RLXgMkdFLsD6?g_st=ac',
  },
  {
    label: 'PT Samsung Research Indonesia (SRIN)',
    name: 'PT Samsung Research Indonesia (SRIN)',
    tag: 'SRIN',
    sub: 'Wisma GKBI, Sudirman',
    address: 'Wisma GKBI Lt. 26, Jl. Jend. Sudirman No. 28, Bendungan Hilir, Tanah Abang, Jakarta Pusat 10210',
    lat: -6.217587,
    lon: 106.813037,
    mapsUrl: 'https://maps.app.goo.gl/hEsBnzeycz12dVvdA?g_st=ac',
  },
  {
    label: 'Samsung SDS Indonesia',
    name: 'Samsung SDS Indonesia',
    tag: 'SDS',
    sub: 'Wisma GKBI, Sudirman',
    address: 'Wisma GKBI, Jl. Jend. Sudirman No. 28, Bendungan Hilir, Tanah Abang, Jakarta Pusat 10210',
    lat: -6.217587,
    lon: 106.813037,
    mapsUrl: 'https://maps.app.goo.gl/hEsBnzeycz12dVvdA?g_st=ac',
  },
  {
    label: 'Samsung Electronics Indonesia Factory (SEIN-P)',
    name: 'Samsung Electronics Indonesia Factory (SEIN-P)',
    tag: 'SEIN-P',
    sub: 'Jababeka Factory, Cikarang',
    address: 'Jl. Jababeka Raya Blok F. 29 No.31, Harja Mekar, Kec. Cikarang Utara, Kabupaten Bekasi, Jawa Barat 17530',
    lat: -6.288812,
    lon: 107.134738,
    mapsUrl: 'https://maps.app.goo.gl/eCrM8e4eEqwYsv7BA?g_st=ac',
  },
  {
    label: 'Soekarno-Hatta (CGK)',
    name: 'Bandara Internasional Soekarno-Hatta (CGK) - Terminal 3',
    tag: 'Airport',
    sub: 'Terminal 3 Ultimate (CGK)',
    address: 'Bandara Soekarno-Hatta Terminal 3 Ultimate, Benda, Kota Tangerang',
    lat: -6.12556,
    lon: 106.65589,
  },
];

export function resolveCanonicalCorporatePoiCoords(
  rawLabel: string
): { lat: number; lon: number; tag: string } | null {
  const lblLow = String(rawLabel || '').trim().toLowerCase();
  if (!lblLow) return null;

  const byTag = (tag: string): { lat: number; lon: number; tag: string } | null => {
    const poi = QUICK_CORPORATE_POIS.find((p) => p.tag === tag);
    return poi ? { lat: poi.lat, lon: poi.lon, tag: poi.tag } : null;
  };

  if (lblLow.includes('shinheung') || lblLow.includes('shin heung')) {
    const isPlant2 = lblLow.includes('jurong') || lblLow.includes('jababeka') || /\b(ii|2)\b/.test(lblLow);
    return byTag(isPlant2 ? 'Jurong' : 'Lippo');
  }

  if (lblLow.includes('daehwa') || lblLow.includes('dae hwa')) {
    return byTag('DaeHwa');
  }

  if (lblLow.includes('longvin')) {
    return byTag('Longvin');
  }

  // Strictly disambiguate the 4 Samsung Electronics Indonesia buildings BEFORE any generic SEIN fallback:
  // 1) Samsung Electronics Indonesia Sales (SEIN-S Jakarta)
  if (
    /\bsein[-\s]*s\b/.test(lblLow) ||
    /\bseins\b/.test(lblLow) ||
    (lblLow.includes('samsung') &&
      (lblLow.includes('sales') || lblLow.includes('mas mansyur') || lblLow.includes('karet tengsin')))
  ) {
    return byTag('SEIN-S');
  }

  // 2) Samsung Research Indonesia (SRIN Jakarta)
  if (/\bsrin\b/.test(lblLow) || lblLow.includes('samsung research')) {
    return byTag('SRIN');
  }

  // 3) Samsung SDS Indonesia (SDS Jakarta)
  if (
    lblLow.includes('samsung sds') ||
    (/\bsds\b/.test(lblLow) &&
      (lblLow.includes('samsung') ||
        lblLow.includes('indonesia') ||
        lblLow.includes('jakarta') ||
        lblLow.includes('gkbi') ||
        lblLow.includes('sudirman')))
  ) {
    return byTag('SDS');
  }

  // 4) Samsung Electronics Indonesia Factory (SEIN-P Jababeka)
  if (
    /\bsein[-\s]*p\b/.test(lblLow) ||
    /\bseinp\b/.test(lblLow) ||
    (lblLow.includes('samsung') &&
      (lblLow.includes('factory') ||
        lblLow.includes('pabrik') ||
        lblLow.includes('jababeka') ||
        lblLow.includes('cikarang') ||
        lblLow.includes('plant'))) ||
    (/\bsein\b/.test(lblLow) &&
      !lblLow.includes('sales') &&
      !lblLow.includes('jakarta') &&
      !lblLow.includes('mas mansyur') &&
      !lblLow.includes('karet tengsin'))
  ) {
    return byTag('SEIN-P');
  }

  const exactCorporate = QUICK_CORPORATE_POIS.find(
    (p) => lblLow.includes(p.name.toLowerCase()) || lblLow.includes(p.label.toLowerCase())
  );
  if (exactCorporate) {
    return { lat: exactCorporate.lat, lon: exactCorporate.lon, tag: exactCorporate.tag };
  }

  return null;
}
