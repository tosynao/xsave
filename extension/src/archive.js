/**
 * archive.js
 *
 * 保存フォルダの構成決定と、魚拓 HTML（index.html）の生成を行う純粋関数群。
 * Chrome API に依存しないため、Node.js で単体テストできる。
 *
 * 保存フォルダ構成（ダウンロードフォルダ配下）:
 *   Xsave/<ユーザー名>_<ポストID>_<取得日時>/
 *     index.html      … ブラウザで開ける魚拓ページ
 *     post.json       … 取得した全データ（機械可読）
 *     screenshot.png  … 取得時の画面キャプチャ
 *     media/          … 画像・動画・アイコンの実ファイル
 */

/** HTML 特殊文字をエスケープ（ポスト本文は外部入力のため必須） */
export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** ファイル名に使えない文字を除去 */
export function sanitizeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^\.+/, '').slice(0, 60) || 'unknown';
}

/** 日時を「YYYYMMDD-HHMMSS」（日本時間）に整形 */
export function stamp(iso) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600 * 1000); // JST = UTC+9
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/** 日時を日本語表記（日本時間）に整形 */
export function formatJst(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso || '');
  return d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false }) + '（日本時間）';
}

/** URL から拡張子を推定 */
function extFromUrl(url, fallback) {
  try {
    const u = new URL(url);
    const fmt = u.searchParams.get('format');
    if (fmt) return fmt;
    const m = u.pathname.match(/\.(\w{2,4})$/);
    if (m) return m[1];
  } catch (_) { /* 無効なURL */ }
  return fallback;
}

/** 保存対象となる全ポスト（主ポスト・親・返信・各引用ポスト）を列挙 */
export function allTweets(data) {
  const list = [];
  const push = (t) => {
    if (!t) return;
    list.push(t);
    if (t.quoted) push(t.quoted);
  };
  (data.parents || []).forEach(push);
  push(data.focal);
  (data.replies || []).forEach(push);
  return list;
}

/**
 * ダウンロード計画を作成する
 * 各メディアに保存先パス（localPath / posterPath）を書き込み、ダウンロード一覧を返す
 */
export function planArchive(data) {
  const focal = data.focal;
  const folder = `Xsave/${sanitizeName(focal.author?.screenName)}_${focal.id}_${stamp(data.capturedAt)}`;
  const jobs = [];
  const avatarDone = new Map(); // 同じ投稿者のアイコンは 1 回だけ保存

  for (const t of allTweets(data)) {
    // 投稿者アイコン
    const av = t.author?.avatar;
    if (av && /^https:\/\//.test(av)) {
      if (!avatarDone.has(av)) {
        const p = `media/avatar_${sanitizeName(t.author.screenName)}.${extFromUrl(av, 'jpg')}`;
        avatarDone.set(av, p);
        jobs.push({ url: av, path: p, kind: 'avatar' });
      }
      t.author.avatarPath = avatarDone.get(av);
    }
    // 画像・動画
    (t.media || []).forEach((m, i) => {
      const n = String(i + 1).padStart(2, '0');
      if (m.url && /^https:\/\//.test(m.url)) {
        const ext = m.type === 'photo' ? extFromUrl(m.url, 'jpg') : 'mp4';
        m.localPath = `media/${t.id}_${n}.${ext}`;
        jobs.push({ url: m.url, path: m.localPath, kind: m.type });
      }
      // 動画のサムネイルも保存（動画本体が取れなかった場合の証跡にもなる）
      if (m.type !== 'photo' && m.poster && /^https:\/\//.test(m.poster)) {
        m.posterPath = `media/${t.id}_${n}_poster.${extFromUrl(m.poster, 'jpg')}`;
        jobs.push({ url: m.poster, path: m.posterPath, kind: 'poster' });
      }
    });
  }
  return { folder, jobs };
}

/** 本文中の URL をリンク化（http/https のみ許可） */
function linkify(escapedText) {
  return escapedText.replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
}

/** 数値を「1,234」形式に */
function num(n) {
  return n == null ? '-' : Number(n).toLocaleString('ja-JP');
}

// 画像パス -> 実際に HTML に書く src を返す関数（既定はそのまま。Web版は data URL に差し替える）
let resolveSrc = (path) => path;

/** ポスト 1 件分の HTML を生成 */
function tweetCard(t, role) {
  if (!t) return '';
  const a = t.author || {};
  const avatar = a.avatarPath ? `<img class="avatar" src="${escapeHtml(resolveSrc(a.avatarPath))}" alt="">` : '<div class="avatar"></div>';
  const media = (t.media || []).map((m) => {
    if (m.type === 'photo') {
      const href = m.localPath || m.url;
      return `<a href="${escapeHtml(href)}" target="_blank"><img src="${escapeHtml(resolveSrc(href))}" alt="${escapeHtml(m.alt)}"></a>`;
    }
    if (m.localPath) {
      const loop = m.type === 'gif' ? ' loop autoplay muted' : '';
      return `<video controls preload="metadata"${loop} src="${escapeHtml(m.localPath)}" poster="${escapeHtml(m.posterPath ? resolveSrc(m.posterPath) : '')}"></video>`;
    }
    // 動画本体を取得できなかった場合はサムネイルと注記を表示
    return `<div class="novideo">${m.posterPath ? `<img src="${escapeHtml(resolveSrc(m.posterPath))}" alt="">` : ''}<p>動画本体を取得できませんでした（サムネイルのみ保存）</p></div>`;
  }).join('');
  const s = t.stats || {};
  const statsHtml = t.source === 'api'
    ? `<div class="stats">返信 ${num(s.replies)} ・ リポスト ${num(s.reposts)} ・ 引用 ${num(s.quotes)} ・ いいね ${num(s.likes)} ・ ブックマーク ${num(s.bookmarks)} ・ 表示 ${num(s.views)}</div>`
    : '<div class="stats">（画面表示からの取得のため反応数は未記録）</div>';

  return `
<article class="tweet ${role}">
  <header>
    ${avatar}
    <div><div class="name">${escapeHtml(a.name)}</div><div class="handle">@${escapeHtml(a.screenName)}</div></div>
  </header>
  ${t.inReplyToScreenName ? `<div class="reply-to">返信先: @${escapeHtml(t.inReplyToScreenName)}</div>` : ''}
  <div class="text" lang="${escapeHtml(t.lang)}">${linkify(escapeHtml(t.text))}</div>
  ${media ? `<div class="media n${Math.min((t.media || []).length, 4)}">${media}</div>` : ''}
  ${t.quoted ? `<div class="quoted-wrap">${tweetCard(t.quoted, 'quoted')}</div>` : ''}
  <footer>
    <a href="${escapeHtml(t.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(formatJst(t.createdAt))}</a>
    <span class="pid">ID: ${escapeHtml(t.id)}</span>
  </footer>
  ${role === 'quoted' ? '' : statsHtml}
</article>`;
}

