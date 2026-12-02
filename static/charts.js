// 그림 모음(웹판·모바일판 공용). 서버 CSP 때문에 인라인 style 없이 SVG 속성과 class 로만 그린다.
// 활동 값은 분 단위 0~9, 15분 칸은 그 평균이다. 색 단계는 h0(조용함) → h6(많이 움직임) 일곱 칸으로 나눈다.
import {escape as e, clock, duration, fmt, dayLabel, weekday, isWeekend, ZONES, COLORS, icon} from './api.js';

export const r1 = v => Math.round(v * 10) / 10;
const f = v => Math.round(v * 10) / 10;
const has = v => v !== null && v !== undefined;

// 마우스를 올렸을 때 보여 줄 값. 그림마다 열쇠를 붙여 두고 화면 쪽 공용 처리기가 읽는다.
export const TIP = new Map();
let tipSeq = 0;
const tipKey = value => { const key = `t${++tipSeq}`; TIP.set(key, value); return key; };
export const resetTips = () => { TIP.clear(); tipSeq = 0; };

export function heat(v) {
  if (!has(v)) return 'unk';
  return v < .2 ? 'h0' : v < .8 ? 'h1' : v < 1.6 ? 'h2' : v < 2.5 ? 'h3' : v < 3.5 ? 'h4' : v < 5 ? 'h5' : 'h6';
}
export const HEAT_STEPS = ['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'];

// 끊긴 값(None)은 선을 끊는다.
function line(values, x, y) {
  let d = '', pen = false;
  values.forEach((v, i) => {
    if (!has(v)) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${f(x(i))} ${f(y(v))}`;
    pen = true;
  });
  return d;
}

// 15분 칸처럼 폭이 있는 값은 계단으로 그린다.
function steps(values, x, y) {
  let d = '', pen = false;
  values.forEach((v, i) => {
    if (!has(v)) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${f(x(i))} ${f(y(v))}H${f(x(i + 1))}`;
    pen = true;
  });
  return d;
}

// 아래·위 두 값 사이 띠. 계단(step) 또는 꺾은선.
function area(lo, hi, x, y, step = true) {
  const parts = [];
  let seg = [];
  const flush = () => { if (seg.length) parts.push(seg); seg = []; };
  lo.forEach((v, i) => { if (!has(v) || !has(hi[i])) flush(); else seg.push(i); });
  flush();
  return parts.map(idx => {
    const top = idx.map(i => (step ? `${f(x(i))} ${f(y(hi[i]))} ${f(x(i + 1))} ${f(y(hi[i]))}` : `${f(x(i))} ${f(y(hi[i]))}`));
    const bottom = idx.slice().reverse().map(i => (step ? `${f(x(i + 1))} ${f(y(lo[i]))} ${f(x(i))} ${f(y(lo[i]))}` : `${f(x(i))} ${f(y(lo[i]))}`));
    return `M${top.join(' ')} L${bottom.join(' ')}Z`;
  }).join('');
}

// 같은 색 단계가 이어지는 칸은 사각형 하나로 묶는다(그림 요소 수를 줄여 화면을 가볍게).
function cells(bins, {height = 10, y = 0, limit = 96} = {}) {
  let out = '', start = 0;
  const n = Math.min(bins.length, limit);
  for (let i = 1; i <= n; i++) {
    if (i < n && heat(bins[i]) === heat(bins[start])) continue;
    const cls = heat(bins[start]);
    out += `<rect class="${cls}" x="${start}" y="${y}" width="${i - start}" height="${height}"${cls === 'unk' ? ' fill="url(#hatch)"' : ''}/>`;
    start = i;
  }
  return out;
}

const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];
export const hourAxis = (marks = [0, 6, 12, 18, 24]) => `<div class="hour-axis" aria-hidden="true">${marks.map(h => `<span>${h}시</span>`).join('')}</div>`;

