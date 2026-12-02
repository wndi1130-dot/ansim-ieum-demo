// 첫 화면 한눈 그림: 한 가구의 하루 리듬 → 밤중에 평소 범위를 벗어남 → 확인 카드 → 담당자 확인.
// 그림은 이 파일, 움직임은 hero.css 의 한 바퀴(--hero-loop) 키프레임이 맡는다(타이머 없음).
// 기본 모양은 마지막 장면(확인 중)이라 움직임을 끈 화면·멈춘 화면만 봐도 이야기가 읽힌다.
import {icon} from '../api.js';

// 그림 좌표(viewBox 480×164): 6시에서 다음날 6시까지 24시간
const L = 4, R = 476, TOP = 20, BASE = 150;
const X = h => L + (h - 6) * (R - L) / 24;
const Y = v => BASE - v * (BASE - TOP);
const f1 = n => Math.round(n * 10) / 10;
const pt = ([x, y]) => `${f1(x)} ${f1(y)}`;

// 평소 범위(1시간마다 낮은 쪽·높은 쪽, 0~1, 앞 28일의 같은 시간대를 흉내 낸 합성값)
const LO = [.15, .35, .4, .3, .25, .3, .4, .3, .15, .2, .25, .35, .4, .3, .25, .15, .05, 0, 0, 0, 0, 0, 0, 0, .1];
const HI = [.45, .7, .75, .65, .6, .6, .75, .6, .45, .5, .6, .7, .75, .6, .55, .4, .25, .12, .08, .08, .08, .08, .08, .12, .4];
const at = (arr, h) => {
  const i = Math.min(23, Math.floor(h - 6)), t = h - 6 - i;
  return arr[i] + (arr[i + 1] - arr[i]) * t;
};

// 오늘 30분 칸(6시부터 새벽 4시까지 44칸). 새벽 1시 반에 띠 위로 벗어났다가 집 안 움직임이 끊긴다.
const MIX = [.55, .7, .4, .6, .5, .75, .35, .6, .45, .65, .5, .3];
const NIGHT = {39: .8, 40: .62, 41: .04, 42: 0, 43: 0};
const BINS = Array.from({length: 44}, (_, i) => {
  const h = 6 + i / 2 + .25;
  return NIGHT[i] ?? at(LO, h) + (at(HI, h) - at(LO, h)) * MIX[i % MIX.length];
});

// 꺾인 점들을 중점 곡선으로 부드럽게(띠 모양)
const curve = pts => pts.slice(1).map((p, i) => `Q${pt(pts[i])} ${pt([(pts[i][0] + p[0]) / 2, (pts[i][1] + p[1]) / 2])}`).join('') + `L${pt(pts.at(-1))}`;
const HOURS = Array.from({length: 25}, (_, i) => 6 + i);
const UP = HOURS.map(h => [X(h), Y(HI[h - 6])]);
const DOWN = HOURS.map(h => [X(h), Y(LO[h - 6])]).reverse();
const BAND = `M${pt(UP[0])}${curve(UP)}L${pt(DOWN[0])}${curve(DOWN)}Z`;
// 오늘 선은 콘솔의 작은 그래프처럼 계단 모양
const LINE = `M${pt([X(6), Y(BINS[0])])}H${f1(X(6.5))}` + BINS.slice(1).map((v, i) => `V${f1(Y(v))}H${f1(X(7 + i / 2))}`).join('');
const GRID = [12, 18, 24].map(h => `M${f1(X(h))} ${TOP}V${BASE}`).join('');
const WIN = {x: f1(X(25)), w: f1(X(28) - X(25)), y: TOP - 8, h: BASE - TOP + 8};

// 집 안 센서 넷(카메라 없음): 1박 동안 차례로 켜진다. 그림은 12×12 선.
const SENSORS = [
  ['움직임', '<circle cx="6" cy="2.4" r="1.2"/><path d="M6 4.2v3.4M6 7.6 4.2 10.6M6 7.6l1.8 3M3.8 5.6h4.4"/>'],
  ['문', '<path d="M3.2 10.6V1.6h5.6v9M1.6 10.6h8.8M7 6.2h.1"/>'],
  ['전력', '<path d="M6.8 1.2 3.2 6.6h2.9l-.9 4.2 3.6-5.4H5.9Z"/>'],
  ['레이더', '<path d="M2 10.4h.1M2 7.4a3 3 0 0 1 3 3M2 4.4a6 6 0 0 1 6 6M2 1.4a9 9 0 0 1 9 9"/>']
];
const STEPS = ['집 안 센서', '평소 범위', '확인 카드', '담당자 확인'];

export const hero = () => `<figure class="hero" aria-labelledby="hero-steps">
<div class="hero-stage" role="img" aria-label="가구 08 하루 리듬 · 밤중 외출 확인 카드 · 확인 중 · 안부전화 모의">
<div class="hero-panel" aria-hidden="true"><div class="hp-head"><strong>가구 08</strong><span>하루 리듬</span><span class="hp-sense">${SENSORS.map(([name, d]) => `<span><svg viewBox="0 0 12 12" focusable="false">${d}</svg>${name}</span>`).join('')}</span><span class="hp-keys"><span><i class="hk-line"></i>오늘</span><span><i class="hk-band"></i>평소 범위</span></span></div>
<svg class="hp-chart" viewBox="0 0 480 164" focusable="false"><path class="h-grid" d="${GRID}"/><path class="h-band" d="${BAND}"/><g class="h-win"><rect x="${WIN.x}" y="${WIN.y}" width="${WIN.w}" height="${WIN.h}"/><path class="h-cap" d="M${WIN.x} ${WIN.y + 1}h${WIN.w}"/></g><path class="h-base" d="M${L} ${BASE}H${R}"/><path class="h-line" pathLength="1" d="${LINE}"/><circle class="h-dot" cx="${f1(X(28))}" cy="${BASE}" r="4"/></svg>
<div class="hp-axis"><span>6시</span><span>12시</span><span>18시</span><span>0시</span><span>6시</span></div></div>
<div class="hero-alert" aria-hidden="true"><div class="ha-top"><span class="ha-flag">${icon('red')}긴급 확인</span><span class="num">02:30</span></div><strong class="ha-title">가구 08 · 밤중 외출 확인</strong><span class="ha-why">밤중 현관 열림 뒤 집 안 재실 없음</span><div class="ha-act"><span class="ha-btn">지금 확인</span><span class="ha-calm">${icon('check')}확인 중 · 안부전화 모의</span><i class="ha-touch"></i></div></div>
</div>
<figcaption><ol class="hero-steps" id="hero-steps" aria-label="신호에서 담당자 확인까지">${STEPS.map((name, i) => `<li><span class="hs-no">${i + 1}</span><span class="hs-name">${name}</span></li>`).join('')}</ol></figcaption>
</figure>`;
