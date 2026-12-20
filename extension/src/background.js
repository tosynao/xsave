/**
 * background.js（サービスワーカー）
 *
 * 役割:
 *  - ポップアップ / 右クリックメニュー / ショートカットからの保存要求を受け付ける
 *  - タブ内の content.js からポスト情報を受け取り、画面キャプチャを撮る
 *  - 画像・動画・HTML・JSON をダウンロードフォルダ配下に保存する
 */
import { planArchive, buildHtml } from './archive.js';

const HISTORY_KEY = 'xsaveHistory';
const HISTORY_MAX = 30;

// ---- 右クリックメニューの登録 ----
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'xsave-save',
    title: 'このポストを魚拓保存（Xsave）',
    contexts: ['page', 'image', 'video', 'link'],
    documentUrlPatterns: ['https://x.com/*', 'https://twitter.com/*'],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'xsave-save' && tab?.id) savePost(tab, defaultOptions()).catch(() => {});
});

// ---- キーボードショートカット（Alt+Shift+S） ----
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'save-post') return;
  const target = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (target?.id) savePost(target, await loadOptions()).catch(() => {});
});

// ---- ポップアップからの要求 ----
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'xsave:save') {
    chrome.tabs.get(msg.tabId)
      .then((tab) => savePost(tab, msg.options || defaultOptions()))
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true; // 非同期応答
  }
  return false;
});

/** 既定の保存オプション */
function defaultOptions() {
  return { includeReplies: false, screenshot: true };
}

/** ポップアップで最後に選んだオプションを読み込む */
async function loadOptions() {
  const { xsaveOptions } = await chrome.storage.local.get('xsaveOptions');
  return { ...defaultOptions(), ...(xsaveOptions || {}) };
}

/** ツールバーアイコンのバッジで結果を表示 */
async function badge(text, color) {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
  if (text !== '...') setTimeout(() => chrome.action.setBadgeText({ text: '' }), 5000);
}

/** 文字列を data URL に変換（サービスワーカーでは Blob URL が使えないため） */
function textToDataUrl(text, mime) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:${mime};charset=utf-8;base64,${btoa(bin)}`;
}

/** SHA-256 ハッシュ（16進数） */
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 1 ファイルをダウンロードし、完了または失敗まで待つ
 * @returns {Promise<{ok:boolean, id:(number|null)}>} 成功可否とダウンロードID
 */
function downloadAndWait(url, filename, timeoutMs = 10 * 60 * 1000) {
  return new Promise((resolve) => {
    chrome.downloads.download(
      { url, filename, conflictAction: 'uniquify', saveAs: false },
      (downloadId) => {
        if (chrome.runtime.lastError || downloadId === undefined) return resolve({ ok: false, id: null });
        const timer = setTimeout(() => { cleanup(); resolve({ ok: false, id: downloadId }); }, timeoutMs);
        const listener = (delta) => {
          if (delta.id !== downloadId || !delta.state) return;
          if (delta.state.current === 'complete') { cleanup(); resolve({ ok: true, id: downloadId }); }
          if (delta.state.current === 'interrupted') { cleanup(); resolve({ ok: false, id: downloadId }); }
        };
        const cleanup = () => { clearTimeout(timer); chrome.downloads.onChanged.removeListener(listener); };
        chrome.downloads.onChanged.addListener(listener);
      },
    );
  });
}

/** タブから収集データを取得 */
async function collectFromTab(tabId, options) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'xsave:collect', options });
  } catch (_) {
    // 拡張機能を入れる前から開いていたタブでは content.js が動いていない
    return { ok: false, error: 'このタブではまだ取得機能が有効になっていません。ページを再読み込み（F5）してから再度お試しください。' };
  }
}

/** 保存のメイン処理 */
async function savePost(tab, options) {
  if (!/^https:\/\/(x|twitter)\.com\//.test(tab.url || '')) {
    await badge('NG', '#d93025');
    return { ok: false, error: 'X（x.com）のポストのページで実行してください。' };
  }
  await badge('...', '#1d9bf0');

  // 1. ポスト情報を収集
  const data = await collectFromTab(tab.id, options);
  if (!data?.ok) {
    await badge('NG', '#d93025');
    return { ok: false, error: data?.error || '不明なエラー' };
  }

  // 2. 画面キャプチャ（表示中の範囲）を撮影
  let screenshotUrl = null;
  if (options.screenshot) {
    try {
      screenshotUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    } catch (_) { /* 権限等で撮れない場合は省略 */ }
  }

  // 3. 保存先とダウンロード一覧を決定し、メディアを保存
  const { folder, jobs } = planArchive(data);
  const failed = [];
  for (const job of jobs) {
    const r = await downloadAndWait(job.url, `${folder}/${job.path}`);
    if (!r.ok) failed.push(job.path);
  }

  // 4. JSON（全データ）を保存し、そのハッシュを HTML に記録
  const json = JSON.stringify({ app: 'Xsave', version: chrome.runtime.getManifest().version, ...data, failedFiles: failed }, null, 2);
  const jsonSha256 = await sha256Hex(json);
  await downloadAndWait(textToDataUrl(json, 'application/json'), `${folder}/post.json`);

  // 5. 画面キャプチャを保存
  let hasScreenshot = false;
  if (screenshotUrl) hasScreenshot = (await downloadAndWait(screenshotUrl, `${folder}/screenshot.png`)).ok;

  // 6. 魚拓 HTML を保存
  const html = buildHtml(data, { jsonSha256, hasScreenshot, failed });
  const htmlResult = await downloadAndWait(textToDataUrl(html, 'text/html'), `${folder}/index.html`);
  const htmlOk = htmlResult.ok;

  // 7. 保存履歴に追加（ポップアップで表示）
  const entry = {
    savedAt: new Date().toISOString(),
    folder,
    url: data.focal.url,
    author: data.focal.author?.screenName || '',
    text: (data.focal.text || '').slice(0, 80),
    mediaCount: jobs.filter((j) => j.kind !== 'avatar' && j.kind !== 'poster').length,
    failed: failed.length,
    apiCaptured: data.apiCaptured,
    htmlDownloadId: htmlResult.id, // ポップアップの「フォルダを開く」で使用
  };
  const { [HISTORY_KEY]: history = [] } = await chrome.storage.local.get(HISTORY_KEY);
  await chrome.storage.local.set({ [HISTORY_KEY]: [entry, ...history].slice(0, HISTORY_MAX) });

  const ok = htmlOk && failed.length === 0;
  await badge(ok ? 'OK' : '!', ok ? '#00ba7c' : '#f4a100');
  return { ok: htmlOk, warning: failed.length ? `${failed.length} 件のファイル保存に失敗しました` : null, entry };
}