// ── 카드 작은 그림: 앞 28일 같은 15분 칸 범위(띠)와 오늘 곡선 ─────────────────
export function spark(c, {w = 240, h = 52, big = false} = {}) {
  const m = c.mini, label = `${c.name} 그날 움직임과 평소 범위`;
  let body = '', scale = 9;
  if (m) {
    const known = [...m.p90, ...m.bins].filter(has);
    scale = Math.max(4, Math.ceil(Math.max(0, ...known) + .5));
    const x = i => i * w / 96, y = v => h - 2 - v * (h - 6) / scale;
    const day = m.day, start = Math.max(c.first_h, day * 24) - day * 24, end = Math.min(c.last_h, day * 24 + 23) - day * 24 + 1;
    if (c.last_h >= day * 24 && start < 24) body += `<rect class="win ${c.color}" x="${f(x(start * 4))}" y="0" width="${f(Math.max(2, x(end * 4) - x(start * 4)))}" height="${h}"/>`;
    body += `<path class="band" d="${area(m.p10, m.p90, x, y)}"/>`;
    body += `<path class="median" d="${steps(m.p50, x, y)}"/>`;
    body += `<path class="today" pathLength="1" d="${steps(m.bins, x, y)}"/>`;
    const last = m.bins.length - 1;
    if (last >= 0 && last < 95 && has(m.bins[last])) body += `<rect class="now" x="${f(x(last + 1)) - .75}" y="0" width="1.5" height="${h}"/>`;
  } else if (c.spark) {
    const s = c.spark, x = i => (i + .5) * w / 24, y = v => h - 2 - v * (h - 6) / 100;
    body += `<path class="band" d="${area(s.low, s.high, x, y, false)}"/>`;
    body += `<path class="median" d="${line(s.mean, x, y)}"/>`;
    body += `<path class="today" pathLength="1" d="${line(s.values, x, y)}"/>`;
  }
  return `<svg class="spark${big ? ' big' : ''}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${e(label)}">${body}</svg>`;
}

// 그림 읽는 법 한 줄(처음 보는 사람용). 카드 작은 그림·처리 줄 큰 그림·가구 하루 그림이 같은 꼴을 쓴다.
// 초록 선 = 그날 움직임 · 옅은 띠 = 평소 범위(앞 28일 같은 시간대 — 툴팁) · 세로 띠 = 카드 시각.
// 세로 띠 색은 카드 색(긴급 붉은 · 확인 노란 · 장비 회색)이라, 한 색만 보이는 자리(처리 줄 · 종류를 고른 목록)에서만 색 이름을 쓰고 섞인 목록은 「색 띠」.
const WIN = {red: '붉은 띠', yellow: '노란 띠', gray: '회색 띠'};
export const readGuide = (line = '그날 움직임', color = '') => `<div class="keys read"><span><i class="k-today"></i>초록 선 ${line}</span><span title="앞 28일 같은 시간대"><i class="k-band"></i>옅은 띠 평소 범위</span><span title="카드가 생긴 때"><i class="k-win ${WIN[color] ? color : 'mix'}"></i>${WIN[color] || '색 띠'} 카드 시각</span></div>`;
export const sparkKeys = color => readGuide(undefined, color);

