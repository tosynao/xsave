/**
 * popup.js
 * ツールバーのポップアップ画面の処理
 */
const $ = (id) => document.getElementById(id);
let currentTab = null;

/** 現在のタブが保存可能かを確認して表示 */
async function checkTab() {
  [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const status = $('status');
  const isX = /^https:\/\/(x|twitter)\.com\//.test(currentTab?.url || '');
  if (!isX) {
    status.textContent = 'X（x.com）のポストのページを開いてください。';
    status.className = 'status ng';
    return;
  }
  try {
    const r = await chrome.tabs.sendMessage(currentTab.id, { type: 'xsave:ping' });
    if (r?.statusId) {
      status.textContent = r.cached > 0
        ? `保存できます（ポストID: ${r.statusId}）`
        : `保存できます（ポストID: ${r.statusId}）。動画が取れない場合はページを再読み込みしてください。`;
      status.className = 'status ok';
      $('saveBtn').disabled = false;
    } else {
      status.textContent = 'ポストの個別ページ（ポストをクリックした先のページ）を開いてください。';
      status.className = 'status ng';
    }
  } catch (_) {
    status.textContent = 'ページを再読み込み（F5）してから、もう一度開いてください。';
    status.className = 'status ng';
  }
}

/** 保存オプションの読み込みと保存 */
async function loadOptions() {
  const { xsaveOptions } = await chrome.storage.local.get('xsaveOptions');
  if (xsaveOptions) {
    $('optScreenshot').checked = xsaveOptions.screenshot !== false;
    $('optReplies').checked = !!xsaveOptions.includeReplies;
  }
}
function currentOptions() {
  return { screenshot: $('optScreenshot').checked, includeReplies: $('optReplies').checked };
}
['optScreenshot', 'optReplies'].forEach((id) =>
  $(id).addEventListener('change', () => chrome.storage.local.set({ xsaveOptions: currentOptions() })));

/** 保存履歴の表示 */
async function renderHistory() {
  const { xsaveHistory = [] } = await chrome.storage.local.get('xsaveHistory');
  const ul = $('history');
  ul.textContent = '';
  if (!xsaveHistory.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'まだありません';
    ul.appendChild(li);
    return;
  }
  for (const h of xsaveHistory) {
    const li = document.createElement('li');
    // 外部由来の文字列は textContent で設定（HTML として解釈させない）
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `@${h.author} ・ ${new Date(h.savedAt).toLocaleString('ja-JP')} ・ メディア${h.mediaCount}件${h.failed ? `（失敗${h.failed}件）` : ''}`;
    const text = document.createElement('div');
    text.className = 'text';
    text.textContent = h.text || '（本文なし）';
    li.append(meta, text);
    if (h.htmlDownloadId != null) {
      const open = document.createElement('a');
      open.textContent = 'フォルダを開く';
      open.addEventListener('click', () => chrome.downloads.show(h.htmlDownloadId));
      li.appendChild(open);
    }
    ul.appendChild(li);
  }
}

/** 保存ボタン */
$('saveBtn').addEventListener('click', async () => {
  const btn = $('saveBtn');
  const result = $('result');
  btn.disabled = true;
  btn.textContent = '保存中...（動画は時間がかかります）';
  result.textContent = '';
  result.className = 'result';
  const r = await chrome.runtime.sendMessage({ type: 'xsave:save', tabId: currentTab.id, options: currentOptions() });
  if (r?.ok) {
    result.textContent = r.warning ? `保存しました。ただし${r.warning}。` : '保存しました。';
    result.className = r.warning ? 'result ng' : 'result ok';
  } else {
    result.textContent = r?.error || '保存に失敗しました。';
    result.className = 'result ng';
  }
  btn.textContent = 'このポストを保存';
  btn.disabled = false;
  renderHistory();
});

// 初期化
loadOptions();
checkTab();
renderHistory();
