import {escape as e, flag, timeLabel, clock, duration, dayLong, fmt, icon, HOUSING, modelChip, isPassStatus} from '../api.js';
import {dayChart, dayKeys, actogram, heatKeys, trendChart, TRENDS} from '../charts.js';
import {absenceHead} from './absence.js';

const has = v => v !== null && v !== undefined;
const DEVICES = ['천장 60GHz 낙상 레이더', '현관 문열림 센서', '욕실 문열림 센서', '움직임 센서', '전력 플러그', '장치 하트비트'];

// 하루 요약: 오늘(또는 고른 날) 값과, 앞 28일을 같은 시각까지 잘라 낸 평소 가운데 값
const STATS = [
  ['first_active', '첫 움직임', v => clock(v), 'time'],
  ['mean', '평균 움직임', v => v.toFixed(2), 'level'],
  ['out_minutes', '집 밖', v => duration(v), 'min'],
  ['kitchen_minutes', '부엌', v => duration(v), 'min'],
  ['bath_visits', '욕실 다녀옴', v => `${Math.round(v)}회`, 'count'],
  ['night_activity', '밤 움직임 합', v => fmt(Math.round(v)), 'sum'],
  ['unknown_minutes', '관측 불명', v => duration(v), 'min']
];

// 「와/과」를 끝 글자 받침으로 고른다. 숫자는 읽는 소리(영·일·삼·육·칠·팔은 받침), 시각 hh:mm 은 「분」으로 읽는다.
const wa = text => {
  const s = String(text), last = s.slice(-1);
  if (/\d:\d\d$/.test(s)) return `${s}과`;
  if (/\d/.test(last)) return s + ('013678'.includes(last) ? '과' : '와');
  const code = last.charCodeAt(0) - 0xAC00;
  return s + (code >= 0 && code < 11172 && code % 28 ? '과' : '와');
};

function compare(kind, now, usual) {
  if (!has(now) || !has(usual)) return {text: '비교할 평소 값 없음', cls: 'na'};
  const d = now - usual, a = Math.abs(d), more = d > 0;
  switch (kind) {
    case 'time': return a < 20 ? {text: `평소 ${wa(clock(usual))} 비슷`, cls: ''} : {text: `평소 ${clock(usual)}보다 ${duration(a)} ${more ? '늦음' : '이름'}`, cls: a >= 60 ? 'diff' : 'some'};
    case 'level': {
      const rel = usual > 0 ? a / usual : a;
      return rel < .15 ? {text: `평소 ${wa(usual.toFixed(2))} 비슷`, cls: ''} : {text: `평소 ${usual.toFixed(2)}보다 ${Math.round(rel * 100)}% ${more ? '많음' : '적음'}`, cls: rel >= .35 ? 'diff' : 'some'};
    }
    case 'count': return a < 1 ? {text: `평소 ${wa(`${Math.round(usual)}회`)} 비슷`, cls: ''} : {text: `평소 ${Math.round(usual)}회보다 ${Math.round(a)}회 ${more ? '많음' : '적음'}`, cls: a >= 2 ? 'diff' : 'some'};
    case 'sum': return a < Math.max(5, usual * .3) ? {text: `평소 ${wa(fmt(Math.round(usual)))} 비슷`, cls: ''} : {text: `평소 ${fmt(Math.round(usual))}보다 ${more ? '많음' : '적음'}`, cls: a >= Math.max(15, usual) ? 'diff' : 'some'};
    default: return a < 15 ? {text: `평소 ${wa(duration(usual))} 비슷`, cls: ''} : {text: `평소 ${duration(usual)}보다 ${duration(a)} ${more ? '많음' : '적음'}`, cls: a >= 60 ? 'diff' : 'some'};
  }
}

