/**
 * content.js（拡張機能の分離ワールドで動作）
 *
 * 役割:
 *  - inject.js から届いたポスト情報をタブ内でキャッシュする
 *  - 保存要求を受けたら、表示中のポストの情報をまとめて background.js へ返す
 *  - API 情報が取れなかった場合は、画面（DOM）から読み取る代替処理を行う
 */
(() => {
  'use strict';

  // ポストID -> 正規化済みポスト情報
  const tweetCache = new Map();

  // inject.js からのメッセージを受信してキャッシュに登録
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== 'xsave-inject' || !Array.isArray(data.tweets)) return;
    for (const t of data.tweets) {
      if (t && t.id) tweetCache.set(String(t.id), t);
    }
  });

  /** URL からポストID を取り出す（/ユーザー名/status/123...） */
  function statusIdFromUrl(href) {
    const m = String(href || '').match(/\/status(?:es)?\/(\d+)/);
    return m ? m[1] : null;
  }

  /** 画像URL を最高画質版に変換 */
  function toOriginalPhotoUrl(src) {
    try {
      const u = new URL(src);
      if (u.hostname === 'pbs.twimg.com' && u.pathname.startsWith('/media/')) {
        u.searchParams.set('name', 'orig');
        return u.toString();
      }
    } catch (_) { /* 無効なURLはそのまま */ }
    return src;
  }

  /** 画面上の article 要素から、そのポストのIDを推定する */
  function articleStatusId(article) {
    // 投稿日時のリンク（<a href=".../status/ID"><time>）が最も確実
    const timeLink = article.querySelector('a[href*="/status/"] time')?.closest('a');
    return statusIdFromUrl(timeLink?.getAttribute('href'));
  }

  /**
   * DOM からポスト情報を読み取る（代替手段）
   * 動画は blob: URL のため実体は取得できず、サムネイル画像のみとなる
   */
  function tweetFromDom(article, fallbackId) {
    const id = articleStatusId(article) || fallbackId;
    const userBlock = article.querySelector('[data-testid="User-Name"]');
    const spans = userBlock ? [...userBlock.querySelectorAll('span')].map((s) => s.textContent.trim()) : [];
    const screenName = (spans.find((s) => s.startsWith('@')) || '').replace(/^@/, '');
    const name = spans.find((s) => s && !s.startsWith('@')) || '';
    const textEl = article.querySelector('[data-testid="tweetText"]');
    const time = article.querySelector('time');
    const avatar = article.querySelector('[data-testid="Tweet-User-Avatar"] img')?.src || '';

    const media = [];
    // 写真（引用ポスト内の画像も混ざる可能性がある点に注意）
    article.querySelectorAll('[data-testid="tweetPhoto"] img').forEach((img) => {
      if (img.src.includes('pbs.twimg.com/media/')) {
        media.push({ type: 'photo', url: toOriginalPhotoUrl(img.src), alt: img.alt || '' });
      }
    });
    // 動画（サムネイルのみ）
    article.querySelectorAll('video').forEach((v) => {
      const src = v.currentSrc || v.src || '';
      media.push({
        type: 'video',
        url: src.startsWith('https://') ? src : null, // blob: は保存不可
        poster: v.poster || null,
        alt: '',
      });
    });

    return {
      id,
      url: screenName && id ? `https://x.com/${screenName}/status/${id}` : location.href,
      author: { screenName, name, avatar: avatar.replace('_normal.', '_400x400.'), verified: false },
      createdAt: time?.getAttribute('datetime') || '',
      text: textEl ? textEl.innerText.trim() : '',
      lang: textEl?.getAttribute('lang') || '',
      inReplyToId: null,
      stats: {},
      media,
      quoted: null,
      source: 'dom',
    };
  }

  /**
   * 保存対象のデータをまとめる
   * @param {{includeReplies:boolean}} options
   */
  function collect(options) {
    const focalId = statusIdFromUrl(location.pathname);
    if (!focalId) {
      return { ok: false, error: 'ポストの個別ページ（URL に /status/ を含むページ）を開いてから保存してください。' };
    }

    // 画面に表示されている article を上から順に取得
    const articles = [...document.querySelectorAll('article[data-testid="tweet"]')];
    const domIds = articles.map(articleStatusId);

    // 主ポスト: API キャッシュを優先し、無ければ DOM から読み取る
    let focal = tweetCache.get(focalId) || null;
    if (!focal) {
      const idx = domIds.indexOf(focalId);
      // 主ポストは日時リンクを持たない表示形式のことがあるため、見つからなければ
      // 「ID が取れない article」を主ポストとみなす
      const article = idx >= 0 ? articles[idx] : articles[domIds.findIndex((x) => x === null)];
      if (article) focal = tweetFromDom(article, focalId);
    }
    if (!focal) {
      return { ok: false, error: 'ポストの情報を取得できませんでした。ページを再読み込み（F5）してから再度お試しください。' };
    }

    // 主ポストより上に表示されている返信元（スレッドの親）と、下に表示されている返信
    const parents = [];
    const replies = [];
    let passedFocal = false;
    for (let i = 0; i < articles.length; i++) {
      const id = domIds[i];
      if (id === focalId || (id === null && !passedFocal)) { passedFocal = true; continue; }
      if (!id) continue;
      const t = tweetCache.get(id) || tweetFromDom(articles[i], id);
      if (passedFocal) replies.push(t); else parents.push(t);
    }

    return {
      ok: true,
      pageUrl: location.href,
      pageTitle: document.title,
      capturedAt: new Date().toISOString(),
      focal,
      parents, // スレッドの親ポストは文脈として常に保存
      replies: options?.includeReplies ? replies : [],
      apiCaptured: focal.source === 'api',
    };
  }

  // background.js からの要求に応答
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'xsave:collect') {
      try {
        sendResponse(collect(msg.options || {}));
      } catch (e) {
        sendResponse({ ok: false, error: `取得処理でエラーが発生しました: ${e.message}` });
      }
      return true;
    }
    if (msg?.type === 'xsave:ping') {
      sendResponse({ ok: true, statusId: statusIdFromUrl(location.pathname), cached: tweetCache.size });
      return true;
    }
    return false;
  });
})();
