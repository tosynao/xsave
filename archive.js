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

/**
 * 記事タイトルをファイル名に使える形に整える
 * Windows / iPhone で使えない記号を全角に置き換え、長すぎる場合は切り詰める
 */
export function titleToFileName(title) {
  const map = { '\\': '＼', '/': '／', ':': '：', '*': '＊', '?': '？', '"': '”', '<': '＜', '>': '＞', '|': '｜' };
  const name = String(title || '')
    .replace(/[\\/:*?"<>|]/g, (c) => map[c])
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  return [...name].slice(0, 80).join('');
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

/**
 * 記事の 1 段落（ブロック）内の文字装飾（太字・斜体・リンク）を HTML にする
 * 位置情報は UTF-16 単位（JavaScript の文字列添字と同じ）
 */
function renderInline(block) {
  const text = block.text || '';
  const n = text.length;
  if (!n) return '';
  const bold = new Uint8Array(n);
  const italic = new Uint8Array(n);
  const link = new Array(n).fill(null);
  for (const st of block.styles || []) {
    for (let i = st.offset; i < Math.min(n, st.offset + st.length); i++) {
      if (/^bold$/i.test(st.style)) bold[i] = 1;
      if (/^italic$/i.test(st.style)) italic[i] = 1;
    }
  }
  for (const l of block.links || []) {
    if (!/^https?:\/\//.test(l.url)) continue; // http/https 以外のリンクは無視
    for (let i = l.offset; i < Math.min(n, l.offset + l.length); i++) link[i] = l.url;
  }
  // 装飾が同じ文字の連続ごとにまとめて出力
  let html = '';
  let i = 0;
  while (i < n) {
    let j = i + 1;
    while (j < n && bold[j] === bold[i] && italic[j] === italic[i] && link[j] === link[i]) j++;
    let seg = escapeHtml(text.slice(i, j)).replace(/\n/g, '<br>');
    if (bold[i]) seg = `<strong>${seg}</strong>`;
    if (italic[i]) seg = `<em>${seg}</em>`;
    if (link[i]) seg = `<a href="${escapeHtml(link[i])}" target="_blank" rel="noopener noreferrer">${seg}</a>`;
    html += seg;
    i = j;
  }
  return html;
}

/** 記事内の画像 1 枚の HTML */
function articleImage(t, idx) {
  const m = t.media?.[(t.article.mediaOffset || 0) + idx];
  if (!m) return '';
  const href = m.localPath || m.url;
  return `<figure><a href="${escapeHtml(resolveSrc(href))}" target="_blank"><img src="${escapeHtml(resolveSrc(href))}" alt=""></a></figure>`;
}

/** 記事本文（見出し・段落・引用・箇条書き・画像）の HTML */
function renderArticleBody(t) {
  const tags = { 'header-one': 'h2', 'header-two': 'h3', 'header-three': 'h4', blockquote: 'blockquote', 'code-block': 'pre' };
  const listTags = { 'unordered-list-item': 'ul', 'ordered-list-item': 'ol' };
  let html = '';
  let openList = null; // 開いている箇条書きのタグ
  for (const b of t.article.blocks || []) {
    const lt = listTags[b.type];
    if (openList && lt !== openList) { html += `</${openList}>`; openList = null; }
    if (lt) {
      if (!openList) { html += `<${lt}>`; openList = lt; }
      html += `<li>${renderInline(b)}</li>`;
    } else if (b.type === 'atomic') {
      if (b.divider) html += '<hr>';
      html += (b.images || []).map((idx) => articleImage(t, idx)).join('');
    } else if (tags[b.type]) {
      html += `<${tags[b.type]}>${renderInline(b)}</${tags[b.type]}>`;
    } else if (b.text && b.text.trim()) {
      html += `<p>${renderInline(b)}</p>`;
    }
  }
  if (openList) html += `</${openList}>`;
  return html;
}

/** 記事ポスト 1 件分の HTML（X の記事画面に近い並び: カバー → タイトル → 投稿者 → 反応数 → 本文） */
function articleCard(t, role) {
  const a = t.author || {};
  const art = t.article;
  const avatar = a.avatarPath ? `<img class="avatar" src="${escapeHtml(resolveSrc(a.avatarPath))}" alt="">` : '<div class="avatar"></div>';
  const s = t.stats || {};
  return `
<article class="tweet article ${role}">
  ${art.coverIndex != null ? `<div class="cover">${articleImage(t, art.coverIndex)}</div>` : ''}
  <h1 class="art-title">${escapeHtml(art.title)}</h1>
  <header>
    ${avatar}
    <div><div class="name">${escapeHtml(a.name)}</div><div class="handle">@${escapeHtml(a.screenName)} ・ ${escapeHtml(formatJst(t.createdAt))}</div></div>
  </header>
  <div class="stats">返信 ${num(s.replies)} ・ リポスト ${num(s.reposts)} ・ 引用 ${num(s.quotes)} ・ いいね ${num(s.likes)} ・ ブックマーク ${num(s.bookmarks)} ・ 表示 ${num(s.views)}</div>
  ${t.text ? `<div class="text">${linkify(escapeHtml(t.text))}</div>` : ''}
  <div class="art-body">${renderArticleBody(t)}</div>
  <footer>
    <a href="${escapeHtml(t.url)}" target="_blank" rel="noopener noreferrer">元のポストを開く</a>
    <span class="pid">ID: ${escapeHtml(t.id)}</span>
  </footer>
</article>`;
}

/** ポスト 1 件分の HTML を生成 */
function tweetCard(t, role) {
  if (!t) return '';
  if (t.article && Array.isArray(t.article.blocks)) return articleCard(t, role);
  const a = t.author || {};
  const avatar = a.avatarPath ? `<img class="avatar" src="${escapeHtml(resolveSrc(a.avatarPath))}" alt="">` : '<div class="avatar"></div>';
  const media = (t.media || []).filter((m) => !m.inArticle).map((m) => {
    if (m.type === 'photo') {
      const href = m.localPath || m.url;
      return `<a href="${escapeHtml(resolveSrc(href))}" target="_blank"><img src="${escapeHtml(resolveSrc(href))}" alt="${escapeHtml(m.alt)}"></a>`;
    }
    if (m.localPath) {
      const loop = m.type === 'gif' ? ' loop autoplay muted' : '';
      return `<video controls preload="metadata"${loop} src="${escapeHtml(resolveSrc(m.localPath))}" poster="${escapeHtml(m.posterPath ? resolveSrc(m.posterPath) : '')}"></video>`;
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
  ${media ? `<div class="media n${Math.min((t.media || []).filter((m) => !m.inArticle).length, 4)}">${media}</div>` : ''}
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
 * @param {{jsonSha256?:string, hasScreenshot?:boolean, failed?:string[], resolveSrc?:Function, method?:string, embedJson?:string}} meta
 *   resolveSrc: 画像パスを HTML 内の src に変換する関数（省略時は相対パスのまま）
 *   method: 取得方法の表示文言（省略時は API/DOM から自動判定）
 *   embedJson: 指定時は取得データ（JSON 文字列）を HTML 内に埋め込む（1ファイル保存用）
 */
export function buildHtml(data, meta = {}) {
  resolveSrc = meta.resolveSrc || ((path) => path);
  const f = data.focal;
  const title = f.article?.title
    ? `${f.article.title} - ${f.author?.name || ''}（@${f.author?.screenName || ''}）`
    : `${f.author?.name || ''}（@${f.author?.screenName || ''}）のポスト - Xsave 魚拓`;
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
  .banner.bottom { margin:28px 0 0; }
  .banner .hash { color:#aab8c2; margin-top:6px; }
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
  .tweet.article { padding:0 0 16px; overflow:hidden; }
  .tweet.article > *:not(.cover) { margin-left:20px; margin-right:20px; }
  .cover figure { margin:0; }
  .cover img { width:100%; display:block; }
  .art-title { font-size:26px; line-height:1.4; margin:20px 20px 14px; }
  .tweet.article header { margin-bottom:8px; }
  .art-body { font-size:16px; line-height:1.9; margin-top:16px; }
  .art-body p { margin:0 0 1.1em; }
  .art-body h2 { font-size:22px; margin:1.6em 0 .6em; color:#0f1419; }
  .art-body h3 { font-size:18px; margin:1.4em 0 .5em; }
  .art-body h4 { font-size:16px; margin:1.2em 0 .4em; }
  .art-body blockquote { margin:0 0 1.1em; padding:4px 0 4px 14px; border-left:4px solid #cfd9de; color:#333; }
  .art-body figure { margin:1em 0; }
  .art-body figure img { width:100%; border-radius:8px; display:block; }
  .art-body a { color:#1d9bf0; }
  .art-body hr { border:none; border-top:1px solid #cfd9de; margin:2em 0; }
  .warn { background:#fff4e5; border:1px solid #ffc46b; border-radius:8px; padding:8px 12px; font-size:13px; margin-bottom:12px; }
</style>
</head>
<body>
<div class="wrap">
  ${meta.failed && meta.failed.length ? `<div class="warn">一部ファイルの保存に失敗しました: ${meta.failed.map(escapeHtml).join(', ')}</div>` : ''}
  ${section('スレッドの前のポスト', data.parents, 'parent')}
  ${(data.parents && data.parents.length) || (data.replies && data.replies.length) ? '<h2>保存対象のポスト</h2>' : ''}
  ${tweetCard(f, 'focal')}
  ${section('表示されていた返信', data.replies, 'reply')}
  ${meta.hasScreenshot ? '<h2>取得時の画面キャプチャ</h2><div class="shot"><a href="screenshot.png" target="_blank"><img src="screenshot.png" alt="画面キャプチャ"></a></div>' : ''}
  <!-- 魚拓情報（取得元・取得日時・改ざん検知用ハッシュ）はページの最下部に表示 -->
  <div class="banner bottom">
    <b>Xsave 魚拓</b><br>
    元URL: <a href="${escapeHtml(data.pageUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(data.pageUrl)}</a><br>
    取得日時: ${escapeHtml(formatJst(data.capturedAt))}<br>
    取得方法: ${escapeHtml(meta.method || (data.apiCaptured ? 'X画面の通信データ（API応答）から取得' : '画面表示（DOM）から取得 ※動画本体・反応数は取得できない場合があります'))}
    ${meta.jsonSha256 ? `<div class="hash">${meta.embedJson ? '埋め込みデータ（id="xsave-data"）' : 'post.json'} の SHA-256: ${escapeHtml(meta.jsonSha256)}</div>` : ''}
  </div>
</div>
${meta.embedJson ? `<script type="application/json" id="xsave-data">${String(meta.embedJson).replace(/</g, '\\u003c')}</script>` : ''}
</body>
</html>`;
}
