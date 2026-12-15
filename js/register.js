/*
 * 登録画面（スタッフのスマホ用）
 *  名前 → 部門 → 枚数 → 確認 → 送信
 *  通信できないときは端末に保存し、電波が戻ったら自動で送信する（同じ登録が二重に入らないよう固有IDつき）
 */
(() => {
  'use strict';
  const {
    cfg, GENRES, GENRE_LABEL, GENRE_NOTE, store, api, isDemo,
    NetworkError, fmt, hhmm, searchKey, uid, escapeHtml,
  } = window.CR;

  const $ = (id) => document.getElementById(id);
  const view = $('view');
  const K = { pass: 'cr.reg.pass', names: 'cr.reg.names', queue: 'cr.reg.queue', last: 'cr.reg.last' };
  const MAX_DIGITS = String(cfg.MAX_CHIPS).length;
  const LIST_LIMIT = 200;

  const savedNames = store.get(K.names) || {};
  const S = {
    pass: store.get(K.pass),
    names: savedNames.names || [],
    namesAt: savedNames.at || null,
    namesLoading: false,
    step: 'name',
    name: null,
    genre: null,
    chips: '',
    query: '',
    best: null,
    bestFor: null,
    last: store.get(K.last),
    sending: false,
    error: null,
    gateMsg: '',
  };

  // ---------- 小さな部品 ----------
  const backspaceSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5h11v14H9l-6-7z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/></svg>';

  let toastTimer;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  // ---------- 未送信の保存 ----------
  const queueGet = () => store.get(K.queue) || [];
  const queueSet = (q) => { store.set(K.queue, q); updatePill(); };
  const queuePush = (rec) => queueSet([...queueGet(), rec]);
  const queueRemove = (id) => queueSet(queueGet().filter((x) => x.id !== id));
  const queueMark = (id, error) => queueSet(queueGet().map((x) => (x.id === id ? Object.assign({}, x, { error }) : x)));

  function setLast(v) {
    S.last = v;
    if (v) store.set(K.last, v); else store.remove(K.last);
  }

  function updatePill() {
    const q = queueGet();
    const pill = $('queuePill');
    pill.hidden = q.length === 0;
    pill.textContent = `未送信 ${q.length}`;
    pill.classList.toggle('is-error', q.some((x) => x.error));
  }

  // ---------- 合言葉が無効になったとき ----------
  function backToGate(message) {
    S.pass = null;
    store.remove(K.pass);
    S.gateMsg = message;
    goto('gate');
  }
  function isAuthError(err) {
    return err && (err.code === 'AUTH' || err.code === 'NOT_CONFIGURED');
  }

  // ---------- 画面の切り替え ----------
  function goto(step, push = true) {
    S.step = step;
    if (push) history.pushState({ step }, '');
    render();
    window.scrollTo(0, 0);
  }
  window.addEventListener('popstate', (e) => {
    const step = (e.state && e.state.step) || 'name';
    if (!S.pass) { S.step = 'gate'; render(); return; }
    if ((step === 'genre' && !S.name) || (step === 'chips' && !S.genre) || (step === 'confirm' && !S.chips)) {
      S.step = 'name';
    } else if (step === 'result' && !S.last) {
      S.step = 'name';
    } else {
      S.step = step === 'gate' ? 'name' : step;
    }
    render();
  });

  const ORDER = ['gate', 'name', 'genre', 'chips', 'confirm', 'result'];
  let shownStep = null;
  function render() {
    document.body.dataset.step = S.step;
    renderCrumbs();
    switch (S.step) {
      case 'gate': renderGate(); break;
      case 'genre': renderGenre(); break;
      case 'chips': renderChips(); break;
      case 'confirm': renderConfirm(); break;
      case 'result': renderResult(); break;
      default: renderName(); break;
    }
    // 手順が変わったときだけ、進む方向に合わせて中身をすべり込ませる
    if (shownStep !== S.step) {
      const dir = ORDER.indexOf(S.step) >= ORDER.indexOf(shownStep) ? 'enter-fwd' : 'enter-back';
      view.classList.remove('enter-fwd', 'enter-back');
      void view.offsetWidth;
      view.classList.add(dir);
      shownStep = S.step;
    }
  }

  // ---------- 入力中の内容（上部） ----------
  function renderCrumbs() {
    const steps = ['name', 'genre', 'chips', 'confirm'];
    const pos = steps.indexOf(S.step);
    const prog = $('progress');
    prog.hidden = S.step === 'gate';
    [...prog.children].forEach((el, i) => el.classList.toggle('is-done', S.step === 'result' || i <= pos));
    $('backBtn').hidden = !['genre', 'chips', 'confirm'].includes(S.step);

    const nav = $('crumbs');
    const show = ['genre', 'chips', 'confirm'].includes(S.step);
    nav.hidden = !show;
    if (!show) return;
    const item = (step, label, valueHtml, enabled) => `
      <button type="button" class="crumb ${S.step === step ? 'is-current' : ''}" data-crumb="${step}" ${enabled ? '' : 'disabled'}>
        <span class="crumb-label">${label}</span>
        <span class="crumb-value ${valueHtml ? '' : 'is-empty'}">${valueHtml || '未選択'}</span>
      </button>`;
    nav.innerHTML =
      item('name', '名前', S.name && escapeHtml(S.name), true) +
      item('genre', '部門', S.genre && GENRE_LABEL[S.genre], !!S.name) +
      item('chips', '枚数', S.chips && `${fmt(S.chips)}枚`, !!S.genre);
  }
  $('crumbs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-crumb]');
    if (b && !b.disabled) goto(b.dataset.crumb);
  });

  // ---------- 合言葉 ----------
  function renderGate() {
    view.innerHTML = `
      <section class="gate">
        <p class="gate-event">${escapeHtml(cfg.EVENT_NAME)}</p>
        <h2>スタッフ用の合言葉</h2>
        <p class="lead">この端末で最初の1回だけ入力します。次からは入力しなくても始められます。</p>
        <form id="gateForm" novalidate>
          <label class="field-label" for="passInput">合言葉</label>
          <input class="field" id="passInput" type="password" autocomplete="current-password">
          <p class="field-err" id="gateErr">${escapeHtml(S.gateMsg || '')}</p>
          <button class="btn btn-primary" type="submit" id="gateBtn">はじめる</button>
        </form>
        ${isDemo ? '<p class="demo-line">お試しモードです。どんな合言葉でも入れます。</p>' : ''}
      </section>`;
    $('gateForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pass = $('passInput').value.trim();
      if (!pass) { $('gateErr').textContent = '合言葉を入力してください'; return; }
      const btn = $('gateBtn');
      btn.disabled = true;
      btn.innerHTML = '<span class="spin"></span>確認しています';
      try {
        await api.call('auth', { pass, role: 'staff' });
        enter(pass);
      } catch (err) {
        if (err instanceof NetworkError) {
          enter(pass);
          toast('通信できないため、合言葉は送信時に確認します');
        } else {
          $('gateErr').textContent = err.message;
          btn.disabled = false;
          btn.textContent = 'はじめる';
        }
      }
    });
  }

  function enter(pass) {
    S.pass = pass;
    S.gateMsg = '';
    store.set(K.pass, pass);
    history.replaceState({ step: 'name' }, '');
    goto('name', false);
    loadNames(false);
    flush();
  }

  // ---------- 名前 ----------
  function renderName() {
    view.innerHTML = `
      <p class="step-count">1 / 4</p>
      <h2 class="step-title">名前を選ぶ</h2>
      <p class="step-lead" id="namesMeta"></p>
      <div class="search">
        <input type="search" id="q" placeholder="名前で検索" aria-label="名前で検索" autocomplete="off" enterkeyhint="search" value="${escapeHtml(S.query)}">
      </div>
      <div id="nameList"></div>`;
    $('q').addEventListener('input', (e) => { S.query = e.target.value; renderNameList(); });
    renderNameList();
  }

  function renderNameList() {
    const meta = $('namesMeta');
    const box = $('nameList');
    if (!box) return;
    meta.textContent = S.namesLoading ? '名簿を読み込んでいます'
      : S.names.length ? `名簿 ${S.names.length}人・${hhmm(S.namesAt)} 更新・受付の新しい順` : '名簿がまだありません';

    if (!S.names.length) {
      box.innerHTML = S.namesLoading
        ? `<ul class="skeleton" aria-hidden="true">${[46, 30, 54, 38, 42, 26].map((w) => `<li style="--w:${w}%"></li>`).join('')}</ul>`
        : `<div class="empty-state">
            <p>名簿を読み込めていません。電波を確認してから、読み込み直してください。</p>
            <button type="button" class="btn btn-ghost" data-act="reload">名簿を読み込み直す</button>
          </div>`;
      return;
    }
    const key = searchKey(S.query);
    const hits = key ? S.names.filter((n) => searchKey(n).includes(key)) : S.names;
    if (!hits.length) {
      box.innerHTML = `<div class="empty-state">
        <p>「${escapeHtml(S.query)}」に一致する名前はありません。受付で登録されたばかりの人は、名簿を読み込み直すと出てきます。</p>
        <button type="button" class="btn btn-ghost" data-act="reload">名簿を読み込み直す</button>
      </div>`;
      return;
    }
    const shown = hits.slice(0, LIST_LIMIT);
    box.innerHTML = `<ul class="list">${shown.map((n) => `<li><button type="button" class="list-btn" data-name="${escapeHtml(n)}"><span class="list-name">${escapeHtml(n)}</span></button></li>`).join('')}</ul>
      ${hits.length > shown.length ? `<p class="list-note">ほか${hits.length - shown.length}人。検索で絞り込んでください。</p>` : ''}`;
  }

  view.addEventListener('click', (e) => {
    const nameBtn = e.target.closest('[data-name]');
    if (nameBtn) { selectName(nameBtn.dataset.name); return; }
    const genreBtn = e.target.closest('[data-genre]');
    if (genreBtn) { S.genre = genreBtn.dataset.genre; goto('chips'); return; }
    const key = e.target.closest('[data-key]');
    if (key) { pressKey(key.dataset.key); return; }
    const act = e.target.closest('[data-act]');
    if (act) handleAction(act.dataset.act);
  });

  function selectName(name) {
    if (S.name !== name) { S.genre = null; S.chips = ''; }
    S.name = name;
    S.error = null;
    goto('genre');
    loadBest();
  }

  async function loadNames(manual) {
    if (!S.pass) return;
    S.namesLoading = true;
    if (S.step === 'name') renderNameList();
    try {
      const res = await api.call('names', { pass: S.pass });
      S.names = res.names || [];
      S.namesAt = Date.now();
      store.set(K.names, { names: S.names, at: S.namesAt });
      if (manual) toast(`名簿を読み込みました（${S.names.length}人）`);
    } catch (err) {
      if (isAuthError(err)) { backToGate(err.message); return; }
      if (manual || !S.names.length) {
        toast(err instanceof NetworkError ? '通信できません。保存済みの名簿を使います' : err.message);
      }
    } finally {
      S.namesLoading = false;
      if (S.step === 'name') renderNameList();
    }
  }

  // ---------- 部門 ----------
  async function loadBest() {
    const name = S.name;
    S.best = null;
    S.bestFor = null;
    try {
      const res = await api.call('player', { pass: S.pass, name });
      if (S.name !== name) return;
      S.best = res.best;
      S.bestFor = name;
    } catch (err) {
      if (S.name !== name) return;
      S.best = 'unknown';
      S.bestFor = name;
    }
    if (S.step === 'genre' || S.step === 'confirm') render();
  }

  function bestText(g) {
    if (S.bestFor !== S.name) return '自己最高を確認中…';
    if (S.best === 'unknown' || !S.best) return '自己最高：通信できず確認不可';
    const b = S.best[g];
    return b ? `自己最高 ${fmt(b.chips)}枚・${b.rank}位` : 'まだ記録なし';
  }

  function renderGenre() {
    view.innerHTML = `
      <p class="step-count">2 / 4</p>
      <h2 class="step-title">部門を選ぶ</h2>
      <ul class="list">
        ${GENRES.map((g) => `<li>
          <button type="button" class="list-btn genre-btn ${S.genre === g ? 'is-selected' : ''}" data-genre="${g}">
            <span class="genre-text">
              <span class="list-name">${GENRE_LABEL[g]}</span>
              <span class="genre-best">${bestText(g)}</span>
            </span>
          </button>
        </li>`).join('')}
      </ul>`;
  }

  // ---------- 枚数 ----------
  function chipsError() {
    const n = Number(S.chips || 0);
    if (n > cfg.MAX_CHIPS) return `上限は${fmt(cfg.MAX_CHIPS)}枚です`;
    return '';
  }

  function renderChips() {
    view.innerHTML = `
      <p class="step-count">3 / 4</p>
      <h2 class="step-title">枚数を入力</h2>
      <p class="step-lead">${GENRE_LABEL[S.genre]}：${GENRE_NOTE[S.genre]}</p>
      <div class="amount" aria-live="polite">
        <span class="amount-num num" id="amountNum"></span><span class="amount-unit">枚</span>
      </div>
      <p class="amount-err" id="amountErr"></p>
      <div class="keypad">
        ${['7', '8', '9', '4', '5', '6', '1', '2', '3'].map((d) => `<button type="button" class="key" data-key="${d}">${d}</button>`).join('')}
        <button type="button" class="key key-sub" data-key="clear">消去</button>
        <button type="button" class="key" data-key="0">0</button>
        <button type="button" class="key key-sub" data-key="back" aria-label="1文字消す">${backspaceSvg}</button>
      </div>
      <div class="dock"><div class="dock-inner">
        <button type="button" class="btn btn-primary" id="toConfirm" data-act="toConfirm">確認へ進む</button>
      </div></div>`;
    updateAmount();
  }

  function updateAmount() {
    const el = $('amountNum');
    if (!el) return;
    const n = Number(S.chips || 0);
    el.textContent = fmt(n);
    el.classList.toggle('is-zero', n === 0);
    const err = chipsError();
    $('amountErr').textContent = err;
    $('toConfirm').disabled = n < 1 || !!err;
  }

  function pressKey(k) {
    if (k === 'clear') S.chips = '';
    else if (k === 'back') S.chips = S.chips.slice(0, -1);
    else if (S.chips.length < MAX_DIGITS) S.chips = (S.chips + k).replace(/^0+/, '');
    updateAmount();
  }

  // 物理キーボード（PCで確認するとき用）
  document.addEventListener('keydown', (e) => {
    if (S.step !== 'chips') return;
    if (/^[0-9]$/.test(e.key)) pressKey(e.key);
    else if (e.key === 'Backspace') pressKey('back');
    else if (e.key === 'Enter' && !$('toConfirm').disabled) goto('confirm');
  });

  // ---------- 確認 ----------
  function ticketHtml(rec) {
    return `<dl class="facts">
      <div class="fact"><dt>名前</dt><dd>${escapeHtml(rec.name)}</dd></div>
      <div class="fact"><dt>部門</dt><dd>${GENRE_LABEL[rec.genre]}</dd></div>
      <div class="fact is-big"><dt>枚数</dt><dd><span class="num">${fmt(rec.chips)}</span><small>枚</small></dd></div>
    </dl>`;
  }

  function renderConfirm() {
    const n = Number(S.chips);
    let bestLine = '';
    if (S.bestFor === S.name && S.best && S.best !== 'unknown') {
      const b = S.best[S.genre];
      if (!b) bestLine = 'この部門ではじめての記録です。';
      else if (n > b.chips) bestLine = `今の自己最高は${fmt(b.chips)}枚（${b.rank}位）です。記録が更新されます。`;
      else bestLine = `今の自己最高は${fmt(b.chips)}枚（${b.rank}位）です。これを下回るため、順位は変わりません。`;
    }
    view.innerHTML = `
      <p class="step-count">4 / 4</p>
      <h2 class="step-title">この内容で登録しますか</h2>
      ${S.error ? `<p class="notice is-error">${escapeHtml(S.error)}</p>` : ''}
      ${ticketHtml({ name: S.name, genre: S.genre, chips: n })}
      ${bestLine ? `<p class="after-note">${bestLine}</p>` : ''}
      <div class="dock"><div class="dock-inner">
        <button type="button" class="btn btn-primary" data-act="submit" ${S.sending ? 'disabled' : ''}>
          ${S.sending ? '<span class="spin"></span>送信しています' : '登録する'}
        </button>
        <button type="button" class="btn btn-text" data-act="edit" ${S.sending ? 'disabled' : ''}>枚数を直す</button>
      </div></div>`;
  }

  async function submit() {
    if (S.sending) return;
    const record = { id: uid(), name: S.name, genre: S.genre, chips: Number(S.chips), createdAt: Date.now() };
    S.sending = true;
    S.error = null;
    render();
    let next = null;
    try {
      const outcome = await api.call('register', { pass: S.pass, record });
      setLast({ record, status: 'sent', outcome });
      next = 'result';
    } catch (err) {
      if (err instanceof NetworkError) {
        queuePush(record);
        setLast({ record, status: 'queued' });
        next = 'result';
      } else if (isAuthError(err)) {
        S.sending = false;
        backToGate(err.message);
        return;
      } else {
        S.error = err.message;
      }
    }
    S.sending = false;
    if (next) {
      clearEntry();
      goto(next);
    } else {
      render();
    }
  }

  function clearEntry() {
    S.name = null; S.genre = null; S.chips = ''; S.query = ''; S.best = null; S.bestFor = null; S.error = null;
  }

  // ---------- 結果 ----------
  function outcomeLines(o, rec) {
    const label = GENRE_LABEL[rec.genre];
    if (o.duplicate) return ['この登録はすでに送信されています', ''];
    if (!o.improved) return [`自己最高（${fmt(o.prevBest)}枚）に届かなかったため、順位は変わりません`, `${label}の今の順位：${o.rank}位`];
    if (o.rank === 1) return [`${label}で1位になりました`, '表示画面で新記録の演出が流れます'];
    if (o.inTop) {
      if (o.prevRank && o.prevRank <= o.topN && o.rank < o.prevRank) return [`${label}で${o.prevRank}位から${o.rank}位に上がりました`, '表示画面で演出が流れます'];
      if (o.prevRank && o.prevRank === o.rank) return [`${label} ${o.rank}位のまま、記録を更新しました`, '表示画面で演出が流れます'];
      return [`${label}で${o.rank}位にランクインしました`, '表示画面でランクインの演出が流れます'];
    }
    return [`自己最高を更新しました（${label} ${o.rank}位）`, `${o.topN}位以内に入ると表示画面に載ります`];
  }

  function renderResult() {
    const L = S.last;
    if (!L) { goto('name', false); return; }
    let status; let title; let msg; let sub;
    if (L.status === 'queued') {
      status = '<p class="status-line is-wait">未送信・この端末に保存中</p>';
      title = '未送信として保存しました';
      msg = '通信できなかったため、この端末に保存しました。';
      sub = '電波が戻ると自動で送信します。そのまま次の人を登録できます。';
    } else {
      status = '<p class="status-line is-ok">送信済み</p>';
      title = '登録しました';
      [msg, sub] = outcomeLines(L.outcome || {}, L.record);
    }
    view.innerHTML = `
      <section class="result">
        ${status}
        <h2 class="result-title">${title}</h2>
        <p class="result-msg">${escapeHtml(msg)}</p>
        <p class="result-sub">${escapeHtml(sub || '')}</p>
        ${ticketHtml(L.record)}
      </section>
      <div class="dock"><div class="dock-inner">
        <button type="button" class="btn btn-primary" data-act="next">次の人を登録</button>
        <button type="button" class="btn btn-danger" data-act="askCancel">この登録を取り消す</button>
      </div></div>`;
  }

  // ---------- 取り消し ----------
  function askCancel() {
    const L = S.last;
    if (!L) return;
    openSheet('この登録を取り消しますか', `
      ${ticketHtml(L.record)}
      <p class="after-note" style="margin:0 0 18px">取り消した記録はランキングから外れます。間違えた場合は管理画面で元に戻せます。</p>
      <button type="button" class="btn btn-danger" data-sheet="doCancel">取り消す</button>
      <button type="button" class="btn btn-ghost" data-sheet="close">やめる</button>`);
  }

  async function cancelLast() {
    const L = S.last;
    if (!L) return;
    const id = L.record.id;
    if (queueGet().some((x) => x.id === id)) {
      queueRemove(id);
      setLast(null);
      closeSheet();
      toast('取り消しました');
      goto('name');
      return;
    }
    try {
      await api.call('cancel', { pass: S.pass, id });
      setLast(null);
      closeSheet();
      toast('取り消しました');
      goto('name');
    } catch (err) {
      if (isAuthError(err)) { closeSheet(); backToGate(err.message); return; }
      toast(err instanceof NetworkError
        ? '通信できないため取り消せませんでした。電波を確認してもう一度押してください'
        : err.message);
    }
  }

  // ---------- 操作 ----------
  function handleAction(act) {
    switch (act) {
      case 'reload': loadNames(true); break;
      case 'toConfirm': if (!$('toConfirm').disabled) goto('confirm'); break;
      case 'submit': submit(); break;
      case 'edit': goto('chips'); break;
      case 'next': clearEntry(); goto('name'); break;
      case 'askCancel': askCancel(); break;
      default: break;
    }
  }

  // ---------- 未送信の自動送信 ----------
  let flushing = false;
  async function flush() {
    if (flushing || !S.pass) return;
    const pending = queueGet().filter((x) => !x.error);
    if (!pending.length) return;
    flushing = true;
    let sent = 0;
    try {
      for (const item of pending) {
        try {
          const outcome = await api.call('register', { pass: S.pass, record: item });
          queueRemove(item.id);
          sent += 1;
          if (S.last && S.last.record.id === item.id) {
            setLast({ record: S.last.record, status: 'sent', outcome });
            if (S.step === 'result') render();
          }
        } catch (err) {
          if (err instanceof NetworkError) break;
          if (isAuthError(err)) { backToGate(err.message); break; }
          queueMark(item.id, err.message);
        }
      }
    } finally {
      flushing = false;
      updatePill();
      if (sent) toast(`未送信の${sent}件を送信しました`);
      if (!$('sheet').hidden && $('sheet').dataset.kind === 'queue') openQueue();
    }
  }
  window.addEventListener('online', flush);
  setInterval(flush, 15000);

  // ---------- 下から出るシート ----------
  function openSheet(title, html, kind = '') {
    $('sheetTitle').textContent = title;
    $('sheetBody').innerHTML = html;
    $('sheet').dataset.kind = kind;
    $('sheet').hidden = false;
    $('sheetBackdrop').hidden = false;
  }
  function closeSheet() {
    $('sheet').hidden = true;
    $('sheetBackdrop').hidden = true;
  }
  $('sheetBackdrop').addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

  function openQueue() {
    const q = queueGet();
    if (!q.length) {
      openSheet('未送信の登録', '<p class="after-note" style="margin:0 0 18px">未送信の登録はありません。</p><button type="button" class="btn btn-ghost" data-sheet="close">閉じる</button>', 'queue');
      return;
    }
    openSheet('未送信の登録', `
      <ul class="sheet-list">
        ${q.map((x) => `<li>
          <div>
            <div class="what">${escapeHtml(x.name)}／${GENRE_LABEL[x.genre]}／${fmt(x.chips)}枚</div>
            <div class="state ${x.error ? 'is-error' : ''}">${x.error ? `送信できません：${escapeHtml(x.error)}` : `${hhmm(x.createdAt)} に登録・送信待ち`}</div>
          </div>
          ${x.error ? `<button type="button" class="mini-btn" data-sheet="drop" data-id="${x.id}">削除</button>` : ''}
        </li>`).join('')}
      </ul>
      <button type="button" class="btn btn-primary" data-sheet="flush">今すぐ送信</button>
      <button type="button" class="btn btn-ghost" data-sheet="close">閉じる</button>`, 'queue');
  }

  function openMenu() {
    const L = S.last;
    const q = queueGet();
    openSheet('メニュー', `<div class="menu">
      <button type="button" class="menu-item" data-sheet="reload">名簿を読み込み直す
        <small>${S.names.length ? `${S.names.length}人・${hhmm(S.namesAt)}更新` : 'まだ読み込めていません'}</small></button>
      ${L ? `<button type="button" class="menu-item is-danger" data-sheet="askCancel">直前の登録を取り消す
        <small>${escapeHtml(L.record.name)}／${GENRE_LABEL[L.record.genre]}／${fmt(L.record.chips)}枚</small></button>` : ''}
      ${q.length ? `<button type="button" class="menu-item" data-sheet="queue">未送信の登録を見る<small>${q.length}件</small></button>` : ''}
      <button type="button" class="menu-item" data-sheet="relogin">合言葉を入れ直す</button></div>
      <p class="menu-foot">${isDemo ? '接続先：お試しモード（このブラウザ内のサンプル）' : '接続先：Google Apps Script'}</p>`, 'menu');
  }

  $('sheetBody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sheet]');
    if (!b) return;
    switch (b.dataset.sheet) {
      case 'close': closeSheet(); break;
      case 'doCancel': cancelLast(); break;
      case 'askCancel': askCancel(); break;
      case 'reload': closeSheet(); loadNames(true); break;
      case 'queue': openQueue(); break;
      case 'flush': flush(); break;
      case 'drop': queueRemove(b.dataset.id); openQueue(); break;
      case 'relogin': closeSheet(); backToGate(''); break;
      default: break;
    }
  });

  $('menuBtn').addEventListener('click', openMenu);
  $('backBtn').addEventListener('click', () => history.back());
  $('queuePill').addEventListener('click', openQueue);

  // ---------- 開始 ----------
  updatePill();
  if (S.pass) {
    history.replaceState({ step: 'name' }, '');
    S.step = 'name';
    render();
    loadNames(false);
    flush();
  } else {
    S.step = 'gate';
    render();
  }
})();
