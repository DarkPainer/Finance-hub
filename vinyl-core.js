/* Finance Hub — vinyl collection valuation from Discogs.
   - Collection: /users/{user}/collection/folders/0/releases (title, artist, year, genres, your condition notes)
   - Price per record (rule 3, Dec 2026): Discogs' suggested price for the condition you recorded — Discogs bases
     it on that release's sales in that condition. Records you haven't graded get the VG suggestion, then all of
     them are scaled together so the collection adds up to Discogs' own median value (the sum of each release's
     median sale). Only when there's no suggestion at all: the cheapest copy for sale.
*/
(function(){
const API = 'https://api.discogs.com';
const DEFAULT_COND = 'Very Good (VG)';
const METHOD = 3;   // bump when the pricing rule changes, so the next run re-prices everything
const CONDS = ['Mint (M)','Near Mint (NM or M-)','Very Good Plus (VG+)','Very Good (VG)','Good Plus (G+)','Good (G)','Fair (F)','Poor (P)'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
const WEEK = 7 * 864e5;

async function dget(path, token, tries = 4){
  for (let a = 0; a < tries; a++) {
    let r;
    try { r = await fetch(API + path, { headers: { Authorization: `Discogs token=${token}` } }); }
    catch(e) { if (a === tries-1) throw new Error('network: ' + e.message); await sleep(3000 * (a+1)); continue; }
    if (r.status === 429 || r.status >= 500) { if (a === tries-1) throw new Error('HTTP ' + r.status); await sleep(6000 * (a+1)); continue; }
    const j = await r.json().catch(() => null);
    if (r.status === 404) { dget.last404 = (j && j.message) || 'not found'; return null; }
    if (!r.ok) throw new Error((j && j.message) || ('HTTP ' + r.status));
    return j;
  }
}

function condOf(item){
  // Discogs collection notes: field 1 = media condition (when filled in)
  const n = (item.notes || []).find(n => n.field_id === 1 && n.value);
  const v = n && String(n.value).trim();
  return CONDS.includes(v) ? v : null;
}
function decadeOf(y){ y = +y; return y > 1900 ? `${Math.floor(y/10)*10}s` : 'Unknown'; }

// 1) the collection (a handful of requests, 100 records each)
async function fetchCollection(user, token, say){
  const out = {}; let page = 1, pages = 1;
  do {
    say && say(`Reading your collection (page ${page}${pages > 1 ? ' of ' + pages : ''})…`);
    const j = await dget(`/users/${encodeURIComponent(user)}/collection/folders/0/releases?per_page=100&page=${page}&sort=added&sort_order=desc`, token);
    if (!j) throw new Error('collection not found — check the Discogs username');
    pages = (j.pagination && j.pagination.pages) || 1;
    for (const it of j.releases || []) {
      const b = it.basic_information || {};
      const key = String(it.instance_id || it.id);
      out[key] = { rid: it.id, key, title: b.title || '', artist: (b.artists || []).map(a => a.name.replace(/\s\(\d+\)$/, '')).join(', '),
        year: b.year || null, genres: b.genres || [], styles: b.styles || [], format: (b.formats || []).map(f => [f.name, ...(f.descriptions||[])].join(' ')).join(', '),
        cond: condOf(it), added: it.date_added || null };
    }
    page++; await sleep(1100);
  } while (page <= pages);
  return out;
}

// 2) one price per record; resumable (cursor) with a checkpoint every 15 records
async function refresh(user, token, prev, say, checkpoint, force){
  const v = { releases:{}, prices:{}, history:{}, overrides:{}, ...(prev || {}) };
  v.prices = { ...(v.prices || {}) }; v.history = { ...(v.history || {}) };
  const resuming = !force && v.partial && v.cursor > 0 && v.method === METHOD && v.releases && Object.keys(v.releases).length;
  if (v.method !== METHOD && v.history) delete v.history[monthKey()];   // re-take this month's snapshot with the new rule
  if (!resuming) { v.releases = await fetchCollection(user, token, say); v.cursor = 0; v.runStart = Date.now(); v.log = []; v.stats = { suggested:0, lowest:0, none:0, errors:0 }; v.noSuggest = false; v.sugMiss = 0; v.suggestErr = null; v.method = METHOD; }
  v.partial = true;
  const keys = Object.keys(v.releases);
  for (const k of Object.keys(v.prices)) if (!v.releases[k]) delete v.prices[k];          // sold / removed records
  for (let i = v.cursor || 0; i < keys.length; i++) {
    const r = v.releases[keys[i]], cond = r.cond || DEFAULT_COND;
    say && say(`Pricing record ${i+1} of ${keys.length}…`);
    let price = null, src = null;
    try {
      let s = null;
      if (v.noSuggest !== true) {
        try { s = await dget(`/marketplace/price_suggestions/${r.rid}`, token); }
        catch(e) { v.suggestErr = e.message; if (/seller|settings|permission|forbidden|422|403/i.test(e.message)) v.noSuggest = true; }
        if (s === null && !v.suggestErr) v.suggestErr = 'Discogs: ' + (dget.last404 || 'no suggestion');
        if (s && !Object.keys(s).length && !v.suggestErr) v.suggestErr = 'Discogs returned no suggested prices (check Seller Settings → currency)';
      }
      const c = s && (s[cond] || s[DEFAULT_COND]);   // a record graded worse than VG gets its own (lower) suggestion
      if (c && typeof c.value === 'number' && c.value > 0) { price = c.value; src = 'suggested'; v.currency = c.currency || v.currency; v.suggestErr = null; v.noSuggest = false; }
      // after 5 refusals in a row, stop asking for suggestions this run (saves half the requests)
      if (!c) { v.sugMiss = (v.sugMiss || 0) + 1; if (v.sugMiss >= 5 && !v.stats.suggested) v.noSuggest = true; } else v.sugMiss = 0;
      // no suggestion: the cheapest copy for sale stands in
      if (price == null) {
        await sleep(1100);
        const st = await dget(`/marketplace/stats/${r.rid}`, token);
        const lp = st && st.lowest_price;
        if (lp && typeof lp.value === 'number' && lp.value > 0) { price = lp.value; src = 'lowest'; v.currency = lp.currency || v.currency; }
      }
    } catch(e) { v.stats.errors++; if (v.log.length < 8) v.log.push(`${r.artist} – ${r.title}: ${e.message}`); if (/seller settings|authenticat|unauthor|token/i.test(e.message)) { v.error = e.message; break; } }
    if (price != null) { v.prices[r.key] = { p: Math.round(price*100)/100, src, cond, graded: !!r.cond, at: Date.now() }; v.stats[src]++; }
    else if (!v.prices[r.key]) v.stats.none++;
    v.cursor = i + 1;
    if (checkpoint && (i % 15 === 14)) { try { await checkpoint({ ...v }); } catch(e){} }
    await sleep(1100);
  }
  if (v.cursor >= keys.length) {
    v.partial = false; v.cursor = 0; v.lastFull = Date.now(); v.error = v.error || null;
    const mk = monthKey();
    // weekly point for the value graph (one per run, kept for two years)
    const day = new Date(v.lastFull).toISOString().slice(0,10);
    v.weekly = { ...(v.weekly || {}), [day]: { at: v.lastFull, p: Object.fromEntries(Object.entries(v.prices).map(([k, x]) => [k, x.p])) } };
    const wk = Object.keys(v.weekly).sort(); for (const d of wk.slice(0, Math.max(0, wk.length - 104))) delete v.weekly[d];
    if (!v.history[mk]) { v.history[mk] = Object.fromEntries(Object.entries(v.prices).map(([k, x]) => [k, x.p])); v.snapAt = v.snapAt || {}; v.snapAt[mk] = v.lastFull; v.histMethod = { ...(v.histMethod || {}), [mk]: METHOD }; }
  }
  return v;
}

const due = v => !v || !v.lastFull || v.partial || v.method !== METHOD || (Date.now() - v.lastFull > WEEK);

// value of one record: your own price wins, then Discogs
const priceOf = (v, k) => { const o = v.overrides && v.overrides[k]; if (typeof o === 'number') return { p:o, src:'own' }; const x = v.prices && v.prices[k]; return x ? { p:x.p, src:x.src, graded:!!x.graded } : null; };

// median: Discogs' collection value (median), in the same currency. All records (except your own prices) are scaled so the total matches it.
function summary(v, median){
  if (!v || !v.releases) return null;
  const mk = monthKey(), snapTaken = v.snapAt && v.snapAt[mk];
  let snap = (v.history || {})[mk] && !(snapTaken && v.lastFull && v.lastFull <= snapTaken) ? v.history[mk] : null;   // same check as the snapshot → nothing to compare yet
  // older runs didn't record when the snapshot was taken: if nothing differs from it, there's nothing to compare yet
  if (snap && !snapTaken && Object.entries(v.prices || {}).every(([k, x]) => snap[k] == null || Math.abs(snap[k] - x.p) < 0.005)) snap = null;
  // scale for ungraded records: (Discogs median − graded and own prices) ÷ ungraded suggestions
  let fixedSum = 0, looseSum = 0;
  for (const r of Object.values(v.releases)) { const pr = priceOf(v, r.key); if (!pr) continue; if (pr.src === 'own') fixedSum += pr.p; else looseSum += pr.p; }
  // Discogs' suggestions run high (they lean on the best sales), so every record is scaled; grades still set the order
  const scale = median > 0 && looseSum > 0 && v.method === METHOD ? Math.min(1.6, Math.max(0.3, (median - fixedSum) / looseSum)) : 1;
  const rows = Object.values(v.releases).map(r => {
    const pr = priceOf(v, r.key), base = snap && snap[r.key];
    const f = pr && pr.src !== 'own' ? scale : 1;
    const chg = pr && base != null && pr.src !== 'own' ? (pr.p - base) * f : null;
    return { ...r, price: pr ? pr.p * f : null, raw: pr ? pr.p : null, graded: !!(pr && pr.graded), src: pr ? pr.src : null, chg, chgPct: chg != null && base ? (pr.p - base) / base * 100 : null, genre: (r.genres[0] || 'Unknown'), decade: decadeOf(r.year) };
  });
  const priced = rows.filter(r => r.price != null);
  const total = priced.reduce((s,r) => s + r.price, 0);
  const withChg = priced.filter(r => r.chg != null);
  const base = withChg.reduce((s,r) => s + (r.price - r.chg), 0), chg = withChg.reduce((s,r) => s + r.chg, 0);
  // per group: value now and per monthly snapshot
  const months = Object.keys(v.history || {}).sort();
  // months priced the current way (the rule changed in Dec 2026; earlier months aren't comparable)
  const methodOf = m => (v.histMethod && v.histMethod[m]) || (m >= '2026-12' ? METHOD : 1);
  const cmpMonths = months.filter(m => methodOf(m) === METHOD);
  function groups(field){
    const g = {};
    for (const r of rows) { const k = r[field]; (g[k] ||= { key:k, n:0, now:0, base:0, chg:0, series:{} }); g[k].n++; if (r.price != null) g[k].now += r.price; if (r.chg != null) { g[k].chg += r.chg; g[k].base += r.price - r.chg; } }
    for (const m of months) { const h = v.history[m]; for (const r of rows) { const p = h[r.key]; if (p != null) { const G = g[r[field]]; G.series[m] = (G.series[m] || 0) + p; } } }
    // price index per group: month to month, only records priced in both months, so buying more records isn't growth
    const pts = [...cmpMonths.map(m => [m, v.history[m]]), ['now', Object.fromEntries(rows.filter(r => r.raw != null && r.src !== 'own').map(r => [r.key, r.raw]))]];
    for (const G of Object.values(g)) {
      G.idx = {}; let level = 0, prev = null;
      for (const [m, h] of pts) {
        if (prev) { let a = 0, b = 0; for (const r of rows) if (r[field] === G.key && h[r.key] != null && prev[r.key] != null) { a += h[r.key]; b += prev[r.key]; }
          if (b) level = (1 + level / 100) * (a / b) * 100 - 100; }
        if (Object.keys(h).length) { G.idx[m] = level; prev = h; }
      }
      G.sincePct = Object.keys(G.idx).length > 1 ? G.idx.now : null;
    }
    return Object.values(g).map(x => ({ ...x, pct: x.base ? x.chg / x.base * 100 : null })).sort((a,b) => b.now - a.now);
  }
  const src = { suggested: priced.filter(r => r.src==='suggested').length, lowest: priced.filter(r => r.src==='lowest').length };
  return { src, suggestErr: v.suggestErr || null, rows, total, count: rows.length, pricedCount: priced.length, chg: withChg.length ? chg : null, chgPct: base ? chg / base * 100 : null, snapMonth: snap ? mk : null,
    genres: groups('genre'), decades: groups('decade'), months, cmpMonths, scale, currency: v.currency || 'EUR', lastFull: v.lastFull, partial: v.partial, cursor: v.cursor, stats: v.stats, error: v.error, log: v.log || [] };
}

// A record added to the collection this month is 'new' — unless you untag it (e.g. you re-added a record you already had).
const isNew = (v, r) => { const f = v.newFlag && v.newFlag[r.key]; if (f != null) return !!f; return !!r.added && String(r.added).slice(0,7) === monthKey(); };

// Collection value over time, without new records: each step adds the price change of records you already had,
// minus records that left the collection. A record that first shows up only counts if you untagged it as new.
function timeline(v, scale = 1){
  if (!v || !v.releases) return null;
  const methodOf = m => (v.histMethod && v.histMethod[m]) || (m >= '2026-12' ? METHOD : 1);
  let pts = Object.values(v.weekly || {}).map(w => ({ t: w.at, p: w.p }));
  for (const m of Object.keys(v.history || {})) { if (methodOf(m) !== METHOD) continue;
    const t = (v.snapAt && v.snapAt[m]) || Date.UTC(+m.slice(0,4), +m.slice(5,7)-1, 1);
    if (!pts.some(x => Math.abs(x.t - t) < 2 * 864e5)) pts.push({ t, p: v.history[m] }); }
  pts.sort((a, b) => a.t - b.t);
  const nowP = Object.fromEntries(Object.entries(v.prices || {}).map(([k, x]) => [k, x.p]));
  const last = pts[pts.length - 1];
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  if (v.lastFull && last && sameDay(last.t, v.lastFull)) pts[pts.length - 1] = { t: v.lastFull, p: nowP };
  else if (v.lastFull && (!last || v.lastFull > last.t)) pts.push({ t: v.lastFull, p: nowP });
  if (!pts.length) return null;
  const ov = v.overrides || {}, val = (k, p) => typeof ov[k] === 'number' ? ov[k] : p * scale;
  const untagged = k => v.newFlag && v.newFlag[k] === false;
  const out = [], excl = {}; let value = 0, prev = null;   // excl: value a new record had when it arrived (never counted as a rise)
  for (const pt of pts) {
    const cur = { ...pt.p };
    if (prev) for (const k of Object.keys(prev)) if (cur[k] == null && v.releases[k]) cur[k] = prev[k];   // still owned, just not priced this time
    let step = 0, added = 0, addedN = 0, gone = 0;
    if (!prev) { for (const [k, p] of Object.entries(cur)) value += val(k, p); }
    else {
      for (const [k, p] of Object.entries(cur)) {
        if (prev[k] != null) step += val(k, p) - val(k, prev[k]);
        else if (untagged(k)) step += val(k, p);
        else { added += val(k, p); addedN++; excl[k] = val(k, p); }
      }
      for (const [k, p] of Object.entries(prev)) if (cur[k] == null) { step -= val(k, p) - (excl[k] || 0); gone++; }
      value += step;
    }
    out.push({ t: pt.t, value, step: prev ? step : null, added, addedN, gone });
    prev = cur;
  }
  return out;
}

// The collection's value comes from Discogs' own collection value (median of actual sales per record).
// The per-record prices (suggested price for one condition) are for comparing records, genres and decades;
// their sum is only used when the Discogs collection value isn't available.
function applyTo(prices, v){
  if (prices && prices.vinyl && prices.vinyl.median != null && prices.vinyl.src !== 'records') return prices;
  const s = summary(v);
  if (!prices || !s || !s.lastFull || s.pricedCount < s.count * 0.6) return prices;
  const fx = s.currency === 'EUR' ? 1 : (prices.rates && prices.rates[s.currency]) || null;
  if (!fx) return prices;
  return { ...prices, vinyl: { ...(prices.vinyl || {}), median: s.total * fx, src: 'records', records: s.pricedCount } };
}

window.VinylCore = { refresh, due, summary, applyTo, priceOf, monthKey, isNew, timeline, DEFAULT_COND };
})();
