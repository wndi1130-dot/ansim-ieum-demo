import {escape as e, icon, duration, COLORS} from '../api.js';
import {dailyCards, hourly} from '../charts.js';

// 큰 분 값은 시간·일로 읽는다(시연을 42일째에서 시작하면 그 전에 생긴 카드가 오래 기다린 것으로 보인다).
const minutes = v => (v < 90 ? `${v}<small>분</small>` : duration(v).replace(/(\d+)(일|시간|분)/g, '$1<small>$2</small>'));

export function metricsPage(m, cards, width = 1100, today = null, households = 0) {
  const colorOf = Object.fromEntries(cards.map(c => [c.title, c.color]));
  const kinds = Object.entries(m.by_kind).sort((a, b) => b[1] - a[1]);
  const top = Math.max(1, ...kinds.map(k => k[1]));
  const reviewed = cards.filter(c => c.state !== 'new').length;
  const funnel = [['카드 생성', m.total], ['담당자 첫 확인', reviewed], ['전화 모의 응답', m.call_success], ['결과 기록 후 닫힘', m.completed]];
  const half = Math.max(320, Math.floor((width - 40) / 2));
  return `<main class="page metrics" id="main">
  <div class="page-head"><div><p class="eyebrow">시연 시계 기준 · 합성 ${households}가구 · 현장 성능 아님</p><h1 tabindex="-1">운영 지표</h1></div><div class="actions"><button type="button" data-nav="dashboard">확인 화면으로</button></div></div>
  <dl class="kpis">
  <div><dt>확인 완료율</dt><dd class="num" data-tween="${m.completion_rate}">${m.completion_rate}<small>%</small></dd><dd class="sub">결과 기록 후 닫힘 ${m.completed} / ${m.total}건</dd><dd class="sub synthetic-note">합성 ${households}가구 · 현장 성능 아님</dd><dd class="track"><i data-w="${m.completion_rate}"></i></dd></div>
  <div><dt>평균 대기시간</dt><dd class="num">${minutes(m.average_wait_minutes)}</dd><dd class="sub">카드 생성 → 담당자 첫 확인 · 아직 확인 전인 카드는 평균 ${duration(m.pending_wait_minutes)}째 · 시연 시작 전 카드 포함</dd></div>
  <div><dt>모의 투입 시간</dt><dd class="num">${minutes(m.human_minutes)}</dd><dd class="sub">동작별 고정 모의 시간의 합 · 실제 업무 시간 아님</dd></div>
  <div><dt>입력 실패</dt><dd class="num">${m.input_failures}<small>건</small></dd><dd class="sub">잘못된 자료·토큰·공개 수신 경로 거부 누계</dd></div></dl>
  <div class="two">
  <figure class="fig"><figcaption><span class="fig-no">그림 1</span><strong>날짜별 새 카드</strong><span class="fig-sub">28일째부터 · 색은 카드 종류</span></figcaption>${dailyCards(cards, {w: half, today})}</figure>
  <figure class="fig"><figcaption><span class="fig-no">그림 2</span><strong>시간대별 새 카드</strong><span class="fig-sub">옅은 바탕: 밤 22~6시</span></figcaption>${hourly(cards, {w: half})}</figure></div>
  <div class="keys" aria-hidden="true">${['red', 'yellow', 'gray'].map(c => `<span><i class="sw seg-${c}"></i>${COLORS[c]} ${m.by_color[c] || 0}건</span>`).join('')}</div>
  <div class="two">
  <section class="block"><h2 class="sec-title">카드 종류별 수</h2>${kinds.length ? `<ul class="hbars">${kinds.map(([k, v]) => { const c = colorOf[k] || 'gray'; return `<li class="${c}"><span class="hb-label">${icon(c)}${e(k)}</span><span class="hb-track"><i data-w="${Math.round(v / top * 100)}"></i></span><strong class="num">${v}건</strong></li>`; }).join('')}</ul>` : '<div class="empty"><strong>카드 없음</strong></div>'}</section>
  <section class="block"><h2 class="sec-title">처리 흐름</h2><ol class="funnel">${funnel.map(([label, v], i) => `<li><span class="part-no">${i + 1}</span><span>${label}</span><span class="hb-track"><i data-w="${m.total ? Math.round(v / m.total * 100) : 0}"></i></span><strong class="num">${v}건</strong></li>`).join('')}</ol><p class="hint">전화 응답은 돌봄 완료 판정 아님 · 실제 건강·정서 개선, 현장 대응 시간·업무 절감 입증 아님</p><p class="hint">대기시간은 시연 시계 기준 · 투입시간: 확인 1분, 전화 시작·결과 각 1분, 판단 3분, 모의 조치 3분, 결과 기록 2분, 닫기 1분, 장비 점검 3분 · 입력 실패만 회차 간 누적</p></section></div>
  </main>`;
}
