/**
 * Minimal, dependency-free PDF writer used for downloadable report PDFs.
 * Produces a structurally valid PDF 1.4 (correct xref offsets and stream lengths),
 * A4 portrait, Helvetica / Helvetica-Bold, with automatic line wrapping and paging.
 * Works for empty reports too (always emits at least one page).
 */

export interface PdfLine {
  text: string;
  size?: number;
  bold?: boolean;
  gapBefore?: number;
  color?: [number, number, number];
}

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN_X = 42;
const TOP_Y = 800;
const BOTTOM_Y = 48;

const toLatin1Safe = (raw: string): string =>
  String(raw ?? '')
    .replace(/[\u2022\u00b7]/g, '-')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/g, '');

const escapePdfText = (s: string): string => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

function wrapLine(text: string, size: number): string[] {
  const maxChars = Math.max(20, Math.floor((PAGE_W - MARGIN_X * 2) / (size * 0.5)));
  if (text.length <= maxChars) return [text];
  const words = text.split(/\s+/);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if ((cur + ' ' + w).length <= maxChars) {
      cur += ' ' + w;
    } else {
      out.push(cur);
      cur = w;
    }
    while (cur.length > maxChars) {
      out.push(cur.slice(0, maxChars));
      cur = cur.slice(maxChars);
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}

export function buildSimplePdf(lines: PdfLine[], footer?: string): Buffer {
  const pages: string[][] = [[]];
  let y = TOP_Y;

  const pushText = (text: string, size: number, bold: boolean, color?: [number, number, number]) => {
    const lh = size * 1.38;
    if (y - lh < BOTTOM_Y) {
      pages.push([]);
      y = TOP_Y;
    }
    y -= lh;
    const [r, g, b] = color || [0.06, 0.09, 0.16];
    pages[pages.length - 1].push(
      `BT /${bold ? 'F1' : 'F2'} ${size} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${MARGIN_X} ${y.toFixed(2)} Td (${escapePdfText(text)}) Tj ET`
    );
  };

  for (const line of lines) {
    const size = line.size || 9.5;
    if (line.gapBefore) {
      y -= line.gapBefore;
      if (y < BOTTOM_Y) {
        pages.push([]);
        y = TOP_Y;
      }
    }
    for (const part of wrapLine(toLatin1Safe(line.text), size)) {
      pushText(part, size, !!line.bold, line.color);
    }
  }

  const footerText = escapePdfText(toLatin1Safe(footer || 'GalaxyFleet - Generated report'));
  const pageCount = pages.length;

  // Object layout: 1 Catalog, 2 Pages, 3 F1, 4 F2, then per page: [page, content]
  const objects: string[] = [];
  const kids: string[] = [];
  for (let i = 0; i < pageCount; i++) kids.push(`${5 + i * 2} 0 R`);
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  pages.forEach((ops, i) => {
    const pageNo = `BT /F2 8 Tf 0.4 0.45 0.55 rg ${MARGIN_X} 26 Td (${footerText}  |  Page ${i + 1} of ${pageCount}) Tj ET`;
    const stream = [...ops, pageNo].join('\n');
    const contentObjNum = 6 + i * 2;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentObjNum} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`
    );
    objects.push(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  });

  let body = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((obj, idx) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${idx + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/**
 * Toolbar wiring script for standalone HTML report pages.
 * Uses addEventListener (no inline handlers), prefers the Android native print bridge,
 * and makes Close work in every context: in-app iframe preview, script-opened tab, or same tab.
 */
export const REPORT_PAGE_TOOLBAR_SCRIPT = `<script>
(function () {
  function nativeBridge() { try { return window.GalaxyFleetNative || (window.parent && window.parent.GalaxyFleetNative) || null; } catch (e) { return null; } }
  function inFrame() { try { return window.parent && window.parent !== window; } catch (e) { return true; } }
  function printReport() {
    if (inFrame()) { try { window.parent.postMessage({ type: 'gf:report-print' }, '*'); return; } catch (e) {} }
    var nb = nativeBridge();
    if (nb && typeof nb.printHtml === 'function') {
      try { nb.printHtml('<!DOCTYPE html>' + document.documentElement.outerHTML, document.title || 'GalaxyFleet Report'); return; } catch (e) {}
    }
    try { window.focus(); window.print(); } catch (e) {}
  }
  function closeReport() {
    if (inFrame()) { try { window.parent.postMessage({ type: 'gf:report-close' }, '*'); return; } catch (e) {} }
    try { window.close(); } catch (e) {}
    setTimeout(function () {
      if (window.closed) return;
      if (window.history.length > 1) { window.history.back(); } else { window.location.href = '/'; }
    }, 200);
  }
  function wire() {
    var p = document.querySelectorAll('[data-gf-action="print"]');
    for (var i = 0; i < p.length; i++) p[i].addEventListener('click', function (ev) { ev.preventDefault(); printReport(); });
    var c = document.querySelectorAll('[data-gf-action="close"]');
    for (var j = 0; j < c.length; j++) c[j].addEventListener('click', function (ev) { ev.preventDefault(); closeReport(); });
    document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') closeReport(); });
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', wire); } else { wire(); }
})();
</script>`;
