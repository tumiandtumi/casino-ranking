/**
 * 文化祭カジノ ランキング表 — サーバー側（Google Apps Script）
 *
 * 使い方（くわしくは README.md）
 *   1. 記録用スプレッドシートで「拡張機能 → Apps Script」を開き、このファイルの中身を全部貼り付けて保存
 *   2. 関数「setup」を一度実行して権限を承認（またはシートを開き直してメニュー「ランキング → 初期設定」）
 *   3. メニュー「ランキング」から、スタッフ用・管理者用の合言葉を設定
 *   4. デプロイ → 新しいデプロイ → ウェブアプリ（実行ユーザー：自分 / アクセス：全員）
 */

// ===== 基本設定 =========================================================
// 名前シートの場所。スクリプトプロパティ NAME_SHEET_ID / NAME_SHEET_TAB を設定すると、そちらが優先されます。
const DEFAULT_NAME_SHEET_ID = '1MKizr29Aliiy2w9se81ZqKVvvsNjZhxpkSFSNxXeC3A';
const DEFAULT_NAME_SHEET_TAB = 'reception_logs';
const NAME_HEADER = 'name';          // 名前シートで名前が入っている列の見出し
const NAME_FALLBACK_COLUMN = 3;      // 見出しが見つからないときに使う列（C列）

const RECORD_SHEET = 'records';      // 記録を保存するシート名（自動で作られます）
const TOP_N = 10;                    // 表示する順位
const MAX_CHIPS = 9999999;           // 登録できる枚数の上限

const GENRES = ['max', 'blackjack', 'roulette', 'poker'];
const GENRE_LABEL = { max: '最高額', blackjack: 'ブラックジャック', roulette: 'ルーレット', poker: 'ポーカー' };
const HEADERS = ['id', 'timestamp', 'name', 'genre', 'chips', 'status', 'updatedAt'];

const CACHE_RANKING = 'ranking_v1';
const CACHE_NAMES = 'names_v1';

// ===== Web API ==========================================================

function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || 'ranking';
  try {
    if (action === 'ranking') return json_(getRanking_());
    if (action === 'health') return json_({ ok: true, time: new Date().toISOString() });
    return json_(fail_('UNKNOWN_ACTION', '不明な操作です'));
  } catch (err) {
    return json_(fail_('SERVER_ERROR', String(err && err.message || err)));
  }
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_(fail_('BAD_REQUEST', '送られたデータを読み取れませんでした'));
  }
  try {
    return json_(route_(body));
  } catch (err) {
    if (err && err.apiCode) return json_(fail_(err.apiCode, err.message));
    return json_(fail_('SERVER_ERROR', String(err && err.message || err)));
  }
}

function route_(body) {
  const action = body.action;
  switch (action) {
    case 'ranking':  return getRanking_();
    case 'auth':     return { ok: true, role: authRole_(body.pass, body.role || 'staff') };
    case 'names':    requireRole_(body.pass, 'staff'); return { ok: true, names: getNames_(true) };
    case 'player':   requireRole_(body.pass, 'staff'); return getPlayer_(body.name);
    case 'register': requireRole_(body.pass, 'staff'); return register_(body.record || {});
    case 'cancel':   requireRole_(body.pass, 'staff'); return setStatus_(body.id, 'void', 'staff');
    case 'list':     requireRole_(body.pass, 'admin'); return listRecords_();
    case 'update':   requireRole_(body.pass, 'admin'); return updateChips_(body.id, body.chips);
    case 'void':     requireRole_(body.pass, 'admin'); return setStatus_(body.id, 'void', 'admin');
    case 'restore':  requireRole_(body.pass, 'admin'); return setStatus_(body.id, 'active', 'admin');
    default:         throw apiError_('UNKNOWN_ACTION', '不明な操作です');
  }
}

// ===== 合言葉 ===========================================================

function authRole_(pass, wanted) {
  const props = PropertiesService.getScriptProperties();
  const staff = props.getProperty('STAFF_PASS');
  const admin = props.getProperty('ADMIN_PASS');
  if (!staff || !admin) throw apiError_('NOT_CONFIGURED', '合言葉がまだ設定されていません。スプレッドシートのメニュー「ランキング」から設定してください');
  const p = String(pass || '');
  if (p && p === admin) return 'admin';
  if (wanted !== 'admin' && p && p === staff) return 'staff';
  throw apiError_('AUTH', '合言葉が違います');
}

function requireRole_(pass, role) {
  return authRole_(pass, role);
}

// ===== 名前シート =======================================================