// ── 하루 분 단위 그림: 머문 곳 띠 + 1분 움직임 + 15분 평균 + 평소 범위 ──────────
export function dayChart(d, w = 1000, {compact = false} = {}) {
  const L = compact ? 8 : 70, R = compact ? 8 : 14, T = 6;
  const zoneH = compact ? 14 : 22, gap = compact ? 6 : 10, actH = compact ? 92 : 168, axisH = 20;
  const H = T + zoneH + gap + actH + axisH, iw = w - L - R;
  const xm = m => L + m * iw / 1440, xb = i => L + i * iw / 96;
  const scale = 8, base = T + zoneH + gap + actH, y = v => base - Math.min(v, scale) * (actH - 8) / scale;
  const minutes = d.minutes || '', zones = d.zones || '';
  let g = '';
  // 밤(0~6시, 22~24시) 옅은 바탕과 3시간 눈금
  g += `<rect class="night" x="${f(xm(0))}" y="${T}" width="${f(xm(360) - xm(0))}" height="${zoneH + gap + actH}"/><rect class="night" x="${f(xm(1320))}" y="${T}" width="${f(xm(1440) - xm(1320))}" height="${zoneH + gap + actH}"/>`;
  for (const hr of HOURS) g += `<line class="grid" x1="${f(xm(hr * 60))}" x2="${f(xm(hr * 60))}" y1="${T}" y2="${base}"/>`;
  for (const v of [2, 4, 6]) g += `<line class="grid h" x1="${L}" x2="${L + iw}" y1="${f(y(v))}" y2="${f(y(v))}"/>`;
  // 머문 곳 띠
  let start = 0;
  for (let i = 1; i <= zones.length; i++) {
    if (i < zones.length && zones[i] === zones[start]) continue;
    const z = zones[start];
    const cls = z === '.' ? 'z-unk' : z === '-' ? 'z-out' : `z-${z}`;
    g += `<rect class="zone ${cls}" x="${f(xm(start))}" y="${T}" width="${f(Math.max(.6, xm(i) - xm(start)))}" height="${zoneH}"${z === '.' ? ' fill="url(#hatch)"' : ''}/>`;
    start = i;
  }
  // 평소 범위(앞 28일 같은 15분 칸 10~90%)와 가운데 값
  const band = d.band || {p10: [], p50: [], p90: []};
  g += `<path class="band" d="${area(band.p10, band.p90, xb, y)}"/><path class="median" d="${steps(band.p50, xb, y)}"/>`;
  // 1분 값(옅은 면)
  let dm = '', pen = false;
  for (let i = 0; i < minutes.length; i++) {
    const ch = minutes[i];
    if (ch === '.') { if (pen) dm += `L${f(xm(i))} ${base}Z`; pen = false; continue; }
    const v = Number(ch);
    if (!pen) { dm += `M${f(xm(i))} ${base}`; pen = true; }
    dm += `L${f(xm(i))} ${f(y(v))}L${f(xm(i + 1))} ${f(y(v))}`;
  }
  if (pen) dm += `L${f(xm(minutes.length))} ${base}Z`;
  g += `<path class="minute" d="${dm}"/>`;
  // 관측 불명 분: 아래쪽 빗금
  start = -1;
  for (let i = 0; i <= minutes.length; i++) {
    const unk = i < minutes.length && minutes[i] === '.';
    if (unk && start < 0) start = i;
    if (!unk && start >= 0) { g += `<rect class="unk-strip" x="${f(xm(start))}" y="${base - 6}" width="${f(Math.max(1, xm(i) - xm(start)))}" height="6" fill="url(#hatch)"/>`; start = -1; }
  }
  // 15분 평균 선(오늘)
  g += `<path class="today" pathLength="1" d="${steps(d.bins || [], xb, y)}"/>`;
  // 그날 카드 시간
  for (const c of d.cards || []) {
    const s = Math.max(c.first_h, d.day * 24) - d.day * 24, t = Math.min(c.last_h, d.day * 24 + 23) - d.day * 24 + 1;
    if (t <= 0 || s >= 24) continue;
    g += `<g class="mark ${c.color}"><rect class="win" x="${f(xm(s * 60))}" y="${T + zoneH + gap}" width="${f(Math.max(3, xm(t * 60) - xm(s * 60)))}" height="${actH}"/><rect class="cap" x="${f(xm(s * 60))}" y="${T + zoneH + gap}" width="${f(Math.max(3, xm(t * 60) - xm(s * 60)))}" height="3"/></g>`;
  }
  // 지금
  if (d.day === d.today && minutes.length < 1440) {
    const nx = f(xm(minutes.length));
    g += `<line class="now" x1="${nx}" x2="${nx}" y1="${T - 2}" y2="${base + 2}"/>`;
    if (!compact) g += `<text class="now-label" x="${nx + 4}" y="${T + zoneH + gap + 10}">지금 ${clock(minutes.length)}</text>`;
  }
  if (!compact) {
    g += `<text class="lab" x="${L - 10}" y="${T + zoneH / 2 + 4}" text-anchor="end">머문 곳</text><text class="lab" x="${L - 10}" y="${T + zoneH + gap + 14}" text-anchor="end">움직임</text>`;
    for (const v of [2, 4, 6]) g += `<text class="tick" x="${L - 10}" y="${f(y(v)) + 4}" text-anchor="end">${v}</text>`;
  }
  for (const hr of compact ? [0, 6, 12, 18, 24] : HOURS) g += `<text class="tick" x="${f(xm(hr * 60))}" y="${H - 4}" text-anchor="${hr === 0 ? 'start' : hr === 24 ? 'end' : 'middle'}">${hr}시</text>`;
  const key = tipKey({kind: 'day', minutes, zones, band, bins: d.bins || [], L, iw, w});
  g += `<rect class="hit" x="${L}" y="${T}" width="${iw}" height="${zoneH + gap + actH}" data-tip="${key}"/>`;
  return `<svg class="daychart${compact ? ' compact' : ''}" viewBox="0 0 ${w} ${H}" role="img" aria-label="${e(`${dayLabel(d.day)} 하루 분 단위 움직임과 머문 곳, 앞 28일 평소 범위`)}">${g}</svg>`;
}

