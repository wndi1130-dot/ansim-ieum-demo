// Static GitHub Pages demo adapter for 안심리듬 이음.
// Runs entirely in browser memory from pre-exported JSON snapshots in ./static-data/.
// No external network calls, no real personal data, all actions simulated locally.

const DATA_BASE = new URL('./static-data/', import.meta.url);
const START_UTC = Date.UTC(2026, 0, 1);
const SESSION_KEY = 'ansim-static-authed';
const TIMELINE_HOURS = 90 * 24;
const ABSENCE_HOURS = 30 * 24;
const ABSENCE_LIMIT = 10;
const NOTES_MAX = 20;
const MEMO_MAX = 300;

const CALL_RESULTS = ['응답', '무응답', '거절', '청취 어려움', '기술 실패', '사람 연결 필요'];
const ACTIONS = ['방문 요청 모의', '보호자 연락 모의', '긴급 연계 모의', '추가 확인 계획 모의'];
const RESULTS = ['모의 조치 기록 완료', '후속 확인 계획 기록', '장비 점검 모의 완료'];
const DECISIONS = ['직접 확인 필요', '방문 확인 필요', '추가 관찰 계획', '긴급 연계 확인'];
const CONTACTS = ['안부전화 모의', '직접 확인 모의'];
const OUTCOMES = ['이상 없음 · 원상 복귀', '조치 필요'];
const ABSENCE_REASONS = ['입원', '여행·외출', '명절·가족 방문', '이사', '기타'];
const ABSENCE_SOURCES = ['보호자 연락', '본인 연락', '담당자 확인'];
const ABSENCE_KINDS = new Set(['night_out', 'long_out', 'm_away']);
const STATES = {
  new: '새 카드', review: '확인 중', calling: '안부전화 모의 진행',
  called: '안부전화 결과', judged: '담당자 판단 완료', acted: '모의 조치 완료',
  recorded: '결과 기록 완료', closed: '닫힘', equipment: '장비 점검 중',
  contacted: '연락 완료', noted: '메모 기록', restored: '원상 복귀',
  needs_action: '조치 필요', handled: '모의 조치 기록'
};
const VALUE_ACTIONS = {
  call_result: CALL_RESULTS, judge: DECISIONS, act: ACTIONS,
  record: RESULTS, contact: CONTACTS, resolve: OUTCOMES
};
const HUMAN_MINUTES = {
  claim: 1, call: 1, call_result: 1, judge: 3, act: 3, record: 2,
  close: 1, equipment_check: 3, contact: 1, note: 2, resolve: 1
};
const COLORS = { red: '긴급 확인', yellow: '확인 필요', gray: '장비 점검' };
const HOUSING = { single_space: '원룸', small_home: '작은 집', split_rooms: '방 나뉨', blind_spots: '사각 있음' };
const ROUTINE = {
  early_riser: '일찍 일어남', late_riser: '늦게 일어남', quiet_day: '조용한 낮',
  frequent_visitors: '방문 잦음', frequent_outing: '외출 잦음', night_bathroom: '밤 화장실'
};
const FIRST_CHECK = {
  fall: '낙상 표시 뒤 움직임 재개 여부', fall_still: '낙상 표시 뒤 움직임 재개 여부',
  m_still: '멈춘 뒤 움직임 재개 여부', bath_long: '욕실 체류 뒤 다른 구역 움직임',
  m_bath: '욕실 체류 뒤 다른 구역 움직임', inactive: '평소 활동 시간대 움직임 재개 여부',
  m_quiet: '평소 활동 시간대 움직임 재개 여부', night_out: '현관 문 신호와 귀가 여부',
  long_out: '현관 문 신호와 귀가 여부', m_away: '현관 문 신호와 귀가 여부',
  m_hidden: '마지막 움직임 구역과 현관 문 신호', night_wandering: '밤중 이동 뒤 잠자리 복귀 여부',
  skipped_meal: '평소 식사 시간 부엌 신호', drift: '최근 2주 기상·취침 시각 변화',
  m_rest: '누워 지낸 시간과 낮 활동 변화', offline: '센서 연결과 전원', m_lost: '센서 연결과 전원',
  late_data: '센서 연결과 전원', battery: '배터리 잔량과 교체 일정', stuck_sensor: '같은 값에 멈춘 센서'
};
const QUESTIONS = [
  '지금 바로 연락 필요 여부(예·아니오)',
  '가장 먼저 확인할 것 한 가지',
  '긴급도 점수(0~100)'
];

const pad = n => String(n).padStart(2, '0');
const clone = v => JSON.parse(JSON.stringify(v));

function stampHour(h) {
  const d = new Date(START_UTC + h * 3600000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:00`;
}

function stampMinute(m) {
  const d = new Date(START_UTC + m * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function shortDate(h) {
  const d = new Date(START_UTC + h * 3600000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

function shortTime(h) {
  const d = new Date(START_UTC + h * 3600000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${pad(d.getUTCHours())}:00`;
}

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function validateMemo(value, allowEmpty = false) {
  if (typeof value !== 'string') throw httpError(`메모 1~${MEMO_MAX}자 필요`, 400);
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 && code !== 10) throw httpError('메모에 줄바꿈 말고 제어 문자 안 됨', 400);
  }
  const text = value.trim();
  if (!text) {
    if (allowEmpty) return '';
    throw httpError(`메모 1~${MEMO_MAX}자 필요`, 400);
  }
  if (text.length > MEMO_MAX) throw httpError(`메모 1~${MEMO_MAX}자 필요`, 400);
  return text;
}

