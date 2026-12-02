// 웹판·모바일판이 함께 쓰는 동작: 자료 받기, 실시간 갱신, 시연 시계, 카드 처리, 화면 이동.
// 화면 모양(틀·배치)은 각 판(app.js, m/app.js)이 shell 로 넘긴다.
import {api, isStaticDemo, onStaticUpdate, exportLedgerJson, exportLearningJson, notify, folds, transition, tween, fmt, icon, nowTime, clock, dayLabel, ZONES, escape as e, loadForecastStatus, onUnauthorized} from './api.js';
import {TIP, resetTips, r1} from './charts.js';
import {alarmCard, alarmPill} from './components/alarm.js';
import {adviceBody, setAdvice, foldAdvice, foldAdviceQuestions} from './components/queue.js';
import {sharedDemoHtml} from './components/shared.js';
import {absenceDesk, absenceValue} from './components/absence.js';

export const S = {
  data: null, ov: null, route: 'dashboard', hid: 1, day: null, delta: 0,
  ui: {group: {key: '', value: ''}, color: '', page: 0, selected: null, tab: 'cards', month: '2026-01', played: false, firstCursor: null, sort: 'score', memo: {id: null, text: ''}}
};
let shell = null, stream = null, loading = false, pending = false, pendingFull = false, token = 0, lastView = '', ovAt = 0;
let dayGen = 0, forecastTried = false, sessionEnding = false, authEpoch = 0;
const root = () => document.querySelector('#app');

export const openCards = () => S.data.cards.filter(c => c.state !== 'closed');
// scope 안에서 글을 쓰거나 고르는 중인가(메모·선택 칸에 초점). 단추에 초점만 있는 것은 쓰는 중으로 보지 않는다.
export const editing = scope => Boolean(scope?.contains(document.activeElement) && document.activeElement.matches?.('textarea, input, select'));
const reached = (list, states) => list.some(c => states.includes(c.state));
// 확인 뒤 아직 닫지 않은 긴급 카드 상태(짧은 처리와 옛 긴 처리 모두)
const RED_WORKING = ['review', 'contacted', 'noted', 'restored', 'needs_action', 'handled', 'calling', 'called', 'judged', 'acted', 'recorded'];

// 길잡이의 긴급 세 단계는 이 회차의 시연 샘플 한 장을 따라간다(공용 시연에서 다른 방문자가 처리한 다른 빨강 카드로 완료 표시하지 않게).
const sampleCard = d => d.cards.filter(c => c.demo && !c.archived).sort((a, b) => b.id - a.id)[0];
const sampleIn = (d, states) => { const s = sampleCard(d); return Boolean(s) && states.includes(s.state); };

// 시연 한 바퀴: 재생 → 긴급 샘플 → 알림에서 확인 → 연락 → 메모·결과·닫기 → 확인 필요 일괄 허가 → 장비 점검
export const STEPS = [
  ['play', '재생', '시계 재생', d => S.ui.played || d.clock.running || (S.ui.firstCursor !== null && d.cursor > S.ui.firstCursor)],
  ['sample', '긴급 샘플', '긴급 샘플 일으키기 · 레이더 낙상 뒤 움직임 없음', d => Boolean(sampleCard(d))],
  ['red', '긴급 확인', '알림에서 바로 확인', d => Boolean(sampleCard(d)) && sampleCard(d).state !== 'new'],
  ['contact', '연락', '안부전화 모의 또는 직접 확인', d => sampleIn(d, ['contacted', 'noted', 'restored', 'needs_action', 'handled', 'called', 'judged', 'acted', 'recorded', 'closed'])],
  ['result', '메모·결과', '메모·결과 기록 뒤 카드 닫기', d => sampleIn(d, ['closed'])],
  ['yellow', '일괄 허가', '확인 필요 카드 일괄 허가', d => d.cards.some(c => c.color === 'yellow' && c.state !== 'new')],
  ['gray', '장비 점검', '장비 카드는 연결·배터리 점검', d => reached(d.cards.filter(c => c.color === 'gray'), ['acted', 'recorded', 'closed'])]
];

// 흐름 숫자는 합성 자료의 칸 수다. 실제 수신 초·분으로 읽히지 않게 이름에 「합성」을 붙인다.
export const FLOW = [
  ['sec', '합성 초 슬롯', () => S.data.received * 3600, () => '시간 줄 × 3,600 · 실제 수신 초 아님'],
  ['min', '합성 분 칸', () => S.data.received * 60, () => '시간 줄 × 60 · 합성 분 단위'],
  ['rows', '수신 시간 줄', () => S.data.received, () => (S.delta > 0 ? `하루 24줄 · 방금 +${fmt(S.delta)}줄` : '하루 24줄로 저장')],
  ['cards', '확인 카드', () => openCards().length, () => ['red', 'yellow', 'gray'].map(c => `<span class="cnt ${c}">${icon(c)}${openCards().filter(x => x.color === c).length}</span>`).join('')]
];

export function flow() {
  return `<figure class="flow" id="flow" aria-label="합성 신호에서 카드까지 흐름"><figcaption><span class="fig-no">흐름</span>합성 신호에서 카드까지<small></small></figcaption><ol class="flow-parts">${FLOW.map(([key, label, value, sub], i) => `<li class="flow-part"><span class="flow-label"><span class="part-no">${i + 1}</span>${label}</span><strong class="flow-num num" data-flow="${key}" data-value="${value()}">${fmt(value())}</strong><span class="flow-sub" data-flow-sub="${key}">${sub()}</span></li>`).join('')}</ol></figure>`;
}

const statusText = () => (S.data.clock.busy ? '자료 받는 중' : S.data.clock.running ? '재생 중' : '멈춤');
const statusClass = () => `status${S.data.clock.busy ? ' warn' : S.data.clock.running ? ' on' : ''}`;
const playInner = () => (S.data.clock.running ? `${icon('pause')}<span>멈춤</span>` : `${icon('play')}<span>재생</span>`);

// 90일 시간 띠: 앞 28일(평소를 익히는 기간)과 지나온 날, 오늘 위치. 누르면 그날로 옮긴다.
function timeline(day) {
  return `<div class="timeline" data-timeline role="presentation" title="선택일 오후로 이동"><span class="tl-base"></span><span class="tl-fill" id="day-bar" data-w="${r1(day / 90 * 100)}"></span>${[28, 56, 84].map(d => `<span class="tl-tick" data-at="${d}"></span>`).join('')}</div>`;
}

// 공용 시연 보호 칸이 서버 상태에 있으면 위쪽에 작은 띠로 알린다.
// 이름이 아직 확정되지 않았으므로 칸이 없거나 꼴이 다르면 아무것도 그리지 않는다.
export function sharedDemoBanner() {
  return sharedDemoHtml(S.data?.shared_demo, opened.shared);
}

