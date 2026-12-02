import {escape as e, fmt, icon, timeLabel, COLORS, modelChip, forecastStatus, folds} from '../api.js';
import {spark, sparkKeys} from '../charts.js';
import {absenceBadge} from './absence.js';

const OPEN = c => c.state !== 'closed';
export const PAGE = 16;

// 지금 먼저 볼 것: 종류별 숫자 네 칸(누르면 그 종류만 봄). 제목 한 줄은 긴급 확인 칸과 겹쳐서 웹판 화면에서는 숨기고(읽기 도구·초점용으로 남김) 모바일판에서만 보인다.
export function triage(data, ui) {
  const open = data.cards.filter(OPEN);
  const by = color => open.filter(c => c.color === color);
  const red = by('red'), yellow = by('yellow'), gray = by('gray');
  const fresh = list => list.filter(c => c.state === 'new').length;
  const closed = data.cards.length - open.length;
  let headline = '지금 확인할 카드 없음';
  if (fresh(red)) headline = `긴급 확인 ${fresh(red)}건부터`;
  else if (red.length) headline = `진행 중 긴급 확인 ${red.length}건 마무리 필요`;
  else if (fresh(yellow)) headline = `확인 필요 ${fresh(yellow)}건 일괄 허가 가능`;
  else if (yellow.length) headline = `진행 중 확인 필요 ${yellow.length}건 마무리 필요`;
  else if (gray.length) headline = `장비 점검 ${gray.length}건 남음`;
  const pct = data.cards.length ? Math.round(closed / data.cards.length * 100) : 0;
  // 확인 전 긴급 카드가 있으면 긴급 칸을 빨강으로 채운다.
  const alert = color => (color === 'red' && fresh(red) ? ' alert' : '');
  const tile = (color, list) => `<button type="button" class="tile ${color}${alert(color)}${ui.color === color ? ' active' : ''}" data-color="${color}" aria-pressed="${ui.color === color}"><span class="t-label">${icon(color)}${COLORS[color]}</span><span class="t-figure"><strong class="num" data-count="${color}">${list.length}</strong>${fresh(list) ? `<span class="t-new" title="새 카드 ${fresh(list)}건">NEW <span class="num">${fresh(list)}</span></span>` : ''}</span></button>`;
  return `<div class="triage-head"><h1 id="triage-title" tabindex="-1">${headline}</h1></div>
  <div class="tiles" role="group" aria-label="카드 종류별 수">${tile('red', red)}${tile('yellow', yellow)}${tile('gray', gray)}<div class="tile progress"><span class="t-label">처리 완료</span><span class="t-figure"><strong class="num">${closed}<small> / ${data.cards.length}</small></strong></span><span class="track"><i data-w="${pct}"></i></span></div></div>`;
}

// 지역은 실제 주소가 아니라 합성 자료의 배정값이다. 칩 이름에 그 사실을 함께 적는다.
const GROUPS = [['region', '지역 · 합성 배정', ['광주', '전남', '전북', '제주']], ['age_band', '연령', ['70대', '80대', '90대']]];

function filterbar(data, ui) {
  const open = data.cards.filter(OPEN);
  const count = k => (k === 'closed' ? data.cards.length - open.length : k ? open.filter(c => c.color === k).length : open.length);
  const filters = [['', '전체'], ['red', '긴급'], ['yellow', '확인'], ['gray', '장비'], ['closed', '닫힘']];
  const chip = (key, value, label) => {
    const active = ui.group.key === key && ui.group.value === value;
    return `<button type="button" class="chip${active ? ' active' : ''}" data-group="${key}" data-value="${value}" aria-pressed="${active}">${e(label)}</button>`;
  };
  // 지역·연령 거르기 칩은 세모 「거르기」 뒤에 접어 둔다(첫 화면 글 줄이기). 고른 무리가 있으면 세모 옆에 이름이 보인다. 펼친 상태는 folds.filters.
  return `<div class="filterbar" role="group" aria-label="카드 종류">${filters.map(([k, v]) => `<button type="button" data-color="${k}" class="${ui.color === k ? 'active' : ''}" aria-pressed="${ui.color === k}" aria-label="${v} ${count(k)}건" title="${count(k)}건">${k && k !== 'closed' ? icon(k) : ''}${v}</button>`).join('')}</div>
  <details class="groupbar disc" data-fold="filters"${folds.filters ? ' open' : ''}><summary data-filters>거르기${ui.group.value ? ` · ${e(ui.group.value)}` : ''}</summary><div class="group-chips" role="group" aria-label="관리 무리">${chip('', '', `전체 ${data.households.length}가구`)}${GROUPS.map(([key, label, values]) => `<span class="g-label"${key === 'region' ? ' title="합성 자료의 지역 배정 · 실제 주소 아님"' : ''}>${label}</span>${values.map(v => chip(key, v, v)).join('')}`).join('')}</div></details>`;
}

