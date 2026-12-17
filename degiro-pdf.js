/* Finance Hub — read DEGIRO order confirmations (the PDF DEGIRO sends after each executed order).
   parseLines(lines) → { orderId, name, isin, date:'YYYY-MM-DD', time, side:'buy'|'sell', exchange, venue, qty, price, ccy,
   eurValue, total } where total is what left (−) or reached (+) your account in EUR, fees included.
   lookupTicker(trade, keys) suggests a ticker and price source for a stock you don't have yet. */
(function(){
const MONTHS = { jan:1, feb:2, mrt:3, mar:3, apr:4, mei:5, may:5, jun:6, jul:7, aug:8, sep:9, okt:10, oct:10, nov:11, dec:12 };
const num = s => { s = String(s || '').replace(/[^\d,.\-]/g, ''); if (!s) return null;
  const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
  s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  const n = parseFloat(s); return isFinite(n) ? n : null; };
// label (Dutch or English) → field
const LABELS = [
  ['orderId', /^(OrderID|Order ID)\s+(.+)$/i],
  ['when', /^(Transactiedatum|Transaction date)\s+(.+)$/i],
  ['isin', /^ISIN\s+([A-Z]{2}[A-Z0-9]{9}\d)\b/],
  ['side', /^(Opdracht|Order|Direction)\s+(Koop|Verkoop|Buy|Sell)\b/i],
  ['exchange', /^(Beurs|Exchange)\s+(\S+)/i],
  ['venue', /^(Handelsplaats|Execution venue|Venue)\s+(\S+)/i],
  ['qty', /^(Aantal|Quantity)\s+(-?[\d.,]+)/i],
  ['price', /^(Koers|Price)\s+([A-Z]{3})\s+(-?[\d.,]+)/i],
  ['eurValue', /^(Waarde|Value)\s+EUR\s+(-?[\d.,]+)/i],
  ['total', /^(Totaal|Total)\s+EUR\s+(-?[\d.,]+)/i],
];
function parseLines(lines){
  const L = lines.map(s => String(s).replace(/\s+/g, ' ').trim()).filter(Boolean);
  const o = {};
  for (let i = 0; i < L.length; i++) {
    const s = L[i];
    if (!o.name && /^(De volgende order is uitgevoerd|The following order (has been|was) executed)/i.test(s)) {
      const rest = s.replace(/^.*?(uitgevoerd|executed):?\s*/i, ''); o.name = rest || L[i+1] || ''; continue;
    }
    for (const [k, re] of LABELS) { if (o[k] != null) continue; const m = s.match(re); if (!m) continue;
      if (k === 'isin') o.isin = m[1];
      else if (k === 'side') o.side = /^(koop|buy)$/i.test(m[2]) ? 'buy' : 'sell';
      else if (k === 'price') { o.ccy = m[2]; o.price = num(m[3]); }
      else if (k === 'qty' || k === 'eurValue' || k === 'total') o[k] = num(m[2]);
      else o[k] = m[2].trim();
    }
  }
  if (o.when) {
    const m = o.when.match(/(\d{1,2})[ \-/.]([A-Za-z]{3,})\.?[ \-/.](\d{4})(?:,?\s*(\d{1,2}:\d{2}))?/) || o.when.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:,?\s*(\d{1,2}:\d{2}))?/);
    if (m) { const mo = isNaN(+m[2]) ? MONTHS[m[2].slice(0,3).toLowerCase()] : +m[2]; if (mo) { o.date = `${m[3]}-${String(mo).padStart(2,'0')}-${m[1].padStart(2,'0')}`; o.time = m[4] || ''; } }
  }
  if (o.qty != null && o.side) o.qty = Math.abs(o.qty) * (o.side === 'sell' ? -1 : 1);
  const ok = o.isin && o.date && o.qty && o.price != null && o.total != null;
  return ok ? o : null;
}
// pdf.js text items → lines (items on the same baseline joined left to right)
function itemsToLines(items){
  const rows = [];
  for (const it of items) { if (!it.str || !it.str.trim()) continue; let r = rows.find(r => Math.abs(r.y - it.y) < 3); if (!r) rows.push(r = { y: it.y, parts: [] }); r.parts.push(it); }
  return rows.sort((a, b) => b.y - a.y).map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.str.trim()).join('  '));
}

