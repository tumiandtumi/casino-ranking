/*
 * ランキング表の設定
 * GAS_URL に Apps Script のウェブアプリURL（…/exec で終わるもの）を貼り付けてください。
 * 空のままだと「お試しモード」になり、このブラウザの中だけでサンプルデータを使って動きます。
 */
window.CASINO_CONFIG = {
  GAS_URL: 'https://script.google.com/macros/s/AKfycbwCaAS8siBqyiVSMhYIkeVfoXobjseAN29k7WCOmaominjkWSqr7pGPoWC3Lm6PzhhdIQ/exec',

  EVENT_NAME: '文化祭カジノ',   // 表示画面の左上に出る名前
  ROTATE_SECONDS: 28,           // 部門を切り替える間隔（秒）
  POLL_SECONDS: 10,             // 最新データを取りに行く間隔（秒）
  POPUP_SECONDS: 6,             // ランクイン演出の表示時間（秒）
  TOP_N: 10,                    // 表示する順位
  MAX_CHIPS: 9999999,           // 登録画面で入力できる枚数の上限（GAS側の設定と合わせる）
};
