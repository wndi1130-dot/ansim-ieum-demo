// 같은 출처의 합성 설정·재학습 결과·기술 흐름. 웹판과 모바일판 공용.
import {api, escape as e, flag, fmt, folds, timeLabel, ZONES} from '../api.js';

// 처음 여는 사람(심사·시연)이 먼저 볼 것은 설치에서 확인 카드까지의 기술 흐름이라 첫 탭으로 둔다.
const TABS = [['trace', '기술 흐름'], ['settings', '센서 설정'], ['learning', '누적 학습']];
const names = {speed_lo_ms: '낮은 속도', speed_hi_ms: '높은 속도', energy_hi: '에너지',
  bodymove_hi: '몸 움직임', csi_motion_lo: '낮은 움직임', csi_motion_hi: '높은 움직임', settle_s: '보정 대기'};
let current = null, active = 'trace', request = 0, drawFlow = false, drawnHid = null;
// 첫 화면은 기술 흐름 자료만 기다린다. 설정·학습은 그 탭을 처음 열 때 받고, 느리거나 실패해도 그 탭에만 「불러오는 중·실패·다시 시도」를 둔다.
const FIELD = {settings: 'control', learning: 'learning'};
const TAB_NAME = {settings: '센서 설정', learning: '누적 학습'};
const LOADERS = {
  settings: state => api(`/api/control/config?hid=${state.hid}`),
  // 학습 결과 파일이 없으면(404) 「결과 없음」 안내가 그 탭의 내용이다(다시 시도할 오류가 아님).
  learning: () => api('/api/learning').catch(error => { if (error.status === 404) return {error: error.message}; throw error; })
};
const number = v => v === null || v === undefined ? '평가 불가' : Number(v).toFixed(3);
const ci = range => range?.every(v => v !== null) ? `${number(range[0])}–${number(range[1])}` : '표본 부족';
const roomName = room => room ? `${room} · ${ZONES[room] || room}` : '미지정';

function field(spec) {
  const id = `cfg-${spec.target}-${spec.field}`;
  const attrs = `id="${id}" data-config-target="${e(spec.target)}" data-config-field="${e(spec.field)}"`;
  if (spec.type === 'room') return `<label class="lab-field" for="${id}"><span>room · 방 위치</span><select ${attrs}>${spec.choices.map(room => `<option value="${room || ''}"${spec.value === room ? ' selected' : ''}>${e(roomName(room))}</option>`).join('')}</select></label>`;
  return `<label class="lab-field" for="${id}"><span>${e(names[spec.field] || '설치 높이')} <small>${e(spec.field)}</small></span><input ${attrs} type="number" min="${spec.min}" max="${spec.max}" step="${spec.type === 'integer' ? 1 : 'any'}" value="${spec.value}" required><small>${spec.min}–${spec.max}${spec.field === 'install_height_m' ? 'm' : spec.field === 'settle_s' ? '초' : ` · 기준 ${spec.base} · 0.25~4배`} · ${e(spec.apply)}</small></label>`;
}

function preview(value, before) {
  return `<section class="lab-preview" aria-live="polite"><div><p class="eyebrow">같은 합성 입력 · 규칙 카드 재판단</p><strong id="lab-count" class="num">${value.count}<small>건</small></strong>${before ? `<span class="lab-delta">변경 전 ${before.count}건 → 변경 후 ${value.count}건</span>` : ''}</div><div class="lab-color-count">${['red', 'yellow', 'gray'].map(color => `${flag(color)} <strong class="num">${value.by_color[color] || 0}</strong>`).join(' ')}</div><p class="hint">${timeLabel(value.start_h)}–${timeLabel(value.end_h)} · 이후 수신 판단부터 적용 · 기존 긴급 기록 보존</p><details class="disc"><summary>같은 입력 확인</summary><code>${e(value.input_sha256)}</code></details></section>`;
}

