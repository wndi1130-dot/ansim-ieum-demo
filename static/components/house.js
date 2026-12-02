// 가구 상세 그림 2: 집 모형으로 그날 다시 보기. 그날 분 단위 자료(머문 곳·움직임·현관 문·욕실 문·레이더 낙상 표시·전력)를
// 아이소메트릭 집 모형 위 사람과 센서로 보인다. 모형 그림은 tools/house_build.mjs 가 미리 만든 static/house/house-N.svg 이다.
// <house-3d data-key="가구/날"> 가 화면에 들어오면 저절로 그림을 붙인다. 그림 1과 함께 다시 그려져도 보던 시각을 이어 간다.
import {iso, translateAlong, depthOf, pathOf, ring} from '../vendor/anatomy/iso-kit.mjs';
import {model, LAYOUT_OF, PLACE_OF} from '../house/model.mjs';
import {escape as e, clock, duration, icon, ZONES} from '../api.js';

const DAYS = new Map(), VIEW = new Map(), SVGS = new Map();
let meta = null;
const getMeta = () => (meta ??= fetch(new URL('../house/house.json', import.meta.url)).then(r => { if (!r.ok) throw new Error('house.json'); return r.json(); }));
const getSvg = i => {
  if (!SVGS.has(i)) SVGS.set(i, fetch(new URL(`../house/house-${i}.svg`, import.meta.url)).then(r => { if (!r.ok) throw new Error('svg'); return r.text(); }));
  return SVGS.get(i);
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// 숨김은 SVG display 속성으로 한다(화면 보안 규칙이 인라인 style 을 막는다).
const show = (el, on) => { const v = on ? 'inline' : 'none'; if (el.getAttribute('display') !== v) el.setAttribute('display', v); };
const SPEED = 24; // 재생: 1초에 24분(하루 1분)
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// 그날 자료를 분마다 꺼내 쓰기 좋게 미리 셈: 같은 곳에 머문 시작 분, 마지막 문 신호, 침실에서 누워 있음
function timeline(d) {
  const zones = d.zones || '', minutes = d.minutes || '', ch = d.channels || {}, n = zones.length;
  const runStart = new Int32Array(n), lastDoor = new Int32Array(n), lastBath = new Int32Array(n), lying = new Uint8Array(n);
  let door = -1, bath = -1;
  for (let i = 0; i < n; i++) {
    runStart[i] = i && zones[i] === zones[i - 1] ? runStart[i - 1] : i;
    if (ch.door?.[i] === '1') door = i;
    if (ch.bath_door?.[i] === '1') bath = i;
    lastDoor[i] = door;
    lastBath[i] = bath;
  }
  // 침실에서 앞뒤 3분 움직임 평균이 1.2 이하면 누워 있는 것으로 그린다(한두 분 흔들림으로 깜빡이지 않게).
  for (let i = 0; i < n; i++) {
    if (zones[i] !== 'B') continue;
    let sum = 0, cnt = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++) if (zones[j] === 'B' && minutes[j] !== '.') { sum += Number(minutes[j]); cnt++; }
    lying[i] = cnt && sum / cnt <= 1.2 ? 1 : 0;
  }
  const falls = [];
  for (let i = 0; i < n; i++) if (ch.fall?.[i] === '1' && ch.fall?.[i - 1] !== '1') falls.push(i);
  return {n, zones, minutes, ch, runStart, lastDoor, lastBath, lying, falls};
}

// 처음 보일 시각: 오늘이면 받은 마지막 분, 지난날이면 첫 낙상 표시 → 그날 첫 카드 → 8시
function firstMinute(d, tl) {
  if (!tl.n) return 0;
  if (d.day === d.today) return tl.n - 1;
  if (tl.falls.length) return tl.falls[0];
  const c = (d.cards || []).find(c => c.first_h >= d.day * 24);
  return clamp(c ? (c.first_h - d.day * 24) * 60 : 480, 0, tl.n - 1);
}

// 넘어진 사람을 그 방 안에 눕힐 자리(몸 길이 약 1.4m): 넓은 방은 x 축, 좁은 방은 y 축
function lieSpot(layout, p) {
  const r = layout.rooms.find(r => r.id === p.room);
  if (r.w >= 160) return {axis: 'x', x: clamp(p.x, r.x + 80, r.x + r.w - 64), y: clamp(p.y, r.y + 28, r.y + r.d - 28)};
  return {axis: 'y', x: clamp(p.x, r.x + 28, r.x + r.w - 28), y: clamp(p.y, r.y + 80, r.y + r.d - 64)};
}

