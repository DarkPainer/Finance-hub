/* Finance Hub — investing calculations (ported from the Investing Dashboard).
   Pure functions, no UI. Used by the Hub (KPIs, net worth) and investing.html.
   Personal data (holdings, history, API keys) is NOT in this file: it lives in
   the user's Supabase `hub` row and is imported once from a private file. */
(function(){
const CLASSES = ["Crypto","Stocks","Vinyl","Silver"];
const LABEL = { Silver:"Metal" };                       // stored as "Silver", shown as "Metal"
const classLabel = c => LABEL[c] || c;
const GRAMS_PER_TROY_OZ = 31.1034768;
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Twelve Data's free plan allows 8 calls a minute. Every call, from the Hub, the Investing screen or the P&L history,
// takes a slot here first (kept in localStorage so all screens share it); at 7 in the last minute it waits.
const TDBudget = {
  async take(say){
    for(;;){
      let a = []; try { a = JSON.parse(localStorage.getItem('fh-td-calls') || '[]'); } catch(e){}
      const now = Date.now(); a = a.filter(t => now - t < 61000);
      if(a.length < 7){ a.push(now); try { localStorage.setItem('fh-td-calls', JSON.stringify(a)); } catch(e){} return; }
      const wait = 61000 - (now - a[0]) + 300;
      try { say && say(`Waiting ${Math.ceil(wait/1000)}s for Twelve Data's per-minute limit…`); } catch(e){}
      await sleep(Math.min(wait, 3000));
    }
  },
  // the limit was hit anyway (another device, or calls before this update): treat the minute as full
  full(){ const now = Date.now(); try { localStorage.setItem('fh-td-calls', JSON.stringify(Array(7).fill(now))); } catch(e){} }
};
window.TDBudget = TDBudget;
// Alpha Vantage's free plan: 25 calls a day, shared by quotes and the P&L history. Its day ends at midnight New York time.
const AVDay = {
  day: () => new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 10),
  get(){ let u = null; try { u = JSON.parse(localStorage.getItem('fh-ph:avday') || 'null'); } catch(e){} return u && u.d === this.day() ? u : { d: this.day(), n: 0 }; },
  use(){ const u = this.get(); u.n++; try { localStorage.setItem('fh-ph:avday', JSON.stringify(u)); } catch(e){} },
  out(){ const u = this.get(); return !!u.out || u.n >= 24; },
  setOut(){ const u = this.get(); u.out = true; try { localStorage.setItem('fh-ph:avday', JSON.stringify(u)); } catch(e){} }
};
window.AVDay = AVDay;

function parseDate(s){
  s = String(s ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(m) return new Date(+m[1], +m[2]-1, +m[3]);
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{4})/);
  if(m){ const i = MONTHS.findIndex(x => x.toLowerCase() === m[2].toLowerCase()); if(i >= 0) return new Date(+m[3], i, +m[1]); }
  const d = new Date(s);
  return isNaN(d) ? d : new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
const monthKey = d => MONTHS[d.getMonth()] + " " + d.getFullYear();
const fmtDay = d => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;

/* ---- holdings = baseline + ledger trades dated after the baseline ---- */
function derive(inv, ledgerIn){
  const B = inv.baseline, baseDay = parseDate(B.date);
  const LEDGER = [], warnings = [];
  // crypto trades from the Trades list (Profit & loss → Trades) count too, unless the same trade is already in the ledger
  const isoDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(+s.slice(0,4), +s.slice(5,7)-1, +s.slice(8,10)) : parseDate(s);
  const extra = [];
  for(const b of (inv.buys || [])){
    const d = isoDay(b.date); if(isNaN(d) || d <= baseDay || !(b.qty > 0)) continue;
    const s = b.side === "sell" ? -1 : 1;
    const dup = (ledgerIn || []).some(t => t.cls === "Crypto" && t.asset === b.coin && Math.abs(isoDay(t.date) - d) < 864e5 * 1.5 && Math.abs(Math.abs(t.qty) - b.qty) <= b.qty * 0.01 && Math.sign(t.qty) === s);
    if(!dup) extra.push({ date: b.date, cls: "Crypto", asset: b.coin, qty: s * b.qty, eur: s * b.eur, fromTrades: true, ...(b.added ? { added: b.added } : {}) });
  }
  for(const t of [...(ledgerIn || []), ...extra]){
    const d = parseDate(t.date);
    if(isNaN(d)) warnings.push(`Ledger entry ${t.asset} ${t.date} has an unreadable date — ignored.`);
    else if(d <= baseDay) warnings.push(`Ledger entry ${t.asset} ${t.date} is on or before the baseline (${B.date}) — ignored.`);
    else LEDGER.push(t);
  }
  const q = (cls, asset) => LEDGER.filter(t => t.cls === cls && t.asset === asset).reduce((s,t) => s + (Number(t.qty)||0), 0);
  const CRYPTO = {};
  for(const [id, units] of Object.entries(B.crypto || {})){ const n = units + q("Crypto", id); if(n > 0) CRYPTO[id] = n; }
  for(const t of LEDGER) if(t.cls === "Crypto" && !(t.asset in CRYPTO)){ const n = q("Crypto", t.asset); if(n > 0) CRYPTO[t.asset] = n; }
  const SILVER_GRAMS = (B.silverGrams || 0) + q("Silver", "silver");
  const GOLD_GRAMS = (B.goldGrams || 0) + q("Silver", "gold");   // grams of fine gold (logged under Metal → gold)
  const BROKER_CASH = B.cashEur || 0;
  const STOCKS = (inv.stockMeta || []).map(s => ({ ...s, qty: ((B.stocks||{})[s.sym] || 0) + q("Stocks", s.sym) })).filter(s => s.qty > 0);
  const byMonth = {};
  for(const t of LEDGER){
    const d = parseDate(t.date), key = monthKey(d);
    byMonth[key] ||= { month:key, sort:new Date(d.getFullYear(), d.getMonth(), 1).getTime(), Crypto:0, Stocks:0, Vinyl:0, Silver:0 };
    if(t.cls in byMonth[key]) byMonth[key][t.cls] += Number(t.eur) || 0;
  }
  const invested = (inv.investedHistory || []).map(r => ({ ...r }));
  for(const { sort, ...row } of Object.values(byMonth).sort((a,b) => a.sort - b.sort)){
    const h = invested.find(r => r.month === row.month);
    if(h) for(const c of CLASSES) h[c] += row[c]; else invested.push(row);
  }
  return { LEDGER, CRYPTO, STOCKS, SILVER_GRAMS, GOLD_GRAMS, BROKER_CASH, invested, warnings, baseDay };
}

/* ---- price fetching (free APIs, rate-limited) ---- */
async function fetchPrices(inv, d, keys, onProgress, prev, onPartial){
  const LOG = [], ok = (l, x) => LOG.push({label:l, ok:true, detail:x}), fail = (l, x) => LOG.push({label:l, ok:false, detail:x});
  const feedWarnings = [];
  const say = t => { try { onProgress && onProgress(t); } catch(e){} };
  const TD = keys && keys.twelveData, AV = keys && keys.alphaVantage;
  const label = inv.cryptoLabel || {};

  async function getJSON(url){ const r = await fetch(url); const j = await r.json().catch(() => null); return { r, j }; }
  async function pause(what){ for(let s = 60; s > 0; s--){ say(`Free-plan rate limit — resuming in ${s}s (${what})`); await sleep(1000); } }
  async function waves(jobs, n){ const out = []; for(let i = 0; i < jobs.length; i += n){ if(i) await pause(`${i} of ${jobs.length} quotes done`); say(`Fetching quotes ${i+1}–${Math.min(i+n, jobs.length)} of ${jobs.length}…`); out.push(...await Promise.all(jobs.slice(i, i+n).map(f => f()))); } return out; }

  // crypto
  say("Fetching crypto prices…");
  const cryptoEur = {};
  const ids = Object.keys(d.CRYPTO);
  if(ids.length){
    try{
      const { r, j } = await getJSON(`https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(",")}&vs_currencies=eur`);
      if(!r.ok) throw new Error("HTTP " + r.status);
      for(const id of ids){ if(j && j[id] && typeof j[id].eur === "number") cryptoEur[id] = j[id].eur; else feedWarnings.push(`No CoinGecko price for ${label[id]||id}.`); }
      ok("Crypto (CoinGecko)", `${Object.keys(cryptoEur).length} of ${ids.length} coins priced`);
    }catch(e){ fail("Crypto (CoinGecko)", e.message); feedWarnings.push("CoinGecko unreachable: " + e.message); }
    const miss = ids.filter(id => cryptoEur[id] == null);
    if(miss.length){   // backup: Binance's EUR pairs
      const c = await fetchCrypto({ CRYPTO: Object.fromEntries(miss.map(id => [id, 1])) }, inv, null).catch(() => null);
      if(c) for(const id of miss) if(c.cryptoEur[id] != null){ cryptoEur[id] = c.cryptoEur[id]; }
      const n = miss.filter(id => cryptoEur[id] != null).length; if(n) ok("Crypto (Binance backup)", `${n} of ${miss.length} coins priced`);
    }
  }

  // FX
  say("Fetching exchange rates…");
  const rates = { EUR:1 };
  for(const host of ["api.frankfurter.dev/v1", "api.frankfurter.app"]){
    try{
      const { j } = await getJSON(`https://${host}/latest?base=EUR&symbols=USD,GBP`);
      if(j && j.rates && j.rates.USD && j.rates.GBP){ rates.USD = 1/j.rates.USD; rates.GBP = 1/j.rates.GBP; ok("FX (ECB via " + host + ")", `1 USD = ${rates.USD.toFixed(4)} EUR`); break; }
      fail("FX (" + host + ")", "unexpected response");
    }catch(e){ fail("FX (" + host + ")", "unreachable — " + e.message); }
  }

  async function tdQuote(l, params){
    if(!TD){ fail(l, "no Twelve Data key"); return null; }
    let j;
    for(let tries = 0; tries < 2; tries++){
      await TDBudget.take(say);
      try{ ({ j } = await getJSON("https://api.twelvedata.com/quote?" + new URLSearchParams({ ...params, apikey:TD, dp:"4" }))); }
      catch(e){ fail(l, "network failure — " + e.message); return null; }
      if(j && (j.code === 429 || /credits|limit/i.test(j.message || ""))){ TDBudget.full(); continue; }   // wait for the next minute and try once more
      break;
    }
    if(j && (j.status === "error" || (j.code && j.code !== 200))){ fail(l, `API ${j.code||"error"}: ${j.message||""}`); return null; }
    const px = parseFloat(j && (j.close ?? j.previous_close));
    if(!isFinite(px)){ fail(l, "no price in response"); return null; }
    ok(l, `${px} ${j.currency||"?"}`); return { price:px, ccy:(j.currency||"EUR").trim() };
  }
  async function avQuote(l, s){
    if(!AV){ fail(l, "no Alpha Vantage key"); return null; }
    let j;
    AVDay.use();
    try{ ({ j } = await getJSON("https://www.alphavantage.co/query?" + new URLSearchParams({ function:"GLOBAL_QUOTE", symbol:s.av, apikey:AV }))); }
    catch(e){ fail(l, "network failure — " + e.message); return null; }
    const notice = j && (j.Note || j.Information || j["Error Message"]);
    if(notice && /per day|rate limit|premium/i.test(notice)){ AVDay.setOut(); return null; }
    if(notice){ fail(l, String(notice).slice(0,200)); return null; }
    const px = parseFloat(j && j["Global Quote"] && j["Global Quote"]["05. price"]);
    if(!isFinite(px)){ fail(l, "symbol not found or empty response"); return null; }
    ok(l, `${px} ${s.ccy}`); return { price:px, ccy:s.ccy, at:Date.now() };
  }

  // silver
  let xagUsd = null;
  {
    try{ const { j } = await getJSON("https://api.gold-api.com/price/XAG"); const px = parseFloat(j && j.price); if(isFinite(px)){ xagUsd = px; ok("Silver spot (gold-api.com)", px + " USD/oz"); } else fail("Silver spot (gold-api.com)", "no price"); }
    catch(e){ fail("Silver spot (gold-api.com)", "unreachable — " + e.message); }
  }
  let xauUsd = null;
  if(d.GOLD_GRAMS){
    try{ const { j } = await getJSON("https://api.gold-api.com/price/XAU"); const px = parseFloat(j && j.price); if(isFinite(px)){ xauUsd = px; ok("Gold spot (gold-api.com)", px + " USD/oz"); } else fail("Gold spot (gold-api.com)", "no price"); }
    catch(e){ fail("Gold spot (gold-api.com)", "unreachable — " + e.message); }
  }

  // stocks
  const quotes = {};
  const td = d.STOCKS.filter(s => s.src === "td"), av = d.STOCKS.filter(s => s.src === "av");
  say(`Fetching ${td.length} stock quote${td.length===1?'':'s'}…`);
  const first = await Promise.all(td.map(s => tdQuote(`${s.sym} (Twelve Data)`, { symbol:s.sym }).then(q => ({ s, q }))));
  for(const { s, q } of first) if(q) quotes[s.sym] = q;
  if(onPartial){ try { await onPartial({ cryptoEur:{...((prev&&prev.cryptoEur)||{}), ...cryptoEur}, quotes:{...((prev&&prev.quotes)||{}), ...quotes}, rates:{...((prev&&prev.rates)||{}), ...rates}, xagUsd: xagUsd ?? (prev&&prev.xagUsd) ?? null, xauUsd: xauUsd ?? (prev&&prev.xauUsd) ?? null, at:Date.now(), cryptoAt: Object.keys(cryptoEur).length ? Date.now() : (prev && prev.cryptoAt) || null, day:(prev&&prev.day)||null, complete:false, partial:true, log:[...LOG], feedWarnings:[] }); } catch(e){} }
  for(let i = 0; i < av.length; i++){
    const s = av[i];
    say(`European quotes ${i+1} of ${av.length} (Alpha Vantage allows one per second)…`);
    // Alpha Vantage's free plan allows 25 calls a day: reuse a quote from the last 3 hours instead of asking again
    const pq = prev && prev.quotes && prev.quotes[s.sym];
    if(pq && pq.at && Date.now() - pq.at < 3 * 36e5 && pq.at > lastClose('EU')){ quotes[s.sym] = pq; ok(`${s.sym} (${s.av})`, `${pq.price} ${pq.ccy} (from ${new Date(pq.at).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})}, saves Alpha Vantage's daily limit)`); continue; }
    if(AVDay.out()) continue;   // daily limit used up: these keep their last price (below)
    if(i) await sleep(1300);
    const q = await avQuote(`${s.sym} (${s.av})`, s);
    if(q) quotes[s.sym] = q;
  }
  const avLeft = av.filter(s => !quotes[s.sym]);
  if(avLeft.length && AVDay.out()){
    ok("European stocks (Alpha Vantage)", `daily limit of 25 used up — ${avLeft.map(s => s.sym).join(', ')} keep their last price until it resets tomorrow morning`);
    feedWarnings.push(`Alpha Vantage's 25 free calls for today are used up: ${avLeft.map(s => s.sym).join(', ')} show their last price until tomorrow morning.`);
  }

  // vinyl isn't fetched here (the Vinyl screen does that); keep the last Discogs value as it is
  const vinyl = prev && prev.vinyl ? { ...prev.vinyl, stale: !prev.vinyl.at || Date.now() - prev.vinyl.at > 8 * 864e5 } : null;

  const complete = Object.keys(cryptoEur).length === ids.length && Object.keys(quotes).length === d.STOCKS.length && xagUsd != null && (!d.GOLD_GRAMS || xauUsd != null);
  // keep yesterday's value for anything that failed today, marked as old
  const P = prev || {};
  for(const id of ids) if(cryptoEur[id] == null && P.cryptoEur && P.cryptoEur[id] != null){ cryptoEur[id] = P.cryptoEur[id]; feedWarnings.push(`${label[id]||id}: using the last known price.`); }
  for(const s of d.STOCKS) if(!quotes[s.sym] && P.quotes && P.quotes[s.sym] && !P.quotes[s.sym].manual){ quotes[s.sym] = { ...P.quotes[s.sym], stale:true }; }
  if(xagUsd == null && P.xagUsd != null) xagUsd = P.xagUsd;
  if(xauUsd == null && P.xauUsd != null) xauUsd = P.xauUsd;
  if(rates.USD == null && P.rates && P.rates.USD){ rates.USD = P.rates.USD; rates.GBP = P.rates.GBP; }
  for(const s of d.STOCKS) if(!quotes[s.sym] && typeof s.manual === "number"){ quotes[s.sym] = { price:s.manual, ccy:s.ccy, manual:true }; ok(`${s.sym} (manual price)`, `${s.manual} ${s.ccy}`); }
  const now = new Date();
  return { prices:{ cryptoEur, quotes, rates, xagUsd, xauUsd, vinyl, at:Date.now(), day:`${now.getFullYear()}-${now.getMonth()+1}-${now.getDate()}`, complete, log:LOG, feedWarnings }, complete };
}
// Market closes: European exchanges at 17:35 Amsterdam time, US ones at 16:05 New York time (weekdays).
// Stock prices are fetched again once a market has closed since the last fetch, so each day ends on its closing price.
function zoneInstant(tz, y, m, d, hh, mm){
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const P = Object.fromEntries(f.formatToParts(new Date(guess)).map(x => [x.type, x.value]));
  const asUTC = Date.UTC(+P.year, +P.month - 1, +P.day, +P.hour % 24, +P.minute);
  return guess - (asUTC - guess);
}
function lastClose(market, now = Date.now()){
  const [tz, hh, mm] = market === 'US' ? ['America/New_York', 16, 5] : ['Europe/Amsterdam', 17, 35];
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
  for (let back = 0; back < 6; back++) {
    const P = Object.fromEntries(f.formatToParts(new Date(now - back * 864e5)).map(x => [x.type, x.value]));
    if (P.weekday === 'Sat' || P.weekday === 'Sun') continue;
    const t = zoneInstant(tz, +P.year, +P.month, +P.day, hh, mm);
    if (t <= now) return t;
  }
  return 0;
}
// prices fetched before the latest close of a market you hold → fetch again
const stocksDue = (p, d) => { if (!p || !p.at) return true; const S = (d && d.STOCKS) || [];
  const us = S.some(s => s.src === 'td'), eu = S.some(s => s.src === 'av');
  return (us && p.at < lastClose('US')) || (eu && p.at < lastClose('EU')); };
const todayKey = () => { const n = new Date(); return `${n.getFullYear()}-${n.getMonth()+1}-${n.getDate()}`; };

function toEur(price, ccy, rates){
  if(ccy === "EUR") return price;
  if(ccy === "GBp" || ccy === "GBX") return rates.GBP != null ? price/100*rates.GBP : null;
  const r = rates[ccy]; return r != null ? price * r : null;
}

/* ---- values, KPIs and chart series ---- */
// opts.only: the classes to count in totals and charts (the Investing screen leaves Vinyl out; live.Vinyl is still filled in)
function evaluate(inv, d, prices, ov, opts){
  const CL = (opts && opts.only) || CLASSES;
  ov = ov || {}; prices = prices || { cryptoEur:{}, quotes:{}, rates:{EUR:1}, xagUsd:null };
  const { cryptoEur = {}, quotes = {}, rates = {EUR:1}, xagUsd = null, xauUsd = null } = prices;
  const label = inv.cryptoLabel || {};
  const warnings = [...(prices.feedWarnings || []), ...d.warnings];
  const rows = [];
  let cryptoTotal = 0;
  for(const [id, units] of Object.entries(d.CRYPTO)){
    const key = "crypto:" + id, manual = typeof ov[key] === "number";
    const px = manual ? ov[key] : cryptoEur[id];
    const val = px != null ? px * units : null;
    if(val != null) cryptoTotal += val; else warnings.push(`No price for ${label[id]||id} — excluded.`);
    rows.push({ key, unit:"EUR / coin", manual, cls:"Crypto", name:label[id]||id, qty:units, px, ccy:"EUR", val });
  }
  let stockTotal = 0;
  for(const s of d.STOCKS){
    const key = "stock:" + s.sym, manual = typeof ov[key] === "number";
    let q = manual ? { price:ov[key], ccy:s.ccy } : (quotes[s.sym] || null);
    if(!q && typeof s.manual === "number") q = { price:s.manual, ccy:s.ccy, manual:true, fallback:true };
    const pxEur = q ? toEur(q.price, q.ccy, rates) : null;
    const val = pxEur != null ? pxEur * s.qty : null;
    if(val != null) stockTotal += val;
    else if(q) warnings.push(`No ${q.ccy}→EUR rate, so ${s.sym} is excluded.`);
    else warnings.push(`No price for ${s.sym} — excluded. Type one in Manual price.`);
    if(q && q.fallback) warnings.push(`${s.sym}: no live price yet — using the saved price of ${q.price} ${q.ccy}.`);
    rows.push({ key, unit:s.ccy + " / share", manual: manual || !!(q && q.manual && !q.fallback), stale: !!(q && (q.stale || q.fallback)), cls:"Stocks", name:`${s.sym} · ${s.name}`, qty:s.qty, px:q ? q.price : null, ccy:q ? q.ccy : s.ccy, val });
  }
  if(d.BROKER_CASH || typeof ov.cash === "number"){
    const cash = typeof ov.cash === "number" ? ov.cash : d.BROKER_CASH;
    stockTotal += cash;
    rows.push({ key:"cash", unit:"EUR total", manual:typeof ov.cash === "number", cls:"Stocks", name:"DEGIRO cash balance", qty:"—", px:null, ccy:"", val:cash });
  }
  const oz = d.SILVER_GRAMS / GRAMS_PER_TROY_OZ, sMan = typeof ov.silver === "number";
  const spot = sMan ? ov.silver : xagUsd;
  const silverEurOz = (spot != null && rates.USD != null) ? spot * rates.USD : null;
  const silverTotal = silverEurOz != null ? silverEurOz * oz : 0;
  if(silverEurOz == null && d.SILVER_GRAMS) warnings.push("No silver spot price — silver excluded.");
  if(d.SILVER_GRAMS) rows.push({ key:"silver", unit:"USD / troy oz", manual:sMan, cls:"Silver", name:`Silver bullion · ${d.SILVER_GRAMS} g`, qty:+oz.toFixed(3), px:spot, ccy:"USD/oz", val: silverEurOz != null ? silverTotal : null });
  // gold counts in the same Metal class
  const gG = d.GOLD_GRAMS || 0, gOz = gG / GRAMS_PER_TROY_OZ, gMan = typeof ov.gold === "number", gSpot = gMan ? ov.gold : xauUsd;
  const goldEurOz = (gSpot != null && rates.USD != null) ? gSpot * rates.USD : null, goldTotal = goldEurOz != null ? goldEurOz * gOz : 0;
  if(gG && goldEurOz == null) warnings.push("No gold spot price — gold excluded.");
  if(gG) rows.push({ key:"gold", unit:"USD / troy oz", manual:gMan, cls:"Silver", name:`Gold · ${+gG.toFixed(3)} g fine`, qty:+gOz.toFixed(4), px:gSpot, ccy:"USD/oz", val: goldEurOz != null ? goldTotal : null });
  const dv = prices.vinyl;   // Discogs collection value, when connected
  const vinylVal = typeof ov.vinyl === "number" ? ov.vinyl : (dv && dv.median != null ? dv.median : (inv.vinylEstimate || 0));
  if(CL.includes("Vinyl")) rows.push({ key:"vinyl", unit:"EUR total", manual:typeof ov.vinyl === "number", stale: !!(dv && dv.stale), cls:"Vinyl", name:"Vinyl collection", qty:"—", px:null, ccy:"", val:vinylVal,
    discogs: dv && typeof ov.vinyl !== "number" ? { min: dv.min, max: dv.max } : null });
  rows.sort((a,b) => (b.val ?? -1) - (a.val ?? -1));

  const live = { Crypto:cryptoTotal, Stocks:stockTotal, Silver:silverTotal + goldTotal, Vinyl:vinylVal };
  const liveTotal = CL.reduce((s,c) => s + live[c], 0);
  const holdings = inv.holdings || [];
  const series = [...holdings, { date:fmtDay(new Date()) + " (live)", ...live }];
  const totals = series.map(h => CL.reduce((s,c) => s + (h[c]||0), 0));
  const invTotal = m => CL.reduce((s,c) => s + (m[c]||0), 0);
  const cum = []; d.invested.reduce((s,m) => { const t = s + invTotal(m); cum.push(t); return t; }, 0);
  const totalInvested = cum.length ? cum[cum.length-1] : 0;
  const prevTotal = totals.length > 1 ? totals[totals.length-2] : liveTotal;
  const momAbs = liveTotal - prevTotal;
  const investedByMonth = Object.fromEntries(d.invested.map(m => [m.month, m]));
  const lastSnap = holdings.length ? holdings[holdings.length-1].date : null;
  const lastSnapDay = lastSnap ? parseDate(lastSnap) : d.baseDay;
  const sinceSnap = { Crypto:0, Stocks:0, Vinyl:0, Silver:0 };
  // money in since the month-start snapshot: trades dated after it, and trades logged after it (even with an earlier
  // date — the snapshot didn't include them, so their value would otherwise look like a gain)
  const snapEnd = +lastSnapDay + 864e5;
  for(const t of d.LEDGER) if((parseDate(t.date) >= lastSnapDay || (t.added && t.added > snapEnd)) && t.cls in sinceSnap) sinceSnap[t.cls] += Number(t.eur) || 0;
  const growth = [], glabels = [];
  for(let i = 1; i < series.length; i++){
    glabels.push(series[i].date);
    let added;
    if(i === series.length-1) added = invTotal(sinceSnap);
    else { const dd = parseDate(series[i].date); const pm = investedByMonth[monthKey(new Date(dd.getFullYear(), dd.getMonth()-1, 1))]; added = pm ? invTotal(pm) : 0; }
    growth.push(totals[i] - totals[i-1] - added);
  }
  const totalGrowth = growth.reduce((a,b) => a+b, 0);
  // profit per class since the first snapshot: value change minus new money, added up month by month.
  // Starts at 0 on the first snapshot, because what was paid for holdings before tracking began is unknown.
  const profit = Object.fromEntries([...CL, "Total"].map(c => [c, series.length ? [0] : []]));
  for(let i = 1; i < series.length; i++){
    let add;
    if(i === series.length-1) add = sinceSnap;
    else { const dd = parseDate(series[i].date); add = investedByMonth[monthKey(new Date(dd.getFullYear(), dd.getMonth()-1, 1))] || {}; }
    let tot = 0;
    for(const c of CL){ const v = profit[c][i-1] + (series[i][c]||0) - (series[i-1][c]||0) - (add[c]||0); profit[c].push(v); tot += v; }
    profit.Total.push(tot);
  }
  let best = { n:"—", v:-Infinity };
  const lastH = holdings.length ? holdings[holdings.length-1] : {};
  const change = {};   // since the last month-start snapshot, new money left out
  for(const c of CL){ const dv = live[c] - (lastH[c]||0) - sinceSnap[c]; change[c] = { v: dv, pct: lastH[c] ? dv / lastH[c] * 100 : null, added: sinceSnap[c] }; if(dv > best.v) best = { n:classLabel(c), v:dv }; }
  // per position: compare with the unit prices recorded at the first price run of this month
  const ps = inv.posSnap, nowMonth = (() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}`; })();
  if(ps && ps.month === nowMonth && ps.units) for(const r of rows){
    const u0 = ps.units[r.key]; if(u0 == null || r.val == null) continue;
    const q = typeof r.qty === 'number' ? (r.key === 'silver' ? r.qty : r.qty) : null;
    const u1 = q ? r.val / q : r.val;
    r.chg = q ? (u1 - u0) * q : (u1 - u0); r.chgPct = u0 ? (u1/u0 - 1) * 100 : null; r.chgSince = ps.date;
  }
  // Better "this month" per class when this month's unit prices are known: the price move on what you held at the
  // start of the month, plus the result on what you bought since. This doesn't depend on when a trade was logged
  // or whether the month-start total already included it.
  if(ps && ps.month === nowMonth && ps.units){
    const psDay = parseDate(ps.date), acc = {};
    const assetOf = r => r.key.startsWith("crypto:") ? r.key.slice(7) : r.key.startsWith("stock:") ? r.key.slice(6) : r.key;
    for(const r of rows){
      if(r.val == null || r.key === "cash" || !CL.includes(r.cls)) continue;
      const a = acc[r.cls] ||= { v: 0, base: 0 };
      const T = d.LEDGER.filter(t => t.cls === r.cls && String(t.asset).toLowerCase() === String(assetOf(r)).toLowerCase());
      if(typeof r.qty !== "number"){   // a total (vinyl): value change minus money put in since
        const eNew = T.filter(t => parseDate(t.date) >= psDay).reduce((x, t) => x + (Number(t.eur) || 0), 0), u0 = ps.units[r.key];
        if(u0 != null){ a.v += r.val - u0 - eNew; a.base += u0; } continue;
      }
      const conv = (r.key === "silver" || r.key === "gold") ? 1 / GRAMS_PER_TROY_OZ : 1;   // ledger in grams, row in oz
      const u1 = r.qty ? r.val / r.qty : 0;
      let qNew = 0, eNew = 0, qAll = 0, eAll = 0;
      for(const t of T){ const q = (Number(t.qty) || 0) * conv, e = Number(t.eur) || 0; if(parseDate(t.date) >= psDay){ qNew += q; eNew += e; } if(q > 0){ qAll += q; eAll += e; } }
      const qOld = r.qty - qNew, u0 = ps.units[r.key] ?? (qAll ? eAll / qAll : u1);   // no month-start price: use what you paid
      a.v += qOld * (u1 - u0) + (qNew * u1 - eNew); a.base += Math.max(0, qOld) * u0 + Math.max(0, eNew);
    }
    for(const c of Object.keys(acc)) change[c] = { v: acc[c].v, pct: acc[c].base ? acc[c].v / acc[c].base * 100 : null, added: change[c] ? change[c].added : 0, byPrice: true };
  }
  // the whole portfolio, the same way (new money left out)
  let tv = 0, tb = 0; for(const c of CL){ if(!change[c]) continue; tv += change[c].v; tb += change[c].pct ? change[c].v / change[c].pct * 100 : (lastH[c] || 0); }
  const chgTotal = { v: tv, pct: tb ? tv / tb * 100 : null };
  return { rows, live, liveTotal, series, totals, cum, totalInvested, prevTotal, momAbs, lastSnap, growth, glabels, totalGrowth, profit, best, warnings, change, chgTotal,
    firstMonth: d.invested.length ? d.invested[0].month : "" };
}

/* A new month and a complete price run → record a snapshot like the hand-typed ones. */
// unit price of every position at the first complete price run of a month
function posSnapIfDue(inv, ev, complete){
  if(!complete) return null;
  const n = new Date(), month = `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}`;
  if(inv.posSnap && inv.posSnap.month === month) return null;
  const units = {};
  for(const r of ev.rows) if(r.val != null) units[r.key] = typeof r.qty === 'number' && r.qty ? r.val / r.qty : r.val;
  return { month, date: fmtDay(n), units };
}
function snapshotIfDue(inv, ev, complete){
  if(!complete) return null;
  const h = inv.holdings || [], now = new Date();
  const last = h.length ? parseDate(h[h.length-1].date) : null;
  if(last && last.getFullYear() === now.getFullYear() && last.getMonth() === now.getMonth()) return null;
  const snap = { date: fmtDay(now) };
  for(const c of CLASSES) snap[c] = Math.round(ev.live[c]);
  return snap;
}

/* One-off fixes to stored stock settings (applied once, then saved). Only listing
   symbols here — no quantities or other personal data. */
const FIXUPS = [
  // { sym:"XYZ", when: s => s.av === "OLD.DEX", set:{ av:"NEW.LON", ccy:"GBp" } },
];
function migrate(inv){
  if(!inv || !Array.isArray(inv.stockMeta)) return null;
  let changed = false;
  const stockMeta = inv.stockMeta.map(s => { const f = FIXUPS.find(f => f.sym === s.sym && f.when(s)); if(!f) return s; changed = true; return { ...s, ...f.set }; });
  return changed ? { ...inv, stockMeta } : null;
}

// crypto moves all day and CoinGecko has no tight daily limit, so crypto is refreshed on its own every 15 minutes
// (stocks keep the once-a-day refresh because of Alpha Vantage's 25 requests a day). Binance's EUR price is the backup.
const CRYPTO_TTL = 15 * 60e3;
const cryptoDue = prices => !prices || !prices.cryptoAt || Date.now() - prices.cryptoAt > CRYPTO_TTL;
async function fetchCrypto(d, inv, prev){
  const ids = Object.keys(d.CRYPTO || {}); if(!ids.length) return null;
  const get = async url => { const r = await fetch(url); return { r, j: await r.json().catch(() => null) }; };
  const out = { ...((prev && prev.cryptoEur) || {}) }, fresh = new Set();
  try{ const { r, j } = await get(`https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(",")}&vs_currencies=eur`);
    if(r.ok) for(const id of ids) if(j && j[id] && typeof j[id].eur === "number"){ out[id] = j[id].eur; fresh.add(id); } }catch(e){}
  const lab = (inv && inv.cryptoLabel) || {};
  for(const id of ids){   // anything CoinGecko didn't give: Binance's EUR pair
    if(fresh.has(id)) continue; const sym = (lab[id] || "").toUpperCase(); if(!sym || /^(USDT|USDC)$/.test(sym)) continue;
    try{ const { r, j } = await get(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${sym}EUR`); const v = r.ok && parseFloat(j && j.price); if(v > 0){ out[id] = v; fresh.add(id); } }catch(e){}
  }
  return fresh.size ? { cryptoEur: out, cryptoAt: Date.now() } : null;
}
// Discogs' own collection value (min / median / max of recent sales), in euros — fetched by the Vinyl refresh
async function fetchVinylValue(keys, rates){
  const r = await fetch(`https://api.discogs.com/users/${encodeURIComponent(keys.discogsUser)}/collection/value`, { headers:{ Authorization:`Discogs token=${keys.discogsToken}` } });
  const j = await r.json().catch(() => null);
  if(!r.ok) throw new Error((j && j.message) || ("HTTP " + r.status));
  const num = v => { const t = String(v||''); const ccy = /€/.test(t) ? 'EUR' : /£/.test(t) ? 'GBP' : /\$/.test(t) ? 'USD' : 'EUR'; const n = parseFloat(t.replace(/[^0-9.,]/g,'').replace(/,(?=\d{3}\b)/g,'').replace(',', '.')); return { n, ccy }; };
  const md = num(j.median), mn = num(j.minimum), mx = num(j.maximum);
  const fx = c => c === 'EUR' ? 1 : ((rates || {})[c] || null);
  if(!isFinite(md.n) || !fx(md.ccy)) throw new Error("couldn't read the value");
  return { median: md.n*fx(md.ccy), min: mn.n*fx(mn.ccy), max: mx.n*fx(mx.ccy), at: Date.now() };
}
window.InvestCore = { stocksDue, lastClose, fetchVinylValue, cryptoDue, fetchCrypto, migrate, label: classLabel, posSnapIfDue, CLASSES, parseDate, monthKey, fmtDay, derive, fetchPrices, evaluate, snapshotIfDue, todayKey, toEur };
})();