function history(value) {
  return `<section class="lab-panel"><h2>설정 변경 기록 <span class="tag">${value.valid ? '해시 사슬 정상' : '해시 사슬 오류'}</span></h2><p class="hint">추가 전용 · 변경 담당자·실제 시각·이유·이전 값</p>${value.changes.length ? `<ol class="lab-audit">${value.changes.map(change => `<li><div><strong>설정 ${change.version}판 · ${e(change.actor)}</strong><time>${e(change.at)}</time></div><p>${e(change.note)}</p><details class="disc"><summary>이전 값 → 적용 값 · 기록 해시</summary><div class="lab-json"><pre>${e(JSON.stringify(change.before, null, 2))}</pre><pre>${e(JSON.stringify(change.after, null, 2))}</pre></div><p>앞 기록 <code>${e(change.previous)}</code></p><p>현재 기록 <code>${e(change.digest)}</code></p></details></li>`).join('')}</ol>` : '<p class="lab-empty">이 가구의 설정 변경 없음</p>'}</section>`;
}

function settings() {
  const c = current.control;
  return `<p class="lab-notice">가구 ${current.hid} 전용 설정 · 합성 장비 · 실제 수집기 연결 없음 · 자동 신고·출동 없음</p>
  ${preview(c.preview, c.before_preview)}
  <form id="lab-config" class="lab-panel"><div class="lab-section-head"><div><h2>가구별 민감도 <span class="tag">현재 ${c.sensitivity}배</span></h2><p class="hint">값이 작은 문턱일수록 높은 감도 · 낙상 상태 표시는 감도와 별도 유지</p></div><span class="tag">설정 ${c.version}판</span></div>
  <div class="lab-presets" role="group" aria-label="민감도 빠른 설정">${[.25, .5, 1, 2, 4].map(factor => `<button type="button" data-lab-sensitivity="${factor}">${factor === .25 ? '공사 중 · ' : ''}${factor}배</button>`).join('')}</div>
  <details class="lab-global disc" open><summary>전역 문턱 · 이 가구만 덮어쓰기</summary><div class="lab-fields">${c.fields.filter(f => f.target === 'global').map(field).join('')}</div></details>
  <h2 class="lab-device-title">기기별 방 위치·설치 높이</h2><div class="lab-devices">${Object.entries(c.config.devices).map(([id, device]) => `<fieldset><legend>${e(id)}</legend><span class="tag">${e(device.model)}</span>${c.fields.filter(f => f.target === id).map(field).join('')}${device.model !== 'MR60FDA2' ? '<p class="hint">높이 조정 대상 아님</p>' : ''}</fieldset>`).join('')}</div>
  <div class="lab-save"><label class="lab-field"><span>변경 담당자</span><input name="actor" value="담당자" maxlength="80" required></label><label class="lab-field lab-reason"><span>변경 이유</span><input name="note" maxlength="300" placeholder="옆집 공사 중 · 이 집만 민감도 낮춤" required></label><button class="primary" type="submit">설정 적용·카드 비교</button></div><p id="lab-message" role="status"></p></form>${history(c.history)}`;
}

function learningChart(result) {
  const segments = result.segments, W = matchMedia('(max-width: 720px)').matches ? 320 : 720;
  const H = 240, L = 46, R = 32, T = 20, B = 48;
  const x = i => L + i * (W - L - R) / Math.max(1, segments.length - 1);
  const y = value => T + (1 - value) * (H - T - B);
  const series = [['auroc', 'AUROC'], ['ap', 'AP']];
  return `<svg class="lab-learning-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="누적 기록별 다음 구간 AUROC·AP와 95% 불확실성 구간">${[0, .25, .5, .75, 1].map(v => `<g class="lab-grid"><path d="M${L} ${y(v)}H${W - R}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v.toFixed(2)}</text></g>`).join('')}${series.map(([key]) => `<g class="lab-series ${key}"><polyline points="${segments.map((s, i) => s[key] === null ? '' : `${x(i)},${y(s[key])}`).filter(Boolean).join(' ')}"/>${segments.map((s, i) => s[key] === null ? '' : `<circle cx="${x(i)}" cy="${y(s[key])}" r="4"/><title>${key} ${s[key]}</title>${s[`${key}_ci95`].every(v => v !== null) ? `<path class="lab-errorbar" d="M${x(i)} ${y(s[`${key}_ci95`][0])}V${y(s[`${key}_ci95`][1])}"/>` : ''}`).join('')}</g>`).join('')}${segments.map((s, i) => `<text class="lab-xlabel" x="${x(i)}" y="${H - 23}" text-anchor="middle">${s.train_day_end_exclusive}일 누적</text><text class="lab-xlabel" x="${x(i)}" y="${H - 6}" text-anchor="middle">${s.train_rows.toLocaleString()}표본</text>`).join('')}</svg>`;
}

