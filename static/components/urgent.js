// 휴대폰 첫 화면의 긴급 카드 한 줄(줄을 누르면 처리 줄 · '전화'는 앱 안 모의 통화). 부재 기간이 있는 가구는 가구 이름 줄에 표시하고,
// 단추의 읽기 이름(aria-label)에도 같은 표시를 넣는다(읽기 이름이 단추 안 글을 대신하므로 — 카드 목록 · 가구 줄과 같은 순서).
import {escape as e, icon, timeLabel} from '../api.js';
import {absenceBadge} from './absence.js';

export function urgentRow(c, house, views) {
  const call = ['new', 'review'].includes(c.state), away = views?.[0];
  return `<li class="urgent-row${c.state === 'new' ? ' fresh' : ''}" data-state="${c.state}"${c.demo ? ' data-sample="true"' : ''}><button type="button" class="u-main" data-card="${c.id}" aria-label="${e(`${c.name} · 긴급 · ${c.title}${away ? ` · ${away.badge}` : ''} · ${c.state_label} · 근거 보기`)}"><span class="u-top"><strong>${c.name}</strong>${c.state === 'new' ? '<b class="new-chip" aria-hidden="true">NEW</b>' : ''}<span class="num">${timeLabel(c.first_h)}</span>${c.demo ? '<span class="src demo">시연 샘플</span>' : ''}${absenceBadge(views)}</span><span class="u-why">${e(c.title)}</span><span class="u-sub"><span class="num">${e(house.phone)}</span>${c.state === 'new' ? '' : ` · ${e(c.state_label)}`}</span></button><button type="button" class="u-call${call ? ' danger' : ''}" data-call="${c.id}" aria-label="${e(`${c.name} ${call ? '안부전화 모의 · 실제 전화 없음' : '처리 줄에서 이어서'}`)}">${icon(call ? 'phone' : 'next')}<span>${call ? '전화' : '이어서'}</span></button></li>`;
}
