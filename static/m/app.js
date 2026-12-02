// 모바일판(휴대폰 폭) 틀: 위 시계 줄 + 아래 메뉴 줄 + 한 줄로 쌓는 본문.
// 오늘 화면은 '긴급'(첫 화면) · '전체 카드' · '처리 줄'을 탭으로 나눠 한 번에 하나만 크게 본다.
// 첫 화면은 긴급 카드만 짧게: 가구 · 이유 한 줄 · 시각과 큰 '전화'(앱 안 모의 통화, 실제 전화 없음). 근거는 눌러야 보인다.
// 넓은 화면이면 웹판(/)으로 보낸다. 넓은 화면에서 모바일판을 그대로 보려면 /m/?m 으로 연다.
import {api, escape as e, flag, folds, icon, navIcon, navItems} from '../api.js';
import {S, start, render, clockbar, guideInner, guideNext, introInner, flow, swap, fresh, loadOverview, openCards, sharedDemoBanner, editing} from '../core.js';
import {triage, center} from '../components/cards.js';
import {queue} from '../components/queue.js';
import {detailPage, dayFigure} from '../components/detail.js';
import {overviewPage} from '../components/overview.js';
import {reportPage} from '../components/report.js';
import {metricsPage} from '../components/metrics.js';
import {matrix, matrixKeys, TIP} from '../charts.js';
import {labPage} from '../components/lab.js';
import {fieldPage} from '../components/field.js';
import {urgentRow} from '../components/urgent.js';
import {hero} from '../components/hero.js';

if (matchMedia('(min-width: 1024px)').matches && !new URLSearchParams(location.search).has('m')) location.replace('../' + location.hash);

// 휴대폰 한 화면에 카드 8장씩, 첫 화면은 긴급 탭
S.ui.pageSize = 8;
S.ui.tab = 'urgent';

// 본문 폭(좌우 16px 여백을 뺀 값). 그림 viewBox 폭을 화면 폭에 맞춰 글자가 줄어들지 않게 한다.
// 넓은 화면의 휴대폰 틀(430px)에서도 맞도록 body 폭을 잰다.
const width = () => Math.max(300, document.body.clientWidth - 32);

function header() {
  return `<header class="mtop"><div id="alarm-slot" class="alarm-slot"></div>${clockbar({compact: true})}</header>`;
}

function tabbar() {
  return `<nav class="mnav" data-navbar aria-label="주 메뉴">${navItems(S.hid).map(([key, label, attr]) => `<button type="button" ${attr} class="${S.route === key ? 'active' : ''}"${S.route === key ? ' aria-current="page"' : ''}>${navIcon(key)}<span>${label}</span></button>`).join('')}</nav>`;
}

const frame = body => `<div id="shared-demo-slot">${sharedDemoBanner()}</div><div class="mshell" data-route="${S.route}">${header()}${body}${tabbar()}</div>`;

// 탭을 바꿀 때만 본문이 옆에서 들어오게 한다(실시간 갱신 때는 움직이지 않는다).
let shownTab = '';

const currentTab = () => (['urgent', 'cards', 'queue'].includes(S.ui.tab) ? S.ui.tab : 'urgent');
const openReds = () => openCards().filter(c => c.color === 'red');

function tabsInner(tab) {
  const working = S.data.cards.filter(c => !['new', 'closed'].includes(c.state)).length;
  const picked = S.data.cards.find(c => c.id === S.ui.selected);
  const btn = (key, label) => `<button type="button" role="tab" data-tab="${key}" aria-selected="${tab === key}" aria-controls="${key}">${label}</button>`;
  return btn('urgent', `${icon('red')}긴급 <span class="num">${openReds().length}</span>`)
    + btn('cards', `전체 카드 <span class="num">${openCards().length}</span>`)
    + btn('queue', `처리 줄 ${picked ? `<span class="pick">${picked.name}</span>` : `<span class="num">${working}</span>`}`);
}

// 첫 화면: 열린 긴급 카드만(확인 전 먼저, 새것 먼저). 줄을 누르면 처리 줄에서 근거와 다음 할 일, '전화'는 앱 안 모의 통화.
function urgentInner() {
  const list = openReds().sort((a, b) => (a.state === 'new' ? 0 : 1) - (b.state === 'new' ? 0 : 1) || b.id - a.id);
  const count = color => openCards().filter(c => c.color === color).length;
  const rows = list.map(c => urgentRow(c, S.data.households[c.hid - 1], S.data.absences?.[c.hid])).join('');
  return `${rows ? `<ul class="urgent-list">${rows}</ul>` : '<div class="empty"><strong>지금 긴급 카드 없음</strong><span></span></div>'}
  <div class="u-rest" role="group" aria-label="나머지 카드"><button type="button" data-color="yellow">${icon('yellow')}확인 필요 <span class="num">${count('yellow')}</span>건</button><button type="button" data-color="gray">${icon('gray')}장비 점검 <span class="num">${count('gray')}</span>건</button></div>`;
}