function learning() {
  const r = current.learning;
  if (r.error) return `<section class="lab-panel"><h2>누적 학습 결과 없음</h2><p>${e(r.error)}</p></section>`;
  const v = r.summary, first = r.segments[0], last = r.segments[r.segments.length - 1];
  const status = current.trace?.risk?.status || '';
  // 화면에 내부 작업 이름(파일·실험 이름)을 내보내지 않는다. 계산 명령은 내려받는 JSON 에 남는다.
  const note = String(r.data_note || '').replace(/\s*\(sim\/richdata\.py\)/g, '');
  return `<section class="lab-panel"><div class="lab-section-head"><div><p class="eyebrow">합성 자료 기준 · 다시 계산 가능 · 합성 ${current.size}가구 · 현장 성능 아님</p><h2>같은 날 사건 분류(오프라인 재학습)</h2></div><a class="btn-link" href="/api/learning" download="learning_progress.json">계산 JSON</a></div><p class="lab-verdict"><strong>${e(v.verdict)}</strong> · AUROC 첫 구간 ${number(v.auroc_first)} → 마지막 구간 ${number(v.auroc_last)} · 표본 ${fmt(r.samples)} · 양성 ${fmt(r.positives)} · 95% 첫 ${ci(first?.auroc_ci95)} → 마지막 ${ci(last?.auroc_ci95)}</p><details class="disc lab-more" data-fold="lrule"${folds.lrule ? ' open' : ''}><summary>기준</summary><p class="hint">${e(r.target)}</p><p class="hint">라벨 창 · ${e(r.label_window)} · ${e(v.chance)}</p><p class="hint">${e(v.rule)}</p></details><div class="lab-chart-legend"><span class="auroc">● AUROC</span><span class="ap">● AP</span><span>세로 막대 · 가구 단위 95% 구간</span></div>${learningChart(r)}<p class="lab-notice">${e(r.caution)}</p></section>
  <div class="lab-segments">${r.segments.map((s, i) => `<article class="lab-panel lab-segment"><p class="eyebrow">${i + 1}구간 · ${s.eval_day_start + 1}~${s.eval_day_end_exclusive}일째 관측 평가</p><h2>앞 ${s.train_day_end_exclusive}일 기록으로 학습</h2><dl><div><dt>학습 라벨 확정</dt><dd>${s.train_label_end_exclusive}일째까지</dd></div><div><dt>평가 라벨 창 끝</dt><dd>${s.eval_label_end_exclusive}일째</dd></div><div><dt>학습 가구·가구일</dt><dd>${s.train_hids.length}가구 · ${fmt(s.train_rows)}표본 · 양성 ${fmt(s.train_positives)}</dd></div><div><dt>평가 가구·가구일</dt><dd>${s.eval_hids.length}가구 · ${fmt(s.eval_rows)}표본</dd></div><div><dt>평가 양성·음성</dt><dd>${fmt(s.eval_positives)} · ${fmt(s.eval_negatives)}</dd></div><div><dt>AUROC</dt><dd class="num">${number(s.auroc)} <small>95% ${ci(s.auroc_ci95)}</small></dd></div><div><dt>AP</dt><dd class="num">${number(s.ap)} <small>95% ${ci(s.ap_ci95)}</small></dd></div><div><dt>양성 비율</dt><dd class="num">${number(s.prevalence)}</dd></div><div><dt>유효 표본추출</dt><dd>${s.bootstrap_valid} / ${s.bootstrap_repetitions}</dd></div></dl></article>`).join('')}</div>
  <section class="lab-panel"><h2>7일 위험도 · ${e(status || '상태 없음')}</h2><p class="hint">봉인된 7일 위험도 모델 · 위 재학습 점수와 별도 · 가구 상세에서 확인 · 자동 판단 없음</p></section>
  <section class="lab-panel"><h2>다시 계산 근거</h2><p>${e(r.split)}</p><p class="hint">${e(r.sample_rule)} · 전체 ${fmt(r.samples)}표본 · 양성 ${fmt(r.positives)} · ${e(r.feature_rule)} · 정답의 입력 특성 사용 없음</p><p class="hint">${e(note)}</p><details class="disc"><summary>시드·입력 해시·생성 시각</summary><p>시드 ${r.seed} · ${e(r.created_at)}</p><code>${e(r.input_sha256)}</code><p class="hint">${e(r.timestamp_policy)} · 계산 명령과 세부 값은 내려받는 JSON 기록</p></details></section>`;
}

