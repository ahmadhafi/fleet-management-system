import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Printer, FileDown, X } from 'lucide-react';
import { getStoredToken } from '../api';
import { useAppLanguage } from '../utils/i18n';

/**
 * Unified in-app report preview (Executive Report, Parking & Toll A4 Struk, etc.).
 *
 * Why: window.open() + document.write() is blocked by popup blockers, does nothing useful
 * inside the Android WebView (window.print() is a no-op there), and window.close() fails for
 * tabs not opened by script. Rendering the report in an in-app iframe with real React buttons
 * keeps Print / Download PDF / Close clickable everywhere, including when the report is empty.
 */

export interface ReportPreviewRequest {
  html: string;
  title?: string;
  /** Same-origin API URL returning application/pdf (e.g. /api/reports/receipts-pdf?...&format=pdf). */
  pdfUrl?: string;
  pdfFilename?: string;
}

const OPEN_EVENT = 'gf:open-report-preview';
const A4_SCREEN_WIDTH = 820;

export function openReportPreview(req: ReportPreviewRequest): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ReportPreviewRequest>(OPEN_EVENT, { detail: req }));
}

/** Hide the standalone page's own toolbar inside the preview; the modal provides the controls. */
export function prepareReportHtmlForPreview(html: string): string {
  const raw = String(html || '').trim() || '<!DOCTYPE html><html><head><title>Report</title></head><body></body></html>';
  const style =
    '<style id="gf-preview-overrides">.no-print,.toolbar,.gf-report-toolbar{display:none!important}html,body{overflow-x:hidden}</style>';
  if (/<\/head>/i.test(raw)) return raw.replace(/<\/head>/i, `${style}</head>`);
  return `${style}${raw}`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read PDF'));
    reader.readAsDataURL(blob);
  });
}


/**
 * Save a downloaded Blob. Inside the Android APK, blob: URLs cannot be handled by the WebView
 * DownloadListener, so the native bridge writes the file into Downloads instead.
 */