let baseStatePromise = null;
let overviewPromise = null;
let fieldPromise = null;
let learningPromise = null;
const housePromises = new Map();

let authed = false;
try { authed = sessionStorage.getItem(SESSION_KEY) === '1'; } catch { authed = false; }

let baseSnapshot = null;
let state = null;
let maxCursor = 998;
let nextCardId = 10000;
let nextAbsenceId = 1;
const extraLedger = new Map();    // hid -> entries[] (preserved across runs)
const customPlans = new Map();    // `${run}:${hid}:${month}` -> plan
const customControls = new Map(); // hid -> controlState
const customAbsences = new Map(); // hid -> active absence periods[]
let clockTimer = null;
const updateListeners = new Set();

export function onStaticUpdate(fn) {
  updateListeners.add(fn);
  return () => updateListeners.delete(fn);
}

function notifyListeners() {
  for (const fn of updateListeners) {
    try { fn(); } catch { /* ignore listener errors */ }
  }
}

async function fetchJson(relPath) {
  const res = await fetch(new URL(relPath, DATA_BASE));
  if (!res.ok) throw httpError(`정적 자료 불러오기 실패 (${res.status})`, res.status);
  return res.json();
}

async function ensureState() {
  if (state) return state;
  if (!baseStatePromise) baseStatePromise = fetchJson('state.json');
  baseSnapshot = await baseStatePromise;
  maxCursor = baseSnapshot.cursor;
  nextCardId = baseSnapshot.cards.reduce((m, c) => Math.max(m, Number(c.id) || 0), 1000) + 1;
  startNewRun(baseSnapshot.cursor, baseSnapshot.run);
  return state;
}

function startNewRun(cursor, runId) {
  state = clone(baseSnapshot);
  state.run = runId;
  state.cursor = cursor;
  state.time = stampHour(Math.max(0, cursor));
  state.received = state.households.length * (cursor + 1);
  state.clock = { running: false, speed: 1, cursor, state: 'paused' };
  // Give each run distinct card IDs so stale tabs or runs never collide.
  state.cards = state.cards.map(c => ({ ...c, id: nextCardId++ }));
  customControls.clear();
  customAbsences.clear();
}

async function ensureHouse(hid) {
  const id = Number(hid);
  if (!Number.isInteger(id) || id < 1 || id > 100) throw httpError('가구 번호 확인 필요', 400);
  if (!housePromises.has(id)) {
    housePromises.set(id, fetchJson(`households/${id}.json`));
  }
  return housePromises.get(id);
}

function absenceAt(hid, h) {
  const list = customAbsences.get(hid) || [];
  return list.find(p => p.start <= h && h < p.end) || null;
}

function visibleCards() {
  return state.cards.filter(c => {
    if (c.archived || c.first_h > state.cursor) return false;
    if (ABSENCE_KINDS.has(c.kind) && absenceAt(c.hid, c.first_h)) return false;
    return true;
  });
}

function computeMetrics(cards) {
  const completed = cards.filter(c => c.state === 'closed').length;
  const reviewed = cards.filter(c => c.review_h !== undefined && c.review_h !== null);
  const byColor = {};
  const byKind = {};
  let humanMinutes = 0;
  let callSuccess = 0;
  for (const c of cards) {
    byColor[c.color] = (byColor[c.color] || 0) + 1;
    byKind[c.title] = (byKind[c.title] || 0) + 1;
    humanMinutes += c.human_minutes || 0;
    if (c.call_result === '응답') callSuccess += 1;
  }
  const avgWait = reviewed.length
    ? Math.round(reviewed.reduce((a, c) => a + (c.review_h - c.first_h) * 60, 0) / reviewed.length * 10) / 10
    : 0;
  const pending = cards.filter(c => c.review_h === undefined || c.review_h === null);
  const pendWait = Math.round(pending.reduce((a, c) => a + Math.max(0, state.cursor - c.first_h) * 60, 0) / Math.max(1, pending.length) * 10) / 10;
  return {
    total: cards.length,
    completed,
    completion_rate: cards.length ? Math.round(completed / cards.length * 1000) / 10 : 0,
    review_rate: cards.length ? Math.round(reviewed.length / cards.length * 1000) / 10 : 0,
    average_wait_minutes: avgWait,
    pending_wait_minutes: pendWait,
    input_failures: state.metrics?.input_failures || 0,
    human_minutes: humanMinutes,
    by_color: byColor,
    by_kind: byKind,
    call_success: callSuccess
  };
}

function absenceViewsFor(hid) {
  const list = [...(customAbsences.get(hid) || [])].sort((a, b) => a.start - b.start);
  const now = state.cursor + 1;
  const out = [];
  for (const p of list) {
    if (p.end <= now) continue;
    const ongoing = p.start <= now;
    const label = `${p.reason} · ${shortDate(p.end - 1)}까지`;
    out.push({
      ...p,
      state: ongoing ? 'ongoing' : 'upcoming',
      badge: ongoing ? `부재 · ${p.reason} · ${shortDate(p.end - 1)}까지` : `부재 예정 · ${p.reason} · ${shortDate(p.start)}부터`,
      label,
      span: `${shortTime(p.start)} ~ ${shortTime(p.end)}`,
      action: ongoing ? 'end' : 'remove'
    });
  }
  return out;
}

