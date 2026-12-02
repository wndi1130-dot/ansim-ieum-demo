import {escape as e, fmt, flag, icon, timeLabel, readable, modelChip, folds} from '../api.js';
import {spark, hourAxis, sparkKeys} from '../charts.js';
import {smsFold} from './alarm.js';
import {absenceBadge} from './absence.js';
import {checkOrder} from './checkorder.js';

const FLOW = ['new', 'review', 'calling', 'called', 'judged', 'acted', 'recorded', 'closed'];
const FLOW_GRAY = ['new', 'equipment', 'acted', 'recorded', 'closed'];
const LABELS = ['확인', '전화', '응답', '판단', '조치', '기록', '닫기'];
const LABELS_GRAY = ['점검 시작', '장비 점검', '기록', '닫기'];
// 긴급 짧은 처리: 확인 → 연락 → 메모 → 결과(조치 필요면 모의 조치) → 닫기. 옛 긴 단계로 들어간 긴급 카드는 옛 단계표를 쓴다.
const RED_STEP = {new: 0, review: 1, contacted: 2, noted: 3, needs_action: 3, restored: 4, handled: 4, closed: 5};
const LABELS_RED = ['확인', '연락', '메모', '결과', '닫기'];
const CONTACTS = ['안부전화 모의', '직접 확인 모의'];
const ACTIONS = ['방문 요청 모의', '보호자 연락 모의', '긴급 연계 모의', '추가 확인 계획 모의'];
const field = (label, values) => `<label class="field">${label}<select id="action-value">${values.map(v => `<option>${e(v)}</option>`).join('')}</select></label>`;
const shortRed = c => c.color === 'red' && c.state in RED_STEP && !c.call_result;

function steps(c) {
  const gray = c.color === 'gray', red = shortRed(c);
  const flow = gray ? FLOW_GRAY : FLOW, labels = red ? LABELS_RED : gray ? LABELS_GRAY : LABELS;
  const at = red ? RED_STEP[c.state] : Math.max(0, flow.indexOf(c.state));
  return `<ol class="steps" aria-label="처리 단계 ${Math.min(at, labels.length)} / ${labels.length} 완료">${labels.map((label, i) => `<li class="${i < at ? 'done' : i === at ? 'now' : ''}"${i === at ? ' aria-current="step"' : ''}><i aria-hidden="true"></i><span>${label}</span></li>`).join('')}</ol>`;
}

// 긴급 카드 메모와 결과 둘(이상 없음 · 원상 복귀 / 조치 필요). 쓰던 메모는 다시 그려도 남긴다.
function memoForm(c, draft) {
  const notes = c.notes?.length ? `<p class="hint">기록된 메모 <span class="num">${c.notes.length}</span>건 · 새 메모 없이 결과만 선택 가능</p>` : '';
  return `<label class="field memo">담당자 메모<textarea id="memo" data-id="${c.id}" rows="3" maxlength="300" placeholder="예: 안부전화 응답 · 넘어짐 없음">${e(draft)}</textarea></label>${notes}
  <div class="choice"><button type="button" class="primary wide" data-resolve="이상 없음 · 원상 복귀" data-id="${c.id}">${icon('check')}이상 없음 · 원상 복귀</button><button type="button" class="danger-line wide" data-resolve="조치 필요" data-id="${c.id}">${icon('red')}조치 필요 · 모의 조치 선택</button></div>`;
}