export function stats(day) {
  return `<dl class="stats">${STATS.map(([key, label, format, kind]) => {
    const now = day.summary[key], usual = day.usual[key], c = compare(kind, now, usual);
    return `<div class="stat ${c.cls}"><dt>${label}</dt><dd class="num">${has(now) ? format(now) : '—'}</dd><dd class="cmp">${c.cls === 'diff' ? icon('red') : ''}${e(c.text)}</dd></div>`;
  }).join('')}</dl>`;
}

function spans(day) {
  const list = (runs, label, cls) => runs.slice(0, 6).map(([s, t]) => `<li class="${cls}"><span class="sw ${cls}"></span><span>${label}</span><span class="num">${clock(s)}–${clock(t)}</span><span class="num muted">${duration(t - s)}</span></li>`).join('');
  const items = list(day.runs.out, '집 밖', 'z-out') + list(day.runs.bath, '욕실', 'z-T') + list(day.runs.kitchen, '부엌', 'z-K');
  return items ? `<ul class="spans">${items}</ul>` : '<p class="hint">이날 집 밖·욕실·부엌 연속 구간 없음</p>';
}

export function dayFigure(day, width, {compact = false} = {}) {
  const isToday = day.day === day.today;
  return `<div class="daybar"><div class="day-nav" role="group" aria-label="날짜 고르기"><button type="button" class="icon-btn" data-day-step="-1"${day.day <= 0 ? ' disabled' : ''} aria-label="앞날">${icon('back')}</button><strong class="day-name num">${dayLong(day.day)}</strong><button type="button" class="icon-btn" data-day-step="1"${isToday ? ' disabled' : ''} aria-label="다음 날">${icon('next')}</button>${isToday ? '<span class="today-tag">오늘 · 받은 시각까지</span>' : `<button type="button" class="small" data-day="${day.today}">오늘로</button>`}</div><p class="day-note">평소 값 = 앞 ${day.usual.days}일 같은 시각까지의 가운데 값</p></div>
  ${stats(day)}
  <figure class="fig day-fig" aria-labelledby="day-title"><figcaption><span class="fig-no">그림 1</span><strong id="day-title">하루 분 단위 생활 흐름</strong><span class="fig-sub">머문 곳 · 1분 움직임 · 15분 평균 · 앞 28일 평소 범위</span></figcaption>
  <div class="chart-wrap">${dayChart(day, width, {compact})}</div>${dayKeys()}
  <div class="day-foot">${spans(day)}${day.cards.length ? `<ul class="day-cards">${day.cards.map(c => `<li>${flag(c.color)}<span>${e(c.title)}</span><span class="num muted">${timeLabel(c.first_h)}</span><button type="button" class="small" data-open-card="${c.id}">처리 줄에서 보기</button></li>`).join('')}</ul>` : '<p class="hint">이날 확인 카드 없음</p>'}</div></figure>`;
}

function trends(d, width, cols = 3) {
  const cardDays = new Map();
  const rank = {red: 0, yellow: 1, gray: 2};
  for (const c of d.cards) {
    const day = Math.floor(c.first_h / 24), prev = cardDays.get(day);
    if (!prev || rank[c.color] < rank[prev]) cardDays.set(day, c.color);
  }
  const w = Math.max(240, Math.floor((width - (cols - 1) * 32) / cols));
  return `<div class="trend-grid">${TRENDS.map(([key, label, format, sub]) => {
    const t = trendChart(d.trend, key, {w, cardDays});
    return `<div class="trend"><div class="t-head"><span class="t-label">${label}</span><small>${sub}</small></div><div class="t-value"><strong class="num">${t.last ? format(t.last.v) : '—'}</strong><span>${t.last?.partial ? '오늘 지금까지' : '마지막 날'} · 최근 28일 가운데 <span class="num">${has(t.mid) ? format(t.mid) : '—'}</span></span></div>${t.svg}</div>`;
  }).join('')}</div><div class="keys" aria-hidden="true"><span><i class="k-base"></i>기준 28일</span><span><i class="k-band"></i>최근 28일 10~90%</span><span><i class="k-med"></i>최근 28일 가운데</span><span><i class="k-day"></i>날마다 값</span><span><i class="k-trend"></i>7일 평균</span><span><i class="k-tick"></i>카드가 생긴 날</span><span><i class="k-future"></i>재생 전</span></div>`;
}

