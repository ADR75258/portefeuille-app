/*
 * "Server" van de app, op de telefoon zelf.
 * Leest en schrijft rechtstreeks in je Google Sheet via de Google Sheets API,
 * haalt koersen bij Yahoo Finance en bewaart instellingen enkel op dit toestel.
 * Er is geen tussenserver: data gaat alleen tussen je telefoon en Google/Yahoo.
 */
import { CapacitorHttp } from '@capacitor/core';
import { SocialLogin } from '@capgo/capacitor-social-login';
import { GOOGLE_WEB_CLIENT_ID } from './config.js';

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const API = 'https://sheets.googleapis.com/v4/spreadsheets/';

/* ---------------- lokale opslag (alleen op dit toestel) ---------------- */
const ls = {
  get(k, d) { try { const s = localStorage.getItem('pf_' + k); return s ? JSON.parse(s) : d; } catch (e) { return d; } },
  set(k, v) { localStorage.setItem('pf_' + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem('pf_' + k); }
};

/* ---------------- Google-aanmelding ---------------- */
let initDone = false, tok = null, tokAt = 0;
async function gInit() {
  if (initDone) return;
  if (!GOOGLE_WEB_CLIENT_ID) throw new Error('De Google-koppeling is nog niet ingesteld (client-ID ontbreekt).');
  await SocialLogin.initialize({ google: { webClientId: GOOGLE_WEB_CLIENT_ID, mode: 'online' } });
  initDone = true;
}
async function gLogin() {
  await gInit();
  const r = await SocialLogin.login({ provider: 'google', options: { scopes: [SCOPE] } });
  const res = r.result || r;
  const t = (res.accessToken && (res.accessToken.token || res.accessToken)) || res.access_token;
  if (!t || typeof t !== 'string') throw new Error('Geen toegang gekregen tot Google Sheets.');
  tok = t; tokAt = Date.now();
  if (res.profile && res.profile.email) ls.set('email', res.profile.email);
  return t;
}
async function token() {
  if (tok && Date.now() - tokAt < 45 * 60e3) return tok;
  return gLogin();
}
async function gfetch(url, opt, retry) {
  const t = await token();
  const o = Object.assign({}, opt || {});
  o.headers = Object.assign({ Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, o.headers || {});
  const r = await fetch(url, o);
  if (r.status === 401 && !retry) { tok = null; return gfetch(url, opt, true); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = (j.error && j.error.message) || ('Google Sheets gaf fout ' + r.status);
    if (r.status === 404) throw new Error('Sheet niet gevonden. Controleer de link in Instellingen.');
    if (r.status === 403) throw new Error('Geen toegang tot deze sheet met dit Google-account.');
    throw new Error(m);
  }
  return j;
}
function sid() { const s = ls.get('sheetId', ''); if (!s) throw new Error('NOCONNECT'); return s; }
const q = s => "'" + String(s).replace(/'/g, "''") + "'";

async function sheetList() {
  const j = await gfetch(API + sid() + '?fields=properties.title,sheets.properties(title,sheetId)');
  return { title: j.properties.title, sheets: j.sheets.map(s => ({ title: s.properties.title, id: s.properties.sheetId })) };
}
async function getValues(titles, render) {
  const p = titles.map(t => 'ranges=' + encodeURIComponent(q(t) + '!A1:AZ')).join('&');
  const j = await gfetch(API + sid() + '/values:batchGet?' + p + '&valueRenderOption=' + (render || 'UNFORMATTED_VALUE') + '&dateTimeRenderOption=SERIAL_NUMBER');
  return (j.valueRanges || []).map(v => v.values || []);
}

/* ---------------- tabbladen herkennen aan hun kolomkoppen ---------------- */
const DATE_RE = /(^|\/)\s*(date|datum)\s*(\/|$)/;
const norm = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
function col(hdr, re) { for (let i = 0; i < hdr.length; i++) if (re.test(norm(hdr[i]))) return i + 1; return 0; }

function detect(list, all) {
  const out = {};
  list.forEach((s, i) => {
    const h = (all[i] && all[i][0]) || [];
    const hn = h.map(norm).join(' | ');
    if (!out.tx && /ticker/.test(hn) && /(amount of shares|aantal)/.test(hn)) out.tx = s.title;
    else if (!out.old && /year sold/.test(hn)) out.old = s.title;
    else if (!out.div && /netto/.test(hn) && /gross|bruto/.test(hn)) out.div = s.title;
    else if (!out.dep && /(^|[|\/] ?)(date|datum)( ?[|\/]|$)/.test(hn) && /amount|bedrag/.test(hn) && /broker/.test(hn) && !/ticker/.test(hn)) out.dep = s.title;
  });
  list.forEach(s => {
    const t = norm(s.title);
    if (!out.div && /divid/.test(t)) out.div = s.title;
    else if (!out.dep && /invest|gestort|storting/.test(t) && s.title !== out.tx) out.dep = s.title;
    else if (!out.old && /old|oud/.test(t) && s.title !== out.tx) out.old = s.title;
  });
  return out;
}

function autoTxCfg(title, hdr, rows) {
  const cols = {
    date: col(hdr, DATE_RE),
    type: col(hdr, /^transac|sold \/ bought/),
    ticker: col(hdr, /ticker/),
    name: col(hdr, /^(name|naam)$/),
    currency: col(hdr, /^(currency|munt|valuta)$/),
    fx: col(hdr, /currency rate|wisselkoers/),
    qty: col(hdr, /amount of shares|aantal/),
    price: col(hdr, /price per share|koers|prijs/),
    tob: col(hdr, /calculated tax|beurstaks|^tob/),
    fees: col(hdr, /makelaarsloon/),
    broker: col(hdr, /^broker$/)
  };
  Object.keys(cols).forEach(k => { if (!cols[k]) delete cols[k]; });
  const typeMap = {};
  if (cols.type) rows.slice(1).forEach(r => {
    const v = String(r[cols.type - 1] == null ? '' : r[cols.type - 1]).trim();
    if (!v || typeMap[v]) return;
    typeMap[v] = txType(v);
  });
  return { sheet: title, headerRow: 1, cols, typeMap, fxMode: 'auto', costsInEur: true, dividendGross: true,
    kindCol: col(hdr, /etf\/stock|^type$/), tobPctCol: col(hdr, /broker costs in %|beurstaks in %/) };
}
/* Kolom met ETF of STOCK in Transactions: eerst naar de inhoud kijken, dan naar de kop, anders kolom E. Onthoudt ook de schrijfwijze. */
function findKind(cfg, rows) {
  const used = Object.keys(cfg.cols).map(k => cfg.cols[k]).concat(cfg.tobPctCol || 0), hdr = rows[cfg.headerRow - 1] || [];
  const data = rows.slice(cfg.headerRow).filter(r => cellDate(r[cfg.cols.date - 1])), free = c => c && !used.includes(c);
  let best = 0, score = 0.5;
  for (let c = 1; c <= hdr.length; c++) {
    if (!free(c)) continue;
    const v = data.map(r => String(r[c - 1] == null ? '' : r[c - 1]).trim()).filter(Boolean), s = v.length ? v.filter(kindOf).length / v.length : 0;
    if (s > score) { best = c; score = s; }
  }
  const head = hdr.findIndex((h, i) => free(i + 1) && /\betf\b/.test(norm(h))) + 1;
  const c = best || cfg.kindCol || head || (free(5) && hdr[4] ? 5 : 0), spell = {};
  if (c) data.forEach(r => { const v = String(r[c - 1] == null ? '' : r[c - 1]).trim(), k = kindOf(v); if (k) spell[k === 'ETF' ? 'ETF' : 'STOCK'] = v; });
  return { c, spell };
}
function txType(v) {
  const l = v.toLowerCase();
  return /sold|verkoop|verkocht|sell/.test(l) ? 'sell' : /bought|koop|gekocht|buy/.test(l) ? 'buy' : /divid/.test(l) ? 'dividend' : 'ignore';
}

/* ---------------- waarden omzetten ---------------- */
function cellDate(v) {
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12);
  }
  return toDate_(v);
}

function readTx(cfg, rows) {
  const out = [];
  rows.forEach((r, i) => {
    if (i < cfg.headerRow) return;
    const g = k => (cfg.cols[k] ? r[cfg.cols[k] - 1] : '');
    const tv = String(g('type') == null ? '' : g('type')).trim(), type = (cfg.typeMap || {})[tv] || txType(tv);
    if (!type || type === 'ignore') return;
    const d = cellDate(g('date'));
    if (!d) return;
    const t = {
      row: i + 1, date: d, key: key_(d),
      broker: String(g('broker') || '').trim() || 'Onbekend', type,
      ticker: String(g('ticker') || '').trim().toUpperCase(), name: String(g('name') || '').trim(),
      qty: Math.abs(num_(g('qty'))), price: Math.abs(num_(g('price'))),
      currency: String(g('currency') || '').trim().toUpperCase(), fx: Math.abs(num_(g('fx'))),
      fees: Math.abs(num_(g('fees'))), tob: Math.abs(num_(g('tob'))), rv: Math.abs(num_(g('rv'))), amount: Math.abs(num_(g('amount'))),
      kind: cfg.kindCol ? String(r[cfg.kindCol - 1] || '').trim() : ''
    };
    if ((type === 'buy' || type === 'sell') && (!t.ticker || !t.qty)) return;
    out.push(t);
  });
  return out;
}

/* Kolommen van het dividendtabblad. Kijkt eerst naar de inhoud: twee kolommen kunnen allebei "Type" heten
   (dividend/terugstorting en aandeel/ETF) en er kunnen kolommen tussengevoegd zijn. */
const KIND_ETF = /^\s*(etf|etc|tracker|fonds|fund)('?s|en)?\s*$/i, KIND_ST = /^\s*(aandeel|aandelen|stock|share|equity)s?\s*$/i;
const kindOf = v => (KIND_ETF.test(v) ? 'ETF' : KIND_ST.test(v) ? 'Aandelen' : '');
function divCols(rows) {
  const h = rows[0] || [];
  const c = { date: col(h, DATE_RE) || 1, net: col(h, /netto|net$/) || 2, gross: col(h, /gross|bruto/) || 3 };
  const data = rows.slice(1).filter(r => cellDate(r[c.date - 1]));
  const width = Math.max(h.length, ...data.map(r => r.length), 0);
  const used = () => Object.keys(c).map(k => c[k]);
  const vals = i => data.map(r => String(r[i - 1] == null ? '' : r[i - 1]).trim()).filter(Boolean);
  const byContent = ok => { // kolom waarvan de ingevulde cellen overwegend passen
    let best = 0, score = 0.6;
    for (let i = 1; i <= width; i++) {
      if (used().includes(i)) continue;
      const v = vals(i), s = v.length ? v.filter(ok).length / v.length : 0;
      if (s >= score && s > 0 && (!best || s > score)) { best = i; score = s; }
    }
    return best;
  };
  const byHead = re => { for (let i = 1; i <= h.length; i++) if (!used().includes(i) && re.test(norm(h[i - 1]))) return i; return 0; };
  c.kind = byContent(v => !!kindOf(v));
  c.type = byContent(v => /divid|terugst|refund|makelaar/i.test(v)) || byHead(/^type\b/) || (used().includes(5) ? 0 : 5);
  c.broker = byHead(/^broker\b/) || byContent(v => /^(bolero|saxo)( bank)?$/i.test(v));
  c.delta = byHead(/delta|verschil|difference/) || (used().includes(4) ? 0 : 4);
  c.name = byHead(/^(stock|aandeel|name|naam)\b/);
  if (!c.name) { // tekstkolom met de meeste verschillende waarden
    let most = 0;
    for (let i = 1; i <= width; i++) {
      if (used().includes(i)) continue;
      const n = uniq_(vals(i).filter(v => /[a-z]/i.test(v))).length;
      if (n > most) { most = n; c.name = i; }
    }
  }
  if (!c.name) c.name = used().includes(6) ? 0 : 6;
  if (!c.kind) c.kind = byHead(/etf|^type\b/);
  return c;
}

/* Bij welke broker zat dit aandeel op die datum? held = meerdere brokers tegelijk, dus niet eenduidig. */
function holderAt(txs, ticker, date, isDiv) {
  const all = txs.filter(t => t.ticker === ticker && (t.type === 'buy' || t.type === 'sell')).sort((a, b) => a.date - b.date);
  const before = all.filter(t => t.date <= date);
  if (!before.length) { const u = uniq_(all.map(t => t.broker)); return { broker: u.length === 1 ? u[0] : 'Onbekend' }; }
  if (isDiv) {
    const held = {};
    before.forEach(t => { held[t.broker] = (held[t.broker] || 0) + (t.type === 'buy' ? t.qty : -t.qty); });
    Object.keys(held).forEach(b => { if (held[b] <= 1e-6) delete held[b]; });
    const n = Object.keys(held);
    if (n.length === 1) return { broker: n[0] };
    if (n.length > 1) return { broker: 'Onbekend', held };
  }
  return { broker: before[before.length - 1].broker }; // net verkocht voor de uitbetaling, of terugstorting van een transactie
}

function readSimple(rows, kind, txs) {
  if (!rows.length) return [];
  const h = rows[0];
  const out = [];
  if (kind === 'dep') {
    const cD = col(h, DATE_RE) || 1, cA = col(h, /amount|bedrag/) || 2, cB = col(h, /broker/) || 3;
    rows.slice(1).forEach((r, i) => {
      const d = cellDate(r[cD - 1]); if (!d) return;
      const a = num_(r[cA - 1]); if (!a) return;
      out.push({ row: i + 2, date: d, key: key_(d), type: a < 0 ? 'withdrawal' : 'deposit', broker: String(r[cB - 1] || '').trim() || 'Onbekend',
        ticker: '', name: '', qty: 0, price: 0, currency: 'EUR', fx: 0, fees: 0, tob: 0, rv: 0, amount: Math.abs(a) });
    });
  } else if (kind === 'div') {
    const D = divCols(rows), cD = D.date, cN = D.net, cG = D.gross, cT = D.type, cS = D.name, cB = D.broker, amb = [];
    const byName = {};
    txs.forEach(t => { if (t.name && t.ticker) byName[norm(t.name)] = t; });
    const find = n => {
      const k = norm(n); if (!k) return null;
      if (byName[k]) return byName[k];
      const hit = Object.keys(byName).find(x => x.indexOf(k) > -1 || k.indexOf(x) > -1);
      return hit ? byName[hit] : null;
    };
    rows.slice(1).forEach((r, i) => {
      const d = cellDate(r[cD - 1]); if (!d) return;
      let net = num_(r[cN - 1]), gross = num_(r[cG - 1]);
      if (!net && !gross) return;
      const stock = String(r[cS - 1] || '').trim(), ty = String(r[cT - 1] || '').trim();
      const m = find(stock);
      const isDiv = !ty || /divid/i.test(ty);
      const noGross = isDiv && !gross, noNet = isDiv && !net;
      if (!isDiv) { net = net || gross; gross = net; }      // terugstorting makelaarsloon: geen bronheffing
      else { if (!gross) gross = net; if (!net) net = gross; }
      const own = String((cB && r[cB - 1]) || '').trim() || (/bolero|saxo/i.exec(stock + ' ' + ty) || [''])[0];
      const hb = own ? { broker: own } : m ? holderAt(txs, m.ticker, d, isDiv) : { broker: 'Onbekend' };
      if (hb.held) amb.push({ i: out.length, tk: m.ticker, date: d, net, held: hb.held });
      out.push({ row: i + 2, date: d, key: key_(d), type: 'dividend', broker: hb.broker, refund: !isDiv, noGross, noNet, stock, ownKind: D.kind ? kindOf(String(r[D.kind - 1] || '')) : '',
        ticker: m ? m.ticker : '', name: (stock || ty || 'Onbekend') + (isDiv ? '' : ' (' + ty + ')'),
        qty: 0, price: 0, currency: 'EUR', fx: 0, fees: 0, tob: 0, rv: Math.max(0, gross - net), amount: gross, dividendGross: true });
    });
    // aandeel bij meerdere brokers: twee uitkeringen kort na elkaar -> grootste bedrag bij de broker met de meeste stuks
    amb.forEach(a => {
      if (a.done) return;
      const g = amb.filter(x => !x.done && x.tk === a.tk && Math.abs(x.date - a.date) <= 20 * 864e5);
      const names = Object.keys(a.held).sort((x, y) => a.held[y] - a.held[x]);
      if (g.length !== names.length || uniq_(names.map(n => a.held[n])).length !== names.length) return;
      g.sort((x, y) => y.net - x.net).forEach((x, n) => { out[x.i].broker = names[n]; x.done = true; });
    });
  } else if (kind === 'old') {
    /* Old portfolio: gerealiseerde W/V = verkoop min aankoop mét kosten (E en G); voor de meerwaardetaks tellen de bedragen
       zonder makelaarsloon en beurstaks (F en H). Zonder die extra kolommen staan aankoop en verkoop in E en F. */
    const cK = col(h, /^type|etf/) || 3, cY = col(h, /year sold|jaar/) || 1, cT = col(h, /ticker/) || 2, cS = col(h, /^(name|naam)$/) || 4;
    const isAmt = v => typeof v === 'number' || /^[^a-z]*\d[^a-z]*$/i.test(String(v == null ? '' : v).replace(/eur/i, ''));
    const like = (a, b) => { // liggen twee kolommen dicht bij elkaar (zelfde bedrag met en zonder kosten)?
      const p = rows.slice(1).filter(r => isAmt(r[a - 1]) && isAmt(r[b - 1]) && num_(r[a - 1]) && num_(r[b - 1]));
      return p.length > 0 && p.filter(r => Math.abs(num_(r[b - 1]) / num_(r[a - 1]) - 1) <= 0.15).length / p.length >= 0.6;
    };
    const wide = like(5, 6) && like(7, 8), exH = re => { for (let i = 1; i <= h.length; i++) if (/zonder|excl|without|w\/o/.test(norm(h[i - 1])) && re.test(norm(h[i - 1]))) return i; return 0; };
    const xBuy = wide ? 6 : exH(/buy|aankoop|purchase/), xSell = wide ? 8 : exH(/sell|sale|sold|verkoop/);
    const inc = (re, x) => { for (let i = 1; i <= h.length; i++) if (i !== xBuy && i !== xSell && re.test(norm(h[i - 1]))) return i; return x; };
    const cBuy = wide ? 5 : inc(/^(buy|aankoop)/, 5), cSell = wide ? 7 : inc(/^(sell|verkoop)/, 6), cB = col(h, /^broker$/);
    const hasEx = !!(xBuy && xSell), noEx = [];
    let sum = 0, skipped = 0, lastYear = '', filled = 0;
    rows.slice(1).forEach((r, i) => {
      // jaartal staat soms enkel op de eerste lijn van een groep (samengevoegde cellen of een aparte lijn met het jaar)
      const y0 = r[cY - 1], y1 = Number(y0), yd = y1 >= 1990 && y1 <= 2100 ? null : cellDate(y0);
      const own = yd ? key_(yd).slice(0, 4) : (String(y0 == null ? '' : y0).match(/(19|20)\d\d/) || [''])[0];
      if (own) lastYear = own;
      const tk = String(r[cT - 1] || '').trim().toUpperCase(), name = String(r[cS - 1] || '').trim();
      if ((!tk && !name) || r.slice(0, 4).some(x => /^(sub)?tota+l/i.test(String(x || '').trim()))) return; // lege rij of totaalrij
      const xb = hasEx ? r[xBuy - 1] : '', xs = hasEx ? r[xSell - 1] : '', ex = isAmt(xb) && isAmt(xs);
      const e = isAmt(r[cBuy - 1]) || !ex ? r[cBuy - 1] : xb, f = isAmt(r[cSell - 1]) || !ex ? r[cSell - 1] : xs;
      if (!isAmt(e) || !isAmt(f)) { if (isAmt(e) || isAmt(f)) skipped++; return; }
      if (!own && lastYear) filled++;
      const basis = num_(e), proceeds = num_(f);
      sum += proceeds - basis;
      const ty = String(r[cK - 1] || '');
      if (!ex && (own || lastYear) >= '2026') noEx.push(name || tk);
      out.push({ ex, xBasis: ex ? num_(xb) : basis, xProceeds: ex ? num_(xs) : proceeds, kind: !ty.trim() ? 'Onbekend' : /etf|fonds|fund|tracker/i.test(ty) ? 'ETF' : 'Aandelen', row: i + 2, key: yd ? key_(yd) : own || lastYear, ticker: tk, name: name || tk,
        broker: (cB && String(r[cB - 1] || '').trim()) || 'Onbekend', basis, proceeds, pl: proceeds - basis, old: true });
    });
    out.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : b.row - a.row));
    const L = c => String.fromCharCode(64 + c) + ' (' + String(h[c - 1] || 'zonder titel').replace(/\s+/g, ' ').trim() + ')';
    return { sum, n: out.length, sales: out, skipped, filled, noEx, exCols: hasEx ? [L(xBuy), L(xSell)] : null };
  }
  return out;
}