function getNames_(useCache) {
  const cache = CacheService.getScriptCache();
  if (useCache) {
    const hit = cache.get(CACHE_NAMES);
    if (hit) return JSON.parse(hit);
  }
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('NAME_SHEET_ID') || DEFAULT_NAME_SHEET_ID;
  const tab = props.getProperty('NAME_SHEET_TAB') || DEFAULT_NAME_SHEET_TAB;
  let sheet;
  try {
    sheet = SpreadsheetApp.openById(id).getSheetByName(tab);
  } catch (err) {
    throw apiError_('NAME_SHEET_DENIED', '名前シートを開けません。このGoogleアカウントに閲覧権限があるか確認してください');
  }
  if (!sheet) throw apiError_('NAME_SHEET_NOT_FOUND', '名前シートにタブ「' + tab + '」が見つかりません');

  const values = sheet.getDataRange().getValues();
  if (!values.length) return [];
  let col = values[0].findIndex(v => String(v).trim().toLowerCase() === NAME_HEADER);
  let start = 1;
  if (col < 0) { col = NAME_FALLBACK_COLUMN - 1; start = 0; }

  const seen = {};
  const names = [];
  for (let i = values.length - 1; i >= start; i--) {      // 新しく受付した人が先頭
    const n = normalizeName_(values[i][col]);
    if (n && !seen[n]) { seen[n] = true; names.push(n); }
  }
  try { cache.put(CACHE_NAMES, JSON.stringify(names), 30); } catch (e) { /* 大きすぎる場合はキャッシュしない */ }
  return names;
}

function normalizeName_(v) {
  return String(v == null ? '' : v).replace(/[\s　]+/g, ' ').trim();
}

// ===== 記録シート =======================================================

function getBook_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const id = PropertiesService.getScriptProperties().getProperty('RECORD_BOOK_ID');
  if (!id) throw apiError_('NOT_CONFIGURED', '初期設定（setup）がまだ実行されていません');
  return SpreadsheetApp.openById(id);
}

function getRecordSheet_() {
  const book = getBook_();
  let sheet = book.getSheetByName(RECORD_SHEET);
  if (!sheet) sheet = createRecordSheet_(book);
  return sheet;
}

function createRecordSheet_(book) {
  const sheet = book.insertSheet(RECORD_SHEET);
  sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold').setBackground('#0e3b2c').setFontColor('#f3ead2');
  sheet.setFrozenRows(1);
  sheet.getRange('A:A').setNumberFormat('@');
  sheet.getRange('B:B').setNumberFormat('yyyy/mm/dd hh:mm:ss');
  sheet.getRange('E:E').setNumberFormat('#,##0');
  sheet.getRange('G:G').setNumberFormat('yyyy/mm/dd hh:mm:ss');
  sheet.setColumnWidth(1, 220);
  sheet.setColumnWidth(2, 150);
  sheet.setColumnWidth(3, 160);
  return sheet;
}

function readRecords_() {
  const sheet = getRecordSheet_();
  const last = sheet.getLastRow();
  if (last < 2) return [];
  const values = sheet.getRange(2, 1, last - 1, HEADERS.length).getValues();
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    if (!r[0]) continue;
    out.push({
      row: i + 2,
      id: String(r[0]),
      timestamp: r[1] instanceof Date ? r[1].getTime() : Number(new Date(r[1])) || 0,
      name: normalizeName_(r[2]),
      genre: String(r[3]),
      chips: Number(r[4]) || 0,
      status: String(r[5] || 'active'),
      updatedAt: r[6] instanceof Date ? r[6].getTime() : null,
    });
  }
  return out;
}

// ===== ランキング計算 ===================================================

/** 部門ごとに「1人1枠・自己最高・同点同順位」で全員分の順位表を作る */
function standings_(records) {
  const result = {};
  GENRES.forEach(g => { result[g] = {}; });
  records.forEach(r => {
    if (r.status !== 'active' || !result[r.genre]) return;
    const cur = result[r.genre][r.name];
    if (!cur || r.chips > cur.chips || (r.chips === cur.chips && r.timestamp < cur.at)) {
      result[r.genre][r.name] = { name: r.name, chips: r.chips, at: r.timestamp };
    }
  });
  const table = {};
  GENRES.forEach(g => {
    const list = Object.keys(result[g]).map(k => result[g][k]);
    list.sort((a, b) => b.chips - a.chips || a.at - b.at);
    let rank = 0;
    list.forEach((e, i) => {
      if (i === 0 || e.chips !== list[i - 1].chips) rank = i + 1;
      e.rank = rank;
    });
    table[g] = list;
  });
  return table;
}

