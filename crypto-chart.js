/* Finance Hub — crypto price history and your crypto trades (used by the Profit & loss screen).
   Daily EUR candles come from Binance's public market data (up to ~5 years), with CoinGecko
   (last 365 days, closes only) as fallback. They are cached on this device and topped up at most every 6 hours.
   Your trades live in hub.investing.buys = [{ id, coin, date:'YYYY-MM-DD', qty, eur, side?:'sell' }] (qty and eur
   always positive; side 'sell' for sells) and are for display only: they never change your holdings.
   Trades logged in the ledger are shown too. */
(function(){
const DAY = 864e5, TTL = 6 * 36e5;
const LSK = id => 'fh-cx2:' + id;
const lsGet = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch(e){ return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch(e){} };
const r6 = v => +(+v).toPrecision(7);

async function binance(sym){
  const pair = sym.toUpperCase() + 'EUR'; let end = null; const out = [];
  for (let page = 0; page < 2; page++) {
    const u = `https://data-api.binance.vision/api/v3/klines?symbol=${pair}&interval=1d&limit=1000` + (end ? `&endTime=${end}` : '');
    const r = await fetch(u); if (!r.ok) break;
    const j = await r.json(); if (!Array.isArray(j) || !j.length) break;
    out.unshift(...j.map(k => [k[0], r6(k[1]), r6(k[2]), r6(k[3]), r6(k[4])]));
    if (j.length < 1000) break; end = j[0][0] - 1;
  }
  return out;
}
async function gecko(id){
  const r = await fetch(`https://api.coingecko.com/api/v3/coins/${encodeURIComponent(id)}/market_chart?vs_currency=eur&days=365&interval=daily`);
  if (!r.ok) return [];
  const j = await r.json().catch(() => null);
  const cl = (j && j.prices || []).map(([t, p]) => [Math.floor(t / DAY) * DAY, p]);
  return cl.map(([t, c], i) => { const o = i ? cl[i-1][1] : c; return [t, r6(o), r6(Math.max(o, c)), r6(Math.min(o, c)), r6(c)]; });
}
// daily candles [[ms, open, high, low, close]] in EUR, cached; force = ignore the cache age
async function history(id, sym, force){
  const c = lsGet(LSK(id));
  if (c && !force && Date.now() - c.at < TTL) return c;
  let pts = [], src = '';
  try { pts = await binance(sym); src = 'Binance'; } catch(e){}
  if (pts.length < 30) { try { const g = await gecko(id); if (g.length > pts.length) { pts = g; src = 'CoinGecko'; } } catch(e){} }
  if (!pts.length) return c ? { ...c, stale: true } : { at: 0, pts: [], src: '', failed: true };
  const v = { at: Date.now(), pts, src }; lsSet(LSK(id), v); return v;
}
// buys for one coin: your list + crypto buys from the trade ledger (skipping exact duplicates)
function buysFor(inv, ledger, id){
  const own = (inv.buys || []).filter(b => b.coin === id).map(b => ({ ...b, src: 'list' }));
  const seen = new Set(own.map(b => `${b.date}|${(+b.qty).toPrecision(6)}`));
  for (const t of ledger || []) {
    if (t.cls !== 'Crypto' || t.asset !== id || !t.qty || !t.eur || (t.qty > 0) !== (t.eur > 0)) continue;
    const sell = t.qty < 0;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(t.date) ? t.date : (() => { const x = new Date(t.date); return isNaN(x) ? null : x.toISOString().slice(0,10); })();
    if (!d || seen.has(`${d}|${Math.abs(t.qty).toPrecision(6)}`)) continue;
    own.push({ id: 'L' + d + t.qty, coin: id, date: d, qty: Math.abs(t.qty), eur: Math.abs(t.eur), src: 'ledger', ...(sell ? { side: 'sell' } : {}) });
  }
  return own.sort((a, b) => a.date.localeCompare(b.date) || (a.side === 'sell') - (b.side === 'sell'));
}
// average-cost bookkeeping: what's left, what it cost, and the gain locked in by sells
function position(trades){
  let qty = 0, cost = 0, realised = 0, bought = 0, paid = 0, nb = 0, ns = 0;
  for (const t of trades) {
    if (t.side === 'sell') { const avg = qty > 0 ? cost / qty : 0, q = Math.min(t.qty, qty); realised += t.eur - q * avg; cost -= q * avg; qty -= q; ns++; }
    else { qty += t.qty; cost += t.eur; bought += t.qty; paid += t.eur; nb++; }
  }
  return { qty, cost, avg: qty > 1e-12 ? cost / qty : null, realised, bought, paid, nb, ns };
}

// "2025-03-12, BTC, 0.01, 750" (also 12-03-2025, ; or tab separated, € and decimal commas).
// A sell: negative amount and/or €, or a 5th column "sell". "750 USDT" (or $ / USD) marks the amount as USDT;
// a bare number gets the currency picked in the form. Returns `amt` plus `cur` ('USDT', 'EUR' or null).
function parseLines(text, symToId){
  const ok = [], bad = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[\u2212\u2012\u2013\u2014\uFE63\uFF0D]/g, '-').replace(/[\u00A0\u202F]/g, ' ').trim(); if (!line) continue;
    const parts = line.split(/\s*[;\t]\s*|\s*,\s+|\s{2,}/).filter(Boolean);
    if (parts.length < 4) { bad.push(line); continue; }
    let [d, s, q, e, kind] = parts;
    const m1 = d.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/), m2 = d.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    const date = m1 ? `${m1[1]}-${m1[2].padStart(2,'0')}-${m1[3].padStart(2,'0')}` : m2 ? `${m2[3]}-${m2[2].padStart(2,'0')}-${m2[1].padStart(2,'0')}` : null;
    const coin = symToId[s.toUpperCase()] || (Object.values(symToId).includes(s.toLowerCase()) ? s.toLowerCase() : null);
    const cur = /usdt|usd|\$/i.test(e) ? 'USDT' : /€|eur/i.test(e) ? 'EUR' : null;
    const num = t => { t = String(t).replace(/[€$\s]|usdt|usd|eur/gi,'').replace(/^-?(.*?)-$/, '-$1'); if (t.includes(',') && t.includes('.')) t = t.replace(/\./g,'').replace(',','.'); else t = t.replace(',','.'); return parseFloat(t); };
    const q0 = num(q), e0 = num(e), qty = Math.abs(q0), eur = Math.abs(e0);
    const sell = q0 < 0 || e0 < 0 || /^s(ell|old|ale)?$|^verkoop/i.test(kind || '');
    if (!date || !coin || !(qty > 0) || !(eur > 0)) { bad.push(line); continue; }
    ok.push({ coin, date, qty, amt: eur, cur, ...(sell ? { side: 'sell' } : {}) });
  }
  return { ok, bad };
}


// euros for one USDT on a date (USDT follows the dollar; Frankfurter gives the ECB rate), cached on this device
async function usdtEur(date, fallback){
  const k = 'fh-usdeur:' + date, c = lsGet(k); if (c) return c;
  try { const today = new Date().toISOString().slice(0,10);
    const r = await fetch(`https://api.frankfurter.app/${date >= today ? 'latest' : date}?from=USD&to=EUR`), j = await r.json();
    const v = j && j.rates && j.rates.EUR; if (v > 0) { if (date < today) lsSet(k, v); return v; } } catch(e){}
  return fallback || null;
}

window.CryptoChart = { history, buysFor, position, parseLines, usdtEur, DAY };
})();