export function clockbar({compact = false} = {}) {
  const c = S.data.clock, day = Math.floor(S.data.cursor / 24) + 1;
  return `<section class="clockbar${compact ? ' compact' : ''}" aria-label="시연 시계" data-running="${Boolean(c.running)}"><div class="clock-main"><span class="eyebrow">합성 시계 · 회차 <span id="run-id" class="num">${S.data.run}</span></span><span class="clock-line"><strong id="clock-label" class="num">${nowTime(S.data.cursor)}</strong><span id="clock-status" class="${statusClass()}">${statusText()}</span></span></div><div class="dayprog"><small id="day-label" class="num">90일 중 ${day}일째</small>${timeline(day)}</div><div class="clock-controls"><button type="button" id="play" class="primary" data-clock="${c.running ? 'pause' : 'play'}">${playInner()}</button><label><span class="sr-only">재생 속도</span><select id="speed">${[1, 6, 24].map(s => `<option value="${s}"${s === c.speed ? ' selected' : ''}>초당 ${s}시간</option>`).join('')}</select></label>${compact ? '' : `<span class="seek"><label><span class="sr-only">이동할 시연 일차</span><input id="seek-day" type="number" min="1" max="90" value="${day}"></label><button type="button" data-seek title="일차로 이동">이동</button></span>`}<button type="button" class="ghost" data-clock="reset" title="처음 시각으로">${icon('reset')}<span class="sr-only">처음으로</span></button></div></section>`;
}

// 발표용 긴급 샘플 단추: 진행 중 샘플이 있으면 새로 띄우지 않고, 되돌리기는 이 회차의 샘플만 처음 상태로.
function guideTools() {
  const open = S.data.cards.some(c => c.demo && c.state !== 'closed'), any = S.data.cards.some(c => c.demo);
  return `<span class="guide-tools" role="group" aria-label="시연 샘플 · 합성 신호"><button type="button" class="small danger-line" data-demo="emergency" title="긴급 샘플 일으키기"${open ? ' disabled' : ''}>${icon('red')}${open ? '샘플 진행 중' : '긴급 샘플'}</button><button type="button" class="small ghost" data-demo="reset" title="샘플 되돌리기"${any ? '' : ' disabled'}>되돌리기</button></span>`;
}

// 길잡이의 다음 단계(모두 했으면 null). 모바일 바로 가기 단추가 쓴다.
export function guideNext() {
  return STEPS.find(s => !s[3](S.data)) || null;
}

// 아직 안 이어진 것(처음 안내와 길잡이 공용): 보이는 한 줄 + 펼치면 세 줄. 펼친 상태는 실시간 갱신으로 다시 그려도 둔다.
const GAPS = ['실제 수집기 → 이 웹 서버 수신 경로 · 제출본에서 닫힘 · 합성 재생만', '지그비 센서 → 수집기 연결 · 진행 중', '연락·조치 · 모두 모의'];
const opened = folds;   // 접힘 상태는 api.js 의 folds 한 곳(알림·처리 줄·카드 목록 부품도 같이 쓴다)
const gapsHtml = (key, cls) => `<details class="${cls} disc" data-fold="${key}"${opened[key] ? ' open' : ''}><summary><strong>아직 안 이어진 것</strong> ${GAPS.length}가지</summary><ul>${GAPS.map(g => `<li>${g}</li>`).join('')}</ul></details>`;

export function guideInner() {
  const done = STEPS.map(s => Boolean(s[3](S.data)));
  const count = done.filter(Boolean).length, now = done.indexOf(false), next = now >= 0 ? STEPS[now] : null;
  // 단계 이름은 지금 단계만 글로 보인다(나머지는 번호·완료 표시 · 이름은 읽기 도구용으로 남김).
  return `<div class="guide-head"><span class="guide-title">시연 길잡이</span><span class="guide-count num">${count} / ${STEPS.length}</span>${guideTools()}</div><ol class="guide-steps">${STEPS.map((s, i) => `<li data-step="${s[0]}" class="${done[i] ? 'done' : i === now ? 'now' : ''}"${i === now ? ' aria-current="step"' : ''}><span class="dot">${done[i] ? icon('check') : i + 1}</span><span class="gl">${s[1]}</span></li>`).join('')}</ol><details class="guide-next disc" data-fold="next"${opened.next ? ' open' : ''}><summary>${next ? '다음' : '한 바퀴 끝'}</summary><div class="gn-body">${next ? `<span>${next[2]}</span><button type="button" class="small primary" data-guide="${next[0]}">바로 하기</button>` : '<button type="button" class="small" data-guide="metrics">운영 지표 보기</button>'}</div></details>
  ${gapsHtml('gaps', 'guide-gaps')}`;
}