/* ---------------- Yahoo Finance (via de native HTTP-laag, geen CORS) ---------------- */
async function yahooChart(sym, qs) {
  try {
    const r = await CapacitorHttp.get({ url: 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?' + qs, headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (r.status !== 200) return null;
    const j = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    return j.chart.result[0];
  } catch (e) { return null; }
}
function parseChart(c) {
  if (!c) return null;
  const ts = c.timestamp || [], cl = ((c.indicators.quote || [])[0] || {}).close || [];
  let div = 1, cur = String(c.meta.currency || '');
  if (cur === 'GBp' || cur === 'GBX') { div = 100; cur = 'GBP'; }
  const closes = {};
  ts.forEach((s, k) => { if (cl[k] != null) closes[key_(new Date(s * 1000))] = cl[k] / div; });
  return { closes, currency: cur.toUpperCase(), price: (c.meta.regularMarketPrice || 0) / div,
    prev: (c.meta.chartPreviousClose || c.meta.previousClose || 0) / div, name: String(c.meta.longName || c.meta.shortName || '') };
}
async function fetchHist(symbols, start) {
  const p1 = Math.floor(start.getTime() / 1000) - 86400 * 10, p2 = Math.floor(Date.now() / 1000) + 86400;
  const res = await Promise.all(symbols.map(s => yahooChart(s, 'period1=' + p1 + '&period2=' + p2 + '&interval=1d')));
  const out = {};
  res.forEach((c, i) => { const d = parseChart(c); if (d) out[symbols[i]] = d; });
  return out;
}
async function quotes(tickers, meta) {
  const ys = tickers.map(t => yahooSymbol_(t, meta));
  const fx = ['EURUSD=X', 'EURGBP=X', 'EURCHF=X'];
  const res = await Promise.all(ys.concat(fx).map(s => yahooChart(s, 'range=1d&interval=1d')));
  const q = {}, fxNow = {};
  tickers.forEach((t, i) => {
    const d = parseChart(res[i]); if (!d || !d.price) return;
    q[t] = { price: d.price, cur: d.currency, chg: d.prev ? (d.price / d.prev - 1) * 100 : null, name: d.name };
  });
  fx.forEach((s, i) => { const d = parseChart(res[ys.length + i]); if (d && d.price) fxNow[s.slice(3, 6)] = d.price; });
  const last = ls.get('lastQuotes', {});
  Object.keys(q).forEach(t => { last[t] = { p: q[t].price, c: q[t].cur }; });
  ls.set('lastQuotes', last);
  return { q, fx: fxNow };
}

/* Koers op 31/12/2025 in EUR. Ontbreekt er een (bv. omdat Yahoo even niet antwoordde), dan wordt ze apart opgehaald en bewaard. */
async function photoPrices(txs, instCur, have, meta) {
  const store = ls.get('photo25', {}), out = Object.assign({}, have), ys = t => yahooSymbol_(t, meta);
  const left = {}, sold26 = {};
  txs.forEach(t => {
    if (t.type === 'buy') left[t.ticker] = (left[t.ticker] || 0) + t.qty;
    if (t.type === 'sell') { left[t.ticker] = (left[t.ticker] || 0) - t.qty; if (t.key >= TAX_START) sold26[t.ticker] = true; }
  });
  const need = uniq_(txs.filter(t => t.type === 'buy' && t.key < TAX_START && (left[t.ticker] > 1e-6 || sold26[t.ticker])).map(t => t.ticker)).filter(t => !out[t]);
  const get = async s => {
    for (let i = 0; i < 3; i++) {
      const d = parseChart(await yahooChart(s, 'period1=1765756800&period2=1767225600&interval=1d')); // 15/12/2025 tot en met 31/12/2025
      const k = d ? Object.keys(d.closes).filter(x => x <= PHOTO_DAY).sort().pop() : '';
      if (k) return { p: d.closes[k], cur: d.currency };
      await new Promise(r => setTimeout(r, 400 * (i + 1)));
    }
    return null;
  };
  const todo = need.filter(t => !store[ys(t)]), got = await Promise.all(todo.map(t => get(ys(t))));
  const curs = uniq_(got.map((c, i) => (c ? c.cur || instCur[todo[i]] : '')).filter(c => c && c !== 'EUR'));
  const fx = {}; (await Promise.all(curs.map(c => get('EUR' + c + '=X')))).forEach((r, i) => { fx[curs[i]] = r ? r.p : 0; });
  got.forEach((c, i) => {
    const cur = c ? c.cur || instCur[todo[i]] || 'EUR' : '', f = cur === 'EUR' ? 1 : fx[cur];
    if (f) store[ys(todo[i])] = Math.round(c.p / f * 10000) / 10000;
  });
  ls.set('photo25', store);
  need.forEach(t => { if (store[ys(t)]) out[t] = store[ys(t)]; });
  return out;
}
/* ---------------- brokers: verschillende schrijfwijzen samenvoegen ---------------- */
function brokerKey(b) {
  const k = String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return /bolero/.test(k) ? 'bolero' : /saxo/.test(k) ? 'saxo' : k;
}
/* Past t.broker aan naar één naam per broker en onthoudt per tabblad de laatst gebruikte schrijfwijze. */
function mergeBrokers(list, label, spell) {
  list.forEach(t => {
    const k = brokerKey(t.broker);
    if (!k || t.broker === 'Onbekend') return;
    spell[k] = t.broker;
    t.broker = label[k] || (label[k] = t.broker);
  });
  return list;
}
function sheetBroker(tab, b) { return ((ls.get('brokerSpell', {}) || {})[tab] || {})[brokerKey(b)] || b; }

/* Zoekt bij elke rij uit Old portfolio de broker via de echte verkopen in Transactions:
   zelfde aandeel, zelfde jaar en, als dat niet volstaat, het verkoopbedrag. Geen gok: anders blijft het 'Onbekend'. */
function matchOld(sales, txs) {
  const sym = t => String(t || '').split(':').pop().trim();
  const sells = txs.filter(t => t.type === 'sell');
  const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), 1);
  const gross = t => t.qty * t.price * (t.eur || 1), net = t => gross(t) - t.fees - t.tob;
  const diff = (s, t) => Math.min(...[gross(t), net(t), t.qty * t.price].map(v => Math.abs(v - s.proceeds))) / Math.max(Math.abs(s.proceeds), 1);
  const groups = {}, used = new Set();
  sales.filter(s => s.broker === 'Onbekend').forEach(s => { const k = (sym(s.ticker) || norm(s.name)) + '|' + s.key.slice(0, 4); (groups[k] = groups[k] || []).push(s); });
  Object.keys(groups).forEach(k => {
    const rows = groups[k], s0 = rows[0], yr = s0.key.slice(0, 4);
    const inYr = sells.filter(t => !yr || t.key.slice(0, 4) === yr);
    let c = inYr.filter(t => sym(s0.ticker) && sym(t.ticker) === sym(s0.ticker));
    if (!c.length) c = inYr.filter(t => norm(s0.name) && norm(t.name) === norm(s0.name));
    if (!c.length) return;
    const sum = (l, f) => l.reduce((a, x) => a + f(x), 0);
    if (uniq_(c.map(t => t.broker)).length === 1 && (rows.length <= c.length || near(sum(rows, s => s.proceeds), sum(c, gross), 0.05))) {
      rows.forEach(s => { s.broker = c[0].broker; });
      c.forEach(t => used.add(t));
      return;
    }
    const pairs = [];
    rows.forEach(s => c.forEach(t => { const x = diff(s, t); if (x <= 0.05) pairs.push([x, s, t]); }));
    pairs.sort((a, b) => a[0] - b[0]);
    pairs.forEach(([, s, t]) => { if (s.broker === 'Onbekend' && !used.has(t)) { s.broker = t.broker; used.add(t); } });
  });
  const open = () => sales.filter(s => s.broker === 'Onbekend');
  // ander jaar in Old portfolio dan in Transactions: zelfde aandeel en zelfde bedrag volstaat
  open().forEach(s => {
    const same = sells.filter(t => !used.has(t) && ((sym(s.ticker) && sym(t.ticker) === sym(s.ticker)) || (norm(s.name) && norm(t.name) === norm(s.name))) && diff(s, t) <= 0.05);
    same.sort((a, b) => diff(s, a) - diff(s, b));
    if (same.length) { s.broker = same[0].broker; used.add(same[0]); }
  });
  // alle verkopen van de andere brokers zijn al gekoppeld: de rest kan enkel van de overblijvende broker zijn
  const left = uniq_(sells.filter(t => !used.has(t) && t.broker !== 'Onbekend').map(t => t.broker));
  if (left.length === 1) open().forEach(s => { s.broker = left[0]; s.derived = true; });
  return open();
}

