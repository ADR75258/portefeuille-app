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
const TAX_RATE = 0.10, BASE_EXEMPT = 10000, CARRY_STEP = 1000, CARRY_YEARS = 5;
/* Meerwaardebelasting (circulaire 2026/C/74). Prijzen in EUR, zonder kosten of taksen; FIFO per effectenrekening.
   Gekocht vóór 2026: startpunt is de koers op 31/12/2025. Tot eind 2030 mag een hogere gemiddelde aankoopprijs
   de winst verlagen tot 0, maar nooit een verlies maken.
   oldRows = lijnen uit Old portfolio: die bepalen welke verkopen meetellen (zonder dat tabblad: alle verkopen uit Transactions). */
function tax_(txs, px, meta, photoAuto, cfgTax, warn, oldRows) {
  const lots = {}, sold = [], years = {}, missing = {};
  const photoOf = tk => (meta[tk] && Number(meta[tk].photo) > 0 ? Number(meta[tk].photo) : (photoAuto[tk] || 0));
  const fiscal = (lot, pps, saleKey, tk) => {
    const r = (start, how, gain, std) => ({ q: lot.q, k: lot.k, p: lot.p, h: lot.h || 0, hq: lot.hq || 0, o: lot.o, c: lot.c, n: lot.n, oq: lot.oq, ph: lot.k < TAX_START ? photoOf(tk) : 0, start: start, how: how, gain: gain, std: std === undefined ? gain : std });
    if (lot.k >= TAX_START) return r(lot.p, 'aankoopprijs', lot.q * (pps - lot.p));
    const ph = photoOf(tk);
    if (!ph) { missing[tk] = true; return r(lot.p, 'aankoopprijs, koers 31/12/2025 ontbreekt', lot.q * (pps - lot.p)); }
    const std = lot.q * (pps - ph);
    if (std > 0 && lot.h > ph && saleKey <= PHOTO_OPTION_END) return r(lot.h, 'gemiddelde aankoopprijs vóór 2026', Math.max(0, lot.q * (pps - lot.h)), std);
    return r(ph, 'koers 31/12/2025', std);
  };
  // gemiddelde aankoopprijs van de stuks die op 31/12/2025 nog in portefeuille zaten
  let lotNr = 0;
  const round = {}; // ronde per broker en aandeel: van eerste aankoop tot alles verkocht is
  let snapped = false;
  const heldThen = []; // bezit op 31/12/2025 per broker
  const snap = () => {
    if (snapped) return;
    snapped = true;
    // keuze van de gebruiker: gemiddelde per effectenrekening, net als FIFO (circulaire nr. 144); nr. 168 zegt niet uitdrukkelijk of rekeningen samengaan
    Object.keys(lots).forEach(id => {
      const tk = id.slice(id.indexOf('|') + 1), q = lots[id].reduce((s, l) => s + l.q, 0), h = lots[id].reduce((s, l) => s + l.q * l.p, 0) / q;
      lots[id].forEach(l => { l.h = h; l.hq = q; });
      if (q > 1e-9) heldThen.push({ ticker: tk, broker: id.slice(0, id.indexOf('|')), qty: q, h: h, ph: photoOf(tk) });
    });
  };

  txs.forEach(t => {
    if (t.type !== 'buy' && t.type !== 'sell') return;
    if (t.key >= TAX_START) snap();
    const id = t.broker + '|' + t.ticker, L = lots[id] || (lots[id] = []);
    const pps = t.price * t.eur; // EUR per stuk, zonder kosten
    if (t.type === 'buy') { L.push({ q: t.qty, p: pps, k: t.key, o: t.price, c: t.cur, n: ++lotNr, oq: t.qty }); return; }
    let left = t.qty;
    const parts = [];
    const take = X => {
      while (left > 1e-9 && X.length) {
        const q = Math.min(left, X[0].q);
        parts.push(Object.assign({}, X[0], { q: q }));
        X[0].q -= q; left -= q;
        if (X[0].q <= 1e-9) X.shift();
      }
    };
    take(L);
    // aankoop staat bij een andere broker (bv. na een overdracht van je effecten)
    Object.keys(lots).forEach(o => { if (o !== id && o.slice(o.indexOf('|') + 1) === t.ticker) take(lots[o]); });
    const cyc = id + '#' + (round[id] || 0) + '#' + t.key.slice(0, 4);
    if (!L.length) round[id] = (round[id] || 0) + 1;
    if (t.key < TAX_START) return;
    const ps = parts.map(p => fiscal(p, pps, t.key, t.ticker)), sum = f => ps.reduce((s, p) => s + p[f], 0);
    if (left > 1e-6) warn.unshift('Meerwaardetaks: voor ' + t.ticker + ' (' + t.broker + ', ' + t.key + ') staan er minder aankopen dan verkopen in Transactions. ' + Math.round(left * 1e4) / 1e4 + ' stuks hebben geen aankoop.');
    sold.push({ cyc: cyc, key: t.key, name: t.name || '', net: t.qty * pps - ((t.fees || 0) + (t.tob || 0)) * (t.costEur || 1), ticker: t.ticker, broker: t.broker, qty: t.qty, price: t.price, cur: t.cur, pps: pps, sale: t.qty * pps, gain: sum('gain'), std: sum('std'), parts: ps, photo: Number((meta[t.ticker] || {}).photo) || 0, missingQty: left > 1e-6 ? left : 0 });
  });
  snap();
  const linked = oldRows ? linkOld_(oldRows, sold, fiscal) : { lines: sold, extra: [] };
  // deelverkoop van een aandeel dat je nog hebt: hoort niet in Old portfolio, telt wel mee
  const held = tk => Object.keys(lots).some(id => id.slice(id.indexOf('|') + 1) === tk && lots[id].length);
  linked.extra.filter(x => held(x.ticker)).forEach(x => { x.partial = true; linked.lines.push(x); });
  linked.extra = linked.extra.filter(x => !x.partial);
  linked.lines.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  const byYear = {};
  linked.lines.forEach(s => { const y = s.key.slice(0, 4); (byYear[y] || (byYear[y] = [])).push(s); });
  splitSales_(linked.lines).forEach(s => { const y = s.key.slice(0, 4); (years[y] || (years[y] = [])).push(s); });

  // ongerealiseerd: wat je nu nog bezit, tegen de koers van vandaag
  const today = key_(new Date()), open = [], noPrice = [];
  Object.keys(lots).forEach(id => {
    if (!lots[id].length) return;
    const tk = id.slice(id.indexOf('|') + 1), p = px(tk);
    if (!p.price) { noPrice.push(tk); return; }
    const pps = p.price * p.eurRate, ps = lots[id].map(lot => fiscal(lot, pps, today, tk)), qty = ps.reduce((s, x) => s + x.q, 0);
    open.push({ ticker: tk, broker: id.slice(0, id.indexOf('|')), qty: qty, pps: pps, value: qty * pps, gain: ps.reduce((s, x) => s + x.gain, 0), costGain: ps.reduce((s, x) => s + x.q * (pps - x.p), 0), noPhoto: ps.some(x => x.k < TAX_START && !x.ph), parts: ps, photo: Number((meta[tk] || {}).photo) || 0 });
  });
  open.sort((a, b) => b.gain - a.gain);
  Object.keys(missing).forEach(tk => warn.push('Geen koers op 31/12/2025 voor ' + tk + ': de meerwaardetaks klopt nog niet voor dit aandeel. Vul de koers in bij de positie of bij de verkoop op de pagina Taks.'));

  const last = Math.max(Number(today.slice(0, 4)), ...Object.keys(years).map(Number));
  const out = [];
  let base = BASE_EXEMPT, pots = []; // overgedragen vrijstelling per jaar van herkomst, oudste eerst
  for (let yr = 2026; yr <= last; yr++) {
    const sales = years[yr] || [];
    if (yr > 2026) base = Math.max(base, Number((cfgTax.base || {})[yr]) || 0); // 2026 is het eerste jaar: altijd 10.000, niets overgedragen. Daarna indexering: een ingevuld bedrag geldt ook voor de volgende jaren, nooit onder 10.000
    pots = pots.filter(p => yr - p.y <= CARRY_YEARS);
    const gains = sales.reduce((s, x) => s + Math.max(0, x.gain), 0), losses = sales.reduce((s, x) => s + Math.max(0, -x.gain), 0);
    const result = gains - losses, net = Math.max(0, result);
    const carry = pots.reduce((s, p) => s + p.a, 0), exempt = base + carry;
    // eerst de overgedragen vrijstelling, daarna pas de basisvrijstelling
    const usedCarry = Math.min(carry, net), usedBase = Math.min(base, net - usedCarry);
    let u = usedCarry;
    pots.forEach(p => { const x = Math.min(p.a, u); p.a -= x; u -= x; });
    const added = Math.max(0, CARRY_STEP - usedBase);
    pots = pots.concat({ y: yr, a: added }).filter(p => p.a > 1e-9);
    const next = pots.filter(p => yr + 1 - p.y <= CARRY_YEARS).reduce((s, p) => s + p.a, 0);
    const taxable = Math.max(0, net - exempt);
    out.push({ year: yr, gains: gains, losses: losses, result: result, net: net, base: base, carry: carry, exempt: exempt,
      usedCarry: usedCarry, usedBase: usedBase, added: added, nextCarry: next, taxable: taxable, tax: taxable * TAX_RATE,
      remaining: Math.max(0, exempt - net), extra: linked.extra.filter(x => x.key.slice(0, 4) === String(yr)), histCut: sales.reduce((s, x) => s + x.std - x.gain, 0), sales: sales.slice().reverse(), rows: byYear[yr] || [] });
  }
  // zonder koers op 31/12/2025 is de meerwaarde niet te berekenen: niet meetellen in plaats van een te hoog bedrag tonen
  const known = open.filter(x => !x.noPhoto);
  const uGains = known.reduce((s, x) => s + Math.max(0, x.gain), 0), uLosses = known.reduce((s, x) => s + Math.max(0, -x.gain), 0);
  const now = out.find(y => String(y.year) === today.slice(0, 4));
  const ifAll = now ? Math.max(0, now.result + uGains - uLosses - now.exempt) * TAX_RATE : 0; // taks als je vandaag alles verkoopt
  // komende jaren: vrijstelling als je verder niets realiseert
  const ahead = [];
  let ab = base, ap = pots.map(p => ({ y: p.y, a: p.a }));
  for (let yr = last + 1; yr <= last + 5; yr++) {
    ab = Math.max(ab, Number((cfgTax.base || {})[yr]) || 0);
    ap = ap.filter(p => yr - p.y <= CARRY_YEARS);
    ahead.push({ year: yr, exempt: ab + ap.reduce((s, p) => s + p.a, 0) });
    ap.push({ y: yr, a: CARRY_STEP });
  }
  return { ahead: ahead, years: out.reverse(), baseSet: cfgTax.base || {}, rate: TAX_RATE, held: heldThen, open: { list: open, gains: uGains, losses: uLosses, result: uGains - uLosses, costGain: known.reduce((s, x) => s + x.costGain, 0), noPhoto: uniq_(open.filter(x => x.noPhoto).map(x => x.ticker)), taxIfAll: ifAll, noPrice: uniq_(noPrice) } };
}
/* Eén lijn per ronde (van eerste aankoop tot alles verkocht is) en per jaar, met daarin elke verkoop apart in sells.
   Meerdere lijnen uit Old portfolio voor dezelfde verkoop komen samen. */