export function sizes(scope = document) {
  scope.querySelectorAll('[data-w]').forEach(el => { el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.w) || 0))}%`; });
  scope.querySelectorAll('.tl-tick[data-at]').forEach(el => { el.style.left = `${Number(el.dataset.at) / 90 * 100}%`; });
}

const drawn = new WeakMap();

// 다시 그릴 때 초점을 되찾는 기준: 초점 요소 자신의 id·data-*. 그것이 없는 접힘 제목(summary)은 부모 details 의 data-fold
// (같은 이름의 접힘이 두 곳에 있을 수 있어 가장 가까운 id 조상을 앞에 붙임). scope 밖이거나 기준이 없으면 null.
function focusKey(scope) {
  const active = document.activeElement;
  if (!scope || !active || active === document.body || !scope.contains(active)) return null;
  const own = [...active.attributes].filter(a => a.name === 'id' || a.name.startsWith('data-')).map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
  if (own) return own;
  const box = active.parentElement;
  if (active.localName !== 'summary' || !box?.matches('details[data-fold]')) return null;
  const host = box.parentElement?.closest('[id]');
  return `${host ? `#${CSS.escape(host.id)} ` : ''}details[data-fold="${CSS.escape(box.dataset.fold)}"] > summary`;
}

// 초점이 사라졌을 때만(다시 그린 쪽이 일부러 옮긴 초점은 그대로) 같은 기준의 새 요소로 되돌린다.
function refocus(scope, key) {
  if (!key || (document.activeElement && document.activeElement !== document.body)) return;
  scope.querySelector(key)?.focus({preventScroll: true});
}

export function swap(selector, html) {
  const el = document.querySelector(selector);
  if (!el) return null;
  // 실시간 갱신이 같은 내용을 다시 넣으면 그대로 둔다(누르던 단추·펼친 칸·스크롤 유지).
  if (drawn.get(el) === html) return el;
  drawn.set(el, html);
  const key = focusKey(el);
  el.innerHTML = html;
  refocus(el, key);
  sizes(el);
  return el;
}

// 잠깐 움직임을 주는 표시(새로 고른 카드, 바뀐 목록). 움직임 줄이기 설정이면 CSS 가 무시한다.
export function fresh(selector, ms = 700) {
  const el = typeof selector === 'string' ? document.querySelector(selector) : selector;
  if (!el) return;
  el.classList.remove('fresh');
  void el.offsetWidth;
  el.classList.add('fresh');
  clearTimeout(el.freshTimer);
  el.freshTimer = setTimeout(() => el.classList.remove('fresh'), ms);
}

// 전체 가구 오늘 자료: 시계가 움직이는 동안에도 0.8초에 한 번만 다시 받는다.
// 같은 회차에서 받는 중이면 그 요청을 같이 기다린다(강제 조회도 null 을 받지 않게). 받은 자료는 보낸 때의 회차가 아직 지금 회차일 때만
// 담아 둔다(늦게 온 옛 회차 답이 새 회차 카드와 섞이지 않게).
let ovFlight = null;
export async function loadOverview(force = false) {
  if (!S.data) return null;
  const run = S.data.run;
  const sameRun = S.ov && S.ovRun === run;
  if (!force && sameRun && S.ov.cursor === S.data.cursor) return S.ov;
  if (ovFlight && ovFlight.run === run) return ovFlight.promise;
  if (!force && sameRun && performance.now() - ovAt < 800) return S.ov;
  const promise = (async () => {
    try {
      const ov = await api('/api/overview');
      if (S.data?.run === run) { S.ov = ov; S.ovRun = run; ovAt = performance.now(); }
      return ov;
    } finally {
      if (ovFlight?.promise === promise) ovFlight = null;
    }
  })();
  ovFlight = {run, promise};
  return promise;
}

// ── 긴급 알림 ─────────────────────────────────────────────────────
// 확인 전(새) 긴급 카드가 있으면 #app 밖의 #alarm 에 크게 띄우고, 담당자가 확인(claim)해야 사라진다.
// 전체 그리기·실시간 부분 갱신 모두 refresh() 끝에서 이 함수를 부른다. '접기'는 크기만 줄여 위쪽 띠(#alarm-slot)로 남기고,
// 접은 적 없는 새 긴급 카드가 오면 다시 크게 펼친다. 접은 카드 번호는 이 브라우저에 회차별로 둔다.
const FOLD_KEY = 'ansim-alarm-folded';
const foldedHere = new Set();
let alarmOpen = false, alarmSeen = new Set();
const unconfirmed = () => (S.data ? S.data.cards.filter(c => c.color === 'red' && c.state === 'new').sort((a, b) => b.id - a.id) : []);

function foldedIds() {
  const ids = new Set(foldedHere);
  try {
    const saved = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}');
    if (saved.run === S.data?.run) saved.ids.forEach(id => ids.add(id));
  } catch { /* 저장소를 못 읽으면 이 화면에서 접은 것만 쓴다 */ }
  return ids;
}

// list 를 주면 그 카드 번호만 접는다(요청을 보내기 전에 본 목록 — 기다리는 사이 새로 온 긴급은 접지 않게).
function foldAll(list = unconfirmed().map(c => c.id)) {
  const ids = foldedIds();
  list.forEach(id => { ids.add(id); foldedHere.add(id); });
  try { localStorage.setItem(FOLD_KEY, JSON.stringify({run: S.data.run, ids: [...ids]})); } catch { /* 이 화면에서만 접음 */ }
}

export function alarm() {
  const box = document.querySelector('#alarm'), slot = document.querySelector('#alarm-slot');
  if (!box) return;
  const list = unconfirmed();
  if (!list.length) {
    hideAlarm();
    if (slot) { slot.innerHTML = ''; slot.dataset.key = ''; }
    alarmOpen = false;
    return;
  }
  const folded = foldedIds(), fresh = list.filter(c => !folded.has(c.id));
  const open = alarmOpen || fresh.length > 0, top = fresh[0] || list[0];
  if (open) {
    const key = `${S.data.run}:${top.id}:${list.length}:${(top.sms || []).length}`;
    if (box.dataset.key !== key) {
      const focus = focusKey(box);   // 펼친 문자 줄 제목 등에 있던 초점은 새 알림에서도 같은 자리로
      box.innerHTML = alarmCard(top, S.data, {count: list.length, call: Boolean(shell.alarmCall)});
      box.dataset.key = key;
      refocus(box, focus);
    }
    box.hidden = false;
    if (fresh.some(c => !alarmSeen.has(c.id))) { box.classList.remove('ring'); void box.offsetWidth; box.classList.add('ring'); }
  } else {
    hideAlarm();
  }
  if (slot) {
    const pill = open ? '' : alarmPill(list.length);
    if (slot.dataset.key !== pill) { slot.innerHTML = pill; slot.dataset.key = pill; }
  }
  alarmSeen = new Set(list.map(c => c.id));
}

// 처음 들어왔을 때(로그인 직후 · 새 회차) 웹판 처리 줄을 빈 칸으로 두지 않고 가장 급한 카드를 미리 연다(큰 알림에 뜨는 카드와 같은 것).
// 고른 카드가 이미 있으면 건드리지 않는다. 모바일판은 처리 줄이 탭 뒤라 그대로 둔다.
function preselect() {
  if (S.ui.selected !== null || !globalThis.document?.body?.classList?.contains('web')) return;
  const folded = foldedIds(), list = unconfirmed();
  const top = list.find(c => !folded.has(c.id)) || list[0];
  if (top) S.ui.selected = top.id;
}

function hideAlarm() {
  const box = document.querySelector('#alarm');
  if (box) { box.hidden = true; box.innerHTML = ''; box.dataset.key = ''; }
}

// 로그아웃·세션 만료 때 화면에 남은 개인 작업 흔적을 지운다: 메모 초안·고른 카드·접은 알림 목록.
// 처음 들어온 시각·재생 기록도 세션과 함께 비워, 같은 문서에서 다시 들어와도 처음처럼 긴급 카드를 미리 열고 길잡이 「재생」을 새로 센다.
function resetUi() {
  S.ui.memo = {id: null, text: ''};
  S.ui.selected = null;
  S.ui.firstCursor = null;
  S.ui.played = false;
  S.ui.group = {key: '', value: ''};
  S.ui.color = '';
  S.ui.page = 0;
  foldedHere.clear();
  try { localStorage.removeItem(FOLD_KEY); } catch { /* 저장소를 못 쓰면 이 화면만 */ }
  alarmSeen = new Set();
  alarmOpen = false;
  hideAlarm();
  const slot = document.querySelector('#alarm-slot');
  if (slot) { slot.innerHTML = ''; slot.dataset.key = ''; }
  document.querySelector('#absence-dialog')?.close();
}

// ── 부재 기간 창 ─────────────────────────────────────────────────
// 가구 화면 머리와 카드 처리 줄의 「부재 등록」이 연다. 창 수명(세대)·회차·목록 다시 그리기는 components/absence.js 의 absenceDesk.
const desk = absenceDesk({doc: document, api, state: () => S, synced, refresh, notify, swap});

// ── 처음 안내 ─────────────────────────────────────────────────────
// 처음 여는 사람이 10초 안에 볼 세 가지: 하는 일 · 지금 볼 카드 · 합성 자료. 숫자는 카드 종류별 칸과 같은 열린 카드 수.
// 닫으면 이 브라우저에서는 다시 띄우지 않는다(저장소를 못 쓰면 이 화면에서만 닫음).
const INTRO_KEY = 'ansim-intro-closed';
let introShut = false;

function introClosed() {
  if (introShut) return true;
  try { return Boolean(localStorage.getItem(INTRO_KEY)); } catch { return false; }
}

// 처음 화면의 글을 줄이려고(현장 의견: 처음 보는 사람에게 글자가 많다) 한 줄로 접어 두고 세모를 눌러 네 줄과 아직 안 이어진 것을 본다.
export function introInner() {
  if (!S.data || introClosed()) return '';
  const open = openCards(), count = color => `<span class="num" data-intro-count="${color}">${open.filter(c => c.color === color).length}</span>`;
  const fresh = open.filter(c => c.color === 'red' && c.state === 'new').length;
  return `<section class="intro" aria-labelledby="intro-title"><details class="disc" data-fold="intro"${opened.intro ? ' open' : ''}><summary class="intro-head"><h2 id="intro-title">처음 안내</h2></summary>
  <ol class="intro-list"><li><strong>하는 일</strong><span>1인 어르신 ${S.data.households.length}가구 하루 리듬 비교 · 평소와 다른 순간만 담당자 확인 카드</span></li>
  <li><strong>지금 볼 카드</strong><span>${icon('red')}긴급 확인 ${count('red')}건 먼저(확인 전 <span class="num">${fresh}</span>건) · 확인 필요 ${count('yellow')}건 · 장비 점검 ${count('gray')}건</span></li>
  <li><strong>자료</strong><span>모두 합성 자료 · 실제 개인정보·실제 연락·자동 신고 없음 · 연락·조치 모의</span></li>
  <li><strong>눌러 보기</strong><span>시계 재생 → 확인 카드 → 처리 줄</span></li></ol>
  <div class="intro-gaps" role="note"><strong>아직 안 이어진 것</strong><ul>${GAPS.map(g => `<li>${g}</li>`).join('')}</ul></div></details><button type="button" class="small ghost icon-only" data-intro="close" aria-label="안내 닫기" title="안내 닫기"><svg class="ico stroke" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M2.6 2.6l6.8 6.8M9.4 2.6 2.6 9.4"/></svg></button></section>`;
}