// 하루 그림: 읽는 법 한 줄(카드 그림과 같은 꼴) + 맨 위 머문 곳 띠의 색과 옅은 면·점선 이름
export const dayKeys = () => `${readGuide('그날 움직임(15분 평균)')}<div class="keys" aria-hidden="true"><span>머문 곳</span>${['B', 'L', 'K', 'T', 'E'].map(z => `<span><i class="sw z-${z}"></i>${ZONES[z]}</span>`).join('')}<span><i class="sw z-out"></i>집 밖</span><span><i class="sw z-unk"></i>관측 불명</span><span class="sep"></span><span><i class="k-min"></i>옅은 면 1분 움직임</span><span><i class="k-med"></i>점선 평소 가운데</span></div>`;

// ── 줄 그림(리듬 지도·전체 가구 한눈에)에 쓰는 96칸 띠 ──────────────────────
// 줄마다 SVG 하나(가로 96칸). 칸 폭이 화면 폭에 맞춰 늘어나도록 비율을 고정하지 않는다.
export function strip({bins = [], dev = null, marks = [], now = null, tip = null, cls = '', ghost = null}) {
  let g = cells(bins, {height: 10});
  if (ghost && bins.length < 96) {
    let start = bins.length;
    for (let i = bins.length + 1; i <= 96; i++) {
      if (i < 96 && heat(ghost[i]) === heat(ghost[start])) continue;
      if (has(ghost[start])) g += `<rect class="${heat(ghost[start])} ghost" x="${start}" y="2.5" width="${i - start}" height="5"/>`;
      start = i;
    }
  }
  if (dev) dev.forEach((v, i) => { if (has(v) && Math.abs(v) >= 1.5) g += `<rect class="dv${Math.abs(v) >= 2.5 ? ' strong' : ''}${v < 0 ? ' lo' : ' hi'}" x="${i + .18}" y="${v < 0 ? 7.4 : 0}" width=".64" height="2.6"/>`; });
  for (const m of marks) g += `<rect class="mk ${m.color}" x="${m.bin}" y="0" width="${Math.max(.9, m.width || .9)}" height="2.4"/>`;
  if (has(now)) g += `<rect class="nowbar" x="${f(now) - .12}" y="0" width=".24" height="10"/>`;
  return `<svg class="strip${cls ? ` ${cls}` : ''}" viewBox="0 0 96 10" preserveAspectRatio="none" aria-hidden="true"${tip ? ` data-tip="${tipKey(tip)}"` : ''}>${g}</svg>`;
}

export const heatKeys = () => `<div class="keys" aria-hidden="true"><span>움직임</span><span class="ramp">${HEAT_STEPS.map(c => `<i class="${c}"></i>`).join('')}</span><span>조용함 → 많음</span><span><i class="sw z-unk"></i>관측 불명</span></div>`;

