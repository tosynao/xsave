/**
 * app.js
 * Xsave Web版のメイン処理。
 *  1. ポストの URL からポストID を取り出す
 *  2. FxTwitter API でポスト情報（本文・画像/動画の実URL）を取得
 *  3. 画像・動画・アイコンをブラウザで直接ダウンロード
 *  4. 魚拓 HTML・JSON と合わせて ZIP にまとめ、保存する
 * すべてブラウザ内で完結し、独自サーバーは使わない。
 */
import { extractStatusId, toArchiveData } from './fx.js?v=7';
import { planArchive, buildHtml, titleToFileName } from './archive.js?v=7';
import { createZip } from './zip.js?v=7';

const API_BASE = 'https://api.fxtwitter.com/2/status/';
const HISTORY_KEY = 'xsaveWebHistory';

/** バイト列 → data URL（魚拓 HTML への画像・動画埋め込み用。大きなファイルでも高速な FileReader を使用） */
function bytesToDataUrl(bytes, mime) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes], { type: mime }));
  });
}

/** 拡張子から MIME タイプを推定 */
function mimeOf(path) {
  const ext = path.split('.').pop().toLowerCase();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4' }[ext] || 'application/octet-stream';
}

/**
 * ファイルを取得
 * video.twimg.com はリファラー付きの要求を拒否するため、リファラーを送らない設定にする
 */
