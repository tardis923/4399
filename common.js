/* ============================================================
   班级游戏厅 · 公共壳
   ------------------------------------------------------------
   负责：分栏（1~4 人）/ 选姓名（读 roster.json）/ 点击准备 / 3 秒倒计时 /
         计时 / 结算 / 成绩上传 / 排行榜 / 演示层 / 换一组
   游戏页只实现这几个钩子：boardHtml, build, start, tick, reset,
                            finishInfo, rankHead, rankRow, demo
   用法：Shell.init({ game:'xxx', title:'…', rounds:3, metric:'time'|'score', … })
   ============================================================ */
(function () {
  'use strict';

  const SB_URL = 'https://ixnuxflxdthnismazwvd.supabase.co/rest/v1';
  const SB_KEY = 'sb_publishable_GZaeyxzqRbkPMy8QkV5qlA_hT8tHsWs';
  const SEASON = '2026-2027';

  /* ---------- 待上传队列：传不上去先存本机，联网了再补 ---------- */
  var MQ = (function () {
    var KEY = 'moa_pending_scores_v1', MAXQ = 400;
    var read = function () {
      try { var a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; }
      catch (e) { return []; }
    };
    var write = function (a) { try { localStorage.setItem(KEY, JSON.stringify(a.slice(-MAXQ))); } catch (e) { } };
    var idOf = function (x) { return [x.game, x.session_id, x.player_name].join('|'); };

    function enqueue(payload, err) {
      if (!payload || !payload.session_id) return read().length;
      var list = read(), k = idOf(payload), old = null;
      for (var i = 0; i < list.length; i++) if (idOf(list[i].payload) === k) { old = list[i]; break; }
      if (old) { old.tries = (old.tries || 0) + 1; old.err = String(err || '').slice(0, 120); }
      else list.push({ payload: payload, at: Date.now(), tries: 1, err: String(err || '').slice(0, 120) });
      write(list);
      return list.length;
    }

    // 补传前先查重：上次可能写成功但没收到响应，免得重复上榜
    function alreadyThere(p) {
      var q = SB_URL + '/scores?select=session_id'
        + '&game=eq.' + encodeURIComponent(p.game)
        + '&session_id=eq.' + encodeURIComponent(p.session_id)
        + '&player_name=eq.' + encodeURIComponent(p.player_name) + '&limit=1';
      return fetch(q, { headers: { apikey: SB_KEY } }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (a) { return Array.isArray(a) && a.length > 0; });
    }

    var busy = false;
    function flush() {
      if (busy) return Promise.resolve(0);
      var list = read();
      if (!list.length) return Promise.resolve(0);
      busy = true;
      var done = {}, fail = 0, sent = 0;
      var chain = Promise.resolve();
      list.forEach(function (item) {
        chain = chain.then(function () {
          if (fail >= 2) return;                 // 网络整体不通就先停手
          return alreadyThere(item.payload).then(function (has) {
            if (has) { done[idOf(item.payload)] = 1; return; }
            return fetch(SB_URL + '/scores', {
              method: 'POST',
              headers: {
                apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY,
                'Content-Type': 'application/json', Prefer: 'return=minimal',
              },
              body: JSON.stringify(item.payload),
            }).then(function (r) {
              if (!r.ok) return r.text().then(function (t) { throw new Error('HTTP ' + r.status + ' ' + t.slice(0, 100)); });
              done[idOf(item.payload)] = 1; sent++;
            });
          }).catch(function (e) {
            fail++;
            item.tries = (item.tries || 0) + 1;
            item.err = String(e && e.message || '').slice(0, 120);
          });
        });
      });
      return chain.then(function () {
        write(read().filter(function (x) { return !done[idOf(x.payload)]; }));
        busy = false;
        if (sent) {
          console.info('[score] 已补传 ' + sent + ' 条');
          try {
            [].forEach.call(document.querySelectorAll('.b3'), function (el) {
              var t = el.textContent || '';
              if (t.indexOf('待补榜') >= 0 || t.indexOf('联网后补榜') >= 0) {
                el.textContent = t.replace(/已存本机，待补榜|已存本机，联网后补榜/, '已补传 ✓');
                el.style.color = '#7be495';
              }
            });
          } catch (e2) { }
        }
        return sent;
      });
    }

    function count() { return read().length; }
    return { enqueue: enqueue, flush: flush, count: count };
  })();

  window.addEventListener('online', function () { MQ.flush(); });
  setTimeout(function () { MQ.flush(); }, 2500);
  setInterval(function () { if (MQ.count()) MQ.flush(); }, 60000);
  const CLASS_CODE = (new URLSearchParams(location.search).get('c') || '').trim();
  // 本局几人：1~4，大厅机台按钮传过来的 n（页面可用 maxPlayers 再压上限）
  let PLAYER_N = Math.max(1, Math.min(4, Number(new URLSearchParams(location.search).get('n')) || 4));
  const PLAYER_NAMES = ['玩家 1', '玩家 2', '玩家 3', '玩家 4'];
  const TEACHER_NAME = '赵老师';
  const CLASS_LIST = ['三（1）','三（2）','四（1）','四（2）','五（1）','五（2）','六（1）'];
  const CLASS_HIDDEN = ['vip'];
  const PAGE_SIZE = 10;
  const NAME_PAGE = 20;
  const NAME_FIXED = 140;

  const app = {
    started: false, t0: 0, raf: 0, phase: 'ready',
    cdTimer: 0, sessionId: '', players: [],
  };
  let cfg = null;

  /* ---------------- 小工具 ---------------- */
  function uuid() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }
  const esc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  function fmt(ms) {
    const t = Math.max(0, ms) / 1000;
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return String(m).padStart(2, '0') + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
  }
  function fmtPrecise(ms) {
    const t = Math.max(0, Math.round(ms));
    const m = Math.floor(t / 60000);
    const s = Math.floor((t % 60000) / 1000);
    const q = t % 1000;
    return m + '分' + s + '秒' + String(q).padStart(3, '0') + '毫秒';
  }
  function dateFull(s) {
    const d = new Date(s);
    if (isNaN(d)) return '';
    const pad = n => String(n).padStart(2, '0');
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  const TAUNT_ROUND = (() => {
    try {
      const k = 'moa_taunt_round';
      const n = (Number(sessionStorage.getItem(k)) || 0) + 1;
      sessionStorage.setItem(k, n);
      return n;
    } catch (e) { return Math.floor(Date.now() / 1000); }
  })();
  const TAUNT_LOSE = ['别得意，我会把我失去的夺回来！', '我还没热身，等着瞧吧！', '什么！居然有人超过我？！', '我还没有发挥全部实力~'];
  const TAUNT_WIN = ['还是老师稳', '第一名，无可争议', '同学们，学着点', '宝刀未老', '这榜我先霸着', '同学们，努努力呀'];
  function teacherTag(name, rank) {
    if (String(name || '').trim() !== TEACHER_NAME) return '';
    const list = rank === 1 ? TAUNT_WIN : TAUNT_LOSE;
    const text = list[(TAUNT_ROUND + rank) % list.length];
    return '<span class="taunt ' + (rank === 1 ? 'win' : 'lose') + '">' + text + '</span>';
  }
  const maskName = n => { const s = String(n || ''); return s.length <= 1 ? (s || '—') : s[0] + '＊'; };

  /* ---------------- 面板骨架 ---------------- */
  const boardsEl = document.getElementById('boards');
  const statusEl = document.getElementById('status');

  // 回游戏厅：只在「准备」阶段露出来，开赛后自动隐藏，免得玩到一半误按
  const hallBtn = document.createElement('button');
  hallBtn.id = 'btnHall';
  hallBtn.textContent = '← 回游戏厅';
  hallBtn.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:45;'
    + 'font-size:15px;font-weight:800;letter-spacing:1px;padding:10px 18px;border-radius:12px;'
    + 'color:#cfe0ff;background:linear-gradient(180deg,#2b3358,#1d2340);border:1px solid #4b5f96;'
    + 'box-shadow:0 8px 22px #0009;cursor:pointer;';
  hallBtn.addEventListener('click', () => {
    location.href = 'index.html' + (CLASS_CODE ? '?c=' + encodeURIComponent(CLASS_CODE) : '');
  });
  document.body.appendChild(hallBtn);

  function makePlayer(i) {
    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.innerHTML = `
      <div class="boardwrap">
        <div class="stage">
          <div class="prog">${Array.from({ length: cfg.rounds }, (_, k) => `<div class="seg"><span>${k + 1}</span></div>`).join('')}</div>
          ${cfg.stageHtml ? cfg.stageHtml(i) : ''}
          <div class="badge"></div>
          <div class="namerow"><button class="pname name-slot">＋ 选姓名</button></div>
          <div class="count"></div>
        </div>
        <div class="${cfg.boardClass || 'gameboard'}">${cfg.boardHtml ? cfg.boardHtml(i) : ''}</div>
        <div class="cover"><button class="ready-btn">点击准备</button></div>
        <div class="namepop">
          <div class="namepop-head"><span>点自己的名字<i class="np-sub">名单由老师维护</i></span><button class="ghost namepop-x">关闭</button></div>
          <div class="namepop-list"></div>
          <div class="namepop-pager">
            <button class="pg-prev">上一页</button>
            <span class="pg-info">第 1 / 1 页</span>
            <button class="pg-next">下一页</button>
          </div>
        </div>
      </div>`;
    boardsEl.appendChild(panel);

    const boardEl = panel.querySelector('.' + (cfg.boardClass || 'gameboard'));
    const p = {
      i, panel, boardEl,
      stage: panel.querySelector('.stage'),
      readyBtn: panel.querySelector('.ready-btn'),
      cover: panel.querySelector('.cover'),
      countEl: panel.querySelector('.count'),
      segs: [...panel.querySelectorAll('.seg')],
      timeEl: panel.querySelector('.time'),
      badge: panel.querySelector('.badge'),
      nameSlot: panel.querySelector('.name-slot'),
      namePop: panel.querySelector('.namepop'),
      namePage: 0, playerName: '',
      ready: false, finished: false, finishTime: 0, score: 0, rank: 0,
      round: 0,
    };

    p.nameSlot.addEventListener('click', () => { if (app.phase === 'ready') openNamePop(p); });
    p.namePop.querySelector('.namepop-x').addEventListener('click', () => closeNamePop(p));
    p.namePop.querySelector('.pg-prev').addEventListener('click', () => turnNamePage(p, -1));
    p.namePop.querySelector('.pg-next').addEventListener('click', () => turnNamePage(p, 1));
    p.readyBtn.addEventListener('click', () => setReady(p));

    new ResizeObserver(() => fitBoard(p)).observe(panel.querySelector('.boardwrap'));
    app.players.push(p);
    return p;
  }

  function fitBoard(p) {
    if (cfg.fit) { cfg.fit(p); }
    const wrap = p.panel.querySelector('.boardwrap');
    const w = wrap.clientWidth;
    const s = Math.max(120, Math.min(w - 6, wrap.clientHeight * 0.62));
    p.boardSide = s;
    if (!cfg.fit) {
      p.boardEl.style.width = s + 'px';
      p.boardEl.style.height = s + 'px';
    }
    const side = Math.max(4, Math.round((w - s) / 2));
    p.namePop.style.left = side + 'px';
    p.namePop.style.right = side + 'px';
  }

  /* ---------------- 准备 → 倒计时 → 开始 ---------------- */
  function readyCount() { return app.players.filter(p => p.ready).length; }

  function setReady(p) {
    if (app.phase !== 'ready' || p.ready) return;
    if (!p.playerName) {
      openNamePop(p);
      statusEl.textContent = '先点面板上方选自己的姓名';
      return;
    }
    p.ready = true;
    p.readyBtn.textContent = '已准备 ✓';
    p.readyBtn.classList.add('on');
    p.readyBtn.disabled = true;
    const n = readyCount();
    statusEl.textContent = `已就位 ${n}/${app.players.length}`;
    if (n === app.players.length) beginCountdown();
  }

  function beginCountdown() {
    app.phase = 'countdown';
    applyPhaseVisual();
    let n = 3;
    const paint = v => {
      app.players.forEach(p => {
        p.stage.classList.add('cd');
        p.countEl.textContent = v;
        p.countEl.classList.add('show');
      });
    };
    paint(n);
    statusEl.textContent = '3 秒后开始…';
    const step = () => {
      n--;
      if (n > 0) { paint(n); statusEl.textContent = `${n} 秒后开始…`; app.cdTimer = setTimeout(step, 1000); return; }
      startPlay();
    };
    app.cdTimer = setTimeout(step, 1000);
  }

  function startPlay() {
    app.cdTimer = 0;
    app.phase = 'play';
    app.started = true;
    app.t0 = performance.now();
    applyPhaseVisual();
    app.players.forEach(p => {
      p.countEl.classList.remove('show');
      p.stage.classList.remove('cd');
      p.ready = false;
      if (p.timeEl) p.timeEl.className = 'time';
    });
    statusEl.textContent = '计时中…';
    if (cfg.start) app.players.forEach(p => { try { cfg.start(p); } catch (e) { console.warn(e); } });
    updateBoardList();
    if (!app.raf) app.raf = requestAnimationFrame(tick);
  }

  let lastFrame = 0;
  function tick(now) {
    app.raf = requestAnimationFrame(tick);
    if (!app.started) return;
    const el = performance.now() - app.t0;
    if (cfg.tick) {
      for (const p of app.players) {
        if (p.finished) continue;
        try { cfg.tick(p, el); } catch (e) { console.warn(e); }
      }
    }
    if (now - lastFrame > 400) {
      lastFrame = now;
      const done = app.players.filter(p => p.finished).length;
      if (done === app.players.length) statusEl.textContent = '全部完成！点「换一组」换下一批同学';
      else if (done > 0) statusEl.textContent = `已完成 ${done}/${app.players.length}`;
      else statusEl.textContent = '计时中…';
    }
  }

  function updateHallBtn() {
    const prep = app.phase === 'ready';
    const allDone = app.players.length > 0 && app.players.every(p => p.finished);
    hallBtn.style.display = (prep || allDone) ? '' : 'none';
    hallBtn.title = allDone ? '本组已结束，可回大厅' : '';
  }
  setInterval(updateHallBtn, 600);   // 兜底：不管哪个游戏用什么方式结束，都能露出来

  function applyPhaseVisual() {
    const prep = app.phase === 'ready';
    updateHallBtn();
    app.players.forEach(p => {
      p.cover.style.display = prep ? '' : 'none';
      if (cfg.blurOnReady === false) p.boardEl.classList.remove('hide-layout');
      else p.boardEl.classList.toggle('hide-layout', prep);
    });
  }

  function resetPanel(p) {
    p.finished = false; p.finishTime = 0; p.score = 0; p.rank = 0; p.ready = false; p.round = 0;
    p.badge.classList.remove('show');
    p.stage.classList.remove('done');
    p.countEl.classList.remove('show');
    p.stage.classList.remove('cd');
    p.readyBtn.style.display = '';
    p.readyBtn.disabled = false;
    p.readyBtn.textContent = '点击准备';
    p.readyBtn.classList.remove('on');
    if (p.timeEl) { p.timeEl.className = 'time'; p.timeEl.textContent = '00:00.0'; }
    p.boardEl.classList.remove('dimmed');
    if (cfg.reset) { try { cfg.reset(p); } catch (e) { console.warn(e); } }
  }

  function armGame() {
    app.sessionId = uuid();
    app.phase = 'ready';
    app.started = false;
    app.t0 = 0;
    if (app.cdTimer) { clearTimeout(app.cdTimer); app.cdTimer = 0; }
    app.players.forEach(resetPanel);
    applyPhaseVisual();
    statusEl.textContent = cfg.readyTip || '先选姓名，再点格子上的「点击准备」';
    updateBoardList();
  }

  /* ---------------- 结算 ---------------- */
  function scoreOf(p) { return cfg.metric === 'score' ? (p.score || 0) : (p.finishTime || 0); }
  function cmpRank(a, b) {
    return cfg.metric === 'score' ? (scoreOf(b) - scoreOf(a)) : (scoreOf(a) - scoreOf(b));
  }

  function finishPlayer(p) {
    if (p.finished) return;
    p.finished = true;
    p.finishTime = Math.round(performance.now() - app.t0);
    const finished = app.players.filter(q => q.finished).sort(cmpRank);
    p.rank = finished.indexOf(p) + 1;
    const info = cfg.finishInfo ? cfg.finishInfo(p) : { b1: '完成', b2: fmt(p.finishTime), b3: '' };
    p.badge.innerHTML = `<div class="b1">${info.b1}</div><div class="b2">${info.b2}</div><div class="b3">${info.b3 || ''}</div>`;
    p.b3Text = info.b3 || '';
    p.badge.classList.add('show');
    p.stage.classList.add('done');
    p.boardEl.classList.add('dimmed');
    updateBoardList();
    updateHallBtn();
    saveScore(p);
    uploadScore(p);
  }

  function updateBoardList() {
    const listEl = document.getElementById('board-list');
    if (!listEl) return;
    const nameOf = p => p.playerName || PLAYER_NAMES[p.i];
    const fin = app.players.filter(p => p.finished).sort(cmpRank);
    const rest = app.players.filter(p => !p.finished);
    if (!fin.length) { listEl.textContent = cfg.listEmpty || ''; return; }
    const parts = fin.map((p, i) => `${i + 1}. ${nameOf(p)} ${cfg.scoreText ? cfg.scoreText(p) : fmt(p.finishTime)}`);
    listEl.textContent = parts.join('　') + (rest.length ? `　｜　进行中：${rest.map(nameOf).join('、')}` : '');
  }

  /* ---------------- 成绩：本机兜底 + 云端 ---------------- */
  const rankKey = () => 'moa_rank_' + (cfg ? cfg.game : 'x') + '_' + (CLASS_CODE || 'home');

  function getRank() {
    try { const a = JSON.parse(localStorage.getItem(rankKey()) || '[]'); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function saveScore(p) {
    if (!CLASS_CODE) return;
    const rows = getRank();
    rows.push({ name: p.playerName || '匿名', score: p.score, ms: p.finishTime, at: Date.now() });
    try { localStorage.setItem(rankKey(), JSON.stringify(rows.slice(-200))); } catch (e) { }
  }
  function localRows() {
    const best = new Map();
    for (const r of getRank()) {
      const cur = best.get(r.name);
      if (!cur) { best.set(r.name, { ...r, runs: 1 }); continue; }
      const better = cfg.metric === 'score' ? r.score > cur.score : r.ms < cur.ms;
      best.set(r.name, { ...(better ? r : cur), runs: cur.runs + 1 });
    }
    return [...best.values()].map(r => ({
      name: r.name, cls: CLASS_CODE || '本机', code: CLASS_CODE || '本机',
      rounds: cfg.rounds, runs: r.runs, ms: r.ms, score: r.score, hit: null, miss: null, at: new Date(r.at),
    }));
  }

  // 直接从 scores 原始表读：既拿到分数明细，也能数每人玩了几次
  async function fetchRawRows() {
    const base = SB_URL + '/scores?select=class_code,player_name,rounds_total,total_ms,detail,created_at'
      + '&game=eq.' + cfg.game + '&season=eq.' + encodeURIComponent(SEASON);
    const out = [];
    for (let page = 0; page < 5; page++) {
      const r = await fetch(base + '&limit=1000&offset=' + (page * 1000), { headers: { apikey: SB_KEY } });
      if (!r.ok) {
        const body = await r.text().catch(() => '');
        if (/42703|PGRST204|does not exist|Could not find/.test(body)) throw new Error('数据库未升级');
        throw new Error('HTTP ' + r.status);
      }
      const list = await r.json();
      out.push(...list);
      if (list.length < 1000) break;
    }
    return out;
  }

  function detailOf(d) {
    if (!d) return {};
    if (typeof d === 'string') { try { return JSON.parse(d); } catch (e) { return {}; } }
    return d;
  }

  async function refreshRank() {
    rankNoteEl.textContent = '读取中…';
    try {
      const raw = await fetchRawRows();
      const best = new Map();
      for (const x of raw) {
        if (String((x.class_code || '').trim()) === '测试班') continue;   // 老师自测的不进榜
        const key = (x.class_code || '').trim() + '|' + x.player_name;
        const d = detailOf(x.detail);
        const row = {
          name: x.player_name,
          cls: (x.class_code || '') + ' 班',
          code: (x.class_code || '').trim(),
          rounds: x.rounds_total || cfg.rounds,
          ms: x.total_ms || 0,
          score: Number(d.score != null ? d.score : 0),
          hit: d.hit != null ? d.hit : null,
          miss: d.miss != null ? d.miss : null,
          at: new Date(x.created_at),
        };
        const cur = best.get(key);
        if (!cur) { row.runs = 1; best.set(key, row); continue; }
        const better = cfg.metric === 'score' ? row.score > cur.score : (row.ms > 0 && row.ms < cur.ms);
        const keep = better ? row : cur;
        keep.runs = cur.runs + 1;
        best.set(key, keep);
      }
      renderRows(rankListEl, [...best.values()], !CLASS_CODE);
      updateRankNote('云端成绩');
    } catch (e) {
      renderRows(rankListEl, localRows(), false);
      rankNoteEl.textContent = '云端榜暂不可用（' + (e.message || '') + '），先显示本机成绩'
        + (MQ.count() ? '；另有 ' + MQ.count() + ' 条成绩待上传' : '');
    }
  }

  async function uploadScore(p) {
    if (!CLASS_CODE) return;
    const b3 = p.badge.querySelector('.b3');
    const base = p.b3Text != null ? p.b3Text : (b3 ? b3.textContent : '');
    const payload = {
      session_id: app.sessionId,
      class_code: CLASS_CODE,
      player_name: p.playerName || '匿名',
      // total_ms 有 CHECK 约束必须 > 0；分数型游戏按分数排榜，这里存整局实际耗时即可
      total_ms: Math.max(1, Math.round(p.finishTime)),
      rounds: p.round + 1,
      rounds_total: cfg.rounds,
      game: cfg.game,
      season: SEASON,
      detail: cfg.detail ? cfg.detail(p) : { score: p.score },
    };
    try {
      const r = await fetch(SB_URL + '/scores', {
        method: 'POST',
        headers: {
          apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY,
          'Content-Type': 'application/json', Prefer: 'return=minimal',
        },
        body: JSON.stringify(payload),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 100));
      if (b3) b3.textContent = base + ' · 已上榜 ✓';
    } catch (e) {
      const code = (e.message.match(/HTTP (\d+)/) || [])[1] || '';
      const retriable = !code || code[0] === '5' || code === '408' || code === '429';
      const left = retriable ? MQ.enqueue(payload, e.message) : MQ.count();
      if (b3) b3.textContent = base + (retriable ? ' · 已存本机，联网后补榜' : ' · 已记本机');
      console.warn('[score] 上传失败:', e.message, '（待传 ' + left + ' 条）');
    }
  }

  /* ---------------- 排行榜渲染 ---------------- */
  const rankPanels = new Map();
  const boardLayer = document.getElementById('boardLayer');
  const rankListEl = document.getElementById('rankList');
  const rankNoteEl = document.getElementById('rankNote');
  const rankTabsEl = document.getElementById('rankTabs');
  const rankHeadEl = document.getElementById('rankHead');
  let rankTab = 'all';

  function renderRows(el, rows, mask) {
    rows.sort(cmpRank);
    const prev = rankPanels.get(el.id);
    let tab = prev ? prev.tab : 'all';
    if (tab === 'cls') { if (!String(CLASS_CODE || '').trim()) tab = 'all'; }
    else if (tab !== 'all' && !rows.some(r => (r.code || '').trim() === tab)) tab = 'all';
    rankPanels.set(el.id, { rows, mask, pager: document.getElementById('rankPager'), page: 1, tab });
    paintRankTabs(rows);
    paintRank(el.id);
  }
  // 当前标签对应的成绩（全校 / 本班）
  function tabRows(st) {
    if (st.tab === 'cls') {
      const c = String(CLASS_CODE || '').trim();
      return st.rows.filter(r => (r.code || '').trim() === c);
    }
    return st.rows;
  }
  // 两个榜：全校榜 / 本班榜（专属链接带班级）
  function paintRankTabs(rows) {
    if (!rankTabsEl) return;
    const c = String(CLASS_CODE || '').trim();
    rankTabsEl.innerHTML = '<button data-tab="all"' + (rankTab === 'all' ? ' class="on"' : '') + '>全校榜</button>'
      + '<button data-tab="cls"' + (rankTab === 'cls' ? ' class="on"' : '') + (c ? '' : ' disabled')
      + '>本班榜' + (c ? '（' + esc(c) + '）' : '') + '</button>';
  }
  // 本班榜：原「班级」那一栏让给全校名次，姓名退到第三栏
  function swapCols(cols) {
    const parts = String(cols || '').trim().split(/\s+/);
    if (parts.length < 3) return cols;
    const t = parts[1]; parts[1] = parts[2]; parts[2] = t;
    return parts.join(' ');
  }
  function updateRankNote(prefix) {
    const st = rankPanels.get('rankList');
    if (!st) return;
    const n = tabRows(st).length;
    const clsTab = (st.tab === 'cls');
    rankNoteEl.textContent = (prefix || '云端成绩') + ' · 共 ' + n + ' 条'
      + (clsTab ? '（' + String(CLASS_CODE || '').trim() + ' 班）' : '（全校）')
      + ' · ' + (cfg.rankNote || '每人只取最好一次');
  }
  function paintRank(id) {
    const st = rankPanels.get(id);
    if (!st) return;
    const el = document.getElementById(id);
    const clsTab = (st.tab === 'cls');
    const clsName = String(CLASS_CODE || '').trim();
    // 标题和表头跟着标签走：全校名次 / 本班名次
    const titleEl = document.querySelector('#boardLayer h3');
    if (titleEl && id === 'rankList') {
      titleEl.textContent = clsTab ? ('排行榜 · 本班名次 · ' + clsName) : '排行榜 · 全校名次';
    }
    if (rankHeadEl && cfg.rankHead && id === 'rankList') {
      // 本班榜：表头 名次｜全校名次｜姓名｜…，列宽同步对调
      const heads = cfg.rankHead.slice();
      if (clsTab) { heads[1] = '全校名次'; heads[2] = '姓名'; }
      rankHeadEl.innerHTML = heads.map(t => `<div>${t}</div>`).join('');
      const cols = clsTab ? swapCols(cfg.rankCols) : cfg.rankCols;
      if (cols) {
        rankHeadEl.style.setProperty('--rank-cols', cols);
        el.style.setProperty('--rank-cols', cols);
      }
      rankHeadEl.classList.toggle('cls', clsTab);
      el.classList.toggle('cls', clsTab);
    }
    const rows = tabRows(st);
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    st.page = Math.min(Math.max(1, st.page), pages);
    if (!rows.length) {
      el.innerHTML = '<div class="rank-empty">还没有成绩，完成一局就上榜</div>';
      if (st.pager) st.pager.innerHTML = '';
      return;
    }
    const start = (st.page - 1) * PAGE_SIZE;
    // 全校名次：st.rows 本身就是排好的全校榜，位置即名次
    const allPos = new Map(st.rows.map((x, i) => [x, i + 1]));
    el.innerHTML = rows.slice(start, start + PAGE_SIZE).map((r, k) => {
      const no = start + k + 1;
      r.allNo = allPos.get(r) || no;   // 赵老师表情按全校名次判定
      let cells = cfg.rankRow ? cfg.rankRow(r, no, st.mask) : '';
      if (clsTab && id === 'rankList') {
        // 本班榜不显示班级（都同班），那一格换成全校名次
        cells = cells.replace(/\s*<div class="rank-class">[^<]*<\/div>/, '');
        cells = cells.replace('<div class="rank-name">',
          '<div class="rank-allno">全校第 ' + (allPos.get(r) || 0) + '</div><div class="rank-name">');
      }
      return `<div class="rank-row">${cells}</div>`;
    }).join('');
    if (st.pager) {
      st.pager.innerHTML = pagerHtml(pages, st.page, rows.length);
      st.pager.querySelectorAll('button[data-pg]').forEach(b => {
        b.onclick = () => { st.page = Number(b.dataset.pg); paintRank(id); };
      });
    }
  }
  function pagerHtml(pages, page, total) {
    if (pages <= 1) return `<span class="pinfo">共 ${total} 条 · 1 页</span>`;
    const nums = [];
    if (pages <= 10) { for (let i = 1; i <= pages; i++) nums.push(i); }
    else {
      nums.push(1);
      const s = Math.max(2, page - 2), e = Math.min(pages - 1, page + 2);
      if (s > 2) nums.push('…');
      for (let i = s; i <= e; i++) nums.push(i);
      if (e < pages - 1) nums.push('…');
      nums.push(pages);
    }
    const item = n => n === '…' ? '<span class="dots">…</span>'
      : `<button data-pg="${n}" class="${n === page ? 'on' : ''}">${n}</button>`;
    return `<span class="pinfo">共 ${total} 条 · 第 ${page}/${pages} 页</span>`
      + `<button data-pg="${page - 1}" ${page === 1 ? 'disabled' : ''}>上一页</button>`
      + nums.map(item).join('')
      + `<button data-pg="${page + 1}" ${page === pages ? 'disabled' : ''}>下一页</button>`;
  }

  /* ---------------- 姓名 / 名单 ---------------- */
  /* 名单清洗：去掉空项、纯数字/纯符号这类明显无效的条目（比如测试时留下的 2、3、4） */
  function cleanList(a) {
    return (Array.isArray(a) ? a : [])
      .map(x => String(x == null ? '' : x).trim())
      .filter(n => n && n.length <= 12 && !/^[0-9\s.,、:：;；\-_+/\\|]+$/.test(n));
  }
  const NAMES_KEY = 'jz_names_' + (CLASS_CODE || 'home');
  const TS_KEY = 'jz_names_ts_' + (CLASS_CODE || 'home');
  function getNames() {
    try { return cleanList(JSON.parse(localStorage.getItem(NAMES_KEY) || '[]')); }
    catch (e) { return []; }
  }
  function writeNames(a) { try { localStorage.setItem(NAMES_KEY, JSON.stringify(a)); } catch (e) { } }
  var ROSTER_EMBED = {"三（1）":["曹可馨","方宇航","冯蒙易","冯佩灵","韩嘉旭","胡海锋","胡浩铭","胡昕宇","黄沐阳","黄欣宇","江玉竹","曾楚轩","蒋东耀","黎明皓","李思雯","刘溪","刘雨曦","刘昱迪","潘嘉奕","潘诗怡","邱锦瀚","邱紫钰","陈紫怡","史涵麟","汤玉龙","汪以初","王浩睿","吴则勉","熊玺耀","严茹玉","杨佳玉","姚天佑","袁卿冉","程舒雯","占峻辰","张嘉毅","钟一玲","朱婧婕","王诗涵","赵婧彤","胡俊林","金歆恬","董宸浩","都柏楠","杜言蹊","范家乐","方沐尧","刘锦诚"],"三（2）":["王文涛","胡唯昆","钟婉晴","徐佳雯","董锦滨","张嘉乐","范君瑞","徐木海","刘圣强","冯子浩","汪炎彬","黄雨烽","余光祥","朱佳志","高彩权","万智轩","石任哲","汪皓宁","余乐轩","张宗旭","李璧霖","洪豫轩","郭丹尼","冯凯睿","叶圣淦","汪诗琪","张莹雪","江欣然","余晨妍","曹芷怡","张芯悦","程思颖","陈梓萱","张唯一","许婉萍","余诗曼","刘子妤","周林溪","曹凌嫣","赫若菱","范梓琳","杜林彤","吴琳桐","邵佳琪","汪之晟","万思琪"],"四（1）":["王雪","张宇皓","金筱晶","胡振宇","李建欢","王昱翔","叶志远","黄诗颖","程安俊","陈凯阳","余志文","邵逸晨","彭语芯","胡梓欣","王子诺","王可馨","江政宇","叶宇轩","童浩宇","郭陈一墨","宋哲熙","江欣璐","邵鸣权","孙皓轩","刘亦妮","梁逸帆","王子妤","李佳怡","吴悠","柳雨薇","肖忻怡","蒋月霖","张柯蕊","张涵睿","占梓豪","周瑞谦","詹瑾瑶","柳子墨","戴恩佐","鄢睿伊","洪成宇","余佑泽","陈乐之","王梓诺"],"四（2）":["陈逸轩","陈宇皓","杜芸汐","范语楠","韩俊旭","黄铭昊","金益辉","李匡羽","李祖俊","刘非凡","刘昭琳","马一顺","全佳彤","沈舒妍","盛书磊","汪孝贤","王辰硕","文新宇","吴烨辰","吴奕墨","熊朗财","徐佳怡","徐伟强","徐泽轩","杨丹青","叶辰夕","于泽辉","余凌睿","余学伟","余艺菲","余子荀","喻梓妍","张云菲","郑智璇","朱承浩","朱志凌","吴静瑶","查祖衡","徐诗诗","廖俊泽","邱晗陌"],"五（1）":["张琳琅","刘书玥","童艺","徐可","胡欧伊","曹振翔","张训榜","盛煜城","余润昇","曹懿歌","汪妮","欧阳靖雪","金安然","聂子轩","王博文","李诗谊","刘振昊","江晨昊","张学骞","李可欣","刘雨桐","曲冠杰","程月源","胡锦程","吴晨玉","杨晓杰","王家阳","宁璟天","张溢晨","江钰璐","项宇彤","陈怡岚","向馨晨","叶瑞雅","方斯可","周宇扬","汪梓涵","胡靖宇","廖苏航","叶芳琪","徐盛乐"],"五（2）":["陈羽菲","邱勇盛","邹诺希","林诗雨","王梓彤","刘文锦","吴艾丽","高紫荌","江依婷","喻梓萌","朱语嫣","钟婉莹","郑春钒","陈亦泽","曾海亿","刘圣雨","段子轩","段子昆","邹令航","郝若晴","余浩宇","张美琪","程语恬","戴铭杰","朱景辰","徐若熙","朱婧婵","冯雨嘉","叶世雅","刘骏熙","万浩丁","冯可馨","邱锦妍","徐宸轩","杨瑜萱","刘苏航","黄雨晴","汪紫蕊","徐雨欣","余佑涵","吴享振"],"六（1）":["余昊萱","韩蕙筠","喻俊尧","詹子玉","涂瑜熙","刘永诚","刘永信","吴静怡","韩思佳","汤梦琦","张晨馨","江子梦","叶欣阳","胡佳怡","徐若曦","邓语轩","余艾妮","阮宝毅","杨易可","吴文祥","彭哲瀚","周子祺","吕子康","董梓琛","任俊洁","陆一凡","梁梦瑶","高乐颜","史思敏","项子疆","朱雨麒","江青阳","马馨萍","周年瑞","钟梓洋","杨馨晨","王嘉钰","彭圣棋","段依晨","余雅君","张沁媛","冯唐启","程子腾","余晨雪","胡华睿","董梓豪","冯雨轩","曾思微","刘轩","余萌萌","单美琴","李雨晨","盛子怡","胡明慧","朱子成","汪欣阳","叶浩铭","徐琴","徐峻熙","朱宗伟","李宗远","洪子默","王熙诺","刘若曦"],"vip":["赵老师"]};
  function normCls(s){
    return String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase()
      .replace(/（/g, '(').replace(/）/g, ')').replace(/班$/, '');
  }
  function pickRoster(j, c) {
    if (Array.isArray(j)) return j;
    const map = (j && (j.classes || j)) || {};
    const key = normCls(c);
    const hit = Object.keys(map).find(k => normCls(k) === key);
    if (hit) return map[hit] || [];
    return map[c] || [];
  }
  async function syncRoster() {
    if (!CLASS_CODE) return;
    let txt = '';
    try {
      const r = await fetch('roster.json', { cache: 'no-store' });
      if (!r.ok) { window.__ROSTER_ERR = 'net'; return; }
      txt = await r.text();
    } catch (e) {
      window.__ROSTER_ERR = 'net';
      if (location.protocol === 'file:') {        // 双击本地文件打开时，浏览器不许读 roster.json，用页面内置预览名单
        const em = cleanList(pickRoster(ROSTER_EMBED, CLASS_CODE)).slice(0, 120);
        if (em.length) { writeNames(em); window.__ROSTER_ERR = ''; }
        else { writeNames([]); window.__ROSTER_ERR = 'no-class'; }   // 内置名单没这个班：别让本机旧名字顶上来
      }
      return;
    }
    let j;
    try { j = JSON.parse(String(txt).replace(/^\uFEFF/, '').trim()); }
    catch (e) {
      /* 文件被改坏（比如末尾多了一段对象）时，别静默留着旧名单，要让老师看见 */
      window.__ROSTER_ERR = 'bad-json';
      return;
    }
    const arr = cleanList(pickRoster(j, CLASS_CODE)).slice(0, 120);
    window.__ROSTER_ERR = arr.length ? '' : 'no-class';
    writeNames(arr);          // 服务器说了算：有名单就覆盖，没这个班就清空本地旧名单
  }

  function openNamePop(p) {
    if (app.phase !== 'ready') return;
    p.namePop.classList.add('show');
    layoutNamePop(p);
    const names = getNames();
    const idx = p.playerName ? names.indexOf(p.playerName) : -1;
    p.namePage = idx >= 0 ? Math.floor(idx / (p.pageSize || NAME_PAGE)) : 0;
    renderNamePop(p);
  }
  function nameMetrics(s) {
    if (s < 260) return { font: 13, row: 28, col: 48, gap: 4, head: 13, btn: 12 };
    if (s < 380) return { font: 15, row: 34, col: 72, gap: 5, head: 15, btn: 13 };
    return { font: 18, row: 42, col: 96, gap: 6, head: 17, btn: 15 };
  }
  function layoutNamePop(p) {
    const wrap = p.panel.querySelector('.boardwrap');
    if (!wrap) return;
    const s = p.boardEl.clientWidth || 300;
    const h = wrap.clientHeight;
    const pop = p.namePop;
    const m = nameMetrics(s);
    pop.style.setProperty('--np-font', m.font + 'px');
    pop.style.setProperty('--np-row', m.row + 'px');
    pop.style.setProperty('--np-col', m.col + 'px');
    pop.style.setProperty('--np-gap', m.gap + 'px');
    pop.style.setProperty('--np-head', m.head + 'px');
    pop.style.setProperty('--np-btn', m.btn + 'px');
    const inner = s - 16;
    const cols = Math.max(1, Math.floor((inner + m.gap) / (m.col + m.gap)));
    const maxH = Math.min(Math.max(Math.round(s * 1.1), 300), Math.round(h * 0.9));
    const rows = Math.max(3, Math.floor((maxH - NAME_FIXED + m.gap) / (m.row + m.gap)));
    p.pageSize = Math.max(4, cols * rows);
    const popH = Math.min(NAME_FIXED + rows * m.row + (rows - 1) * m.gap, maxH);
    pop.style.height = popH + 'px';
    pop.style.top = Math.max(0, h - popH) + 'px';
  }
  function closeNamePop(p) { p.namePop.classList.remove('show'); }
  function renderNamePop(p) {
    const list = p.namePop.querySelector('.namepop-list');
    const names = getNames();
    const taken = new Set(app.players.filter(q => q !== p && q.playerName).map(q => q.playerName));
    const size = p.pageSize || NAME_PAGE;
    const pages = Math.max(1, Math.ceil(names.length / size));
    if (!(p.namePage >= 0) || p.namePage > pages - 1) p.namePage = 0;
    if (!names.length) {
      const err = window.__ROSTER_ERR;
      const msg = err === 'bad-json' ? '服务器上的 roster.json 格式坏了（不是有效 JSON）。<br>请老师修好后重新上传'
        : err === 'no-class' ? '服务器名单里没有本班（' + (CLASS_CODE || '未指定班级') + '）。<br>请老师检查 roster.json 里的班级写法'
        : err === 'net' ? '这次没读到名单，检查网络后再点一次姓名格子'
        : '还没有本班名单。<br>请老师更新网站上的 roster.json';
      list.innerHTML = `<div class="namepop-empty">${msg}</div>`;
    } else {
      const start = p.namePage * size;
      list.innerHTML = names.slice(start, start + size).map(nm => {
        const busy = taken.has(nm) && nm !== p.playerName;
        const sel = nm === p.playerName;
        return `<button data-nm="${esc(nm)}" class="${busy ? 'taken' : ''}${sel ? ' sel' : ''}">${esc(nm)}</button>`;
      }).join('');
      list.querySelectorAll('button[data-nm]').forEach(b => {
        if (b.classList.contains('taken')) return;
        b.onclick = () => setPlayerName(p, b.dataset.nm);
      });
    }
    paintNamePager(p, pages);
    list.scrollTop = 0;
  }
  function paintNamePager(p, pages) {
    p.namePop.querySelector('.pg-info').textContent = '第 ' + (p.namePage + 1) + ' / ' + pages + ' 页';
    p.namePop.querySelector('.pg-prev').disabled = p.namePage <= 0;
    p.namePop.querySelector('.pg-next').disabled = p.namePage >= pages - 1;
  }
  function turnNamePage(p, d) {
    const size = p.pageSize || NAME_PAGE;
    const pages = Math.max(1, Math.ceil(getNames().length / size));
    const np = Math.min(Math.max(p.namePage + d, 0), pages - 1);
    if (np === p.namePage) return;
    p.namePage = np;
    renderNamePop(p);
  }
  function setPlayerName(p, name) {
    p.playerName = name;
    p.nameSlot.textContent = name;
    p.nameSlot.classList.add('sel');
    closeNamePop(p);
    const n = app.players.filter(q => q.playerName).length;
    statusEl.textContent = `已选姓名 ${n}/${app.players.length}`;
  }
  function clearNames() {
    app.players.forEach(p => {
      p.playerName = '';
      p.nameSlot.textContent = '＋ 选姓名';
      p.nameSlot.classList.remove('sel');
      closeNamePop(p);
    });
  }

  /* ---------------- 演示层 ---------------- */
  const demoLayer = document.getElementById('demo');
  const demoTipEl = document.getElementById('demoTip');
  const demoStageEl = document.getElementById('demoStage');
  const demoState = { on: false, timer: 0, step: 0 };
  function demoOpen() {
    if (!cfg.demo) return;
    demoLayer.classList.add('show');
    demoState.on = true;
    demoState.step = 0;
    cfg.demo.build(demoStageEl);
    cfg.demo.paint(demoStageEl, demoTipEl, 0);
    clearInterval(demoState.timer);
    demoState.timer = setInterval(() => {
      demoState.step++;
      cfg.demo.paint(demoStageEl, demoTipEl, demoState.step);
    }, cfg.demo.interval || 520);
  }
  function demoClose() {
    demoState.on = false;
    demoLayer.classList.remove('show');
    clearInterval(demoState.timer);
    demoState.timer = 0;
  }

  /* ---------------- 对外初始化 ---------------- */
  const Shell = window.Shell = {
    app, playerCount: PLAYER_N,
    fmt, fmtPrecise, esc, uuid, mulberry32, teacherTag, maskName, dateFull,
    finish: finishPlayer,
    status: t => { statusEl.textContent = t; },
    armGame,
    getNames, writeNames,
    isPlaying: () => app.phase === 'play',
    setName: setPlayerName,
    setReady,
    startTick: () => { if (!app.raf) app.raf = requestAnimationFrame(tick); },
  };

  Shell.init = function (c) {
    cfg = Object.assign({
      game: 'game', title: '游戏', subtitle: '', rounds: 3, metric: 'time',
      rankHead: ['名次', '姓名', '班级', '通关关数', '通关次数', '最好成绩', '通关日期'],
      rankCols: '46px 1fr 96px 66px 64px 146px 158px',
      readyTip: '先选姓名，再点格子上的「点击准备」',
      listEmpty: '',
      rankNote: '每人只取最快一次',
    }, c);

    // 页面可以限制最多几个人（比如方向键操作的游戏最多 3 人）
    if (cfg.maxPlayers) {
      PLAYER_N = Math.min(PLAYER_N, cfg.maxPlayers);
      Shell.playerCount = PLAYER_N;
    }

    const titleH1 = document.querySelector('.title h1');
    if (titleH1) titleH1.innerHTML = `${cfg.title} <small>${cfg.subtitle}<span id="classTag"></span></small>`;
    document.title = cfg.title + ' · ' + (CLASS_CODE ? CLASS_CODE + ' 班' : PLAYER_N + ' 人同屏');
    const classTag = document.getElementById('classTag');
    if (classTag) classTag.textContent = CLASS_CODE ? ' · ' + CLASS_CODE + ' 班' : '';
    // 本班榜「全校名次」的样式与表头对齐（所有游戏页共用一份）
    if (!document.getElementById('rankClsStyle')) {
      const stl = document.createElement('style');
      stl.id = 'rankClsStyle';
      stl.textContent = '.rank-allno{font-size:14px;font-weight:700;color:#9fb0d8;text-align:center;white-space:nowrap;font-variant-numeric:tabular-nums;}'
        + '.rank-head.cls div:nth-child(2){text-align:center;}'
        + '.rank-head.cls div:nth-child(3){text-align:left;padding-left:0;}';
      document.head.appendChild(stl);
    }
    if (rankHeadEl && cfg.rankHead) {
      rankHeadEl.innerHTML = cfg.rankHead.map(t => `<div>${t}</div>`).join('');
      if (cfg.rankCols) rankHeadEl.style.setProperty('--rank-cols', cfg.rankCols);
      const listEl = document.getElementById('rankList');
      if (listEl && cfg.rankCols) listEl.style.setProperty('--rank-cols', cfg.rankCols);
    }

    boardsEl.style.setProperty('--cols', PLAYER_N);
  boardsEl.style.setProperty('--pmax', ({1:'880px',2:'830px',3:'660px'})[PLAYER_N] || '99999px');
    for (let i = 0; i < PLAYER_N; i++) makePlayer(i);
    app.sessionId = uuid();
    armGame();
    app.players.forEach(p => setTimeout(() => fitBoard(p), 0));

    syncRoster();

    const btnFull = document.getElementById('btnFull');
    if (btnFull) btnFull.onclick = () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
      else document.exitFullscreen?.();
    };
    const btnDemo = document.getElementById('btnDemo');
    if (btnDemo) btnDemo.onclick = demoOpen;
    const demoReplay = document.getElementById('demoReplay');
    if (demoReplay) demoReplay.onclick = demoOpen;
    const demoCloseBtn = document.getElementById('demoClose');
    if (demoCloseBtn) demoCloseBtn.onclick = demoClose;

    const btnRank = document.getElementById('btnRank');
    if (btnRank) btnRank.onclick = () => { boardLayer.classList.add('show'); refreshRank(); };
    const rankClose = document.getElementById('rankClose');
    if (rankClose) rankClose.onclick = () => boardLayer.classList.remove('show');
    const rankRefresh = document.getElementById('rankRefresh');
    if (rankRefresh) rankRefresh.onclick = refreshRank;
    if (rankTabsEl) {
      rankTabsEl.addEventListener('click', e => {
        const b = e.target.closest('button[data-tab]');
        if (!b) return;
        rankTab = b.dataset.tab;
        const st = rankPanels.get('rankList');
        if (st) { st.tab = rankTab; st.page = 1; paintRank('rankList'); }
        rankTabsEl.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
        updateRankNote('云端成绩');
      });
    }

    // 换一组：全班换下四位同学
    const btnNext = document.getElementById('btnNext');
    if (btnNext) {
      let at = 0, tm = 0;
      btnNext.onclick = () => {
        const running = app.phase === 'play' || app.phase === 'countdown';
        if (running && performance.now() - at > 2600) {
          at = performance.now();
          btnNext.textContent = '再点一次确认';
          btnNext.classList.add('warn');
          clearTimeout(tm);
          tm = setTimeout(() => {
            at = 0; btnNext.textContent = '换一组'; btnNext.classList.remove('warn');
          }, 2600);
          return;
        }
        clearTimeout(tm); at = 0; btnNext.classList.remove('warn');
        clearNames();
        armGame();
        statusEl.textContent = '新一组：' + PLAYER_N + ' 人重新选姓名';
      };
    }

    window.addEventListener('keydown', e => {
      if (demoState.on) {
        if (e.code === 'Space' || e.code === 'Escape' || e.code === 'Enter') { e.preventDefault(); demoClose(); }
        return;
      }
      if (e.code === 'Space' && app.phase === 'ready') {
        e.preventDefault();
        if (app.players.some(p => !p.playerName)) { statusEl.textContent = '还有同学没选姓名'; return; }
        app.players.forEach(p => setReady(p));
      }
    });
    window.addEventListener('resize', () => app.players.forEach(fitBoard));
    document.addEventListener('contextmenu', e => e.preventDefault());
    document.addEventListener('gesturestart', e => e.preventDefault());
    document.addEventListener('dblclick', e => e.preventDefault());
  };
})();
