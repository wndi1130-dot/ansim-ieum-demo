// 서버 요청과 화면 공용 도구(웹판·모바일판). 외부 주소를 부르지 않는다.
import {staticRequest, onStaticUpdate, exportLedgerJson, exportLearningJson} from './static-demo.js';

export const isStaticDemo = () => {
  if (typeof document === 'undefined') return false;
  const meta = document.querySelector('meta[name="ansim-mode"]');
  return meta ? meta.content === 'static' : location.hostname.endsWith('.github.io');
};
export {onStaticUpdate, exportLedgerJson, exportLearningJson};

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// 모든 요청의 기한. 넘으면 요청을 취소하고 「응답 지연 · 다시 시도」로 알린다.
export const REQUEST_TIMEOUT = 30000;

export class ApiError extends Error {
  constructor(message, status = 0, kind = '') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.kind = kind;
  }
}

// 401 은 세션 만료다. 연결 성공으로 표시하지 않고 화면 쪽에 알려 로그인 화면으로 돌린다.
let unauthorizedHandler = null;
export function onUnauthorized(handler) { unauthorizedHandler = handler; }
function unauthorized(payload) {
  connection(false);
  const error = new ApiError(payload?.error || '담당자 데모 시작 필요', 401, 'unauthorized');
  try { if (typeof window !== 'undefined') window.dispatchEvent(new Event('ansim-unauthorized')); } catch { /* 화면 밖 시험 */ }
  try { unauthorizedHandler?.(error); } catch { /* 화면 정리 실패가 원래 오류를 가리지 않게 */ }
  return error;
}