export function card(c, data, ui) {
  const h = data.households[c.hid - 1], status = forecastStatus();
  const source = c.source === 'model' ? ` · 리듬 모델${status ? ` ${status}` : ''}` : '';
  const away = data.absences?.[c.hid]?.[0];   // 부재 기간(입원·여행 등)이 있는 가구는 가구 줄 아래 한 줄로
  // 카드 목록은 가구 번호 · 나이대 · 제목 · 그림 · 단계만(첫 화면 글 줄이기). 새 카드(미확인)는 단계 이름 대신 작은 NEW 표(.new-chip · 읽기 도구에는 「새 카드」)로 한 장씩 구별하고 종류는 모양 표시로. 지역·생활 결·근거는 처리 줄과 가구 화면에 그대로.
  const chips = `${modelChip(c)}${c.demo ? '<span class="src demo">시연 샘플</span>' : ''}`;
  return `<button type="button" class="house-card${ui.selected === c.id ? ' selected' : ''}" data-card="${c.id}" data-color="${c.color}" data-state="${c.state}"${c.demo ? ' data-sample="true"' : ''} aria-label="${e(`${c.name} · ${COLORS[c.color]} · ${c.title}${source}${c.demo ? ' · 시연 샘플' : ''}${away ? ` · ${away.badge}` : ''} · ${c.state_label}`)}"><span class="hc-top"><span class="hc-id">${c.name}<small> · ${e(h.age_band)}</small></span><span class="flag ${c.color} mark" title="${COLORS[c.color]}">${icon(c.color)}</span></span><span class="hc-title">${e(c.title)}</span>${chips ? `<span class="hc-meta">${chips}</span>` : ''}${away ? `<span class="hc-absence">${absenceBadge(data.absences[c.hid])}</span>` : ''}${spark(c)}<span class="hc-foot">${c.state === 'new' ? `<span class="state s-new"><span class="sr-only">${e(c.state_label)}</span><b class="new-chip" aria-hidden="true">NEW</b></span>` : `<span class="state s-${c.state}">${e(c.state_label)}</span>`}<span class="num">${timeLabel(c.first_h)}${c.signals > 1 ? ` · ${c.signals}묶음` : ''}</span></span></button>`;
}

export function center(data, ui) {
  let cards = data.cards.filter(c => (ui.color === 'closed' ? c.state === 'closed' : OPEN(c) && (!ui.color || c.color === ui.color)));
  if (ui.group.key) cards = cards.filter(c => data.households[c.hid - 1][ui.group.key] === ui.group.value);
  const size = ui.pageSize || PAGE, pages = Math.max(1, Math.ceil(cards.length / size));
  ui.page = Math.max(0, Math.min(ui.page, pages - 1));
  const list = cards.slice(ui.page * size, ui.page * size + size).map(c => card(c, data, ui)).join('');
  const empty = `<div class="empty"><strong>해당 카드 없음</strong><span>${ui.color === 'closed' ? '닫힌 카드 없음' : ''}</span></div>`;
  return `<div class="cards-head"><div><h2 class="sec-title">확인 카드</h2>${ui.group.key ? `<p class="sec-note">${e(ui.group.value)} · <span class="num">${cards.length}</span>건</p>` : ''}</div>${filterbar(data, ui)}${sparkKeys(['red', 'yellow', 'gray'].includes(ui.color) ? ui.color : '')}</div>
  <div class="card-grid">${list || empty}</div>
  ${pages > 1 ? `<div class="pager"><button type="button" data-page="-1"${ui.page === 0 ? ' disabled' : ''}>${icon('back')}이전</button><span class="num">${ui.page + 1} / ${pages}</span><button type="button" data-page="1"${ui.page + 1 === pages ? ' disabled' : ''}>다음${icon('next')}</button></div>` : ''}
  <p class="foot-note">수신된 시간 줄 <span class="num">${fmt(data.received)}</span>개 · 한 화면 최대 ${size}카드 · 모든 연락과 조치는 모의</p>`;
}