// 한눈 그림(기기 → 1초 → 1분 → 시간 줄 → 판단 → 카드): 아래 여섯 칸과 같은 자료의 값만 얹는다. 좁은 화면은 세 칸씩 두 줄.
// 처음 열 때(가구가 바뀔 때)만 차례로 그려지고, 시각을 바꿔 다시 그릴 때는 움직이지 않는다.
const GLYPHS = [
  '<rect x="-12" y="-7" width="9" height="14" rx="2.5"/><path d="M2 -5a7 7 0 0 1 0 10M7 -9a12 12 0 0 1 0 18"/>',
  '<g class="lf-cells"><rect x="-13" y="-7" width="5" height="5" rx="1.2"/><rect class="on" x="-6" y="-7" width="5" height="5" rx="1.2"/><rect class="on" x="1" y="-7" width="5" height="5" rx="1.2"/><rect x="8" y="-7" width="5" height="5" rx="1.2"/><rect class="on" x="-13" y="2" width="5" height="5" rx="1.2"/><rect x="-6" y="2" width="5" height="5" rx="1.2"/><rect x="1" y="2" width="5" height="5" rx="1.2"/><rect class="on" x="8" y="2" width="5" height="5" rx="1.2"/></g>',
  '<rect class="on" x="-13" y="-5" width="17" height="10" rx="3"/><rect x="-13" y="-5" width="26" height="10" rx="3"/>',
  '<g class="lf-cells"><rect class="on" x="-13" y="0" width="4" height="8" rx="1"/><rect class="on" x="-7.5" y="-5" width="4" height="13" rx="1"/><rect class="on" x="-2" y="-8" width="4" height="16" rx="1"/><rect x="3.5" y="3" width="4" height="5" rx="1"/><rect class="on" x="9" y="-3" width="4" height="11" rx="1"/></g>',
  '<rect class="band" x="-14" y="-3" width="28" height="9" rx="4.5"/><path d="M-13 3L-6 0L0 2L8 -8"/><circle class="alert" cx="8" cy="-8" r="2.6"/>',
  '<rect x="-12" y="-9" width="24" height="18" rx="4"/><path class="mark" d="M-7.5 -4.5v9"/><path d="M-2 -3h9M-2 2h6"/>'
];