async function fetchBytes(url) {
  const res = await fetch(url, { referrerPolicy: 'no-referrer', credentials: 'omit' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * ポストを取得して ZIP を作る
 * @param {string} input ポストの URL
 * @param {(msg:string)=>void} progress 進捗表示用のコールバック
 * @param {{format?:'html'|'zip'}} options
 *   html: 画像・動画・取得データをすべて埋め込んだ HTML 1 ファイル（既定）
 *   zip : 魚拓 HTML・post.json・media フォルダをまとめた ZIP
 */
export async function archivePost(input, progress = () => {}, options = {}) {
  const format = options.format === 'zip' ? 'zip' : 'html';
  const id = extractStatusId(input);
  if (!id) throw new Error('XのポストのURLが見つかりません。ポストの「リンクをコピー」で取得したURLを使ってください。');

  // 1. ポスト情報の取得
  progress('ポスト情報を取得しています...');
  let res;
  try {
    res = await fetch(API_BASE + id, { referrerPolicy: 'no-referrer' });
  } catch (e) {
    // 通信自体の失敗（iPhone では "Load failed"）。広告ブロック等で接続先が遮断されている可能性が高い
    throw new Error(`取得サービス（api.fxtwitter.com）に接続できませんでした（${e.message}）。広告ブロックなどのコンテンツブロッカーや、iCloudプライベートリレーを一時的にオフにして再度お試しください。`);
  }
  const json = await res.json().catch(() => null);
  if (!json?.status?.id) {
    throw new Error('ポストを取得できませんでした。鍵アカウント・削除済みのポストか、取得サービスが一時的に利用できない可能性があります。');
  }
  const data = toArchiveData(json, String(input).trim().startsWith('http') ? String(input).trim() : null);

  // 2. 保存計画（フォルダ名・ファイル名）を作成
  const { folder, jobs } = planArchive(data);
  // 保存ファイル名（ZIP 内のフォルダ名も同じ）。記事は記事タイトル、通常のポストは「ユーザー名_ID_取得日時」
  const root = titleToFileName(data.focal.article?.title) || folder.replace(/^Xsave\//, '');
  const files = [];       // ZIP に入れるファイル
  const inlineSrc = {};   // 魚拓 HTML に埋め込むメディア（パス → data URL）
  const failed = [];
  const mediaForPhotos = []; // 写真App 保存用（画像・動画の File）

  // 3. メディアを順にダウンロード
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    progress(`画像・動画を取得しています（${i + 1}/${jobs.length}）...`);
    try {
      const bytes = await fetchBytes(job.url);
      const mime = mimeOf(job.path);
      if (format === 'zip') files.push({ path: `${root}/${job.path}`, data: bytes });
      // 画像は常に HTML に埋め込む。動画は 1 ファイル形式のときだけ埋め込む（ZIP では media フォルダを参照）
      if (mime.startsWith('image/') || format === 'html') inlineSrc[job.path] = await bytesToDataUrl(bytes, mime);
      if (job.kind === 'photo' || job.kind === 'video' || job.kind === 'gif') {
        mediaForPhotos.push(new File([bytes], job.path.split('/').pop(), { type: mime }));
      }
    } catch (e) {
      failed.push(job.path);
    }
  }

  // 4. JSON と魚拓 HTML を作成
  progress('魚拓ページを作成しています...');
  const jsonText = JSON.stringify({ app: 'Xsave Web', source: 'api.fxtwitter.com', ...data, failedFiles: failed }, null, 2);
  const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jsonText));
  const jsonSha256 = [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const html = buildHtml(data, {
    jsonSha256,
    failed,
    method: 'Xsave Web版（FxTwitter API 経由で取得）',
    resolveSrc: (path) => inlineSrc[path] || path,
    embedJson: format === 'html' ? jsonText : null,
  });

  // 5. 保存するファイルを作成
  let file;
  let fileName;
  if (format === 'html') {
    file = new Blob([html], { type: 'text/html' });
    fileName = `${root}.html`;
  } else {
    progress('ZIPファイルを作成しています...');
    files.push({ path: `${root}/post.json`, data: new TextEncoder().encode(jsonText) });
    files.push({ path: `${root}/index.html`, data: new TextEncoder().encode(html) });
    file = createZip(files);
    fileName = `${root}.zip`;
  }

  return { file, fileName, format, html, data, failed, mediaFiles: mediaForPhotos, root };
}

/* ------------------------------------------------------------------
 * 画面の処理
 * ------------------------------------------------------------------ */
const $ = (id) => document.getElementById(id);
let lastResult = null;

/** 状態メッセージの表示 */
function setStatus(text, kind = '') {
  $('status').textContent = text;
  $('status').className = `status ${kind}`;
}

/** iPhone / iPad かどうか（iPadOS は Mac として名乗るためタッチ対応で判定） */
const IS_IOS = typeof navigator !== 'undefined' &&
  (/iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

/**
 * ファイルをダウンロード
 * HTML を text/html のまま渡すとブラウザが表示してしまうことがあるため、保存用の形式に変えて渡す
 */
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** 選択中の保存形式（html / zip）。選択はこの端末に記憶する */
function currentFormat() {
  return document.querySelector('input[name="format"]:checked')?.value === 'zip' ? 'zip' : 'html';
}

/** 保存履歴（この端末のブラウザ内にのみ記録） */
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch (_) { return []; }
}
function addHistory(entry) {
  const list = [entry, ...loadHistory()].slice(0, 30);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
}
function renderHistory() {
  const ul = $('history');
  ul.textContent = '';
  const list = loadHistory();
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'まだありません';
    ul.appendChild(li);
    return;
  }
  for (const h of list) {
    // 外部由来の文字列は textContent で設定し、HTML として解釈させない
    const li = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `@${h.author} ・ ${new Date(h.savedAt).toLocaleString('ja-JP')} ・ メディア${h.mediaCount}件`;
    const a = document.createElement('a');
    a.href = /^https:\/\//.test(h.url) ? h.url : '#';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = h.text || '（本文なし）';
    li.append(meta, a);
    ul.appendChild(li);
  }
}

/** 保存処理の実行 */
async function run(input) {
  if ($('saveBtn').disabled) return;
  $('saveBtn').disabled = true;
  $('after').hidden = true;
  $('preview').hidden = true;
  try {
    const r = await archivePost(input, (m) => setStatus(m, 'busy'), { format: currentFormat() });
    lastResult = r;
    addHistory({
      savedAt: new Date().toISOString(),
      url: r.data.focal.url,
      author: r.data.focal.author.screenName,
      text: r.data.focal.text.slice(0, 60),
      mediaCount: r.mediaFiles.length,
    });
    renderHistory();
    const mb = (r.file.size / 1024 / 1024).toFixed(1);
    const next = IS_IOS
      ? '下の「ファイルに保存」を押し、表示されたメニューから「"ファイル"に保存」を選んでください。'
      : '保存が始まらない場合は下のボタンを押してください。';
    setStatus(r.failed.length
      ? `作成しました（${mb}MB）。ただし ${r.failed.length} 件のファイルを取得できませんでした。${next}`
      : `作成しました（${mb}MB）。${next}`, r.failed.length ? 'warn' : 'ok');
    // 魚拓のプレビュー表示（動画を埋め込んだ大きな HTML は表示が重いため省略）
    if (r.html.length < 30 * 1024 * 1024) $('preview').srcdoc = r.html;
    $('preview').hidden = false;
    $('after').hidden = false;
    $('photosBtn').hidden = !(r.mediaFiles.length && navigator.canShare?.({ files: r.mediaFiles }));
    // PC では自動で保存を開始。iPhone ではボタン操作（共有シート）で保存する
    if (!IS_IOS) downloadBlob(r.file, r.fileName);
    else $('shareBtn').focus();
  } catch (e) {
    setStatus(e.message || String(e), 'ng');
  } finally {
    $('saveBtn').disabled = false;
  }
}

/** 画面の初期化 */
function init() {
  // 想定外のエラーも画面に表示する（iPhone ではコンソールが見えないため）
  window.addEventListener('error', (e) => setStatus(`エラー: ${e.message}`, 'ng'));
  window.addEventListener('unhandledrejection', (e) => setStatus(`エラー: ${e.reason?.message || e.reason}`, 'ng'));

  // 保存ボタン: 入力欄が空ならクリップボードの URL を使う
  $('saveBtn').addEventListener('click', async () => {
    let input = $('url').value.trim();
    if (!input) {
      try {
        input = await navigator.clipboard.readText();
        $('url').value = input;
      } catch (_) {
        setStatus('クリップボードを読み取れませんでした。URL を入力欄に貼り付けてから押してください。', 'ng');
        return;
      }
    }
    run(input);
  });
  $('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('saveBtn').click(); });
  $('clearBtn').addEventListener('click', () => { $('url').value = ''; $('url').focus(); });

  // 保存後のボタン
  $('zipBtn').addEventListener('click', () => lastResult && downloadBlob(lastResult.file, lastResult.fileName));
  // iPhone では主ボタンとして目立たせる
  if (IS_IOS) {
    $('shareBtn').textContent = 'ファイルに保存';
    $('shareBtn').classList.add('primary');
    $('after').prepend($('shareBtn'));
  }
  $('shareBtn').addEventListener('click', async () => {
    if (!lastResult) return;
    // iOS の共有シートは text/html だと「ファイルに保存」が出ないことがあるため、汎用形式で渡す
    const type = lastResult.format === 'zip' ? 'application/zip' : 'application/octet-stream';
    const file = new File([lastResult.file], lastResult.fileName, { type });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); } catch (_) { /* キャンセル時は何もしない */ }
    } else {
      downloadBlob(lastResult.file, lastResult.fileName);
    }
  });
  $('photosBtn').addEventListener('click', async () => {
    if (!lastResult) return;
    try { await navigator.share({ files: lastResult.mediaFiles }); } catch (_) { /* キャンセル */ }
  });

  // ブックマークレット（PC で X を見ながら 1 クリック保存）
  const appUrl = location.href.split(/[?#]/)[0];
  $('bookmarklet').href = `javascript:location.href='${appUrl}?url='+encodeURIComponent(location.href)`;

  // 保存形式の選択を復元・記憶
  const savedFormat = localStorage.getItem('xsaveFormat');
  if (savedFormat === 'zip') document.querySelector('input[name="format"][value="zip"]').checked = true;
  document.querySelectorAll('input[name="format"]').forEach((el) =>
    el.addEventListener('change', () => localStorage.setItem('xsaveFormat', currentFormat())));

  renderHistory();

  // URL パラメータ ?url=... があれば自動で保存開始（ブックマークレット・iPhone ショートカット用）
  const param = new URLSearchParams(location.search).get('url');
  if (param) {
    $('url').value = param;
    history.replaceState(null, '', appUrl); // 再読み込みで二重保存しないよう URL から外す
    run(param);
  }
}

if (typeof document !== 'undefined') init();