// 긴급 목록 위의 바로 가기: 길잡이 다음 단계와 현장 시험(긴급이 많아도 시연 순서·실측 근거를 놓치지 않게).
function quickInner() {
  const next = guideNext();
  // 웹판 길잡이와 같은 접힘: 「▸ 다음」을 펼치면 단계 설명과 「바로 하기」.
  return `<details class="mq-next disc" data-fold="next"${folds.next ? ' open' : ''}><summary aria-label="길잡이 다음">${next ? '다음' : '한 바퀴 끝'}</summary><div class="gn-body">${next ? `<span>${next[2]}</span><button type="button" class="small primary" data-guide="${next[0]}">바로 하기</button>` : '<button type="button" class="small" data-guide="metrics">운영 지표 보기</button>'}</div></details><button type="button" class="small" data-nav="field">${navIcon('field')}<span>현장 시험</span></button>`;
}

function matrixFigure() {
  return `<figure class="fig matrix-fig" aria-labelledby="mx-title"><figcaption><span class="fig-no">그림</span><strong id="mx-title">${S.data.households.length}가구 오늘 리듬</strong><span class="fig-sub">다른 칸 많은 가구부터</span></figcaption><div id="matrix">${S.ov ? matrix(S.ov, {households: S.data.households, cards: S.data.cards, absences: S.data.absences}) : '<div class="skeleton" aria-hidden="true"><i></i><i></i><i></i></div>'}</div>${matrixKeys()}</figure>`;
}

function dashboard() {
  const tab = currentTab();
  const moved = shownTab && shownTab !== tab;
  shownTab = tab;
  return `<main id="main" class="page mdash" data-tab="${tab}">
  <div class="intro-slot" id="intro">${introInner()}</div>
  <section class="triage" id="triage" aria-labelledby="triage-title">${triage(S.data, S.ui)}</section>
  <div class="mquick" id="mquick" role="group" aria-label="바로 가기">${quickInner()}</div>
  <div class="mobile-tabs" id="mtabs" role="tablist" aria-label="긴급 · 전체 카드 · 처리 줄">${tabsInner(tab)}</div>
  <section class="urgent${moved && tab === 'urgent' ? ' tab-in back' : ''}" id="urgent" role="tabpanel" aria-label="긴급 카드"${tab === 'urgent' ? '' : ' hidden'}>${urgentInner()}</section>
  <section class="center${moved && tab === 'cards' ? ' tab-in back' : ''}" id="cards" role="tabpanel" aria-label="확인 카드"${tab === 'cards' ? '' : ' hidden'}>${center(S.data, S.ui)}</section>
  <section class="queue${moved && tab === 'queue' ? ' tab-in' : ''}" id="queue" role="tabpanel" aria-label="처리 줄"${tab === 'queue' ? '' : ' hidden'}>${queue(S.data, S.ui.selected, S.ui.memo)}</section>
  <section class="guide" id="guide" aria-label="시연 길잡이">${guideInner()}</section>
  ${matrixFigure()}
  ${flow()}
  <div class="mfoot"><a class="btn-link" href="../?web">웹판으로 보기</a><button type="button" class="ghost" data-nav="field">${navIcon('field')}<span>현장 시험</span></button><button type="button" class="ghost" data-logout>${navIcon('logout')}<span>나가기</span></button></div>
  </main>`;
}

async function page(route) {
  if (route === 'lab') return labPage(S.hid, S.data.households, S.data.cursor);
  if (route === 'field') return fieldPage(await api('/api/field'));
  if (route === 'household') {
    const today = Math.floor(S.data.cursor / 24);
    const [d, day, control] = await Promise.all([
      api(`/api/household?id=${S.hid}`), api(`/api/day?id=${S.hid}&day=${S.day ?? today}`),
      api(`/api/control/config?hid=${S.hid}`).catch(() => null)]);
    S.day = day.day;
    return detailPage(d, day, width(), {compact: true, cols: 1, deviceCount: control ? Object.keys(control.config?.devices || {}).length : null});
  }
  if (route === 'report') return reportPage(await api(`/api/report?id=${S.hid}&month=${S.ui.month}`), width());
  if (route === 'overview') return overviewPage(await loadOverview(true), S.data, S.ui, {table: false});
  if (route === 'metrics') return metricsPage(S.data.metrics, S.data.cards, width(), Math.floor(S.data.cursor / 24), S.data.households.length);
  loadOverview().then(ov => { if (ov && S.route === 'dashboard') drawMatrix(); }).catch(() => {});
  return dashboard();
}

