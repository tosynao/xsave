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
 * X の「記事」（長文記事ポスト）を共通形式へ変換
 * 本文は Draft.js 形式（blocks + entityMap）で届くため、表示に必要な情報だけに整理する
 * @returns {{article:object, photos:object[]}} 記事データと、保存対象の画像一覧
 */
export function convertArticle(a) {
  if (!a || !a.content || !Array.isArray(a.content.blocks)) return null;
  // media_id -> 画像URL の対応表（記事内画像とカバー画像）
  const mediaUrl = {};
  for (const m of [...(a.media_entities || []), a.cover_media].filter(Boolean)) {
    const url = m.media_info?.original_img_url;
    if (m.media_id && url) mediaUrl[String(m.media_id)] = url;
  }
  // entityMap は配列（{key, value}）またはオブジェクトの両形式がありうる
  const entities = {};
  const em = a.content.entityMap || {};
  if (Array.isArray(em)) em.forEach((e) => { entities[String(e.key)] = e.value; });
  else Object.entries(em).forEach(([k, v]) => { entities[String(k)] = v; });

  const photos = [];          // 保存する画像（記事内の出現順）
  const photoIndex = {};      // media_id -> photos の添字
  const addPhoto = (mediaId) => {
    const url = mediaUrl[String(mediaId)];
    if (!url) return null;
    if (!(mediaId in photoIndex)) {
      photoIndex[mediaId] = photos.length;
      photos.push({ type: 'photo', url: /\?/.test(url) ? url : `${url}?name=orig`, alt: '', inArticle: true });
    }
    return photoIndex[mediaId];
  };

  // カバー画像は先頭に配置
  const coverIndex = a.cover_media?.media_id ? addPhoto(a.cover_media.media_id) : null;

  const blocks = a.content.blocks.map((b) => {
    const out = { type: b.type || 'unstyled', text: b.text || '', styles: [], links: [], images: [], divider: false };
    for (const r of b.inlineStyleRanges || []) out.styles.push({ offset: r.offset, length: r.length, style: r.style });
    for (const r of b.entityRanges || []) {
      const ent = entities[String(r.key)];
      if (!ent) continue;
      if (ent.type === 'LINK' && ent.data?.url) out.links.push({ offset: r.offset, length: r.length, url: ent.data.url });
      if (ent.type === 'DIVIDER') out.divider = true; // 区切り線
      if (ent.type === 'MEDIA') {
        for (const item of ent.data?.mediaItems || []) {
          const idx = addPhoto(item.mediaId);
          if (idx != null) out.images.push(idx);
        }
      }
    }
    return out;
  });

  return {
    article: {
      id: a.id || null,
      title: a.title || '',
      previewText: a.preview_text || '',
      createdAt: a.created_at || null,
      modifiedAt: a.modified_at || null,
      coverIndex,
      blocks,
    },
    photos,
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
  // 記事ポストの場合: 記事内の画像を media に含め、本文（記事へのリンクのみ）は空にする
  const art = convertArticle(s.article);
  const media = (s.media?.all || [...(s.media?.photos || []), ...(s.media?.videos || [])])
    .map(convertMedia)
    .filter(Boolean);
  let text = s.text || s.raw_text?.text || '';
  if (art && /^https:\/\/x\.com\/i\/article\/\d+$/.test(text.trim())) text = '';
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
    text,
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
    // 記事画像は通常メディアの後ろに追加（article.blocks からは添字 + 記事画像の開始位置で参照）
    media: art ? [...media, ...art.photos] : media,
    article: art ? { ...art.article, mediaOffset: media.length } : null,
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
