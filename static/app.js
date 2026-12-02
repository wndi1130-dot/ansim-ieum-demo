// 웹판(넓은 화면) 틀: 왼쪽 메뉴 줄 + 위 시계 막대 + 넓은 본문. 휴대폰 폭이면 모바일판(/m/)으로 보낸다.
import {api, escape as e, flag, icon, timeLabel, navIcon, navItems} from './api.js';
import {S, start, render, clockbar, guideInner, introInner, flow, swap, fresh, loadOverview, openCards, sharedDemoBanner, editing} from './core.js';
import {triage, center} from './components/cards.js';
import {queue} from './components/queue.js';
import {detailPage, dayFigure} from './components/detail.js';
import {overviewPage} from './components/overview.js';
import {reportPage} from './components/report.js';
import {metricsPage} from './components/metrics.js';
import {matrix, matrixKeys, resetTips, TIP} from './charts.js';
import {labPage} from './components/lab.js';
import {fieldPage} from './components/field.js';
import {hero} from './components/hero.js';

// 휴대폰 폭이면 모바일판으로. 넓은 화면에서 모바일판을 보고 싶으면 /m/?m, 좁은 창에서 웹판을 보려면 /?web
if (matchMedia('(max-width: 720px)').matches && !new URLSearchParams(location.search).has('web')) location.replace('./m/' + location.hash);


// 본문 폭(그림 viewBox 폭과 맞춰 글자 크기가 화면에서 그대로 보이게 한다)
const contentWidth = () => Math.min(1720, document.documentElement.clientWidth - 64) - 56;

// 메뉴 줄은 접힌 아이콘 알약(본문 왼쪽에 떠 있음)이고, 마우스를 올리거나 글쇠로 들어가면 본문 위로 펼친다(본문은 밀리지 않음).
// 화면을 다시 그려도(카드 처리·실시간 갱신) 펼친 채로 남게 상태를 여기 두고 rail() 이 그대로 그린다.
let railOpen = false;
const railSync = open => {
  if (open === railOpen) return;
  railOpen = open;
  document.querySelector('.rail')?.classList.toggle('open', open);
};
document.addEventListener('pointerover', event => { if (event.pointerType === 'mouse') railSync(Boolean(event.target.closest?.('.rail'))); });
document.documentElement.addEventListener('mouseleave', () => railSync(false));

function rail() {
  return `<nav class="rail${railOpen ? ' open' : ''}" data-navbar aria-label="주 메뉴">${navItems(S.hid, {field: true}).map(([key, label, attr]) => `<button type="button" ${attr} class="${S.route === key ? 'active' : ''}" aria-label="${label}"${S.route === key ? ' aria-current="page"' : ''}>${navIcon(key)}<span class="rail-label">${label}</span></button>`).join('')}<span class="rail-gap" aria-hidden="true"></span><button type="button" data-logout class="rail-out" aria-label="나가기">${navIcon('logout')}<span class="rail-label">나가기</span></button></nav>`;
}

function topbar() {
  return `<header class="topbar"><div class="brand"><span class="wordmark">안심리듬 이음</span><span class="tag">담당자 콘솔</span></div>${clockbar()}<div class="top-right"><span id="alarm-slot" class="alarm-slot"></span><span class="conn" data-conn="ok" title="시연 서버 연결됨"></span><span class="conn-label">연결</span></div></header>`;
}

const frame = body => `<div id="shared-demo-slot">${sharedDemoBanner()}</div><div class="shell" data-route="${S.route}">${rail()}${topbar()}${body}</div>`;

function matrixFigure() {
  return `<figure class="fig matrix-fig" aria-labelledby="mx-title"><figcaption><span class="fig-no">그림</span><strong id="mx-title">${S.data.households.length}가구 오늘 리듬</strong><span class="fig-sub">다른 칸 많은 가구부터</span><button type="button" class="small ghost" data-nav="overview">크게 보기</button></figcaption><div id="matrix">${S.ov ? matrix(S.ov, {households: S.data.households, cards: S.data.cards, absences: S.data.absences}) : '<div class="skeleton" aria-hidden="true"><i></i><i></i><i></i></div>'}</div>${matrixKeys()}</figure>`;
}

