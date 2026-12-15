/*
 * 3つの画面で共通に使う処理
 *  - GAS との通信（GAS_URL が空のときは「お試しモード」でブラウザ内のデータを使う）
 *  - 端末への保存（localStorage）
 *  - ランキングの計算・数値の書式・検索用の文字の正規化
 *  - 部門アイコン・チップ型の順位バッジ
 */
(() => {
  'use strict';

  const cfg = Object.assign({
    GAS_URL: '', EVENT_NAME: '文化祭カジノ', ROTATE_SECONDS: 28, POLL_SECONDS: 10,
    POPUP_SECONDS: 6, TOP_N: 10, MAX_CHIPS: 9999999,
  }, window.CASINO_CONFIG || {});
  cfg.GAS_URL = String(cfg.GAS_URL || '').trim();

  const GENRES = ['max', 'blackjack', 'roulette', 'poker'];
  const GENRE_LABEL = { max: '最高額', blackjack: 'ブラックジャック', roulette: 'ルーレット', poker: 'ポーカー' };
  const GENRE_NOTE = {
    max: '持っていたチップの最高枚数',
    blackjack: '1回の勝負で勝った最高枚数',
    roulette: '1回の勝負で勝った最高枚数',
    poker: '1回の勝負で勝った最高枚数',
  };

  // ---------- 端末への保存 ----------
  const store = {
    get(key, fallback = null) {
      try {
        const v = localStorage.getItem(key);
        return v == null ? fallback : JSON.parse(v);
      } catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
    },
    remove(key) {
      try { localStorage.removeItem(key); } catch { /* 何もしない */ }
    },
  };

  // ---------- エラーの種類 ----------
  class NetworkError extends Error {
    constructor(message) { super(message); this.name = 'NetworkError'; }
  }
  class ApiError extends Error {
    constructor(code, message) { super(message || code); this.name = 'ApiError'; this.code = code; }
  }

  // ---------- 書式・文字 ----------
  const fmt = (n) => Number(n || 0).toLocaleString('ja-JP');

  const hhmm = (t) => {
    const d = new Date(t);
    if (Number.isNaN(d.getTime())) return '--:--';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  const dateTime = (t) => {
    const d = new Date(t);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getMonth() + 1}/${d.getDate()} ${hhmm(d)}:${String(d.getSeconds()).padStart(2, '0')}`;
  };

  /** 検索用：全角半角・ひらがなカタカナ・大文字小文字・空白の違いをなくす */
  const searchKey = (s) => String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s　・･]/g, '');

  const normalizeName = (v) => String(v == null ? '' : v).replace(/[\s　]+/g, ' ').trim();

  const uid = () => {
    if (window.crypto && crypto.randomUUID) return 'r' + crypto.randomUUID().replace(/-/g, '');
    const a = new Uint8Array(16);
    (window.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => { a[i] = Math.random() * 256; });
    return 'r' + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  };

  const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);

  // ---------- ランキング計算（GAS と同じ規則） ----------
  function standings(records) {
    const best = {};
    GENRES.forEach((g) => { best[g] = new Map(); });
    records.forEach((r) => {
      if (r.status !== 'active' || !best[r.genre]) return;
      const cur = best[r.genre].get(r.name);
      if (!cur || r.chips > cur.chips || (r.chips === cur.chips && r.timestamp < cur.at)) {
        best[r.genre].set(r.name, { name: r.name, chips: r.chips, at: r.timestamp });
      }
    });
    const table = {};
    GENRES.forEach((g) => {
      const list = [...best[g].values()].sort((a, b) => b.chips - a.chips || a.at - b.at);
      let rank = 0;
      list.forEach((e, i) => {
        if (i === 0 || e.chips !== list[i - 1].chips) rank = i + 1;
        e.rank = rank;
      });
      table[g] = list;
    });
    return table;
  }

  // ---------- 通信 ----------
  async function http(method, { query, body } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const url = new URL(cfg.GAS_URL);
      if (query) Object.entries(query).forEach(([k, v]) => url.searchParams.set(k, v));
      const init = method === 'GET'
        ? { method: 'GET', cache: 'no-store', signal: ctrl.signal }
        : {
          method: 'POST',
          body: JSON.stringify(body || {}),
          // text/plain にすると事前確認（CORS preflight）が発生せず、GAS で受け取れる
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          signal: ctrl.signal,
        };
      const res = await fetch(url.toString(), init);
      if (!res.ok) throw new NetworkError(`HTTP ${res.status}`);
      let data;
      try { data = await res.json(); } catch { throw new NetworkError('応答を読み取れませんでした'); }
      if (!data || data.ok !== true) throw new ApiError((data && data.code) || 'SERVER_ERROR', data && data.message);
      return data;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new NetworkError(err && err.message ? err.message : '通信できませんでした');
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------- お試しモード（GAS_URL が空のとき） ----------
  const Demo = (() => {
    const KEY = 'cr.demo.records';
    const NAMES = [
      'やまだ たろう', 'さくら', 'Kenta', 'すずき みお', 'たかはし', 'ゆうと', 'あおい', 'Mika',
      'いとう れん', 'こばやし', 'はると', 'ひなた', 'なかむら', 'そうた', 'Rio', 'まつもと ゆい',
      'きむら', 'みなと', 'えま', 'しょうへい', 'つむぎ', 'Leo', 'かいと', 'ことね',
    ];
    const rand = (() => {           // 毎回同じサンプルになる乱数
      let s = 20261223;
      return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    })();
    function seed() {
      const now = Date.now();
      const recs = [];
      NAMES.forEach((name, i) => {
        GENRES.forEach((g) => {
          if (rand() < 0.35) return;
          const base = g === 'max' ? 2600 : 900;
          const chips = Math.round((base + rand() * base * 3.2) / 50) * 50;
          recs.push({ id: uid(), timestamp: now - (7200 - i * 240) * 1000, name, genre: g, chips, status: 'active' });
        });
      });
      store.set(KEY, recs);
      return recs;
    }
    const load = () => store.get(KEY) || seed();
    const save = (r) => store.set(KEY, r);
    const checkPass = (pass) => {
      if (!String(pass || '').trim()) throw new ApiError('AUTH', '合言葉が違います');
    };

    function handle(action, p = {}) {
      const recs = load();
      switch (action) {
        case 'ranking': {
          const t = standings(recs);
          const genres = {};
          GENRES.forEach((g) => {
            genres[g] = t[g].filter((e) => e.rank <= cfg.TOP_N).map(({ rank, name, chips }) => ({ rank, name, chips }));
          });
          return { ok: true, generatedAt: new Date().toISOString(), topN: cfg.TOP_N, genres, demo: true };
        }
        case 'auth': checkPass(p.pass); return { ok: true, role: p.role || 'staff' };
        case 'names': checkPass(p.pass); return { ok: true, names: [...NAMES].reverse() };
        case 'player': {
          checkPass(p.pass);
          const t = standings(recs);
          const best = {};
          GENRES.forEach((g) => {
            const e = t[g].find((x) => x.name === p.name);
            best[g] = e ? { chips: e.chips, rank: e.rank } : null;
          });
          return { ok: true, name: p.name, best, topN: cfg.TOP_N };
        }
        case 'register': {
          checkPass(p.pass);
          const r = p.record;
          if (!NAMES.includes(r.name)) throw new ApiError('NAME_NOT_FOUND', `「${r.name}」は名簿にありません`);
          const dup = recs.find((x) => x.id === r.id);
          const before = standings(recs)[r.genre].find((e) => e.name === r.name) || null;
          if (!dup) recs.push({ id: r.id, timestamp: r.createdAt || Date.now(), name: r.name, genre: r.genre, chips: r.chips, status: 'active' });
          save(recs);
          const cur = standings(recs)[r.genre].find((e) => e.name === r.name) || null;
          return {
            ok: true, duplicate: !!dup, record: r, best: cur && cur.chips, rank: cur && cur.rank,
            inTop: !!(cur && cur.rank <= cfg.TOP_N), prevBest: before && before.chips, prevRank: before && before.rank,
            improved: !before || (cur && cur.chips > before.chips), topN: cfg.TOP_N,
          };
        }
        case 'cancel': case 'void': case 'restore': {
          checkPass(p.pass);
          const r = recs.find((x) => x.id === p.id);
          if (!r) throw new ApiError('NOT_FOUND', '記録が見つかりません');
          r.status = action === 'restore' ? 'active' : 'void';
          r.updatedAt = Date.now();
          save(recs);
          return { ok: true, id: r.id, status: r.status };
        }
        case 'update': {
          checkPass(p.pass);
          const r = recs.find((x) => x.id === p.id);
          if (!r) throw new ApiError('NOT_FOUND', '記録が見つかりません');
          r.chips = Number(p.chips);
          r.updatedAt = Date.now();
          save(recs);
          return { ok: true, id: r.id, chips: r.chips };
        }
        case 'list':
          checkPass(p.pass);
          return { ok: true, records: [...recs].sort((a, b) => b.timestamp - a.timestamp), maxChips: cfg.MAX_CHIPS };
        default:
          throw new ApiError('UNKNOWN_ACTION', '不明な操作です');
      }
    }

    return {
      call: async (action, payload) => {
        await new Promise((r) => setTimeout(r, 180));        // 通信している感覚を再現
        if (store.get('cr.demo.offline')) throw new NetworkError('お試しモード：オフライン');
        return JSON.parse(JSON.stringify(handle(action, payload)));
      },
      reset: () => store.remove(KEY),
    };
  })();

  const isDemo = !cfg.GAS_URL;

  const api = {
    /** 公開情報：ランキング */
    ranking() {
      return isDemo ? Demo.call('ranking') : http('GET', { query: { action: 'ranking', t: Date.now() } });
    },
    /** 合言葉が必要な操作 */
    call(action, payload = {}) {
      return isDemo ? Demo.call(action, payload) : http('POST', { body: Object.assign({ action }, payload) });
    },
  };

  window.CR = {
    cfg, GENRES, GENRE_LABEL, GENRE_NOTE,
    store, api, isDemo, Demo, NetworkError, ApiError,
    fmt, hhmm, dateTime, searchKey, normalizeName, uid, escapeHtml, standings,
  };
})();