export async function saveBlobAsFile(blob: Blob, filename: string, mime?: string): Promise<'native' | 'browser'> {
  const nb = (window as any).GalaxyFleetNative;
  if (nb && typeof nb.saveBase64File === 'function') {
    const b64 = await blobToBase64(blob);
    const ok = nb.saveBase64File(b64, filename, mime || blob.type || 'application/octet-stream');
    if (ok === false) throw new Error('save failed');
    return 'native';
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  return 'browser';
}

export const ReportPreviewHost: React.FC = () => {
  const { t } = useAppLanguage();
  const [req, setReq] = useState<ReportPreviewRequest | null>(null);
  const [notice, setNotice] = useState<string>('');
  const [downloading, setDownloading] = useState(false);
  const [contentHeight, setContentHeight] = useState<number>(1123);
  const [containerWidth, setContainerWidth] = useState<number>(A4_SCREEN_WIDTH);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const preparedHtml = req ? prepareReportHtmlForPreview(req.html) : '';
  const title = req?.title ? t(req.title) : 'GalaxyFleet Report';

  const close = useCallback(() => {
    setReq(null);
    setNotice('');
    setDownloading(false);
  }, []);

  const print = useCallback(() => {
    setNotice('');
    const nb = (window as any).GalaxyFleetNative;
    if (nb && typeof nb.printHtml === 'function') {
      try {
        nb.printHtml(preparedHtml, title);
        return;
      } catch {
        // fall through to iframe printing
      }
    }
    if (nb && typeof nb.printHtml !== 'function') {
      setNotice(t('This Android app version does not support direct printing yet. Use "Download PDF" or update to the latest version.'));
    }
    try {
      const w = iframeRef.current?.contentWindow;
      if (w) {
        w.focus();
        w.print();
        return;
      }
    } catch {
      // ignore and use top-level print as last resort
    }
    try {
      window.print();
    } catch {
      setNotice(t('Print dialog is unavailable on this device. Please use "Download PDF".'));
    }
  }, [preparedHtml, title, t]);

  const download = useCallback(async () => {
    if (!req?.pdfUrl) return;
    setNotice('');
    setDownloading(true);
    try {
      const token = getStoredToken();
      const resp = await fetch(req.pdfUrl, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const filename = req.pdfFilename || 'GalaxyFleet_Report.pdf';
      const mode = await saveBlobAsFile(blob, filename, 'application/pdf');
      if (mode === 'native') setNotice(t(`PDF tersimpan di folder Download: ${filename}`));
    } catch {
      setNotice(t('Failed to download PDF. Please check your connection and try again.'));
    } finally {
      setDownloading(false);
    }
  }, [req, t]);

  // Open requests from anywhere in the app.
  useEffect(() => {
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<ReportPreviewRequest>).detail;
      if (!detail) return;
      setNotice('');
      setContentHeight(1123);
      setReq({ ...detail, html: String(detail.html || '') });
    };
    window.addEventListener(OPEN_EVENT, onOpen as EventListener);
    return () => window.removeEventListener(OPEN_EVENT, onOpen as EventListener);
  }, []);

  // Toolbar buttons inside the report page (if visible) talk to us via postMessage.
  useEffect(() => {
    if (!req) return;
    const onMessage = (ev: MessageEvent) => {
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      const type = (ev.data && (ev.data as any).type) || '';
      if (type === 'gf:report-close') close();
      if (type === 'gf:report-print') print();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') close();
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [req, close, print]);

  useLayoutEffect(() => {
    if (!req) return;
    const measure = () => {
      if (containerRef.current) setContainerWidth(containerRef.current.clientWidth);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [req]);

  if (!req) return null;

  const scale = Math.min(1, Math.max(0.3, (containerWidth - 16) / A4_SCREEN_WIDTH));

  const onIframeLoad = () => {
    try {
      const doc = iframeRef.current?.contentDocument;
      const h = doc ? Math.max(doc.documentElement.scrollHeight, doc.body ? doc.body.scrollHeight : 0) : 0;
      if (h > 0) setContentHeight(h + 8);
    } catch {
      // keep default A4 height
    }
  };

  const btnBase: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 40,
    padding: '8px 14px',
    borderRadius: 10,
    fontSize: 13,
    fontWeight: 800,
    cursor: 'pointer',
    border: 'none',
    touchAction: 'manipulation',
  };

  return (
    <div
      id="gf-report-preview"
      className="gf-no-print"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2147483000,
        background: 'rgba(15, 23, 42, 0.72)',
        display: 'flex',
        flexDirection: 'column',
        pointerEvents: 'auto',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          padding: 'calc(env(safe-area-inset-top, 0px) + 10px) 12px 10px 12px',
          background: '#0f172a',
          color: '#fff',
          boxShadow: '0 2px 10px rgba(0,0,0,0.3)',
        }}
      >
        <div style={{ flex: '1 1 160px', minWidth: 0, fontWeight: 800, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {title}
        </div>
        <button id="btn-report-preview-print" type="button" onClick={print} style={{ ...btnBase, background: '#0072de', color: '#fff' }}>
          <Printer size={16} /> Print / Save PDF
        </button>
        {req.pdfUrl && (
          <button
            id="btn-report-preview-download"
            type="button"
            onClick={download}
            disabled={downloading}
            style={{ ...btnBase, background: '#e2e8f0', color: '#0f172a', opacity: downloading ? 0.7 : 1 }}
          >
            <FileDown size={16} /> {downloading ? 'Downloading...' : 'Download PDF'}
          </button>
        )}
        <button
          id="btn-report-preview-close"
          type="button"
          onClick={close}
          aria-label="Close report"
          style={{ ...btnBase, background: '#334155', color: '#fff' }}
        >
          <X size={16} /> Close
        </button>
      </div>
      {notice && (
        <div role="status" style={{ background: '#fffbeb', color: '#92400e', fontSize: 12.5, fontWeight: 700, padding: '8px 12px', borderBottom: '1px solid #fde68a' }}>
          {notice}
        </div>
      )}
      <div
        ref={containerRef}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
        style={{ flex: 1, overflow: 'auto', WebkitOverflowScrolling: 'touch', padding: '12px 8px 24px 8px' }}
      >
        <div style={{ width: A4_SCREEN_WIDTH * scale, height: contentHeight * scale, margin: '0 auto', overflow: 'hidden', borderRadius: 6, background: '#fff' }}>
          <iframe
            ref={iframeRef}
            title={title}
            srcDoc={preparedHtml}
            onLoad={onIframeLoad}
            style={{
              width: A4_SCREEN_WIDTH,
              height: contentHeight,
              border: 0,
              background: '#fff',
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
              display: 'block',
            }}
          />
        </div>
      </div>
    </div>
  );
};