/**
 * 魚拓 HTML を生成
 * @param {object} data content.js が収集したデータ（planArchive 済み）
 * @param {{jsonSha256?:string, hasScreenshot?:boolean, failed?:string[], resolveSrc?:Function, method?:string}} meta
 *   resolveSrc: 画像パスを HTML 内の src に変換する関数（省略時は相対パスのまま）
 *   method: 取得方法の表示文言（省略時は API/DOM から自動判定）
 */
export function buildHtml(data, meta = {}) {
  resolveSrc = meta.resolveSrc || ((path) => path);
  const f = data.focal;
  const title = `${f.author?.name || ''}（@${f.author?.screenName || ''}）のポスト - Xsave 魚拓`;
  const section = (label, list, role) =>
    list && list.length ? `<h2>${label}</h2>${list.map((t) => tweetCard(t, role)).join('')}` : '';

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: "Hiragino Sans", "Yu Gothic UI", "Meiryo", sans-serif; background:#f5f6f8; color:#0f1419; margin:0; }
  .wrap { max-width: 680px; margin: 0 auto; padding: 24px 16px 64px; }
  .banner { background:#0f1419; color:#fff; border-radius:12px; padding:16px 20px; margin-bottom:20px; font-size:13px; line-height:1.8; }
  .banner b { font-size:16px; }
  .banner a { color:#8ecdf8; word-break:break-all; }
  h2 { font-size:14px; color:#536471; margin:28px 0 8px; }
  .tweet { background:#fff; border:1px solid #e1e8ed; border-radius:12px; padding:16px; margin-bottom:12px; }
  .tweet.focal { border:2px solid #1d9bf0; }
  .tweet header { display:flex; gap:10px; align-items:center; }
  .avatar { width:44px; height:44px; border-radius:50%; background:#ccd6dd; object-fit:cover; flex:none; }
  .name { font-weight:700; }
  .handle, .reply-to, footer, .stats { color:#536471; font-size:13px; }
  .reply-to { margin-top:6px; }
  .text { white-space:pre-wrap; word-break:break-word; font-size:16px; line-height:1.6; margin:10px 0; }
  .tweet.focal .text { font-size:18px; }
  .media { display:grid; gap:4px; border-radius:12px; overflow:hidden; margin:8px 0; }
  .media.n2, .media.n3, .media.n4 { grid-template-columns:1fr 1fr; }
  .media img, .media video { width:100%; display:block; background:#000; max-height:520px; object-fit:contain; }
  .novideo { background:#eee; text-align:center; font-size:12px; color:#536471; }
  .quoted-wrap .tweet { margin:8px 0; padding:12px; }
  footer { display:flex; justify-content:space-between; margin-top:8px; flex-wrap:wrap; gap:4px; }
  footer a { color:#536471; }
  .stats { border-top:1px solid #eff3f4; margin-top:8px; padding-top:8px; }
  .shot img { width:100%; border:1px solid #e1e8ed; border-radius:8px; }
  .hash { font-family:Consolas, monospace; font-size:11px; color:#536471; word-break:break-all; }
  .warn { background:#fff4e5; border:1px solid #ffc46b; border-radius:8px; padding:8px 12px; font-size:13px; margin-bottom:12px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="banner">
    <b>Xsave 魚拓</b><br>
    元URL: <a href="${escapeHtml(data.pageUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(data.pageUrl)}</a><br>
    取得日時: ${escapeHtml(formatJst(data.capturedAt))}<br>
    取得方法: ${escapeHtml(meta.method || (data.apiCaptured ? 'X画面の通信データ（API応答）から取得' : '画面表示（DOM）から取得 ※動画本体・反応数は取得できない場合があります'))}
  </div>
  ${meta.failed && meta.failed.length ? `<div class="warn">一部ファイルの保存に失敗しました: ${meta.failed.map(escapeHtml).join(', ')}</div>` : ''}
  ${section('スレッドの前のポスト', data.parents, 'parent')}
  <h2>保存対象のポスト</h2>
  ${tweetCard(f, 'focal')}
  ${section('表示されていた返信', data.replies, 'reply')}
  ${meta.hasScreenshot ? '<h2>取得時の画面キャプチャ</h2><div class="shot"><a href="screenshot.png" target="_blank"><img src="screenshot.png" alt="画面キャプチャ"></a></div>' : ''}
  ${meta.jsonSha256 ? `<h2>改ざん検知用ハッシュ</h2><div class="hash">post.json の SHA-256: ${escapeHtml(meta.jsonSha256)}</div>` : ''}
</div>
</body>
</html>`;
}