function closeIntro() {
  introShut = true;
  try { localStorage.setItem(INTRO_KEY, '1'); } catch { /* 이 화면에서만 닫음 */ }
  swap('#intro', '');
  document.querySelector('#triage-title')?.focus({preventScroll: true});
}

// 카드 하나를 처리 줄에 연다(다른 화면이면 오늘 화면으로).
function openCard(id) {
  S.ui.selected = id; S.ui.color = ''; S.ui.group = {key: '', value: ''}; S.ui.page = 0; S.ui.tab = 'queue';
  if (S.route !== 'dashboard') history.pushState(null, '', '#dashboard');
}

async function alarmAction(kind, id) {
  if (kind === 'fold') { foldAll(); alarmOpen = false; alarm(); return; }
  if (kind === 'open') { alarmOpen = true; alarm(); document.querySelector('#alarm [data-alarm="confirm"]')?.focus({preventScroll: true}); return; }
  if (kind === 'call') return callNow(id);
  // 이 카드를 처리 줄로 넘긴 뒤, 누르던 때 남아 있던 다른 확인 전 긴급은 위쪽 띠로 접는다(바로 다음 알림이 덮지 않게).
  // 요청을 기다리는 사이나 그 뒤에 새로 생긴 긴급은 접지 않으므로 다시 크게 뜬다. 그사이 회차가 바뀌었으면 접지 않는다.
  const seen = {run: S.data.run, ids: unconfirmed().map(c => c.id)};
  await api('/api/action', {id, action: 'claim'});
  if (S.data?.run === seen.run) foldAll(seen.ids);
  alarmOpen = false;
  openCard(id);
  await synced();
  notify('긴급 확인 · 처리 줄에서 연락');
  document.querySelector('#queue [data-action]')?.focus({preventScroll: true});
}

// 전화(모바일 긴급 목록·알림): 확인 전이면 담당자 확인부터 남기고 안부전화 모의로 넘어간다. 실제 전화 없음.
async function callNow(id) {
  const c = S.data.cards.find(x => x.id === id);
  if (!c) return;
  const seen = {run: S.data.run, ids: unconfirmed().map(x => x.id)};   // 누르던 때의 확인 전 긴급(알림 확인과 같음)
  if (c.state === 'new') await api('/api/action', {id, action: 'claim'});
  if (['new', 'review'].includes(c.state)) await api('/api/action', {id, action: 'contact', value: '안부전화 모의'});
  if (S.data?.run === seen.run) foldAll(seen.ids);
  alarmOpen = false;
  openCard(id);
  await synced();
  const h = S.data.households[c.hid - 1];
  notify(['new', 'review'].includes(c.state) ? `안부전화 모의 · ${h.phone} · 실제 전화 없음` : '처리 줄에서 이어서');
  document.querySelector('#memo')?.focus({preventScroll: true});
}

// 메모 + 결과(이상 없음 · 원상 복귀 / 조치 필요): 메모를 먼저 원장에 남기고 결과를 기록한다.
// 저장이 실패하면 초안을 지우지 않는다. 메모만 먼저 저장된 경우 다음 시도에서 메모를 다시 넣지 않는다.
async function resolve(id, outcome) {
  const c = S.data.cards.find(x => x.id === id), field = document.querySelector('#memo');
  const memo = field?.value.trim() || '';
  if (!memo && c?.state !== 'noted') { notify('메모 입력 필요'); field?.focus({preventScroll: true}); return; }
  const draft = S.ui.memo;
  const alreadyNoted = memo && draft.id === id && draft.text === memo && draft.noted;
  if (memo && !alreadyNoted) await api('/api/action', {id, action: 'note', value: memo});
  // 기다리는 사이 다른 카드를 열어 쓴 초안은 건드리지 않는다(이 카드의 같은 글일 때만 「저장됨」·비움).
  const mineDraft = S.ui.memo.id === id ? (S.ui.memo.text || '').trim() === memo : !S.ui.memo.id;
  if (memo && mineDraft) S.ui.memo = {id, text: memo, noted: true};
  await api('/api/action', {id, action: 'resolve', value: outcome});
  if (S.ui.memo.id === id) S.ui.memo = {id: null, text: ''};
  await synced();
  notify(outcome === '조치 필요' ? '조치 필요 · 모의 조치 선택' : '원상 복귀 · 원장 기록 완료');
  document.querySelector('#queue [data-action]')?.focus({preventScroll: true});
}

