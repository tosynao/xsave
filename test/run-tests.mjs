/**
 * Web版の単体テスト（node test/run-tests.mjs）
 * - URL からのポストID 抽出
 * - FxTwitter 応答の変換
 * - ZIP 作成（Python の zipfile で検証できる形式か）
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { extractStatusId, toArchiveData } from '../fx.js';
import { createZip } from '../zip.js';
import { planArchive, buildHtml } from '../archive.js';

// --- ポストID 抽出 ---
assert.equal(extractStatusId('https://x.com/NASA/status/2134002004384952457?s=46&t=abc'), '2134002004384952457');
assert.equal(extractStatusId('見て https://twitter.com/a_b/status/123456789 です'), '123456789');
assert.equal(extractStatusId('https://x.com/i/web/status/1234567890'), '1234567890');
assert.equal(extractStatusId('https://example.com/status/123'), null);
console.log('OK: ポストID抽出');

// --- FxTwitter 応答の変換（FxEmbed の API スキーマに沿ったサンプル） ---
const api = {
  code: 200,
  status: {
    id: '200', url: 'https://x.com/u/status/200', text: '本文 <b>', created_at: 'Fri Dec 19 03:04:05 +0000 2026', created_timestamp: 1797649445,
    likes: 4, reposts: 2, quotes: 3, replies: 1, views: 100, bookmarks: 5, lang: 'ja',
    author: { screen_name: 'u', name: 'ユーザー', avatar_url: 'https://pbs.twimg.com/profile_images/1/a_200x200.jpg' },
    replying_to: { screen_name: 'p', status: '199' },
    media: { all: [
      { type: 'photo', url: 'https://pbs.twimg.com/media/P1.jpg?name=orig', width: 10, height: 10, altText: '代替' },
      { type: 'video', url: 'https://video.twimg.com/v.mp4?tag=1', thumbnail_url: 'https://pbs.twimg.com/media/T.jpg', duration: 1.5, format: 'video/mp4' },
      { type: 'gif', url: 'https://video.twimg.com/tweet_video/g.mp4', thumbnail_url: 'https://pbs.twimg.com/tweet_video_thumb/g.jpg' },
    ] },
    quote: { id: '150', text: '引用', author: { screen_name: 'q', name: 'Q' }, media: {} },
  },
  thread: [{ id: '198', text: '前の連投', author: { screen_name: 'u', name: 'ユーザー' }, media: {} }, { id: '200' }],
};
const data = toArchiveData(api, 'https://x.com/u/status/200');
assert.equal(data.focal.author.avatar, 'https://pbs.twimg.com/profile_images/1/a_400x400.jpg');
assert.equal(data.focal.createdAt, new Date(1797649445000).toISOString());
assert.deepEqual(data.focal.media.map((m) => m.type), ['photo', 'video', 'gif']);
assert.equal(data.focal.quoted.id, '150');
assert.equal(data.focal.inReplyToId, '199');
assert.equal(data.parents.length, 1);
const { jobs } = planArchive(data);
assert.ok(jobs.some((j) => j.path === 'media/200_01.jpg'), '写真の拡張子');
assert.ok(jobs.some((j) => j.path === 'media/200_02.mp4'));
assert.ok(jobs.some((j) => j.path === 'media/200_03.mp4'), 'GIF は mp4');
const html = buildHtml(data, { resolveSrc: (p) => (p.endsWith('.jpg') ? 'data:image/jpeg;base64,AAA' : p), method: 'テスト' });
assert.ok(html.includes('data:image/jpeg;base64,AAA'), '画像の埋め込み');
assert.ok(html.includes('src="media/200_02.mp4"'), '動画は相対パス');
assert.ok(html.includes('本文 &lt;b&gt;'));
console.log('OK: FxTwitter応答の変換と魚拓HTML');

// --- ZIP 作成 ---
const enc = new TextEncoder();
const zip = createZip([
  { path: 'フォルダ/index.html', data: enc.encode('<p>こんにちは</p>') },
  { path: 'フォルダ/media/a.bin', data: new Uint8Array([0, 1, 2, 255]) },
]);
writeFileSync(new URL('./out.zip', import.meta.url), Buffer.from(await zip.arrayBuffer()));
console.log('OK: ZIP作成（test/out.zip）');

// --- X の記事（長文記事ポスト）---
const articleApi = {
  code: 200,
  status: {
    id: '300', url: 'https://x.com/w/status/300', text: 'https://x.com/i/article/999', created_timestamp: 1797649445,
    likes: 598, reposts: 69, replies: 0, views: 1600159, bookmarks: 1386,
    author: { screen_name: 'w', name: '筆者' }, media: {},
    article: {
      id: '999', title: '記事のタイトル', preview_text: '冒頭',
      cover_media: { media_id: '1', media_info: { original_img_url: 'https://pbs.twimg.com/media/COVER.jpg' } },
      media_entities: [{ media_id: '2', media_info: { original_img_url: 'https://pbs.twimg.com/media/IMG2.jpg' } }],
      content: {
        entityMap: [
          { key: '0', value: { type: 'MEDIA', data: { mediaItems: [{ mediaId: '2' }] } } },
          { key: '1', value: { type: 'LINK', data: { url: 'https://example.com/a' } } },
          { key: '2', value: { type: 'LINK', data: { url: 'javascript:alert(1)' } } },
        ],
        blocks: [
          { type: 'unstyled', text: '先に結論を書きます。相手が動かない<b>。', inlineStyleRanges: [{ offset: 10, length: 7, style: 'Bold' }], entityRanges: [] },
          { type: 'header-one', text: '1｜見出し', inlineStyleRanges: [], entityRanges: [] },
          { type: 'atomic', text: ' ', inlineStyleRanges: [], entityRanges: [{ key: 0, offset: 0, length: 1 }] },
          { type: 'blockquote', text: '引用文', inlineStyleRanges: [], entityRanges: [] },
          { type: 'unordered-list-item', text: '項目A', inlineStyleRanges: [], entityRanges: [] },
          { type: 'unordered-list-item', text: '項目B', inlineStyleRanges: [], entityRanges: [] },
          { type: 'unstyled', text: 'リンクはこちら', inlineStyleRanges: [], entityRanges: [{ key: 1, offset: 0, length: 3 }] },
          { type: 'unstyled', text: '危険リンク', inlineStyleRanges: [], entityRanges: [{ key: 2, offset: 0, length: 2 }] },
          { type: 'unstyled', text: '', inlineStyleRanges: [], entityRanges: [] },
        ],
      },
    },
  },
};
const art = toArchiveData(articleApi);
assert.equal(art.focal.text, '', '記事リンクだけの本文は空にする');
assert.equal(art.focal.media.length, 2, 'カバー画像と記事内画像');
assert.equal(art.focal.media[0].url, 'https://pbs.twimg.com/media/COVER.jpg?name=orig');
const artPlan = planArchive(art);
assert.ok(artPlan.jobs.some((j) => j.path === 'media/300_02.jpg'));
const artHtml = buildHtml(art, {});
assert.ok(artHtml.includes('<h1 class="art-title">記事のタイトル</h1>'));
assert.ok(artHtml.includes('先に結論を書きます。<strong>相手が動かない</strong>&lt;b&gt;。'), '太字とエスケープ');
assert.ok(artHtml.includes('<h2>1｜見出し</h2>'));
assert.ok(artHtml.includes('src="media/300_02.jpg"'), '記事内画像が本文の位置に入る');
assert.ok(artHtml.includes('src="media/300_01.jpg"'), 'カバー画像');
assert.ok(artHtml.includes('<blockquote>引用文</blockquote>'));
assert.ok(artHtml.includes('<ul><li>項目A</li><li>項目B</li></ul>'));
assert.ok(artHtml.includes('<a href="https://example.com/a" target="_blank" rel="noopener noreferrer">リンク</a>はこちら'));
assert.ok(!artHtml.includes('javascript:'), '危険なリンクは出力しない');
assert.ok(artHtml.includes('表示 1,600,159'));
writeFileSync(new URL('./article-sample.html', import.meta.url), artHtml);
console.log('OK: 記事ポストの変換と魚拓HTML');

// --- 1つのHTML形式（動画の埋め込みとデータ埋め込み） ---
const one = buildHtml(data, {
  resolveSrc: (p) => (p.endsWith('.mp4') ? 'data:video/mp4;base64,BBB' : p),
  embedJson: JSON.stringify({ a: '</script><b>' }),
  jsonSha256: 'x',
});
assert.ok(one.includes('src="data:video/mp4;base64,BBB"'), '動画も埋め込める');
assert.ok(one.includes('<script type="application/json" id="xsave-data">{"a":"\\u003c/script>\\u003cb>"}</script>'), 'データ埋め込み時に終了タグを無害化');
assert.ok(one.includes('埋め込みデータ'));
console.log('OK: 1つのHTML形式');
