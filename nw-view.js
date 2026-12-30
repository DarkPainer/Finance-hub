/* Finance Hub — the Hub's net worth screen.
   Start: net worth with its line, every category listed below with its share line.
   Scroll up: the line grows and fills in with each category's share in its colour.
   Scroll down: net worth folds into a slim bar and the categories open two at a time; each share line grows into the
   category's own graph. Tap the top of an open category to go to its screen; tap its graph to step through its views
   (value · money in per month · profit · return), as far as there's data for them.
   NWView.render(el, data, onOpen) — data: { total, ch, pct, labels:[3], series:[n], cats:[{ key, name, col, v, ch, pct,
   t:[n], inM:[n]|null, pr:[n]|null, ret:[n]|null }] } (all series oldest first, same months). */
(function(){
const eur = v => '€' + Math.round(v).toLocaleString('nl-NL');
const sgn = v => (v >= 0 ? '+' : '−') + eur(Math.abs(v));
const pctTxt = p => p == null || !isFinite(p) ? '' : `${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(1)}%`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x)), lerp = (a, b, t) => a + (b - a) * t;
const ease = t => t < .5 ? 2*t*t : 1 - Math.pow(-2*t + 2, 2) / 2, io = t => t < .5 ? 4*t*t*t : 1 - Math.pow(-2*t + 2, 3) / 2;
const norm = a => { const lo = Math.min(...a), hi = Math.max(...a), r = hi - lo || 1; return a.map(v => 1 - (v - lo) / r); };
const curve = (X, ys, rev) => { const n = ys.length, idx = [...Array(n).keys()]; if (rev) idx.reverse(); let d = '';
  idx.forEach((i, k) => { const x = X(i), y = ys[i]; if (!k) { d += (rev ? ' L' : 'M') + `${x.toFixed(1)},${y.toFixed(1)}`; return; }
    const p = idx[k-1], m = (X(p) + x) / 2; d += ` C${m.toFixed(1)},${ys[p].toFixed(1)} ${m.toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`; }); return d; };

// which views a category has, and what each one draws (0..1 of the graph, 0 = top)
function viewsOf(c){ const v = [0]; if (c.inM && c.inM.some(x => x)) v.push(1); if (c.pr) v.push(2); if (c.ret) v.push(3); return v; }
function target(c, k){
  const n = c.t.length, zero = new Array(n).fill(0);
  if (k === 0) return { y: norm(c.t), b: zero, la: 1, z: 1, za: 0, f: 1, top: 0 };
  if (k === 1) { const mx = Math.max(1, ...c.inM.map(x => Math.max(0, x))); return { y: new Array(n).fill(1), b: c.inM.map(v => Math.max(0, v) / mx * .9), la: 0, z: 1, za: 0, f: 0, top: 24 }; }
  const s = k === 2 ? c.pr : c.ret, lo = Math.min(0, ...s), hi = Math.max(0, ...s), r = hi - lo || 1, neg = Math.min(...s) < 0;
  return { y: neg ? s.map(v => 1 - (v - lo) / r) : norm(s), b: zero, la: 1, z: neg ? 1 - (0 - lo) / r : 1, za: neg ? 1 : 0, f: 0, top: 24 };
}
function legend(c, k){
  const last = a => a[a.length - 1], col = v => v >= 0 ? 'var(--good)' : 'var(--bad)';
  if (k === 1) { const s = c.inM.reduce((a, b) => a + b, 0); return `Money in <b class="num" style="color:var(--text)">${eur(s)}</b> <span style="color:var(--muted)">in ${c.inM.length} months</span>`; }
  if (k === 2) return `Profit <b class="num" style="color:${col(last(c.pr))}">${sgn(last(c.pr))}</b>`;
  if (k === 3) return `Return <b class="num" style="color:${col(last(c.ret))}">${pctTxt(last(c.ret))}</b>`;
  return '';
}

