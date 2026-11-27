import * as store from './store.js';

// ---------------------------------------------------------------------------
// State & helpers
// ---------------------------------------------------------------------------
const $ = id => document.getElementById(id);
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SVG = 'http://www.w3.org/2000/svg';

let data = { categories: [], transactions: [], savings: [], meta: {} };
let period = localGet('period') || 'all';   // 'all' or 'YYYY-MM'
let editingId = null;
let kind = 'Living';
let kindFilter = '';
let search = '';
let entryLimit = 80;

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const mIdx = m => Number(m.slice(5, 7)) - 1;
const mShort = m => MONTH_SHORT[mIdx(m)];
const mLong = m => `${MONTH_LONG[mIdx(m)]} ${m.slice(0, 4)}`;
function prevMonth(m) {
  let y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1;
  if (mo === 0) { y--; mo = 12; }
  return `${y}-${String(mo).padStart(2, '0')}`;
}
function money(n, digits) {
  const x = Number(n) || 0;
  const d = digits ?? (Math.abs(x % 1) > 0.004 ? 2 : 0);
  return x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function compact(n) {
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (a >= 1e4) return Math.round(n / 1e3) + 'K';
  return money(n, 0);
}
const catById = id => data.categories.find(c => c.id === id);

function toast(msg, isErr) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, isErr ? 4500 : 1800);
}

// Called by the store whenever anything changes (here or on another device).
function receive(next) {
  data = next;
  if (period !== 'all' && !allMonths().includes(period)) period = 'all';
  if (editingId && !data.transactions.some(t => t.id === editingId)) cancelEdit();
  render();
}

// Same checks as the database rules, so mistakes are explained before saving.
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
function parseEntry(b) {
  if (!MONTH_RE.test(b.month || '')) throw new Error('Pick a month');
  const day = b.day === '' || b.day === null || b.day === undefined ? null : Number(b.day);
  if (day !== null && !(Number.isInteger(day) && day >= 1 && day <= 31)) throw new Error('Day must be 1–31');
  const item = String(b.item || '').trim().slice(0, 200);
  if (!item) throw new Error('Describe what it was');
  const cat = catById(b.category_id);
  if (!cat) throw new Error('Pick a category');
  const k = cat.kind === 'Income' ? 'Income' : (b.kind === 'Surviving' || b.kind === 'Living' ? b.kind : cat.kind);
  const raw = String(b.amount ?? '').replace(',', '.');
  const amount = Number(raw);
  if (raw === '' || !Number.isFinite(amount) || amount < 0) throw new Error('Amount must be a number, 0 or more');
  return { month: b.month, day, item, category_id: cat.id, kind: k, amount: Math.round(amount * 100) / 100,
    note: String(b.note || '').trim().slice(0, 500) };
}

// ---------------------------------------------------------------------------
// Calculations
// ---------------------------------------------------------------------------
function allMonths() {
  const s = new Set([nowMonth()]);
  data.transactions.forEach(t => s.add(t.month));
  data.savings.forEach(r => s.add(r.month));
  return [...s].sort();
}
const inPeriod = t => period === 'all' || t.month === period;

function totals(filter) {
  const r = { Surviving: 0, Living: 0, Income: 0 };
  for (const t of data.transactions) if (filter(t)) r[t.kind] += t.amount;
  r.spent = r.Surviving + r.Living;
  r.net = r.Income - r.spent;
  return r;
}

// ---------------------------------------------------------------------------
// Period picker
// ---------------------------------------------------------------------------
function renderPeriods() {
  const nav = $('periods');
  const ms = allMonths();
  const years = [...new Set(ms.map(m => m.slice(0, 4)))];
  let html = `<button data-p="all" class="${period === 'all' ? 'on' : ''}">All</button>`;
  for (const y of years) {
    html += `<span class="yr">${y}</span>`;
    html += ms.filter(m => m.startsWith(y))
      .map(m => `<button data-p="${m}" class="${period === m ? 'on' : ''}">${mShort(m)}</button>`).join('');
  }
  nav.innerHTML = html;
}
$('periods').addEventListener('click', e => {
  const b = e.target.closest('button[data-p]');
  if (b) setPeriod(b.dataset.p);
});
function setPeriod(p) {
  period = p;
  localSet('period', p);
  entryLimit = 80;
  if (!editingId && p !== 'all') { $('f-month').value = p; prefillDay(); }
  render();
}

// ---------------------------------------------------------------------------
// Summary tiles
// ---------------------------------------------------------------------------
function deltaHtml(cur, prev, upIsGood, label) {
  if (prev === null) return `<span>&nbsp;</span>`;
  const d = cur - prev;
  if (Math.abs(d) < 0.5) return `<span>Same as ${label}</span>`;
  const good = (d > 0) === upIsGood;
  return `<span class="${good ? 'good' : 'bad'}">${d > 0 ? '▲' : '▼'} ${money(Math.abs(d), 0)}</span> vs ${label}`;
}