function stateAt(tl, layout, t) {
  const i = clamp(Math.floor(t), 0, Math.max(0, tl.n - 1)), z = tl.zones[i] ?? '.', a = tl.minutes[i];
  const act = a === undefined || a === '.' ? null : Number(a);
  const s = {i, z, act, fall: tl.ch.fall?.[i] === '1', plug: tl.ch.plug?.[i] === '1', visible: false, pose: 'stand', moving: false};
  const key = PLACE_OF[z];
  if (!key) return s;
  const p = layout.places[key];
  s.visible = true;
  s.room = p.room;
  s.point = {x: p.x, y: p.y, z: 2.5};
  if (s.fall) {
    const spot = lieSpot(layout, p);
    s.pose = `lie-${spot.axis}`;
    s.point = {x: spot.x, y: spot.y, z: 2.5};
  } else if (z === 'B' && tl.lying[i]) {
    const b = layout.bed;
    s.pose = 'lie-y';
    s.onBed = true;
    s.point = {x: b.x + b.w / 2, y: b.y + b.d / 2 + 8, z: 48};
  } else if (!reduced() && i + 1 < tl.n) {
    // 다음 분에 다른 곳이면 이 분의 뒤쪽 65% 동안 문·통로를 거쳐 걸어간다.
    const next = PLACE_OF[tl.zones[i + 1]], f = t - i;
    if (next && next !== key && f > .35) {
      const u = (f - .35) / .65, k = u * u * (3 - 2 * u);
      const q = model.along(model.route(layout, p, layout.places[next]), k);
      s.point = {x: q.x, y: q.y, z: 2.5};
      s.moving = true;
      s.room = model.roomAt(layout, q.x, q.y)?.id ?? p.room;
    }
  }
  return s;
}

function sentence(s, tl) {
  const at = clock(s.i), where = ZONES[s.z] || '관측 불명';
  let what;
  if (s.fall) what = '레이더 낙상 표시 · 바로 확인할 순간';
  else if (s.z === '-') what = tl.lastDoor[s.i] >= 0 && tl.lastDoor[s.i] >= tl.runStart[s.i] - 1 ? `${clock(tl.lastDoor[s.i])} 현관 문 열림 뒤 ${duration(s.i - tl.runStart[s.i] + 1)}째` : `${duration(s.i - tl.runStart[s.i] + 1)}째`;
  else if (s.z === '.') what = '신호 없음 · 장치가 끊겼거나 레이더가 못 보는 곳';
  else if (s.z === 'T') what = `${duration(s.i - tl.runStart[s.i] + 1)}째 · 욕실 문 센서로 앎`;
  else if (s.pose === 'lie-y' && s.onBed) what = '누워 있음';
  else if (s.moving) what = '옮겨 가는 중';
  else what = s.act === null ? '움직임 모름' : s.act === 0 ? '가만히 있음' : `움직임 ${s.act}/9`;
  return `${at} · ${where} · ${what}${s.plug ? ' · 전력 사용 중' : ''}`;
}

// 슬라이더 아래 띠: 머문 곳 색, 낙상 표시(붉은 칸), 현관 문 신호(짧은 눈금)
function strip(tl) {
  let g = '', start = 0;
  for (let i = 1; i <= tl.n; i++) {
    if (i < tl.n && tl.zones[i] === tl.zones[start]) continue;
    const z = tl.zones[start], cls = z === '.' ? 'z-unk' : z === '-' ? 'z-out' : `z-${z}`;
    g += `<rect class="zone ${cls}" x="${start}" y="0" width="${Math.max(1, i - start)}" height="10"/>`;
    start = i;
  }
  for (let i = 0; i < tl.n; i++) {
    if (tl.ch.door?.[i] === '1') g += `<rect class="h3-tick door" x="${i - .5}" y="0" width="2" height="10"/>`;
    if (tl.ch.fall?.[i] === '1') g += `<rect class="h3-tick fall" x="${i}" y="0" width="1.4" height="10"/>`;
  }
  return `<svg class="h3-strip" viewBox="0 0 1440 10" preserveAspectRatio="none" aria-hidden="true" focusable="false">${g}<line class="h3-cursor" x1="0" x2="0" y1="-2" y2="12"/></svg>`;
}