function allAbsencesMap() {
  const out = {};
  for (let hid = 1; hid <= state.households.length; hid++) {
    const v = absenceViewsFor(hid);
    if (v.length) out[hid] = v;
  }
  return out;
}

function addLedger(hid, action, reason, actor = '담당자', at = null) {
  const entry = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    run: state.run,
    at: at || stampHour(Math.max(0, state.cursor)),
    actor,
    action,
    reason,
    digest: `static-${state.revision + 1}`
  };
  if (hid != null) {
    const arr = extraLedger.get(hid) || [];
    arr.unshift(entry);
    extraLedger.set(hid, arr.slice(0, 150));
  }
}

function stateLabel(card) {
  return card.state === 'new' && card.reconfirm ? '긴급도 상승 · 다시 확인 필요' : (STATES[card.state] || card.state);
}

function transitionCard(card, action, value) {
  const c = clone(card);
  const st = c.state;
  const confirmed = Boolean(c.human_confirmed);
  if (action === 'claim' && st === 'new') {
    c.state = c.color === 'gray' ? 'equipment' : 'review';
    c.human_confirmed = true;
    delete c.reconfirm;
    c.review_h = state.cursor;
  } else if (action === 'call' && st === 'review' && confirmed) {
    c.state = 'calling';
  } else if (action === 'call_result' && st === 'calling' && CALL_RESULTS.includes(value)) {
    c.state = 'called';
    c.call_result = value;
  } else if (action === 'judge' && st === 'called' && DECISIONS.includes(value) && confirmed) {
    c.state = 'judged';
    c.decision = value;
  } else if (action === 'act' && st === 'judged' && confirmed && ACTIONS.includes(value)) {
    c.state = 'acted';
    c.simulated_action = value;
  } else if (action === 'equipment_check' && st === 'equipment' && confirmed) {
    c.state = 'acted';
    c.simulated_action = '장비 점검 모의';
  } else if (action === 'record' && st === 'acted' && RESULTS.includes(value)) {
    c.state = 'recorded';
    c.result = value;
  } else if (action === 'contact' && st === 'review' && c.color === 'red' && confirmed && CONTACTS.includes(value)) {
    c.state = 'contacted';
    c.contact = value;
  } else if (action === 'note' && (st === 'contacted' || st === 'noted') && confirmed) {
    if ((c.notes || []).length >= NOTES_MAX) throw httpError(`메모는 카드당 ${NOTES_MAX}개까지`, 400);
    const text = validateMemo(value, false);
    c.notes = [...(c.notes || []), text];
    c.state = 'noted';
  } else if (action === 'resolve' && st === 'noted' && confirmed && (c.notes || []).length && OUTCOMES.includes(value)) {
    c.state = value === OUTCOMES[0] ? 'restored' : 'needs_action';
    c.outcome = value;
  } else if (action === 'act' && st === 'needs_action' && confirmed && ACTIONS.includes(value)) {
    c.state = 'handled';
    c.simulated_action = value;
  } else if (action === 'close' && ['recorded', 'restored', 'handled'].includes(st)) {
    c.state = 'closed';
  } else {
    throw httpError('허용되지 않은 상태 전이 · 담당자 확인과 앞 단계 필요', 400);
  }
  c.human_minutes = (c.human_minutes || 0) + (HUMAN_MINUTES[action] || 1);
  c.state_label = stateLabel(c);
  return c;
}

function ledgerReason(card, action, value) {
  if (action === 'note' && card.notes?.length) return card.notes[card.notes.length - 1];
  const allowed = VALUE_ACTIONS[action] || [];
  return allowed.includes(value) ? value : card.reason;
}

function sortCards(cards) {
  const rank = { red: 0, yellow: 1, gray: 2 };
  return [...cards].sort((a, b) => {
    if (rank[a.color] !== rank[b.color]) return rank[a.color] - rank[b.color];
    if ((b.risk || 0) !== (a.risk || 0)) return (b.risk || 0) - (a.risk || 0);
    const ageA = Number(String(state.households[a.hid - 1]?.age_band || '70').slice(0, 2));
    const ageB = Number(String(state.households[b.hid - 1]?.age_band || '70').slice(0, 2));
    if (ageB !== ageA) return ageB - ageA;
    return a.first_h - b.first_h;
  });
}

function stopClock() {
  if (clockTimer) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
  if (state?.clock) {
    state.clock.running = false;
    state.clock.state = 'paused';
    state.clock.cursor = state.cursor;
  }
}

function startClock() {
  stopClock();
  if (state.cursor >= maxCursor) {
    state.cursor = Math.max(672, maxCursor - 12);
    state.time = stampHour(state.cursor);
    state.received = state.households.length * (state.cursor + 1);
  }
  state.clock.running = true;
  state.clock.state = 'playing';
  state.clock.cursor = state.cursor;
  clockTimer = setInterval(() => {
    if (!state || !state.clock.running) { stopClock(); return; }
    const step = Math.max(1, Number(state.clock.speed) || 1);
    const next = Math.min(maxCursor, state.cursor + step);
    state.cursor = next;
    state.time = stampHour(next);
    state.clock.cursor = next;
    state.received = state.households.length * (next + 1);
    state.revision += 1;
    if (next >= maxCursor) stopClock();
    notifyListeners();
  }, 1000);
  return true;
}

