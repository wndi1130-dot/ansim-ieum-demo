// 현장 시험 화면(읽기 전용). data/field/field_summary.json 의 값만 보여 준다.
// 숫자는 파일에 있는 값이고, 비율만 화면에서 계산하며 분모(초)를 함께 적는다.
import {escape as e, fmt, icon} from '../api.js';

// 「반영 전」처럼 아직 안 끝난 완료만 거름(「전원」 같은 낱말의 「전」은 상태 표시 아님).
const statusClass = status => (/미연결|옮기기 전/.test(status) ? 'pending' : (/완료/.test(status) && !/반영 전/.test(status) ? 'done' : 'progress'));
const percent = (value, total) => (total > 0 ? `${(value / total * 100).toFixed(1)}%` : '—');
const barWidth = (value, total) => (total > 0 ? Math.max(0, Math.min(100, value / total * 100)) : 0);

function deviceTable(site) {
  return `<div class="table-wrap"><table class="dense field-devices"><thead><tr><th>기기</th><th>이름</th><th>종류</th><th>전원</th></tr></thead><tbody>${site.devices.map(device => `<tr><td><code>${e(device.id)}</code></td><td>${e(device.label)}</td><td>${e(device.kind)}</td><td>${e(device.power)}</td></tr>`).join('')}</tbody></table></div>`;
}

function replay(replayCheck) {
  const total = replayCheck.seconds_total;
  return `<section class="block field-replay"><h2 class="sec-title">${e(replayCheck.title)}</h2>
  <p class="hint">${e(replayCheck.window)} · ${e(replayCheck.method)}</p>
  <p class="field-denom">분모 · 같은 녹화 <span class="num">${fmt(total)}</span>초</p>
  <p class="field-scope" role="note">같은 녹화 재처리 · 상태 초 인정 비율 · 낙상 탐지 정확도 아님${replayCheck.source?.collector_commit ? ` · 수집기 커밋 ${e(replayCheck.source.collector_commit)}` : ''}</p>
  ${replayCheck.devices.map(device => `<article class="field-bar" data-device="${e(device.id)}">
    <div class="fb-head"><strong>${e(device.label)}</strong><span class="num">프레임 ${fmt(device.frames)}</span></div>
    <div class="fb-row"><span class="fb-label">고치기 전</span><span class="hb-track before"><i data-w="${barWidth(device.before_counted_s, total)}"></i></span><span class="num fb-value">${fmt(device.before_counted_s)} / ${fmt(total)}초 · ${percent(device.before_counted_s, total)}</span></div>
    <div class="fb-row"><span class="fb-label">고친 수집기</span><span class="hb-track after"><i data-w="${barWidth(device.after_counted_s, total)}"></i></span><span class="num fb-value">${fmt(device.after_counted_s)} / ${fmt(total)}초 · ${percent(device.after_counted_s, total)}</span></div>
  </article>`).join('')}
  </section>`;
}

function findings(list) {
  return `<section class="block field-findings"><h2 class="sec-title">현장에서 찾은 것 → 바꾼 것</h2>
  <div class="table-wrap"><table class="dense"><thead><tr><th>날짜</th><th>기기</th><th>본 것</th><th>원인</th><th>바꾼 것</th><th>재확인</th><th>상태</th></tr></thead><tbody>${list.map(finding => `<tr><td data-label="날짜" class="num">${e(finding.date)}</td><td data-label="기기">${e(finding.device)}</td><td data-label="본 것">${e(finding.observed)}</td><td data-label="원인">${e(finding.cause)}</td><td data-label="바꾼 것">${e(finding.changed)}</td><td data-label="재확인">${e(finding.recheck)}</td><td data-label="상태"><span class="field-status ${statusClass(finding.status)}">${e(finding.status)}</span></td></tr>`).join('')}</tbody></table></div>
  </section>`;
}

export function fieldPage(data) {
  if (!data || data.error) {
    return `<main class="page field" id="main"><section class="state-error" role="alert"><h1 tabindex="-1">현장 요약 없음</h1><p>${e(data?.error || '읽을 수 있는 요약 파일 없음')}</p><div class="actions"><button type="button" class="primary" data-nav="dashboard">확인 화면으로</button></div></section></main>`;
  }
  const site = data.site || {}, replayCheck = data.replay_check || {};
  const devices = site.devices || [], list = data.findings || [], omitted = data.not_included || [];
  return `<main class="page field" id="main">
  <div class="page-head"><div><p class="eyebrow">읽기 전용 · 실측 기술 시험 요약</p><h1 tabindex="-1">현장 시험</h1></div><div class="actions"><button type="button" data-nav="dashboard">확인 화면으로</button></div></div>
  <p class="field-notice" role="note">${icon('check')}${e(data.notice)}</p>
  <dl class="kpis">
    <div><dt>시험 장소</dt><dd class="field-place">${e(site.place)}</dd><dd class="sub">어르신 가구 아님 · 연구자 본인 거주</dd></div>
    <div><dt>기간</dt><dd class="field-place num">${e(site.period)}</dd><dd class="sub">요약에 적힌 기록 기간</dd></div>
    <div><dt>수집기</dt><dd class="field-place">${e(site.collector)}</dd><dd class="sub">기기 고유 번호·망 주소는 요약에서 제외</dd></div>
    <div><dt>기기</dt><dd class="num">${devices.length}<small>대</small></dd><dd class="sub">요약에 적힌 기기 목록 수</dd></div>
  </dl>
  <section class="block"><h2 class="sec-title">기기</h2>${deviceTable(site)}</section>
  ${replay(replayCheck)}
  ${findings(list)}
  <section class="block"><h2 class="sec-title">이 요약에 없는 것</h2><ul class="field-omitted">${omitted.map(item => `<li>${e(item)}</li>`).join('')}</ul><p class="hint">실측 기술 시험은 합성 100가구 시연과 별개 · 사람의 시각별 재실·행동 기록 없음 · 현장 성능 수치 아님</p></section>
  </main>`;
}