export function houseFigure(day) {
  const key = `${day.hid}/${day.day}`;
  DAYS.set(key, day);
  const layout = model.layouts[LAYOUT_OF[day.household?.housing] ?? 1], tl = timeline(day);
  const start = clamp(VIEW.get(key)?.minute ?? firstMinute(day, tl), 0, Math.max(0, tl.n - 1));
  const falls = tl.falls.length ? `<span class="h3-jumps">${tl.falls.slice(0, 4).map(i => `<button type="button" class="small" data-h3-jump="${i}">낙상 표시 ${clock(i)}</button>`).join('')}</span>` : '';
  return `<figure class="fig house-fig" aria-labelledby="house-title"><figcaption><span class="fig-no">그림 2</span><strong id="house-title">집 모형으로 다시 보기</strong><span class="fig-sub">${e(layout.name)} · 천장 60GHz 레이더 ${layout.radars}대 · 현관·욕실 문 센서</span></figcaption>
  <house-3d class="iso" data-theme="light" data-key="${key}" data-layout="${layout.index}">
  <div class="h3-art"><p class="h3-loading" role="status">집 모형 불러오는 중</p></div>
  ${tl.n ? `<div class="h3-bar"><button type="button" class="icon-btn h3-play" data-h3-play aria-label="재생">${icon('play')}</button><div class="h3-track"><input type="range" min="0" max="${tl.n - 1}" step="1" value="${start}" data-h3-time aria-label="그날의 시각" aria-valuetext="${clock(start)}">${strip(tl)}</div><output class="h3-clock num" data-h3-clock>${clock(start)}</output></div>
  <p class="h3-readout" data-h3-readout>${e(sentence(stateAt(tl, layout, start), tl))}</p>${falls}` : '<p class="hint">이날 수신 분 자료 없음</p>'}
  <span class="sr-only" role="status" aria-live="polite" data-h3-status></span></house-3d>
  <div class="keys" aria-hidden="true"><span><i class="k-here"></i>지금 머문 방</span><span><i class="k-seen"></i>레이더가 보는 바닥</span><span><i class="k-blind"></i>레이더가 못 보는 바닥</span><span><i class="k-door"></i>방금 신호 낸 문 센서</span><span><i class="k-fall"></i>낙상 표시</span><span class="sep"></span><span><i class="sw z-B"></i>침실</span><span><i class="sw z-L"></i>거실</span><span><i class="sw z-K"></i>부엌</span><span><i class="sw z-T"></i>욕실</span><span><i class="sw z-E"></i>현관</span><span><i class="sw z-out"></i>집 밖</span><span><i class="sw z-unk"></i>관측 불명</span></div>
  <p class="hint">그림용 집 구조·가구 배치 · 1분 레이더 관측 방의 대표 자리 표시, 실제 위치 아님 · 욕실·현관은 문 센서·다른 방 재실 없음으로 추정</p></figure>`;
}

class House3D extends HTMLElement {
  connectedCallback() {
    this.alive = true;
    this.setup().catch(() => {
      const art = this.querySelector('.h3-art');
      if (art) art.innerHTML = '<p class="h3-loading">집 모형 불러오기 실패 · 화면 새로고침 필요</p>';
    });
  }

  disconnectedCallback() {
    this.alive = false;
    this.stop();
    this.io?.disconnect();
    if (this.onVisibility) document.removeEventListener('visibilitychange', this.onVisibility);
  }