function flowFigure(t, draw) {
  const wide = document.body.clientWidth, narrow = wide <= 720, cols = narrow ? 3 : 6, rows = 6 / cols;
  const W = narrow ? Math.max(288, wide - 92) : Math.min(1180, Math.max(720, wide - 190)), cw = W / cols, rh = 112, H = 100 + rh * (rows - 1);
  const m = t.minute, judged = t.findings.length + (t.models || []).length, card = t.cards[0];
  const nodes = [['기기', `${Object.keys(t.devices).length}대`], ['1초', `${t.seconds.length}칸`], ['1분', `${m.ok_s}/${m.n}초`],
    ['시간 줄', timeLabel(t.hour.h)], ['판단', `${judged}건`], ['카드', `${t.cards.length}장`]];
  const at = i => [Math.round(cw * (i % cols + .5)), 30 + rh * Math.floor(i / cols)];
  // 같은 줄은 곧은 선, 줄이 바뀌면 오른쪽 끝으로 나가 다음 줄 왼쪽 끝에서 들어온다.
  const links = nodes.slice(1).map((_, i) => {
    const [x1, y1] = at(i), [x2, y2] = at(i + 1);
    const d = y1 === y2 ? `M${x1 + 30} ${y1}H${x2 - 34}` : `M${x1 + 30} ${y1}H${W - 4}M4 ${y2}H${x2 - 34}`;
    return `<g class="lf-link" data-i="${i + 1}"><path pathLength="1" d="${d}"/><path class="lf-tip" d="M${x2 - 38} ${y2 - 4}l5 4l-5 4"/></g>`;
  }).join('');
  const body = nodes.map(([name, value], i) => {
    const [x, y] = at(i);
    return `<g transform="translate(${x} ${y})"><g class="lf-node${i === 5 && card ? ` ${card.color}` : ''}${i === 4 && !judged ? ' calm' : ''}" data-i="${i + 1}"><rect class="lf-tile" x="-24" y="-24" width="48" height="48" rx="13"/><g class="lf-glyph">${GLYPHS[i]}</g><text class="lf-name" y="46" text-anchor="middle">${name}</text><text class="lf-value" y="63" text-anchor="middle">${e(value)}</text></g></g>`;
  }).join('');
  return `<figure class="lab-flow${draw ? ' draw' : ''}"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${e(nodes.map(n => n.join(' ')).join(' → '))}">${links}${body}</svg></figure>`;
}