let drawnAway = '{}';
function drawMatrix() {
  const el = document.querySelector('#matrix');
  if (!el || !S.ov) return;
  el.querySelectorAll('[data-tip]').forEach(n => TIP.delete(n.dataset.tip));
  drawnAway = JSON.stringify(S.data.absences || {});
  swap('#matrix', matrix(S.ov, {households: S.data.households, cards: S.data.cards, absences: S.data.absences}));
}

async function partial() {
  swap('#shared-demo-slot', sharedDemoBanner());
  if (S.route !== 'dashboard') return;
  swap('#intro', introInner());
  swap('#triage', triage(S.data, S.ui));
  swap('#guide', guideInner());
  swap('#mquick', quickInner());
  swap('#mtabs', tabsInner(currentTab()));
  swap('#urgent', urgentInner());
  swap('#cards', center(S.data, S.ui));
  const q = document.querySelector('#queue');
  // 단추에 초점만 있을 때는 새 상태로 바꾼다(다른 사람이 닫은 카드의 옛 단계 단추가 남지 않게, 초점은 swap 이 되살림).
  if (q && !editing(q)) swap('#queue', queue(S.data, S.ui.selected, S.ui.memo));
  const before = S.ov?.cursor;
  const ov = await loadOverview().catch(() => null);
  // 부재 표시가 바뀌어도(가구 줄의 「부재 · …」) 다시 그린다
  if (ov && (ov.cursor !== before || JSON.stringify(S.data.absences || {}) !== drawnAway)) drawMatrix();
}

// 카드를 고르면 처리 줄 탭으로 넘어가 그 카드의 이유와 다음 할 일을 크게 보여 준다.
async function select() {
  S.ui.tab = 'queue';
  await render();
  if (S.route !== 'dashboard') return;
  document.querySelector('#mtabs')?.scrollIntoView({block: 'start'});
  fresh('#queue');
}

async function cards() {
  if (S.route !== 'dashboard' || document.querySelector('.mdash')?.dataset.tab !== 'cards') { S.ui.tab = 'cards'; return render(); }
  swap('#triage', triage(S.data, S.ui));
  swap('#mtabs', tabsInner('cards'));
  swap('#cards', center(S.data, S.ui));
  fresh('#cards');
}

const loginView = password => `<main class="login mlogin" id="main"><section class="login-hero"><p class="eyebrow">담당자 1명 · 합성 100가구 · 90일 시연</p><h1 class="wordmark">안심리듬 이음</h1><p class="lede">카메라 없이 읽는 1인 어르신 가구의 하루 리듬 · 평소와 다른 순간만 담당자 확인</p><form id="login-form">${password ? '<label class="field">담당자 비밀번호<input type="password" name="password" autocomplete="current-password" required></label>' : ''}<button type="submit" class="primary big">담당자 데모로 시작<span aria-hidden="true">→</span></button></form>${hero()}<dl class="facts"><div><dt>합성 가구</dt><dd class="num">100</dd></div><div><dt>일 시나리오</dt><dd class="num">90</dd></div><div><dt>생활 결</dt><dd class="num">13</dd></div><div><dt>실제 연락·출동</dt><dd class="num">0</dd></div></dl></section>
<p class="login-foot">카메라·실제 개인정보·24시간 관제 없음 · 모든 연락·조치 모의, 실제 연결 없음 · 외로움·우울 개선 보장 아님 <a href="../?web">웹판으로 보기</a></p></main>`;

const errorView = message => `<main class="page" id="main"><section class="state-error" role="alert"><h1 tabindex="-1">화면 불러오기 실패</h1><p>${e(message)}</p><div class="actions"><button type="button" class="primary" data-retry>다시 시도</button><button type="button" data-nav="dashboard">확인 화면으로</button></div></section></main>`;

function loading() {
  const main = document.querySelector('#main');
  if (main) main.innerHTML = '<div class="state-loading" role="status"><span class="spinner" aria-hidden="true"></span>자료 불러오는 중</div><div class="skeleton" aria-hidden="true"><i></i><i></i><i></i></div>';
}

// 「▸ 다음」은 바로 가기 줄과 길잡이 칸 두 곳에 있다. 한쪽을 펼치거나 접으면 다른 쪽도 같이.
document.addEventListener('toggle', event => {
  const d = event.target;
  if (!d.matches?.('details[data-fold="next"]')) return;
  document.querySelectorAll('details[data-fold="next"]').forEach(x => { if (x.open !== d.open) x.open = d.open; });
}, true);

start({page, frame, partial, select, cards, loginView, errorView, loading, alarmCall: true, dayFigure: day => dayFigure(day, width(), {compact: true})});
