// 긴급 알림(웹판·모바일판 공용): 확인 전 긴급 카드를 크게 띄우는 알림 상자, 접었을 때 남는 띠, 문자 알림 모의 기록 줄.
// 전화·문자·출동은 모두 모의다. 번호는 가린 시연용 번호만 쓰고 전화 걸리는 링크를 만들지 않는다.
import {escape as e, icon, timeLabel, minuteLabel, folds} from '../api.js';

// 문자 알림 모의 기록: 1차 담당자 문자, 2차 담당자 재발송(또는 재발송 기한).
// short 는 큰 알림용 짧은 줄(번호·「실제 발송 없음」은 처리 줄의 펼친 줄과 맨 위 시연 띠가 대신함). 처리 줄은 번호까지 다 보인다.
export function smsList(c, data, {short = false} = {}) {
  const sms = c.sms || [], first = sms[0], second = sms.find(s => s.level === 'second');
  const limit = data.alerting?.escalate_minutes;
  if (!first) return '<li class="muted">문자 알림 기록 없음</li>';
  const line = (s, label, tail) => `<li class="${s.level}">${icon('sms')}<span>${label} · ${e(s.to)}${short ? '' : ` <span class="num">${e(s.number)}</span>`} · <span class="num">${minuteLabel(s.at)}</span>${tail ? ` · ${tail}` : ''}</span></li>`;
  let out = line(first, '문자 알림 모의', short ? '' : '실제 발송 없음');
  if (second) out += line(second, '문자 재발송 모의', `${limit ?? ''}분 미확인${short ? '' : ' · 실제 발송 없음'}`);
  else if (c.state === 'new' && limit) out += `<li class="wait">${icon('clock')}<span><span class="num">${minuteLabel(first.at + limit)}</span>까지 미확인 시 2차 담당자 재발송 모의${short ? '' : ` · 기준 ${limit}분`}</span></li>`;
  return out;
}

// 문자 모의 줄은 세모 뒤에 접어 둔다. 보이는 글은 「문자 모의 n」(n = 모의로 보낸 문자 수). key 는 접힘 상태 칸 이름(알림 sms · 처리 줄 qsms).
export const smsFold = (c, data, key, opts) => `<details class="disc sms-fold" data-fold="${key}"${folds[key] ? ' open' : ''}><summary>문자 모의 <span class="num">${(c.sms || []).length}</span></summary><ul class="alarm-sms" aria-label="문자 알림 모의">${smsList(c, data, opts)}</ul></details>`;

export function alarmCard(c, data, {count, call = false}) {
  const h = data.households[c.hid - 1];
  return `<article class="alarm-card" data-alarm-card="${c.id}" data-sample="${Boolean(c.demo)}" aria-labelledby="alarm-title">
  <header class="alarm-head">${icon('red')}<strong>긴급 알림</strong><span class="alarm-count">미확인 <span class="num">${count}</span>건</span></header>
  <h2 id="alarm-title" class="alarm-title">${c.name} · ${e(c.title)}</h2>
  <p class="alarm-reason">${e(c.reason)}</p>
  <p class="alarm-meta"><span class="num">${timeLabel(c.first_h)}</span> · ${e(h.region)} · ${e(h.age_band)} · <span class="num">${e(h.phone)}</span>${c.demo ? '<span class="demo-tag">시연 샘플 · 합성 신호</span>' : ''}</p>
  ${smsFold(c, data, 'sms', {short: true})}
  <div class="alarm-actions">${call ? `<button type="button" class="danger big-call" data-alarm="call" data-id="${c.id}">${icon('phone')}전화 · 안부전화 모의</button>` : ''}<button type="button" class="danger" data-alarm="confirm" data-id="${c.id}">지금 확인</button><button type="button" class="ghost" data-alarm="fold" title="확인 전까지 위쪽 띠로 유지">접기</button></div>
  </article>`;
}

export const alarmPill = count => `<button type="button" class="alarm-pill" data-alarm="open" aria-label="긴급 알림 펼치기 · 미확인 긴급 ${count}건">${icon('red')}<span>미확인 긴급 <strong class="num">${count}</strong>건</span><i class="tri" aria-hidden="true"></i></button>`;
