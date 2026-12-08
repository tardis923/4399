/* 全屏接力：在大厅点了全屏后，进游戏 / 回大厅都尽量保持全屏
   ① 大厅点了「全屏」之后再进游戏，走「全屏壳」：游戏装进铺满屏幕的 iframe，
      大厅这一页不动 → fullscreenElement 一直有效，换游戏不再掉全屏、也不用再点一下。
   ② 只有从「没全屏」的状态进游戏，才退回老办法：换页 + 一次点按接管 + 小提示条。 */
(function () {
  var KEY = 'hallFull';
  var HINT_TEXT = '轻触一下 · 进入全屏';
  var inFrame = false;
  try { inFrame = window.self !== window.top; } catch (e) { inFrame = true; }

  function isFs() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement ||
      document.mozFullScreenElement || document.msFullscreenElement);
  }
  function enter() {
    if (isFs()) return Promise.resolve(true);
    var el = document.documentElement;
    var fn = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
    if (!fn) return Promise.resolve(false);
    try {
      var p = fn.call(el, { navigationUI: 'hide' });
      if (p && p.then) return p.then(function () { return isFs(); }, function () { return false; });
      return Promise.resolve(isFs());
    } catch (e) { return Promise.resolve(false); }
  }
  function exit() {
    var fn = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen || document.msExitFullscreen;
    if (!fn) return;
    try {
      var p = fn.call(document);
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
  }
  function want() { try { return sessionStorage.getItem(KEY) === '1'; } catch (e) { return false; } }
  function setWant(v) { try { v ? sessionStorage.setItem(KEY, '1') : sessionStorage.removeItem(KEY); } catch (e) {} }

  ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'].forEach(function (ev) {
    document.addEventListener(ev, function () { setWant(isFs()); });
  });

  var hintEl = null;
  function showHint() {
    if (hintEl || isFs()) return;
    hintEl = document.createElement('div');
    hintEl.id = 'fsHint';
    hintEl.textContent = HINT_TEXT;
    hintEl.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:18px', 'transform:translateX(-50%)',
      'z-index:9999', 'padding:9px 18px', 'border-radius:20px',
      'font:800 14px/1.2 "Microsoft YaHei",system-ui,sans-serif', 'letter-spacing:1px',
      'color:#dff6ff', 'background:rgba(12,22,44,.86)', 'border:1px solid rgba(46,230,255,.5)',
      'box-shadow:0 8px 24px rgba(0,0,0,.55)', 'pointer-events:none', 'cursor:default',
      'transition:opacity .25s', 'opacity:0'
    ].join(';');
    document.body.appendChild(hintEl);
    requestAnimationFrame(function () { if (hintEl) hintEl.style.opacity = '1'; });
  }
  function hideHint() {
    if (!hintEl) return;
    var el = hintEl; hintEl = null;
    el.style.opacity = '0';
    setTimeout(function () { if (el && el.parentNode) el.parentNode.removeChild(el); }, 260);
  }

  var armed = false;
  function armGesture() {
    if (armed) return;
    armed = true;
    var go = function () {
      if (isFs()) { disarm(); return; }
      enter().then(function (ok) { if (ok) { hideHint(); disarm(); } });
    };
    var disarm = function () {
      document.removeEventListener('pointerdown', go, true);
      document.removeEventListener('touchstart', go, true);
      document.removeEventListener('keydown', go, true);
      armed = false;
    };
    document.addEventListener('pointerdown', go, true);
    document.addEventListener('touchstart', go, true);
    document.addEventListener('keydown', go, true);
    window.addEventListener('fullscreenchange', function () { if (isFs()) { hideHint(); disarm(); } });
    showHint();
  }

  /* ---------- 全屏壳：大厅里把游戏装进铺满全屏的 iframe ---------- */
  var frameEl = null;
  function openGame(url) {
    if (!isFs()) { location.href = url; return; }
    if (frameEl) { frameEl.src = url; return; }
    frameEl = document.createElement('iframe');
    frameEl.id = 'fsFrame';
    frameEl.setAttribute('allow', 'fullscreen; autoplay; clipboard-read; clipboard-write');
    frameEl.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;'
      + 'border:0;display:block;z-index:99998;background:#070b18';
    frameEl.src = url;
    document.body.appendChild(frameEl);
    document.body.style.overflow = 'hidden';
  }
  function closeGame() {
    if (!frameEl) return;
    var el = frameEl;
    frameEl = null;
    try { el.src = 'about:blank'; el.parentNode.removeChild(el); } catch (e) {}
    document.body.style.overflow = '';
  }
  window.addEventListener('message', function (e) {
    if (e.data && e.data.t === 'hallBack') closeGame();
  });

  window.FS = {
    inFrame: inFrame,
    is: isFs,
    enter: function () { setWant(true); return enter(); },
    exit: function () { setWant(false); exit(); },
    toggle: function () { if (isFs()) { setWant(false); exit(); } else { setWant(true); enter(); } },
    openGame: openGame,
    closeGame: closeGame,
    resume: function () {
      if (!want() || isFs()) return;
      enter().then(function (ok) {
        if (ok) return;
        armGesture();
      }, function () { armGesture(); });
    }
  };

  /* 游戏页被装进全屏壳时：不抢全屏、不弹提示，点「回游戏厅」通知外层收起 iframe */
  if (inFrame) {
    document.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== document.body) {
        if (t.id === 'btnHall' || (t.tagName === 'A' && /index\.html$/.test((t.getAttribute('href') || '').split('?')[0]))) {
          e.preventDefault();
          e.stopPropagation();
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
          try { parent.postMessage({ t: 'hallBack' }, '*'); } catch (err) {}
          return;
        }
        t = t.parentNode;
      }
    }, true);
    return;
  }

  function boot() { try { window.FS.resume(); } catch (e) {} }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
