import {escape as e, icon, monthLabel} from '../api.js';
import {monthChart} from '../charts.js';

const select = (name, label, values, current) => `<label class="field">${label}<select name="${name}">${values.map(v => `<option${v === current ? ' selected' : ''}>${e(v)}</option>`).join('')}</select></label>`;

export function reportPage(r, width) {
  const chart = monthChart(r, width);
  const ml = monthLabel(r.month);
  const approved = Boolean(r.plan.approved);
  return `<main class="page report" id="main">
  <div class="print-only print-head"><strong>안심리듬 이음 · 월간 돌봄 리포트</strong><span>${r.name} · ${ml} · 시연용 합성 자료</span></div>
  <div class="page-head"><div><p class="eyebrow">돌봄 계획으로 잇는 월간 기록</p><h1 tabindex="-1">${r.name} · ${ml} 리포트</h1></div><div class="actions no-print"><label class="sr-only" for="report-month">보고 월</label><select id="report-month">${['2026-01', '2026-02', '2026-03'].map(m => `<option value="${m}"${m === r.month ? ' selected' : ''}>${monthLabel(m)}</option>`).join('')}</select><button type="button" data-print>인쇄</button><button type="button" data-household="${r.hid}">가구 상세</button></div></div>
  <dl class="kpis"><div><dt>수신 시간</dt><dd class="num">${r.hours}<small>시간</small></dd><dd class="sub">시연 시계까지 들어온 시간 줄</dd></div><div><dt>관측 불명</dt><dd class="num">${r.unknown_hours}<small>시간</small></dd><dd class="sub">평균 계산에서 뺀 시간</dd></div><div><dt>확인 카드</dt><dd class="num">${r.cards}<small>건</small></dd><dd class="sub">이 달에 생긴 카드</dd></div><div><dt>관측된 평균 움직임</dt><dd class="num">${r.activity_mean}<small>%</small></dd><dd class="sub">관측된 시간만으로 계산</dd></div></dl>
  <figure class="fig" aria-labelledby="month-title"><figcaption><span class="fig-no">그림 1</span><strong id="month-title">한 달 리듬 요약</strong><span class="fig-sub num">${chart.readout}</span></figcaption>
  <div class="chart-wrap">${chart.svg}</div>
  ${chart.notes.length ? `<ol class="chart-notes">${chart.notes.map(p => `<li class="${p.color}"><span class="part-no">${p.n}</span><span>${chart.month}월 ${p.day}일 · ${e(p.text)}</span></li>`).join('')}</ol>` : ''}
  <p class="hint">${r.hours ? '시연 시계까지 수신 자료 기준' : '이 달 재생 전'} · 막대: 0부터 날짜별 평균 움직임 · 점선: 이 달 평균 · 빗금: 관측 불명 시간 · 생활 신호만으로 수면·식사 섭취·건강 상태 확정 불가</p></figure>
  <section class="block plan" data-approved="${approved}" aria-labelledby="plan-title"><div class="ledger-head"><div><h2 id="plan-title" class="sec-title">맞춤돌봄 계획 제안</h2><p class="hint">담당자 수정·승인 · 실제 일정·연락 생성 없음</p></div><span class="status-badge ${approved ? 'ok' : 'wait'}">${icon(approved ? 'check' : 'yellow')}${approved ? '담당자 승인' : '승인 전 제안'}</span></div>
  <form id="plan-form" data-hid="${r.hid}" data-month="${r.month}" data-run="${r.run}"><div class="report-form"><label class="field">월 방문 횟수 제안<input type="number" name="visits" min="0" max="12" value="${r.plan.visits}" required></label>${select('meal', '식사 지원 제안', ['식사 준비 시간대 확인', '정기 안부 시 식사 계획 확인', '방문 때 식사 지원 희망 확인'], r.plan.meal)}${select('accompany', '병원 동행 제안', ['희망 여부 확인 후 동행 제안', '동행 일정 협의 제안', '현재 동행 제안 없음'], r.plan.accompany)}${select('night', '야간 확인 제안', ['야간 생활 일정 확인', '필요 시 야간 확인 계획 협의', '방문 때 야간 생활 확인'], r.plan.night)}</div>
  <p class="hint">제안 근거: 이 달의 생활 변화 카드 ${r.cards}건 · 관측 불명 ${r.unknown_hours}시간 · 외로움·우울 개선 보장 아님</p>
  <div class="report-actions no-print"><button type="submit" name="mode" value="draft">수정안 저장</button><button type="submit" name="mode" value="approve" class="primary"${r.hours ? '' : ' disabled'}>담당자 승인 기록</button></div></form></section>
  <div class="print-only sign"><span>담당자 확인</span><span class="line"></span><span>날짜</span><span class="line"></span></div>
  </main>`;
}
