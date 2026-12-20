/**
 * fx.js
 * FxTwitter API（https://api.fxtwitter.com）の応答を、Xsave 共通のポスト形式に変換する。
 * 共通形式は PC 版（Chrome 拡張機能）と同じため、魚拓 HTML の生成処理（archive.js）を共用できる。
 */

/** X / Twitter のポスト URL（またはポストID のみ）からポストID を取り出す */
export function extractStatusId(input) {
  const s = String(input || '').trim();
  const m = s.match(/(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com)\/[^\s]*?status(?:es)?\/(\d{2,20})/i);
  if (m) return m[1];
  if (/^\d{5,20}$/.test(s)) return s; // ID だけが貼り付けられた場合
  return null;
}

/** FxTwitter のメディア 1 件を共通形式へ変換 */
function convertMedia(m) {
  if (!m || !m.url) return null;
  const isMp4 = /\.mp4(\?|$)/.test(m.url) || m.format === 'video/mp4';
  if (m.type === 'photo' || (m.type === 'gif' && !isMp4)) {
    return { type: 'photo', url: m.url, alt: m.altText || '', width: m.width || null, height: m.height || null };
  }
  return {
    type: m.type === 'gif' ? 'gif' : 'video',
    url: m.url,
    poster: m.thumbnail_url || null,
    durationMs: m.duration ? Math.round(m.duration * 1000) : null,
    alt: '',
  };
}

/**
 * FxTwitter の status オブジェクトを共通形式へ変換
 * @param {object} s  API 応答の status
 * @param {number} depth 引用ポストの入れ子の深さ（無限再帰防止）
 */
export function convertStatus(s, depth = 0) {
  if (!s || !s.id || depth > 2) return null;
  const a = s.author || {};
  return {
    id: String(s.id),
    url: s.url || `https://x.com/${a.screen_name || 'i'}/status/${s.id}`,
    author: {
      screenName: a.screen_name || '',
      name: a.name || '',
      // 200x200 のアイコンを 400x400 の高解像度版に差し替え
      avatar: (a.avatar_url || '').replace(/_(normal|200x200)\./, '_400x400.'),
      verified: !!a.verification?.verified,
    },
    createdAt: s.created_timestamp ? new Date(s.created_timestamp * 1000).toISOString() : (s.created_at || ''),
    text: s.text || s.raw_text?.text || '',
    lang: s.lang || '',
    inReplyToId: s.replying_to?.status || null,
    inReplyToScreenName: s.replying_to?.screen_name || null,
    stats: {
      replies: s.replies ?? null,
      reposts: s.reposts ?? null,
      quotes: s.quotes ?? null,
      likes: s.likes ?? null,
      bookmarks: s.bookmarks ?? null,
      views: s.views ?? null,
    },
    media: (s.media?.all || [...(s.media?.photos || []), ...(s.media?.videos || [])])
      .map(convertMedia)
      .filter(Boolean),
    quoted: s.quote && s.quote.id ? convertStatus(s.quote, depth + 1) : null,
    source: 'api',
  };
}

/**
 * API 応答全体を、保存処理に渡すデータ形式へ変換
 * thread（投稿者自身の連投スレッド）のうち、主ポストより前のものを「親」として扱う
 */
export function toArchiveData(apiJson, pageUrl) {
  const focal = convertStatus(apiJson?.status);
  if (!focal) return null;
  const thread = Array.isArray(apiJson.thread) ? apiJson.thread : [];
  const parents = [];
  for (const t of thread) {
    if (String(t?.id) === focal.id) break;
    const c = convertStatus(t);
    if (c) parents.push(c);
  }
  return {
    ok: true,
    pageUrl: pageUrl || focal.url,
    pageTitle: '',
    capturedAt: new Date().toISOString(),
    focal,
    parents,
    replies: [],
    apiCaptured: true,
  };
}
