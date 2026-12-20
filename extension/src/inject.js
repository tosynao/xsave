/**
 * inject.js（ページ本体＝MAINワールドで動作）
 *
 * 役割:
 *  - X の Web 画面が内部で呼び出す API（/i/api/graphql/...）の応答を横取りして読み取る
 *  - 応答 JSON からポスト情報（本文・投稿者・日時・画像/動画の実URL）を抽出・正規化する
 *  - 抽出結果を window.postMessage で拡張機能側（content.js）へ渡す
 *
 * 動画は画面上では blob: URL で再生されるため DOM からは取得できない。
 * API 応答には mp4 の実URL（video_info.variants）が含まれるため、この方式で取得する。
 */
(() => {
  'use strict';

  // 監視対象とする API の URL パターン
  const API_PATTERN = /\/i\/api\/(graphql|2|1\.1)\//;
  // content.js との通信で使う識別子
  const MESSAGE_SOURCE = 'xsave-inject';

  /** HTML エンティティ（X の full_text はエスケープ済み）を元に戻す */
  function decodeEntities(s) {
    return String(s || '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  }

  /** X の日付文字列（例: "Wed Oct 10 20:19:24 +0000 2018"）を ISO 形式に変換 */
  function toIso(createdAt) {
    const d = new Date(createdAt);
    return isNaN(d.getTime()) ? String(createdAt || '') : d.toISOString();
  }

  /** 画像 URL を最高画質（name=orig）の URL に変換 */
  function toOriginalPhotoUrl(mediaUrl) {
    // 例: https://pbs.twimg.com/media/ABC.jpg -> https://pbs.twimg.com/media/ABC?format=jpg&name=orig
    const m = String(mediaUrl).match(/^(https:\/\/pbs\.twimg\.com\/media\/[^.?]+)\.(\w+)/);
    return m ? `${m[1]}?format=${m[2]}&name=orig` : mediaUrl;
  }

  /** メディア 1 件を正規化（写真・動画・GIF） */
  function normalizeMedia(m) {
    if (!m) return null;
    if (m.type === 'photo') {
      return {
        type: 'photo',
        url: toOriginalPhotoUrl(m.media_url_https),
        alt: m.ext_alt_text || '',
        width: m.original_info?.width || null,
        height: m.original_info?.height || null,
      };
    }
    if (m.type === 'video' || m.type === 'animated_gif') {
      // mp4 の中から最もビットレートが高いものを選ぶ
      const variants = (m.video_info?.variants || [])
        .filter((v) => v.content_type === 'video/mp4' && v.url)
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      return {
        type: m.type === 'animated_gif' ? 'gif' : 'video',
        url: variants[0]?.url || null,
        poster: m.media_url_https || null,
        durationMs: m.video_info?.duration_millis || null,
        alt: m.ext_alt_text || '',
      };
    }
    return null;
  }

  /**
   * API 応答内のツイートオブジェクトを、保存用の共通形式に正規化する
   * @param {object} raw GraphQL の tweet_results.result 相当
   * @param {number} depth 引用ポストの入れ子の深さ（無限再帰防止）
   */
  function normalizeTweet(raw, depth = 0) {
    if (!raw || depth > 2) return null;
    // 閲覧制限付きポストはラッパーの内側に本体がある
    const r = raw.__typename === 'TweetWithVisibilityResults' && raw.tweet ? raw.tweet : raw;
    const L = r.legacy;
    if (!r.rest_id || !L || typeof L.full_text !== 'string') return null;

    // 投稿者情報（X の仕様変更で格納場所が変わるため新旧両方を参照）
    const u = r.core?.user_results?.result || {};
    const screenName = u.core?.screen_name || u.legacy?.screen_name || '';
    const name = u.core?.name || u.legacy?.name || '';
    const avatar = (u.avatar?.image_url || u.legacy?.profile_image_url_https || '')
      .replace('_normal.', '_400x400.'); // 高解像度のアイコンに差し替え

    // 本文: 長文ポスト（note_tweet）があればそちらを優先
    const note = r.note_tweet?.note_tweet_results?.result;
    let text = note?.text || L.full_text || '';
    const urlEntities = note?.entity_set?.urls || L.entities?.urls || [];
    const mediaEntities = L.extended_entities?.media || L.entities?.media || [];

    // t.co 短縮URLを元のURLに展開
    for (const e of urlEntities) {
      if (e.url && e.expanded_url) text = text.split(e.url).join(e.expanded_url);
    }
    // 本文末尾に付くメディア用の t.co リンクは除去
    for (const e of mediaEntities) {
      if (e.url) text = text.split(e.url).join('');
    }
    text = decodeEntities(text).trim();

    return {
      id: r.rest_id,
      url: screenName ? `https://x.com/${screenName}/status/${r.rest_id}` : `https://x.com/i/status/${r.rest_id}`,
      author: { screenName, name, avatar, verified: !!(u.is_blue_verified || u.legacy?.verified) },
      createdAt: toIso(L.created_at),
      text,
      lang: L.lang || '',
      inReplyToId: L.in_reply_to_status_id_str || null,
      inReplyToScreenName: L.in_reply_to_screen_name || null,
      conversationId: L.conversation_id_str || null,
      stats: {
        replies: L.reply_count ?? null,
        reposts: L.retweet_count ?? null,
        quotes: L.quote_count ?? null,
        likes: L.favorite_count ?? null,
        bookmarks: L.bookmark_count ?? null,
        views: r.views?.count != null ? Number(r.views.count) : null,
      },
      media: mediaEntities.map(normalizeMedia).filter(Boolean),
      quoted: normalizeTweet(r.quoted_status_result?.result, depth + 1),
      source: 'api',
    };
  }

  /** API 応答 JSON 全体を走査し、含まれるツイートをすべて抽出する */
  function extractTweets(json) {
    const found = new Map();
    const stack = [{ node: json, depth: 0 }];
    while (stack.length) {
      const { node, depth } = stack.pop();
      if (!node || typeof node !== 'object' || depth > 60) continue;
      // ツイート本体らしきオブジェクトを発見したら正規化して登録
      if (node.rest_id && node.legacy && typeof node.legacy.full_text === 'string') {
        const t = normalizeTweet(node);
        if (t && !found.has(t.id)) found.set(t.id, t);
      }
      for (const key in node) {
        const v = node[key];
        if (v && typeof v === 'object') stack.push({ node: v, depth: depth + 1 });
      }
    }
    return [...found.values()];
  }

  // Node.js からの単体テスト用に関数を公開（ブラウザでは module が存在しないため無視される）
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { normalizeTweet, extractTweets, toOriginalPhotoUrl };
    return;
  }

  /** 応答本文を解析して content.js へ送信 */
  function handleResponse(url, body) {
    try {
      const json = typeof body === 'string' ? JSON.parse(body) : body;
      const tweets = extractTweets(json);
      if (tweets.length) window.postMessage({ source: MESSAGE_SOURCE, tweets }, location.origin);
    } catch (_) {
      // JSON 以外の応答は無視
    }
  }

  // ---- fetch のフック ----
  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await originalFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
      if (url && API_PATTERN.test(url)) {
        res.clone().text().then((t) => handleResponse(url, t)).catch(() => {});
      }
    } catch (_) { /* フック失敗時も本来の処理は妨げない */ }
    return res;
  };

  // ---- XMLHttpRequest のフック ----
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xsaveUrl = String(url);
    return originalOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (this.__xsaveUrl && API_PATTERN.test(this.__xsaveUrl)) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') handleResponse(this.__xsaveUrl, this.responseText);
          else if (this.responseType === 'json') handleResponse(this.__xsaveUrl, this.response);
        } catch (_) { /* 無視 */ }
      });
    }
    return originalSend.apply(this, args);
  };
})();
