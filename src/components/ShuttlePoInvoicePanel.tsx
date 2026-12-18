import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { apiRequest, getStoredToken } from '../api';
import { useAppLanguage } from '../utils/i18n';
import { EmptyState, StatusBadge } from './ui';
import { openPrintableHtmlDocument } from './ReceiptReportSheet';
import { saveBlobAsFile } from './ReportPreviewModal';
import {
  formatIdr,
  type ShuttleBillingMode,
  type ShuttlePpnMode,
} from '../utils/shuttleBilling';

interface ShuttlePoInvoicePanelProps {
  mode: 'PO_VENDOR' | 'BAP_INVOICE' | 'LOAD_FACTOR';
  corridors: any[];
  onNotify: (type: 'success' | 'info' | 'danger', text: string) => void;
}

function getCurrentWibMonth(): string {
  const wib = new Date(Date.now() + 7 * 3600_000);
  return `${wib.getUTCFullYear()}-${String(wib.getUTCMonth() + 1).padStart(2, '0')}`;
}

export const ShuttlePoInvoicePanel: React.FC<ShuttlePoInvoicePanelProps> = ({
  mode,
  corridors,
  onNotify,
}) => {
  const { t } = useAppLanguage();
  const [periodMonth, setPeriodMonth] = useState<string>(getCurrentWibMonth);
  const [selectedVendorId, setSelectedVendorId] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);

  const [vendors, setVendors] = useState<any[]>([]);
  const [rateCards, setRateCards] = useState<any[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<any[]>([]);
  const [bapData, setBapData] = useState<any | null>(null);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [analytics, setAnalytics] = useState<any | null>(null);

  // New Vendor Form
  const [vendorForm, setVendorForm] = useState({
    name: '',
    legal_name: '',
    npwp: '',
    has_npwp: true,
    pic_name: '',
    pic_phone: '',
    bank_name: '',
    bank_account_no: '',
    contract_number: '',
    contract_end: '',
    default_billing_mode: 'HYBRID' as ShuttleBillingMode,
    default_ppn_mode: 'PPN_11' as ShuttlePpnMode,
    sla_penalty_per_late_idr: 50000,
  });

  // New Rate Card Form
  const [rateForm, setRateForm] = useState({
    vendor_id: '',
    corridor_code: '',
    bus_category: 'BIG_BUS' as 'BIG_BUS' | 'MEDIUM_BUS',
    billing_mode: 'PER_TRIP' as 'PER_TRIP' | 'MONTHLY_FIXED',
    base_rate_idr: '850000',
    ot_surcharge_idr: '175000',
    shift2_surcharge_idr: '125000',
    extra_trip_rate_idr: '750000',
    included_monthly_trips: '44',
    notes: '',
  });

  // New PO Form
  const [poForm, setPoForm] = useState({
    vendor_id: '',
    billing_mode: 'HYBRID' as ShuttleBillingMode,
    ppn_mode: 'PPN_11' as ShuttlePpnMode,
    working_days: '22',
    est_ot_trips_per_bus: '4',
    notes: '',
  });

  // New Invoice (3-Way Match) Form
  const [invForm, setInvForm] = useState({
    vendor_id: '',
    po_id: '',
    invoice_number: '',
    faktur_pajak_no: '',
    due_date: '',
    vendor_claimed_trips: '',
    vendor_claimed_amount_idr: '',
    ppn_mode: 'PPN_11' as ShuttlePpnMode,
    notes: '',
  });
  const [payRefMap, setPayRefMap] = useState<Record<number, string>>({});

  const loadData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const vRes = await apiRequest('/api/shuttle/vendors');
        const nextVendors: any[] = vRes.vendors || [];
        setVendors(nextVendors);
        const firstVid = nextVendors[0] ? String(nextVendors[0].id) : '';
        setRateForm((p) => (p.vendor_id ? p : { ...p, vendor_id: firstVid }));
        setPoForm((p) => (p.vendor_id ? p : { ...p, vendor_id: firstVid }));
        setInvForm((p) => (p.vendor_id ? p : { ...p, vendor_id: firstVid }));

        if (mode === 'PO_VENDOR') {
          const [rcRes, poRes] = await Promise.all([
            apiRequest('/api/shuttle/rate-cards'),
            apiRequest(`/api/shuttle/purchase-orders?period_month=${encodeURIComponent(periodMonth)}`),
          ]);
          setRateCards(rcRes.rateCards || []);
          setPurchaseOrders(poRes.purchaseOrders || []);
        } else if (mode === 'BAP_INVOICE') {
          const vParam = selectedVendorId ? `&vendor_id=${encodeURIComponent(selectedVendorId)}` : '';
          const [bapRes, invRes, poRes] = await Promise.all([
            apiRequest(`/api/shuttle/bap?period_month=${encodeURIComponent(periodMonth)}${vParam}`),
            apiRequest(`/api/shuttle/invoices?period_month=${encodeURIComponent(periodMonth)}${vParam}`),
            apiRequest(`/api/shuttle/purchase-orders?period_month=${encodeURIComponent(periodMonth)}`),
          ]);
          setBapData(bapRes);
          setInvoices(invRes.invoices || []);
          setPurchaseOrders(poRes.purchaseOrders || []);
        } else {
          const anRes = await apiRequest(`/api/shuttle/analytics/load-factor?period_month=${encodeURIComponent(periodMonth)}`);
          setAnalytics(anRes);
        }
      } catch (err: any) {
        if (!silent) onNotify('danger', t(err?.message || 'Unable to load Shuttle PO & Invoice data.'));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [mode, periodMonth, selectedVendorId]
  );

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  const openAuthPdf = async (urlPath: string, title: string, filename: string) => {
    try {
      const tok = getStoredToken();
      const sep = urlPath.includes('?') ? '&' : '?';
      const resp = await fetch(`${urlPath}${sep}format=html`, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : {},
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const html = await resp.text();
      openPrintableHtmlDocument(html, {
        title,
        pdfUrl: `${urlPath}${sep}format=pdf`,
        pdfFilename: filename,
      });
    } catch (err: any) {
      onNotify('danger', err?.message || t('Failed to open printable document.'));
    }
  };

  const handleExportInvoicesCsv = async () => {
    try {
      const tok = getStoredToken();
      const resp = await fetch(`/api/shuttle/invoices/export.csv?period_month=${encodeURIComponent(periodMonth)}`, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : {},
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      await saveBlobAsFile(blob, `shuttle_invoices_${periodMonth}.csv`, 'text/csv');
      onNotify('success', t('Invoice CSV exported for Finance.'));
    } catch (err: any) {
      onNotify('danger', err?.message || t('Failed to export Invoice CSV.'));
    }
  };

  const handleCreateVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/shuttle/vendors', {
        method: 'POST',
        body: JSON.stringify(vendorForm),
      });
      setVendorForm({
        name: '',
        legal_name: '',
        npwp: '',
        has_npwp: true,
        pic_name: '',
        pic_phone: '',
        bank_name: '',
        bank_account_no: '',
        contract_number: '',
        contract_end: '',
        default_billing_mode: 'HYBRID',
        default_ppn_mode: 'PPN_11',
        sla_penalty_per_late_idr: 50000,
      });
      onNotify('success', t('PO Bus vendor added.'));
      await loadData(true);
    } catch (err: any) {
      onNotify('danger', err?.message || t('Failed to save vendor.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRateCard = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/shuttle/rate-cards', {
        method: 'POST',
        body: JSON.stringify({
          ...rateForm,
          vendor_id: Number(rateForm.vendor_id),
          corridor_code: rateForm.corridor_code || null,
          base_rate_idr: Math.max(0, Math.round(Number(rateForm.base_rate_idr || 0)) || 0),
          ot_surcharge_idr: Math.max(0, Math.round(Number(rateForm.ot_surcharge_idr || 0)) || 0),
          shift2_surcharge_idr: Math.max(0, Math.round(Number(rateForm.shift2_surcharge_idr || 0)) || 0),
          extra_trip_rate_idr: Math.max(0, Math.round(Number(rateForm.extra_trip_rate_idr || 0)) || 0),
          included_monthly_trips: Math.max(0, Math.round(Number(rateForm.included_monthly_trips || 44)) || 44),
        }),
      });
      onNotify('success', t('Rate card added.'));
      await loadData(true);
    } catch (err: any) {
      onNotify('danger', err?.message || t('Failed to save rate card.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePo = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/shuttle/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          vendor_id: Number(poForm.vendor_id),
          period_month: periodMonth,
          billing_mode: poForm.billing_mode,
          ppn_mode: poForm.ppn_mode,
          working_days: Number(poForm.working_days || 22),
          est_ot_trips_per_bus: Number(poForm.est_ot_trips_per_bus || 0),
          notes: poForm.notes,
        }),
      });
      setPoForm((p) => ({ ...p, notes: '' }));
      onNotify('success', t('Bus Purchase Order issued cleanly.'));
      await loadData(true);
    } catch (err: any) {
      onNotify('danger', err?.message || t('Failed to create Purchase Order.'));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRunBilling = async (runId: number, nextStatus: 'BILLABLE' | 'EXCLUDED') => {
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/runs/${runId}/billing`, {
        method: 'PATCH',
        body: JSON.stringify({ billing_status: nextStatus }),
      });
      await loadData(true);
    } catch (err: any) {
      onNotify('danger', err?.message || t('Failed to update run billing status.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest('/api/shuttle/invoices', {
        method: 'POST',
        body: JSON.stringify({
          vendor_id: Number(invForm.vendor_id),
          po_id: invForm.po_id ? Number(invForm.po_id) : null,
          period_month: periodMonth,
          invoice_number: invForm.invoice_number,
          faktur_pajak_no: invForm.faktur_pajak_no,
          due_date: invForm.due_date || undefined,
          vendor_claimed_trips: invForm.vendor_claimed_trips === '' ? undefined : Number(invForm.vendor_claimed_trips),
          vendor_claimed_amount_idr: invForm.vendor_claimed_amount_idr === '' ? undefined : Number(invForm.vendor_claimed_amount_idr),
          ppn_mode: invForm.ppn_mode,
          notes: invForm.notes,
        }),
      });
      setInvForm((p) => ({
        ...p,
        invoice_number: '',
        faktur_pajak_no: '',
        vendor_claimed_trips: '',
        vendor_claimed_amount_idr: '',
        notes: '',
      }));
      onNotify(
        res.invoice?.match_status === 'MATCHED' ? 'success' : 'info',
        `${t('Invoice recorded & 3-Way Matched')}: ${res.invoice?.match_status || 'VERIFIED'}`
      );
      await loadData(true);
    } catch (err: any) {
      onNotify('danger', err?.message || t('Failed to record vendor invoice.'));
    } finally {
      setBusy(false);
    }
  };

  const handleMarkInvoicePaid = async (invId: number) => {
    setBusy(true);
    try {
      await apiRequest(`/api/shuttle/invoices/${invId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          payment_status: 'PAID',
          payment_reference: payRefMap[invId] || `TRF-${Date.now().toString().slice(-6)}`,
        }),
      });
      onNotify('success', t('Invoice marked as PAID.'));
      await loadData(true);
    } catch (err: any) {
      onNotify('danger', err?.message || t('Failed to update invoice payment.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Shared Period & Vendor Filter Bar */}
      <div className="gf-card-flat" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <label className="type-caption" style={{ fontWeight: 800 }}>
            {t('Billing Period')}:
            <input
              id="shuttle-billing-month-input"
              type="month"
              className="gf-input"
              style={{ width: 'auto', height: '34px', padding: '4px 8px', marginLeft: '6px', display: 'inline-block' }}
              value={periodMonth}
              onChange={(e) => setPeriodMonth(e.target.value || getCurrentWibMonth())}
            />
          </label>
          {mode === 'BAP_INVOICE' && (
            <select
              id="shuttle-billing-vendor-filter"
              className="gf-select"
              style={{ width: 'auto', height: '34px', padding: '4px 10px' }}
              value={selectedVendorId}
              onChange={(e) => setSelectedVendorId(e.target.value)}
            >
              <option value="">{t('All PO Bus Vendors')}</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.code})
                </option>
              ))}
            </select>
          )}
        </div>
        <button type="button" className="gf-btn gf-btn-secondary gf-btn-sm pressable" onClick={() => loadData(false)}>
          <RefreshCw size={14} /> {t('Refresh')}
        </button>
      </div>

      {loading ? (
        <div className="gf-card-flat" style={{ padding: '24px', textAlign: 'center' }}>{t('Loading Shuttle Bus billing data...')}</div>
      ) : mode === 'PO_VENDOR' ? (
        <>
          {/* Purchase Order (PO Sewa Bus) Generator & Live Burn-Rate Tracker */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <h3 className="type-title" style={{ margin: 0, fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <FileText size={16} color="#0072de" />
                <span>{t('Bus Purchase Orders (PO) & Live Burn-Rate')} ({purchaseOrders.length})</span>
              </h3>
              <p className="type-caption" style={{ margin: '2px 0 0' }}>
                {t('Auto-generates monthly/per-trip PO from active vendor buses & rate cards with live quota burn-rate alerts (80% / 100%).')}
              </p>
            </div>

            <form
              onSubmit={handleCreatePo}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: '8px',
                padding: '10px',
                borderRadius: '10px',
                background: 'var(--color-bg-subtle)',
                border: '1px solid var(--color-border)',
              }}
            >
              <select
                id="shuttle-po-vendor-select"
                className="gf-select"
                value={poForm.vendor_id}
                onChange={(e) => setPoForm((p) => ({ ...p, vendor_id: e.target.value }))}
                required
              >
                <option value="">-- {t('Select PO Bus Vendor')} --</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.active_bus_count || 0} bus)
                  </option>
                ))}
              </select>
              <select
                id="shuttle-po-billing-mode"
                className="gf-select"
                value={poForm.billing_mode}
                onChange={(e) => setPoForm((p) => ({ ...p, billing_mode: e.target.value as ShuttleBillingMode }))}
              >
                <option value="HYBRID">{t('Hybrid (Per Trip + Monthly)')}</option>
                <option value="PER_TRIP">{t('Per Trip (Ritase)')}</option>
                <option value="MONTHLY_FIXED">{t('Monthly Fixed Charter')}</option>
              </select>
              <select
                id="shuttle-po-ppn-mode"
                className="gf-select"
                value={poForm.ppn_mode}
                onChange={(e) => setPoForm((p) => ({ ...p, ppn_mode: e.target.value as ShuttlePpnMode }))}
              >
                <option value="PPN_11">{t('PPN 11% (Effective PMK 131)')}</option>
                <option value="EXEMPT_PUBLIC_TRANSPORT">{t('Exempt PPN 0% (Public Transport)')}</option>
                <option value="PPN_12">{t('PPN 12% (UU HPP)')}</option>
              </select>
              <input
                type="number"
                min={1}
                max={31}
                className="gf-input"
                placeholder={t('Working Days')}
                value={poForm.working_days}
                onChange={(e) => setPoForm((p) => ({ ...p, working_days: e.target.value }))}
              />
              <input
                type="number"
                min={0}
                max={60}
                className="gf-input"
                placeholder={t('Est. OT Trips / Bus')}
                value={poForm.est_ot_trips_per_bus}
                onChange={(e) => setPoForm((p) => ({ ...p, est_ot_trips_per_bus: e.target.value }))}
              />
              <button id="shuttle-create-po-btn" type="submit" className="gf-btn gf-btn-primary gf-btn-sm pressable" disabled={busy || !poForm.vendor_id}>
                <Plus size={14} /> {t('Issue Bus PO')}
              </button>
            </form>

            {purchaseOrders.length === 0 ? (
              <EmptyState message={t('No Bus Purchase Orders issued for this month yet.')} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {purchaseOrders.map((po) => {
                  const br = po.burn_rate || {};
                  const pct = Math.min(100, Number(br.burn_rate_pct || 0));
                  const barColor = br.alert_level === 'EXCEEDED_100' ? '#dc2626' : br.alert_level === 'WARNING_80' ? '#d97706' : '#0072de';
                  return (
                    <div
                      key={po.id}
                      style={{
                        padding: '12px',
                        borderRadius: '10px',
                        border: `1.5px solid ${br.alert_level === 'EXCEEDED_100' ? '#fca5a5' : 'var(--color-border)'}`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                        <div>
                          <div style={{ fontWeight: 900, fontSize: '14px', color: '#0072de' }}>
                            {po.po_number} • {po.vendor_name}
                          </div>
                          <div className="type-caption">
                            {po.title} • {t(po.billing_mode)} • {t('Quota')}: {po.total_quota_trips} {t('Trips')}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                          <StatusBadge
                            label={`${br.burn_rate_pct || 0}% ${t('Used')}`}
                            tone={br.alert_level === 'EXCEEDED_100' ? 'red' : br.alert_level === 'WARNING_80' ? 'amber' : 'blue'}
                          />
                          <StatusBadge label={t(po.status)} tone={po.status === 'ISSUED' ? 'blue' : 'neutral'} />
                          <button
                            type="button"
                            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                            onClick={() => openAuthPdf(`/api/shuttle/purchase-orders/${po.id}/pdf`, `PO ${po.po_number}`, `PO_${po.po_number}.pdf`)}
                          >
                            <Printer size={13} /> {t('Print PO PDF')}
                          </button>
                        </div>
                      </div>

                      {/* Burn-rate progress bar */}
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11.5px', fontWeight: 700, marginBottom: '3px' }}>
                          <span>
                            {t('Realized')}: {br.used_trips || 0}/{po.total_quota_trips} {t('Trips')} ({formatIdr(br.used_amount_idr || 0)})
                          </span>
                          <span>
                            {t('PO Ceiling (DPP)')}: <strong>{formatIdr(po.total_amount_idr || 0)}</strong> • {t('Est. Net')}: {formatIdr(po.tax_preview?.netPayableIdr || 0)}
                          </span>
                        </div>
                        <div style={{ height: '7px', background: '#e2e8f0', borderRadius: '9999px', overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', background: barColor }} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Vendor Master & Rate Card Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '12px' }}>
            {/* PO Bus Vendors */}
            <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <h3 className="type-title" style={{ margin: 0, fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Building2 size={16} color="#0072de" />
                <span>{t('PO Bus Vendors & Contracts')} ({vendors.length})</span>
              </h3>
              <form onSubmit={handleCreateVendor} style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '7px' }}>
                  <input type="text" className="gf-input" placeholder={t('PO Bus Name (e.g. Sinar Jaya)')} value={vendorForm.name} onChange={(e) => setVendorForm((p) => ({ ...p, name: e.target.value }))} required />
                  <input type="text" className="gf-input" placeholder={t('NPWP (optional)')} value={vendorForm.npwp} onChange={(e) => setVendorForm((p) => ({ ...p, npwp: e.target.value, has_npwp: Boolean(e.target.value.trim()) }))} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '7px' }}>
                  <input type="text" className="gf-input" placeholder={t('Vendor PIC & Phone')} value={vendorForm.pic_phone} onChange={(e) => setVendorForm((p) => ({ ...p, pic_phone: e.target.value }))} />
                  <input type="date" className="gf-input" title={t('Contract End Date')} value={vendorForm.contract_end} onChange={(e) => setVendorForm((p) => ({ ...p, contract_end: e.target.value }))} />
                </div>
                <button type="submit" className="gf-btn gf-btn-primary gf-btn-sm pressable" disabled={busy}>
                  <Plus size={14} /> {t('Add PO Bus Vendor')}
                </button>
              </form>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {vendors.map((v) => (
                  <div key={v.id} style={{ padding: '9px 10px', borderRadius: '9px', border: '1px solid var(--color-border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                      <strong style={{ fontSize: '13px', color: '#0072de' }}>{v.name} ({v.code})</strong>
                      <StatusBadge
                        label={v.contract_status === 'EXPIRED' ? t('Contract Expired') : v.contract_status === 'EXPIRING_SOON' ? `${t('Exp.')} ${v.contract_days_remaining}d` : `${v.active_bus_count || 0} ${t('Buses')}`}
                        tone={v.contract_status === 'EXPIRED' ? 'red' : v.contract_status === 'EXPIRING_SOON' ? 'amber' : 'blue'}
                      />
                    </div>
                    <div className="type-caption">
                      NPWP: {v.npwp || t('Non-NPWP (PPh 23 4%)')} • {t('Contract')}: {v.contract_number || '-'} ({v.contract_end || '-'})
                    </div>
                    <div className="type-caption">
                      {v.bank_name || '-'} {v.bank_account_no || ''} • {t('SLA Penalty')}: {formatIdr(v.sla_penalty_per_late_idr || 0)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Rate Cards */}
            <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <h3 className="type-title" style={{ margin: 0, fontSize: '15px' }}>{t('Contract Rate Cards (Per Trip & Monthly)')} ({rateCards.length})</h3>
              <form onSubmit={handleCreateRateCard} style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '7px' }}>
                  <select className="gf-select" value={rateForm.vendor_id} onChange={(e) => setRateForm((p) => ({ ...p, vendor_id: e.target.value }))} required>
                    {vendors.map((v) => (
                      <option key={v.id} value={v.id}>{v.name}</option>
                    ))}
                  </select>
                  <select className="gf-select" value={rateForm.corridor_code} onChange={(e) => setRateForm((p) => ({ ...p, corridor_code: e.target.value }))}>
                    <option value="">{t('All Corridors (Default)')}</option>
                    {corridors.filter((c) => c.code !== 'HUB').map((c) => (
                      <option key={c.code} value={c.code}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '7px' }}>
                  <select className="gf-select" value={rateForm.bus_category} onChange={(e) => setRateForm((p) => ({ ...p, bus_category: e.target.value as 'BIG_BUS' | 'MEDIUM_BUS' }))}>
                    <option value="BIG_BUS">BIG BUS (45)</option>
                    <option value="MEDIUM_BUS">MEDIUM BUS (29)</option>
                  </select>
                  <select className="gf-select" value={rateForm.billing_mode} onChange={(e) => setRateForm((p) => ({ ...p, billing_mode: e.target.value as 'PER_TRIP' | 'MONTHLY_FIXED' }))}>
                    <option value="PER_TRIP">{t('Per Trip (Ritase)')}</option>
                    <option value="MONTHLY_FIXED">{t('Monthly Fixed Charter')}</option>
                  </select>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' }}>
                  <input type="number" className="gf-input" placeholder={t('Base Rate IDR')} value={rateForm.base_rate_idr} onChange={(e) => setRateForm((p) => ({ ...p, base_rate_idr: e.target.value }))} required />
                  <input type="number" className="gf-input" placeholder={t('OT 19:00 +IDR')} value={rateForm.ot_surcharge_idr} onChange={(e) => setRateForm((p) => ({ ...p, ot_surcharge_idr: e.target.value }))} />
                  <input type="number" className="gf-input" placeholder={t('Shift 2 +IDR')} value={rateForm.shift2_surcharge_idr} onChange={(e) => setRateForm((p) => ({ ...p, shift2_surcharge_idr: e.target.value }))} />
                </div>
                <button type="submit" className="gf-btn gf-btn-primary gf-btn-sm pressable" disabled={busy}>
                  <Plus size={14} /> {t('Add Rate Card')}
                </button>
              </form>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '340px', overflowY: 'auto' }}>
                {rateCards.map((rc) => (
                  <div key={rc.id} style={{ padding: '8px 10px', borderRadius: '9px', border: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '12.5px' }}>
                        {rc.vendor_name} • {rc.bus_category} • <span style={{ color: '#0072de' }}>{t(rc.billing_mode)}</span>
                      </div>
                      <div className="type-caption">
                        {rc.corridor_code || t('All Corridors')} • {formatIdr(rc.base_rate_idr)} (OT +{formatIdr(rc.ot_surcharge_idr)}, S2 +{formatIdr(rc.shift2_surcharge_idr)})
                      </div>
                    </div>
                    <button
                      type="button"
                      className="gf-btn gf-btn-outline-danger gf-btn-sm pressable"
                      onClick={async () => {
                        await apiRequest(`/api/shuttle/rate-cards/${rc.id}`, { method: 'DELETE' });
                        await loadData(true);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      ) : mode === 'BAP_INVOICE' ? (
        <>
          {/* D1: BAP Trip Proof & GPS Reconciliation */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <h3 className="type-title" style={{ margin: 0, fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <CheckCircle2 size={16} color="#0072de" />
                  <span>{t('BAP Trip Proof & GPS Reconciliation')}</span>
                </h3>
                <p className="type-caption" style={{ margin: '2px 0 0' }}>
                  {t('Auto-verifies completed bus runs against GPS telemetry & SLA arrival times before invoicing.')}
                </p>
              </div>
              <button
                id="shuttle-bap-pdf-btn"
                type="button"
                className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                onClick={() =>
                  openAuthPdf(
                    `/api/shuttle/bap/pdf?period_month=${encodeURIComponent(periodMonth)}${selectedVendorId ? `&vendor_id=${selectedVendorId}` : ''}`,
                    `BAP Ritase (${periodMonth})`,
                    `BAP_Shuttle_${periodMonth}.pdf`
                  )
                }
              >
                <Printer size={14} /> {t('Print BAP PDF')}
              </button>
            </div>

            {bapData?.summary && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
                <div style={{ padding: '8px 10px', borderRadius: '9px', background: '#ebf5ff', border: '1px solid #bfdbfe' }}>
                  <div className="type-caption">{t('Billable Runs')}</div>
                  <div style={{ fontSize: '16px', fontWeight: 900, color: '#005bb5' }}>{bapData.summary.billableRuns} / {bapData.summary.totalRuns}</div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: '9px', background: '#fef3c7', border: '1px solid #fcd34d' }}>
                  <div className="type-caption">{t('SLA Late / No GPS')}</div>
                  <div style={{ fontSize: '16px', fontWeight: 900, color: '#92400e' }}>{bapData.summary.slaLateRuns} / {bapData.summary.noGpsRuns}</div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: '9px', background: '#fee2e2', border: '1px solid #fecaca' }}>
                  <div className="type-caption">{t('SLA Penalty')}</div>
                  <div style={{ fontSize: '15px', fontWeight: 900, color: '#b91c1c' }}>-{formatIdr(bapData.summary.slaPenaltyIdr)}</div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: '9px', background: '#ebf5ff', border: '1px solid #93c5fd' }}>
                  <div className="type-caption">{t('Verified BAP DPP')}</div>
                  <div style={{ fontSize: '15px', fontWeight: 900, color: '#0072de' }}>{formatIdr(bapData.summary.netBeforeTaxIdr)}</div>
                </div>
              </div>
            )}

            {!bapData || (bapData.items || []).length === 0 ? (
              <EmptyState message={t('No published shuttle runs found for this billing period.')} />
            ) : (
              <div className="gf-table-wrap">
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                  <thead>
                    <tr style={{ background: 'var(--color-bg-subtle)', borderBottom: '1px solid var(--color-border)' }}>
                      <th style={{ padding: '6px 8px', textAlign: 'left' }}>{t('Date / Wave')}</th>
                      <th style={{ padding: '6px 8px', textAlign: 'left' }}>{t('BUS NO.')}</th>
                      <th style={{ padding: '6px 8px', textAlign: 'left' }}>{t('BUS ROUTE')}</th>
                      <th style={{ padding: '6px 8px', textAlign: 'center' }}>GPS</th>
                      <th style={{ padding: '6px 8px', textAlign: 'left' }}>{t('Evidence Flag')}</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>{t('Net Amount')}</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>{t('Action')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bapData.items.map((it: any) => (
                      <tr key={it.run_id} style={{ borderBottom: '1px solid var(--color-divider)' }}>
                        <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{it.service_date} {it.departure_time}</td>
                        <td style={{ padding: '6px 8px', fontWeight: 800 }}>
                          {it.bus_code}
                          {it.replacement_plate && <div style={{ fontSize: '10px', color: '#d97706' }}>{t('Sub')}: {it.replacement_plate}</div>}
                        </td>
                        <td style={{ padding: '6px 8px' }}>
                          {it.route_label}
                          <div className="type-caption">{it.vendor_name} • {it.billing_type}</div>
                        </td>
                        <td style={{ padding: '6px 8px', textAlign: 'center', fontWeight: 700 }}>{it.gps_points_count}</td>
                        <td style={{ padding: '6px 8px' }}>
                          <StatusBadge
                            label={it.sla_late_minutes > 0 ? `${t(it.evidence_flag)} (+${it.sla_late_minutes}m)` : t(it.evidence_flag)}
                            tone={it.evidence_flag === 'VALID_BILLABLE' ? 'blue' : it.evidence_flag === 'EXCLUDED' || it.evidence_flag === 'NOT_COMPLETED' ? 'red' : 'amber'}
                          />
                        </td>
                        <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 800 }}>{formatIdr(it.net_amount_idr)}</td>
                        <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                          <button
                            type="button"
                            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                            disabled={busy}
                            onClick={() => handleToggleRunBilling(it.run_id, it.billable ? 'EXCLUDED' : 'BILLABLE')}
                          >
                            {it.billable ? t('Exclude') : t('Mark Billable')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* D2: Vendor Invoice 3-Way Match & Indonesian Tax */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <h3 className="type-title" style={{ margin: 0, fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Receipt size={16} color="#0072de" />
                  <span>{t('Vendor Invoices & 3-Way Matching (PO <-> BAP <-> Invoice)')}</span>
                </h3>
                <p className="type-caption" style={{ margin: '2px 0 0' }}>
                  {t('Auto-calculates Indonesian PPN (0% / 11% PMK 131 / 12%) & PPh 23 (2% NPWP / 4% Non-NPWP) and flags billing discrepancies.')}
                </p>
              </div>
              <button id="shuttle-export-invoices-csv-btn" type="button" className="gf-btn gf-btn-secondary gf-btn-sm pressable" onClick={handleExportInvoicesCsv}>
                <FileSpreadsheet size={14} /> {t('Export Finance CSV')}
              </button>
            </div>

            <form
              onSubmit={handleCreateInvoice}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: '8px',
                padding: '10px',
                borderRadius: '10px',
                background: 'var(--color-bg-subtle)',
                border: '1px solid var(--color-border)',
              }}
            >
              <select className="gf-select" value={invForm.vendor_id} onChange={(e) => setInvForm((p) => ({ ...p, vendor_id: e.target.value }))} required>
                <option value="">-- {t('Vendor')} --</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
              </select>
              <select className="gf-select" value={invForm.po_id} onChange={(e) => setInvForm((p) => ({ ...p, po_id: e.target.value }))}>
                <option value="">{t('Auto-link PO')}</option>
                {purchaseOrders.map((po) => (
                  <option key={po.id} value={po.id}>{po.po_number}</option>
                ))}
              </select>
              <input id="shuttle-invoice-number-input" type="text" className="gf-input" placeholder={t('Vendor Invoice No.')} value={invForm.invoice_number} onChange={(e) => setInvForm((p) => ({ ...p, invoice_number: e.target.value }))} required />
              <input type="text" className="gf-input" placeholder={t('Faktur Pajak No.')} value={invForm.faktur_pajak_no} onChange={(e) => setInvForm((p) => ({ ...p, faktur_pajak_no: e.target.value }))} />
              <input type="number" className="gf-input" placeholder={t('Claimed Trips (blank = BAP)')} value={invForm.vendor_claimed_trips} onChange={(e) => setInvForm((p) => ({ ...p, vendor_claimed_trips: e.target.value }))} />
              <input type="number" className="gf-input" placeholder={t('Claimed Amount IDR (blank = BAP)')} value={invForm.vendor_claimed_amount_idr} onChange={(e) => setInvForm((p) => ({ ...p, vendor_claimed_amount_idr: e.target.value }))} />
              <select className="gf-select" value={invForm.ppn_mode} onChange={(e) => setInvForm((p) => ({ ...p, ppn_mode: e.target.value as ShuttlePpnMode }))}>
                <option value="PPN_11">{t('PPN 11% (Effective PMK 131)')}</option>
                <option value="EXEMPT_PUBLIC_TRANSPORT">{t('Exempt PPN 0% (Public Transport)')}</option>
                <option value="PPN_12">{t('PPN 12% (UU HPP)')}</option>
              </select>
              <input type="date" className="gf-input" title={t('Due Date')} value={invForm.due_date} onChange={(e) => setInvForm((p) => ({ ...p, due_date: e.target.value }))} />
              <button id="shuttle-create-invoice-btn" type="submit" className="gf-btn gf-btn-primary gf-btn-sm pressable" disabled={busy || !invForm.vendor_id}>
                <Plus size={14} /> {t('Verify & Record Invoice')}
              </button>
            </form>

            {invoices.length === 0 ? (
              <EmptyState message={t('No vendor invoices recorded for this period yet.')} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {invoices.map((inv) => (
                  <div
                    key={inv.id}
                    style={{
                      padding: '12px',
                      borderRadius: '10px',
                      border: `1.5px solid ${inv.match_status === 'MATCHED' ? '#93c5fd' : '#fca5a5'}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '7px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                      <div>
                        <div style={{ fontWeight: 900, fontSize: '14px', color: '#0072de' }}>
                          {inv.invoice_number} • {inv.vendor_name}
                        </div>
                        <div className="type-caption">
                          PO: {inv.po_number || '-'} • {t('Due')}: {inv.due_date} {inv.is_overdue ? `(${t('OVERDUE')})` : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <StatusBadge
                          label={t(inv.match_status)}
                          tone={inv.match_status === 'MATCHED' ? 'blue' : inv.match_status === 'OVER_PO' ? 'red' : 'amber'}
                        />
                        <StatusBadge
                          label={t(inv.payment_status)}
                          tone={inv.payment_status === 'PAID' ? 'blue' : inv.payment_status === 'DISPUTED' ? 'red' : 'neutral'}
                        />
                        <button
                          type="button"
                          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                          onClick={() => openAuthPdf(`/api/shuttle/invoices/${inv.id}/pdf`, `Invoice ${inv.invoice_number}`, `Invoice_${inv.invoice_number}.pdf`)}
                        >
                          <Printer size={13} /> {t('Verification PDF')}
                        </button>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '6px', fontSize: '12px' }}>
                      <div>
                        <strong>{t('3-Way Match')}:</strong> {t('Claimed')} {inv.vendor_claimed_trips} vs {t('System BAP')} {inv.system_verified_trips}
                        {inv.discrepancy_trips !== 0 && (
                          <div style={{ color: '#dc2626', fontWeight: 800 }}>
                            {t('Discrepancy')}: {inv.discrepancy_trips} {t('Trips')} ({formatIdr(inv.discrepancy_amount_idr)})
                          </div>
                        )}
                      </div>
                      <div>
                        <strong>DPP:</strong> {formatIdr(inv.dpp_amount_idr)} • <strong>PPN ({inv.ppn_rate}%):</strong> +{formatIdr(inv.ppn_amount_idr)}
                        <div><strong>PPh 23 ({inv.pph23_rate}%):</strong> -{formatIdr(inv.pph23_amount_idr)}</div>
                      </div>
                      <div>
                        <div className="type-caption">{t('Net Payable')}</div>
                        <div style={{ fontSize: '15px', fontWeight: 900, color: '#005bb5' }}>{formatIdr(inv.net_payable_idr)}</div>
                      </div>
                    </div>

                    {inv.payment_status !== 'PAID' && (
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <input
                          type="text"
                          className="gf-input"
                          style={{ maxWidth: '220px', height: '32px', padding: '4px 8px', fontSize: '12px' }}
                          placeholder={t('Payment / Transfer Ref')}
                          value={payRefMap[inv.id] || ''}
                          onChange={(e) => setPayRefMap((m) => ({ ...m, [inv.id]: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="gf-btn gf-btn-primary gf-btn-sm pressable"
                          disabled={busy}
                          onClick={() => handleMarkInvoicePaid(inv.id)}
                        >
                          <CheckCircle2 size={13} /> {t('Mark Paid')}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : (
        /* B4: Load Factor, No-Show, SLA & Downsize Recommendation Analytics */
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {analytics?.summary && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px', alignItems: 'stretch' }}>
              <div className="gf-card-flat" style={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div className="type-caption">{t('Avg Load Factor')}</div>
                <div style={{ fontSize: '20px', fontWeight: 900, color: '#0072de' }}>{analytics.summary.overallLoadFactorPct}%</div>
              </div>
              <div className="gf-card-flat" style={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div className="type-caption">{t('No-Show Rate')}</div>
                <div style={{ fontSize: '20px', fontWeight: 900, color: analytics.summary.noShowRatePct > 15 ? '#dc2626' : 'var(--color-text-primary)' }}>
                  {analytics.summary.noShowRatePct}%
                </div>
              </div>
              <div className="gf-card-flat" style={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div className="type-caption">{t('On-Time SLA')}</div>
                <div style={{ fontSize: '20px', fontWeight: 900, color: '#0072de' }}>{analytics.summary.onTimeSlaPct}%</div>
              </div>
              <div className="gf-card-flat" style={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div className="type-caption">{t('Waitlisted Pax')}</div>
                <div style={{ fontSize: '20px', fontWeight: 900, color: (analytics.summary.totalWaitlisted || 0) > 0 ? '#d97706' : 'var(--color-text-primary)' }}>
                  {analytics.summary.totalWaitlisted || 0}
                </div>
              </div>
              <div className="gf-card-flat" style={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div className="type-caption">{t('Est. Monthly Cost')}</div>
                <div style={{ fontSize: '16px', fontWeight: 900, color: 'var(--color-text-primary)' }}>{formatIdr(analytics.summary.totalEstimatedCostIdr)}</div>
              </div>
              <div className="gf-card-flat" style={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', background: 'rgba(0, 114, 222, 0.08)', border: '1px solid rgba(0, 114, 222, 0.35)' }}>
                <div className="type-caption">{t('Downsize Savings Potential')}</div>
                <div style={{ fontSize: '16px', fontWeight: 900, color: '#0072de' }}>{formatIdr(analytics.summary.potentialMonthlySavingsIdr)}/mo</div>
              </div>
            </div>
          )}

          {/* Downsize Recommendations */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <h3 className="type-title" style={{ margin: 0, fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <AlertTriangle size={16} color="#d97706" />
              <span>{t('Bus Downsize Recommendations (BIG -> MEDIUM Bus)')}</span>
            </h3>
            {!analytics || (analytics.downsizeRecommendations || []).length === 0 ? (
              <EmptyState message={t('All Big Bus routes have healthy utilization or need at least 2 published runs to evaluate.')} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                {analytics.downsizeRecommendations.map((rec: any, idx: number) => (
                  <div
                    key={idx}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      background: '#fef3c7',
                      border: '1px solid #fcd34d',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '8px',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 900, fontSize: '13.5px', color: '#92400e' }}>
                        {rec.busCode} • {rec.routeLabel} ({rec.avgPassengers}/{rec.currentCapacity} pax — {rec.loadFactorPct}%)
                      </div>
                      <div style={{ fontSize: '12px', color: '#78350f' }}>
                        {t('Switch from BIG_BUS (45) to MEDIUM_BUS (29) to optimize PO budget.')}
                      </div>
                    </div>
                    <StatusBadge label={`${t('Save')} ~${formatIdr(rec.estMonthlySavingsIdr)}/mo`} tone="blue" />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Per-Route Load Factor Table */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <h3 className="type-title" style={{ margin: 0, fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <BarChart3 size={16} color="#0072de" />
              <span>{t('Per-Route Seat Utilization')}</span>
            </h3>
            {!analytics || (analytics.routes || []).length === 0 ? (
              <EmptyState message={t('No published runs recorded in this period yet.')} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {analytics.routes.map((rt: any, idx: number) => (
                  <div key={idx} style={{ padding: '9px 10px', borderRadius: '9px', border: '1px solid var(--color-border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px', fontWeight: 800, marginBottom: '4px' }}>
                      <span>{rt.busCode} ({rt.busCategory}) • {rt.routeLabel}</span>
                      <span>
                        {rt.avgPassengers}/{rt.seatCapacity} pax ({rt.loadFactorPct}%) • {rt.runCount} {t('Trips')}
                      </span>
                    </div>
                    <div style={{ height: '7px', background: '#e2e8f0', borderRadius: '9999px', overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${Math.min(100, rt.loadFactorPct)}%`,
                          height: '100%',
                          background: rt.loadFactorPct < 45 ? '#d97706' : '#0072de',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Repeat No-Show Employees & Departments Reliability Insights */}
          <div className="gf-card-flat" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <h3 className="type-title" style={{ margin: 0, fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <AlertTriangle size={16} color="#dc2626" />
              <span>{t('Repeat No-Show Reliability Report')}</span>
            </h3>
            {!analytics || (analytics.topNoShowPassengers || []).length === 0 ? (
              <EmptyState message={t('No passenger no-shows recorded in this period.')} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {analytics.topNoShowPassengers.map((p: any) => (
                  <div
                    key={p.user_id}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '9px',
                      border: '1px solid rgba(220, 38, 38, 0.35)',
                      background: 'rgba(220, 38, 38, 0.06)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '13px', color: 'var(--color-text-primary)' }}>
                        {p.employee_name} <span style={{ fontWeight: 600, color: 'var(--color-text-secondary)' }}>({p.department_name})</span>
                      </div>
                      <div className="type-caption">
                        {t('Booked')}: {p.booked_count} • {t('Boarded')}: {p.boarded_count} • {t('No-Show')}: {p.no_show_count}
                      </div>
                    </div>
                    <StatusBadge label={`${p.no_show_count} ${t('No-Show')} (${p.no_show_rate_pct}%)`} tone="red" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
