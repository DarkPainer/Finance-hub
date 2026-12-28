/* Finance Hub — read crypto orders from screenshots of an exchange's order history (e.g. "BTC/USDT Buy … Avg. Filled Price … Filled/Order Value").
   Text recognition runs on the phone with Tesseract.js (loaded from a CDN the first time, ~10 MB, then cached by the browser).
   read(files) → { orders:[{ sym, quote, side, date, time, orderId, price, value, qty, cur }], skipped } */
(function(){
const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
let worker = null;
function loadScript(src){ return new Promise((ok, no) => { if (window.Tesseract) return ok(); const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Couldn’t load text recognition — check your connection.')); document.head.appendChild(s); }); }
async function getWorker(){ if (worker) return worker; await loadScript(TESS); worker = await window.Tesseract.createWorker('eng'); return worker; }

// dark or light screenshot → black text on white, twice the size, so grey labels and dates are read too
async function prep(file){
  const img = await createImageBitmap(file);
  const k = Math.min(2, 2400 / img.width), W = Math.round(img.width * k), H = Math.round(img.height * k);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H), a = d.data, hist = new Uint32Array(256);
  for (let i = 0; i < a.length; i += 4) { const v = Math.max(a[i], a[i+1], a[i+2]); a[i] = v; hist[v]++; }
  let n = 0, bg = 0; for (; bg < 256; bg++) { n += hist[bg]; if (n > a.length / 8) break; }   // median brightness ≈ the background
  const dark = bg < 128;
  for (let i = 0; i < a.length; i += 4) { const v = a[i], text = dark ? v > bg + 35 : v < bg - 35; a[i] = a[i+1] = a[i+2] = text ? 0 : 255; }
  g.putImageData(d, 0, 0);
  return c;
}

const num = s => { s = String(s || '').replace(/[^\d.,]/g, ''); if (!s) return null;
  const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
  if (lc > ld && s.length - lc - 1 !== 3) s = s.replace(/\./g, '').replace(',', '.'); else s = s.replace(/,/g, '');
  const v = parseFloat(s); return isFinite(v) ? v : null; };

function parse(text){
  const L = String(text).split(/\r?\n/).map(s => s.replace(/[|]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const orders = []; let o = null, skipped = 0;
  const done = () => { if (!o) return;
    if (o.status && !/fill/i.test(o.status)) skipped++;
    else if (o.date && o.value > 0 && o.price > 0) orders.push({ ...o, qty: +(o.value / o.price).toFixed(8) });
    else skipped++;
    o = null; };
  for (const s of L) {
    const p = s.match(/\b([A-Z0-9]{2,10})\s*\/\s*(USDT|USDC|FDUSD|USD|EUR)\b(.*)$/i);
    if (p && !/value|price/i.test(s)) { done(); o = { sym: p[1].toUpperCase(), quote: p[2].toUpperCase(), side: /sell/i.test(p[3]) ? 'sell' : 'buy' }; continue; }
    if (!o) continue;
    let m;
    if (!o.date && (m = s.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}:\d{2}(?::\d{2})?)(?:\s+(\d{5,}))?/))) { o.date = `${m[1]}-${m[2]}-${m[3]}`; o.time = m[4]; if (m[5]) o.orderId = m[5]; continue; }
    if (o.price == null && /avg|average|filled price|price/i.test(s) && !/\//.test(s) && (m = s.match(/([\d][\d.,]*)\s*$/))) { o.price = num(m[1]); continue; }
    if (o.value == null && (m = s.match(/([\d][\d.,]*)\s*\/\s*[\d][\d.,]*\s*(USDT|USDC|FDUSD|USD|EUR)/i))) { o.value = num(m[1]); o.cur = /EUR/i.test(m[2]) ? 'EUR' : 'USDT'; continue; }
    if (!o.status && (m = s.match(/status\s+(\w+)/i))) { o.status = m[1]; continue; }
  }
  done();
  return { orders, skipped };
}

async function read(files, onStep){
  const w = await getWorker(), out = []; let skipped = 0;
  for (let i = 0; i < files.length; i++) {
    onStep && onStep(i + 1, files.length);
    const r = await w.recognize(await prep(files[i]));
    const p = parse(r.data.text); skipped += p.skipped;
    for (const x of p.orders) if (!out.some(y => (x.orderId && y.orderId === x.orderId) || (y.sym === x.sym && y.date === x.date && y.time === x.time && y.value === x.value))) out.push(x);
  }
  return { orders: out, skipped };
}

window.OrderShot = { read, parse };
})();