function render(el, D, onOpen, opts){
  const sig = JSON.stringify(D);
  if (el._nw && el._nw.sig === sig) { el._nw.layout(); return; }
  const keep = el._nw ? { top: el._nw.S.scrollTop, mode: el._nw.mode, keys: el._nw.keys } : null;
  const N = D.cats.length, per = 2, groups = Math.ceil(N / per);
  const H = Math.max(420, el.clientHeight), W0 = Math.max(240, el.clientWidth - 44);
  const ROW = 58, HD_SLIM = 64, STEP = 520, UP = 300, VB = 200;
  const HD_START = Math.max(230, H - N * ROW - 30), HD_BIG = Math.max(HD_START + 60, H - Math.min(4, N) * ROW), LW_START = HD_START - 178, LW_BIG = HD_BIG - 178;
  const n = D.series.length, big = Math.max(...D.cats.map(c => c.v), 1);
  el.innerHTML = `<div class="nwx-scr"><div class="nwx-stage" style="height:${H}px;margin-bottom:-${H}px">
    <div class="nwx-hd"><div class="nwx-lbl">Net worth</div>${opts && opts.gear ? `<button class="nwx-gear" aria-label="Settings and data">${opts.gear}</button>` : ''}<div class="nwx-big num">${eur(D.total)}</div>
      <div class="nwx-chg num" style="color:${D.ch >= 0 ? 'var(--good)' : 'var(--bad)'}">${D.ch == null ? '' : `${sgn(D.ch)} · ${pctTxt(D.pct)} <span>this month</span>`}</div>
      <div class="nwx-chg2 num" style="color:${D.ch >= 0 ? 'var(--good)' : 'var(--bad)'}">${D.ch == null ? '' : `${sgn(D.ch)} · ${pctTxt(D.pct)}`}</div>
      <div class="nwx-lw"><svg viewBox="0 0 316 ${VB}" preserveAspectRatio="none"><g class="lay">${D.cats.map(c => `<path class="lf" style="fill:${c.col};fill-opacity:.38"/><path class="le" style="stroke:${c.col}" fill="none" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`).join('')}</g><path class="nwl" fill="none" style="stroke:var(--text)" stroke-width="1.8" vector-effect="non-scaling-stroke"/></svg></div>
      <div class="nwx-axis"><span>${esc(D.labels[0])}</span><span>${esc(D.labels[1])}</span><span>${esc(D.labels[2])}</span></div></div>
    ${D.cats.map((c, i) => `<div class="nwx-it" data-i="${i}">
      <div class="nwx-hb" data-i="${i}"><div class="t"><span class="n">${esc(c.name)}</span><span class="r"><span class="v num">${eur(c.v)}</span><span class="chev">›</span></span></div>
        <div class="cg num" style="color:${(c.ch || 0) >= 0 ? 'var(--good)' : 'var(--bad)'}">${c.ch == null ? '' : `${sgn(c.ch)}${c.pct != null ? ' · ' + pctTxt(c.pct) : ''}`}</div></div>
      <div class="nwx-gb" data-i="${i}"><div class="lg"></div><div class="dots">${viewsOf(c).length > 1 ? viewsOf(c).map(k => `<i data-k="${k}"></i>`).join('') : ''}</div>
        <div class="s2"><svg class="m"><defs><linearGradient id="nwf${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${c.col};stop-opacity:.22"/><stop offset="1" style="stop-color:${c.col};stop-opacity:0"/></linearGradient></defs>
          <line class="tr" style="stroke:var(--line)" stroke-linecap="round"/><line class="zl" style="stroke:var(--muted)" stroke-dasharray="3 4" stroke-opacity=".6"/>
          <g class="bars">${c.t.map(() => `<rect style="fill:${c.col}" opacity=".6" rx="1.5"/>`).join('')}</g>
          <path class="ar" fill="url(#nwf${i})"/><path class="ln" fill="none" style="stroke:${c.col}" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <div class="lab"><span class="num">${Math.round(c.v / Math.max(1, D.total) * 100)}%</span><span class="num" style="color:${(c.ch || 0) >= 0 ? 'var(--good)' : 'var(--bad)'};width:54px;text-align:right">${c.ch == null ? '' : sgn(c.ch)}</span></div></div>
        <div class="ax"><span>${esc(D.labels[0])}</span><span>${esc(D.labels[1])}</span><span>${esc(D.labels[2])}</span></div></div></div>`).join('')}
  </div><div class="nwx-snap" style="height:${UP}px"></div>${Array.from({ length: groups + 1 }, () => `<div class="nwx-snap" style="height:${STEP}px"></div>`).join('')}<div style="height:${Math.max(0, H - STEP)}px"></div></div>`;
  const S = el.querySelector('.nwx-scr'), hd = el.querySelector('.nwx-hd'), items = [...el.querySelectorAll('.nwx-it')];
  const q = s => hd.querySelector(s), big1 = q('.nwx-big'), lw = q('.nwx-lw'), ax = q('.nwx-axis'), chg = q('.nwx-chg'), chg2 = q('.nwx-chg2'), lbl = q('.nwx-lbl');
  const keys = D.cats.map(c => c.key);
  const mode = D.cats.map((c, i) => { const j = keep ? keep.keys.indexOf(c.key) : -1; const m = j >= 0 ? keep.mode[j] : 0; return viewsOf(c).includes(m) ? m : 0; });
  const ST = D.cats.map((c, i) => ({ ...target(c, mode[i]) }));

  // net worth: one line that bends from its own range to a scale from zero, shares filling in under it
  const tl = D.series, tLo = Math.min(...tl), tHi = Math.max(...tl), tR = tHi - tLo || 1, tTop = tHi * 1.04;
  const Xh = i => i / Math.max(1, n - 1) * 316;
  function drawNW(up){
    const yR = v => 6 + (1 - (v - tLo) / tR) * (VB - 12), yZ = v => VB - Math.max(0, v) / (tTop || 1) * (VB - 6), Y = tl.map(v => lerp(yR(v), yZ(v), up));
    lw.querySelector('.nwl').setAttribute('d', curve(Xh, Y));
    const acc = new Array(n).fill(0), fills = lw.querySelectorAll('.lf'), edges = lw.querySelectorAll('.le');
    D.cats.forEach((c, k) => { const lo = acc.map((a, i) => VB - (VB - Y[i]) * (tl[i] > 0 ? a / tl[i] : 0)); c.t.forEach((v, i) => acc[i] += Math.max(0, v));
      const hi = acc.map((a, i) => VB - (VB - Y[i]) * (tl[i] > 0 ? a / tl[i] : 0)); fills[k].setAttribute('d', curve(Xh, hi) + curve(Xh, lo, true) + ' Z'); edges[k].setAttribute('d', curve(Xh, hi)); });
    lw.querySelector('.lay').style.opacity = up;
  }
  function frame(){
    const up = ease(clamp(1 - S.scrollTop / UP)), p = Math.max(0, S.scrollTop - UP) / STEP, fold = ease(clamp(p));
    const HD = lerp(HD_START, HD_BIG, up), LW = lerp(LW_START, LW_BIG, up), hh = lerp(HD, HD_SLIM, fold);
    hd.style.height = hh + 'px'; hd.style.paddingTop = lerp(22, 12, fold) + 'px';
    big1.style.fontSize = lerp(40, 20, fold) + 'px'; lbl.style.fontSize = lerp(13, 11, fold) + 'px';
    lw.style.height = lerp(LW, 0, fold) + 'px'; lw.style.opacity = clamp(1 - fold * 1.15); lw.style.marginTop = lerp(14, 0, fold) + 'px';
    ax.style.opacity = 1 - fold; ax.style.marginTop = lerp(6, 0, fold) + 'px';
    chg.style.opacity = clamp(1 - fold * 2); chg.style.height = lerp(19, 0, fold) + 'px'; chg2.style.opacity = clamp(fold * 2 - 1);
    drawNW(up);
    const gear = hd.querySelector('.nwx-gear'); if (gear) { gear.style.opacity = clamp(1 - fold * 2); gear.style.pointerEvents = fold > .5 ? 'none' : 'auto'; }
    const avail = H - hh, openH = (avail - ROW + 1) / 2, qq = Math.max(0, p - 1);
    let y = 0; const pos = [];
    items.forEach((it, i) => { const g = Math.floor(i / per); const e = p < 1 ? (g === 0 ? ease(clamp(p)) : 0) : ease(clamp(1 - Math.abs(qq - g))); const h = lerp(ROW, openH, e); pos.push([y, h, e]); y += h; });
    const g0 = Math.floor(p < 1 ? 0 : qq), f = p < 1 ? 0 : qq - g0;
    const yA = pos[Math.min(N - 1, g0 * per)][0], yB = pos[Math.min(N - 1, Math.min(groups - 1, g0 + 1) * per)][0], off = lerp(yA, yB, ease(f));
    const room = [];
    items.forEach((it, i) => { const [yy, h, e] = pos[i];
      const hb = it.querySelector('.nwx-hb'), gb = it.querySelector('.nwx-gb'), nm = it.querySelector('.n'), vv = it.querySelector('.v');
      const px = lerp(0, 12, e), py = lerp(0, 10, e); for (const b of [hb, gb]) { b.style.padding = `${py}px ${px}px`; b.style.background = `rgba(127,127,127,${.09 * e})`; }
      gb.style.marginTop = lerp(6, 8, e) + 'px'; nm.style.fontSize = lerp(15, 20, e) + 'px'; vv.style.fontSize = lerp(15, 20, e) + 'px';
      const cg = it.querySelector('.cg'), ec = clamp((e - .45) / .55); cg.style.height = lerp(0, 20, ec) + 'px'; cg.style.marginTop = lerp(0, 6, ec) + 'px';
      const axi = it.querySelector('.ax'); axi.style.height = lerp(0, 16, e) + 'px'; it.style.paddingTop = '14px'; });
    items.forEach((it, i) => { const h = pos[i][1], hb = it.querySelector('.nwx-hb'), axi = it.querySelector('.ax'), e = pos[i][2];
      room.push(h - 14 - hb.offsetHeight - lerp(6, 8, e) - 2 * lerp(0, 10, e) - 6 - axi.offsetHeight - lerp(4, 12, e)); });
    items.forEach((it, i) => {
      const [yy, h, e] = pos[i], c = D.cats[i]; it.style.top = (hh + yy - off) + 'px'; it.style.height = h + 'px'; it.style.paddingTop = lerp(14, 14, e) + 'px';
      if (e < .6 && mode[i]) { mode[i] = 0; Object.assign(ST[i], target(c, 0)); }
      const hb = it.querySelector('.nwx-hb'), gb = it.querySelector('.nwx-gb'), nm = it.querySelector('.n'), vv = it.querySelector('.v');
      const px = lerp(0, 12, e), py = lerp(0, 10, e); for (const b of [hb, gb]) { b.style.padding = `${py}px ${px}px`; b.style.background = `rgba(127,127,127,${.09 * e})`; }
      gb.style.marginTop = lerp(6, 8, e) + 'px'; it.querySelector('.chev').style.opacity = e;
      nm.style.fontSize = lerp(15, 20, e) + 'px'; nm.style.fontWeight = e > .5 ? 600 : 400; nm.style.color = e > .5 ? 'var(--text)' : 'var(--text-2)'; vv.style.fontSize = lerp(15, 20, e) + 'px';
      const cg = it.querySelector('.cg'), ec = clamp((e - .45) / .55); cg.style.height = lerp(0, 20, ec) + 'px'; cg.style.marginTop = lerp(0, 6, ec) + 'px'; cg.style.opacity = ec;
      const lab = it.querySelector('.lab'), labW = lerp(104, 0, e); lab.style.width = labW + 'px'; lab.style.opacity = clamp(1 - e * 3.5);
      const axi = it.querySelector('.ax'); axi.style.height = lerp(0, 16, e) + 'px'; axi.style.opacity = clamp((e - .6) / .4);
      const dots = it.querySelector('.dots'); dots.style.opacity = clamp((e - .7) / .3); dots.querySelectorAll('i').forEach(d => d.classList.toggle('on', +d.dataset.k === mode[i]));
      const lg = it.querySelector('.lg'); if (lg.dataset.m !== String(mode[i])) { lg.dataset.m = mode[i]; lg.style.opacity = 0; clearTimeout(lg._t); lg._t = setTimeout(() => { lg.innerHTML = legend(c, mode[i]); lg.style.opacity = 1; lg._t = null; }, 350); }
      else if (!lg._t) lg.style.opacity = clamp((e - .7) / .3);
      const W = W0 - 2 * px - labW - (labW > .5 ? 8 : 0), chartH = Math.max(4, room[i]), Hs = Math.max(4, lerp(4, chartH, clamp(e * 1.6)));
      const svg = it.querySelector('svg.m'); svg.setAttribute('width', W); svg.setAttribute('height', Hs); svg.setAttribute('viewBox', `0 0 ${W} ${Hs}`);
      const nn = c.t.length, barW = W * c.v / big, pad = 4, st = ST[i], top = st.top * e, yAt = u => top + pad + u * (Hs - top - 2 * pad);
      const P = st.y.map((u, j) => [lerp(j / (nn - 1) * barW, j / (nn - 1) * W, e), lerp(Hs / 2, yAt(u), e)]);
      let d = `M${P[0][0]},${P[0][1]}`; for (let j = 1; j < nn; j++) { const [x0, y0] = P[j-1], [x1, y1] = P[j], m = (x0 + x1) / 2; d += ` C${m},${y0} ${m},${y1} ${x1},${y1}`; }
      const ln = it.querySelector('.ln'); ln.setAttribute('d', d); ln.setAttribute('stroke-width', lerp(4, 2, e)); ln.style.opacity = lerp(1, st.la, e);
      const ar = it.querySelector('.ar'); ar.setAttribute('d', d + ` L${P[nn-1][0]},${Hs} L${P[0][0]},${Hs} Z`); ar.style.opacity = e * st.f;
      const zl = it.querySelector('.zl'), zy = yAt(st.z); zl.setAttribute('x1', 0); zl.setAttribute('x2', W); zl.setAttribute('y1', zy); zl.setAttribute('y2', zy); zl.style.opacity = st.za * e;
      const bw = W / nn * .42; it.querySelectorAll('.bars rect').forEach((rc, j) => { const bh = st.b[j] * (Hs - top - pad) * e; rc.setAttribute('x', (j + .5) / nn * W - bw / 2); rc.setAttribute('width', bw); rc.setAttribute('y', Hs - bh); rc.setAttribute('height', Math.max(0, bh)); });
      const tr = it.querySelector('.tr'); tr.setAttribute('x1', 0); tr.setAttribute('x2', W); tr.setAttribute('y1', Hs / 2); tr.setAttribute('y2', Hs / 2); tr.setAttribute('stroke-width', 4); tr.style.opacity = 1 - e;
    });
  }
  // a timed, eased switch between views
  const anims = {};
  const tick = now => { let moving = false; for (const i in anims) { const a = anims[i], st = ST[i], pr = Math.min(1, (now - a.t0) / 900), k = io(pr), L = (x, y) => x + (y - x) * k;
      st.y = a.from.y.map((v, j) => L(v, a.to.y[j])); st.b = a.from.b.map((v, j) => L(v, a.to.b[j])); for (const kk of ['la', 'z', 'za', 'f', 'top']) st[kk] = L(a.from[kk], a.to[kk]);
      if (pr < 1) moving = true; else delete anims[i]; } frame(); if (moving) requestAnimationFrame(tick); };
  el.onclick = ev => { if (ev.target.closest('.nwx-gear')) { opts && opts.onGear && opts.onGear(); return; } const g = ev.target.closest('.nwx-gb'), hb = ev.target.closest('.nwx-hb'), it = ev.target.closest('.nwx-it'); if (!it) return; const i = +it.dataset.i, c = D.cats[i];
    const open = parseFloat(it.style.height) > 120;
    if (g && open) { const vs = viewsOf(c); if (vs.length < 2) { onOpen(c.key); return; } mode[i] = vs[(vs.indexOf(mode[i]) + 1) % vs.length];
      anims[i] = { t0: performance.now(), from: JSON.parse(JSON.stringify(ST[i])), to: target(c, mode[i]) }; requestAnimationFrame(tick); return; }
    onOpen(c.key); };
  let raf = 0; S.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; frame(); }); }, { passive: true });
  S.scrollTop = keep ? keep.top : UP; frame();
  el._nw = { sig, S, mode, keys, layout: frame };
}
window.NWView = { render };
})();