function getRanking_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(CACHE_RANKING);
  if (hit) return JSON.parse(hit);

  const records = readRecords_();
  const table = standings_(records);
  const genres = {};
  GENRES.forEach(g => {
    genres[g] = table[g].filter(e => e.rank <= TOP_N).map(e => ({ rank: e.rank, name: e.name, chips: e.chips }));
  });
  const res = {
    ok: true,
    generatedAt: new Date().toISOString(),
    topN: TOP_N,
    genres: genres,
    players: Object.keys(records.reduce((m, r) => { if (r.status === 'active') m[r.name] = 1; return m; }, {})).length,
  };
  cache.put(CACHE_RANKING, JSON.stringify(res), 20);
  return res;
}

function playerSummary_(table, name) {
  const best = {};
  GENRES.forEach(g => {
    const e = table[g].find(x => x.name === name);
    best[g] = e ? { chips: e.chips, rank: e.rank } : null;
  });
  return best;
}

function getPlayer_(name) {
  const n = normalizeName_(name);
  if (!n) throw apiError_('BAD_REQUEST', '名前が空です');
  return { ok: true, name: n, best: playerSummary_(standings_(readRecords_()), n), topN: TOP_N };
}

// ===== 登録・取り消し・修正 ============================================

function register_(rec) {
  const id = String(rec.id || '').slice(0, 64);
  const name = normalizeName_(rec.name);
  const genre = String(rec.genre || '');
  const chips = Number(rec.chips);

  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw apiError_('BAD_REQUEST', '登録IDが正しくありません');
  if (!name) throw apiError_('BAD_REQUEST', '名前が空です');
  if (GENRES.indexOf(genre) < 0) throw apiError_('BAD_REQUEST', '部門が正しくありません');
  if (!Number.isInteger(chips) || chips < 1 || chips > MAX_CHIPS) {
    throw apiError_('BAD_CHIPS', '枚数は1〜' + MAX_CHIPS.toLocaleString() + 'の整数で入力してください');
  }

  // 名簿にない名前は受け付けない（名前シートが読めないときは登録を止めない）
  try {
    let names = getNames_(true);
    if (names.indexOf(name) < 0) names = getNames_(false);
    if (names.indexOf(name) < 0) throw apiError_('NAME_NOT_FOUND', '「' + name + '」は名簿にありません');
  } catch (err) {
    if (err && err.apiCode === 'NAME_NOT_FOUND') throw err;
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const records = readRecords_();
    const existing = records.find(r => r.id === id);
    if (existing) {
      return outcome_(standings_(records), existing, null, true);
    }
    const before = standings_(records);
    const prev = before[genre].find(e => e.name === name) || null;

    // スマホで記録した時刻を使う（未送信で遅れて届いても同点時の順番が公平になる）
    const now = Date.now();
    let at = Number(rec.createdAt);
    if (!at || at > now + 60000 || at < now - 3 * 86400000) at = now;

    const sheet = getRecordSheet_();
    sheet.appendRow([id, new Date(at), name, genre, chips, 'active', '']);
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove(CACHE_RANKING);

    const newRec = { id: id, timestamp: at, name: name, genre: genre, chips: chips, status: 'active' };
    records.push(newRec);
    return outcome_(standings_(records), newRec, prev, false);
  } finally {
    lock.releaseLock();
  }
}

function outcome_(table, rec, prev, duplicate) {
  const cur = table[rec.genre].find(e => e.name === rec.name) || null;
  return {
    ok: true,
    duplicate: !!duplicate,
    record: { id: rec.id, name: rec.name, genre: rec.genre, chips: rec.chips, status: rec.status },
    best: cur ? cur.chips : null,
    rank: cur ? cur.rank : null,
    inTop: !!(cur && cur.rank <= TOP_N),
    prevBest: prev ? prev.chips : null,
    prevRank: prev ? prev.rank : null,
    improved: !prev || (cur && cur.chips > prev.chips),
    topN: TOP_N,
  };
}

function findRow_(id) {
  const records = readRecords_();
  const rec = records.find(r => r.id === String(id || ''));
  if (!rec) throw apiError_('NOT_FOUND', '記録が見つかりません');
  return rec;
}

function setStatus_(id, status, by) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rec = findRow_(id);
    const sheet = getRecordSheet_();
    sheet.getRange(rec.row, 6, 1, 2).setValues([[status, new Date()]]);
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove(CACHE_RANKING);
    return { ok: true, id: rec.id, status: status };
  } finally {
    lock.releaseLock();
  }
}