function demoSampleSignal() {
  const fallMinute = 12;
  const rest = 59 - fallMinute;
  return {
    minutes: '3'.repeat(fallMinute) + '7' + '0'.repeat(rest),
    falls: '0'.repeat(fallMinute) + '1' + '0'.repeat(rest),
    zones: 'L'.repeat(60),
    fall_minute: fallMinute,
    still: rest
  };
}

function bins15FromMinutes(minutes) {
  const out = [];
  for (let i = 0; i + 15 <= minutes.length; i += 15) {
    let sum = 0, cnt = 0;
    for (let j = i; j < i + 15; j++) {
      const ch = minutes[j];
      if (ch !== '.') { sum += Number(ch); cnt++; }
    }
    out.push(cnt >= 5 ? Math.round(sum / cnt * 100) / 100 : null);
  }
  return out;
}

function sliceDayToCursor(dayObj, hid, dayIdx) {
  const today = Math.floor(state.cursor / 24);
  const out = clone(dayObj);
  if (dayIdx === today) {
    const hoursInDay = (state.cursor % 24) + 1;
    const minLen = hoursInDay * 60;
    out.minutes = out.minutes.slice(0, minLen);
    out.zones = out.zones.slice(0, minLen);
    if (out.channels) {
      for (const k of Object.keys(out.channels)) {
        out.channels[k] = out.channels[k].slice(0, minLen);
      }
    }
    out.bins = out.bins.slice(0, hoursInDay * 4);
  }
  const samples = state.cards.filter(c => c.demo && !c.archived && c.hid === hid && Math.floor(c.first_h / 24) === dayIdx && c.sample);
  for (const c of samples) {
    const lo = (c.first_h % 24) * 60;
    if (lo + 60 > out.minutes.length) continue;
    const s = c.sample;
    out.minutes = out.minutes.slice(0, lo) + s.minutes + out.minutes.slice(lo + 60);
    out.zones = out.zones.slice(0, lo) + s.zones + out.zones.slice(lo + 60);
    if (out.channels?.fall) {
      out.channels.fall = out.channels.fall.slice(0, lo) + s.falls + out.channels.fall.slice(lo + 60);
    }
  }
  if (samples.length) out.bins = bins15FromMinutes(out.minutes);
  return out;
}

function mockAdvice(card, house) {
  const life = house.persona || ROUTINE[house.routine] || '';
  const ev = Object.entries(card.evidence || {}).slice(0, 6).map(([k, v]) => `${k} ${v}`).join(', ');
  const stText = [
    `합성 시연 자료 · 가구 ${pad(card.hid)}`,
    `${house.age_band || '연령대 불명'} 1인 가구 · ${HOUSING[house.housing] || '주거 형태 불명'}${life ? ` · 생활 결 ${life}` : ''}`,
    `확인 카드 ${card.title}(${COLORS[card.color]} · 위험 점수 ${Math.round(card.risk)}/100)`,
    `${shortTime(card.first_h)}부터 ${shortTime(card.last_h)}까지 신호 ${card.signals}묶음`,
    `판단 이유 ${card.reason}`,
    ev ? `근거 ${ev}` : '근거 없음',
    `모르는 것 ${card.unknown}`,
    `처리 단계 ${STATES[card.state] || card.state}`
  ].join(' · ').slice(0, 900);

  const color = card.color, st = card.state, risk = Math.max(0, Math.min(100, Math.round(card.risk)));
  let contact;
  if (st === 'closed') contact = '아니오 · 닫힌 카드';
  else if (color === 'red') contact = (st === 'new' || st === 'review') ? '예 · 긴급 확인 · 사람 확인 전' : '아니오 · 연락 기록 있음 · 메모와 결과 확인';
  else if (color === 'gray') contact = '아니오 · 장비 점검 먼저';
  else contact = '아니오 · 오늘 안 안부전화 모의';

  return {
    card: card.id,
    hid: card.hid,
    source: 'mock',
    label: '모의 의견',
    model: null,
    state: stText,
    questions: QUESTIONS,
    answers: [contact, FIRST_CHECK[card.kind] || '카드 근거 신호 다시 확인', `${risk} · 카드 위험 점수 기준`],
    usage: null,
    fallback: null,
    cached: false
  };
}

function synthesizeRaw(bundle, hid, h) {
  const dayIdx = Math.floor(h / 24);
  const hourInDay = h % 24;
  const d = bundle.days[String(dayIdx)];
  if (!d) return bundle.raw;
  const start = hourInDay * 60;
  const ch = d.minutes[start] ?? '1';
  const ok = ch !== '.';
  const moving = ok && Number(ch) >= 2;
  const seconds = Array.from({ length: 60 }, (_, t) => ({
    t,
    online: ok,
    present: ok && d.zones[start] !== '-',
    moving: moving && t % 2 === 0,
    fall: d.channels?.fall?.[start] === '1'
  }));
  return {
    seconds,
    minute: { ok_s: ok ? 60 : 0, present_s: ok && d.zones[start] !== '-' ? 60 : 0, moving_s: moving ? 30 : 0 },
    events: [{ t: 0, kind: 'synthetic', note: `합성 시간 줄 ${h}` }],
    hour: h
  };
}