// 판단 보조 의견: 카드 근거 상태 문장으로 의견을 받아 그 카드 처리 줄에만 그린다(받는 동안 다른 카드를 열어도 섞이지 않게).
async function advise(id) {
  const draw = () => swap(`#advice[data-card="${id}"]`, adviceBody(id));
  setAdvice(id, {loading: true});
  draw();
  try {
    setAdvice(id, await api(`/api/advice?id=${id}`));
  } catch (err) {
    setAdvice(id, null);
    throw err;
  } finally {
    draw();
  }
}

async function demoAction(kind) {
  if (kind === 'emergency') {
    await api('/api/demo', {action: 'emergency'});
    S.ui.color = ''; S.ui.group = {key: '', value: ''}; S.ui.page = 0;
    await synced();
    notify('긴급 샘플 · 레이더 낙상 뒤 움직임 없음 · 시계 멈춤');
  } else {
    const result = await api('/api/demo', {action: 'reset'});
    if (S.data.cards.some(c => c.id === S.ui.selected && c.demo)) S.ui.selected = null;
    await synced();
    notify(`시연 샘플 ${result.reset}건 되돌리기 · 원장 보존`);
  }
}

export async function render() {
  const mine = ++token;
  dayGen += 1;   // 화면이 바뀌면 앞서 보낸 날짜 조회 결과는 버린다.
  const [view, id] = (location.hash.slice(1) || 'dashboard').split('/');
  const route = ['dashboard', 'overview', 'household', 'report', 'metrics', 'lab', 'field'].includes(view) ? view : 'dashboard';
  const hid = Math.min(S.data.households.length, Math.max(1, Number(id) || S.hid));
  if (hid !== S.hid) S.day = null;
  S.route = route;
  S.hid = hid;
  const remote = ['household', 'report', 'overview', 'lab', 'field'].includes(route);
  const timer = remote ? setTimeout(() => { if (mine === token) shell.loading?.(); }, 240) : null;
  let body;
  try {
    body = await shell.page(route);
  } catch (err) {
    body = shell.errorView(err.message);
  } finally {
    clearTimeout(timer);
  }
  if (mine !== token) return;
  const viewKey = `${route}/${remote ? hid : ''}`;
  const changed = viewKey !== lastView;
  const mount = () => {
    const focus = changed ? null : focusKey(root());   // 같은 화면을 다시 그릴 때만 초점 자리를 지킨다(화면이 바뀌면 아래에서 제목으로)
    resetTips();
    root().innerHTML = shell.frame(body);
    sizes();
    shell.after?.();
    refocus(root(), focus);
  };
  if (changed && lastView) await transition(mount); else mount();
  if (changed) {
    lastView = viewKey;
    const el = root();
    el.classList.add('enter');
    clearTimeout(el.enterTimer);
    el.enterTimer = setTimeout(() => el.classList.remove('enter'), 1400);
    window.scrollTo(0, 0);
    el.querySelector('main h1')?.focus({preventScroll: true});
  }
}

function drawClock() {
  const label = document.querySelector('#clock-label');
  if (!label) return;
  label.textContent = nowTime(S.data.cursor);
  const run = document.querySelector('#run-id');
  if (run) run.textContent = S.data.run;
  const status = document.querySelector('#clock-status');
  status.textContent = statusText();
  status.className = statusClass();
  const play = document.querySelector('#play');
  play.dataset.clock = S.data.clock.running ? 'pause' : 'play';
  play.innerHTML = playInner();
  document.querySelectorAll('.clockbar').forEach(el => { el.dataset.running = String(Boolean(S.data.clock.running)); });
  const day = Math.floor(S.data.cursor / 24) + 1;
  document.querySelector('#day-label').textContent = `90일 중 ${day}일째`;
  const bar = document.querySelector('#day-bar');
  if (bar) bar.dataset.w = r1(day / 90 * 100);
  const seek = document.querySelector('#seek-day');
  if (seek && document.activeElement !== seek) seek.value = day;
  // 공용 시연: 다른 사람이 바꾼 배속도 선택기에 그대로(누르고 있는 중이면 건드리지 않음)
  const speed = document.querySelector('#speed');
  if (speed && document.activeElement !== speed && [...speed.options].some(o => Number(o.value) === S.data.clock.speed)) speed.value = String(S.data.clock.speed);
  for (const [key, , value, sub] of FLOW) {
    const el = document.querySelector(`[data-flow="${key}"]`);
    if (!el) continue;
    const v = value();
    if (Number(el.dataset.value) !== v) {
      tween(el, v);
      el.classList.remove('tick');
      void el.offsetWidth;
      el.classList.add('tick');
    }
    document.querySelector(`[data-flow-sub="${key}"]`).innerHTML = sub();
  }
  sizes(document.querySelector('.clockbar') || document);
}

async function partial() {
  drawClock();
  await shell.partial?.();
}

// strict: 처리·명령 뒤처럼 「바뀐 뒤 상태를 실제로 받았는지」가 중요한 호출. 이미 받는 중이면 그 뒤에 시작하는 조회가 끝날 때까지 기다리고,
// 조회가 실패하면 알림으로 삼키지 않고 호출한 쪽에 던진다(「기록 완료」 알림이 조회 실패를 덮지 않게).
let waiters = [];
export async function refresh(full = false, {strict = false} = {}) {
  if (loading) {
    pending = true; pendingFull = pendingFull || full;
    return strict ? new Promise((resolve, reject) => waiters.push({resolve, reject})) : undefined;
  }
  loading = true;
  const mine = waiters; waiters = [];   // 앞 조회 중에 기다리기 시작한 호출은 이 조회(그 뒤에 시작한 것)로 끝난다
  let failure = null;
  const epoch = authEpoch;
  try {
    const next = await api('/api/state');
    if (epoch !== authEpoch) return;   // 세션이 끝난 뒤 도착한 옛 상태는 버린다.
    // 회차가 바뀌었다 = 누군가 시각 이동·처음으로를 했다(공용 시연). 지금 화면의 본문(가구 그래프·리포트 등)도 새 회차로 다시 그린다.
    const runChanged = Boolean(S.data) && next.run !== S.data.run;
    S.delta = S.data && !runChanged ? next.received - S.data.received : 0;
    S.data = next;
    if (runChanged) {
      S.ov = null; S.day = null;
      // 옛 회차 카드에 쓰던 메모 초안·고른 카드는 새 회차 카드에 옮겨 붙이지 않는다.
      S.ui.memo = {id: null, text: ''};
      if (!next.cards.some(c => c.id === S.ui.selected)) S.ui.selected = null;
      foldedHere.clear();   // 접은 알림 번호는 회차별(저장소 쪽은 회차를 같이 적어 둠)
      S.ui.played = false; S.ui.firstCursor = null;   // 길잡이 「재생」도 새 회차 기준으로
    }
    if (S.ui.firstCursor === null) { S.ui.firstCursor = S.data.cursor; preselect(); }
    // 카드에 붙는 모델 상태(시험 중·통과)는 서버가 준 값만 쓴다. 처음 한 번만 물어보고,
    // 첫 화면을 막지 않도록 늦게 도착하면 그때 한 번 다시 그린다.
    if (!forecastTried) {
      const model = S.data.cards.find(c => c.source === 'model');
      if (model) {
        forecastTried = true;
        loadForecastStatus(model.hid)
          // 늦게 온 모델 상태는 오늘 화면 카드 칩만 부분 갱신(다른 화면을 통째로 다시 그려 입력 중인 값을 지우지 않게).
          .then(() => { if (S.data && !loading && S.route === 'dashboard') partial().catch(error => notify(error.message)); })
          .catch(error => {
            if (error?.status === 401) expireSession();
            else setTimeout(() => { forecastTried = false; }, 30000);   // 잠깐 실패면 30초 뒤 다음 갱신에서 한 번 더 묻는다
          });
      }
    }
    if (full || runChanged || !document.querySelector('.clockbar')) await render();
    else await partial();
    alarm();
    desk.draw();
    // 내 명령(full)으로 바뀐 회차는 그 명령이 따로 알린다. 실시간 갱신으로 알게 된 것만 알린다.
    if (runChanged && !full) notify('공용 시연 · 다른 사람의 시각 이동 · 새 회차로 화면 다시 그림');
  } catch (err) {
    failure = err;
    if (!strict && !mine.length) notify(err.message);   // 기다리는 호출이 있으면 그쪽이 알린다
  } finally {
    loading = false;
    for (const w of mine) { if (failure) w.reject(failure); else w.resolve(); }
    if (pending) { const force = pendingFull; pending = false; pendingFull = false; await refresh(force); }
  }
  if (failure && strict) throw failure;
}