/* ---- ticker for a new stock ----
   US exchanges: Twelve Data name search. European: Alpha Vantage name search, on the exchange you traded on. */
const US = /^(NDQ|NSY|ASE|NYS|NAS|BATS|OTC)$/i;
const AV_REGION = { EPA:'Paris', EAM:'Amsterdam', EBR:'Brussels', TDG:'XETRA', XET:'XETRA', FRA:'Frankfurt', LSE:'United Kingdom', MIL:'Milan', MAD:'Madrid', SWX:'Switzerland', WSE:'Warsaw', OSL:'Oslo', STO:'Stockholm', HEL:'Helsinki', CSE:'Copenhagen', LIS:'Lisbon', VIE:'Vienna' };
const AV_SUFFIX = { Paris:'.PAR', Amsterdam:'.AMS', Brussels:'.BRU', XETRA:'.DEX', Frankfurt:'.FRK', 'United Kingdom':'.LON', Milan:'.MIL', Madrid:'.MCE', Switzerland:'.SWX', Oslo:'.OSL', Stockholm:'.STO', Helsinki:'.HEL', Copenhagen:'.CPH', Lisbon:'.LIS', Vienna:'.VIE' };
const cleanName = n => String(n).replace(/\b(corporation|corp|inc|incorporated|n\.?v\.?|plc|ltd|limited|s\.?a\.?|ag|se|holdings?|group|class [a-z]|ucits|etf|acc|dist|usd|eur)\b\.?/gi, ' ').replace(/[^\w &-]/g, ' ').replace(/\s+/g, ' ').trim();
const toks = s => new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2));
const sim = (a, b) => { const A = toks(cleanName(a)), B = toks(b); let k = 0; for (const w of A) if (B.has(w)) k++; return A.size ? k / A.size : 0; };
async function lookupTicker(t, keys){
  const q = cleanName(t.name);
  if (US.test(t.exchange || '')) {
    const ex = /^NDQ|NAS/i.test(t.exchange) ? /NASDAQ/i : /^ASE/i.test(t.exchange) ? /AMERICAN|AMEX/i : /NYSE/i;
    const r = await fetch('https://api.twelvedata.com/symbol_search?' + new URLSearchParams({ symbol: q, outputsize: '30', ...(keys.twelveData ? { apikey: keys.twelveData } : {}) }));
    const j = await r.json(), d = (j && j.data || []).filter(x => /United States/i.test(x.country || ''));
    const best = d.map(x => ({ x, s: sim(t.name, x.instrument_name) + (ex.test(x.exchange || '') ? 0.5 : 0) })).sort((a, b) => b.s - a.s)[0];
    if (best && best.s >= 0.5) return { sym: best.x.symbol, name: best.x.instrument_name, src: 'td', mic: best.x.mic_code || '', ccy: best.x.currency || t.ccy };
    return null;
  }
  if (!keys.alphaVantage) return null;
  const r = await fetch('https://www.alphavantage.co/query?' + new URLSearchParams({ function: 'SYMBOL_SEARCH', keywords: q, apikey: keys.alphaVantage }));
  const j = await r.json(), d = (j && j.bestMatches) || [], region = AV_REGION[(t.exchange || '').toUpperCase()];
  const best = d.map(x => ({ x, s: sim(t.name, x['2. name']) + (region && x['4. region'] === region ? 0.6 : 0) + ((x['8. currency'] || '') === t.ccy ? 0.2 : 0) })).sort((a, b) => b.s - a.s)[0];
  if (!best || best.s < 0.5) return null;
  const av = best.x['1. symbol'], base = av.split('.')[0];
  return { sym: base.toUpperCase(), name: best.x['2. name'], src: 'av', av, ccy: best.x['8. currency'] === 'GBX' ? 'GBp' : (best.x['8. currency'] || t.ccy) };
}

window.DegiroPdf = { parseLines, itemsToLines, lookupTicker };
})();
