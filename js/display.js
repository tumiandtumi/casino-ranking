/*
 * 表示画面
 *  - 4部門を ROTATE_SECONDS 秒ごとに切り替え
 *  - POLL_SECONDS 秒ごとに最新ランキングを取得し、ランクイン・順位アップ・新記録を演出
 *  - 通信が切れても最後に取得したランキングを表示し続ける
 *
 *  キー操作：← → 部門を切り替え ／ F 全画面 ／ P 演出の確認
 */
(() => {
  'use strict';
  const { cfg, GENRES, GENRE_LABEL, GENRE_NOTE, store, api, isDemo, fmt, hhmm, escapeHtml } = window.CR;

  const $ = (id) => document.getElementById(id);
  const board = $('board');
  const announce = $('announce');
  const CACHE_KEY = 'cr.display.ranking';

  const state = {
    data: store.get(CACHE_KEY),       // 最後に取得したランキング（再起動時はここから表示）
    lastOkAt: store.get(CACHE_KEY + '.at'),
    idx: 0,
    rotateTimer: null,
    firstPoll: true,
    queue: [],
    showing: false,
    highlight: null,                  // { genre, names:Set }
  };

  // ---------- 部門タブ（押して切り替えもできる） ----------
  function buildIndex() {
    $('genreIndex').innerHTML = GENRES.map((g) =>
      `<li><button type="button" class="tab" data-g="${g}">${GENRE_LABEL[g]}</button></li>`).join('');
  }

  function renderIndex(g, withProgress) {
    document.querySelectorAll('#genreIndex .tab').forEach((btn) => {
      const active = btn.dataset.g === g;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-current', active ? 'true' : 'false');
      const old = btn.querySelector('.bar');
      if (old) old.remove();
      if (active) {
        const bar = document.createElement('span');
        bar.className = withProgress ? 'bar' : 'bar is-still';
        bar.style.setProperty('--dur', cfg.ROTATE_SECONDS + 's');
        bar.innerHTML = '<i></i>';
        btn.appendChild(bar);
      }
    });
  }

  $('genreIndex').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn || state.showing) return;
    state.highlight = null;
    showGenre(GENRES.indexOf(btn.dataset.g));
    startRotation();
  });

  // ---------- 上位3名・4位以下 ----------
  const listOf = (g) => (state.data && state.data.genres && state.data.genres[g]) || [];
  const isHit = (g, name) => !!(state.highlight && state.highlight.genre === g && state.highlight.names.has(name));
  const medalClass = (r) => (r <= 3 ? `m${r}` : '');

  function placeHtml(g, e, pos, i) {
    const first = pos === 1 ? 'is-first' : '';
    if (!e) {
      return `<li class="place is-open ${first}" style="--i:${i}">
        <div class="place-rank"><span class="medal is-empty">${pos}</span></div>
        <p class="place-name">—</p>
        <p class="place-chips"></p>
      </li>`;
    }
    return `<li class="place ${medalClass(e.rank)} ${first} ${isHit(g, e.name) ? 'is-hit' : ''}" style="--i:${i}">
      <div class="place-rank"><span class="medal ${medalClass(e.rank)}">${e.rank}</span><span class="visually-hidden">位</span></div>
      <p class="place-name" title="${escapeHtml(e.name)}">${escapeHtml(e.name)}</p>
      <p class="place-chips"><span class="num">${fmt(e.chips)}</span><span class="unit">枚</span></p>
    </li>`;
  }

  function renderBoard(g) {
    const list = listOf(g);
    $('genreTitle').textContent = GENRE_LABEL[g];
    $('genreNote').textContent = GENRE_NOTE[g];

    const empty = $('empty');
    const podium = $('podium');
    const rowsEl = $('rows');
    if (!list.length) {
      podium.innerHTML = '';
      rowsEl.innerHTML = '';
      empty.hidden = false;
      empty.textContent = state.data ? 'まだ記録がありません。最初の記録がここに並びます。' : 'ランキングを読み込んでいます。';
      return;
    }
    empty.hidden = true;
    podium.innerHTML = placeHtml(g, list[0], 1, 1) + placeHtml(g, list[1], 2, 2) + placeHtml(g, list[2], 3, 3);

    // 4位以下：空いている順位も薄く示し、行数を一定に保つ
    const rest = list.slice(3);
    const slots = Math.max(cfg.TOP_N - 3, rest.length);
    rowsEl.classList.toggle('is-dense', slots > cfg.TOP_N - 3);
    let html = '';
    for (let k = 0; k < slots; k++) {
      const e = rest[k];
      html += e
        ? `<li class="row ${isHit(g, e.name) ? 'is-hit' : ''}" style="--i:${4 + k}">
            <span class="row-rank num">${e.rank}<span class="visually-hidden">位</span></span>
            <span class="row-name" title="${escapeHtml(e.name)}">${escapeHtml(e.name)}</span>
            <span class="row-chips"><span class="num">${fmt(e.chips)}</span><span class="unit">枚</span></span>
          </li>`
        : `<li class="row is-open" style="--i:${4 + k}">
            <span class="row-rank num">${k + 4}</span><span class="row-name">—</span><span></span>
          </li>`;
    }
    rowsEl.innerHTML = html;
  }

  let swapTimer;
  function showGenre(i, animate = true) {
    state.idx = (i + GENRES.length) % GENRES.length;
    const g = GENRES[state.idx];
    renderIndex(g, !state.showing);
    clearTimeout(swapTimer);
    if (!animate) {
      board.classList.remove('is-leaving', 'is-entering');
      renderBoard(g);
      return;
    }
    board.classList.remove('is-entering');
    board.classList.add('is-leaving');
    swapTimer = setTimeout(() => {
      renderBoard(g);
      board.classList.remove('is-leaving');
      void board.offsetWidth;
      board.classList.add('is-entering');
      swapTimer = setTimeout(() => board.classList.remove('is-entering'), 1000);
    }, 210);
  }

  // ---------- 自動切り替え ----------
  function startRotation() {
    clearTimeout(state.rotateTimer);
    renderIndex(GENRES[state.idx], true);
    state.rotateTimer = setTimeout(() => {
      if (state.showing) return;
      state.highlight = null;
      showGenre(state.idx + 1);
      startRotation();
    }, cfg.ROTATE_SECONDS * 1000);
  }

  // ---------- 状態表示・時計 ----------
  function setStatus(ok) {
    const dot = $('statusDot');
    const text = $('statusText');
    dot.classList.toggle('is-live', ok);
    dot.classList.toggle('is-wait', !ok);
    if (ok) {
      text.textContent = `最終更新 ${hhmm(state.lastOkAt)}`;
    } else {
      text.textContent = state.lastOkAt ? `通信待ち（最終更新 ${hhmm(state.lastOkAt)}）` : '通信待ち';
    }
  }

  function tickClock() {
    $('clock').textContent = hhmm(Date.now());
  }

  // ---------- 差分から演出を作る ----------
  function diff(prev, next) {
    if (!prev || !prev.genres || !next || !next.genres) return [];
    const events = [];
    GENRES.forEach((g) => {
      const before = new Map((prev.genres[g] || []).map((e) => [e.name, e]));
      (next.genres[g] || []).forEach((e) => {
        const p = before.get(e.name);
        let type = null;
        if (!p) type = e.rank === 1 ? 'record' : 'rankin';
        else if (e.chips > p.chips) type = e.rank === 1 ? 'record' : (e.rank < p.rank ? 'rankup' : 'best');
        if (type) events.push({ genre: g, name: e.name, rank: e.rank, chips: e.chips, from: p ? p.chips : 0, type });
      });
    });
    // 一度にたくさん変わったとき（記録の一括修正など）は上位5件だけ演出する
    events.sort((a, b) => a.rank - b.rank);
    return events.slice(0, 5);
  }

  // ---------- 演出（帯） ----------
  function countUp(el, from, to, ms) {
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = fmt(Math.round(from + (to - from) * eased));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function kicker(ev) {
    switch (ev.type) {
      case 'record': return '新記録';
      case 'rankup': return `${ev.rank}位に順位アップ`;
      case 'best': return `${ev.rank}位・記録更新`;
      default: return `${ev.rank}位にランクイン`;
    }
  }

  function playNext() {
    const ev = state.queue.shift();
    if (!ev) { finishAnnouncements(); return; }
    state.showing = true;
    clearTimeout(state.rotateTimer);

    // お知らせの裏で、その部門の表に切り替えておく
    state.highlight = { genre: ev.genre, names: new Set([...(state.highlight && state.highlight.genre === ev.genre ? state.highlight.names : []), ev.name]) };
    state.idx = GENRES.indexOf(ev.genre);
    board.classList.remove('is-leaving', 'is-entering');
    renderIndex(ev.genre, false);
    renderBoard(ev.genre);

    announce.classList.toggle('is-record', ev.type === 'record');
    $('annGenre').textContent = GENRE_LABEL[ev.genre];
    $('annKicker').textContent = kicker(ev);
    const medal = $('annMedal');
    medal.className = `medal ann-medal ${ev.rank <= 3 ? `m${ev.rank}` : 'is-empty'}`;
    medal.textContent = String(ev.rank);
    $('annName').textContent = ev.name;
    $('annChips').textContent = fmt(ev.from);
    announce.hidden = false;

    requestAnimationFrame(() => {
      announce.classList.remove('is-out');
      announce.classList.add('is-in');
      setTimeout(() => countUp($('annChips'), ev.from, ev.chips, 900), 450);
    });

    setTimeout(() => {
      announce.classList.add('is-out');
      setTimeout(() => {
        announce.classList.remove('is-in', 'is-out');
        announce.hidden = true;
        playNext();
      }, 420);
    }, cfg.POPUP_SECONDS * 1000);
  }

  function finishAnnouncements() {
    state.showing = false;
    showGenre(state.idx, true);
    startRotation();
  }

  function enqueue(events) {
    if (!events.length) return;
    state.queue.push(...events);
    if (!state.showing) playNext();
  }

  // ---------- データ取得 ----------
  async function poll() {
    try {
      const data = await api.ranking();
      const events = state.firstPoll ? [] : diff(state.data, data);
      const changed = JSON.stringify(data.genres) !== JSON.stringify(state.data && state.data.genres);
      state.data = data;
      state.lastOkAt = Date.now();
      state.firstPoll = false;
      store.set(CACHE_KEY, data);
      store.set(CACHE_KEY + '.at', state.lastOkAt);
      setStatus(true);
      if (events.length) enqueue(events);
      else if (changed && !state.showing) renderBoard(GENRES[state.idx]);
    } catch (err) {
      setStatus(false);
    } finally {
      setTimeout(poll, cfg.POLL_SECONDS * 1000);
    }
  }

  // ---------- 操作 ----------
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }

  function preview() {
    const g = GENRES[state.idx];
    const top = (state.data && state.data.genres && state.data.genres[g] && state.data.genres[g][0]) || { name: 'テスト', chips: 1000, rank: 1 };
    enqueue([{ genre: g, name: top.name, rank: 1, chips: top.chips, from: 0, type: 'record' }]);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' && !state.showing) { state.highlight = null; showGenre(state.idx + 1); startRotation(); }
    if (e.key === 'ArrowLeft' && !state.showing) { state.highlight = null; showGenre(state.idx - 1); startRotation(); }
    if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    if (e.key === 'p' || e.key === 'P') preview();
  });
  document.addEventListener('dblclick', toggleFullscreen);

  // マウスを動かさなければカーソルを隠す
  let cursorTimer;
  document.addEventListener('mousemove', () => {
    document.body.classList.remove('hide-cursor');
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => document.body.classList.add('hide-cursor'), 2500);
  });

  // 画面が消えないようにする（対応ブラウザのみ）
  async function keepAwake() {
    try { if ('wakeLock' in navigator) await navigator.wakeLock.request('screen'); } catch { /* 非対応なら何もしない */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });

  // ---------- 開始 ----------
  function init() {
    document.title = `ランキング｜${cfg.EVENT_NAME}`;
    $('eventName').textContent = cfg.EVENT_NAME;
    $('demoFlag').hidden = !isDemo;
    buildIndex();
    tickClock();
    setInterval(tickClock, 1000);
    setStatus(!!state.data);
    if (!state.data) $('statusText').textContent = '接続しています';
    showGenre(0, false);
    startRotation();
    keepAwake();
    poll();
  }

  init();
})();
