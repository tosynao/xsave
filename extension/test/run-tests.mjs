/**
 * 単体テスト（Node.js で実行: node test/run-tests.mjs）
 * - inject.js の API 応答解析
 * - archive.js の保存計画と HTML 生成
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { planArchive, buildHtml } from '../src/archive.js';

const require = createRequire(import.meta.url);
const { extractTweets } = require('../src/inject.js');
const fixture = JSON.parse(readFileSync(new URL('./fixture-tweetdetail.json', import.meta.url)));

// --- API 応答の解析 ---
const tweets = extractTweets(fixture);
const byId = Object.fromEntries(tweets.map((t) => [t.id, t]));
const focal = byId['1900000000000000001'];
assert.ok(focal, '主ポストが抽出されること');
assert.equal(focal.author.screenName, 'sample_user');
assert.equal(focal.author.avatar, 'https://pbs.twimg.com/profile_images/1/abc_400x400.jpg');
assert.equal(focal.text, 'テスト投稿です & <b>タグ</b> https://example.com/page?a=1&b=2', 'エンティティ復元・URL展開・メディアURL除去');
assert.equal(focal.createdAt, '2026-12-19T03:04:05.000Z');
assert.equal(focal.stats.views, 12345);
assert.equal(focal.media.length, 2);
assert.equal(focal.media[0].url, 'https://pbs.twimg.com/media/PHOTO1?format=jpg&name=orig', '画像は原寸URL');
assert.equal(focal.media[1].url, 'https://video.twimg.com/high.mp4?tag=12', '動画は最高ビットレートのmp4');
assert.equal(focal.quoted.author.screenName, 'old_style', '旧形式ユーザー・閲覧制限ラッパーに対応');
const reply = byId['1900000000000000002'];
assert.equal(reply.text, '長文の返信です。https://example.org', '長文ポスト(note_tweet)優先');
assert.equal(reply.inReplyToId, '1900000000000000001');
console.log(`OK: API解析（${tweets.length}件抽出）`);

// --- 保存計画 ---
const data = {
  ok: true, pageUrl: focal.url, capturedAt: '2026-12-20T09:30:00.000Z',
  focal, parents: [], replies: [reply], apiCaptured: true,
};
const { folder, jobs } = planArchive(data);
assert.equal(folder, 'Xsave/sample_user_1900000000000000001_20261220-183000', 'フォルダ名は日本時間');
const paths = jobs.map((j) => j.path);
assert.ok(paths.includes('media/1900000000000000001_01.jpg'));
assert.ok(paths.includes('media/1900000000000000001_02.mp4'));
assert.ok(paths.includes('media/1900000000000000001_02_poster.jpg'));
assert.ok(paths.includes('media/avatar_sample_user.jpg'));
assert.equal(new Set(paths).size, paths.length, 'ファイル名の重複がないこと');
console.log(`OK: 保存計画（${jobs.length}ファイル）`);

// --- HTML 生成 ---
const html = buildHtml(data, { jsonSha256: 'abc123', hasScreenshot: true, failed: [] });
assert.ok(!html.includes('<b>タグ</b>'), '本文のHTMLタグはエスケープされること');
assert.ok(html.includes('&lt;b&gt;タグ&lt;/b&gt;'));
assert.ok(html.includes('src="media/1900000000000000001_02.mp4"'));
assert.ok(html.includes('2026/12/19 12:04:05（日本時間）'));
assert.ok(html.includes('引用元のポスト'));
assert.ok(html.includes('表示されていた返信'));
mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
writeFileSync(new URL('./out/sample-index.html', import.meta.url), html);
console.log('OK: HTML生成（test/out/sample-index.html に出力）');
console.log('全テスト成功');
