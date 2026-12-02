// 부재 기간(입원·여행·명절·이사처럼 집을 비우는 때). 어르신 본인은 화면을 못 쓰는 경우가 많아 담당자가 전화로 듣고 넣는다.
// 기간·표시 글(badge·span)은 서버(/api/state 와 /api/household 의 absences)가 준 그대로 쓰고, 화면은 고른 날짜·시각을
// 합성 시계의 시간 줄 번호(카드 시각과 같은 단위)로 바꾸기만 한다. 등록·일찍 끝냄·지움은 absenceDesk 가 /api/absence 로 보낸다
// (끝냄·지움은 기간 번호 id 로 — 서버 장부 판 번호라 지운 기간 번호가 새 기간에 다시 쓰이지 않음).
import {escape as e, pad} from '../api.js';

// 서버 ansim/control.py 의 ABSENCE_REASONS · ABSENCE_SOURCES 와 같은 순서
export const REASONS = ['입원', '여행·외출', '명절·가족 방문', '이사', '기타'];
export const SOURCES = ['보호자 연락', '본인 연락', '담당자 확인'];
const DAY0 = Date.UTC(2026, 0, 1);
const HOUR_MS = 3600000;

// 날짜 칸(YYYY-MM-DD)과 시각(0~23) → 시간 줄 번호. 꼴이 다르거나 없는 날(2/30)이면 null.
export function hourOf(date, hour) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(date ?? ''));
  const h = Number(hour);
  if (!m || String(hour ?? '').trim() === '' || !Number.isInteger(h) || h < 0 || h > 23) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(t).getUTCDate() !== Number(m[3])) return null;
  return (t - DAY0) / HOUR_MS + h;
}

// 시간 줄 번호 → 날짜 칸 값(YYYY-MM-DD)
export const dateOf = h => { const d = new Date(DAY0 + h * HOUR_MS); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };

// 가구의 끝나지 않은 부재 기간 가운데 맨 앞 것의 표시(「부재 · 입원 · 2/20까지」 · 「부재 예정 · 이사 · 3/2부터」). 없으면 빈 글.
export function absenceBadge(views) {
  const v = Array.isArray(views) ? views[0] : null;
  return v ? `<span class="absence-badge${v.state === 'upcoming' ? ' later' : ''}">${e(v.badge)}</span>` : '';
}

export function absenceList(views) {
  if (!views.length) return '<p class="hint">등록한 부재 기간 없음 · 끝난 기간은 설정 변경 기록에 남음</p>';
  return `<ul class="absence-list">${views.map(v => `<li data-state="${e(v.state)}"><span class="absence-badge${v.state === 'upcoming' ? ' later' : ''}">${e(v.badge)}</span><span class="num">${e(v.span)}</span><small>${e(v.source)}${v.memo ? ` · ${e(v.memo)}` : ''}</small><button type="button" class="small" data-absence-act="${e(v.action)}" data-id="${v.id}">${v.action === 'end' ? '일찍 끝냄' : '지움'}</button></li>`).join('')}</ul>`;
}

const hours = selected => Array.from({length: 24}, (_, h) => `<option value="${h}"${h === selected ? ' selected' : ''}>${pad(h)}시</option>`).join('');
const choices = (list, name) => list.map((v, i) => `<label class="absence-pick"><input type="radio" name="${name}" value="${e(v)}"${i ? '' : ' checked'}><span>${e(v)}</span></label>`).join('');

// 부재 등록 창 내용: 지금 기간 목록 + 새 기간 칸. 시작은 지금(받은 시각 다음 시각)으로 채워 둔다.
export function absenceDialog(house, views, cursor) {
  const now = cursor + 1;
  return `<form id="absence-form" data-hid="${house.hid}" novalidate>
  <div class="absence-head"><h2 id="absence-title">${e(house.name)} 부재 기간</h2><button type="button" class="ghost small" data-absence-close>닫기</button></div>
  <p class="hint">집을 비우는 동안 외출 카드(밤중 외출·긴 외출)만 쉼 · 낙상·욕실·움직임 없음 카드는 그대로 · 끝나면 다시 카드</p>
  <div id="absence-list">${absenceList(views)}</div>
  <fieldset class="absence-new"><legend>새 기간 · 전화로 들은 대로</legend>
  <div class="absence-when"><label>시작 날짜<input type="date" name="start_date" min="2026-01-01" max="2026-03-31" value="${dateOf(now)}" required></label><label>시작 시각<select name="start_hour">${hours(now % 24)}</select></label></div>
  <div class="absence-when"><label>끝 날짜(돌아오는 날)<input type="date" name="end_date" min="2026-01-01" max="2026-04-01" required></label><label>끝 시각<select name="end_hour">${hours(10)}</select></label></div>
  <div class="absence-picks" role="radiogroup" aria-label="이유"><span class="pick-label">이유</span>${choices(REASONS, 'reason')}</div>
  <div class="absence-picks" role="radiogroup" aria-label="들은 곳"><span class="pick-label">들은 곳</span>${choices(SOURCES, 'source')}</div>
  <label class="field">메모(선택)<textarea name="memo" rows="2" maxlength="300" placeholder="예: 따님 통화 · 2/20 퇴원 예정"></textarea></label></fieldset>
  <p class="absence-message" role="status"></p>
  <div class="absence-actions"><button type="submit" class="primary">부재 등록</button></div></form>`;
}

