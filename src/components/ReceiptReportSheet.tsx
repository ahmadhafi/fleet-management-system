import React, { useMemo, useState } from 'react';
import { Printer, FileText, Filter, Receipt } from 'lucide-react';
import { useAppLanguage } from '../utils/i18n';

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

export function mapExpenseToReportCategory(rawCategory: string): ReceiptCategoryDef['id'] {
  const norm = String(rawCategory || '').trim().toLowerCase();
  const found = RECEIPT_REPORT_CATEGORIES.find((cat) => cat.match(norm));
  return found ? found.id : 'Car Care';
}

interface ReceiptReportSheetProps {
  expenses: any[];
  vehicles: any[];
  onPreviewReceipt: (item: { url: string; title: string; filename: string }) => void;
}

const formatRp = (val: number) => `Rp. ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

export const ReceiptReportSheet: React.FC<ReceiptReportSheetProps> = ({
  expenses,
  vehicles,
  onPreviewReceipt,
}) => {
  const { t, lang } = useAppLanguage();
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('ALL');
  const [selectedMonth, setSelectedMonth] = useState<string>('ALL');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedStatus, setSelectedStatus] = useState<string>('ALL');
  const [selectedSource, setSelectedSource] = useState<string>('ALL');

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

  const selectedVehicle = useMemo(
    () => (selectedVehicleId === 'ALL' ? null : vehicles.find((v) => String(v.id) === selectedVehicleId) || null),
    [vehicles, selectedVehicleId]
  );

  const filteredExpenses = useMemo(() => {
    return expenses.filter((ex) => {
      if (selectedVehicleId !== 'ALL' && String(ex.vehicle_id) !== selectedVehicleId) return false;
      if (selectedMonth !== 'ALL') {
        const d = new Date(ex.date_time || ex.created_at || '');
        const ym = !Number.isNaN(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : '';
        if (ym !== selectedMonth) return false;
      }
      if (selectedCategory !== 'ALL' && mapExpenseToReportCategory(ex.category) !== selectedCategory) return false;
      if (selectedStatus !== 'ALL') {
        const st = String(ex.approval_status || '').toUpperCase();
        if (selectedStatus === 'APPROVED' && st !== 'APPROVED') return false;
        if (selectedStatus === 'PENDING' && !['PENDING', 'SUBMITTED'].includes(st)) return false;
        if (selectedStatus === 'PAID' && String(ex.reimbursement_status || '').toUpperCase() !== 'REIMBURSED') return false;
      }
      if (selectedSource !== 'ALL') {
        const src = String(ex.payment_source || 'PETTY_CASH').toUpperCase();
        if (selectedSource === 'PETTY_CASH' && src !== 'PETTY_CASH') return false;
        if (selectedSource === 'REIMBURSEMENT' && src === 'PETTY_CASH') return false;
      }
      return true;
    });
  }, [expenses, selectedVehicleId, selectedMonth, selectedCategory, selectedStatus, selectedSource]);

  const visibleCategories = useMemo(() => {
    return RECEIPT_REPORT_CATEGORIES.filter((cat) => {
      // Category 4 (Struk Charge EV) only shown for Electric vehicles (or when All Vehicles includes EV)
      if (cat.evOnly && selectedVehicle && selectedVehicle.energy_type !== 'Electric') {
        return false;
      }
      if (selectedCategory !== 'ALL' && cat.id !== selectedCategory) return false;
      return true;
    });
  }, [selectedVehicle, selectedCategory]);

  const groupedByCategory = useMemo(() => {
    return visibleCategories.map((cat) => {
      const items = filteredExpenses.filter((ex) => mapExpenseToReportCategory(ex.category) === cat.id);
      const total = items.reduce((acc, ex) => acc + Number(ex.amount || 0), 0);
      const noReceiptCount = items.filter((ex) => Number(ex.no_receipt) === 1).length;
      const pettyCashTotal = items
        .filter((ex) => String(ex.payment_source || '').toUpperCase() === 'PETTY_CASH')
        .reduce((acc, ex) => acc + Number(ex.amount || 0), 0);
      return { cat, items, total, noReceiptCount, pettyCashTotal };
    });
  }, [visibleCategories, filteredExpenses]);

  const grandTotal = useMemo(() => groupedByCategory.reduce((acc, g) => acc + g.total, 0), [groupedByCategory]);
  const totalPettyCash = useMemo(
    () =>
      filteredExpenses
        .filter((ex) => String(ex.payment_source || '').toUpperCase() === 'PETTY_CASH')
        .reduce((acc, ex) => acc + Number(ex.amount || 0), 0),
    [filteredExpenses]
  );
  const totalPersonalReimb = useMemo(() => grandTotal - totalPettyCash, [grandTotal, totalPettyCash]);

  const periodLabel = selectedMonth === 'ALL' ? t('All Periods') : selectedMonth;
  const vehicleLabel = selectedVehicle
    ? `${selectedVehicle.registration_plate} — ${selectedVehicle.make} ${selectedVehicle.model} (${selectedVehicle.energy_type})`
    : t('All Operational Vehicles');

  return (
    <div id="receipt-grouped-report" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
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
            <span>{t('Grouped Receipt Scan Report (A4 Ready)')}</span>
          </div>
          <button
            id="btn-print-receipt-report"
            type="button"
            className="gf-btn gf-btn-primary gf-btn-sm pressable"
            onClick={() => window.print()}
          >
            <Printer size={14} /> {t('Print / Save PDF')}
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '8px' }}>
          <select className="gf-select" value={selectedMonth} onChange={(e) => setSelectedMonth(e.target.value)} aria-label="Period">
            <option value="ALL">{t('All Periods')}</option>
            {availableMonths.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <select className="gf-select" value={selectedVehicleId} onChange={(e) => setSelectedVehicleId(e.target.value)} aria-label="Vehicle">
            <option value="ALL">{t('All Operational Vehicles')}</option>
            {vehicles.map((v) => (
              <option key={v.id} value={String(v.id)}>
                {v.registration_plate} ({v.energy_type})
              </option>
            ))}
          </select>
          <select className="gf-select" value={selectedCategory} onChange={(e) => setSelectedCategory(e.target.value)} aria-label="Category">
            <option value="ALL">{t('All 6 Categories')}</option>
            {RECEIPT_REPORT_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.num}. {lang === 'id' ? c.titleId : t(c.titleEn)}
              </option>
            ))}
          </select>
          <select className="gf-select" value={selectedSource} onChange={(e) => setSelectedSource(e.target.value)} aria-label="Payment Source">
            <option value="ALL">{t('All Funding Sources')}</option>
            <option value="PETTY_CASH">{t('Petty Cash')}</option>
            <option value="REIMBURSEMENT">{t('Personal Reimbursement')}</option>
          </select>
          <select className="gf-select" value={selectedStatus} onChange={(e) => setSelectedStatus(e.target.value)} aria-label="Approval Status">
            <option value="ALL">{t('All Statuses')}</option>
            <option value="APPROVED">{t('Approved')}</option>
            <option value="PAID">{t('Paid / Reimbursed')}</option>
            <option value="PENDING">{t('Pending')}</option>
          </select>
        </div>
      </div>

      {/* Executive Summary Sheet across all 6 Receipt Categories */}
      <div
        className="gf-receipt-sheet-page"
        style={{
          background: '#ffffff',
          color: '#0f172a',
          borderRadius: '12px',
          border: '1px solid #cbd5e1',
          padding: '18px 20px',
          boxShadow: '0 2px 10px rgba(15, 23, 42, 0.06)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px',
            flexWrap: 'wrap',
            paddingBottom: '12px',
            borderBottom: '2px solid #0f172a',
            marginBottom: '14px',
          }}
        >
          <div>
            <div style={{ fontSize: '16px', fontWeight: 900, color: '#0f172a' }}>
              PT Samsung Electronics Indonesia — GalaxyFleet
            </div>
            <div style={{ fontSize: '12px', color: '#475569', marginTop: '2px' }}>
              {vehicleLabel} • {periodLabel}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#005bb5' }}>
              {t('Ringkasan Pemakaian & Pengelompokan Struk')}
            </div>
            <div style={{ fontSize: '11px', color: '#64748b' }}>
              {filteredExpenses.length} {t('transaksi tercatat')}
            </div>
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
            <thead>
              <tr style={{ background: '#f1f5f9', borderBottom: '1.5px solid #cbd5e1', textAlign: 'left' }}>
                <th style={{ padding: '8px 10px', width: '40px' }}>No</th>
                <th style={{ padding: '8px 10px' }}>{t('Category')}</th>
                <th style={{ padding: '8px 10px', textAlign: 'center' }}>{t('Transaksi')}</th>
                <th style={{ padding: '8px 10px', textAlign: 'right' }}>{t('Total Pemakaian')}</th>
              </tr>
            </thead>
            <tbody>
              {groupedByCategory.map(({ cat, items, total, noReceiptCount }) => (
                <tr key={cat.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                  <td style={{ padding: '8px 10px', fontWeight: 800 }}>{cat.num}</td>
                  <td style={{ padding: '8px 10px' }}>
                    <div style={{ fontWeight: 800, color: '#0f172a' }}>
                      {lang === 'id' ? cat.titleId : t(cat.titleEn)}
                      {cat.evOnly && (
                        <span style={{ marginLeft: '6px', fontSize: '10px', padding: '1px 6px', borderRadius: '4px', background: '#dbeafe', color: '#1d4ed8', fontWeight: 700 }}>
                          EV Only
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>
                      {cat.subtitle}
                      {noReceiptCount > 0 ? ` • ${noReceiptCount} Parkir Liar (Tanpa Struk)` : ''}
                    </div>
                  </td>
                  <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700 }}>{items.length}</td>
                  <td className="mono" style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800 }}>
                    {formatRp(total)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{ background: '#f8fafc', borderTop: '2px solid #0f172a' }}>
                <td colSpan={2} style={{ padding: '10px', fontWeight: 900, fontSize: '13px' }}>
                  TOTAL KESELURUHAN ({t('Petty Cash')}: {formatRp(totalPettyCash)} • {t('Reimbursement')}: {formatRp(totalPersonalReimb)})
                </td>
                <td style={{ padding: '10px', textAlign: 'center', fontWeight: 900 }}>{filteredExpenses.length}</td>
                <td className="mono" style={{ padding: '10px', textAlign: 'right', fontWeight: 900, fontSize: '14px', color: '#005bb5' }}>
                  {formatRp(grandTotal)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Per-Category Printable 3-Column Scanned Receipt Sheets (matching ASTRA Infra reference layout) */}
      {groupedByCategory
        .filter((g) => g.items.length > 0)
        .map(({ cat, items, total }) => (
          <div
            key={cat.id}
            data-receipt-category-sheet={cat.id}
            className="gf-receipt-sheet-page"
            style={{
              background: '#ffffff',
              color: '#0f172a',
              borderRadius: '12px',
              border: '1px solid #cbd5e1',
              padding: '18px 20px',
              boxShadow: '0 2px 10px rgba(15, 23, 42, 0.06)',
              pageBreakBefore: 'auto',
              breakInside: 'avoid-page',
            }}
          >
            {/* Sheet Header matching reference image */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'baseline',
                gap: '10px',
                flexWrap: 'wrap',
                paddingBottom: '10px',
                borderBottom: '1.5px solid #cbd5e1',
                marginBottom: '14px',
              }}
            >
              <div style={{ fontSize: '15px', fontWeight: 900, color: '#0f172a' }}>
                {cat.num}. {lang === 'id' ? cat.titleId : t(cat.titleEn)}
              </div>
              <div style={{ fontSize: '11.5px', fontWeight: 600, color: '#475569' }}>
                GalaxyFleet Struk Digital • {periodLabel} • {items.length} {t('struk')}
              </div>
            </div>

            {/* 3-Column Scanned Receipt Grid */}
            <div
              className="gf-receipt-collage-grid"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                gap: '14px',
                alignItems: 'start',
              }}
            >
              {items.map((ex) => {
                const isNoReceipt = Number(ex.no_receipt) === 1 || (!ex.receipt_data_url && !ex.receipt_document_id);
                const dt = new Date(ex.date_time || ex.created_at || Date.now());
                const dateLabel = !Number.isNaN(dt.getTime())
                  ? dt.toLocaleString('id-ID', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
                  : String(ex.date_time || '');
                const hasImage = Boolean(ex.receipt_data_url && String(ex.receipt_data_url).startsWith('data:image'));
                return (
                  <div
                    key={ex.id}
                    style={{
                      border: '1px solid #e2e8f0',
                      borderRadius: '8px',
                      padding: '10px',
                      background: '#ffffff',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                      minWidth: 0,
                      breakInside: 'avoid',
                    }}
                  >
                    {hasImage ? (
                      <button
                        type="button"
                        onClick={() =>
                          onPreviewReceipt({
                            url: ex.receipt_data_url,
                            title: `${cat.titleId} — #${ex.id} (${ex.registration_plate})`,
                            filename: ex.receipt_filename || `struk_${ex.id}.jpg`,
                          })
                        }
                        style={{
                          padding: 0,
                          border: '1px solid #e2e8f0',
                          borderRadius: '6px',
                          overflow: 'hidden',
                          background: '#ffffff',
                          cursor: 'pointer',
                          width: '100%',
                        }}
                      >
                        <img
                          src={ex.receipt_data_url}
                          alt={`${cat.titleId} #${ex.id}`}
                          style={{
                            width: '100%',
                            maxHeight: '210px',
                            objectFit: 'contain',
                            display: 'block',
                            background: '#ffffff',
                            filter: Number(ex.is_scanned) === 1 ? 'none' : 'grayscale(100%) contrast(1.45) brightness(1.08)',
                          }}
                        />
                      </button>
                    ) : isNoReceipt ? (
                      <div
                        style={{
                          border: '1.5px dashed #94a3b8',
                          borderRadius: '6px',
                          padding: '10px 8px',
                          background: '#f8fafc',
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          fontSize: '10.5px',
                          lineHeight: 1.45,
                          color: '#0f172a',
                        }}
                      >
                        <div style={{ textAlign: 'center', fontWeight: 900, borderBottom: '1px dashed #94a3b8', paddingBottom: '4px', marginBottom: '5px' }}>
                          PARKIR LIAR / TANPA STRUK
                        </div>
                        <div><strong>Order:</strong> {ex.trip_request_id ? `Trip #${ex.trip_request_id}` : '—'}</div>
                        {ex.trip_destination && <div><strong>Tujuan:</strong> {ex.trip_destination}</div>}
                        <div><strong>Mobil:</strong> {ex.registration_plate}</div>
                        <div><strong>Driver:</strong> {ex.driver_name || ex.submitted_by_name}</div>
                        <div><strong>Ket:</strong> {ex.description}</div>
                      </div>
                    ) : (
                      <div style={{ padding: '16px 8px', textAlign: 'center', background: '#f8fafc', borderRadius: '6px', fontSize: '11px', color: '#475569' }}>
                        <FileText size={18} style={{ margin: '0 auto 4px', display: 'block' }} />
                        {ex.receipt_filename || 'PDF Receipt'}
                      </div>
                    )}

                    <div style={{ fontSize: '10.5px', lineHeight: 1.4, color: '#1e293b', borderTop: '1px solid #f1f5f9', paddingTop: '6px' }}>
                      <div style={{ fontWeight: 800, color: '#0f172a', overflowWrap: 'break-word' }}>
                        {ex.description || cat.titleId}
                      </div>
                      {ex.trip_commute_type && (
                        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '3px', marginBottom: '2px' }}>
                          <span style={{ fontSize: '9.5px', fontWeight: 800, padding: '1px 5px', borderRadius: '4px', background: '#ebf5ff', color: '#005bb5', border: '1px solid #93c5fd' }}>
                            {ex.trip_commute_type === 'COMMUTE_TO_FACTORY' ? 'Tol Berangkat (Home → SEIN-P)' : 'Tol Pulang (SEIN-P → Home)'}
                          </span>
                          <span
                            style={{
                              fontSize: '9.5px',
                              fontWeight: 800,
                              padding: '1px 5px',
                              borderRadius: '4px',
                              background: Number(ex.trip_gps_verified) === 1 ? '#f1f5f9' : '#fef3c7',
                              color: Number(ex.trip_gps_verified) === 1 ? '#0f172a' : '#92400e',
                              border: Number(ex.trip_gps_verified) === 1 ? '1px solid #cbd5e1' : '1px solid #fcd34d',
                            }}
                            title={ex.trip_gps_verification_note || ''}
                          >
                            {Number(ex.trip_gps_verified) === 1 ? 'GPS Terverifikasi ✓' : 'Cek Radius GPS (!)'}
                          </span>
                        </div>
                      )}
                      <div style={{ color: '#475569', fontSize: '10px' }}>{dateLabel}</div>
                      <div style={{ color: '#475569', fontSize: '10px' }}>
                        <strong>{ex.registration_plate}</strong> • {ex.driver_name || ex.submitted_by_name}
                        {ex.trip_request_id ? ` • Trip #${ex.trip_request_id}` : ''}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px', paddingTop: '4px', borderTop: '1px dashed #cbd5e1' }}>
                        <span style={{ fontSize: '10px', fontWeight: 700, color: '#475569' }}>
                          {String(ex.payment_source || '').toUpperCase() === 'PETTY_CASH' ? 'Petty Cash' : 'Reimburse'}
                        </span>
                        <span className="mono" style={{ fontWeight: 900, fontSize: '11.5px', color: '#0f172a' }}>
                          Tarif: {formatRp(ex.amount)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Footer Total Transaksi matching images.jpeg */}
            <div
              style={{
                marginTop: '16px',
                paddingTop: '10px',
                borderTop: '1.5px solid #cbd5e1',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: '11px', color: '#64748b' }}>
                {cat.num}. {lang === 'id' ? cat.titleId : t(cat.titleEn)} ({items.length} {t('transaksi')})
              </span>
              <span className="mono" style={{ fontSize: '15px', fontWeight: 900, color: '#0f172a' }}>
                Total Transaksi : {formatRp(total)}
              </span>
            </div>
          </div>
        ))}

      {filteredExpenses.length === 0 && (
        <div
          style={{
            padding: '28px 16px',
            textAlign: 'center',
            borderRadius: '12px',
            border: '1px dashed var(--color-border)',
            color: 'var(--color-text-secondary)',
            fontSize: '13px',
          }}
        >
          <Receipt size={22} style={{ margin: '0 auto 6px', display: 'block', opacity: 0.6 }} />
          {t('No expense records match the selected filters.')}
        </div>
      )}
    </div>
  );
};

export default ReceiptReportSheet;