function renderTiles() {
  const t = totals(inPeriod);
  let prev = null, label = '';
  if (period !== 'all') {
    const pm = prevMonth(period);
    if (data.transactions.some(x => x.month === pm)) { prev = totals(x => x.month === pm); label = mShort(pm); }
  }
  const monthsCount = period === 'all' ? new Set(data.transactions.filter(x => x.kind !== 'Income').map(x => x.month)).size : 1;
  const sShare = t.spent ? t.Surviving / t.spent : 0;
  const kept = t.Income > 0 ? t.net / t.Income : null;
  const prevKept = prev && prev.Income > 0 ? prev.net / prev.Income : null;

  $('tiles').innerHTML = `
    <div class="card tile">
      <div class="label">Spent</div>
      <div class="value">${money(t.spent, 0)}<small>CZK</small></div>
      <div class="split" role="img" aria-label="Surviving ${money(t.Surviving, 0)} CZK, Living ${money(t.Living, 0)} CZK">
        ${t.Surviving ? `<span style="flex:${t.Surviving};background:var(--s)"></span>` : ''}
        ${t.Living ? `<span style="flex:${t.Living};background:var(--l)"></span>` : ''}
        ${t.spent ? '' : `<span style="flex:1;background:var(--grid)"></span>`}
      </div>
      <div class="split-legend">
        <span><i class="key s"></i>Surviving ${money(t.Surviving, 0)} · ${Math.round(sShare * 100)}%</span>
        <span><i class="key l"></i>Living ${money(t.Living, 0)}</span>
      </div>
    </div>
    <div class="card tile">
      <div class="label">Earned</div>
      <div class="value">${money(t.Income, 0)}<small>CZK</small></div>
      <div class="delta">${prev ? deltaHtml(t.Income, prev.Income, true, label) : (period === 'all' ? `${monthsCount} months of data` : '&nbsp;')}</div>
    </div>
    <div class="card tile">
      <div class="label">Left over</div>
      <div class="value">${t.net < 0 ? '−' : ''}${money(Math.abs(t.net), 0)}<small>CZK</small></div>
      <div class="delta">${prev ? deltaHtml(t.net, prev.net, true, label) : (t.Income === 0 && t.spent > 0 ? 'No income recorded yet' : '&nbsp;')}</div>
    </div>
    <div class="card tile">
      <div class="label">${period === 'all' ? 'Average spent / month' : 'Share of income kept'}</div>
      <div class="value">${period === 'all'
        ? `${money(monthsCount ? t.spent / monthsCount : 0, 0)}<small>CZK</small>`
        : kept === null ? '—' : `${Math.round(kept * 100)}<small>%</small>`}</div>
      <div class="delta">${period === 'all'
        ? (t.Income > 0 ? `Kept ${Math.round((t.net / t.Income) * 100)}% of all income` : '&nbsp;')
        : (kept !== null && prevKept !== null
          ? `${Math.round(prevKept * 100)}% in ${label}`
          : kept === null ? 'Add income to see this' : '&nbsp;')}</div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Cashflow chart (stacked Surviving + Living columns, Earned line, one axis)
// ---------------------------------------------------------------------------
function niceTicks(max) {
  if (max <= 0) return [0, 1000];
  const raw = max / 4;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * p).find(s => s >= raw);
  const ticks = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}
function el(name, attrs, parent) {
  const n = document.createElementNS(SVG, name);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
}
// Column with a 4px rounded top and a square base.
function colPath(x, y, w, h, r) {
  r = Math.min(r, h, w / 2);
  if (h <= 0) return '';
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

function renderCash() {
  const box = $('cash-chart');
  box.innerHTML = '';
  const ms = allMonths().filter(m => data.transactions.some(t => t.month === m) || m === nowMonth());
  const rows = ms.map(m => ({ m, ...totals(t => t.month === m) }));
  $('cash-legend').innerHTML = `
    <span><i class="key s"></i>Surviving</span>
    <span><i class="key l"></i>Living</span>
    <span><i class="key i"></i>Earned</span>`;

  const W = box.clientWidth || 600, H = box.clientHeight || 290;
  const pad = { l: 44, r: 16, t: 22, b: 26 };
  const max = Math.max(1, ...rows.map(r => Math.max(r.spent, r.Income)));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const y = v => pad.t + ih - (v / top) * ih;
  const band = iw / Math.max(rows.length, 1);
  const bw = Math.min(28, band * 0.5);
  const cx = i => pad.l + band * i + band / 2;

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Monthly spending and income' }, box);
  for (const v of ticks) {
    el('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: v === 0 ? 'baseline' : 'gridline' }, svg);
    const tx = el('text', { x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, svg);
    tx.textContent = top >= 1e4 ? compact(v) : money(v, 0);
  }

  const showCaps = rows.length <= 9;
  rows.forEach((r, i) => {
    const hit = el('rect', { x: pad.l + band * i + 2, y: pad.t - 14, width: band - 4, height: ih + 14 + pad.b, rx: 8,
      class: 'col-hit' + (period === r.m ? ' sel' : ''), tabindex: 0, role: 'button',
      'aria-label': `${mLong(r.m)}: spent ${money(r.spent, 0)}, earned ${money(r.Income, 0)}` }, svg);
    hit.addEventListener('pointermove', e => showTip(e, cashTip(r)));
    hit.addEventListener('pointerleave', hideTip);
    hit.addEventListener('click', () => setPeriod(period === r.m ? 'all' : r.m));
    hit.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPeriod(period === r.m ? 'all' : r.m); } });

    const x = cx(i) - bw / 2;
    const gap = r.Surviving && r.Living ? 2 : 0;
    const hs = (r.Surviving / top) * ih;
    const hl = (r.Living / top) * ih;
    if (r.Surviving) {
      // Bottom segment: square at the baseline; rounded top only if nothing sits on it.
      const d = r.Living ? `M${x},${y(0)} V${y(0) - hs} H${x + bw} V${y(0)} Z` : colPath(x, y(0) - hs, bw, hs, 4);
      el('path', { d, fill: 'var(--s)', 'pointer-events': 'none' }, svg);
    }
    if (r.Living) {
      const base = y(0) - hs - gap;
      el('path', { d: colPath(x, base - hl, bw, hl, 4), fill: 'var(--l)', 'pointer-events': 'none' }, svg);
    }
    const capY = y(r.spent) - 7;
    const dotClash = r.Income > 0 && Math.abs(y(r.Income) - (capY - 4)) < 14;
    if (showCaps && r.spent && !dotClash) {
      const t = el('text', { x: cx(i), y: capY, 'text-anchor': 'middle', class: 'end-label' }, svg);
      t.textContent = money(r.spent, 0);
    }
    const xl = el('text', { x: cx(i), y: H - 6, 'text-anchor': 'middle', class: 'xlabel' + (period === r.m ? ' sel' : '') }, svg);
    xl.textContent = rows.length > 12 ? mShort(r.m)[0] : mShort(r.m);
  });

  // Earned line (skip months with no income recorded so it does not dive to zero).
  const pts = rows.map((r, i) => r.Income > 0 ? [cx(i), y(r.Income)] : null);
  const segs = [];
  let cur = [];
  pts.forEach(p => { if (p) cur.push(p); else if (cur.length) { segs.push(cur); cur = []; } });
  if (cur.length) segs.push(cur);
  segs.forEach(s => { if (s.length > 1) el('polyline', { points: s.map(p => p.join(',')).join(' '), class: 'inc-line' }, svg); });
  pts.forEach(p => { if (p) el('circle', { cx: p[0], cy: p[1], r: 4.5, class: 'inc-dot' }, svg); });
}

function cashTip(r) {
  return `<div class="t-title">${mLong(r.m)}</div>
    <div class="t-row"><span><i class="key s"></i>Surviving</span><b>${money(r.Surviving)}</b></div>
    <div class="t-row"><span><i class="key l"></i>Living</span><b>${money(r.Living)}</b></div>
    <div class="t-row"><span>Total spent</span><b>${money(r.spent)}</b></div>
    <hr>
    <div class="t-row"><span><i class="key i"></i>Earned</span><b>${money(r.Income)}</b></div>
    <div class="t-row"><span>Left over</span><b>${r.net < 0 ? '−' : ''}${money(Math.abs(r.net))}</b></div>`;
}

// ---------------------------------------------------------------------------
// Category ranking
// ---------------------------------------------------------------------------
// Pie of spending by category. Colours follow the category, not its rank this
// month: the 7 biggest categories of all time own a colour slot each, and slices
// are always drawn in slot order (so only validated neighbour pairs ever touch).
// Everything else folds into a grey "Other" slice, drawn last.
const PIE_SLOTS = 7;

function pieSlots() {
  const all = new Map();
  for (const t of data.transactions) {
    if (t.kind === 'Income') continue;
    const name = catById(t.category_id)?.name || '?';
    all.set(name, (all.get(name) || 0) + t.amount);
  }
  return [...all.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, PIE_SLOTS).map(([n]) => n);
}

function arcPath(cx, cy, r0, r1, a0, a1) {
  const p = (r, a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = p(r1, a0), [x1, y1] = p(r1, a1), [x2, y2] = p(r0, a1), [x3, y3] = p(r0, a0);
  return `M${x0},${y0} A${r1},${r1} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${r0},${r0} 0 ${large} 0 ${x3},${y3} Z`;
}

function renderCats() {
  const slots = pieSlots();
  const map = new Map();
  for (const t of data.transactions) {
    if (t.kind === 'Income' || !inPeriod(t)) continue;
    const name = catById(t.category_id)?.name || '?';
    const c = map.get(name) || { name, amount: 0, count: 0, kinds: new Set() };
    c.amount += t.amount; c.count++; c.kinds.add(t.kind);
    map.set(name, c);
  }
  const total = [...map.values()].reduce((s, c) => s + c.amount, 0);
  $('cat-sub').textContent = period === 'all' ? 'All months, by category' : `${mLong(period)}, by category`;
  const box = $('cat-chart');
  if (!total) { box.innerHTML = `<div class="empty">No spending recorded for this period yet.</div>`; return; }

  const slices = slots.filter(n => map.get(n)?.amount > 0)
    .map(n => ({ ...map.get(n), color: `var(--c${slots.indexOf(n) + 1})` }));
  const rest = [...map.values()].filter(c => !slots.includes(c.name) && c.amount > 0).sort((a, b) => b.amount - a.amount);
  if (rest.length) {
    slices.push({ name: 'Other', other: rest, color: 'var(--c-other)', kinds: new Set(),
      amount: rest.reduce((s, c) => s + c.amount, 0), count: rest.reduce((s, c) => s + c.count, 0) });
  }

  const S = 200, cx = S / 2, cy = S / 2, r1 = 96, r0 = 62;
  const svg = el('svg', { viewBox: `0 0 ${S} ${S}`, class: 'pie', role: 'img',
    'aria-label': 'Spending by category: ' + slices.map(s => `${s.name} ${Math.round(s.amount / total * 100)}%`).join(', ') });
  let a = 0;
  slices.forEach((s, i) => {
    const sweep = (s.amount / total) * Math.PI * 2;
    const d = slices.length === 1
      ? arcPath(cx, cy, r0, r1, 0, Math.PI) + arcPath(cx, cy, r0, r1, Math.PI, Math.PI * 2 - 1e-6)
      : arcPath(cx, cy, r0, r1, a, a + sweep);
    const path = el('path', { d, fill: s.color, class: 'slice', 'data-i': i }, svg);
    s.mid = a + sweep / 2;
    const show = e => { focusSlice(i); showTip(e, sliceTip(s, total)); };
    path.addEventListener('pointermove', show);
    path.addEventListener('pointerdown', show);
    path.addEventListener('pointerleave', () => { focusSlice(-1); hideTip(); });
    a += sweep;
  });
  const t1 = el('text', { x: cx, y: cy - 2, 'text-anchor': 'middle', class: 'pie-total' }, svg);
  t1.textContent = compact(total);
  const t2 = el('text', { x: cx, y: cy + 16, 'text-anchor': 'middle', class: 'pie-label' }, svg);
  t2.textContent = 'CZK spent';

  const legend = document.createElement('div');
  legend.className = 'pie-legend';
  legend.innerHTML = slices.map((s, i) => `
    <div class="pl-row" data-i="${i}">
      <i class="swatch" style="background:${s.color}"></i>
      <span class="pl-name">${esc(s.name)}${s.other ? '' : [...s.kinds].map(k => `<span class="tag ${k[0]}" title="${k}">${k[0]}</span>`).join('')}</span>
      <span class="pl-amt">${money(s.amount, 0)}</span>
      <span class="pl-pct">${Math.round(s.amount / total * 100)}%</span>
    </div>
    ${s.other ? `<div class="pl-other">${s.other.map(o => `${esc(o.name)} ${money(o.amount, 0)}`).join(' · ')}</div>` : ''}`).join('');
  legend.querySelectorAll('.pl-row').forEach(row => {
    const i = +row.dataset.i;
    row.addEventListener('pointerenter', () => focusSlice(i));
    row.addEventListener('pointerleave', () => focusSlice(-1));
  });

  box.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'pie-wrap';
  wrap.appendChild(svg);
  box.append(wrap, legend);

  function focusSlice(i) {
    box.classList.toggle('focusing', i >= 0);
    box.querySelectorAll('.slice').forEach(p => p.classList.toggle('on', +p.dataset.i === i));
    box.querySelectorAll('.pl-row').forEach(r => r.classList.toggle('on', +r.dataset.i === i));
  }
}

function sliceTip(s, total) {
  const head = `<div class="t-title">${esc(s.name)}</div>
    <div class="t-row"><span>Amount</span><b>${money(s.amount)} CZK</b></div>
    <div class="t-row"><span>Share of spending</span><b>${(s.amount / total * 100).toFixed(1)}%</b></div>
    <div class="t-row"><span>Entries</span><b>${s.count}</b></div>`;
  if (!s.other) return head;
  return head + '<hr>' + s.other.map(o => `<div class="t-row"><span>${esc(o.name)}</span><b>${money(o.amount, 0)}</b></div>`).join('');
}

// ---------------------------------------------------------------------------
// Savings
// ---------------------------------------------------------------------------
function currencies() {
  const order = ['CZK', 'EUR', 'UAH', 'JPY', 'USD'];
  return [...new Set(data.savings.map(s => s.currency))]
    .sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
}

function renderSavings() {
  const curs = currencies();
  const box = $('sav-tiles');
  const upto = period === 'all' ? '9999-99' : period;
  if (!curs.length) { box.innerHTML = `<div class="empty">No balances yet. Use “Update balances” to add them.</div>`; return; }
  const names = { CZK: 'Emergency fund', EUR: 'Euro', UAH: 'Hryvnia', JPY: 'Yen', USD: 'US dollar' };
  box.innerHTML = '';
  for (const c of curs) {
    const series = data.savings.filter(s => s.currency === c).sort((a, b) => a.month.localeCompare(b.month));
    const known = series.filter(s => s.month <= upto);
    const last = known[known.length - 1];
    const prev = known[known.length - 2];
    const div = document.createElement('div');
    div.className = 'sav';
    let delta = '&nbsp;';
    if (last && prev) {
      const d = last.amount - prev.amount;
      delta = Math.abs(d) < 0.005 ? `Same as ${mShort(prev.month)}`
        : `<span class="${d > 0 ? 'good' : 'bad'}">${d > 0 ? '▲' : '▼'} ${money(Math.abs(d))}</span> vs ${mShort(prev.month)}`;
    }
    div.innerHTML = `
      <div class="label"><span>${names[c] || c}</span><span class="hint">${last ? mShort(last.month) + ' ' + last.month.slice(0, 4) : ''}</span></div>
      <div class="value">${last ? money(last.amount) : '—'}<small>${c}</small></div>
      <div class="tile delta" style="padding:0">${delta}</div>`;
    box.appendChild(div);
    if (known.length > 1) {
      const w = Math.max(60, div.clientWidth - 30), h = 34, vals = known.map(s => s.amount);
      const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
      const px = i => 5 + (i / (known.length - 1)) * (w - 10);
      const py = v => h - 5 - ((v - lo) / span) * (h - 10);
      const svg = el('svg', { viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' }, div);
      el('polyline', { points: known.map((s, i) => `${px(i)},${py(s.amount)}`).join(' '), class: 'spark' }, svg);
      const lastV = known[known.length - 1].amount;
      el('circle', { cx: px(known.length - 1), cy: py(lastV), r: 4.5, class: 'spark-end' }, svg);
      const show = e => showTip(e, `<div class="t-title">${names[c] || c} (${c})</div>` +
        known.map(s => `<div class="t-row"><span>${mShort(s.month)} ${s.month.slice(0, 4)}</span><b>${money(s.amount)}</b></div>`).join(''));
      div.addEventListener('pointermove', show);
      div.addEventListener('pointerdown', show);
      div.addEventListener('pointerleave', hideTip);
    }
  }
  $('sav-sub').textContent = period === 'all' ? 'Latest balances, end of month' : `Balances as of ${mLong(period)}`;
}

function openSavingsForm(month) {
  const f = $('sav-form');
  f.hidden = false;
  $('sav-month').value = month;
  fillSavingsInputs();
  $('sav-inputs').querySelector('input')?.focus();
}
function fillSavingsInputs() {
  const m = $('sav-month').value;
  const curs = currencies().length ? currencies() : ['CZK'];
  $('sav-inputs').innerHTML = curs.map(c => {
    const row = data.savings.find(s => s.month === m && s.currency === c);
    return `<label class="f"><span>${c}</span><input type="number" step="0.01" min="0" data-cur="${c}" value="${row ? row.amount : ''}" placeholder="—"></label>`;
  }).join('');
}
$('sav-edit').addEventListener('click', () => {
  if (!$('sav-form').hidden) { $('sav-form').hidden = true; return; }
  const m = period === 'all' ? nowMonth() : period;
  openSavingsForm(m);
});
$('sav-month').addEventListener('change', fillSavingsInputs);
$('sav-cancel').addEventListener('click', () => { $('sav-form').hidden = true; });
$('sav-form').addEventListener('submit', async e => {
  e.preventDefault();
  const balances = {};
  $('sav-inputs').querySelectorAll('input').forEach(i => { balances[i.dataset.cur] = i.value === '' ? null : i.value; });
  const nc = $('sav-newcur').value.trim().toUpperCase();
  if (nc) balances[nc] = balances[nc] ?? 0;
  try {
    const month = $('sav-month').value;
    if (!MONTH_RE.test(month)) throw new Error('Pick a month');
    const clean = {};
    for (const [cur, v] of Object.entries(balances)) {
      if (!/^[A-Z]{3}$/.test(cur)) throw new Error('Currency must be a 3-letter code like EUR');
      if (v === null) { clean[cur] = null; continue; }
      const n = Number(String(v).replace(',', '.'));
      if (!Number.isFinite(n) || n < 0) throw new Error(`${cur} must be a number, 0 or more`);
      clean[cur] = Math.round(n * 100) / 100;
    }
    store.setSavings(month, clean);
    $('sav-newcur').value = '';
    $('sav-form').hidden = true;
    toast('Balances saved');
  } catch (err) { toast(err.message, true); }
});

// ---------------------------------------------------------------------------
// Entries list
// ---------------------------------------------------------------------------
function renderEntries() {
  const q = search.toLowerCase();
  const list = data.transactions.filter(t => inPeriod(t)
    && (!kindFilter || t.kind === kindFilter)
    && (!q || t.item.toLowerCase().includes(q) || (catById(t.category_id)?.name || '').toLowerCase().includes(q) || t.note.toLowerCase().includes(q)))
    .sort((a, b) => b.month.localeCompare(a.month) || (b.day || 0) - (a.day || 0) || (b.created || 0) - (a.created || 0));

  const shown = list.slice(0, entryLimit);
  const total = list.reduce((s, t) => s + (t.kind === 'Income' ? 0 : t.amount), 0);
  $('entries-sub').textContent = `${list.length} ${list.length === 1 ? 'entry' : 'entries'}${total ? ` · ${money(total, 0)} CZK spent` : ''} · click one to edit`;
  if (!list.length) { $('entries').innerHTML = `<div class="empty">Nothing here yet.</div>`; return; }

  let html = '', curMonth = null;
  for (const t of shown) {
    if (t.month !== curMonth) {
      if (curMonth) html += '</div>';
      curMonth = t.month;
      html += `<div class="month-group"><div class="month-title"><span>${mLong(t.month)}</span></div>`;
    }
    const c = catById(t.category_id);
    const color = t.kind === 'Surviving' ? 'var(--s)' : t.kind === 'Living' ? 'var(--l)' : 'var(--i)';
    html += `
      <div class="entry${editingId === t.id ? ' editing' : ''}" data-id="${t.id}" tabindex="0">
        <span class="dot" style="background:${color}"></span>
        <div class="what">
          <div>${esc(t.item)}</div>
          <div class="meta">${esc(c?.name || '?')} · ${t.kind}${t.day ? ` · ${t.day} ${mShort(t.month)}` : ''}${t.note ? ' · ' + esc(t.note) : ''}</div>
        </div>
        <span class="amt${t.kind === 'Income' ? ' inc' : ''}">${t.kind === 'Income' ? '+' : ''}${money(t.amount)}</span>
        <button class="del" data-del="${t.id}" title="Delete" aria-label="Delete ${esc(t.item)}">×</button>
      </div>`;
  }
  html += '</div>';
  if (list.length > shown.length) html += `<button class="ghost small more" id="more">Show ${Math.min(80, list.length - shown.length)} more</button>`;
  $('entries').innerHTML = html;
  $('more')?.addEventListener('click', () => { entryLimit += 80; renderEntries(); });
}

$('entries').addEventListener('click', async e => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    const t = data.transactions.find(x => x.id === del.dataset.del);
    if (!t || !confirm(`Delete “${t.item}” (${money(t.amount)} CZK)?`)) return;
    if (editingId === t.id) cancelEdit();
    store.deleteTransaction(t.id);
    toast('Deleted');
    return;
  }
  const row = e.target.closest('.entry');
  if (row) startEdit(row.dataset.id);
});
$('entries').addEventListener('keydown', e => {
  const row = e.target.closest('.entry');
  if (row && e.key === 'Enter' && e.target === row) startEdit(row.dataset.id);
});
$('search').addEventListener('input', e => { search = e.target.value; entryLimit = 80; renderEntries(); });
$('kind-filter').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  kindFilter = b.dataset.kind;
  [...$('kind-filter').children].forEach(x => x.classList.toggle('on', x === b));
  renderEntries();
});

// ---------------------------------------------------------------------------
// Add / edit form
// ---------------------------------------------------------------------------
function fillCategories() {
  const sel = $('f-category');
  const prev = sel.value;
  const groups = ['Surviving', 'Living', 'Income'];
  sel.innerHTML = groups.map(g => `<optgroup label="${g}">` +
    data.categories.filter(c => c.kind === g).map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('') +
    `</optgroup>`).join('') + `<option value="new">+ New category…</option>`;
  let force = !fillCategories.done;
  if (pendingCatId && catById(pendingCatId)) { sel.value = pendingCatId; pendingCatId = null; force = true; }
  else if (prev && prev !== 'new' && catById(prev)) sel.value = prev;
  else {
    const g = data.categories.find(c => c.name === 'Groceries') || data.categories[0];
    if (g) sel.value = g.id;
  }
  syncKind(force);
  fillCategories.done = data.categories.length > 0;
  const items = [...new Set(data.transactions.slice().reverse().map(t => t.item).filter(i => i !== "I don't remember"))].slice(0, 200);
  $('item-suggest').innerHTML = items.map(i => `<option value="${esc(i)}">`).join('');
}

function setKind(k) {
  kind = k;
  [...$('f-kind').children].forEach(b => {
    const on = b.dataset.kind === k;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
  });
}
function syncKind(force) {
  const c = catById($('f-category').value);
  if (!c) return;
  const isIncome = c.kind === 'Income';
  $('f-kind').setAttribute('aria-disabled', isIncome);
  if (isIncome) { [...$('f-kind').children].forEach(b => b.classList.remove('on')); kind = 'Income'; }
  else setKind(force || kind === 'Income' ? c.kind : kind);
}
$('f-kind').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setKind(b.dataset.kind); });

let lastCat = null;
$('f-category').addEventListener('focus', () => { lastCat = $('f-category').value; });
$('f-category').addEventListener('change', () => {
  if ($('f-category').value === 'new') {
    $('f-category').value = lastCat || data.categories[0]?.id;
    $('cat-name').value = '';
    $('cat-kind').value = kind === 'Income' ? 'Income' : kind;
    $('cat-dialog').showModal();
    return;
  }
  lastCat = $('f-category').value;
  syncKind(true);
});

$('cat-form').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'ok') return;
  e.preventDefault();
  try {
    const name = $('cat-name').value.trim().slice(0, 60);
    const k = $('cat-kind').value;
    if (!name) throw new Error('Category name is required');
    if (!store.KINDS.includes(k)) throw new Error('Pick Surviving, Living or Income');
    if (data.categories.some(c => c.name.toLowerCase() === name.toLowerCase())) throw new Error('That category already exists');
    const sort = Math.max(0, ...data.categories.map(c => c.sort ?? 0)) + 1;
    pendingCatId = store.addCategory(name, k, sort);
    $('cat-dialog').close();
    toast('Category created');
  } catch (err) { toast(err.message, true); }
});
let pendingCatId = null;

function prefillDay() {
  $('f-day').value = $('f-month').value === nowMonth() ? new Date().getDate() : '';
}

function startEdit(id) {
  const t = data.transactions.find(x => x.id === id);
  if (!t) return;
  editingId = id;
  $('f-month').value = t.month;
  $('f-day').value = t.day ?? '';
  $('f-item').value = t.item;
  $('f-category').value = t.category_id;
  syncKind(false);
  if (t.kind !== 'Income') setKind(t.kind);
  $('f-amount').value = t.amount;
  $('f-submit').textContent = 'Save';
  $('f-cancel').hidden = false;
  $('add-form').classList.add('editing');
  $('sheet-title').textContent = 'Edit entry';
  renderEntries();
  if (isPhone()) openSheet();
  else { window.scrollTo({ top: 0, behavior: 'smooth' }); $('f-item').focus(); }
}
function cancelEdit() {
  editingId = null;
  closeSheet();
  $('sheet-title').textContent = 'New entry';
  $('f-submit').textContent = 'Add';
  $('f-cancel').hidden = true;
  $('add-form').classList.remove('editing');
  $('f-item').value = '';
  $('f-amount').value = '';
  $('f-month').value = period === 'all' ? nowMonth() : period;
  prefillDay();
  renderEntries();
}
$('f-cancel').addEventListener('click', cancelEdit);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (editingId) cancelEdit(); else closeSheet();
});

// On phones the add form is a bottom sheet opened by the round + button.
const isPhone = () => matchMedia('(max-width: 700px)').matches;
function openSheet() {
  document.body.classList.add('sheet-open');
  $('sheet-backdrop').hidden = false;
}
function closeSheet() {
  document.body.classList.remove('sheet-open');
  $('sheet-backdrop').hidden = true;
}
$('fab').addEventListener('click', () => { openSheet(); setTimeout(() => $('f-item').focus(), 250); });
$('sheet-close').addEventListener('click', () => { if (editingId) cancelEdit(); else closeSheet(); });
$('sheet-backdrop').addEventListener('click', () => { if (editingId) cancelEdit(); else closeSheet(); });
$('f-month').addEventListener('change', () => { if (!editingId) prefillDay(); });

$('add-form').addEventListener('submit', async e => {
  e.preventDefault();
  const body = {
    month: $('f-month').value,
    day: $('f-day').value,
    item: $('f-item').value,
    category_id: $('f-category').value,
    kind,
    amount: $('f-amount').value,
  };
  const note = editingId ? data.transactions.find(t => t.id === editingId)?.note : '';
  body.note = note || '';
  try {
    const entry = parseEntry(body);
    if (editingId) {
      store.updateTransaction(editingId, entry);
      cancelEdit();
      toast('Saved');
    } else {
      store.addTransaction(entry);
      $('f-item').value = '';
      $('f-amount').value = '';
      toast(`Added to ${mLong(entry.month)}`);
      if (isPhone()) closeSheet();
    }
    if (!isPhone()) $('f-item').focus();
  } catch (err) { toast(err.message, true); }
});

// ---------------------------------------------------------------------------
// Tooltip
// ---------------------------------------------------------------------------
// On touch screens a tap shows the tooltip and it fades out by itself.
let tipTouchUntil = 0;
function showTip(e, html) {
  const t = $('tip');
  t.innerHTML = html;
  t.hidden = false;
  clearTimeout(showTip.timer);
  if (e.pointerType === 'touch') {
    tipTouchUntil = Date.now() + 2500;
    showTip.timer = setTimeout(() => { t.hidden = true; }, 2500);
  }
  const r = t.getBoundingClientRect();
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 14;
  t.style.left = Math.max(8, x) + 'px';
  t.style.top = Math.max(8, y) + 'px';
}
function hideTip() { if (Date.now() > tipTouchUntil) $('tip').hidden = true; }
addEventListener('scroll', () => { tipTouchUntil = 0; $('tip').hidden = true; }, { passive: true });

// ---------------------------------------------------------------------------
// Footer: sync status, backup, restore, CSV
// ---------------------------------------------------------------------------
function renderFoot() {
  const online = navigator.onLine;
  $('sync-state').textContent = !online
    ? 'Offline · changes are kept on this device and sync when you reconnect'
    : data.meta?.pendingWrites ? 'Syncing…' : 'All changes saved to your account';
  $('sync-state').classList.toggle('warn', !online);
}
addEventListener('online', renderFoot);
addEventListener('offline', renderFoot);

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const today = () => new Date().toISOString().slice(0, 10);

$('btn-backup').addEventListener('click', () => {
  download(`finance-backup-${today()}.json`, JSON.stringify(store.makeBackup(data), null, 2), 'application/json');
  toast('Backup downloaded');
});

$('btn-csv').addEventListener('click', () => {
  const cell = v => { const s = v === null || v === undefined ? '' : String(v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [['Month', 'Day', 'Item', 'Category', 'Type', 'Amount (CZK)', 'Note'],
    ...data.transactions.map(t => [t.month, t.day, t.item, catById(t.category_id)?.name || '', t.kind, t.amount, t.note])];
  download(`finance-${today()}.csv`, '﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n', 'text/csv');
});

$('btn-restore').addEventListener('click', () => $('restore-file').click());
$('restore-file').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let backup;
  try {
    backup = store.readBackup(JSON.parse(await file.text()));
  } catch (err) {
    toast(err instanceof SyntaxError ? 'That file is not valid JSON.' : err.message, true);
    return;
  }
  const n = backup.transactions.length;
  const ok = confirm(
    `Restore “${file.name}”?\n\n` +
    `${n} ${n === 1 ? 'entry' : 'entries'}, ${backup.categories.length} categories and ${backup.savings.length} savings balances ` +
    `will REPLACE everything currently in your account (${data.transactions.length} entries).\n\n` +
    'Tip: download a backup of the current data first if you might want it back.');
  if (!ok) return;
  if (!navigator.onLine) { toast('Connect to the internet to restore a backup.', true); return; }
  const btn = $('btn-restore');
  btn.disabled = true;
  try {
    await store.restoreBackup(backup, (done, total) => { btn.textContent = `Restoring… ${Math.round(done / total * 100)}%`; });
    toast(`Restored ${n} entries`);
  } catch (err) {
    console.error(err);
    toast('Restore failed: ' + err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Restore from backup…';
  }
});

$('btn-signout').addEventListener('click', async () => {
  if (!confirm('Sign out on this device?')) return;
  await store.signOut();
});

function render() {
  renderPeriods();
  fillCategories();
  renderTiles();
  renderCash();
  renderCats();
  renderSavings();
  renderEntries();
  renderFoot();
}

let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (data.categories.length) { renderCash(); renderSavings(); } }, 120); });

// ---------------------------------------------------------------------------
// Boot: setup notice → sign-in screen → app
// ---------------------------------------------------------------------------
function show(screen) {
  for (const id of ['screen-setup', 'screen-signin', 'screen-loading', 'app']) $(id).hidden = id !== screen;
}

store.onWriteError(err => {
  console.error(err);
  toast(err.code === 'permission-denied' ? 'Not saved: the database refused this change.' : 'Not saved: ' + err.message, true);
});

$('f-month').value = period === 'all' ? nowMonth() : period;
prefillDay();

let unsubscribe = null;
if (!store.configured) {
  show('screen-setup');
} else {
  show('screen-loading');
  store.onUser(async user => {
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
    if (!user) {
      data = { categories: [], transactions: [], savings: [], meta: {} };
      show('screen-signin');
      return;
    }
    $('who').textContent = user.displayName || user.email || 'your Google account';
    show('screen-loading');
    try { await store.ensureUser(); } catch (err) { console.warn('Could not check account setup:', err); }
    unsubscribe = store.subscribe(next => { show('app'); receive(next); }, err => {
      console.error(err);
      toast('Could not load your data: ' + err.message, true);
    });
  });
}

$('btn-signin').addEventListener('click', async () => {
  $('signin-error').hidden = true;
  try { await store.signIn(); }
  catch (err) {
    console.error(err);
    $('signin-error').textContent = err.code === 'auth/unauthorized-domain'
      ? `This web address (${location.hostname}) is not yet allowed in Firebase → Authentication → Settings → Authorized domains.`
      : 'Sign-in failed: ' + (err.message || err.code);
    $('signin-error').hidden = false;
  }
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service worker not registered:', err));
}