// 창의 칸 → 보낼 값. 날짜·시각을 못 읽으면 null(서버에 보내지 않고 고치라고 알림).
export function absenceValue(fields) {
  const start = hourOf(fields.get('start_date'), fields.get('start_hour'));
  const end = hourOf(fields.get('end_date'), fields.get('end_hour'));
  if (start === null || end === null) return null;
  return {action: 'add', start, end, reason: fields.get('reason'), source: fields.get('source'), memo: String(fields.get('memo') || '').trim()};
}

// 가구 화면 머리 줄: 부재 표시와 창 여는 단추(실시간 갱신 때 absenceDesk.draw 가 다시 그림)
export const absenceHead = (hid, views) => `${absenceBadge(views)}<button type="button" class="small" data-absence-open="${hid}">${views?.length ? '부재 기간 보기·등록' : '부재 등록'}</button>`;

// 부재 창 하나(가구 화면 머리 · 처리 줄 공용). 창은 #app 밖(body)에 두어 실시간 갱신·화면 다시 그리기가 쓰던 칸을 지우지 않게 하고,
// 열려 있는 동안 갱신이 오면 기간 목록만 다시 그린다. 창을 연 때의 회차를 같이 보내, 그사이 다른 사람이 시각을 옮기거나 처음으로
// 돌렸으면 서버가 409 로 거절한다(창은 새 회차로 맞추고 자동으로 다시 보내지 않음). 서버가 거절한 까닭은 창 안에 그대로 보인다.
// 창을 열 때와 닫을 때마다 세대(session)를 올린다. 응답을 기다리는 사이 창을 닫았거나 다른 가구 창을 열었으면, 늦게 온 응답은
// 그 창을 다시 열거나 칸을 바꾸거나 초점을 옮기지 않고 화면 알림만 한다.
// 문서·요청·상태는 받아 쓴다(node 시험이 가짜로 바꿔 끼움): doc · api · state() · synced(full) · refresh(full) · notify(text) · swap(선택자, html).
export function absenceDesk({doc, api, state, synced, refresh, notify, swap}) {
  const box = () => doc.querySelector('#absence-dialog');
  const views = hid => state().data?.absences?.[hid] || [];
  let session = 0;
  function fill(el, hid) {
    const S = state();
    el.innerHTML = absenceDialog(S.data.households[hid - 1], views(hid), S.data.cursor);
    el.dataset.hid = hid;
    el.dataset.run = S.data.run;
  }
  function open(hid) {
    let el = box();
    if (!el) {
      el = doc.createElement('dialog');
      el.id = 'absence-dialog';
      el.className = 'absence-dialog';
      el.setAttribute('aria-labelledby', 'absence-title');
      el.addEventListener('close', () => { session += 1; });   // 닫기 단추 · Esc · 로그인 화면으로 돌아감
      doc.body.append(el);
    }
    session += 1;
    fill(el, hid);
    if (!el.open) el.showModal();
    el.querySelector('[name="end_date"]')?.focus();
  }
  function draw() {
    const el = box();
    if (el?.open) swap('#absence-list', absenceList(views(Number(el.dataset.hid))));
    // 가구 화면 머리 줄: 다른 사람이 등록·끝냄 하거나 시각이 지나 표시가 바뀌어도 실시간 갱신 때 따라감
    for (const line of doc.querySelectorAll?.('[data-absence-line]') ?? []) {
      const hid = Number(line.dataset.absenceLine);
      swap(`[data-absence-line="${hid}"]`, absenceHead(hid, views(hid)));
    }
  }
  function say(text) {
    const el = box()?.querySelector('.absence-message');
    if (el) el.textContent = text;
  }
  async function send(value, done) {
    const el = box(), hid = Number(el.dataset.hid), mine = session;
    try {
      await api('/api/absence', {hid, run: Number(el.dataset.run), ...value});
    } catch (err) {
      if (session === mine) say(err.message);
      if (err.status === 409) {
        await refresh(false).catch(() => {});
        if (session === mine) { el.dataset.run = state().data.run; draw(); }
      }
      throw err;
    }
    await synced(state().route !== 'dashboard');   // 가구 화면은 머리 표시까지 다시 그린다
    if (session === mine) {   // 보낸 그 창이 아직 열려 있을 때만: 등록이면 빈 칸으로 새로(다음 기간 입력), 끝냄·지움이면 목록만
      if (value.action === 'add') { fill(el, hid); el.querySelector('[name="end_date"]')?.focus(); } else draw();
      say(done);
    }
    notify(done);
  }
  return {open, draw, say, send};
}