function trace() {
  const t = current.trace, h = t.hour, m = t.minute;
  const draw = drawFlow;
  drawFlow = false;
  const list = Object.entries(t.devices);
  const devices = list.map(([id, device]) => `<li><strong>${e(id)}</strong><span>${e(roomName(device.room))}${device.install_height_m ? ` · ${device.install_height_m}m` : ''}</span></li>`).join('');
  // 방마다 몇 대인지만 먼저 보이고, 기기 이름·높이는 세모 뒤에.
  const rooms = {};
  for (const [, device] of list) { const name = ZONES[device.room] || device.room || '미지정'; rooms[name] = (rooms[name] || 0) + 1; }
  const roomChips = Object.entries(rooms).map(([name, n]) => `<span>${e(name)} <b class="num">${n}</b></span>`).join('');
  // 긴 설명·원자료는 앱 전체와 같은 세모 뒤에(펼친 상태는 api.js folds 가 기억해 시각을 바꿔도 그대로).
  const fold = (key, label, inner) => `<details class="disc lab-more" data-fold="${key}"${folds[key] ? ' open' : ''}><summary>${label}</summary>${inner}</details>`;
  // 부재 등록 기간의 집에 없음 판단은 카드 없이 보류: 판단은 그대로 보이고 보류 까닭(서버 글)을 함께 적는다.
  const findings = t.findings.length ? t.findings.map(c => `<li${c.held ? ' class="held"' : ''}>${flag(c.color)}<strong>${e(c.title)}</strong><span>${e(c.reason)}</span>${c.held ? `<span class="held-tag">${e(c.held)}</span>` : ''}</li>`).join('') : '<li>이 시간 줄의 규칙 카드 없음</li>';
  // 리듬 모델 판단(분 단위 자료만)도 수신과 같은 가르기 결과: 카드로 안 낸 것은 까닭(부재 보류 · 같은 시간 규칙 카드 · 감도)을 함께.
  const skipped = c => c.held || (c.covered ? '같은 시간 규칙 카드가 같은 일' : '감도 설정으로 거름');
  const models = (t.models || []).map(c => `<li${c.card ? '' : ' class="held"'}>${flag(c.color)}<strong>${e(c.title)}</strong><span>${e(c.reason)}</span>${c.card ? '' : `<span class="held-tag">${e(skipped(c))}</span>`}</li>`).join('');
  const away = t.absence ? `<p class="lab-absence">이 시각은 부재 등록 기간 · ${e(t.absence.label)} · 외출 카드만 쉼</p>` : '';
  // 기본 시각은 서버가 고른 이 가구의 최근 카드 시각. 다른 카드 시각은 단추 한 번으로.
  const focus = `<div class="lab-focus"><span class="tag">${e(t.focus.reason)} · ${timeLabel(t.focus.h)}</span>${t.focus.card_hours.length ? `<span class="lab-hours" role="group" aria-label="이 가구 카드 생긴 시각">카드 시각${t.focus.card_hours.map(x => `<button type="button" data-trace-hour="${x}" aria-pressed="${x === h.h}">${timeLabel(x)}</button>`).join('')}</span>` : '<span class="hint">이 가구 카드 없음 · 다른 시연 가구 선택</span>'}</div>`;
  return `<section class="lab-panel"><div class="lab-section-head"><div><h2>가구 ${current.hid} · 설치에서 확인 카드까지</h2></div><form id="lab-trace-time"><label>시간 줄 <input name="h" type="number" min="0" max="${current.cursor}" value="${h.h}" required></label><button type="submit">흐름 보기</button></form></div>${focus}${flowFigure(t, draw)}<p class="lab-notice">카메라 없음 · 합성 자료 · 모의 조치 · 자동 신고·출동 없음</p>${fold('tnote', '기준', `<p class="hint">같은 가구·같은 수신 시각 · 설정 ${t.config_version}판 · ${e(t.seconds_note)} · 판단 기준 앞 28일 분포와 같은 관측 비교</p>`)}
  <ol class="lab-chain"><li><span class="part-no">1</span><h3>기기 배치</h3><p class="lab-rooms">${roomChips}</p>${fold('tdev', `기기 ${list.length}대`, `<ul class="lab-placement">${devices}</ul>`)}</li><li><span class="part-no">2</span><h3>합성 초 슬롯</h3><div class="lab-seconds" role="img" aria-label="대표 첫 1분의 60개 합성 초 슬롯">${t.seconds.map(s => `<span class="${!s.online ? 'unknown' : s.fall ? 'fall' : s.moving ? 'moving' : 'still'}" title="${s.t}초 · ${!s.online ? '관측 불명' : s.fall ? '낙상 상태' : s.moving ? '움직임' : '움직임 없음'}"></span>`).join('')}</div><p class="hint lab-key"><i class="moving"></i>움직임<i class="fall"></i>낙상<i class="unknown"></i>관측 불명<em>독립 실측 아님</em></p></li><li><span class="part-no">3</span><h3>합성 분 칸</h3><dl class="lab-compact"><div><dt>합성 수신</dt><dd>${m.ok_s} / ${m.n}초</dd></div><div><dt>움직임</dt><dd>${m.moving_s ?? '관측 불명'}초</dd></div><div><dt>재실</dt><dd>${m.present_s ?? '관측 불명'}초</dd></div><div><dt>낙상 상태</dt><dd>${m.fall_s ?? '관측 불명'}초</dd></div></dl></li><li><span class="part-no">4</span><h3>시간 줄</h3><p class="num">${timeLabel(h.h)}</p><dl class="lab-compact"><div><dt>관측 분</dt><dd>${h.known_minutes} / 60</dd></div><div><dt>활동</dt><dd>${h.activity === null ? '관측 불명' : `${h.activity.toFixed(2)}%`}</dd></div><div><dt>민감도</dt><dd>${t.sensitivity}배</dd></div></dl>${fold('tmin', '분 칸 부호', `<code class="lab-minute-code">${e(h.minutes || '')}</code>`)}</li><li><span class="part-no">5</span><h3 title="앞 28일 분포와 같은 관측 비교">모델 판단</h3>${away}<ul class="lab-findings">${findings}</ul>${models ? `<ul class="lab-findings" aria-label="리듬 모델 판단">${models}</ul>` : ''}<p class="hint">${t.risk?.status ? `7일 위험도 ${e(t.risk.status)}` : '7일 위험도 상태 없음'} · 참고용</p></li><li><span class="part-no">6</span><h3>확인 카드</h3>${t.cards.length ? t.cards.map(c => `<div class="lab-card">${flag(c.color)}<strong>${e(c.title)}</strong><button type="button" data-open-card="${c.id}">처리 줄에서 보기</button></div>`).join('') : '<p>이 시간 줄에서 이어진 저장 카드 없음</p>'}<p class="hint">사람 확인 뒤 모의 연락·메모·원상 복귀</p><button type="button" data-nav="dashboard">긴급 확인 화면</button></li></ol></section>`;
}