// ── 28일 리듬 지도(가구 상세) ─────────────────────────────────────────────
export function actogram(acto, {selected, today, cards = [], cursor}) {
  const byDay = new Map();
  for (const c of cards) {
    const d = Math.floor(c.first_h / 24);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push({bin: (c.first_h % 24) * 4, width: Math.max(1, (Math.min(c.last_h, d * 24 + 23) - c.first_h + 1) * 4), color: c.color});
  }
  const rows = acto.map(r => {
    const known = r.bins.filter(has), mean = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
    const now = r.day === today ? (cursor % 24 + 1) * 4 : null;
    const day = r.day, cls = `arow${day === selected ? ' sel' : ''}${day === today ? ' today' : ''}${isWeekend(day) ? ' wkend' : ''}`;
    const list = byDay.get(day) || [];
    return `<button type="button" class="${cls}" data-day="${day}" aria-pressed="${day === selected}" aria-label="${e(`${dayLabel(day)} ${weekday(day)}요일 리듬${list.length ? ` · 카드 ${list.length}건` : ''}`)}"><span class="a-date num">${dayLabel(day)}</span><span class="a-wd">${weekday(day)}</span>${strip({bins: r.bins, marks: list, now, tip: {kind: 'acto', day, bins: r.bins}})}<span class="a-mean num">${has(mean) ? mean.toFixed(1) : '—'}</span><span class="a-flags">${list.slice(0, 3).map(c => `<span class="cnt ${c.color}">${icon(c.color)}</span>`).join('')}</span></button>`;
  }).join('');
  return `<div class="heatmap" role="group" aria-label="최근 28일 리듬 지도"><div class="ahead" aria-hidden="true"><span></span><span></span><div class="hours">${HOURS.map(h => `<span>${h}</span>`).join('')}</div><span class="a-mean">평균</span><span></span></div>${rows}</div>`;
}

// ── 전체 가구 오늘 리듬(대시보드·한눈에) ───────────────────────────────────
export function matrix(ov, {households, cards, absences = {}, sort = 'score', limit = households.length, rowClass = ''}) {
  const open = cards.filter(c => c.state !== 'closed');
  const flagsOf = hid => ['red', 'yellow', 'gray'].map(c => [c, open.filter(x => x.hid === hid && x.color === c).length]).filter(x => x[1]);
  const list = [...ov.households].sort((a, b) => (sort === 'hid' ? a.hid - b.hid : (b.score ?? -1) - (a.score ?? -1) || a.hid - b.hid)).slice(0, limit);
  const top = Math.max(1, ...list.map(r => r.score || 0));
  const now = ((ov.cursor % 24) + 1) * 4;
  const rows = list.map(r => {
    const h = households[r.hid - 1], flags = flagsOf(r.hid), zone = r.zone_now, away = absences?.[r.hid]?.[0];
    return `<button type="button" class="mrow${rowClass ? ` ${rowClass}` : ''}${flags.some(x => x[0] === 'red') ? ' has-red' : ''}" data-household="${r.hid}" aria-label="${e(`${h.name} ${h.persona || ''}${away ? ` ${away.badge}` : ''} 오늘 리듬, 평소와 다름 ${r.score ?? '불명'}`)}"><span class="m-name"><strong>${h.name}</strong>${away ? `<small class="m-away">${e(away.badge)}</small>` : `<small>${e(h.persona || h.region)}</small>`}</span>${strip({bins: r.bins, dev: r.dev, now, ghost: r.p50, tip: {kind: 'matrix', hid: r.hid, bins: r.bins, dev: r.dev, p50: r.p50}})}<span class="m-zone">${zone ? e(ZONES[zone] || '') : '—'}</span><span class="m-score"><span class="sbar"><i class="bar" data-w="${has(r.score) ? Math.round(r.score / top * 100) : 0}"></i></span><span class="num">${has(r.score) ? r.score.toFixed(2) : '—'}</span></span><span class="m-flags">${flags.map(([c, n]) => `<span class="cnt ${c}">${icon(c)}${n}</span>`).join('')}</span></button>`;
  }).join('');
  return `<div class="matrix" role="group" aria-label="${households.length}가구 오늘 리듬"><div class="mhead" aria-hidden="true"><span>가구 · 생활 결</span><div class="hours">${HOURS.map(h => `<span>${h}</span>`).join('')}</div><span>지금</span><span>다름</span><span>카드</span></div>${rows}</div>`;
}

export const matrixKeys = () => `<div class="keys" aria-hidden="true"><span>움직임</span><span class="ramp">${HEAT_STEPS.map(c => `<i class="${c}"></i>`).join('')}</span><span>조용함 → 많음</span><span><i class="sw z-unk"></i>관측 불명</span><span class="sep"></span><span><i class="k-dv lo"></i>평소보다 크게 적음</span><span><i class="k-dv hi"></i>평소보다 크게 많음</span><span><i class="k-now"></i>지금</span><span><i class="k-ghost"></i>남은 시간: 평소 가운데 · 옅은 표시</span></div>`;

