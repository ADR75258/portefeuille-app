/* Rekenkern: overgenomen uit de Apps Script-versie (gemiddelde kostprijs, XIRR, meerwaardetaks). */
function key_(d) { const z = new Date(d.getTime() - d.getTimezoneOffset() * 6e4); return z.toISOString().slice(0, 10); }
const FIELDS = [
  { key: 'date', label: 'Datum', req: true },
  { key: 'broker', label: 'Broker (Bolero / Saxo)', req: true },
  { key: 'type', label: 'Type transactie', req: true },
  { key: 'ticker', label: 'Ticker (bv. EPA:CW8)', req: true },
  { key: 'name', label: 'Naam' },
  { key: 'qty', label: 'Aantal', req: true },
  { key: 'price', label: 'Koers per stuk' },
  { key: 'currency', label: 'Munt (EUR / USD)' },
  { key: 'fx', label: 'Wisselkoers' },
  { key: 'fees', label: 'Transactiekosten' },
  { key: 'tob', label: 'Beurstaks (TOB)' },
  { key: 'rv', label: 'Roerende voorheffing' },
  { key: 'amount', label: 'Bedrag (dividend / storting / opname)' }
];
const TYPES = ['buy', 'sell', 'dividend', 'deposit', 'withdrawal', 'ignore'];
function num_(v) {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  if (v === null || v === undefined || v === '') return 0;
  let s = String(v).replace(/[^\d,.\-]/g, '');
  if (!s) return 0;
  if (s.indexOf(',') > -1 && s.indexOf('.') > -1) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else {
    s = s.replace(',', '.');
  }
  const n = parseFloat(s);
  return isFinite(n) ? n : 0;
}

function toDate_(v) {
  if (v instanceof Date && !isNaN(v)) return v;
  const s = String(v || '').trim();
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    return new Date(y, Number(m[2]) - 1, Number(m[1]), 12);
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return null;
}
function yahooSymbol_(ticker, meta) {
  if (meta[ticker] && meta[ticker].yahoo) return meta[ticker].yahoo;
  const p = ticker.split(':');
  const ex = p.length > 1 ? p[0] : '';
  const sym = p.length > 1 ? p[1] : p[0];
  const suf = {
    EPA: '.PA', AMS: '.AS', EBR: '.BR', ELI: '.LS', BIT: '.MI', ETR: '.DE', FRA: '.F', LON: '.L',
    SWX: '.SW', VTX: '.SW', BME: '.MC', STO: '.ST', CPH: '.CO', HEL: '.HE', OSL: '.OL', TSE: '.TO',
    ASX: '.AX', HKG: '.HK', TYO: '.T', VIE: '.VI', WSE: '.WA'
  }[ex];
  return sym.replace(/\./g, '-') + (suf || '');
}
function fxAt_(series, k) {
  if (!series) return 0;
  if (series[k]) return series[k];
  const keys = Object.keys(series).sort();
  let v = 0;
  for (let i = 0; i < keys.length; i++) {
    if (keys[i] > k) break;
    v = series[keys[i]];
  }
  return v || (keys.length ? series[keys[0]] : 0);
}

/** Zet op elke transactie de munt en de omrekening naar EUR. */
function prepTx_(txs, cfg, fxSeries, instCur, fxNow, warn) {
  txs.forEach(t => {
    t.cur = t.currency || instCur[t.ticker] || 'EUR';
    if (t.cur === 'EUR') t.eur = 1;
    else if (t.fx > 0) t.eur = cfg.fxMode === 'eurPerForeign' ? t.fx : 1 / t.fx;
    else {
      const r = fxAt_(fxSeries[t.cur], t.key) || (fxNow && fxNow[t.cur]) || 0;
      if (r) t.eur = 1 / r;
      else { t.eur = 1; warn && warn.push('Geen wisselkoers voor ' + t.cur + ' (rij ' + t.row + ').'); }
    }
    t.costEur = cfg.costsInEur === false ? t.eur : 1;
  });
}

/** Past een aankoop/verkoop toe op een positie (gemiddelde-kostprijsmethode). */
function applyTrade_(h, t, warn) {
  const gross = t.qty * t.price * t.eur;
  const extra = (t.fees + t.tob) * t.costEur;
  if (t.type === 'buy') {
    h.qty += t.qty;
    h.cost += gross + extra;
    h.costLocal = (h.costLocal || 0) + t.qty * t.price;
    return { cash: -(gross + extra) };
  }
  if (t.qty > h.qty + 1e-9 && warn) warn.push('Verkoop van meer ' + t.ticker + ' dan in bezit (rij ' + t.row + ').');
  const q = Math.min(t.qty, h.qty);
  const basis = h.qty > 0 ? (h.cost / h.qty) * q : 0;
  if (h.qty > 0) h.costLocal = (h.costLocal || 0) - (h.costLocal || 0) / h.qty * q;
  h.qty -= q;
  h.cost -= basis;
  if (h.qty < 1e-9) { h.qty = 0; h.cost = 0; h.costLocal = 0; }
  const proceeds = gross - extra;
  return { cash: proceeds, basis: basis, proceeds: proceeds, q: q };
}