function pending(key) {
  const failed = current.failed[key];
  if (failed) return `<section class="lab-panel" role="alert"><h2>${TAB_NAME[key]} 불러오기 실패</h2><p>${e(failed)}</p><button type="button" data-lab-retry="${key}">다시 시도</button></section>`;
  return `<section class="lab-panel" aria-busy="true"><p class="hint">${TAB_NAME[key]} 불러오는 중</p></section>`;
}

function body() {
  if (active === 'trace') return trace();
  if (!current[FIELD[active]]) return pending(active);
  return active === 'learning' ? learning() : settings();
}

function repaint() {
  const el = document.querySelector('#lab-body');
  if (el) el.innerHTML = body();
}

// 탭 자료 하나를 받는다(이미 있거나 받는 중이면 그대로). 받은 뒤 이 화면(가구)이 그대로이고 그 탭을 보고 있을 때만 다시 그린다.
function loadTab(state, key) {
  const loader = LOADERS[key];
  if (!loader || state[FIELD[key]] || state.loading[key]) return;
  state.loading[key] = true;
  state.failed[key] = '';
  loader(state)
    .then(value => { state[FIELD[key]] = value; })
    .catch(error => { state.failed[key] = error.message || '불러오기 실패'; })
    .finally(() => {
      state.loading[key] = false;
      if (current === state && active === key) repaint();
    });
}

export async function labPage(hid, households, cursor) {
  const ticket = ++request;
  const technical = await api(`/api/technical?hid=${hid}`);
  if (ticket !== request) return '';
  drawFlow = drawnHid !== hid;   // 한눈 그림은 이 가구를 처음 열 때만 차례로 그린다
  drawnHid = hid;
  const state = current = {hid, cursor, control: null, trace: technical, learning: null, size: households.length, loading: {}, failed: {}};
  loadTab(state, active);   // 설정·학습 탭을 보던 중이면 그 탭 자료를 바로 받기 시작(기술 흐름이면 할 일 없음)
  return `<main id="main" class="page lab-page" data-lab-household="${hid}"><div class="page-head"><div><p class="eyebrow">합성 ${households.length}가구 · 담당자 기술 시연</p><h1 tabindex="-1">집마다 조정 · 기록마다 학습</h1></div><label class="lab-house">시연 가구<select id="lab-house">${households.map(h => `<option value="${h.hid}"${h.hid === hid ? ' selected' : ''}>${e(h.name)} · ${e(h.persona || h.routine)}</option>`).join('')}</select></label></div><div class="lab-tabs" role="tablist" aria-label="기술 시연">${TABS.map(([key, label]) => `<button type="button" role="tab" data-lab-tab="${key}" aria-selected="${active === key}" aria-controls="lab-body">${label}</button>`).join('')}</div><section id="lab-body" role="tabpanel">${body()}</section></main>`;
}