// 앞으로 7일 위험도: 학습한 계수가 있을 때만 보인다. 사건 빈도를 키운 시험용 세계에서 배운 값이라 절대 확률 대신
// 평균 가구 대비 배수만 보이고, 판정 상태(시험 중·시험 통과)를 늘 함께 적는다.
function riskSpark(pts, w = 300, h = 44) {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), top = Math.max(2, ...ys);
  const X = v => (v - x0) / Math.max(1, x1 - x0) * (w - 8) + 4, Y = v => h - 4 - v / top * (h - 8);
  return `<svg class="risk-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="최근 ${pts.length}일 위험도 배수, 점선은 평균"><line class="rs-base" x1="4" x2="${w - 4}" y1="${Y(1).toFixed(1)}" y2="${Y(1).toFixed(1)}"/><polyline class="rs-line" points="${pts.map(([x, v]) => `${X(x).toFixed(1)},${Y(v).toFixed(1)}`).join(' ')}"/></svg>`;
}

function riskBlock(risk) {
  if (!risk) return '';
  const status = risk.status || '', pass = isPassStatus(status), now = risk.now;
  // 판정 상태는 서버 값 그대로. 「통과」가 아니면 성공색을 쓰지 않는다.
  const head = `<h2 class="sec-title">앞으로 7일 위험도 <span class="risk-status${pass ? ' pass' : ' trial'}">${e(status || '상태 없음')}</span></h2>`;
  if (!now) return `<section class="block risk">${head}<p class="hint">앞 28일 기록 수집 후 매일 14시 기준 계산</p></section>`;
  const pts = (risk.history || []).filter(x => has(x.p)).map(x => [x.day, x.p / risk.base_rate]);
  return `<section class="block risk">${head}
  <p class="risk-now"><strong class="num">${now.relative.toFixed(1)}배</strong><span>모델을 만든 가상 가구 평균 대비${now.band === 'high' ? ' · 그 가구들의 위쪽 5% 선을 넘음' : ''}</span></p>${pts.length > 1 ? riskSpark(pts) : ''}
  ${now.factors.length ? `<ul class="risk-why">${now.factors.map(f => `<li>${e(f)}</li>`).join('')}</ul>` : '<p class="hint">평소와 크게 달라진 생활 지표 없음</p>'}
  <p class="hint">${dayLong(risk.day)} 14시까지 자료로 본 다음 날부터 7일 안 건강 사건(낙상·입원 등) 가능성 · ${pass ? '가상 세계 시험 통과 · 현장 자료 미확인' : `${e(status || '상태 없음')} · 참고용`}</p></section>`;
}