/* ---------------- alles inlezen ---------------- */
async function readAll() {
  const info = await sheetList();
  let map = ls.get('sheets', null);
  const titles = info.sheets.map(s => s.title);
  if (!map || map.v !== 3 || !titles.includes(map.tx)) {
    const all = await getValues(titles);
    map = detect(info.sheets, all); map.v = 3;
    ls.set('sheets', map);
    if (map.tx && !ls.get('cfg', null)) {
      const rows = all[titles.indexOf(map.tx)];
      ls.set('cfg', autoTxCfg(map.tx, rows[0] || [], rows));
    }
  }
  const cfg = ls.get('cfg', null);
  if (!cfg) throw new Error('NOCONFIG');
  const want = [cfg.sheet, map.dep, map.div, map.old].filter(Boolean);
  const vals = await getValues(want);
  const V = t => (t ? vals[want.indexOf(t)] || [] : []);
  const kc = findKind(cfg, V(cfg.sheet));
  if (kc.c !== (cfg.kindCol || 0) || JSON.stringify(kc.spell) !== JSON.stringify(cfg.kindSpell || {})) { cfg.kindCol = kc.c; cfg.kindSpell = kc.spell; ls.set('cfg', cfg); }
  const label = { bolero: 'Bolero', saxo: 'Saxo' }, spell = { tx: {}, dep: {}, div: {} };
  const txs = mergeBrokers(readTx(cfg, V(cfg.sheet)), label, spell.tx);
  const trades = txs.slice();
  const extra = []
    .concat(map.dep ? mergeBrokers(readSimple(V(map.dep), 'dep', trades), label, spell.dep) : [])
    .concat(map.div ? mergeBrokers(readSimple(V(map.div), 'div', trades), label, spell.div) : []);
  const all = txs.filter(t => !(map.div && t.type === 'dividend') && !(map.dep && (t.type === 'deposit' || t.type === 'withdrawal'))).concat(extra);
  ls.set('brokerSpell', spell);
  all.sort((a, b) => a.date - b.date || a.row - b.row);
  const old = map.old ? readSimple(V(map.old), 'old') : null;
  if (old && old.sales) mergeBrokers(old.sales, label, {});
  let depSum = null;
  if (map.dep) {
    const dr = V(map.dep), cA = col(dr[0] || [], /amount|bedrag/) || 2;
    if (cA) depSum = dr.slice(1).reduce((s, r) => s + (typeof r[cA - 1] === 'number' && isFinite(r[cA - 1]) ? r[cA - 1] : 0), 0);
  }
  return { info, map, cfg, txs: all, old, depSum };
}

