// 공용 시연 보호 칸(서버 /api/state 의 shared_demo)을 작은 띠 HTML 로 바꾼다.
// 서버 칸: idle_reset_minutes(무활동 자동 초기화 분, 0 이면 끔) · reset_interval_seconds(처음 상태 되돌리기 간격)
//          · reset_wait_seconds(지금 남은 간격) · last_reset {at, reason, action}.
// 없는 칸·다른 꼴은 그리지 않고 있는 값만 보여 준다. 화면 밖에서도 시험할 수 있게 순수 함수.
import {escape as e} from '../api.js';

// 2026-11-07T16:30:05+09:00 → 11-07 16:30. 꼴이 다르면 받은 글 그대로.
export function resetTime(at) {
  const text = String(at ?? '').trim();
  const m = /^\d{4}-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(text);
  return m ? `${m[1]}-${m[2]} ${m[3]}:${m[4]}` : text;
}

export function sharedDemoHtml(shared, open = false) {
  if (!shared || typeof shared !== 'object' || Array.isArray(shared)) return '';
  const idle = Number(shared.idle_reset_minutes);
  const parts = ['여러 사람이 같은 화면'];
  if (Number.isInteger(idle) && idle > 0) parts.push(`${idle}분 동안 안 쓰면 처음 상태`);
  const reset = shared.last_reset && typeof shared.last_reset === 'object' ? shared.last_reset : {};
  const details = [];
  const at = resetTime(reset.at);
  if (at) details.push(`마지막 초기화 ${at}`);
  if (typeof reset.reason === 'string' && reset.reason.trim()) details.push(reset.reason.trim());
  const interval = Number(shared.reset_interval_seconds);
  if (Number.isInteger(interval) && interval > 0) details.push(`처음 상태 되돌리기 간격 ${interval}초`);
  // 보이는 글은 「공용 시연」뿐. 같이 쓰는 화면·무활동 초기화·마지막 초기화·되돌리기 간격은 세모 뒤에 접어 둔다(open 은 다시 그려도 펼친 채로 두는 값).
  return `<div class="shared-demo" role="note"><details class="disc" data-fold="shared"${open ? ' open' : ''}><summary class="sd-main">공용 시연</summary><p class="sd-sub">${e([...parts, ...details].join(' · '))}</p></details></div>`;
}