function dashboard() {
  return `<main id="main" class="page dash"><div class="dash-main">
  <div class="intro-slot" id="intro">${introInner()}</div>
  <section class="triage" id="triage" aria-labelledby="triage-title">${triage(S.data, S.ui)}</section>
  <section class="guide" id="guide" aria-label="시연 길잡이">${guideInner()}</section>
  <section class="center" id="cards" aria-label="확인 카드">${center(S.data, S.ui)}</section>
  ${matrixFigure()}
  ${flow()}
  </div><aside class="queue" id="queue" aria-label="처리 줄">${queue(S.data, S.ui.selected, S.ui.memo)}</aside></main>`;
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
    return detailPage(d, day, contentWidth(), {deviceCount: control ? Object.keys(control.config?.devices || {}).length : null});
  }
  if (route === 'report') return reportPage(await api(`/api/report?id=${S.hid}&month=${S.ui.month}`), contentWidth());
  if (route === 'overview') return overviewPage(await loadOverview(true), S.data, S.ui);
  if (route === 'metrics') return metricsPage(S.data.metrics, S.data.cards, contentWidth(), Math.floor(S.data.cursor / 24), S.data.households.length);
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
  swap('#cards', center(S.data, S.ui));
  const q = document.querySelector('#queue');
  // 처리 줄에서 고르던 입력은 실시간 갱신으로 지우지 않는다.
  // 단추에 초점만 있을 때는 새 상태로 바꾼다(다른 사람이 닫은 카드의 옛 단계 단추가 남지 않게, 초점은 swap 이 되살림).
  if (q && !editing(q)) swap('#queue', queue(S.data, S.ui.selected, S.ui.memo));
  const before = S.ov?.cursor;
  const ov = await loadOverview().catch(() => null);
  // 부재 표시가 바뀌어도(가구 줄의 「부재 · …」) 다시 그린다
  if (ov && (ov.cursor !== before || JSON.stringify(S.data.absences || {}) !== drawnAway)) drawMatrix();
}

async function select(id) {
  if (S.route !== 'dashboard') return render();
  document.querySelectorAll('.house-card.selected').forEach(el => el.classList.remove('selected'));
  document.querySelector(`.house-card[data-card="${id}"]`)?.classList.add('selected');
  const q = swap('#queue', queue(S.data, id, S.ui.memo));
  if (q) { q.scrollTop = 0; fresh(q); }
}

async function cards() {
  if (S.route !== 'dashboard') return render();
  swap('#triage', triage(S.data, S.ui));
  swap('#cards', center(S.data, S.ui));
  fresh('#cards');
}

const loginView = password => `<main class="login" id="main"><section class="login-hero"><p class="eyebrow">담당자 1명 · 합성 100가구 · 90일 시연</p><h1 class="wordmark">안심리듬 이음</h1><p class="lede">카메라 없이 읽는 1인 어르신 가구의 하루 리듬 · 평소와 다른 순간만 담당자 확인</p><form id="login-form">${password ? '<label class="field">담당자 비밀번호<input type="password" name="password" autocomplete="current-password" required></label>' : ''}<button type="submit" class="primary big">담당자 데모로 시작<span aria-hidden="true">→</span></button></form><dl class="facts"><div><dt>합성 가구</dt><dd class="num">100</dd></div><div><dt>일 시나리오</dt><dd class="num">90</dd></div><div><dt>생활 결</dt><dd class="num">13</dd></div><div><dt>실제 연락·출동</dt><dd class="num">0</dd></div></dl></section>
${hero()}
<p class="login-foot">카메라·실제 개인정보·24시간 관제 없음 · 모든 연락·조치 모의, 실제 연결 없음 · 외로움·우울 개선 보장 아님</p></main>`;

const errorView = message => `<main class="page" id="main"><section class="state-error" role="alert"><h1 tabindex="-1">화면 불러오기 실패</h1><p>${e(message)}</p><div class="actions"><button type="button" class="primary" data-retry>다시 시도</button><button type="button" data-nav="dashboard">확인 화면으로</button></div></section></main>`;

function loading() {
  const main = document.querySelector('#main');
  if (main) main.innerHTML = '<div class="state-loading" role="status"><span class="spinner" aria-hidden="true"></span>자료 불러오는 중</div><div class="skeleton" aria-hidden="true"><i></i><i></i><i></i></div>';
}

start({page, frame, partial, select, cards, loginView, errorView, loading, dayFigure: day => dayFigure(day, contentWidth())});