/* fxMode 'auto': 1,08 → 1 EUR = 1,08 USD; 0,92 → 1 USD = 0,92 EUR */
function prep(txs, cfg, fxSeries, instCur, fxNow, warn) {
  const c = Object.assign({}, cfg);
  if (c.fxMode === 'auto') {
    txs.forEach(t => { if (t.fx > 0 && t.fx < 1 && t.currency !== 'EUR') t.fx = 1 / t.fx; });
    c.fxMode = 'foreignPerEur';
  }
  prepTx_(txs, c, fxSeries, instCur, fxNow, warn);
}

/* ---------------- sessie en pincode ---------------- */
let session = null;
function check(t) { if (!t || t !== session) throw new Error('SESSION'); }
async function sha(s) {
  let b = new TextEncoder().encode(s);
  for (let i = 0; i < 2000; i++) b = new Uint8Array(await crypto.subtle.digest('SHA-256', b));
  return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
}
function newTok() { const a = new Uint8Array(16); crypto.getRandomValues(a); session = Array.from(a).map(x => x.toString(16).padStart(2, '0')).join(''); return session; }

function sheetIdFrom(u) {
  const m = String(u || '').match(/\/d\/([a-zA-Z0-9_-]{20,})/) || String(u || '').match(/^([a-zA-Z0-9_-]{30,})$/);
  return m ? m[1] : '';
}

