// 확인 순서 띠(현장 실무 순서): ① 어르신께 전화 → ② 안 받으시면 보호자께 연락 → ③ 둘 다 안 되면 방문(이웃·통장에게 부탁 포함).
// 빨강 카드에는 「위험해 보이면 긴급 연계(모의)」 한 줄을 더하고, 회색(장비 점검) 카드에는 띠를 두지 않는다.
// 지금 단계는 카드의 기존 칸(state · call_result · contact · simulated_action · outcome)만으로 정하는 순수 함수다.
// 화면 안내일 뿐이라 처리 흐름(단추·상태 전이)을 막거나 바꾸지 않는다. 값 이름은 ansim/workflow.py 의 목록 그대로.
import {icon} from '../api.js';

export const CHECK_STEPS = [['call', '어르신께 전화'], ['guardian', '안 받으시면 보호자께 연락'], ['visit', '둘 다 안 되면 방문(이웃·통장에게 부탁 포함)']];
export const CHECK_URGENT = '위험해 보이면 긴급 연계(모의)';
// 단계 값: call · guardian · visit(위 세 단계) · urgent(긴급 연계 모의를 함) · done(닫힘·원상 복귀) · null(띠 없음)
export const CHECK_KEYS = ['call', 'guardian', 'visit', 'urgent', 'done'];

export function checkStep(card) {
  if (!card || card.color === 'gray') return null;
  const {state, call_result: call, contact, simulated_action: action, outcome} = card;
  if (state === 'closed' || state === 'restored') return 'done';
  if (action === '긴급 연계 모의') return 'urgent';
  if (action === '방문 요청 모의' || action === '보호자 연락 모의') return 'visit';   // 보호자 연락을 했으면 다음은 방문
  if (contact === '직접 확인 모의') return 'visit';                                 // 직접 가서 확인 = 방문 단계
  if (call && call !== '응답') return 'guardian';                                    // 전화를 안 받음·못 들음·실패
  if (state === 'needs_action' || outcome === '조치 필요') return 'guardian';         // 전화는 됐지만 조치 필요
  return 'call';
}

export function checkOrder(card) {
  const now = checkStep(card);
  if (!now) return '';
  const at = CHECK_STEPS.findIndex(([key]) => key === now);
  const urgent = card.color === 'red' || now === 'urgent';
  const steps = CHECK_STEPS.map(([key, text], i) => `<li data-check="${key}"${i === at ? ' class="now" aria-current="step"' : i < at ? ' class="past"' : ''}><span class="co-no" aria-hidden="true">${i + 1}</span><span>${text}</span></li>`).join('');
  const tail = now === 'done' ? '<p class="co-done">확인 끝 · 기록 보존</p>' : '';
  return `<section class="check-order" data-check-step="${now}" aria-label="확인 순서"><h4>확인 순서</h4><ol>${steps}</ol>${urgent ? `<p class="co-urgent${now === 'urgent' ? ' now' : ''}">${icon('red')}${CHECK_URGENT}</p>` : ''}${tail}</section>`;
}