function xirr_(flows) {
  if (flows.length < 2 || !flows.some(f => f[1] > 0) || !flows.some(f => f[1] < 0)) return null;
  const t0 = flows[0][0].getTime();
  if ((flows[flows.length - 1][0].getTime() - t0) / 864e5 < 30) return null;
  const yrs = flows.map(f => (f[0].getTime() - t0) / 31557600000);
  const npv = r => flows.reduce((s, f, i) => s + f[1] / Math.pow(1 + r, yrs[i]), 0);
  let lo = -0.99, hi = 10, flo = npv(lo);
  if (flo * npv(hi) > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2, fm = npv(mid);
    if (Math.abs(fm) < 1e-6) return mid;
    if (flo * fm < 0) hi = mid; else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

function calc_(txs, px, meta, warn) {
  const hold = {}, posDiv = {}, sales = [], divs = [];
  const tot = { realized: 0, dividends: 0, fees: 0, taxes: 0, deposits: 0, withdrawals: 0 };
  const flows = [];
  txs.forEach(t => {
    if (t.type === 'buy' || t.type === 'sell') {
      const h = hold[t.ticker] || (hold[t.ticker] = { qty: 0, cost: 0, costLocal: 0, name: '', brokers: {}, trades: [] });
      if (t.name) h.name = t.name;
      h.brokers[t.broker] = true;
      h.trades.push([t.key, t.type, t.price, t.qty]);
      tot.fees += t.fees * t.costEur;
      tot.taxes += t.tob * t.costEur;
      const r = applyTrade_(h, t, warn);
      flows.push([t.date, r.cash]);
      if (t.type === 'sell') {
        sales.push({ key: t.key, ticker: t.ticker, name: h.name || t.ticker, broker: t.broker, qty: t.qty, price: t.price, cur: t.cur,
          proceeds: r.proceeds, basis: r.basis, pl: r.proceeds - r.basis });
        tot.realized += r.proceeds - r.basis;
      }
    } else if (t.type === 'dividend') {
      const gross = (t.amount || t.qty * t.price) * t.eur;
      const rv = t.rv * t.costEur;
      const net = t.dividendGross === false ? gross : gross - rv;
      tot.dividends += net;
      tot.taxes += rv;
      tot.fees += t.fees * t.costEur;
      if (t.ticker) posDiv[t.ticker] = (posDiv[t.ticker] || 0) + net;
      divs.push({ key: t.key, ticker: t.ticker, name: t.name || (hold[t.ticker] && hold[t.ticker].name) || t.ticker || 'Onbekend',
        broker: t.broker, gross: t.dividendGross === false ? net + rv : gross, rv: rv, net: net,
        kind: t.dkind || 'Onbekend', refund: !!t.refund, noGross: !!t.noGross, noNet: !!t.noNet });
      flows.push([t.date, net - t.fees * t.costEur]);
    } else if (t.type === 'deposit') {
      tot.deposits += (t.amount || t.qty * t.price) * t.eur;
    } else if (t.type === 'withdrawal') {
      tot.withdrawals += (t.amount || t.qty * t.price) * t.eur;
    }
  });

  const positions = [];
  let value = 0, cost = 0, dayBase = 0, dayChg = 0;
  Object.keys(hold).forEach(tk => {
    const h = hold[tk];
    if (h.qty <= 1e-9) return;
    const p = px(tk);
    const v = p.price ? h.qty * p.price * p.eurRate : h.cost;
    const m = meta[tk] || {};
    const pos = {
      ticker: tk, name: h.name || p.name || tk, qty: h.qty, price: p.price, cur: p.cur,
      value: v, cost: h.cost, pl: v - h.cost, plPct: h.cost ? (v - h.cost) / h.cost : 0,
      chg: p.chg, dividends: posDiv[tk] || 0, brokers: Object.keys(h.brokers),
      avgLocal: h.qty ? h.costLocal / h.qty : 0, trades: h.trades,
      sector: m.sector || '', yahoo: m.yahoo || '', photo: m.photo || 0, stale: !p.price
    };
    if (!p.price) warn.push('Geen koers voor ' + tk + ', waarde = aankoopwaarde.');
    if (typeof p.chg === 'number') { dayChg += v - v / (1 + p.chg / 100); dayBase += v / (1 + p.chg / 100); }
    value += v; cost += h.cost;
    positions.push(pos);
  });
  positions.sort((a, b) => b.value - a.value);

  const now = new Date();
  if (value > 0) flows.push([now, value]);
  flows.sort((a, b) => a[0] - b[0]);

  const alloc = { sector: {}, currency: {} };
  positions.forEach(p => {
    const add = (o, k) => { o[k] = (o[k] || 0) + p.value; };
    add(alloc.sector, p.sector || 'Niet ingesteld');
    add(alloc.currency, p.cur || 'EUR');
  });
  sales.reverse();
  divs.reverse();

  return {
    totals: {
      value: value, cost: cost, unreal: value - cost, unrealPct: cost ? (value - cost) / cost : 0,
      realized: tot.realized, dividends: tot.dividends, fees: tot.fees, taxes: tot.taxes,
      deposits: tot.deposits, withdrawals: tot.withdrawals,
      total: value - cost + tot.realized + tot.dividends,
      dayChg: dayChg, dayPct: dayBase ? dayChg / dayBase : null,
      xirr: xirr_(flows)
    },
    positions: positions,
    sales: sales,
    dividends: divs,
    alloc: alloc
  };
}
const TAX_START = '2026-01-01', PHOTO_DAY = '2025-12-31', PHOTO_OPTION_END = '2030-12-31';
function tax_(txs, px, meta, photoAuto, cfgTax, warn) {
  const lots = {}, years = {};
  const Y = y => years[y] || (years[y] = { gains: 0, losses: 0, sales: [], byBroker: {} });
  const photoOf = tk => (meta[tk] && Number(meta[tk].photo) > 0 ? Number(meta[tk].photo) : (photoAuto[tk] || 0));
  const missing = {};
  const fiscal = (lot, perShare, saleKey, tk) => {
    const sale = lot.q * perShare, orig = lot.q * lot.p;
    if (lot.k >= TAX_START) return { gain: sale - orig, acq: orig, how: 'aankoop' };
    const ph = photoOf(tk);
    if (!ph) { missing[tk] = true; return { gain: sale - orig, acq: orig, how: 'aankoop' }; }
    const photo = lot.q * ph;
    if (photo >= orig || saleKey > PHOTO_OPTION_END) return { gain: sale - photo, acq: photo, how: 'foto 31/12/2025' };
    return { gain: Math.max(0, sale - orig), acq: orig, how: 'aankoop (historisch verlies = 0)' };
  };

  txs.forEach(t => {
    if (t.type !== 'buy' && t.type !== 'sell') return;
    const id = t.broker + '|' + t.ticker;
    const L = lots[id] || (lots[id] = []);
    const pps = t.price * t.eur; // EUR per stuk, zonder kosten
    if (t.type === 'buy') { L.push({ q: t.qty, p: pps, k: t.key }); return; }
    let left = t.qty;
    const parts = [];
    while (left > 1e-9 && L.length) {
      const q = Math.min(left, L[0].q);
      parts.push({ q: q, p: L[0].p, k: L[0].k });
      L[0].q -= q; left -= q;
      if (L[0].q <= 1e-9) L.shift();
    }
    if (t.key < TAX_START) return;
    const y = Y(t.key.slice(0, 4));
    let gain = 0, acq = 0;
    const hows = {};
    parts.forEach(pt => { const f = fiscal(pt, pps, t.key, t.ticker); gain += f.gain; acq += f.acq; hows[f.how] = true; });
    if (gain >= 0) y.gains += gain; else y.losses -= gain;
    y.byBroker[t.broker] = (y.byBroker[t.broker] || 0) + gain;
    y.sales.push({ key: t.key, ticker: t.ticker, broker: t.broker, qty: t.qty, sale: t.qty * pps, acq: acq, gain: gain, how: Object.keys(hows).join(' + ') });
  });

  // latente fiscale meerwaarde op je huidige posities
  let latent = 0;
  const today = key_(new Date());
  Object.keys(lots).forEach(id => {
    const tk = id.slice(id.indexOf('|') + 1);
    const p = px(tk);
    if (!p.price) return;
    lots[id].forEach(lot => { latent += fiscal(lot, p.price * p.eurRate, today, tk).gain; });
  });
  Object.keys(missing).forEach(tk => warn.push('Geen koers op 31/12/2025 voor ' + tk + ': voor de meerwaardetaks is de aankoopprijs gebruikt. Vul de fotowaarde in bij de positie.'));

  const thisYear = Number(today.slice(0, 4));
  const last = Math.max(thisYear, ...Object.keys(years).map(Number));
  const out = [];
  let carry = 0;
  for (let yr = 2026; yr <= last; yr++) {
    const d = years[yr] || { gains: 0, losses: 0, sales: [], byBroker: {} };
    const base = Number(cfgTax.base[yr]) || Number(cfgTax.base[yr - 1]) || 10000;
    const net = Math.max(0, d.gains - d.losses);
    const exempt = base + carry;
    const taxable = Math.max(0, net - exempt);
    const tax = taxable * cfgTax.rate;
    let withheld = 0;
    Object.keys(d.byBroker).forEach(b => { if (cfgTax.optIn[b]) withheld += Math.max(0, d.byBroker[b]) * cfgTax.rate; });
    out.push({ year: yr, gains: d.gains, losses: d.losses, net: net, base: base, carry: carry, exempt: exempt,
      taxable: taxable, tax: tax, withheld: withheld, balance: tax - withheld, remaining: Math.max(0, exempt - net),
      sales: d.sales.reverse() });
    const usedCarry = Math.max(0, Math.min(carry, net - base));
    carry = Math.min(5000, carry - usedCarry + Math.max(0, 1000 - net));
  }
  return { years: out.reverse(), latent: latent, rate: cfgTax.rate, optIn: cfgTax.optIn };
}
function uniq_(a) { const s = {}; return a.filter(x => x && !s[x] && (s[x] = true)); }