function updateChips_(id, chips) {
  const n = Number(chips);
  if (!Number.isInteger(n) || n < 1 || n > MAX_CHIPS) {
    throw apiError_('BAD_CHIPS', '枚数は1〜' + MAX_CHIPS.toLocaleString() + 'の整数で入力してください');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rec = findRow_(id);
    const sheet = getRecordSheet_();
    sheet.getRange(rec.row, 5).setValue(n);
    sheet.getRange(rec.row, 7).setValue(new Date());
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove(CACHE_RANKING);
    return { ok: true, id: rec.id, chips: n };
  } finally {
    lock.releaseLock();
  }
}

function listRecords_() {
  const records = readRecords_().map(r => ({
    id: r.id, timestamp: r.timestamp, name: r.name, genre: r.genre, chips: r.chips, status: r.status, updatedAt: r.updatedAt,
  }));
  records.sort((a, b) => b.timestamp - a.timestamp);
  return { ok: true, records: records, maxChips: MAX_CHIPS };
}

// ===== スプレッドシートのメニュー ======================================

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('ランキング')
    .addItem('初期設定を実行', 'setup')
    .addItem('スタッフ用の合言葉を設定', 'setStaffPass')
    .addItem('管理者用の合言葉を設定', 'setAdminPass')
    .addSeparator()
    .addItem('名前シートの接続を確認', 'checkNameSheet')
    .addItem('記録をリセット（本番前に実行）', 'resetRecords')
    .addToUi();
}

function setup() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();
  props.setProperty('RECORD_BOOK_ID', book.getId());
  if (!book.getSheetByName(RECORD_SHEET)) createRecordSheet_(book);

  let nameMsg;
  try {
    const names = getNames_(false);
    nameMsg = '名前シート：接続OK（' + names.length + '人）';
  } catch (err) {
    nameMsg = '名前シート：接続できません — ' + err.message;
  }
  const passMsg = (props.getProperty('STAFF_PASS') && props.getProperty('ADMIN_PASS'))
    ? '合言葉：設定済み'
    : '合言葉：未設定（メニュー「ランキング」から設定してください）';
  notify_('初期設定が終わりました', [
    '記録シート「' + RECORD_SHEET + '」：準備OK',
    nameMsg,
    passMsg,
    '',
    '次は「デプロイ → 新しいデプロイ → ウェブアプリ」で公開してください。',
  ].join('\n'));
}

function setStaffPass() { askPass_('STAFF_PASS', 'スタッフ用の合言葉'); }
function setAdminPass() { askPass_('ADMIN_PASS', '管理者用の合言葉'); }

function askPass_(key, label) {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt(label + 'を設定', '4文字以上で入力してください（登録・管理画面で入力します）', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const v = res.getResponseText().trim();
  if (v.length < 4) { ui.alert('4文字以上で入力してください'); return; }
  const props = PropertiesService.getScriptProperties();
  const other = props.getProperty(key === 'STAFF_PASS' ? 'ADMIN_PASS' : 'STAFF_PASS');
  if (other && other === v) { ui.alert('スタッフ用と管理者用には別の合言葉を設定してください'); return; }
  props.setProperty(key, v);
  ui.alert(label + 'を保存しました');
}

function checkNameSheet() {
  try {
    const names = getNames_(false);
    notify_('名前シートに接続できました', names.length + '人の名前を読み込みました。\n例：' + names.slice(0, 5).join('、'));
  } catch (err) {
    notify_('名前シートに接続できません', err.message);
  }
}

function resetRecords() {
  const ui = SpreadsheetApp.getUi();
  const ok = ui.alert('記録をリセット', '今の記録は「' + RECORD_SHEET + '_backup_日時」という名前で残し、空の記録シートを作ります。よろしいですか？', ui.ButtonSet.OK_CANCEL);
  if (ok !== ui.Button.OK) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const book = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = book.getSheetByName(RECORD_SHEET);
    if (sheet) sheet.setName(RECORD_SHEET + '_backup_' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd_HHmm'));
    createRecordSheet_(book);
    CacheService.getScriptCache().remove(CACHE_RANKING);
  } finally {
    lock.releaseLock();
  }
  ui.alert('リセットしました。表示画面は約20秒以内に空のランキングに変わります。');
}

// ===== 共通 =============================================================

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(code, message) {
  return { ok: false, code: code, message: message };
}

function apiError_(code, message) {
  const e = new Error(message);
  e.apiCode = code;
  return e;
}

function notify_(title, message) {
  try {
    SpreadsheetApp.getUi().alert(title, message, SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (err) {
    Logger.log(title + '\n' + message);   // エディタから実行したときはログに出す
  }
}