function next(c, h, draft) {
  const b = (action, label, cls = 'primary') => `<button type="button" class="${cls} wide" data-action="${action}" data-id="${c.id}">${label}</button>`;
  const box = (hint, body) => `<div class="next">${body}${hint ? `<p class="hint">${hint}</p>` : ''}</div>`;
  const red = shortRed(c);
  switch (c.state) {
    case 'new': return box('', b('claim', c.color === 'gray' ? '장비 점검 시작' : '담당자가 직접 확인', red ? 'danger' : 'primary'));
    case 'review':
      if (red) return box('', `<p class="contact-line">${icon('phone')}연락처 <span class="num">${e(h.phone)}</span> · 시연용</p><div class="choice">${CONTACTS.map((v, i) => `<button type="button" class="${i ? '' : 'danger '}wide" data-action="contact" data-value="${v}" data-id="${c.id}">${icon(i ? 'check' : 'phone')}${v}</button>`).join('')}</div>`);
      return box('', b('call', '안부전화 모의 시작'));
    case 'contacted': case 'noted': return box('메모와 결과 원장 기록 · 수정 불가', memoForm(c, draft));
    case 'restored': return box('평소 상태로 복귀 · 기록 보존', b('close', '확인 마치고 카드 닫기'));
    case 'needs_action': return box('모든 조치 모의 · 실제 연결 없음', field('모의 조치', ACTIONS) + b('act', '모의 조치 기록', 'danger'));
    case 'handled': return box('카드 닫은 뒤에도 기록 보존', b('close', '확인 마치고 카드 닫기'));
    case 'calling': return box('응답 결과 기록 · 돌봄 완료 판정 아님', field('합성 응답 결과', ['응답', '무응답', '거절', '청취 어려움', '기술 실패', '사람 연결 필요']) + b('call_result', '응답 결과 기록'));
    case 'called': return box('', field('담당자 판단', ['직접 확인 필요', '방문 확인 필요', '추가 관찰 계획', '긴급 연계 확인']) + b('judge', '판단 확정'));
    case 'judged': return box('모든 조치 모의 · 실제 연결 없음', field('모의 조치', ACTIONS) + b('act', '모의 조치 기록'));
    case 'equipment': return box('', b('equipment_check', '연결·배터리 점검 모의'));
    case 'acted': return box('결과 원장 기록 · 수정 불가', field('결과', c.color === 'gray' ? ['장비 점검 모의 완료'] : ['모의 조치 기록 완료', '후속 확인 계획 기록']) + b('record', '결과를 원장에 기록'));
    case 'recorded': return box('카드 닫은 뒤에도 기록 보존', b('close', '확인을 마치고 카드 닫기'));
    default: return `<div class="next done"><p class="closed-note">${icon('check')}${c.outcome === '이상 없음 · 원상 복귀' ? '원상 복귀 뒤 닫힘' : '결과 기록 후 닫힘'}</p><p class="hint"></p></div>`;
  }
}

function results(c) {
  const rows = [];
  if (c.contact) rows.push(['연락', c.contact, '합성 응답 · 실제 연결 없음']);
  if (c.call_result) rows.push(['전화 모의 결과', c.call_result, '응답은 돌봄 완료 판정 아님']);
  for (const note of c.notes || []) rows.push(['메모', note, '']);
  if (c.outcome) rows.push(['결과', c.outcome, c.outcome === '조치 필요' ? '' : '평소 상태로 복귀 · 기록 보존']);
  if (c.decision) rows.push(['담당자 판단', c.decision, '']);
  if (c.simulated_action) rows.push(['모의 조치', c.simulated_action, '실제 연결 없음']);
  if (c.result) rows.push(['기록', c.result, '']);
  return rows.length ? `<ul class="results">${rows.map(([k, v, s]) => `<li>${icon('check')}<span><strong>${e(k)}</strong> ${e(v)}${s ? `<small>${e(s)}</small>` : ''}</span></li>`).join('')}</ul>` : '';
}

// 판단 보조 의견: 카드별로 받은 의견과 상태 문장 펼침. 실시간 갱신으로 처리 줄을 다시 그려도 남긴다.
const advice = new Map();
export function setAdvice(id, value) {
  if (value) advice.set(id, value); else advice.delete(id);
}
export function foldAdvice(id, open) {
  if (advice.has(id)) advice.get(id).open = open;
}
// 보낸 질문 펼침 상태도 실시간 갱신으로 처리 줄을 다시 그려도 유지한다(B 에서 옮김).
export function foldAdviceQuestions(id, open) {
  if (advice.has(id)) advice.get(id).questionsOpen = open;
}

const questionText = q => (typeof q === 'string' ? q : q?.text || q?.id || '');

export function adviceBody(id) {
  const a = advice.get(id), head = '<h4>판단 보조 의견</h4>';
  if (!a) return `${head}<button type="button" data-advice="${id}">의견 받기</button><details class="disc" data-fold="advice"${folds.advice ? ' open' : ''}><summary>보내는 내용</summary><p>카드 근거만 담은 상태 문장 전송 · 이름·연락처·주소 제외 · 참고용</p></details>`;
  if (a.loading) return `${head}<p class="hint" role="status">의견 받는 중</p>`;
  const answers = a.answers.length ? `<dl class="advice-answers">${a.questions.map((q, i) => `<div><dt>${e(questionText(q))}</dt><dd>${e(a.answers[i])}</dd></div>`).join('')}</dl>` : '';
  const questions = a.questions.length ? `<details class="disc" data-advice-questions="${id}"${a.questionsOpen ? ' open' : ''}><summary>보낸 질문 ${a.questions.length}개</summary><ul class="advice-questions">${a.questions.map(q => `<li>${e(questionText(q))}</li>`).join('')}</ul></details>` : '';
  return `${head}<p class="advice-source" data-source="${e(a.source)}"><span class="tag">${e(a.label)}</span>${a.source === 'live' ? `<small>${e(a.model)}</small>` : ''}</p>${answers}
  <p class="hint">${a.fallback ? `외부 의견 대신 ${a.source === 'none' ? '의견 없음' : '모의 의견'} · ${e(a.fallback)} · ` : ''}참고용 · 결정과 연락은 담당자 · 자동 조치 없음</p>
  <details class="disc" data-advice-state="${id}"${a.open ? ' open' : ''}><summary>보낸 상태 문장</summary><p>${e(a.state)}</p></details>${questions}`;
}