/* ---------------- functies die de schermen aanroepen ---------------- */
export const api = {
  async getStatus() {
    return { hasPin: !!ls.get('pin', null), configured: !!ls.get('cfg', null), connected: !!ls.get('sheetId', ''), email: ls.get('email', '') };
  },
  async connect(url) {
    const id = sheetIdFrom(url);
    if (!id) throw new Error('Plak de volledige link van je Google Sheet (https://docs.google.com/spreadsheets/d/...).');
    await gLogin();
    const prev = ls.get('sheetId', '');
    ls.set('sheetId', id);
    if (prev !== id) { ls.del('sheets'); ls.del('cfg'); ls.del('hist'); }
    try { const i = await sheetList(); return i.title; } catch (e) { ls.set('sheetId', prev); throw e; }
  },
  async disconnect() {
    try { await SocialLogin.logout({ provider: 'google' }); } catch (e) { /* al afgemeld */ }
    tok = null; ['sheetId', 'sheets', 'cfg', 'hist', 'email'].forEach(ls.del);
    return true;
  },
  async setPin(pin, t) {
    if (ls.get('pin', null) && t) check(t);
    if (!/^\d{4,8}$/.test(String(pin))) throw new Error('Gebruik 4 tot 8 cijfers.');
    const salt = Math.random().toString(36).slice(2);
    ls.set('pin', { salt, h: await sha(salt + pin) });
    return newTok();
  },
  async login(pin) {
    const p = ls.get('pin', null);
    const lock = ls.get('lock', { n: 0, until: 0 });
    if (Date.now() < lock.until) throw new Error('Te veel pogingen. Probeer over ' + Math.ceil((lock.until - Date.now()) / 60000) + ' min opnieuw.');
    if (!p || await sha(p.salt + pin) !== p.h) {
      lock.n++; if (lock.n >= 5) { lock.until = Date.now() + 15 * 60e3; lock.n = 0; }
      ls.set('lock', lock);
      throw new Error('Foute pincode.');
    }
    ls.set('lock', { n: 0, until: 0 });
    return newTok();
  },
  async logout() { session = null; return true; },

  async getSetupInfo(t) {
    check(t);
    const i = await sheetList();
    return { sheets: i.sheets.map(s => s.title), config: ls.get('cfg', null), fields: FIELDS };
  },
  async getHeaders(t, sheet, row) {
    check(t);
    const v = (await getValues([sheet]))[0];
    return (v[(Number(row) || 1) - 1] || []).map(x => String(x == null ? '' : x).replace(/\s+/g, ' ').trim());
  },
  async getTypeValues(t, sheet, row, c) {
    check(t);
    const v = (await getValues([sheet]))[0];
    return uniq_(v.slice(Number(row) || 1).map(r => String(r[c - 1] == null ? '' : r[c - 1]).trim())).slice(0, 30);
  },
  async saveConfig(t, cfg) {
    check(t);
    const old = ls.get('cfg', {}) || {};
    cfg.kindCol = old.sheet === cfg.sheet ? old.kindCol : 0;
    cfg.tobPctCol = old.sheet === cfg.sheet ? old.tobPctCol : 0;
    ls.set('cfg', cfg); ls.del('hist');
    return true;
  },
  async saveMeta(t, tk, m) {
    check(t);
    const meta = ls.get('meta', {});
    const cur = meta[tk] || {};
    ['sector', 'yahoo'].forEach(k => { if (m[k] !== undefined) cur[k] = String(m[k] || '').trim(); });
    if (m.photo !== undefined) cur.photo = num_(m.photo);
    meta[tk] = cur; ls.set('meta', meta);
    return true;
  },
  async saveTaxSettings(t, s) {
    check(t);
    const x = ls.get('tax', { base: {} });
    x.base = x.base || {};
    Object.keys(s.base || {}).forEach(y => { const v = num_(s.base[y]); if (v > 0) x.base[y] = v; else delete x.base[y]; }); // leeg = zoals het jaar ervoor
    ls.set('tax', x);
    return true;
  },

  async lookupTicker(t, ticker) {
    check(t);
    const c = parseChart(await yahooChart(yahooSymbol_(ticker, ls.get('meta', {})), 'range=1d&interval=1d'));
    return { ticker, name: c ? c.name : '', currency: c ? c.currency : '' };
  },
  async getPriceHistory(t, ticker) {
    check(t);
    const sym = yahooSymbol_(ticker, ls.get('meta', {}));
    const s = new Date(); s.setFullYear(s.getFullYear() - 10);
    const d = (await fetchHist([sym], s))[sym];
    return { sym, cur: d ? d.currency : '', points: d ? Object.keys(d.closes).sort().map(k => [k, Math.round(d.closes[k] * 10000) / 10000]) : [] };
  },

  async getDashboard(t) {
    check(t);
    const warn = [];
    const { map, cfg, txs, old, depSum } = await readAll();
    const meta0 = ls.get('meta', {});
    const tickers = uniq_(txs.filter(x => x.type === 'buy' || x.type === 'sell').map(x => x.ticker));
    const kind = {};
    txs.forEach(x => { if (x.kind) kind[x.ticker] = /etf/i.test(x.kind) ? 'ETF' : 'Aandelen'; });
    // aandeel of ETF per dividend: eerst Transactions, anders Old portfolio
    const oldKind = {};
    ((old && old.sales) || []).forEach(s => { if (s.kind !== 'Onbekend') { if (s.ticker) oldKind[s.ticker] = s.kind; if (s.name) oldKind[norm(s.name)] = s.kind; } });
    txs.forEach(x => { if (x.type === 'dividend') x.dkind = x.ownKind || kind[x.ticker] || oldKind[x.ticker] || oldKind[norm(x.stock || x.name)] || 'Onbekend'; });
    const meta = {};
    tickers.forEach(tk => { meta[tk] = Object.assign({}, meta0[tk] || {}); if (!meta[tk].sector && kind[tk]) meta[tk].sector = kind[tk]; });
    const live = await quotes(tickers, meta0);
    const hist = ls.get('hist', { scopes: {}, fx: {}, updated: '' });
    const cached = ls.get('lastQuotes', {});
    const instCur = {};
    tickers.forEach(tk => { instCur[tk] = (live.q[tk] && live.q[tk].cur) || (cached[tk] && cached[tk].c) || ''; });
    prep(txs, cfg, hist.fx || {}, instCur, live.fx, warn);
    const px = tk => {
      const qq = live.q[tk] || {}, c = cached[tk] || {};
      const price = qq.price || c.p || 0, cur = instCur[tk] || 'EUR';
      let r = 1;
      if (cur !== 'EUR') {
        const f = live.fx[cur] || fxAt_((hist.fx || {})[cur], '9999');
        r = f ? 1 / f : 1;
        if (!f) warn.push('Geen actuele wisselkoers voor ' + cur + '.');
      }
      return { price, cur, eurRate: r, chg: qq.price ? qq.chg : null, name: qq.name || '' };
    };
    const noB = txs.filter(x => x.type === 'dividend' && x.broker === 'Onbekend');
    if (noB.length) warn.unshift('Dividend zonder eenduidige broker, telt enkel mee onder Totaal: ' + uniq_(noB.map(x => x.name)).join(', ') + '.');
    const brokers = uniq_(txs.filter(x => x.broker !== 'Onbekend').map(x => x.broker));
    const scopes = { ALL: calc_(txs, px, meta, warn) };
    brokers.forEach(b => { scopes[b] = calc_(txs.filter(x => x.broker === b), px, meta, []); });
    scopes.ALL.alloc.broker = {};
    brokers.forEach(b => { if (scopes[b].totals.value > 0) scopes.ALL.alloc.broker[b] = scopes[b].totals.value; });
    if (old && old.n) {
      const miss = matchOld(old.sales, txs);
      if (miss.length) warn.unshift('Broker onbekend, telt enkel mee onder Totaal (geen passende verkoop in Transactions): ' + uniq_(miss.map(s => s.name + (s.key ? ' ' + s.key.slice(0, 4) : ''))).join(', ') + '.');
      ['ALL'].concat(brokers).forEach(b => {
        const T = scopes[b].totals;
        scopes[b].sales = old.sales.filter(s => b === 'ALL' || s.broker === b);
        T.realized = scopes[b].sales.reduce((s, x) => s + x.pl, 0);
        T.total = T.unreal + T.realized + T.dividends;
      });
    }
    if (old && old.skipped) warn.push('Old portfolio: ' + old.skipped + ' rij(en) zonder aankoop- of verkoopbedrag niet meegeteld.');
    if (old && old.filled) warn.push('Old portfolio: ' + old.filled + ' lijn(en) zonder jaartal kregen het jaar van de lijn erboven.');
    const photo = await photoPrices(txs, instCur, hist.photo || {}, meta0);
    const tax = tax_(txs, px, meta, photo, ls.get('tax', {}), warn, old && old.n ? old.sales.map(s => Object.assign({}, s, { basis: s.xBasis, proceeds: s.xProceeds, pl: s.xProceeds - s.xBasis })) : null);
    if (old) { tax.exCols = old.exCols; tax.noEx = old.noEx; }
    const names = {};
    tickers.forEach(tk => {
      const p = scopes.ALL.positions.find(x => x.ticker === tk), tx = txs.find(x => x.ticker === tk && x.name);
      names[tk] = (p && p.name) || (tx && tx.name) || (live.q[tk] && live.q[tk].name) || tk;
    });
    const fr = await formulaCols(cfg);
    const free = o => Object.keys(cfg.cols).filter(k => cfg.cols[k] && !o[cfg.cols[k]]);
    const mapped = free(fr.last);
    const lastTx = {}; // munt en soort van de laatste transactie per aandeel, om het invoerscherm juist voor te stellen
    txs.forEach(x => { if (x.type === 'buy' || x.type === 'sell') lastTx[x.ticker] = x; });
    if (cfg.kindCol) mapped.push('kind');
    if (cfg.tobPctCol) mapped.push('tobPct');
    if (map.div) mapped.push('amount', 'rv');
    if (map.dep) mapped.push('amount');
    const more = ['kind', 'tobPct'].filter(k => mapped.includes(k));
    const mappedBy = { buy: uniq_(free(fr.buy).concat(more)), sell: uniq_(free(fr.sell).concat(more)) };
    const types = uniq_(Object.keys(cfg.typeMap || {}).map(k => cfg.typeMap[k]).filter(x => x !== 'ignore'));
    if (map.div) types.push('dividend');
    if (map.dep) types.push('deposit', 'withdrawal');
    const today = key_(new Date());
    return {
      brokers, scopes, tax, names, photoAuto: photo,
      history: hist.scopes || {}, historyUpdated: hist.updated || '', histStale: !hist.updated || hist.sig !== sig(txs) || hist.updated.slice(0, 10) !== today,
      tickers: tickers.map(tk => ({ ticker: tk, name: names[tk], kind: kind[tk] ? (kind[tk] === 'ETF' ? 'ETF' : 'STOCK') : '', cur: (lastTx[tk] || {}).currency || '' })),
      mapped: uniq_(mapped), mappedBy, typesAvailable: uniq_(types), warnings: uniq_(warn).slice(0, 15), today,
      sheets: map, email: ls.get('email', ''), depSum
    };
  },

  async refreshHistory(t) { check(t); return rebuildHistory(); },

  async addTransaction(t, tx) {
    check(t);
    const map = ls.get('sheets', {}) || {}, cfg = ls.get('cfg', null);
    if (!cfg) throw new Error('NOCONFIG');
    const ty = tx.type;
    const d = toDate_(tx.date);
    if (!d) throw new Error('Ongeldige datum.');
    const dateF = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 30)) / 864e5); // echte datum, zoals Sheets ze bewaart
    const n = v => (v === '' || v == null ? '' : num_(v));
    if (ty === 'buy' || ty === 'sell') {
      const tv = Object.keys(cfg.typeMap).find(k => cfg.typeMap[k] === ty);
      if (!tv) throw new Error('Geen waarde voor dit type gevonden in je sheet.');
      const vals = {};
      const C = cfg.cols;
      const put = (c, v) => { if (c && v !== '' && v != null) vals[c] = v; };
      put(C.date, dateF); put(C.type, tv); put(C.ticker, String(tx.ticker).toUpperCase()); put(C.name, tx.name);
      put(C.currency, tx.currency); put(C.fx, tx.currency !== 'EUR' ? n(tx.fx) : ''); put(C.qty, n(tx.qty)); put(C.price, n(tx.price));
      put(C.fees, n(tx.fees)); put(C.tob, n(tx.tob)); put(C.broker, sheetBroker('tx', tx.broker));
      const kind = (cfg.kindSpell || {})[tx.kind] || tx.kind; // zoals je het zelf schrijft in die kolom
      put(cfg.kindCol, kind);
      if (cfg.tobPctCol && tx.tobPct !== '' && tx.tobPct != null) vals[cfg.tobPctCol] = prev => { const o = num_(prev && prev[cfg.tobPctCol - 1]); return o > 0 && o < 0.05 ? Math.round(n(tx.tobPct) * 1e6) / 1e8 : n(tx.tobPct); };
      // formules komen van de laatste rij die er het best op lijkt: een verkoop rekent anders dan een aankoop
      const g = (r, c) => String((c && r[c - 1]) == null ? '' : r[c - 1]).trim();
      return appendRow(cfg.sheet, C.date, vals, r => (cfg.typeMap[g(r, C.type)] === ty ? 8 : 0) +
        (g(r, C.currency).toUpperCase() === String(tx.currency || 'EUR').toUpperCase() ? 4 : 0) +
        (brokerKey(g(r, C.broker)) === brokerKey(tx.broker) ? 2 : 0) + (g(r, cfg.kindCol) === kind ? 1 : 0));
    }
    if (ty === 'deposit' || ty === 'withdrawal') {
      if (!map.dep) throw new Error('Geen tabblad met stortingen gevonden.');
      const h = (await getValues([map.dep]))[0][0] || [];
      const a = n(tx.amount) * (ty === 'withdrawal' ? -1 : 1);
      const cD = col(h, DATE_RE) || 1;
      return appendRow(map.dep, cD, { [cD]: dateF, [col(h, /amount|bedrag/) || 2]: a, [col(h, /broker/) || 3]: sheetBroker('dep', tx.broker) });
    }
    if (ty === 'dividend') {
      if (!map.div) throw new Error('Geen tabblad met dividenden gevonden.');
      const [rows, tr] = await getValues([map.div, cfg.sheet]);
      const D = divCols(rows); // zelfde kolommen als bij het lezen
      const gross = n(tx.amount) || n(tx.qty) * n(tx.price), rv = n(tx.rv) || 0;
      const v = {}, cD = D.date;
      v[D.date] = dateF;
      v[D.net] = Math.round((gross - rv) * 100) / 100;
      v[D.gross] = gross;
      if (D.delta) v[D.delta] = Math.round(rv * 100) / 100;
      if (D.type) v[D.type] = 'Dividend';
      if (D.name) v[D.name] = tx.name || tx.ticker;
      if (D.broker) v[D.broker] = sheetBroker('div', tx.broker);
      if (D.kind) { // aandeel of ETF volgens Transactions, in de schrijfwijze van deze kolom; onbekend = leeg
        const own = readTx(cfg, tr).filter(t => t.kind && (t.ticker === String(tx.ticker || '').trim().toUpperCase() || (tx.name && norm(t.name) === norm(tx.name)))).pop();
        const k = own ? (/etf/i.test(own.kind) ? 'ETF' : 'Aandelen') : '';
        const seen = rows.slice(1).map(r => String(r[D.kind - 1] || '').trim()).filter(x => k && kindOf(x) === k);
        if (k) v[D.kind] = seen.pop() || (k === 'ETF' ? 'ETF' : 'Aandeel');
      }
      return appendRow(map.div, cD, v);
    }
    throw new Error('Onbekend type.');
  }
};

