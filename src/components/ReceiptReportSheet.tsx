import React, { useMemo, useState } from 'react';
import { Printer, Filter, Receipt, FileDown } from 'lucide-react';
import { useAppLanguage } from '../utils/i18n';
import { getStoredToken } from '../api';
import { openReportPreview, saveBlobAsFile } from './ReportPreviewModal';

export interface ReceiptCategoryDef {
  id: 'Parking' | 'Toll' | 'Gas' | 'Charging' | 'Car Care' | 'Maintenance';
  num: number;
  titleId: string;
  titleEn: string;
  subtitle: string;
  evOnly?: boolean;
  match: (rawCategory: string) => boolean;
}

export const RECEIPT_REPORT_CATEGORIES: ReceiptCategoryDef[] = [
  {
    id: 'Parking',
    num: 1,
    titleId: 'Struk Parkir',
    titleEn: 'Parking Receipts',
    subtitle: 'Parkir Resmi (Scan) & Parkir Liar (Tanpa Struk)',
    match: (c) => c === 'parking',
  },
  {
    id: 'Toll',
    num: 2,
    titleId: 'Struk Toll',
    titleEn: 'Toll Receipts',
    subtitle: 'Transaksi Jalan Tol & E-Toll',
    match: (c) => c === 'toll',
  },
  {
    id: 'Gas',
    num: 3,
    titleId: 'Struk Bensin',
    titleEn: 'Fuel / Gasoline Receipts',
    subtitle: 'Pengisian BBM Kendaraan Bensin',
    match: (c) => c === 'gas' || c === 'gasoline',
  },
  {
    id: 'Charging',
    num: 4,
    titleId: 'Struk Charge EV',
    titleEn: 'EV Charging Receipts',
    subtitle: 'Khusus Mobil Listrik (Electric Vehicle)',
    evOnly: true,
    match: (c) => c === 'charging' || c === 'ev charging',
  },
  {
    id: 'Car Care',
    num: 5,
    titleId: 'Struk Perawatan Mobil',
    titleEn: 'Car Care Receipts',
    subtitle: 'Cuci Mobil, Tambah Angin, Tambal Ban, dll.',
    match: (c) => c === 'car care' || c === 'cleaning' || c === 'accessories' || c === 'other',
  },
  {
    id: 'Maintenance',
    num: 6,
    titleId: 'Struk Pembayaran Service / Maintenance Kendaraan',
    titleEn: 'Vehicle Service & Maintenance Receipts',
    subtitle: 'Servis Berkala, Bengkel & Suku Cadang',
    match: (c) => c === 'maintenance' || c === 'service',
  },
];

const CATEGORY_ORDER: Record<ReceiptCategoryDef['id'], number> = {
  Parking: 1,
  Toll: 2,
  Gas: 3,
  Charging: 4,
  'Car Care': 5,
  Maintenance: 6,
};

const CATEGORY_SHORT_ID: Record<ReceiptCategoryDef['id'], string> = {
  Parking: 'Parkir',
  Toll: 'Tol',
  Gas: 'Bensin',
  Charging: 'Charge EV',
  'Car Care': 'Perawatan',
  Maintenance: 'Service',
};

export function mapExpenseToReportCategory(rawCategory: string): ReceiptCategoryDef['id'] {
  const norm = String(rawCategory || '').trim().toLowerCase();
  const found = RECEIPT_REPORT_CATEGORIES.find((cat) => cat.match(norm));
  return found ? found.id : 'Car Care';
}

/**
 * Opens a server-rendered report in the in-app preview modal (Print / Download PDF / Close),
 * which works on desktop, mobile browsers and inside the Android APK WebView.
 */
export function openPrintableHtmlDocument(
  html: string,
  opts: { title?: string; pdfUrl?: string; pdfFilename?: string } = {}
): void {
  openReportPreview({ html, ...opts });
}

interface ReceiptReportSheetProps {
  expenses: any[];
  vehicles: any[];
  onPreviewReceipt: (item: { url: string; title: string; filename: string }) => void;
}

const formatRp = (val: number) => `Rp. ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

const formatStrukTimestamp = (rawDt: string) => {
  const dt = new Date(rawDt || '');
  if (Number.isNaN(dt.getTime())) return String(rawDt || '-');
  const dPart = dt.toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const tPart = dt.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${dPart} pukul ${tPart.replace(':', '.')}`;
};