document.addEventListener('change', event => {
  if (event.target.id === 'lab-house') location.hash = `lab/${event.target.value}`;
});

document.addEventListener('click', event => {
  const tab = event.target.closest('[data-lab-tab]');
  if (tab && current) {
    active = tab.dataset.labTab;
    document.querySelectorAll('[data-lab-tab]').forEach(el => el.setAttribute('aria-selected', String(el === tab)));
    loadTab(current, active);
    repaint();
  }
  const retry = event.target.closest('[data-lab-retry]');
  if (retry && current) {
    loadTab(current, retry.dataset.labRetry);
    repaint();
    return;
  }
  const hour = event.target.closest('[data-trace-hour]');
  if (hour && current) {
    const form = document.querySelector('#lab-trace-time');
    form.elements.h.value = hour.dataset.traceHour;
    form.requestSubmit();
  }
  const preset = event.target.closest('[data-lab-sensitivity]');
  if (!preset || !current) return;
  const factor = Number(preset.dataset.labSensitivity);
  for (const spec of current.control.fields.filter(f => f.target === 'global' && f.base)) {
    document.querySelector(`#cfg-global-${spec.field}`).value = Number((spec.base / factor).toPrecision(12));
  }
  document.querySelector('#lab-config [name="note"]').value = factor < 1 ? '옆집 공사 중 · 이 집만 민감도 낮춤' : factor === 1 ? '평소 민감도 복귀' : '이 집의 확인 민감도 높임';
  document.querySelector('#lab-message').textContent = `${factor}배 선택 · 설정 적용 대기`;
});

document.addEventListener('submit', async event => {
  if (!['lab-config', 'lab-trace-time'].includes(event.target.id) || !current) return;
  event.preventDefault();
  const state = current;
  const form = event.target, button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    if (form.id === 'lab-trace-time') {
      // 시각을 빠르게 여러 번 고르면 마지막에 고른 시각의 답만 쓴다(늦게 온 앞 답이 덮지 않게, 가구 상세 dayGen 과 같은 방식).
      // 순번은 이 화면(가구) 상태에 붙여, 다른 가구 화면의 늦은 저장이 이 가구 조회를 버리게 하지 않는다.
      const seq = state.traceSeq = (state.traceSeq || 0) + 1;
      const trace = await api(`/api/technical?hid=${state.hid}&h=${Number(form.elements.h.value)}`);
      if (seq !== state.traceSeq) return;
      state.trace = trace;
    } else {
      const changes = [...form.querySelectorAll('[data-config-field]')].map(input => {
        const target = input.dataset.configTarget, field = input.dataset.configField;
        const value = field === 'room' ? input.value || null : Number(input.value);
        const before = target === 'global' ? state.control.config.global[field] : state.control.config.devices[target][field];
        return value === before ? null : {target, field, value};
      }).filter(Boolean);
      if (!changes.length) { document.querySelector('#lab-message').textContent = '변경 값 없음'; return; }
      state.control = await api('/api/control/config', {hid: state.hid, changes,
        actor: form.elements.actor.value, note: form.elements.note.value});
      const seq = state.traceSeq = (state.traceSeq || 0) + 1;   // 설정을 바꾸면 그 전에 보낸 시각 조회 답은 버린다
      const trace = await api(`/api/technical?hid=${state.hid}`);
      if (seq === state.traceSeq) state.trace = trace;
    }
    if (current === state) repaint();
  } catch (error) {
    if (current !== state) return;   // 다른 가구로 옮긴 뒤 도착한 앞 화면의 실패는 지금 화면에 적지 않는다
    const message = document.querySelector('#lab-message');
    if (message) message.textContent = error.message;
    else { const text = document.createElement('p'); text.setAttribute('role', 'alert'); text.textContent = error.message; form.append(text); }
  } finally { if (button.isConnected) button.disabled = false; }
});