  async setup() {
    const key = this.dataset.key, d = DAYS.get(key);
    if (!d) return;
    const index = Number(this.dataset.layout), layout = model.layouts[index];
    const [m, text] = await Promise.all([getMeta(), getSvg(index)]);
    if (!this.alive) return;
    const art = this.querySelector('.h3-art');
    const vb = m.houses[index].viewBox;
    if (vb) art.style.aspectRatio = `${vb[2]} / ${vb[3]}`;
    art.innerHTML = text;
    const svg = art.querySelector('svg');
    const depth = svg.querySelector('[data-depth-layer]');
    this.r = {
      svg, depth, items: [...depth.children], order: '',
      person: svg.querySelector('[data-person]'), body: svg.querySelector('[data-person-body]'),
      poses: Object.fromEntries([...svg.querySelectorAll('[data-pose]')].map(el => [el.dataset.pose, el])),
      dot: svg.querySelector('[data-location-dot]'), ring: svg.querySelector('[data-fall-ring]'),
      wave: svg.querySelector('[data-wave]'), arc: svg.querySelector('[data-bath-arc]'), led: svg.querySelector('[data-plug-led]'),
      rooms: [...svg.querySelectorAll('[data-room]')], doors: [...svg.querySelectorAll('[data-door]')],
      open: Object.fromEntries([...svg.querySelectorAll('[data-leaf-open]')].map(el => [el.dataset.leafOpen, el])),
      closed: Object.fromEntries([...svg.querySelectorAll('[data-leaf-closed]')].map(el => [el.dataset.leafClosed, el]))
    };
    this.P = m.houses[index].P;
    this.layout = layout;
    this.tl = timeline(d);
    this.key = key;
    this.radar = Object.fromEntries(layout.sensors.filter(s => s.type !== '문 센서').map(s => [s.room, s]));
    this.bathDoor = layout.doors.find(x => x.id === 'bath-door');
    const slider = this.querySelector('[data-h3-time]');
    this.slider = slider;
    this.clockEl = this.querySelector('[data-h3-clock]');
    this.readout = this.querySelector('[data-h3-readout]');
    this.status = this.querySelector('[data-h3-status]');
    this.cursor = this.querySelector('.h3-cursor');
    this.play = this.querySelector('[data-h3-play]');
    this.minute = this.target = slider ? Number(slider.value) : 0;
    this.playing = false;
    this.clock = 0;
    this.visible = true;
    if (slider) {
      slider.addEventListener('input', () => { const v = Number(slider.value); this.setPlaying(false); this.jump(v); });
      slider.addEventListener('change', () => this.announce());
      this.play.addEventListener('click', () => this.setPlaying(!this.playing));
      this.querySelector('.h3-strip')?.addEventListener('pointerdown', ev => {
        const rect = ev.currentTarget.getBoundingClientRect();
        this.setPlaying(false);
        this.jump(clamp(Math.round((ev.clientX - rect.left) / rect.width * 1440), 0, this.tl.n - 1));
      });
      this.addEventListener('click', ev => {
        const b = ev.target.closest('[data-h3-jump]');
        if (!b) return;
        this.setPlaying(false);
        this.jump(Number(b.dataset.h3Jump));
        this.announce();
      });
    }
    this.io = new IntersectionObserver(entries => { this.visible = entries.at(-1).isIntersecting; this.kick(); }, {threshold: 0});
    this.io.observe(this);
    this.onVisibility = () => this.kick();
    document.addEventListener('visibilitychange', this.onVisibility);
    this.draw();
  }

  // 가까운 시각(20분 안)은 부드럽게 따라가고, 먼 시각은 바로 옮긴다.
  jump(minute) {
    this.target = minute;
    if (reduced() || Math.abs(minute - this.minute) > 20) this.minute = minute;
    this.kick();
  }

  setPlaying(on) {
    if (!this.tl?.n) return;
    if (on && reduced()) on = false;
    if (on && this.minute >= this.tl.n - 1) this.minute = this.target = 0;
    this.playing = on;
    if (this.play) {
      this.play.innerHTML = icon(on ? 'pause' : 'play');
      this.play.setAttribute('aria-label', on ? '멈춤' : '재생');
    }
    if (!on) this.announce();
    this.kick();
  }

  // 바뀐 상태를 바로 그리고, 재생·따라가기·물결이 남아 있으면 다음 화면 틀을 부른다.
  kick() {
    this.draw();
    if (this.frame || !this.alive || !this.visible || document.hidden) return;
    if (!this.playing && this.minute === this.target && !this.waving) return;
    this.last = 0;
    this.frame = requestAnimationFrame(now => this.tick(now));
  }

  stop() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  tick(now) {
    this.frame = 0;
    if (!this.alive || !this.visible || document.hidden) return;
    const dt = this.last ? Math.min((now - this.last) / 1000, 1 / 20) : 0;
    this.last = now;
    this.clock += dt;
    const end = this.tl.n - 1;
    if (this.playing) {
      this.minute = this.target = Math.min(end, this.minute + dt * SPEED);
      if (this.minute >= end) this.setPlaying(false);
    } else if (this.minute !== this.target) {
      this.minute += (this.target - this.minute) * (1 - Math.exp(-dt / .12));
      if (Math.abs(this.target - this.minute) < .01) this.minute = this.target;
    }
    this.draw();
    // 레이더 물결은 사람이 움직이는 동안 계속 흐른다. 멈춰 있고 움직임이 없으면 쉰다.
    if (!this.frame && (this.playing || this.minute !== this.target || this.waving)) this.frame = requestAnimationFrame(t => this.tick(t));
  }