export function navigate(hash) {
  if (location.hash === `#${hash}`) render().catch(err => notify(err.message));
  else location.hash = hash;
}

// 처리·명령이 서버에서 끝난 뒤 바뀐 상태를 받는다. 못 받으면 「기록은 됐고 화면만 못 바꿈」 오류로 바꿔 알리고(unsynced),
// 누른 단추는 다시 살리지 않는다(옛 단계 단추를 다시 누르지 않게 — 새로 고침으로 맞춤).
async function synced(full = true) {
  try {
    await refresh(full, {strict: true});
  } catch (err) {
    const error = new Error(`처리 기록 완료 · 화면 갱신 실패 · 새로 고침 필요 (${err.message})`);
    error.unsynced = true;
    throw error;
  }
}

async function clockAction(action, day) {
  await api('/api/clock', action === 'seek' ? {action: 'seek', day} : {action});
  if (action === 'play') S.ui.played = true;   // 재생 요청이 받아들여진 뒤에만 길잡이 「재생」 완료
  await synced();
  notify({play: '재생 중', pause: '멈춤', reset: '처음 시각으로 · 이전 원장 보존', seek: `${day}일째 ${nowTime(S.data.cursor).split(') ')[1]}로 이동 · 이전 원장 보존`}[action]);
}

async function guide(step) {
  if (step === 'play') return clockAction('play');
  if (step === 'metrics') return navigate('metrics');
  if (step === 'sample') return demoAction('emergency');
  // 긴급 단계는 시연 샘플을 먼저 고른다.
  const pick = (color, states) => S.data.cards.find(c => c.color === color && c.demo && states.includes(c.state)) || S.data.cards.find(c => c.color === color && states.includes(c.state));
  let card = null;
  if (step === 'red') card = pick('red', ['new']) || pick('red', RED_WORKING);
  else if (['contact', 'result'].includes(step)) card = pick('red', RED_WORKING) || pick('red', ['new']);
  else if (step === 'gray') card = pick('gray', ['equipment', 'acted', 'recorded']) || pick('gray', ['new']);
  if (card) { S.ui.selected = card.id; S.ui.color = ''; S.ui.group = {key: '', value: ''}; S.ui.page = 0; }
  S.ui.tab = 'queue';
  if (S.route !== 'dashboard') return navigate('dashboard');
  await render();
  const target = step === 'yellow' ? document.querySelector('#queue [data-bulk]') : document.querySelector('#queue [data-action]');
  target?.focus({preventScroll: true});
  (target || document.querySelector('#queue'))?.scrollIntoView({block: 'nearest'});
  fresh('#queue');
}

async function begin() {
  await refresh(true, {strict: true});
  stream?.close();
  if (isStaticDemo()) {
    const off = onStaticUpdate(() => refresh());
    stream = { close: off };
    return;
  }
  stream = new EventSource('/api/events');
  stream.onmessage = () => refresh();
  stream.onerror = () => {
    const status = document.querySelector('#clock-status');
    if (status) { status.textContent = '다시 연결하는 중'; status.className = 'status warn'; }
  };
}

async function loginScreen() {
  authEpoch += 1;   // 로그인 화면으로 돌아가면 앞서 보낸 상태 조회 결과는 쓰지 않는다.
  stream?.close();
  stream = null;
  S.data = null;
  S.ov = null;
  lastView = '';
  forecastTried = false;
  resetUi();
  const session = await api('/api/session');
  if (session.authenticated) return begin();
  root().innerHTML = shell.loginView(session.password_required);
}

// 401 이 여러 요청에서 겹쳐 와도 로그인 화면으로 한 번만 돌린다.
async function expireSession() {
  if (sessionEnding) return;
  sessionEnding = true;
  try { await loginScreen(); }
  catch (err) { notify(err.message); }
  finally { sessionEnding = false; }
}

// 고른 날의 분 단위 자료만 다시 받아 가구 상세 그림 1을 바꾼다.
// 날짜를 빠르게 바꾸면 늦게 온 옛 응답은 세대 번호로 버린다(새 화면을 덮지 않게).
async function showDay(day) {
  const mine = ++dayGen, hid = S.hid;
  const d = await api(`/api/day?id=${hid}&day=${day}`);
  if (mine !== dayGen || S.hid !== hid || S.route !== 'household') return;
  S.day = d.day;
  await transition(() => {
    resetTipsFor('#day-section');
    swap('#day-section', shell.dayFigure(d));
    document.querySelectorAll('.heatmap .arow').forEach(row => {
      const on = Number(row.dataset.day) === d.day;
      row.classList.toggle('sel', on);
      row.setAttribute('aria-pressed', String(on));
    });
  });
}

function resetTipsFor(selector) {
  document.querySelectorAll(`${selector} [data-tip]`).forEach(el => TIP.delete(el.dataset.tip));
}