export function detailPage(d, day, width, {compact = false, cols = 3, deviceCount = null} = {}) {
  const h = d.household, r = d.latest, today = Math.floor(d.cursor / 24);
  const {prev, next} = d.neighbors;   // 서버가 전체 가구 수로 계산한 앞뒤(100 → 01, 01 → 100)
  const sideW = width >= 1100 ? 340 : 0;
  const online = r ? r.devices_online ?? (r.heartbeat ? 6 : 0) : 0;
  return `<main class="page detail" id="main">
  <div class="page-head"><div><p class="eyebrow" title="지역은 합성 배정값 · 실제 주소 아님">가구 상세 · ${e(h.region)} · ${e(h.age_band)} · ${e(HOUSING[h.housing] || '')}</p><h1 tabindex="-1">${h.name}${h.persona ? ` <span class="persona">${e(h.persona)}</span>` : ''}</h1><p class="absence-line" data-absence-line="${h.hid}">${absenceHead(h.hid, d.absences)}</p></div>
  <div class="actions"><button type="button" class="ghost" data-household="${prev}">${icon('back')}가구 ${String(prev).padStart(2, '0')}</button><button type="button" class="ghost" data-household="${next}">가구 ${String(next).padStart(2, '0')}${icon('next')}</button><button type="button" data-report="${h.hid}">월간 리포트</button><button type="button" data-nav="dashboard">확인 화면으로</button></div></div>
  <section id="day-section" class="day-section">${dayFigure(day, width, {compact})}</section>
  <div class="detail-cols">
  <figure class="fig acto-fig" aria-labelledby="acto-title"><figcaption><span class="fig-no">그림 2</span><strong id="acto-title">${(d.acto || []).length}일 리듬 지도</strong><span class="fig-sub">한 줄 하루 · 한 칸 15분</span></figcaption>
  ${actogram(d.acto || [], {selected: day.day, today, cards: d.cards, cursor: d.cursor})}${heatKeys()}</figure>
  <aside class="side${sideW ? '' : ' wide'}">
  <section class="block"><h2 class="sec-title">장치 상태</h2><p class="device-sum"><strong class="num">${online} / 6</strong> 합성 채널 수신 · 배터리 <span class="num">${!r || r.battery === null ? '관측 불명' : `${r.battery}%`}</span></p><ul class="device-list neutral">${DEVICES.map(name => `<li><i aria-hidden="true"></i>${name}</li>`).join('')}</ul><p class="hint">설치 기기 <span class="num">${deviceCount ?? '—'}</span>대 · 위 6개는 합성 채널 이름 · 연결 수만 관측, 개별 장치 정상 판정 아님 · 마지막 수신 <span class="num">${timeLabel(d.cursor + 1)}</span></p><button type="button" class="wide" data-raw="${h.hid}" data-hour="${d.cursor}">합성 초 슬롯 → 합성 분 칸 보기</button><pre id="raw-preview" class="raw-preview"></pre></section>
  ${riskBlock(d.risk)}
  <section class="block"><h2 class="sec-title">카드 이력 · <span class="num">${d.cards.length}</span></h2><ul class="history">${d.cards.slice(0, 12).map(c => `<li>${flag(c.color)}<strong>${e(c.title)}${modelChip(c)}</strong><p>${e(c.reason)}</p><p class="muted num">${e(c.state_label)} · ${timeLabel(c.first_h)}</p><button type="button" class="small" data-open-card="${c.id}">처리 줄에서 보기</button></li>`).join('') || '<li class="hint">이 회차 카드 없음</li>'}</ul></section>
  </aside></div>
  <figure class="fig trend-fig" aria-labelledby="trend-title"><figcaption><span class="fig-no">그림 3</span><strong id="trend-title">90일 흐름</strong><span class="fig-sub">앞 28일은 평소를 익히는 기간 · 오늘은 받은 시각까지</span></figcaption>${trends(d, width, cols)}</figure>
  <section class="block ledger"><div class="ledger-head"><div><h2 class="sec-title">가구 원장</h2><p class="hint">시연 · 실제 발송 없음 · 모든 재생 회차의 기록 · 추가만 가능 · 최근 150건</p></div><a class="btn-link" href="/api/ledger?id=${h.hid}" download>원장 내려받기</a></div><div class="table-wrap"><table><thead><tr><th>시각 · 회차</th><th>누가</th><th>무엇을</th><th>근거</th></tr></thead><tbody>${d.ledger.map(l => `<tr><td class="num">${e(l.at.replace('T', ' '))} · ${l.run}</td><td>${e(l.actor)}</td><td>${e(l.action)}</td><td>${e(l.reason)}</td></tr>`).join('') || '<tr><td colspan="4">기록 없음</td></tr>'}</tbody></table></div></section>
  </main>`;
}