  draw() {
    const r = this.r;
    if (!r) return;
    const tl = this.tl, P = this.P, s = stateAt(tl, this.layout, this.minute);
    VIEW.set(this.key, {minute: Math.round(this.minute)});
    this.dataset.state = s.fall ? 'fall' : s.z === '.' ? 'unknown' : s.z === '-' ? 'out' : 'in';
    // 사람
    show(r.person, s.visible);
    if (s.visible) {
      r.person.setAttribute('transform', translateAlong(P, [s.point.x, s.point.y, s.point.z]));
      for (const [name, el] of Object.entries(r.poses)) show(el, name === s.pose);
      r.body.setAttribute('transform', s.moving && !reduced() ? translateAlong(P, [0, 0, Math.abs(Math.sin(this.clock * 9)) * 2.2]) : '');
      show(r.ring, s.fall);
      show(r.dot, !s.fall && s.pose === 'stand' && Boolean(this.radar[s.room]));
      const keyNow = depthOf([s.point.x, s.point.y, 0], P) + (s.onBed ? 1 : 0);
      r.person.dataset.sort = String(keyNow);
      const ordered = [...r.items].sort((a, b) => Number(a.dataset.sort) - Number(b.dataset.sort));
      const order = ordered.map(el => (el === r.person ? '@' : el.dataset.object)).join('/');
      if (order !== r.order) { const frag = document.createDocumentFragment(); ordered.forEach(el => frag.append(el)); r.depth.append(frag); r.order = order; }
    }
    for (const el of r.rooms) el.toggleAttribute('data-here', s.visible && el.dataset.room === s.room);
    // 문: 현관 문은 신호 앞뒤 1분만 열린 자세, 욕실 문은 욕실에 있을 때 닫힌 자세. 센서는 신호 뒤 2분 동안 밝힌다.
    const doorOpen = s.i - tl.lastDoor[s.i] <= 1 && tl.lastDoor[s.i] >= 0;
    const nextDoor = s.i + 1 < tl.n && tl.ch.door?.[s.i + 1] === '1';
    if (r.open['entry-door']) { const open = doorOpen || nextDoor; show(r.open['entry-door'], open); show(r.closed['entry-door'], !open); }
    if (r.open['bath-door']) { const inside = s.z === 'T'; show(r.open['bath-door'], !inside); show(r.closed['bath-door'], inside); }
    for (const el of r.doors) {
      const last = el.dataset.door === 'entry-door' ? tl.lastDoor[s.i] : tl.lastBath[s.i];
      el.toggleAttribute('data-active', last >= 0 && s.i - last <= 2);
    }
    // 욕실 체류 계기: 문 위 원호가 60분에 한 바퀴
    if (r.arc && this.bathDoor) {
      const share = s.z === 'T' ? Math.min(1, (s.i - tl.runStart[s.i] + 1) / 60) : 0, d = this.bathDoor;
      const steps = Math.max(2, Math.ceil(share * 40) + 1);
      const pts = Array.from({length: steps}, (_, j) => { const a = -Math.PI / 2 + share * Math.PI * 2 * j / (steps - 1); return iso([d.x + 12 * Math.cos(a), d.y + 12 * Math.sin(a), 226], P); });
      r.arc.setAttribute('d', share > 0 ? pathOf(pts) : '');
    }
    if (r.led) r.led.setAttribute('opacity', s.plug ? '1' : '0');
    // 레이더 물결: 사람이 레이더 있는 방에서 움직이면 그 레이더에서 퍼진다(세기는 움직임 0~9).
    const radar = s.visible && this.radar[s.room];
    this.waving = Boolean(radar && s.act > 0 && !reduced());
    if (r.wave) {
      if (this.waving) {
        const phase = (this.clock * (.35 + s.act / 18)) % 1;
        r.wave.setAttribute('d', ring(radar.position[0], radar.position[1], 25 + phase * 230, 2.7, P, 72));
        r.wave.setAttribute('opacity', String((.12 + .3 * s.act / 9) * (1 - phase)));
      } else r.wave.setAttribute('opacity', '0');
    }
    // 글
    if (this.slider) {
      const text = sentence(s, tl), i = String(s.i);
      if (this.slider.value !== i && (this.playing || document.activeElement !== this.slider)) this.slider.value = i;
      this.slider.setAttribute('aria-valuetext', text);
      if (this.clockEl.textContent !== clock(s.i)) this.clockEl.textContent = clock(s.i);
      if (this.readout.textContent !== text) this.readout.textContent = text;
      this.cursor?.setAttribute('x1', String(this.minute));
      this.cursor?.setAttribute('x2', String(this.minute));
    }
  }

  announce() {
    if (!this.r || !this.status) return;
    this.status.textContent = sentence(stateAt(this.tl, this.layout, this.target), this.tl);
  }
}

if (!customElements.get('house-3d')) customElements.define('house-3d', House3D);