// ── 90일 흐름(작은 그림 여러 개) ──────────────────────────────────────────
export const TRENDS = [
  ['mean', '하루 평균 움직임', v => v.toFixed(2), '0~9 척도'],
  ['first_active', '첫 움직임 시각', v => clock(v), '새벽 4시 이후'],
  ['out', '집 밖에 있던 시간', v => duration(v), '현관 밖 추정'],
  ['kitchen', '부엌에 머문 시간', v => duration(v), '식사 준비 추정 아님'],
  ['night', '밤 움직임 합', v => fmt(Math.round(v)), '0~5시 분 값 합'],
  ['unknown', '관측 불명', v => duration(v), '연결·센서 공백']
];

export function trendChart(trend, key, {w = 320, h = 132, cardDays = new Map(), days = 90}) {
  const L = 6, R = 6, T = 10, B = 18, iw = w - L - R, ih = h - T - B;
  const pts = trend.map(t => ({day: t.day, v: t[key], partial: t.partial})).filter(p => has(p.v));
  const done = pts.filter(p => !p.partial);
  const recent = done.slice(-28).map(p => p.v).sort((a, b) => a - b);
  const q = p => (recent.length ? recent[Math.min(recent.length - 1, Math.floor(p * (recent.length - 1) + .5))] : null);
  const lo = q(.1), mid = q(.5), hi = q(.9);
  const values = pts.map(p => p.v);
  let min = Math.min(...values, lo ?? Infinity), max = Math.max(...values, hi ?? -Infinity);
  if (!Number.isFinite(min)) { min = 0; max = 1; }
  if (max - min < 1e-6) { max += 1; min = Math.max(0, min - 1); }
  const padv = (max - min) * .12;
  min -= padv; max += padv;
  const x = d => L + d * iw / (days - 1), y = v => T + ih - (v - min) * ih / (max - min);
  const lastDay = pts.length ? pts[pts.length - 1].day : 0;
  let g = `<rect class="base-period" x="${f(x(0))}" y="${T}" width="${f(x(27) - x(0))}" height="${ih}"/>`;
  if (lastDay < days - 1) {
    const fx = x(lastDay + .5);
    g += `<rect class="future" x="${f(fx)}" y="${T}" width="${f(L + iw - fx)}" height="${ih}"/>`;
    if (L + iw - fx > 54) g += `<text class="future-label" x="${f((fx + L + iw) / 2)}" y="${f(T + ih / 2 + 4)}" text-anchor="middle">재생 전</text>`;
  }
  // 평소 띠는 받은 날까지만 그린다(재생 전 칸은 비워 둔다).
  const uw = Math.min(iw, x(lastDay + .5) - L);
  if (has(lo) && has(hi)) g += `<rect class="usual" x="${L}" y="${f(y(hi))}" width="${f(uw)}" height="${f(Math.max(1, y(lo) - y(hi)))}"/>`;
  if (has(mid)) g += `<line class="usual-mid" x1="${L}" x2="${f(L + uw)}" y1="${f(y(mid))}" y2="${f(y(mid))}"/>`;
  for (const [d, color] of cardDays) g += `<rect class="cardtick ${color}" x="${f(x(d)) - 1}" y="${T + ih + 3}" width="2" height="5"/>`;
  // 날마다 값 선은 다 받은 날까지만 잇는다(받는 중인 오늘 값은 빈 동그라미로만 따로 둔다).
  const dpath = done.map((p, i) => `${i ? 'L' : 'M'}${f(x(p.day))} ${f(y(p.v))}`).join('');
  g += `<path class="trend-day" d="${dpath}"/>`;
  // 7일 평균: 다 받은 날만, 7일 중 4일 이상 값이 있을 때
  const ma = done.map(p => {
    const win = done.filter(q => q.day > p.day - 7 && q.day <= p.day);
    return win.length >= 4 ? {day: p.day, v: win.reduce((a, q) => a + q.v, 0) / win.length} : null;
  }).filter(Boolean);
  if (ma.length > 1) g += `<path class="trend" pathLength="1" d="${ma.map((p, i) => `${i ? 'L' : 'M'}${f(x(p.day))} ${f(y(p.v))}`).join('')}"/>`;
  const last = pts[pts.length - 1];
  if (last) g += `<circle class="last${last.partial ? ' partial' : ''}" cx="${f(x(last.day))}" cy="${f(y(last.v))}" r="3"/>`;
  g += `<text class="tick" x="${f(x(0))}" y="${h - 3}">1일</text><text class="tick" x="${f(x(27))}" y="${h - 3}" text-anchor="middle">28일</text><text class="tick" x="${f(x(days - 1))}" y="${h - 3}" text-anchor="end">${days}일</text>`;
  const tip = tipKey({kind: 'trend', key, pts, L, iw, days});
  g += `<rect class="hit" x="${L}" y="${T}" width="${iw}" height="${ih}" data-tip="${tip}"/>`;
  return {svg: `<svg class="trendchart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${e(`${TRENDS.find(t => t[0] === key)?.[1] || key} 90일 흐름`)}">${g}</svg>`, last, mid, lo, hi};
}