async function onClick(event) {
  const dlLink = event.target.closest('a[download]');
  if (dlLink && isStaticDemo()) {
    const href = dlLink.getAttribute('href') || '';
    if (href.startsWith('/api/ledger')) {
      event.preventDefault();
      const id = new URL(href, 'http://localhost').searchParams.get('id') || S.hid;
      exportLedgerJson(id).catch(err => notify(err.message));
      return;
    }
    if (href === '/api/learning') {
      event.preventDefault();
      exportLearningJson().catch(err => notify(err.message));
      return;
    }
  }
  const timelineEl = event.target.closest('[data-timeline]');
  if (timelineEl && S.data) {
    const rect = timelineEl.getBoundingClientRect();
    const day = Math.min(90, Math.max(1, Math.round((event.clientX - rect.left) / rect.width * 90 + .5)));
    try { await clockAction('seek', day); } catch (err) { notify(err.message); }
    return;
  }
  const b = event.target.closest('button');
  if (!b || b.disabled) return;
  let unsynced = false;
  try {
    if (b.hasAttribute('data-nav')) navigate(b.dataset.nav);
    else if (b.hasAttribute('data-household')) navigate(`household/${b.dataset.household}`);
    else if (b.hasAttribute('data-report')) navigate(`report/${b.dataset.report}`);
    else if (b.hasAttribute('data-retry')) await render();
    else if (b.hasAttribute('data-boot')) location.reload();
    else if (b.hasAttribute('data-guide')) await guide(b.dataset.guide);
    else if (b.hasAttribute('data-alarm')) { b.disabled = true; await alarmAction(b.dataset.alarm, Number(b.dataset.id)); }
    else if (b.hasAttribute('data-demo')) { b.disabled = true; await demoAction(b.dataset.demo); }
    else if (b.hasAttribute('data-call')) { b.disabled = true; await callNow(Number(b.dataset.call)); }
    else if (b.hasAttribute('data-resolve')) { b.disabled = true; await resolve(Number(b.dataset.id), b.dataset.resolve); }
    else if (b.hasAttribute('data-advice')) { b.disabled = true; await advise(Number(b.dataset.advice)); }
    else if (b.hasAttribute('data-intro')) closeIntro();
    else if (b.hasAttribute('data-absence-open')) desk.open(Number(b.dataset.absenceOpen));
    else if (b.hasAttribute('data-absence-close')) document.querySelector('#absence-dialog')?.close();
    else if (b.hasAttribute('data-absence-act')) {
      b.disabled = true;
      const act = b.dataset.absenceAct;
      await desk.send({action: act, id: Number(b.dataset.id)},
        act === 'end' ? '부재 일찍 끝냄 · 지금부터 다시 카드 · 변경 기록에 남김' : '시작 전 부재 기간 지움 · 변경 기록에 남김');
    }
    else if (b.hasAttribute('data-open-card')) { S.ui.selected = Number(b.dataset.openCard); S.ui.color = ''; S.ui.group = {key: '', value: ''}; S.ui.tab = 'queue'; navigate('dashboard'); }
    else if (b.hasAttribute('data-card')) {
      S.ui.selected = Number(b.dataset.card);
      S.ui.tab = 'queue';
      await shell.select(S.ui.selected);
    } else if (b.hasAttribute('data-group')) { S.ui.group = {key: b.dataset.group, value: b.dataset.value}; S.ui.page = 0; S.ui.tab = 'cards'; await shell.cards(); }
    else if (b.hasAttribute('data-color')) { S.ui.color = b.classList.contains('tile') && S.ui.color === b.dataset.color ? '' : b.dataset.color; S.ui.page = 0; S.ui.tab = 'cards'; await shell.cards(); }
    else if (b.hasAttribute('data-page')) { S.ui.page += Number(b.dataset.page); await shell.cards(); }
    else if (b.hasAttribute('data-tab')) { S.ui.tab = b.dataset.tab; await render(); }
    else if (b.hasAttribute('data-sort')) { S.ui.sort = b.dataset.sort; await render(); }
    else if (b.hasAttribute('data-day')) await showDay(Number(b.dataset.day));
    else if (b.hasAttribute('data-day-step')) await showDay((S.day ?? Math.floor(S.data.cursor / 24)) + Number(b.dataset.dayStep));
    else if (b.hasAttribute('data-action')) {
      b.disabled = true;
      await api('/api/action', {id: Number(b.dataset.id), action: b.dataset.action, value: b.dataset.value ?? document.querySelector('#action-value')?.value});
      await synced();
      notify('원장 기록 완료');
      document.querySelector('#queue #memo, #queue [data-action]')?.focus({preventScroll: true});
    } else if (b.hasAttribute('data-bulk')) {
      b.disabled = true;
      const ids = S.data.cards.filter(c => c.color === 'yellow' && c.state === 'new').slice(0, 50).map(c => c.id);
      await api('/api/bulk', {ids});
      S.ui.selected = ids[0];
      S.ui.tab = 'queue';
      await synced();
      notify(`확인 필요 ${ids.length}건 허가 · 안부전화 모의 단계`);
    } else if (b.hasAttribute('data-clock')) { b.disabled = true; await clockAction(b.dataset.clock); }
    else if (b.hasAttribute('data-seek')) { b.disabled = true; await clockAction('seek', Number(document.querySelector('#seek-day')?.value)); }
    else if (b.hasAttribute('data-print')) window.print();
    else if (b.hasAttribute('data-logout')) {
      try { await api('/api/logout', {}); } finally { history.replaceState(null, '', location.pathname); await loginScreen(); }
    }
    else if (b.hasAttribute('data-raw')) {
      const raw = await api(`/api/raw?id=${b.dataset.raw}&h=${b.dataset.hour}`);
      document.querySelector('#raw-preview').textContent = `합성 초 슬롯 ${raw.seconds.length}개 → 합성 분 칸 1개\n합성 수신 ${raw.minute.ok_s}초 / 60초\n재실 ${raw.minute.present_s ?? '불명'}초\n움직임 ${raw.minute.moving_s ?? '불명'}초\n장치 상태 줄 ${raw.events.length}개\n같은 상태의 60분 → 시간 줄 1개`;
    }
  } catch (err) {
    unsynced = Boolean(err.unsynced);
    notify(err.message);
  } finally {
    if (b.isConnected && !unsynced) b.disabled = false;
  }
}

async function onChange(event) {
  try {
    if (event.target.id === 'speed') { await api('/api/clock', {action: 'speed', speed: Number(event.target.value)}); await synced(false); }
    if (event.target.id === 'report-month') { S.ui.month = event.target.value; await render(); }
  } catch (err) {
    notify(err.message);
  }
}