// 시연 서버가 잠깐 끊기거나 다시 켜지는 사이에도 화면이 멈추지 않게, 조회는 세 번까지 다시 묻는다.
// 늦은 응답은 기다리지 않고 취소한다(다시 묻지 않음).
export async function api(path, data, {retries = data === undefined ? 3 : 0, timeout = REQUEST_TIMEOUT} = {}) {
  if (isStaticDemo()) {
    try {
      const value = await staticRequest(path, data);
      connection(true);
      return value;
    } catch (err) {
      if (err?.status === 401) throw unauthorized(err);
      throw new ApiError(err?.message || '요청 처리 실패', err?.status || 400, 'static');
    }
  }
  // 처리 요청(POST)이 기한에 끊겨도 서버는 이미 처리했을 수 있다. 다시 누르면 두 번 처리될 수 있으니 먼저 확인하게 한다.
  const lateError = () => new ApiError(data === undefined ? '응답 지연 · 다시 시도' : '응답 지연 · 처리 여부 화면 새로 고침 뒤 확인', 0, 'timeout');
  let response, timer = null, late = false;
  // 기한은 머리글이 아니라 본문을 다 읽을 때까지 잰다(머리글 뒤 본문이 멈춰도 단추·로딩이 풀린다).
  try {
    for (let attempt = 0; ; attempt++) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      late = false;
      timer = timeout > 0 ? setTimeout(() => { late = true; controller?.abort(); }, timeout) : null;
      try {
        response = await fetch(path, {
          ...(data === undefined ? {} : {
            method: 'POST', headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ansim-demo'}, body: JSON.stringify(data)
          }),
          ...(controller ? {signal: controller.signal} : {})
        });
        break;
      } catch {
        if (timer) { clearTimeout(timer); timer = null; }
        if (late) throw lateError();
        connection(false);
        if (attempt >= retries) throw new ApiError('시연 서버 연결 끊김 · 서버 재시작 후 자동 재연결', 0, 'network');
        await wait(500 * 2 ** attempt);
      }
    }
    if (response.status === 401) {
      let value = null;
      try { value = await response.json(); } catch { /* 본문이 깨지거나 늦어도 로그인으로 */ }
      throw unauthorized(value);
    }
    let value;
    try {
      value = await response.json();
    } catch {
      if (late) throw lateError();
      connection(true);
      throw new ApiError('받은 자료 읽기 실패 · 잠시 후 재시도 필요', response.status, 'json');
    }
    connection(true);
    if (!response.ok) throw new ApiError(value?.error || '요청 처리 실패', response.status, response.status === 429 ? 'rate' : 'http');
    return value;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// 연결 상태 표시(위쪽 막대의 작은 점). 화면마다 [data-conn] 요소가 있으면 갱신한다.
export function connection(ok) {
  if (connection.ok === ok) return;
  connection.ok = ok;
  document.querySelectorAll('[data-conn]').forEach(el => { el.dataset.conn = ok ? 'ok' : 'lost'; el.title = ok ? '시연 서버 연결됨' : '다시 연결하는 중'; });
}

// 7일 위험도 모델의 판정 상태는 서버가 준 값만 쓴다(화면에서 만들지 않음).
// 한 번만 물어보고, 실패하면 상태 없이 중립 표시로 둔다.
let forecastState = null;
export const forecastStatus = () => forecastState || '';
export async function loadForecastStatus(hid) {
  if (forecastState !== null) return forecastState;
  const detail = await api(`/api/household?id=${Number(hid) || 1}`);
  forecastState = detail?.risk?.status || '';
  return forecastState;
}
// 성공색을 쓰는 판정 상태는 정해진 값과 글자까지 같을 때만이다.
// 「통과」가 들어 있는지로 고르면 「미통과」·「통과 못 함」도 성공색이 되므로 포함 검사는 쓰지 않는다.
const PASS_STATUS = new Set(['통과', '시험 통과', '정식']);
export const isPassStatus = status => PASS_STATUS.has(String(status ?? '').trim());
// 모델 출처 칸: 정해진 통과 상태일 때만 성공색, 그 밖의 시험 상태는 중립색.
export function modelChip(card) {
  if (!card || card.source !== 'model') return '';
  const status = forecastStatus();
  // 상태를 아직 못 받았으면(조회 실패 포함) 통과한 모델로 읽히지 않게 보수적으로 적는다.
  if (!status) return '<span class="src trial">리듬 모델 · 시험 상태 확인 필요 · 참고용</span>';
  const pass = isPassStatus(status);
  return `<span class="src ${pass ? 'pass' : 'trial'}">리듬 모델 · ${escape(status)}</span>`;
}

export const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
export const fmt = value => Number(value || 0).toLocaleString('ko-KR');
export const pad = n => String(n).padStart(2, '0');
const WEEK = '일월화수목금토';
export const dateOf = hour => new Date(Date.UTC(2026, 0, 1, Math.max(0, hour)));
export const weekday = day => WEEK[dateOf(day * 24).getUTCDay()];
export const isWeekend = day => [0, 6].includes(dateOf(day * 24).getUTCDay());
export const timeLabel = hour => { const d = dateOf(hour); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${pad(d.getUTCHours())}:00`; };
export const longTime = hour => { const d = dateOf(hour); return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${WEEK[d.getUTCDay()]}) ${pad(d.getUTCHours())}:00`; };
// 시연 시계의 '지금': cursor 시간 줄(예: 14시 줄 = 14:00~15:00)까지 받았으면 지금은 그 줄이 끝난 15:00 이다.
// 시계 · 그림의 '지금' 선 · 한눈에 기준 시각이 모두 이 값을 쓴다.
export const nowTime = cursor => longTime(cursor + 1);
export const shortNow = cursor => timeLabel(cursor + 1);
// 문자 알림 모의 시각: 시연 시계 분(2026-01-01 00:00부터 센 분) → 2/11 15:15
export const minuteLabel = minute => { const d = new Date(Date.UTC(2026, 0, 1) + minute * 60000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
export const dayLabel = day => { const d = dateOf(day * 24); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
export const dayLong = day => { const d = dateOf(day * 24); return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${WEEK[d.getUTCDay()]})`; };
export const monthLabel = month => { const [y, m] = String(month).split('-'); return `${y}년 ${Number(m)}월`; };
export const clock = minute => (minute === null || minute === undefined ? '—' : `${pad(Math.floor(minute / 60) % 24)}:${pad(Math.round(minute % 60))}`);
export const duration = minutes => {
  if (minutes === null || minutes === undefined) return '—';
  const m = Math.round(minutes);
  if (m > 1440) { const h = Math.round(m / 60); return `${Math.floor(h / 24)}일${h % 24 ? ` ${h % 24}시간` : ''}`; }
  return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}`;
};
// 판단 근거 글의 큰 분 값(예: '재실 없음 3263분')을 읽기 쉬운 길이(2일 6시간)로 바꾼다. 90분 미만은 그대로 둔다.
export const readable = text => String(text ?? '').replace(/(\d+(?:\.\d+)?)분/g, (all, n) => (Number(n) >= 90 ? duration(Number(n)) : all));

// 색만으로 뜻을 전하지 않도록 색 · 이름 · 모양(세모 · 동그라미 · 네모)을 함께 쓴다.
export const COLORS = {red: '긴급 확인', yellow: '확인 필요', gray: '장비 점검'};
export const ZONES = {B: '침실', L: '거실', K: '부엌', T: '욕실', E: '현관', '-': '집 밖', '.': '관측 불명'};
export const ROUTINE = {early_riser: '일찍 일어남', late_riser: '늦게 일어남', quiet_day: '조용한 낮', frequent_visitors: '방문 잦음', frequent_outing: '외출 잦음', night_bathroom: '밤 화장실'};
export const HOUSING = {single_space: '원룸', small_home: '작은 집', split_rooms: '방 나뉨', blind_spots: '사각 있음'};
const SHAPES = {
  red: '<path d="M6 1.2 11.2 10.4H.8Z"/>',
  yellow: '<circle cx="6" cy="6" r="4.8"/>',
  gray: '<rect x="1.4" y="1.4" width="9.2" height="9.2" rx="1.2"/>',
  check: '<path d="M2.2 6.4 4.9 9 9.8 3.4"/>',
  play: '<path d="M3 1.6v8.8L10.4 6Z"/>',
  pause: '<path d="M2.6 1.6h2.4v8.8H2.6zM7 1.6h2.4v8.8H7z"/>',
  back: '<path d="M7.6 2.2 3.8 6l3.8 3.8"/>',
  next: '<path d="M4.4 2.2 8.2 6 4.4 9.8"/>',
  reset: '<path d="M2.4 6a3.6 3.6 0 1 0 1.1-2.6M2.4 1.8v2.2h2.2"/>',
  phone: '<path d="M2.4 1.3c.4-.3 1-.2 1.3.2l1.2 1.7c.3.4.2.9-.1 1.2l-.7.7a6.4 6.4 0 0 0 2.8 2.8l.7-.7c.3-.3.8-.4 1.2-.1l1.7 1.2c.4.3.5.9.2 1.3l-.6.8c-.5.6-1.3.9-2 .7A9.2 9.2 0 0 1 .9 3.9c-.2-.7.1-1.5.7-2Z"/>',
  sms: '<path d="M1.6 2.6h8.8v6.8H1.6zM1.8 2.9 6 6.4l4.2-3.5"/>',
  clock: '<path d="M6 1.4a4.6 4.6 0 1 0 0 9.2 4.6 4.6 0 0 0 0-9.2ZM6 3.4V6l1.8 1.2"/>'
};
const STROKES = new Set(['check', 'back', 'next', 'reset', 'sms', 'clock']);
export const icon = name => `<svg class="ico${STROKES.has(name) ? ' stroke' : ''}" viewBox="0 0 12 12" aria-hidden="true" focusable="false">${SHAPES[name] || ''}</svg>`;

// 주 메뉴 그림(웹판 왼쪽 줄 · 모바일판 아래 줄 공용)
const NAV = {
  dashboard: '<path d="M3 12.5h4l1.5 2.5h3l1.5-2.5h4"/><path d="M3 12.5 5.3 5.6A1.6 1.6 0 0 1 6.8 4.5h6.4a1.6 1.6 0 0 1 1.5 1.1L17 12.5v3.4a1.6 1.6 0 0 1-1.6 1.6H4.6A1.6 1.6 0 0 1 3 15.9Z"/>',
  overview: '<path d="M3 5h14M3 10h14M3 15h14"/><path d="M7 3.5v3M12 8.5v3M9 13.5v3"/>',
  household: '<path d="M3.5 9.4 10 4l6.5 5.4V16a1 1 0 0 1-1 1H12v-4.5H8V17H4.5a1 1 0 0 1-1-1Z"/>',
  report: '<path d="M5.5 3h6l3.5 3.5V16a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M11.5 3v3.5H15M7.5 11h5M7.5 14h3.5"/>',
  metrics: '<path d="M4 16.5V10M8.5 16.5V5.5M13 16.5v-6M17 16.5V8"/>',
  lab: '<path d="M3 6h14M3 14h14M7 3v6M13 11v6"/>',
  field: '<path d="M3 16.5h14M5 16.5V9l5-4 5 4v7.5M8 16.5v-4h4v4"/>',
  logout: '<path d="M8 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3M12 6.5 15.5 10 12 13.5M15.5 10H8"/>'
};
export const navIcon = name => `<svg class="ri" viewBox="0 0 20 20" aria-hidden="true" focusable="false">${NAV[name]}</svg>`;
// 주 메뉴 항목: [그림 이름, 글, 누르면 갈 곳 속성]. 현장 시험은 웹판 메뉴에만 둔다(모바일은 아래 목록에서).
export const navItems = (hid, {field = false} = {}) => [['dashboard', '오늘', 'data-nav="dashboard"'], ['overview', '한눈에', 'data-nav="overview"'], ['household', '가구', `data-household="${hid}"`], ['report', '리포트', `data-report="${hid}"`], ['metrics', '지표', 'data-nav="metrics"'], ['lab', '기술 시연', `data-nav="lab/${hid}"`], ...(field ? [['field', '현장 시험', 'data-nav="field"']] : [])];
export const flag = color => `<span class="flag ${color}">${icon(color)}${COLORS[color]}</span>`;

export function notify(message) {
  const el = document.querySelector('#notice');
  if (!el || !message) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { el.classList.remove('show'); }, 4200);
}

// 숫자가 바뀔 때 이전 값에서 새 값으로 부드럽게 센다(움직임 줄이기 설정이면 바로 바꾼다).
export function tween(el, to, format = fmt) {
  const from = Number(el.dataset.value ?? to);
  el.dataset.value = to;
  if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = format(to); return; }
  const start = performance.now(), span = 520;
  cancelAnimationFrame(Number(el.dataset.raf || 0));
  const step = now => {
    const t = Math.min(1, (now - start) / span), k = 1 - (1 - t) ** 3;
    el.textContent = format(Math.round(from + (to - from) * k));
    if (t < 1) el.dataset.raf = requestAnimationFrame(step);
  };
  el.dataset.raf = requestAnimationFrame(step);
}

// 화면 전환: 브라우저가 지원하면 View Transitions 로 앞뒤 화면을 이어 준다.
export function transition(update) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve(update());
  return document.startViewTransition(update).updateCallbackDone;
}

// 접힘 세모(details.disc)의 펼친 상태 한 곳. 화면을 다시 그려도(카드 처리·실시간 갱신) 펼친 채로 남는다.
// details 에 data-fold="칸 이름"을 달면 core.js 의 toggle 리스너가 여기에 적는다. 새 칸은 여기 먼저 적어야 기억된다.
// gaps 아직 안 이어진 것 · intro 처음 안내 · shared 공용 시연 · sms 알림의 문자 모의 · qsms 처리 줄의 문자 모의 · next 길잡이 다음 · filters 거르기 · advice 의견 받기 앞 안내
export const folds = {gaps: false, intro: false, shared: false, sms: false, qsms: false, next: false, filters: false, advice: false, tnote: false, tdev: false, tmin: false, lrule: false};