// ── 월간 리포트 막대 ─────────────────────────────────────────────────────
export function monthChart(r, width) {
  const w = Math.max(320, Math.min(1100, width)), h = 220, L = 40, R = 14, T = 14, B = 30;
  const month = Number(r.month.slice(5));
  const days = new Date(Date.UTC(2026, month, 0)).getUTCDate();
  const iw = w - L - R, ih = h - T - B, bw = iw / days;
  const known = r.days.filter(d => has(d.activity));
  const top = Math.max(40, Math.ceil(Math.max(0, ...known.map(d => d.activity)) / 10) * 10);
  const y = v => T + ih - v * ih / top;
  const byDay = new Map(r.days.map(d => [d.day, d]));
  let g = '';
  for (let v = 0; v <= top; v += 10) g += `<line class="grid h" x1="${L}" x2="${L + iw}" y1="${f(y(v))}" y2="${f(y(v))}"/><text class="tick" x="${L - 6}" y="${f(y(v)) + 4}" text-anchor="end">${v}</text>`;
  for (let day = 1; day <= days; day++) {
    const d = byDay.get(day), x0 = L + (day - 1) * bw + bw * .18, bwid = bw * .64;
    if (!d) { g += `<rect class="future" x="${f(x0)}" y="${f(y(top) )}" width="${f(bwid)}" height="${f(ih)}"/>`; continue; }
    if (has(d.activity)) g += `<rect class="bar" x="${f(x0)}" y="${f(y(d.activity))}" width="${f(bwid)}" height="${f(Math.max(1, y(0) - y(d.activity)))}"><title>${month}월 ${day}일 평균 움직임 ${d.activity}% · 관측 ${d.hours - d.unknown}/${d.hours}시간</title></rect>`;
    if (d.unknown) g += `<rect class="unk" x="${f(x0)}" y="${f(y(0) - Math.min(ih, d.unknown / 24 * ih * .25))}" width="${f(bwid)}" height="${f(Math.min(ih, d.unknown / 24 * ih * .25))}" fill="url(#hatch)"/>`;
    if (day === 1 || day % 5 === 0) g += `<text class="tick" x="${f(x0 + bwid / 2)}" y="${h - 10}" text-anchor="middle">${day}</text>`;
  }
  const notes = [];
  r.card_marks.forEach(m => {
    if (notes.some(n => n.day === m.day)) return;
    notes.push({n: notes.length + 1, day: m.day, color: m.color, text: `${COLORS[m.color]} 카드`});
  });
  for (const n of notes.slice(0, 9)) {
    const cx = L + (n.day - 1) * bw + bw / 2;
    g += `<g class="note ${n.color}"><circle cx="${f(cx)}" cy="${T + 2}" r="7"/><text x="${f(cx)}" y="${T + 6}" text-anchor="middle">${n.n}</text></g>`;
  }
  const mean = known.length ? known.reduce((a, b) => a + b.activity, 0) / known.length : null;
  if (has(mean)) g += `<line class="mean" x1="${L}" x2="${L + iw}" y1="${f(y(mean))}" y2="${f(y(mean))}"/>`;
  const readout = has(mean) ? `관측된 날 ${known.length}일 · 평균 움직임 ${r1(mean)}%` : '재생한 날 없음';
  return {svg: `<svg class="month-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="${e(`${month}월 날짜별 평균 움직임`)}">${g}</svg>`, readout, notes: notes.slice(0, 9), month};
}

