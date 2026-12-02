/* 화면 밝기(밝은 화면 · 어두운 화면). <head> 에서 스타일보다 먼저 읽어 첫 그림 전에 정한다.
   직접 고른 값(이 문서의 chosen · 저장되면 localStorage 'ansim-theme')이 있으면 그것, 없으면 기기 설정을 따르고 기기 설정이 바뀌면 바로 따라간다.
   저장이 막힌 창에서도 이 문서에서 고른 값은 chosen 으로 지킨다. 다른 탭에서 바꾸면(storage 이벤트) 따라가고, 값이 지워지면 기기 설정으로.
   단추(#theme-toggle)는 #app 밖(index.html)에 있어 화면을 다시 그려도 남는다. 누르기는 document 에서 받는다. */
(function () {
  'use strict';
  var KEY = 'ansim-theme';
  var BAR = { light: '#f7f6f2', dark: '#141816' };
  var root = document.documentElement;
  var scheme = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var still = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function saved() {
    try {
      var v = window.localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : null;
    } catch (e) { return null; }
  }
  function store(v) {
    try { window.localStorage.setItem(KEY, v); } catch (e) { /* 저장이 막힌 창: 이번 화면에만 적용 */ }
  }
  function system() { return scheme && scheme.matches ? 'dark' : 'light'; }

  function syncControls(theme) {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', BAR[theme]);
    var btn = document.getElementById('theme-toggle');
    if (btn) btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
  }
  function apply(theme) {
    root.setAttribute('data-theme', theme);
    syncControls(theme);
  }

  // 전환마다 번호를 올리고, 끝난 전환이 마지막 번호일 때만 'theming' 을 뗀다(앞 전환이 늦게 끝나도 뒤 전환의 표시를 지우지 않게).
  var turn = 0;
  function switchTo(next) {
    var reduce = still && still.matches;
    if (reduce || typeof document.startViewTransition !== 'function') { apply(next); return; }
    var mine = ++turn;
    root.classList.add('theming');
    var done = function () { if (mine === turn) root.classList.remove('theming'); };
    try {
      document.startViewTransition(function () { apply(next); }).finished.then(done, done);
    } catch (e) { done(); apply(next); }
  }

  var chosen = saved();   // 이 문서의 명시적 선택(null = 기기 설정 따름). 저장 성공 여부와 따로 둔다.
  apply(chosen || system());

  if (scheme) {
    var follow = function () { if (!chosen) apply(system()); };
    if (scheme.addEventListener) scheme.addEventListener('change', follow);
    else if (scheme.addListener) scheme.addListener(follow);
  }

  // 같은 출처의 다른 탭에서 바꾼 값: 화면·aria-pressed 를 같이 맞춘다. 지워졌으면(clear 포함) 기기 설정으로.
  window.addEventListener('storage', function (ev) {
    if (ev.key !== KEY && ev.key !== null) return;
    try { if (ev.storageArea && ev.storageArea !== window.localStorage) return; } catch (e) { return; }
    chosen = ev.key === KEY && (ev.newValue === 'light' || ev.newValue === 'dark') ? ev.newValue : null;
    apply(chosen || system());
  });

  document.addEventListener('click', function (ev) {
    var t = ev.target;
    var btn = t && t.closest ? t.closest('#theme-toggle') : null;
    if (!btn) return;
    var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    chosen = next;
    store(next);
    switchTo(next);
  });
  document.addEventListener('DOMContentLoaded', function () { syncControls(root.getAttribute('data-theme') || 'light'); });
})();