export const ReceiptReportSheet: React.FC<ReceiptReportSheetProps> = ({
  expenses,
  vehicles,
  onPreviewReceipt,
}) => {
  const { t, lang } = useAppLanguage();
  const [selectedCategory, setSelectedCategory] = useState<string>('PARKING_TOLL');
  const [selectedDriver, setSelectedDriver] = useState<string>('ALL');
  const [selectedTrip, setSelectedTrip] = useState<string>('ALL');
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('ALL');
  const [selectedMonth, setSelectedMonth] = useState<string>('ALL');
  const [selectedStatus, setSelectedStatus] = useState<string>('ALL');
  const [printingPdf, setPrintingPdf] = useState<boolean>(false);
  const [downloadingPdf, setDownloadingPdf] = useState<boolean>(false);
  const [printError, setPrintError] = useState<string>('');

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const ex of expenses) {
      const d = new Date(ex.date_time || ex.created_at || Date.now());
      if (!Number.isNaN(d.getTime())) {
        set.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
      }
    }
    return Array.from(set).sort().reverse();
  }, [expenses]);

  const availableDrivers = useMemo(() => {
    const map = new Map<string, string>();
    for (const ex of expenses) {
      const key = String(ex.driver_profile_id ?? ex.submitted_by ?? ex.driver_name ?? '');
      const name = String(ex.driver_name || ex.submitted_by_name || 'Driver');
      if (key) map.set(key, name);
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [expenses]);

  const availableTrips = useMemo(() => {
    const map = new Map<string, string>();
    let hasUnlinked = false;
    for (const ex of expenses) {
      if (ex.trip_request_id) {
        const idStr = String(ex.trip_request_id);
        const dest = ex.trip_destination ? ` • ${String(ex.trip_destination).slice(0, 26)}` : '';
        map.set(idStr, `Trip #${idStr}${dest}`);
      } else {
        hasUnlinked = true;
      }
    }
    const list = Array.from(map.entries())
      .map(([id, label]) => ({ id, label }))
      .sort((a, b) => Number(b.id) - Number(a.id));
    if (hasUnlinked) {
      list.push({ id: 'UNLINKED', label: t('Standby / Non-Trip') });
    }
    return list;
  }, [expenses, t]);

  const filteredExpenses = useMemo(() => {
    return expenses
      .filter((ex) => {
        const mapped = mapExpenseToReportCategory(ex.category);
        if (selectedCategory === 'PARKING_TOLL') {
          if (mapped !== 'Parking' && mapped !== 'Toll') return false;
        } else if (selectedCategory !== 'ALL' && mapped !== selectedCategory) {
          return false;
        }
        if (selectedDriver !== 'ALL') {
          const dKey = String(ex.driver_profile_id ?? ex.submitted_by ?? ex.driver_name ?? '');
          if (dKey !== selectedDriver) return false;
        }
        if (selectedTrip !== 'ALL') {
          if (selectedTrip === 'UNLINKED') {
            if (ex.trip_request_id != null) return false;
          } else if (String(ex.trip_request_id ?? '') !== selectedTrip) {
            return false;
          }
        }
        if (selectedVehicleId !== 'ALL' && String(ex.vehicle_id) !== selectedVehicleId) return false;
        if (selectedMonth !== 'ALL') {
          const d = new Date(ex.date_time || ex.created_at || '');
          const ym = !Number.isNaN(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : '';
          if (ym !== selectedMonth) return false;
        }
        if (selectedStatus !== 'ALL') {
          const st = String(ex.approval_status || '').toUpperCase();
          if (selectedStatus === 'APPROVED' && st !== 'APPROVED') return false;
          if (selectedStatus === 'PENDING' && !['PENDING', 'SUBMITTED'].includes(st)) return false;
          if (selectedStatus === 'REJECTED' && st !== 'REJECTED') return false;
        }
        return true;
      })
      .map((ex) => ({
        ...ex,
        _reportCategory: mapExpenseToReportCategory(ex.category),
        _effectiveAmount: Number(ex.fare_assigned_amount ?? ex.amount ?? 0),
      }))
      .sort((a, b) => {
        const cDiff =
          (CATEGORY_ORDER[a._reportCategory as ReceiptCategoryDef['id']] || 99) -
          (CATEGORY_ORDER[b._reportCategory as ReceiptCategoryDef['id']] || 99);
        if (cDiff !== 0) return cDiff;
        const dDiff = String(a.driver_name || a.submitted_by_name || '').localeCompare(
          String(b.driver_name || b.submitted_by_name || '')
        );
        if (dDiff !== 0) return dDiff;
        const tDiff = Number(a.trip_request_id || 0) - Number(b.trip_request_id || 0);
        if (tDiff !== 0) return tDiff;
        return new Date(b.date_time || b.created_at || 0).getTime() - new Date(a.date_time || a.created_at || 0).getTime();
      });
  }, [expenses, selectedCategory, selectedDriver, selectedTrip, selectedVehicleId, selectedMonth, selectedStatus]);

  const { grandTotal, summaryByCategory, summaryByDriver, summaryByTrip } = useMemo(() => {
    const catMap = new Map<string, { id: string; label: string; count: number; total: number }>();
    const drvMap = new Map<string, { id: string; name: string; count: number; total: number; remaining: number }>();
    const tripMap = new Map<string, { id: string; label: string; driverName: string; count: number; total: number }>();
    let total = 0;

    for (const ex of filteredExpenses) {
      const amt = Number(ex._effectiveAmount || 0);
      total += amt;

      const cId = ex._reportCategory as ReceiptCategoryDef['id'];
      const cRow = catMap.get(cId) || { id: cId, label: CATEGORY_SHORT_ID[cId] || cId, count: 0, total: 0 };
      cRow.count += 1;
      cRow.total += amt;
      catMap.set(cId, cRow);

      const dId = String(ex.driver_profile_id ?? ex.submitted_by ?? ex.driver_name ?? 'driver');
      const dName = String(ex.driver_name || ex.submitted_by_name || 'Driver');
      const dRow = drvMap.get(dId) || {
        id: dId,
        name: dName,
        count: 0,
        total: 0,
        remaining: Number(ex.driver_operational_funds_balance ?? ex.driver_petty_cash_balance ?? 2500000),
      };
      dRow.count += 1;
      dRow.total += amt;
      drvMap.set(dId, dRow);

      const tId = ex.trip_request_id ? String(ex.trip_request_id) : 'UNLINKED';
      const tLabel = ex.trip_request_id
        ? `Trip #${ex.trip_request_id}${ex.trip_destination ? ` (${String(ex.trip_destination).slice(0, 22)})` : ''}`
        : 'Standby / Non-Trip';
      const tRow = tripMap.get(tId) || { id: tId, label: tLabel, driverName: dName, count: 0, total: 0 };
      tRow.count += 1;
      tRow.total += amt;
      tripMap.set(tId, tRow);
    }

    return {
      grandTotal: total,
      summaryByCategory: Array.from(catMap.values()),
      summaryByDriver: Array.from(drvMap.values()),
      summaryByTrip: Array.from(tripMap.values()),
    };
  }, [filteredExpenses]);

  const handleOpenOnePageA4Pdf = async () => {
    setPrintError('');
    setPrintingPdf(true);
    try {
      const params = new URLSearchParams({
        category: selectedCategory,
        driver_id: selectedDriver,
        trip_id: selectedTrip,
        vehicle_id: selectedVehicleId,
        month: selectedMonth,
        status: selectedStatus,
        format: 'html',
      });
      const token = getStoredToken();
      const resp = await fetch(`/api/reports/receipts-pdf?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const html = await resp.text();
      const pdfParams = new URLSearchParams(params);
      pdfParams.set('format', 'pdf');
      openPrintableHtmlDocument(html, {
        title: docSubtitleRight,
        pdfUrl: `/api/reports/receipts-pdf?${pdfParams.toString()}`,
        pdfFilename: `GalaxyFleet_Struk_${selectedCategory}_${new Date().toISOString().slice(0, 10)}.pdf`,
      });
    } catch {
      setPrintError(t('Unable to generate the report. Check your connection and try again.'));
    } finally {
      setPrintingPdf(false);
    }
  };

  const handleDownloadPdf = async () => {
    setPrintError('');
    setDownloadingPdf(true);
    try {
      const params = new URLSearchParams({
        category: selectedCategory,
        driver_id: selectedDriver,
        trip_id: selectedTrip,
        vehicle_id: selectedVehicleId,
        month: selectedMonth,
        status: selectedStatus,
        format: 'pdf',
      });
      const token = getStoredToken();
      const resp = await fetch(`/api/reports/receipts-pdf?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      await saveBlobAsFile(
        blob,
        `GalaxyFleet_Struk_${selectedCategory}_${new Date().toISOString().slice(0, 10)}.pdf`,
        'application/pdf'
      );
    } catch {
      setPrintError(t('Unable to download the PDF report. Check your connection and try again.'));
    } finally {
      setDownloadingPdf(false);
    }
  };

  const docSubtitleRight =
    selectedCategory === 'PARKING_TOLL'
      ? t('Digital Receipt Summary — Parking & Tolls')
      : selectedCategory === 'ALL'
      ? t('Digital Receipt Summary — Operational Expenses')
      : `${t('Digital Receipt Summary — Operational Expenses').split(' — ')[0]} — ${
          lang === 'id'
            ? CATEGORY_SHORT_ID[selectedCategory as ReceiptCategoryDef['id']] || selectedCategory
            : t(selectedCategory)
        }`;

  const scopeSummary = useMemo(() => {
    const parts: string[] = [];
    if (selectedDriver !== 'ALL') {
      const d = availableDrivers.find((x) => x.id === selectedDriver);
      if (d) parts.push(`${t('Driver')}: ${d.name}`);
    } else {
      parts.push(t(`Drivers: ${summaryByDriver.length}`));
    }
    if (selectedTrip !== 'ALL') {
      parts.push(selectedTrip === 'UNLINKED' ? t('Standby / Non-Trip') : `Trip #${selectedTrip}`);
    }
    if (selectedMonth !== 'ALL') parts.push(t(`Periode: ${selectedMonth}`));
    return parts.join(' • ') || t('All Drivers • All Trips');
  }, [selectedDriver, availableDrivers, summaryByDriver.length, selectedTrip, selectedMonth, t]);

  return (
    <div id="receipt-grouped-report" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Filter Toolbar (hidden when printing) */}
      <div
        className="gf-no-print"
        style={{
          padding: '12px',
          borderRadius: '12px',
          background: 'var(--color-bg-subtle)',
          border: '1px solid var(--color-border)',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 800, fontSize: '13.5px', color: 'var(--color-text-primary)' }}>
            <Filter size={15} style={{ color: 'var(--color-samsung-blue)' }} />
            <span>{t('1-Page A4 Reimburse Struk Summary (Parking & Tolls)')}</span>
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <button
              id="btn-print-receipt-report"
              type="button"
              className="gf-btn gf-btn-primary gf-btn-sm pressable"
              disabled={printingPdf}
              onClick={handleOpenOnePageA4Pdf}
            >
              <Printer size={14} /> {printingPdf ? t('Preparing A4 PDF...') : t('Print / Save 1-Page A4 PDF')}
            </button>
            <button
              id="btn-download-receipt-pdf"
              type="button"
              className="gf-btn gf-btn-secondary gf-btn-sm pressable"
              disabled={downloadingPdf}
              onClick={handleDownloadPdf}
            >
              <FileDown size={14} /> {downloadingPdf ? t('Downloading...') : t('Download PDF')}
            </button>
          </div>
        </div>
        {printError && (
          <div role="alert" style={{ fontSize: '12px', fontWeight: 700, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '6px 10px' }}>
            {printError}
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
          <select
            id="receipt-filter-category"
            className="gf-select"
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            aria-label="Category"
          >
            <option value="PARKING_TOLL">{t('Parkir & Tol (Reimburse Struk)')}</option>
            <option value="ALL">{t('All 6 Categories')}</option>
            {RECEIPT_REPORT_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.num}. {lang === 'id' ? c.titleId : t(c.titleEn)}
              </option>
            ))}
          </select>

          <select
            id="receipt-filter-driver"
            className="gf-select"
            value={selectedDriver}
            onChange={(e) => setSelectedDriver(e.target.value)}
            aria-label="Driver"
          >
            <option value="ALL">{t('All Drivers')}</option>
            {availableDrivers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          <select
            id="receipt-filter-trip"
            className="gf-select"
            value={selectedTrip}
            onChange={(e) => setSelectedTrip(e.target.value)}
            aria-label="Trip"
          >
            <option value="ALL">{t('All Trips')}</option>
            {availableTrips.map((tr) => (
              <option key={tr.id} value={tr.id}>
                {tr.label}
              </option>
            ))}
          </select>

          <select
            id="receipt-filter-vehicle"
            className="gf-select"
            value={selectedVehicleId}
            onChange={(e) => setSelectedVehicleId(e.target.value)}
            aria-label="Vehicle"
          >
            <option value="ALL">{t('All Operational Vehicles')}</option>
            {vehicles.map((v) => (
              <option key={v.id} value={String(v.id)}>
                {v.registration_plate} ({v.energy_type})
              </option>
            ))}
          </select>

          <select
            id="receipt-filter-month"
            className="gf-select"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            aria-label="Period"
          >
            <option value="ALL">{t('All Periods')}</option>
            {availableMonths.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            id="receipt-filter-status"
            className="gf-select"
            value={selectedStatus}
            onChange={(e) => setSelectedStatus(e.target.value)}
            aria-label="Approval Status"
          >
            <option value="ALL">{t('All Statuses')}</option>
            <option value="APPROVED">{t('Approved')}</option>
            <option value="PENDING">{t('Pending')}</option>
            <option value="REJECTED">{t('Rejected')}</option>
          </select>
        </div>
      </div>

      {/* Single Printable A4 Sheet Preview (exact ASTRA Infra / PT Marga Mandalasakti 3-column receipt slip layout) */}
      <div
        id="receipt-a4-single-sheet"
        className="gf-receipt-sheet-page"
        style={{
          background: '#ffffff',
          color: '#0f172a',
          borderRadius: '10px',
          border: '1px solid #cbd5e1',
          padding: '18px 20px',
          boxShadow: '0 2px 12px rgba(15, 23, 42, 0.08)',
          fontFamily: 'Arial, Helvetica, "Segoe UI", sans-serif',
        }}
      >
        {/* Top Header matching reference image */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            gap: '12px',
            flexWrap: 'wrap',
            paddingBottom: '8px',
            borderBottom: '1.5px solid #1e293b',
            marginBottom: '14px',
          }}
        >
          <div>
            <div style={{ fontSize: '19px', fontWeight: 800, color: '#0f172a', letterSpacing: '-0.2px' }}>
              PT Samsung Electronics Indonesia
            </div>
            <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px' }}>
              GalaxyFleet Reimburse Summary • {scopeSummary}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '12px', fontWeight: 700, color: '#1e293b' }}>
              {docSubtitleRight}
            </div>
            <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '2px' }}>
              {filteredExpenses.length} {t('transaksi tercatat')}
            </div>
          </div>
        </div>

        {/* 3-Column Digital Struk Grid (sorted per Category -> per Driver -> per Trip) */}
        {filteredExpenses.length > 0 ? (
          <div
            className="gf-receipt-collage-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              columnGap: '16px',
              rowGap: '14px',
              alignItems: 'start',
            }}
          >
            {filteredExpenses.map((ex) => {
              const catId = ex._reportCategory as ReceiptCategoryDef['id'];
              const catShort = CATEGORY_SHORT_ID[catId] || catId;
              const isNoReceipt = Number(ex.no_receipt) === 1;
              const hasImage = Boolean(ex.receipt_data_url && String(ex.receipt_data_url).startsWith('data:image'));
              const tripText = ex.trip_request_id
                ? `#${ex.trip_request_id}${ex.trip_destination ? ` • ${String(ex.trip_destination).slice(0, 20)}` : ''}`
                : ex.trip_commute_type
                ? 'Commute SEIN-P'
                : 'Standby / Umum';
              const driverBal = Number(ex.driver_operational_funds_balance ?? ex.driver_petty_cash_balance ?? 2500000);

              return (
                <div
                  key={ex.id}
                  data-receipt-slip-category={catId}
                  style={{
                    position: 'relative',
                    padding: '8px 10px',
                    background: '#ffffff',
                    borderBottom: '1px dotted #cbd5e1',
                    overflow: 'hidden',
                    minWidth: 0,
                    breakInside: 'avoid',
                  }}
                >
                  {/* Subtle Diagonal Watermark matching ASTRA Infra sheet */}
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '18px',
                      fontWeight: 900,
                      color: 'rgba(148, 163, 184, 0.12)',
                      transform: 'rotate(-20deg)',
                      pointerEvents: 'none',
                      userSelect: 'none',
                      letterSpacing: '0.08em',
                    }}
                  >
                    GALAXYFLEET
                  </div>

                  {/* Slip Brand Header */}
                  <div style={{ position: 'relative', zIndex: 1, textAlign: 'center', marginBottom: '4px' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: '#0f172a' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: '16px',
                          height: '16px',
                          borderRadius: '50%',
                          border: '1.5px solid #475569',
                          fontSize: '9px',
                          fontWeight: 900,
                          color: '#334155',
                        }}
                      >
                        G
                      </span>
                      <span>
                        <strong>GALAXYFLEET</strong> | {catShort.toUpperCase()}
                      </span>
                    </div>
                    <div style={{ fontSize: '9px', color: '#475569', fontWeight: 700, letterSpacing: '0.02em' }}>
                      {ex.registration_plate}
                      {ex.model ? ` • ${ex.model}` : ''}
                    </div>
                  </div>

                  {/* Timestamp */}
                  <div style={{ position: 'relative', zIndex: 1, fontSize: '9.5px', fontWeight: 600, color: '#334155', marginBottom: '4px' }}>
                    {formatStrukTimestamp(ex.date_time || ex.created_at)}
                  </div>

                  {/* Optional Clickable Scanned Photo Thumbnail */}
                  {hasImage && (
                    <button
                      type="button"
                      onClick={() =>
                        onPreviewReceipt({
                          url: ex.receipt_data_url,
                          title: `${catShort} — #${ex.id} (${ex.registration_plate})`,
                          filename: ex.receipt_filename || `struk_${ex.id}.jpg`,
                        })
                      }
                      style={{
                        position: 'relative',
                        zIndex: 1,
                        display: 'block',
                        width: '100%',
                        padding: 0,
                        marginBottom: '5px',
                        border: '1px solid #e2e8f0',
                        borderRadius: '4px',
                        overflow: 'hidden',
                        background: '#ffffff',
                        cursor: 'pointer',
                      }}
                    >
                      <img
                        src={ex.receipt_data_url}
                        alt={`${catShort} #${ex.id}`}
                        style={{
                          width: '100%',
                          maxHeight: '95px',
                          objectFit: 'contain',
                          display: 'block',
                          background: '#ffffff',
                          filter: Number(ex.is_scanned) === 1 ? 'none' : 'grayscale(100%) contrast(1.35)',
                        }}
                      />
                    </button>
                  )}

                  {/* Aligned Colon Details Table (matching Gerbang / Tarif / Sisa Saldo) */}
                  <table
                    style={{
                      position: 'relative',
                      zIndex: 1,
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: '10.5px',
                      lineHeight: 1.38,
                      color: '#0f172a',
                    }}
                  >
                    <tbody>
                      <tr>
                        <td style={{ width: '36%', fontWeight: 700, color: '#1e293b', padding: '1px 2px 1px 0', whiteSpace: 'nowrap' }}>{t('Category')}</td>
                        <td style={{ width: '8px', fontWeight: 700, textAlign: 'center' }}>:</td>
                        <td style={{ fontWeight: 700 }}>{isNoReceipt ? t('Unofficial Parking') : t(catShort)}</td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, color: '#1e293b', padding: '1px 2px 1px 0' }}>{t('Driver')}</td>
                        <td style={{ fontWeight: 700, textAlign: 'center' }}>:</td>
                        <td>{ex.driver_name || ex.submitted_by_name || '-'}</td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, color: '#1e293b', padding: '1px 2px 1px 0' }}>{t('Trip')}</td>
                        <td style={{ fontWeight: 700, textAlign: 'center' }}>:</td>
                        <td style={{ wordBreak: 'break-word' }}>{tripText}</td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, color: '#1e293b', padding: '1px 2px 1px 0' }}>{t('Description')}</td>
                        <td style={{ fontWeight: 700, textAlign: 'center' }}>:</td>
                        <td style={{ wordBreak: 'break-word' }}>{ex.description || (isNoReceipt ? t('Parking Without Receipt') : t(catShort))}</td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, color: '#1e293b', padding: '3px 2px 1px 0', borderTop: '1px solid #cbd5e1' }}>{t('Amount')}</td>
                        <td style={{ fontWeight: 700, textAlign: 'center', paddingTop: '3px', borderTop: '1px solid #cbd5e1' }}>:</td>
                        <td className="mono" style={{ fontWeight: 800, fontSize: '11px', paddingTop: '3px', borderTop: '1px solid #cbd5e1' }}>
                          {formatRp(ex._effectiveAmount)}
                        </td>
                      </tr>
                      <tr>
                        <td style={{ fontWeight: 700, color: '#1e293b', padding: '1px 2px 1px 0' }}>Sisa Dana</td>
                        <td style={{ fontWeight: 700, textAlign: 'center' }}>:</td>
                        <td className="mono">{formatRp(driverBal)}</td>
                      </tr>
                    </tbody>
                  </table>

                  <div
                    style={{
                      position: 'relative',
                      zIndex: 1,
                      textAlign: 'center',
                      fontSize: '9px',
                      fontWeight: 700,
                      color: '#334155',
                      marginTop: '5px',
                      paddingTop: '3px',
                      borderTop: '1px dashed #cbd5e1',
                    }}
                  >
                    Dana Operasional GalaxyFleet • Terima Kasih
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div
            style={{
              padding: '32px 16px',
              textAlign: 'center',
              borderRadius: '10px',
              border: '1px dashed #cbd5e1',
              color: '#64748b',
              fontSize: '13px',
            }}
          >
            <Receipt size={22} style={{ margin: '0 auto 6px', display: 'block', opacity: 0.6 }} />
            {t('No expense records match the selected filters.')}
          </div>
        )}

        {/* Compact Money-Used Summary Breakdown (Per Category / Per Driver / Per Trip) */}
        {filteredExpenses.length > 0 && (
          <div
            style={{
              marginTop: '14px',
              padding: '8px 10px',
              borderRadius: '6px',
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              fontSize: '11px',
              lineHeight: 1.5,
              color: '#334155',
              display: 'flex',
              flexDirection: 'column',
              gap: '3px',
            }}
          >
            <div>
              <strong>Per Kategori:</strong>{' '}
              {summaryByCategory.map((c, idx) => (
                <span key={c.id}>
                  {idx > 0 ? ' | ' : ''}
                  {c.label} ({c.count}): <strong className="mono">{formatRp(c.total)}</strong>
                </span>
              ))}
            </div>
            <div>
              <strong>Dana Terpakai per Driver:</strong>{' '}
              {summaryByDriver.map((d, idx) => (
                <span key={d.id}>
                  {idx > 0 ? ' | ' : ''}
                  {d.name}: <strong className="mono">{formatRp(d.total)}</strong> (Sisa <span className="mono">{formatRp(d.remaining)}</span>)
                </span>
              ))}
            </div>
            <div>
              <strong>Per Trip:</strong>{' '}
              {summaryByTrip.map((tr, idx) => (
                <span key={tr.id}>
                  {idx > 0 ? ' | ' : ''}
                  {tr.label}: <strong className="mono">{formatRp(tr.total)}</strong>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Bottom Solid Rule + Total Transaksi matching reference picture */}
        <div
          style={{
            marginTop: '12px',
            paddingTop: '10px',
            borderTop: '1.5px solid #1e293b',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            gap: '10px',
            flexWrap: 'wrap',
          }}
        >
          <span className="mono" style={{ fontSize: '16px', fontWeight: 900, color: '#0f172a' }}>
            {t('Total Usage')} : {formatRp(grandTotal)}
          </span>
          <span className="mono" style={{ fontSize: '11.5px', fontWeight: 700, color: '#334155' }}>
            {t(`Total Dana Terpakai (Used) : ${formatRp(grandTotal)} • ${filteredExpenses.length} Struk`)}
          </span>
        </div>
      </div>
    </div>
  );
};

export default ReceiptReportSheet;