// ── 운영 지표 그림 ───────────────────────────────────────────────────────
export function dailyCards(cards, {w = 640, h = 150, from = 28, to = 89, today = null}) {
  const L = 28, R = 8, T = 10, B = 20, iw = w - L - R, ih = h - T - B, n = to - from + 1, bw = iw / n;
  const counts = Array.from({length: n}, () => ({red: 0, yellow: 0, gray: 0}));
  for (const c of cards) { const d = Math.floor(c.first_h / 24) - from; if (d >= 0 && d < n) counts[d][c.color]++; }
  const top = Math.max(4, ...counts.map(c => c.red + c.yellow + c.gray));
  let g = '';
  for (const v of [0, Math.ceil(top / 2), top]) g += `<line class="grid h" x1="${L}" x2="${L + iw}" y1="${f(T + ih - v * ih / top)}" y2="${f(T + ih - v * ih / top)}"/><text class="tick" x="${L - 5}" y="${f(T + ih - v * ih / top) + 4}" text-anchor="end">${v}</text>`;
  counts.forEach((c, i) => {
    let base = T + ih;
    for (const color of ['red', 'yellow', 'gray']) {
      if (!c[color]) continue;
      const hh = c[color] * ih / top;
      g += `<rect class="seg ${color}" x="${f(L + i * bw + bw * .15)}" y="${f(base - hh)}" width="${f(bw * .7)}" height="${f(hh)}"/>`;
      base -= hh;
    }
  });
  if (has(today) && today >= from && today < to) {
    const fx = L + (today - from + 1) * bw;
    g += `<rect class="future" x="${f(fx)}" y="${T}" width="${f(L + iw - fx)}" height="${ih}"/><line class="today-line" x1="${f(fx)}" x2="${f(fx)}" y1="${T}" y2="${T + ih}"/><text class="future-label" x="${f(fx + 6)}" y="${T + 12}">오늘 이후 재생 전</text>`;
  }
  for (let d = from; d <= to; d += 7) g += `<text class="tick" x="${f(L + (d - from) * bw + bw / 2)}" y="${h - 4}" text-anchor="middle">${dayLabel(d)}</text>`;
  return `<svg class="barchart" viewBox="0 0 ${w} ${h}" role="img" aria-label="날짜별 새 카드 수">${g}</svg>`;
}

export function hourly(cards, {w = 640, h = 150}) {
  const L = 28, R = 8, T = 10, B = 20, iw = w - L - R, ih = h - T - B, bw = iw / 24;
  const counts = Array.from({length: 24}, () => ({red: 0, yellow: 0, gray: 0}));
  for (const c of cards) counts[c.first_h % 24][c.color]++;
  const top = Math.max(4, ...counts.map(c => c.red + c.yellow + c.gray));
  let g = `<rect class="night" x="${L}" y="${T}" width="${f(bw * 6)}" height="${ih}"/><rect class="night" x="${f(L + bw * 22)}" y="${T}" width="${f(bw * 2)}" height="${ih}"/>`;
  counts.forEach((c, i) => {
    let base = T + ih;
    for (const color of ['red', 'yellow', 'gray']) {
      if (!c[color]) continue;
      const hh = c[color] * ih / top;
      g += `<rect class="seg ${color}" x="${f(L + i * bw + bw * .15)}" y="${f(base - hh)}" width="${f(bw * .7)}" height="${f(hh)}"/>`;
      base -= hh;
    }
  });
  for (const hr of [0, 6, 12, 18]) g += `<text class="tick" x="${f(L + hr * bw + bw / 2)}" y="${h - 4}" text-anchor="middle">${hr}시</text>`;
  g += `<text class="tick" x="${L - 5}" y="${T + 8}" text-anchor="end">${top}</text>`;
  return `<svg class="barchart" viewBox="0 0 ${w} ${h}" role="img" aria-label="시간대별 새 카드 수">${g}</svg>`;
}