export async function exportLedgerJson(hid) {
  await ensureState();
  const id = Number(hid) || 1;
  const bundle = await ensureHouse(id);
  const entries = [...(extraLedger.get(id) || []), ...(bundle.detail.ledger || [])];
  const payload = { household: bundle.detail.household.name, entries };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `household-${pad(id)}-ledger.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportLearningJson() {
  if (!learningPromise) learningPromise = fetchJson('learning.json');
  const data = await learningPromise;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'learning_progress.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function staticRequest(pathWithQuery, data) {
  const url = new URL(pathWithQuery, 'http://localhost');
  const path = url.pathname;
  const q = url.searchParams;

  if (path === '/api/session') {
    return { authenticated: authed, password_required: false, static_demo: true };
  }
  if (path === '/api/login') {
    authed = true;
    try { sessionStorage.setItem(SESSION_KEY, '1'); } catch { /* ignore */ }
    await ensureState();
    return { ok: true };
  }
  if (path === '/api/logout') {
    stopClock();
    authed = false;
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
    return { ok: true };
  }
  if (path === '/api/activity') {
    return { ok: true };
  }

  await ensureState();

  if (path === '/api/state') {
    const cards = visibleCards();
    return {
      ...state,
      cards,
      metrics: computeMetrics(cards),
      absences: allAbsencesMap()
    };
  }
  if (path === '/api/overview') {
    if (!overviewPromise) overviewPromise = fetchJson('overview.json');
    const ov = await overviewPromise;
    const today = Math.floor(state.cursor / 24);
    if (state.cursor === maxCursor) return ov;
    const binsKeep = ((state.cursor % 24) + 1) * 4;
    const households = ov.households.map(h => ({
      ...h,
      bins: h.bins.slice(0, binsKeep),
      dev: h.dev.slice(0, binsKeep)
    }));
    return { ...ov, cursor: state.cursor, day: today, households };
  }
  if (path === '/api/field') {
    if (!fieldPromise) fieldPromise = fetchJson('field.json');
    return fieldPromise;
  }
  if (path === '/api/learning') {
    if (!learningPromise) learningPromise = fetchJson('learning.json');
    return learningPromise;
  }
  if (path === '/api/household') {
    const hid = Number(q.get('id') || 1);
    const bundle = await ensureHouse(hid);
    const d = clone(bundle.detail);
    const cursor = state.cursor;
    const today = Math.floor(cursor / 24);
    d.rows = d.rows.filter(r => r.h <= cursor);
    d.latest = d.rows.length ? d.rows[d.rows.length - 1] : null;
    d.grid = (d.grid || []).filter(g => g.day <= today).map(g => g.day === today ? { ...g, values: g.values.slice(0, (cursor % 24) + 1) } : g);
    d.acto = (d.acto || []).filter(a => a.day <= today).map(a => a.day === today ? { ...a, bins: a.bins.slice(0, ((cursor % 24) + 1) * 4) } : a);
    d.trend = (d.trend || []).filter(t => t.day <= today);
    d.cards = visibleCards().filter(c => c.hid === hid);
    const extra = extraLedger.get(hid) || [];
    d.ledger = [...extra, ...(d.ledger || [])].slice(0, 150);
    d.cursor = cursor;
    d.absences = absenceViewsFor(hid);
    return d;
  }
  if (path === '/api/day') {
    const hid = Number(q.get('id') || 1);
    const today = Math.floor(state.cursor / 24);
    let day = Number(q.get('day'));
    if (!Number.isInteger(day) || day < 0) day = today;
    if (day > today) throw httpError('아직 재생하지 않은 날', 400);
    const bundle = await ensureHouse(hid);
    const baseDay = bundle.days[String(day)];
    if (!baseDay) throw httpError('해당 날짜 자료 없음', 400);
    const sliced = sliceDayToCursor(baseDay, hid, day);
    const cards = visibleCards().filter(c => c.hid === hid && Math.floor(c.first_h / 24) <= day && day <= Math.floor(c.last_h / 24));
    return {
      hid,
      household: state.households[hid - 1],
      cursor: state.cursor,
      today,
      ...sliced,
      cards
    };
  }
  if (path === '/api/report') {
    const hid = Number(q.get('id') || 1);
    const month = q.get('month') || '2026-01';
    const bundle = await ensureHouse(hid);
    const rep = clone(bundle.reports[month] || bundle.reports['2026-01']);
    const saved = customPlans.get(`${state.run}:${hid}:${month}`);
    if (saved) rep.plan = clone(saved);
    rep.run = state.run;
    if (state.cursor < maxCursor) {
      const curIso = stampHour(state.cursor);
      const curMonth = curIso.slice(0, 7);
      const curDay = Number(curIso.slice(8, 10));
      if (month > curMonth) {
        rep.days = [];
        rep.hours = 0;
        rep.unknown_hours = 0;
        rep.cards = 0;
        rep.card_marks = [];
      } else if (month === curMonth) {
        rep.days = rep.days.filter(x => x.day <= curDay);
        rep.card_marks = rep.card_marks.filter(x => x.day <= curDay);
        rep.hours = rep.days.reduce((a, x) => a + x.hours, 0);
        rep.unknown_hours = rep.days.reduce((a, x) => a + x.unknown, 0);
      }
    }
    return rep;
  }
  if (path === '/api/control/config') {
    const hid = Number((data && data.hid) || q.get('hid') || 1);
    const bundle = await ensureHouse(hid);
    const current = customControls.get(hid) || clone(bundle.control);
    if (data === undefined) return clone(current);

    const updated = clone(current);
    updated.before_preview = clone(current.preview);
    const beforeSnapshot = { global: clone(current.config.global), devices: clone(current.config.devices) };
    for (const ch of data.changes || []) {
      if (ch.target === 'global') updated.config.global[ch.field] = ch.value;
      else if (updated.config.devices[ch.target]) updated.config.devices[ch.target][ch.field] = ch.value;
    }
    for (const f of updated.fields) {
      f.value = f.target === 'global' ? updated.config.global[f.field] : updated.config.devices[f.target]?.[f.field];
    }
    const baseSpec = updated.fields.find(f => f.target === 'global' && f.base);
    if (baseSpec && baseSpec.value) {
      updated.sensitivity = Math.round((baseSpec.base / baseSpec.value) * 100) / 100;
    }
    updated.version = (updated.version || 1) + 1;
    const scale = updated.sensitivity || 1;
    const baseTotal = current.preview.count || 0;
    const adjusted = Math.max(0, Math.round(baseTotal * Math.min(2, Math.max(0.25, scale))));
    updated.preview = {
      ...updated.preview,
      count: adjusted,
      by_color: {
        red: updated.preview.by_color?.red || 0,
        yellow: Math.max(0, adjusted - (updated.preview.by_color?.red || 0) - (updated.preview.by_color?.gray || 0)),
        gray: updated.preview.by_color?.gray || 0
      }
    };
    const prevDigest = updated.history?.changes?.[0]?.digest || 'genesis';
    updated.history = updated.history || { valid: true, changes: [] };
    updated.history.changes.unshift({
      version: updated.version,
      actor: String(data.actor || '담당자').slice(0, 80),
      at: new Date().toISOString().slice(0, 19),
      note: validateMemo(data.note || '설정 조정', false),
      before: beforeSnapshot,
      after: { global: clone(updated.config.global), devices: clone(updated.config.devices) },
      previous: prevDigest,
      digest: `static-cfg-v${updated.version}`
    });
    customControls.set(hid, updated);
    return clone(updated);
  }
  if (path === '/api/control/changes') {
    const hid = Number(q.get('hid') || 1);
    const bundle = await ensureHouse(hid);
    const current = customControls.get(hid) || bundle.control;
    return clone(current.history);
  }
  if (path === '/api/technical') {
    const hid = Number(q.get('hid') || 1);
    const hParam = q.get('h');
    const bundle = await ensureHouse(hid);
    const ctrl = customControls.get(hid) || bundle.control;
    let tech;
    if (hParam !== null && bundle.technical_by_hour?.[String(hParam)]) {
      tech = clone(bundle.technical_by_hour[String(hParam)]);
    } else if (hParam !== null && Number(hParam) !== bundle.technical.hour.h) {
      const hNum = Math.max(0, Math.min(state.cursor, Number(hParam) || 0));
      tech = clone(bundle.technical);
      const dayIdx = Math.floor(hNum / 24);
      const d = bundle.days[String(dayIdx)];
      if (d) {
        const start = (hNum % 24) * 60;
        const hourMin = d.minutes.slice(start, start + 60);
        const known = [...hourMin].filter(c => c !== '.');
        tech.hour = {
          h: hNum,
          known_minutes: known.length,
          activity: known.length ? known.reduce((a, c) => a + Number(c), 0) * 100 / (9 * known.length) : null,
          minutes: hourMin
        };
      }
    } else {
      tech = clone(bundle.technical);
    }
    const period = absenceAt(hid, tech.hour.h);
    if (period) {
      const label = `${period.reason} · ${shortDate(period.end - 1)}까지`;
      tech.absence = { ...period, label };
      const heldMsg = `부재 등록으로 보류 · ${label}`;
      for (const f of tech.findings || []) {
        if (ABSENCE_KINDS.has(f.kind)) f.held = heldMsg;
      }
      for (const m of tech.models || []) {
        if (ABSENCE_KINDS.has(m.kind)) { m.held = heldMsg; m.card = false; }
      }
    }
    tech.config_version = ctrl.version || tech.config_version;
    tech.sensitivity = ctrl.sensitivity || tech.sensitivity;
    tech.devices = ctrl.config?.devices || tech.devices;
    return tech;
  }
  if (path === '/api/raw') {
    const hid = Number(q.get('id') || 1);
    const h = Number(q.get('h') ?? state.cursor);
    if (h < 0 || h > state.cursor) throw httpError('수신된 합성 시각만 확인 가능', 400);
    const bundle = await ensureHouse(hid);
    return h === maxCursor ? bundle.raw : synthesizeRaw(bundle, hid, h);
  }
  if (path === '/api/advice') {
    const cardId = Number(q.get('id') || 0);
    const card = visibleCards().find(c => c.id === cardId);
    if (!card) throw httpError('카드 번호 확인 필요', 400);
    const house = state.households[card.hid - 1];
    return mockAdvice(card, house);
  }
  if (path === '/api/action') {
    const idx = state.cards.findIndex(c => c.id === Number(data.id) && !c.archived);
    if (idx < 0) throw httpError('현재 회차의 카드 아님', 400);
    const old = state.cards[idx];
    const updated = transitionCard(old, data.action, data.value);
    state.cards[idx] = updated;
    addLedger(updated.hid, `${stateLabel(old)} → ${STATES[updated.state]}`, ledgerReason(updated, data.action, data.value), '담당자');
    state.revision += 1;
    return updated;
  }
  if (path === '/api/bulk') {
    const ids = Array.isArray(data.ids) ? data.ids : [];
    if (!ids.length || new Set(ids).size !== ids.length) throw httpError('카드 선택 확인 필요', 400);
    for (const id of ids) {
      const card = state.cards.find(c => c.id === id && !c.archived);
      if (!card || card.color !== 'yellow' || card.state !== 'new') {
        throw httpError('새 노랑 카드만 일괄 허가 가능', 400);
      }
    }
    for (const id of ids) {
      const idx = state.cards.findIndex(c => c.id === id);
      let c = transitionCard(state.cards[idx], 'claim');
      addLedger(c.hid, `${stateLabel(state.cards[idx])} → ${STATES[c.state]}`, c.reason, '담당자');
      c = transitionCard(c, 'call');
      addLedger(c.hid, `${STATES.review} → ${STATES.calling}`, c.reason, '담당자');
      state.cards[idx] = c;
    }
    state.revision += 1;
    return { approved: ids.length };
  }
  if (path === '/api/plan') {
    if (data.run !== undefined && Number(data.run) !== state.run) {
      throw httpError('회차 바뀜 · 다른 사람의 시각 이동 · 새 회차 계획 다시 확인 필요', 409);
    }
    const hid = Number(data.hid);
    const month = String(data.month || '2026-01');
    const bundle = await ensureHouse(hid);
    const rep = bundle.reports[month];
    if (data.plan?.approved && (!rep || !rep.hours)) {
      throw httpError('수신 자료 없는 달의 계획 승인 불가', 400);
    }
    customPlans.set(`${state.run}:${hid}:${month}`, clone(data.plan));
    addLedger(hid, data.plan.approved ? '돌봄 계획 승인' : '돌봄 계획 수정', `${month} · 방문 ${data.plan.visits}회 제안 · ${data.plan.meal}`, '담당자');
    state.revision += 1;
    return data.plan;
  }
  if (path === '/api/absence') {
    if (data.run !== undefined && Number(data.run) !== state.run) {
      throw httpError('회차 바뀜 · 다른 사람의 시각 이동 · 다시 확인 필요', 409);
    }
    const hid = Number(data.hid);
    if (!Number.isInteger(hid) || hid < 1 || hid > state.households.length) throw httpError('가구 번호 확인 필요', 400);
    const now = state.cursor + 1;
    const list = [...(customAbsences.get(hid) || [])];
    if (data.action === 'add') {
      const start = Number(data.start), end = Number(data.end);
      if (!Number.isInteger(start) || !Number.isInteger(end)) throw httpError('부재 시작·끝 시각 확인 필요', 400);
      if (start < 0 || start >= TIMELINE_HOURS || end <= 0 || end > TIMELINE_HOURS) throw httpError('부재 기간은 합성 90일(1/1~3/31) 안에서', 400);
      if (end <= start) throw httpError('부재 끝은 시작보다 뒤여야 함', 400);
      if (end - start > ABSENCE_HOURS) throw httpError(`부재 기간은 한 번에 ${ABSENCE_HOURS / 24}일까지`, 400);
      if (end <= now) throw httpError(`이미 지난 기간 · 끝은 지금(${shortTime(now)})보다 뒤여야 함`, 400);
      if (!ABSENCE_REASONS.includes(data.reason)) throw httpError('부재 이유는 목록에서 선택', 400);
      if (!ABSENCE_SOURCES.includes(data.source)) throw httpError('들은 곳은 목록에서 선택', 400);
      if (list.length >= ABSENCE_LIMIT) throw httpError(`부재 기간은 한 가구 ${ABSENCE_LIMIT}개까지`, 400);
      if (list.some(p => p.start < end && start < p.end)) throw httpError('이미 등록한 부재 기간과 겹침', 400);
      const memo = validateMemo(data.memo ?? '', true);
      const period = { id: nextAbsenceId++, start, end, reason: data.reason, source: data.source };
      if (memo) period.memo = memo;
      list.push(period);
      customAbsences.set(hid, list.sort((a, b) => a.start - b.start));
      addLedger(hid, '부재 기간 등록', `${period.reason} · ${shortTime(start)} ~ ${shortTime(end)}`, '담당자');
    } else if (data.action === 'end') {
      const idx = list.findIndex(x => x.id === Number(data.id));
      if (idx < 0) throw httpError('그 부재 기간 없음 · 화면을 새로 보고 다시', 400);
      const p = list[idx];
      if (now < p.start) throw httpError('아직 시작 전 기간 · 일찍 끝냄 대신 지움', 400);
      if (p.end <= now) throw httpError('이미 끝난 기간', 400);
      if (p.start === now) list.splice(idx, 1);
      else list[idx] = { ...p, end: now };
      customAbsences.set(hid, list);
      addLedger(hid, '부재 일찍 끝냄', `${p.reason} · ${shortTime(p.start)} ~ ${shortTime(now)}`, '담당자');
    } else if (data.action === 'remove') {
      const idx = list.findIndex(x => x.id === Number(data.id));
      if (idx < 0) throw httpError('그 부재 기간 없음 · 화면을 새로 보고 다시', 400);
      const p = list[idx];
      if (p.start <= now) throw httpError('이미 시작한 기간은 지울 수 없음 · 일찍 끝냄만 가능', 400);
      list.splice(idx, 1);
      customAbsences.set(hid, list);
      addLedger(hid, '부재 지움 · 시작 전', `${p.reason} · ${shortTime(p.start)} ~ ${shortTime(p.end)}`, '담당자');
    } else {
      throw httpError('부재 동작 확인 필요', 400);
    }
    state.revision += 1;
    return absenceViewsFor(hid);
  }
  if (path === '/api/demo') {
    if (data.action === 'emergency') {
      if (state.cursor < 672) throw httpError('긴급 샘플은 운영 28일째부터 가능', 400);
      stopClock();
      const openDemo = visibleCards().some(c => c.demo && c.state !== 'closed');
      if (openDemo) throw httpError('진행 중 긴급 샘플 있음 · 처리나 되돌리기 뒤 다시 시작', 400);
      const openHids = new Set(visibleCards().filter(c => c.state !== 'closed').map(c => c.hid));
      const order = [...state.households].sort((a, b) => Number(b.age_band.slice(0, 2)) - Number(a.age_band.slice(0, 2)) || a.hid - b.hid);
      const picked = order.find(h => !openHids.has(h.hid)) || order[0];
      const hid = picked.hid;
      const sample = demoSampleSignal();
      const clockText = `${pad(state.cursor % 24)}:${pad(sample.fall_minute)}`;
      const atMin = (state.cursor + 1) * 60;
      const card = {
        id: nextCardId++,
        hid,
        name: `가구 ${pad(hid)}`,
        kind: 'fall_still',
        color: 'red',
        risk: 100,
        title: '낙상 신호 뒤 움직임 없음',
        state: 'new',
        state_label: '새 카드',
        human_confirmed: false,
        first_h: state.cursor,
        last_h: state.cursor,
        raw_count: 3600,
        signals: 1,
        reason: `레이더 낙상 감지 ${clockText} · 뒤 움직임 없음 ${sample.still}분 · 시연 샘플`,
        evidence: {
          '낙상 감지': clockText,
          '뒤 움직임 없음': `${sample.still}분`,
          '신호': '시연 샘플 · 합성',
          '판정 기준': '낙상 뒤 10분 이상 움직임 없음'
        },
        unknown: '사람 확인 전 낙상·도움 필요 여부 확정 불가',
        baseline: { days: 28, mean: 18, low: 6, high: 36 },
        spark: { day: Math.floor(state.cursor / 24), low: Array(24).fill(6), high: Array(24).fill(36), mean: Array(24).fill(18), values: Array(24).fill(20) },
        demo: true,
        source: 'demo',
        sample,
        sms: [{
          level: 'first',
          to: '1차 담당자',
          number: '010-****-1001',
          at: atMin,
          text: `[안심리듬 이음 · 시연] 가구 ${pad(hid)} 긴급 · 낙상 신호 뒤 움직임 없음 · ${shortTime(state.cursor)} · 확인 필요`
        }]
      };
      state.cards.unshift(card);
      state.cards = sortCards(state.cards);
      addLedger(hid, '카드 생성', card.reason);
      addLedger(hid, '문자 알림 모의 · 1차 담당자', `${card.sms[0].text} · 실제 발송 없음`, '알림 모의', stampMinute(atMin));
      state.revision += 1;
      return { card, clock: state.clock };
    }
    if (data.action === 'reset') {
      const active = state.cards.filter(c => c.demo && !c.archived);
      if (!active.length) throw httpError('되돌릴 시연 샘플 없음', 400);
      for (const c of active) {
        c.archived = true;
        addLedger(c.hid, '시연 샘플 되돌리기', `${c.title} · ${STATES[c.state] || c.state}에서 되돌림 · 원장 보존`);
      }
      state.revision += 1;
      return { reset: active.length };
    }
    throw httpError('시연 도구 명령 확인 필요', 400);
  }
  if (path === '/api/clock') {
    const act = data.action;
    if (act === 'play') {
      startClock();
      return state.clock;
    }
    if (act === 'pause') {
      stopClock();
      return state.clock;
    }
    if (act === 'speed') {
      state.clock.speed = Number(data.speed) || 1;
      return state.clock;
    }
    if (act === 'seek') {
      stopClock();
      const reqDay = Math.max(1, Math.min(90, Number(data.day) || 1));
      const maxDay = Math.floor(maxCursor / 24) + 1;
      const clampedDay = Math.min(reqDay, maxDay);
      const target = Math.min(maxCursor, (clampedDay - 1) * 24 + 14);
      startNewRun(target, state.run + 1);
      state.revision += 1;
      return state.clock;
    }
    if (act === 'reset') {
      stopClock();
      startNewRun(maxCursor, state.run + 1);
      state.revision += 1;
      return state.clock;
    }
    throw httpError('시계 명령 확인 필요', 400);
  }

  throw httpError(`경로 없음: ${path}`, 404);
}