// 확인 근거 첫 줄은 짧게: 끝의 「· 담당자 확인 필요」(카드 종류와 단추가 이미 말함)만 떼고 전체 문장은 title 에 남긴다.
const briefReason = reason => String(reason ?? '').replace(/ · 담당자 확인 필요$/, '');

function detail(c, data, draft) {
  const h = data.households[c.hid - 1];
  const sms = c.color === 'red' ? `<section class="sms-log">${smsFold(c, data, 'qsms')}</section>` : '';
  return `<article class="qcard" aria-labelledby="q-title" data-color="${c.color}" data-state="${c.state}"><div class="qhead"><div class="qflags">${flag(c.color)}<span class="status s-${c.state}">${e(c.state_label)}</span>${modelChip(c)}${c.demo ? '<span class="src demo">시연 샘플 · 합성 신호</span>' : ''}</div><h3 id="q-title">${c.name} · ${e(c.title)}</h3><p class="qmeta">${e(h.region)} · ${e(h.age_band)}${h.persona ? ` · ${e(h.persona)}` : ''}</p><p class="qmeta num">처음 ${timeLabel(c.first_h)} · 마지막 ${timeLabel(c.last_h)} · 신호 ${c.signals}묶음</p><p class="qabsence">${absenceBadge(data.absences?.[c.hid])}<button type="button" class="small ghost" data-absence-open="${c.hid}">부재 등록</button></p></div>
  ${steps(c)}${checkOrder(c)}${next(c, h, draft)}${results(c)}${sms}
  <section class="why"><h4>확인 근거</h4><p class="reason" title="${e(c.reason)}">${e(briefReason(c.reason))}</p><div class="why-chart">${spark(c, {w: 280, h: 86, big: true})}${hourAxis()}</div>${sparkKeys(c.color)}<dl class="evidence">${Object.entries(c.evidence).map(([k, v]) => `<div><dt>${e(k)}</dt><dd>${e(readable(v))}</dd></div>`).join('')}<div><dt>묶인 원신호</dt><dd class="num">${fmt(c.raw_count)}개</dd></div><div><dt>비교 기준</dt><dd>앞 ${c.baseline.days}일 같은 시간대</dd></div></dl></section>
  <section class="unknown"><h4>모르는 것</h4><p>${e(c.unknown)}</p></section>
  <section class="advice" id="advice" data-card="${c.id}" aria-live="polite">${adviceBody(c.id)}</section>
  <button type="button" class="link-btn" data-household="${c.hid}">가구 상세와 원장 보기<span aria-hidden="true">→</span></button></article>`;
}

export function queue(data, selected, memo = {id: null, text: ''}) {
  const c = data.cards.find(card => card.id === selected);
  const yellow = data.cards.filter(card => card.color === 'yellow' && card.state === 'new');
  const working = data.cards.filter(card => !['new', 'closed'].includes(card.state));
  return `<div class="queue-head"><h2>처리 줄</h2></div>
  ${c ? detail(c, data, memo.id === c.id ? memo.text : '') : '<div class="empty pick"><strong>카드 선택</strong><span></span></div>'}
  <section class="bulk" aria-label="확인 필요 일괄 허가"><button type="button" data-bulk${yellow.length ? '' : ' disabled'}>${icon('yellow')}확인 필요 ${Math.min(yellow.length, 50)}건 일괄 허가</button></section>
  <section class="queue-history"><h3>진행 중 · <span class="num">${working.length}</span></h3>${working.slice(0, 10).map(card => `<button type="button" class="row ${card.color}" data-card="${card.id}">${icon(card.color)}<span>${card.name} · ${e(card.title)}</span><small>${e(card.state_label)}</small></button>`).join('')}</section>`;
}
