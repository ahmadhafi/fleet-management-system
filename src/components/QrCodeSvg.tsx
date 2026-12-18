import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Printer, X } from 'lucide-react';
import { generateQrMatrix } from '../utils/qrCode';
import { useAppLanguage } from '../utils/i18n';

export function buildQrSvgMarkup(value: string, size = 320): string {
  const matrix = generateQrMatrix(value);
  const n = matrix.length;
  const quiet = 2;
  const viewBoxSize = n + quiet * 2;
  const rects: string[] = [`<rect x="0" y="0" width="${viewBoxSize}" height="${viewBoxSize}" fill="#ffffff"/>`];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1" fill="#0f172a"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" style="display:block;background:#ffffff;border-radius:12px;border:2px solid #cbd5e1;">${rects.join('')}</svg>`;
}

export function buildPrintableRouteQrHtml(input: {
  routeQrCode: string;
  routeCode: string;
  routeName: string;
  busCode?: string | null;
  corridorName?: string | null;
  stopNames?: string[];
}): string {
  const esc = (s: unknown) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const svg = buildQrSvgMarkup(input.routeQrCode, 340);
  const stopsText = Array.isArray(input.stopNames) && input.stopNames.length > 0 ? input.stopNames.join('  •  ') : '';

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>GalaxyFleet Route Boarding QR - ${esc(input.routeName)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px; font-family: 'Segoe UI', Arial, sans-serif; background: #f8fafc; color: #0f172a; display: flex; justify-content: center; }
    .poster { width: 100%; max-width: 560px; background: #ffffff; border: 3px solid #0072de; border-radius: 18px; overflow: hidden; box-shadow: 0 12px 32px rgba(15,23,42,0.1); }
    .header { background: linear-gradient(135deg, #0072de 0%, #005bb5 100%); color: #ffffff; padding: 22px 24px; text-align: center; }
    .brand { font-size: 13px; letter-spacing: 0.14em; font-weight: 800; opacity: 0.92; text-transform: uppercase; }
    .title { font-size: 24px; font-weight: 900; margin: 6px 0 2px; }
    .sub { font-size: 13px; opacity: 0.92; font-weight: 600; }
    .body { padding: 26px 24px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 14px; }
    .qr-wrap { padding: 14px; background: #ffffff; border: 2px dashed #93c5fd; border-radius: 16px; display: inline-block; }
    .code-pill { background: #ebf5ff; color: #005bb5; border: 1.5px solid #93c5fd; border-radius: 10px; padding: 8px 16px; font-family: monospace; font-size: 18px; font-weight: 900; letter-spacing: 0.04em; }
    .instructions { font-size: 14px; color: #334155; line-height: 1.5; max-width: 440px; }
    .stops { width: 100%; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 14px; font-size: 12px; color: #475569; line-height: 1.5; }
    .footer { background: #f1f5f9; padding: 10px 16px; text-align: center; font-size: 11px; color: #64748b; font-weight: 700; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .poster { box-shadow: none; max-width: 100%; }
    }
  </style>
</head>
<body>
  <div class="poster">
    <div class="header">
      <div class="brand">GALAXYFLEET • SEIN-P SHUTTLE BUS</div>
      <div class="title">${esc(input.routeName)}</div>
      <div class="sub">FIXED ROUTE BOARDING QR${input.busCode ? ` • BUS ${esc(input.busCode)}` : ''}${input.corridorName ? ` • ${esc(input.corridorName)}` : ''}</div>
    </div>
    <div class="body">
      <div class="qr-wrap">${svg}</div>
      <div class="code-pill">${esc(input.routeQrCode)}</div>
      <div class="instructions">
        <strong>Penumpang / Passengers:</strong><br/>
        Buka aplikasi <strong>GalaxyFleet</strong> &rarr; menu <strong>Shuttle Bus</strong> &rarr; tekan <strong>Scan QR Rute Bus</strong> saat naik bus.<br/>
        <em>Open GalaxyFleet &rarr; Shuttle Bus &rarr; tap Scan Bus Route QR when boarding.</em>
      </div>
      ${stopsText ? `<div class="stops"><strong>Titik Utama / Main-Road Stops:</strong><br/>${esc(stopsText)}</div>` : ''}
    </div>
    <div class="footer">FIXED PERMANENT QR FOR ROUTE ${esc(input.routeCode)} • PRINT &amp; DISPLAY AT BUS DOOR</div>
  </div>
</body>
</html>`;
}

interface QrCodeSvgProps {
  value: string;
  size?: number;
  label?: string;
  expandable?: boolean;
  modalTitle?: string;
  modalSubtitle?: string;
  onPrint?: () => void;
}

export const QrCodeSvg: React.FC<QrCodeSvgProps> = ({
  value,
  size = 96,
  label,
  expandable = true,
  modalTitle,
  modalSubtitle,
  onPrint,
}) => {
  const { t } = useAppLanguage();
  const [expanded, setExpanded] = useState(false);
  const matrix = useMemo(() => generateQrMatrix(value), [value]);
  const n = matrix.length;
  const quiet = 2;
  const viewBoxSize = n + quiet * 2;

  const renderSvg = (px: number) => (
    <svg
      width={px}
      height={px}
      viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
      role="img"
      aria-label={label || `QR Code ${value}`}
      style={{
        display: 'block',
        background: '#ffffff',
        borderRadius: '8px',
        border: '1px solid #cbd5e1',
        flexShrink: 0,
      }}
    >
      <rect x={0} y={0} width={viewBoxSize} height={viewBoxSize} fill="#ffffff" />
      {matrix.map((row, r) =>
        row.map((dark, c) =>
          dark ? (
            <rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width={1} height={1} fill="#0f172a" />
          ) : null
        )
      )}
    </svg>
  );

  if (!expandable) {
    return renderSvg(size);
  }

  const modalNode =
    expanded && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            onClick={() => setExpanded(false)}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 99999,
              background: 'rgba(15, 23, 42, 0.82)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '16px',
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: '380px',
                background: '#ffffff',
                color: '#0f172a',
                borderRadius: '16px',
                padding: '20px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '12px',
                boxShadow: '0 20px 50px rgba(0,0,0,0.4)',
              }}
            >
              <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 900, fontSize: '15px', color: '#0072de' }}>
                    {modalTitle || label || 'QR Code'}
                  </div>
                  {modalSubtitle && (
                    <div style={{ fontSize: '12px', color: '#475569', fontWeight: 600 }}>{modalSubtitle}</div>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={t('Close')}
                  onClick={() => setExpanded(false)}
                  style={{
                    border: '1px solid #cbd5e1',
                    background: '#f8fafc',
                    color: '#0f172a',
                    borderRadius: '8px',
                    width: '32px',
                    height: '32px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <X size={16} />
                </button>
              </div>

              <div style={{ padding: '10px', background: '#ffffff', borderRadius: '12px', border: '2px solid #0072de' }}>
                {renderSvg(260)}
              </div>

              <div
                style={{
                  fontFamily: 'monospace',
                  fontWeight: 900,
                  fontSize: '15px',
                  color: '#005bb5',
                  background: '#ebf5ff',
                  border: '1px solid #93c5fd',
                  borderRadius: '8px',
                  padding: '6px 12px',
                  textAlign: 'center',
                  wordBreak: 'break-all',
                }}
              >
                {value}
              </div>

              <div style={{ display: 'flex', gap: '8px', width: '100%', justifyContent: 'center', flexWrap: 'wrap' }}>
                {onPrint && (
                  <button
                    type="button"
                    className="gf-btn gf-btn-primary gf-btn-sm pressable"
                    onClick={() => {
                      onPrint();
                    }}
                  >
                    <Printer size={14} /> {t('Print Route QR')}
                  </button>
                )}
                <button
                  type="button"
                  className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                  onClick={() => setExpanded(false)}
                >
                  {t('Close')}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        title={t('Tap to expand QR')}
        aria-label={label ? `${t('Tap to expand QR')}: ${label}` : `${t('Tap to expand QR')}: ${value}`}
        style={{
          position: 'relative',
          padding: 0,
          border: 'none',
          background: 'transparent',
          cursor: 'pointer',
          display: 'inline-flex',
          flexShrink: 0,
          borderRadius: '8px',
        }}
      >
        {renderSvg(size)}
        <span
          style={{
            position: 'absolute',
            right: '4px',
            bottom: '4px',
            width: '18px',
            height: '18px',
            borderRadius: '5px',
            background: 'rgba(15, 23, 42, 0.78)',
            color: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Maximize2 size={10} />
        </span>
      </button>
      {modalNode}
    </>
  );
};