function splitSales_(lines) {
  const out = [], seen = new Map(), all = [];
  lines.forEach(l => {
    if (!l.per) { all.push(l); return; }
    l.per.forEach(e => {
      const a = seen.get(e.x);
      if (!a) { seen.set(e.x, e); all.push(e); return; }
      ['qty', 'sale', 'gain', 'std', 'missingQty', 'missGain'].forEach(f => { a[f] += e[f]; });
      a.pps = a.sale / a.qty; a.diffs = a.diffs.concat(e.diffs);
      e.parts.forEach(p => {
        const m = a.parts.find(z => z.n === p.n && z.how === p.how);
        if (!m) { a.parts.push(p); return; }
        const q = m.q + p.q;
        ['p', 'start'].forEach(f => { m[f] = (m[f] * m.q + p[f] * p.q) / q; });
        m.q = q; m.gain += p.gain; m.std += p.std;
      });
    });
  });
  const rounds = {};
  all.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0)).forEach(e => {
    if (e.noTx || !e.cyc) { out.push(e); return; }
    let g = rounds[e.cyc];
    if (!g) { g = rounds[e.cyc] = Object.assign({}, e, { qty: 0, sale: 0, gain: 0, std: 0, missingQty: 0, missGain: 0, parts: [], sells: [], diffs: [], partial: true }); out.push(g); }
    ['qty', 'sale', 'gain', 'std', 'missingQty', 'missGain'].forEach(f => { g[f] += e[f] || 0; });
    g.key = e.key; g.pps = g.sale / g.qty; g.partial = g.partial && !!e.partial; g.row = g.row || e.row; g.sells.push(e);
    g.parts = g.parts.concat(e.parts);
    (e.diffs || []).forEach(d => { if (!g.diffs.some(z => z.row === d.row)) g.diffs.push(d); });
  });
  return out.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
}
/* Koppelt elke lijn uit Old portfolio (vanaf 2026) aan de verkoop of verkopen van dat aandeel in dat jaar in Transactions:
   daar staan het aantal, de datums en de prijs zonder kosten. extra = verkopen zonder lijn in Old portfolio. */
