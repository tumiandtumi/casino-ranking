/*
 * 管理画面：全記録の確認・枚数の修正・取り消し・復元
 */
(() => {
  'use strict';
  const { cfg, GENRES, GENRE_LABEL, store, api, isDemo, NetworkError, fmt, hhmm, dateTime, searchKey, escapeHtml, standings } = window.CR;

  const $ = (id) => document.getElementById(id);
  const PASS_KEY = 'cr.admin.pass';
  const S = {
    pass: store.get(PASS_KEY),
    records: [],
    maxChips: cfg.MAX_CHIPS,
    editing: null,
    loadedAt: null,
    seen: null,          // 前回読み込んだ記録ID（新着を色付けするため）
  };

  let toastTimer;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3000);
  }

  function showLogin(msg = '') {
    $('login').hidden = false;
    $('panel').hidden = true;
    $('headActions').hidden = true;
    $('loginErr').textContent = msg;
    $('demoNote').hidden = !isDemo;
    $('adminPass').focus();
  }

  function showPanel() {
    $('login').hidden = true;
    $('panel').hidden = false;
    $('headActions').hidden = false;
  }

  function handleError(err) {
    if (err && (err.code === 'AUTH' || err.code === 'NOT_CONFIGURED')) {
      store.remove(PASS_KEY);
      S.pass = null;
      showLogin(err.message);
      return;
    }
    toast(err instanceof NetworkError ? '通信できませんでした。電波を確認してください' : err.message);
  }

  // ---------- 読み込み ----------
  async function load(quiet) {
    const btn = $('reloadBtn');
    btn.disabled = true;
    try {
      const res = await api.call('list', { pass: S.pass });
      const prev = S.seen;
      S.records = res.records || [];
      S.maxChips = res.maxChips || cfg.MAX_CHIPS;
      S.seen = new Set(S.records.map((r) => r.id));
      S.fresh = prev ? new Set(S.records.filter((r) => !prev.has(r.id)).map((r) => r.id)) : new Set();
      S.loadedAt = Date.now();
      render();
      if (!quiet) toast('最新の記録を読み込みました');
    } catch (err) {
      handleError(err);
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- 表示 ----------
  function renderSummary() {
    const table = standings(S.records);
    $('summary').innerHTML = GENRES.map((g) => {
      const top = table[g][0];
      return `<div class="sum">
        <div class="sum-genre">${GENRE_LABEL[g]}</div>
        <div class="sum-top">${top ? `1位 <b>${escapeHtml(top.name)}</b> <span class="num">${fmt(top.chips)}</span>枚・${table[g].length}人` : 'まだ記録なし'}</div>
      </div>`;
    }).join('');
  }

  function filtered() {
    const q = searchKey($('fName').value);
    const g = $('fGenre').value;
    const withVoid = $('fVoid').checked;
    return S.records.filter((r) =>
      (withVoid || r.status === 'active') &&
      (!g || r.genre === g) &&
      (!q || searchKey(r.name).includes(q)));
  }

  function rowHtml(r) {
    const isVoid = r.status !== 'active';
    const editing = S.editing === r.id;
    const chipsCell = editing
      ? `<span class="edit"><input class="input" id="editInput" type="number" inputmode="numeric" min="1" max="${S.maxChips}" value="${r.chips}" aria-label="新しい枚数"></span>`
      : fmt(r.chips);
    let ops;
    if (editing) {
      ops = `<button type="button" class="button primary" data-op="save" data-id="${r.id}">保存</button>
             <button type="button" class="button" data-op="stopEdit">やめる</button>`;
    } else if (isVoid) {
      ops = `<button type="button" class="button" data-op="restore" data-id="${r.id}">元に戻す</button>`;
    } else {
      ops = `<button type="button" class="button" data-op="edit" data-id="${r.id}">枚数を修正</button>
             <button type="button" class="button" data-op="void" data-id="${r.id}">取り消す</button>`;
    }
    return `<tr class="${isVoid ? 'is-void' : ''} ${S.fresh && S.fresh.has(r.id) ? 'is-new' : ''}">
      <td class="when">${dateTime(r.timestamp)}</td>
      <td class="who">${escapeHtml(r.name)}</td>
      <td class="genre-cell">${GENRE_LABEL[r.genre] || escapeHtml(r.genre)}</td>
      <td class="num">${chipsCell}</td>
      <td class="state"><span class="badge ${isVoid ? 'void' : 'ok'}">${isVoid ? '取り消し' : '有効'}</span></td>
      <td class="ops">${ops}</td>
    </tr>`;
  }

  function render() {
    renderSummary();
    const list = filtered();
    $('tbody').innerHTML = list.map(rowHtml).join('');
    $('empty').hidden = list.length > 0;
    const active = S.records.filter((r) => r.status === 'active').length;
    $('loadedAt').textContent = `有効 ${active}件・取り消し ${S.records.length - active}件　${hhmm(S.loadedAt)} 時点`;
    if (S.editing) {
      const input = $('editInput');
      if (input) { input.focus(); input.select(); }
    }
  }

  // ---------- 確認ダイアログ ----------
  function confirmDialog(title, text, okLabel) {
    const dlg = $('confirmDlg');
    $('dlgTitle').textContent = title;
    $('dlgText').textContent = text;
    $('dlgOk').textContent = okLabel;
    dlg.returnValue = '';
    dlg.showModal();
    return new Promise((resolve) => {
      dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    });
  }

  // ---------- 操作 ----------
  async function run(action, payload, doneMsg) {
    try {
      await api.call(action, Object.assign({ pass: S.pass }, payload));
      toast(doneMsg);
      S.editing = null;
      await load(true);
    } catch (err) {
      handleError(err);
    }
  }

  $('tbody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-op]');
    if (!b) return;
    const rec = S.records.find((r) => r.id === b.dataset.id);
    switch (b.dataset.op) {
      case 'edit': S.editing = rec.id; render(); break;
      case 'stopEdit': S.editing = null; render(); break;
      case 'save': {
        const n = Number($('editInput').value);
        if (!Number.isInteger(n) || n < 1 || n > S.maxChips) {
          toast(`枚数は1〜${fmt(S.maxChips)}の整数で入力してください`);
          return;
        }
        if (n === rec.chips) { S.editing = null; render(); return; }
        b.disabled = true;
        await run('update', { id: rec.id, chips: n }, `${rec.name}さんの枚数を${fmt(n)}枚に修正しました`);
        break;
      }
      case 'void': {
        const ok = await confirmDialog('この記録を取り消しますか',
          `${rec.name}／${GENRE_LABEL[rec.genre]}／${fmt(rec.chips)}枚。ランキングから外れます。あとで「元に戻す」で復元できます。`, '取り消す');
        if (ok) await run('void', { id: rec.id }, '記録を取り消しました');
        break;
      }
      case 'restore':
        await run('restore', { id: rec.id }, '記録を元に戻しました');
        break;
      default: break;
    }
  });

  $('tbody').addEventListener('keydown', (e) => {
    if (e.target.id !== 'editInput') return;
    if (e.key === 'Enter') { const btn = document.querySelector('[data-op="save"]'); if (btn) btn.click(); }
    if (e.key === 'Escape') { S.editing = null; render(); }
  });

  ['fName', 'fGenre', 'fVoid'].forEach((id) => $(id).addEventListener('input', render));
  $('reloadBtn').addEventListener('click', () => load(false));
  $('logoutBtn').addEventListener('click', () => {
    store.remove(PASS_KEY);
    S.pass = null;
    showLogin('');
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pass = $('adminPass').value.trim();
    if (!pass) { $('loginErr').textContent = '合言葉を入力してください'; return; }
    $('loginBtn').disabled = true;
    try {
      await api.call('auth', { pass, role: 'admin' });
      S.pass = pass;
      store.set(PASS_KEY, pass);
      $('adminPass').value = '';
      showPanel();
      await load(true);
    } catch (err) {
      $('loginErr').textContent = err instanceof NetworkError ? '通信できませんでした。電波を確認してください' : err.message;
    } finally {
      $('loginBtn').disabled = false;
    }
  });

  // 編集中でなければ30秒ごとに最新にする
  setInterval(() => {
    if (S.pass && !S.editing && !$('panel').hidden && !$('confirmDlg').open) load(true);
  }, 30000);

  if (S.pass) { showPanel(); load(true); } else { showLogin(); }
})();