async function onSubmit(event) {
  if (!['login-form', 'plan-form', 'absence-form'].includes(event.target.id)) return;
  event.preventDefault();
  const form = event.target, fields = new FormData(form), button = event.submitter;
  if (button) button.disabled = true;
  try {
    if (form.id === 'login-form') { await api('/api/login', {password: fields.get('password') || ''}); await begin(); }
    else if (form.id === 'absence-form') {
      const value = absenceValue(fields);
      if (!value) { desk.say('시작·끝 날짜와 시각 확인 필요'); return; }
      await desk.send(value, '부재 기간 등록 · 그 기간 외출 카드만 쉼 · 변경 기록에 남김');
    } else {
      const plan = {visits: Number(fields.get('visits')), meal: fields.get('meal'), accompany: fields.get('accompany'), night: fields.get('night'), approved: button?.value === 'approve'};
      // 이 화면이 본 회차를 같이 보낸다. 그사이 다른 사람이 시각을 옮겼으면 서버가 409 로 거절하고, 새 회차 계획을 다시 보여 준다(자동으로 다시 보내지 않음).
      await api('/api/plan', {hid: Number(form.dataset.hid), month: form.dataset.month, plan, run: Number(form.dataset.run)});
      await render();
      notify('돌봄 계획 기록 완료');
    }
  } catch (err) {
    notify(err.message);
    if (err.status === 409 && form.id === 'plan-form') await render().catch(() => {});
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

// 그림 위에 마우스를 올리면 그 칸의 값을 작은 말풍선으로 보여 준다.
function tipText(entry, x01) {
  const has = v => v !== null && v !== undefined;
  if (entry.kind === 'day') {
    const m = Math.min(1439, Math.max(0, Math.floor(x01 * 1440))), b = Math.floor(m / 15);
    const ch = entry.minutes[m], z = entry.zones[m];
    if (ch === undefined) return `${clock(m)} · 아직 받기 전`;
    const lo = entry.band.p10[b], hi = entry.band.p90[b];
    return `${clock(m)} · ${ZONES[z] || '—'} · 움직임 ${ch === '.' ? '관측 불명' : `${ch}/9`}${has(entry.bins[b]) ? ` · 15분 평균 ${entry.bins[b]}` : ''}${has(lo) ? ` · 평소 ${lo}~${hi}` : ''}`;
  }
  const b = Math.min(95, Math.max(0, Math.floor(x01 * 96)));
  const span = `${clock(b * 15)}–${clock(b * 15 + 15)}`;
  if (entry.kind === 'acto') {
    const v = entry.bins[b];
    return `${dayLabel(entry.day)} ${span} · ${b >= entry.bins.length ? '아직 받기 전' : has(v) ? `15분 평균 ${v}` : '관측 불명'}`;
  }
  if (entry.kind === 'matrix') {
    const v = entry.bins[b], p = entry.p50?.[b], d = entry.dev?.[b];
    return `가구 ${String(entry.hid).padStart(2, '0')} ${span} · ${b >= entry.bins.length ? '아직 받기 전' : `오늘 ${has(v) ? v : '관측 불명'}`}${has(p) ? ` · 평소 가운데 ${p}` : ''}${has(d) ? ` · 다름 ${d > 0 ? '+' : ''}${d}` : ''}`;
  }
  if (entry.kind === 'trend') {
    const day = Math.round(x01 * (entry.days - 1));
    const p = entry.pts.reduce((best, q) => (Math.abs(q.day - day) < Math.abs(best.day - day) ? q : best), entry.pts[0]);
    return p ? `${dayLabel(p.day)}${p.partial ? ' (지금까지)' : ''} · ${typeof p.v === 'number' ? (entry.key === 'first_active' ? clock(p.v) : r1(p.v)) : '—'}` : '';
  }
  return '';
}

function onPointer(event) {
  const tip = document.querySelector('#tip');
  if (!tip) return;
  const target = event.target.closest?.('[data-tip]');
  const entry = target && TIP.get(target.dataset.tip);
  if (!entry) { tip.classList.remove('show'); return; }
  const rect = target.getBoundingClientRect();
  const x01 = (event.clientX - rect.left) / Math.max(1, rect.width);
  const text = tipText(entry, x01);
  if (!text) { tip.classList.remove('show'); return; }
  tip.textContent = text;
  tip.classList.add('show');
  const w = tip.offsetWidth, h = tip.offsetHeight;
  const left = Math.min(innerWidth - w - 8, Math.max(8, event.clientX - w / 2));
  const top = event.clientY - h - 14 < 8 ? event.clientY + 18 : event.clientY - h - 14;
  tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

export function start(s) {
  shell = s;
  onUnauthorized(expireSession);
  document.addEventListener('click', onClick);
  document.addEventListener('change', onChange);
  // 쓰던 메모는 실시간 갱신으로 처리 줄을 다시 그려도 남긴다.
  document.addEventListener('input', event => { if (event.target.id === 'memo') S.ui.memo = {id: Number(event.target.dataset.id), text: event.target.value}; });
  document.addEventListener('submit', onSubmit);
  // 펼친 상태 문장은 처리 줄을 다시 그려도 펼친 채로(toggle 은 거품이 없어 잡기 단계에서 받는다).
  document.addEventListener('toggle', event => {
    if (event.target.matches?.('details[data-advice-state]')) foldAdvice(Number(event.target.dataset.adviceState), event.target.open);
    else if (event.target.matches?.('details[data-advice-questions]')) foldAdviceQuestions(Number(event.target.dataset.adviceQuestions), event.target.open);
    else if (event.target.matches?.('details[data-fold]') && event.target.dataset.fold in opened) opened[event.target.dataset.fold] = event.target.open;
  }, true);
  // 공용 시연의 「30분 동안 안 쓰면 처음 상태」: 사람이 누르거나 쓰거나 화면을 옮길 때만 서버에 활동 신호(1분에 한 번까지).
  // 자동 조회·실시간 알림은 활동에서 뺀다(서버도 GET 은 세지 않음). 로그인 전에는 보내지 않는다.
  let lastActivity = 0;
  const activity = () => {
    const now = Date.now();
    if (!S.data || now - lastActivity < 60000) return;
    lastActivity = now;
    api('/api/activity', {}).catch(() => { lastActivity = now - 50000; });   // 실패하면 10초 뒤 다시
  };
  for (const name of ['pointerdown', 'keydown']) document.addEventListener(name, activity, {passive: true});
  window.addEventListener('hashchange', activity);
  document.addEventListener('pointermove', onPointer, {passive: true});
  document.addEventListener('pointerleave', () => document.querySelector('#tip')?.classList.remove('show'));
  window.addEventListener('hashchange', () => { if (S.data) render().catch(err => notify(err.message)); });
  let resizeTimer = 0, lastWidth = document.documentElement.clientWidth;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const w = document.documentElement.clientWidth;
      if (S.data && S.route !== 'dashboard' && Math.abs(w - lastWidth) > 40) { lastWidth = w; render().catch(err => notify(err.message)); }
    }, 250);
  });
  loginScreen().catch(err => {
    root().innerHTML = `<main class="page" id="main"><section class="state-error" role="alert"><h1>연결 확인 필요</h1><p>${e(err.message)}</p><div class="actions"><button type="button" class="primary" data-boot>다시 시도</button></div></section></main>`;
  });
}