function linkOld_(rows, sold, fiscal) {
  const near = (a, b) => Math.abs(a - b) <= 0.01 * Math.max(Math.abs(a), Math.abs(b), 1);
  const n = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(), sym = t => String(t || '').split(':').pop().trim().toUpperCase();
  const used = new Set(), lines = [], groups = {}, later = [];
  const line = (r, list, w) => {
    const sum = f => list.reduce((s, x) => s + x[f], 0) * w;
    const base = { row: r.row, name: r.name, basis: r.basis, proceeds: r.proceeds, ticker: r.ticker || (list[0] || {}).ticker || '' };
    list.forEach(x => used.add(x));
    const ok = list.filter(x => x.parts.length);
    if (!ok.length) { lines.push(Object.assign(base, { key: list.length ? list[0].key : r.key, broker: r.broker, qty: 0, pps: 0, sale: r.proceeds, gain: r.pl, std: r.pl, parts: [], photo: 0, missingQty: 0, noTx: true })); return; }
    // stuks zonder aankoop in Transactions: hun deel van verkoop min aankoop uit Old portfolio
    const qty = sum('qty'), sale0 = sum('sale'), missing = sum('missingQty'), miss = r.pl * missing / qty;
    const raw = [].concat(...list.map(x => x.parts.map(p => ({ x: x, p: p })))), buy0 = raw.reduce((s, o) => s + o.p.q * w * o.p.p, 0);
    // bedragen zonder kosten uit Old portfolio tellen als ze (op afronding na) bij Transactions passen; anders blijft Transactions gelden en wordt het gemeld
    const okS = !r.ex || near(sale0, r.proceeds), okB = !r.ex || missing > 0 || near(buy0, r.basis);
    const fs = r.ex && okS ? r.proceeds / sale0 : 1, fb = r.ex && okB && !missing && buy0 && raw.every(o => o.p.k >= TAX_START) ? r.basis / buy0 : 1;
    const parts = raw.map(o => fiscal({ q: o.p.q * w, k: o.p.k, p: o.p.p * fb, h: o.p.h, hq: o.p.hq, o: o.p.o, c: o.p.c, n: o.p.n, oq: o.p.oq }, o.x.pps * fs, o.x.key, o.x.ticker));
    const flags = { diffSale: okS ? 0 : sale0, diffBuy: okB ? 0 : buy0 };
    const diffs = okS && okB ? [] : [Object.assign({ row: r.row, basis: r.basis, proceeds: r.proceeds, sells: list.length }, flags)];
    const per = list.map(x => {
      const ps = parts.filter((p, i) => raw[i].x === x), mq = x.missingQty * w, mg = r.pl * mq / qty;
      return Object.assign({}, base, { diffs: diffs, cyc: x.cyc, x: x, ticker: x.ticker, key: x.key, broker: x.broker, qty: x.qty * w, price: x.price, cur: x.cur, pps: x.pps * fs, sale: x.sale * w * fs, gain: ps.reduce((s, p) => s + p.gain, 0) + mg, std: ps.reduce((s, p) => s + p.std, 0) + mg, parts: ps, photo: x.photo, missingQty: mq, missGain: mg });
    });
    const total = f => parts.reduce((s, p) => s + p[f], 0), sale = sale0 * fs;
    lines.push(Object.assign(base, { ticker: ok[0].ticker, key: list[list.length - 1].key, broker: uniq_(list.map(x => x.broker)).join(', '), qty: qty, pps: sale / qty, sale: sale, gain: total('gain') + miss, std: total('std') + miss,
      parts: parts, photo: ok[0].photo, missingQty: missing, per: per }, flags));
  };
  rows.filter(r => r.key.slice(0, 4) >= '2026').forEach(r => { const k = r.key.slice(0, 4) + '|' + (sym(r.ticker) || n(r.name)); (groups[k] || (groups[k] = [])).push(r); });
  Object.keys(groups).forEach(k => {
    const g = groups[k], yr = k.slice(0, 4), inYr = sold.filter(x => x.key.slice(0, 4) === yr && !used.has(x));
    let c = inYr.filter(x => sym(g[0].ticker) && sym(x.ticker) === sym(g[0].ticker));
    if (!c.length) c = inYr.filter(x => n(g[0].name) && n(x.name) === n(g[0].name));
    // 1. zelfde verkoopbedrag (met of zonder kosten), 2. de overblijvende lijnen en verkopen van dit aandeel samen
    const pairs = [], done = new Set();
    g.forEach(r => c.forEach(x => { const d = Math.min(Math.abs(x.sale - r.proceeds), Math.abs(x.net - r.proceeds)) / Math.max(Math.abs(r.proceeds), 1); if (d <= 0.05) pairs.push([d, r, x]); }));
    pairs.sort((a, b) => a[0] - b[0]).forEach(([, r, x]) => { if (!done.has(r) && !used.has(x)) { done.add(r); line(r, [x], 1); } });
    // één lijn kan meerdere verkopen samen bevatten: zoek de verkopen die samen precies dat bedrag geven
    g.filter(r => !done.has(r)).forEach(r => {
      const l = c.filter(x => !used.has(x)); let best = null, bd = 0.01;
      if (l.length < 2 || l.length > 12) return;
      for (let m = 1; m < 1 << l.length; m++) {
        const pick = l.filter((x, i) => m >> i & 1);
        const d = Math.min(...['sale', 'net'].map(f => Math.abs(pick.reduce((s, x) => s + x[f], 0) - r.proceeds))) / Math.max(Math.abs(r.proceeds), 1);
        if (d < bd) { bd = d; best = pick; }
      }
      if (best) { done.add(r); line(r, best, 1); }
    });
    const rest = g.filter(r => !done.has(r)), left = c.filter(x => !used.has(x)), tot = rest.reduce((s, r) => s + r.proceeds, 0);
    if (left.length) rest.forEach(r => line(r, left, tot ? r.proceeds / tot : 1 / rest.length)); else later.push(...rest);
  });
  // andere ticker of naam dan in Transactions: enkel koppelen als precies één verkoop van dat jaar hetzelfde bedrag heeft
  later.forEach(r => {
    const c = sold.filter(x => !used.has(x) && x.key.slice(0, 4) === r.key.slice(0, 4) && Math.min(Math.abs(x.sale - r.proceeds), Math.abs(x.net - r.proceeds)) <= 0.005 * Math.abs(r.proceeds));
    line(r, c.length === 1 ? c : [], 1);
  });
  lines.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.row - b.row));
  return { lines: lines, extra: sold.filter(x => !used.has(x)) };
}
function uniq_(a) { const s = {}; return a.filter(x => x && !s[x] && (s[x] = true)); }
