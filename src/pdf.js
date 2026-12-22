/* Maakt een eenvoudige PDF (A4) met de dividenden van aandelen in één jaar.
   Alles gebeurt op het toestel zelf, zonder externe dienst of bibliotheek. */

// tekenbreedtes van Helvetica (duizendsten van de lettergrootte), tekens 32 t/m 126
const W = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const width = (s, size) => Array.from(s).reduce((a, c) => a + (W[c.charCodeAt(0) - 32] || 556), 0) * size / 1000;

const SPECIAL = { '€': 0x80, '–': 0x96, '—': 0x97, '’': 0x92, '‘': 0x91, '“': 0x93, '”': 0x94, '…': 0x85 };
function bytes(s) {
  return Array.from(String(s)).map(c => {
    if (SPECIAL[c]) return String.fromCharCode(SPECIAL[c]);
    if (c.charCodeAt(0) < 256) return c;
    const plain = c.normalize('NFD').charAt(0);
    return plain.charCodeAt(0) < 256 ? plain : '?';
  }).join('');
}
const escPdf = s => bytes(s).replace(/([\\()])/g, '\\$1');
function fit(s, size, max) {
  if (width(s, size) <= max) return s;
  while (s && width(s + '...', size) > max) s = s.slice(0, -1);
  return s.trim() + '...';
}
function money(v) {
  const [a, b] = Math.abs(v).toFixed(2).split('.');
  return (v < 0 ? '-' : '') + a.replace(/\B(?=(\d{3})+$)/g, '.') + ',' + b;
}
const dmy = k => k.split('-').reverse().join('/');

/* rows: [{ key: 'jjjj-mm-dd', name, net, gross }], gross null = ontbreekt in de sheet */
export function dividendPdf(year, rows, made) {
  const L = 50, R = 545, NET = 445, SIZE = 10, LINE = 18, pages = [];
  let ops, y;
  const text = (x, yy, s, size, bold) => ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + size + ' Tf ' + x.toFixed(2) + ' ' + yy.toFixed(2) + ' Td (' + escPdf(s) + ') Tj ET');
  const right = (x, yy, s, size, bold) => text(x - width(s, size) * (bold && /[^\d.,\-]/.test(s) ? 1.06 : 1), yy, s, size, bold);
  const line = (yy, w) => ops.push(w + ' w ' + L + ' ' + yy.toFixed(2) + ' m ' + R + ' ' + yy.toFixed(2) + ' l S');
  const head = () => {
    text(L, y, 'Datum', SIZE, true); text(130, y, 'Aandeel', SIZE, true);
    right(NET, y, 'Netto (EUR)', SIZE, true); right(R, y, 'Bruto (EUR)', SIZE, true);
    line(y - 6, 1); y -= LINE + 4;
  };
  const page = first => {
    ops = ['0.08 0.13 0.18 rg 0.6 0.65 0.7 RG']; pages.push(ops); y = 780;
    if (first) {
      text(L, y, 'Dividenden van aandelen ' + year, 18, true); y -= 22;
      text(L, y, 'Overzicht voor de belastingaangifte. Dividenden van ETF\'s zijn niet opgenomen.', SIZE); y -= 34;
    }
    head();
  };
  page(true);
  rows.forEach(r => {
    if (y < 80) page(false);
    text(L, y, dmy(r.key), SIZE);
    text(130, y, fit(r.name, SIZE, 235), SIZE);
    right(NET, y, money(r.net), SIZE);
    right(R, y, r.gross == null ? 'ontbreekt' : money(r.gross), SIZE);
    line(y - 6, 0.3); y -= LINE;
  });
  if (y < 80) page(false);
  y -= 4;
  const sum = k => rows.reduce((a, r) => a + (r[k] || 0), 0);
  text(L, y, 'Totaal ' + year + ' (' + rows.length + (rows.length === 1 ? ' uitkering)' : ' uitkeringen)'), SIZE, true);
  right(NET, y, money(sum('net')), SIZE, true); right(R, y, money(sum('gross')), SIZE, true);
  pages.forEach((p, i) => { ops = p; text(L, 40, 'Gemaakt op ' + dmy(made), 8); right(R, 40, 'Pagina ' + (i + 1) + ' van ' + pages.length, 8); });

  // PDF-bestand samenstellen
  const obj = ['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map((_, i) => (5 + i * 2) + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'];
  pages.forEach((p, i) => {
    const s = p.join('\n');
    obj.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + (6 + i * 2) + ' 0 R >>');
    obj.push('<< /Length ' + s.length + ' >>\nstream\n' + s + '\nendstream');
  });
  let out = '%PDF-1.4\n';
  const at = obj.map((o, i) => { const p = out.length; out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; return p; });
  const xref = out.length;
  out += 'xref\n0 ' + (obj.length + 1) + '\n0000000000 65535 f \n' + at.map(p => String(p).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + (obj.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  return btoa(out);
}
