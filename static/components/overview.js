import {escape as e, clock, duration, nowTime, ZONES, icon} from '../api.js';
import {matrix, matrixKeys} from '../charts.js';

const has = v => v !== null && v !== undefined;

// 전체 가구 한눈에: 오늘 리듬 줄 그림(정렬 바꾸기)과 가구별 오늘 숫자 표(모바일판은 표 없이)
// 크게 다른 칸 = 15분 칸 차이가 평소 폭의 2.5배 이상(줄 그림의 진한 표시와 같은 기준)
export function overviewPage(ov, data, ui, {table = true} = {}) {
  const list = ov.households;
  const high = list.filter(r => (r.dev || []).some(v => has(v) && Math.abs(v) >= 2.5)).length;
  const top = [...list].filter(r => has(r.score)).sort((a, b) => b.score - a.score)[0];
  const unknown = list.reduce((a, r) => a + (r.unknown_bins || 0), 0);
  const out = list.filter(r => r.zone_now === '-').length;
  const open = data.cards.filter(c => c.state !== 'closed');
  const sorted = [...list].sort((a, b) => (ui.sort === 'hid' ? a.hid - b.hid : (b.score ?? -1) - (a.score ?? -1) || a.hid - b.hid));
  const rows = sorted.map(r => {
    const h = data.households[r.hid - 1], s = r.summary || {};
    const cards = open.filter(c => c.hid === r.hid);
    return `<tr><td><button type="button" class="link" data-household="${r.hid}">${h.name}</button></td><td>${e(h.persona || '')}</td><td>${e(h.region)} · ${e(h.age_band)}</td><td>${r.zone_now ? e(ZONES[r.zone_now] || '') : '—'}</td><td class="num">${has(s.first_active) ? clock(s.first_active) : '—'}</td><td class="num">${has(s.mean) ? s.mean.toFixed(2) : '—'}</td><td class="num">${duration(s.out_minutes)}</td><td class="num">${duration(s.kitchen_minutes)}</td><td class="num">${s.bath_visits ?? '—'}회</td><td class="num">${duration(s.unknown_minutes)}</td><td class="num">${has(r.score) ? r.score.toFixed(2) : '—'}</td><td>${cards.length ? cards.slice(0, 3).map(c => icon(c.color)).join('') + (cards.length > 3 ? `<small>+${cards.length - 3}</small>` : '') : '<small class="muted">없음</small>'}</td></tr>`;
  }).join('');
  return `<main class="page overview" id="main">
  <div class="page-head"><div><p class="eyebrow">오늘 0시부터 <span class="num">${nowTime(ov.cursor)}</span>까지 · 15분 칸</p><h1 tabindex="-1">${data.households.length}가구 한눈에</h1></div><div class="actions"><div class="seg" role="group" aria-label="정렬"><button type="button" data-sort="score" class="${ui.sort !== 'hid' ? 'active' : ''}" aria-pressed="${ui.sort !== 'hid'}">다름 큰 순</button><button type="button" data-sort="hid" class="${ui.sort === 'hid' ? 'active' : ''}" aria-pressed="${ui.sort === 'hid'}">가구 번호 순</button></div><button type="button" data-nav="dashboard">확인 화면으로</button></div></div>
  <dl class="kpis"><div><dt>평소와 크게 다른 칸이 있는 가구</dt><dd class="num">${high}<small>가구</small></dd><dd class="sub">${top ? `다름이 가장 큰 곳 ${data.households[top.hid - 1].name} · ${top.score.toFixed(2)}` : '아직 비교할 칸 없음'}</dd></div><div><dt>지금 집 밖으로 보이는 가구</dt><dd class="num">${out}<small>가구</small></dd><dd class="sub">현관 밖 추정 · 외출 자체는 문제가 아님</dd></div><div><dt>관측 불명 칸</dt><dd class="num">${unknown}<small>칸</small></dd><dd class="sub">연결·센서 공백 15분 칸</dd></div><div><dt>열린 카드</dt><dd class="num">${open.length}<small>건</small></dd><dd class="sub">${['red', 'yellow', 'gray'].map(c => `<span class="cnt ${c}">${icon(c)}${open.filter(x => x.color === c).length}</span>`).join(' ')}</dd></div></dl>
  <figure class="fig matrix-fig big" aria-labelledby="ov-title"><figcaption><span class="fig-no">그림 1</span><strong id="ov-title">오늘 리듬과 평소와 다른 칸</strong><span class="fig-sub">다름 = 15분 칸별 (오늘 − 28일 가운데 값) ÷ 평소 폭의 평균</span></figcaption>
  ${matrix(ov, {households: data.households, cards: data.cards, absences: data.absences, sort: ui.sort === 'hid' ? 'hid' : 'score', rowClass: 'tall'})}${matrixKeys()}</figure>
  ${table ? `<section class="block"><h2 class="sec-title">가구별 오늘 숫자</h2><p class="hint">받은 시각까지 · 비교용 숫자 · 지역은 합성 배정값, 실제 주소 아님</p><div class="table-wrap"><table class="dense"><thead><tr><th>가구</th><th>생활 결</th><th>지역 · 연령</th><th>지금</th><th>첫 움직임</th><th>평균 움직임</th><th>집 밖</th><th>부엌</th><th>욕실</th><th>관측 불명</th><th>다름</th><th>열린 카드</th></tr></thead><tbody>${rows}</tbody></table></div></section>` : ''}
  </main>`;
}