/* Rekent een cel echt iets uit? Een vaste datum of een som als =100/3 is gewoon een waarde van die ene rij. */
const isCalc = v => typeof v === 'string' && v.charAt(0) === '=' && !/^=\s*(DATE\([\d;, ]+\)|[\d.,+\-*\/() ]+)$/i.test(v);

/* Nieuwe rij onder de laatste rij met een datum. Neemt formules en opmaak over van de rij erboven, of van de laatste rij met
   de hoogste score. Schrijft nooit over een formule. Alles gaat in één opdracht: het lukt helemaal of er verandert niets. */
async function appendRow(title, dateCol, vals, score) {
  const info = await sheetList();
  const sh = info.sheets.find(s => s.title === title);
  if (!sh) throw new Error('Tabblad "' + title + '" niet gevonden.');
  const [rows, forms] = await Promise.all([getValues([title]).then(x => x[0]), getValues([title], 'FORMULA').then(x => x[0])]);
  let last = 0, from = 0, best = -1;
  rows.forEach((r, i) => {
    if (!cellDate(r[dateCol - 1])) return;
    last = i + 1;
    const p = score ? score(r) : 0;
    if (p >= best) { best = p; from = i + 1; }
  });
  const target = (last || Math.max(1, rows.length)) + 1;
  const width = Math.max((rows[0] || []).length, ...Object.keys(vals).map(Number));
  const src = from ? rows[from - 1] : [], srcF = from ? (forms[from - 1] || []) : [];
  const at = (c0, c1) => ({ sheetId: sh.id, startRowIndex: target - 1, endRowIndex: target, startColumnIndex: c0, endColumnIndex: c1 });
  const reqs = [], blank = [];
  if (last) {
    reqs.push({ insertDimension: { range: { sheetId: sh.id, dimension: 'ROWS', startIndex: target - 1, endIndex: target }, inheritFromBefore: true } });
    reqs.push({ copyPaste: { source: { sheetId: sh.id, startRowIndex: from - 1, endRowIndex: from, startColumnIndex: 0, endColumnIndex: width }, destination: at(0, width), pasteType: 'PASTE_NORMAL' } });
  }
  for (let c = 1; c <= width; c++) {
    if (isCalc(srcF[c - 1])) continue;
    let v = typeof vals[c] === 'function' ? vals[c](from ? src : null) : vals[c];
    if (v === undefined || v === null) v = '';
    if (v === '' && String(src[c - 1] == null ? '' : src[c - 1]).trim()) blank.push(String((rows[0] || [])[c - 1] || 'kolom ' + c).replace(/\s+/g, ' ').trim());
    reqs.push({ updateCells: { range: at(c - 1, c), rows: [{ values: [v === '' ? {} : { userEnteredValue: typeof v === 'number' ? { numberValue: v } : { stringValue: String(v) } }] }], fields: 'userEnteredValue' } });
  }
  if (typeof src[dateCol - 1] !== 'number') reqs.push({ repeatCell: { range: at(dateCol - 1, dateCol), cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd/mm/yyyy' } } }, fields: 'userEnteredFormat.numberFormat' } });
  await gfetch(API + sid() + ':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: reqs }) });
  return { row: target, sheet: title, blank };
}

/* Kolommen met een formule in de laatste rij, en in de laatste aankoop en verkoop apart. */
async function formulaCols(cfg) {
  const f = (await getValues([cfg.sheet], 'FORMULA'))[0] || [];
  const out = {};
  for (let i = f.length - 1; i >= cfg.headerRow && !(out.last && out.buy && out.sell); i--) {
    const r = f[i] || [];
    if (r.filter(x => x !== '' && x != null).length < 3) continue;
    const o = {};
    r.forEach((v, c) => { if (isCalc(v)) o[c + 1] = true; });
    const ty = (cfg.typeMap || {})[String(r[cfg.cols.type - 1] == null ? '' : r[cfg.cols.type - 1]).trim()];
    if (!out.last) out.last = o;
    if (ty && !out[ty]) out[ty] = o;
  }
  const l = out.last || {};
  return { last: l, buy: out.buy || l, sell: out.sell || l };
}
function sig(txs) { return uniq_(txs.map(t => t.broker)).sort().join(',') + ':' + txs.length + ':' + txs.filter(t => t.type === 'buy' || t.type === 'sell').map(t => t.key + t.ticker + t.qty).join('').length; }

/* Waarde-evolutie opbouwen uit transacties + historische slotkoersen (zelfde logica als vroeger). */
async function rebuildHistory() {
  const { cfg, txs } = await readAll();
  const trades = txs.filter(t => t.type === 'buy' || t.type === 'sell');
  if (!trades.length) return false;
  const meta = ls.get('meta', {});
  const tickers = uniq_(trades.map(t => t.ticker));
  const ysym = {};
  tickers.forEach(t => { ysym[t] = yahooSymbol_(t, meta); });
  const start = trades[0].date;
  const data = await fetchHist(tickers.map(t => ysym[t]), start);
  const instCur = {}, last = ls.get('lastQuotes', {});
  tickers.forEach(t => { const d = data[ysym[t]]; if (d) { instCur[t] = d.currency; last[t] = { p: d.price, c: d.currency }; } else if (last[t]) instCur[t] = last[t].c; });
  ls.set('lastQuotes', last);
  const curs = uniq_(txs.map(t => t.currency).concat(tickers.map(t => instCur[t])).filter(c => c && c !== 'EUR'));
  const fxd = await fetchHist(curs.map(c => 'EUR' + c + '=X'), start);
  const fxSeries = {};
  curs.forEach(c => { const d = fxd['EUR' + c + '=X']; if (d) fxSeries[c] = d.closes; });
  prep(txs, cfg, fxSeries, instCur, null, null);

  const atOrBefore = (s, k) => { if (!s) return 0; let v = 0; Object.keys(s).sort().forEach(x => { if (x <= k) v = s[x]; }); return v; };
  const photo = {};
  tickers.forEach(t => {
    const close = atOrBefore((data[ysym[t]] || {}).closes, PHOTO_DAY);
    if (!close) return;
    const cur = instCur[t] || 'EUR', f = cur === 'EUR' ? 1 : atOrBefore(fxSeries[cur], PHOTO_DAY);
    if (f) photo[t] = Math.round(close / f * 10000) / 10000;
  });

  const days = [], today = new Date(), recent = new Date(today.getTime() - 400 * 864e5);
  for (let d = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 12); d <= today; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12)) {
    const wd = d.getDay();
    if (wd === 0 || wd === 6) continue;
    if (d < recent && wd !== 5) continue;
    days.push(key_(d));
  }
  const allKeys = uniq_([].concat.apply([], tickers.map(t => Object.keys((data[ysym[t]] || {}).closes || {})))
    .concat([].concat.apply([], curs.map(c => Object.keys(fxSeries[c] || {})))).concat(days).concat(trades.map(t => t.key))).sort();
  const daySet = {};
  days.forEach(k => { daySet[k] = true; });
  const brokers = uniq_(trades.map(t => t.broker));
  const scopeNames = ['ALL'].concat(brokers);
  const state = {};
  scopeNames.forEach(s => { state[s] = { hold: {}, i: 0, txs: s === 'ALL' ? trades : trades.filter(t => t.broker === s) }; });
  const lastClose = {}, lastFx = {}, scopes = {};
  allKeys.forEach(k => {
    tickers.forEach(t => { const c = ((data[ysym[t]] || {}).closes || {})[k]; if (c) lastClose[t] = c; });
    curs.forEach(c => { const f = (fxSeries[c] || {})[k]; if (f) lastFx[c] = f; });
    scopeNames.forEach(s => {
      const st = state[s];
      while (st.i < st.txs.length && st.txs[st.i].key <= k) {
        const t = st.txs[st.i++];
        const h = st.hold[t.ticker] || (st.hold[t.ticker] = { qty: 0, cost: 0 });
        if (!lastClose[t.ticker]) lastClose[t.ticker] = t.price;
        applyTrade_(h, t, null);
      }
      if (!daySet[k]) return;
      let v = 0, inv = 0;
      Object.keys(st.hold).forEach(t => {
        const h = st.hold[t];
        if (h.qty <= 0) return;
        const cur = instCur[t] || 'EUR', r = cur === 'EUR' ? 1 : (lastFx[cur] ? 1 / lastFx[cur] : 1);
        v += h.qty * (lastClose[t] || 0) * r;
        inv += h.cost;
      });
      if (v > 0 || inv > 0) (scopes[s] || (scopes[s] = [])).push([k, Math.round(v * 100) / 100, Math.round(inv * 100) / 100]);
    });
  });
  const now = new Date();
  ls.set('hist', { scopes, fx: fxSeries, photo, sig: sig(txs), updated: key_(now) + ' ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') });
  return true;
}
