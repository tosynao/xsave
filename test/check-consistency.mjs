/**
 * 変更の約束を確かめるテスト（node test/check-consistency.mjs [比較元のブランチ]）
 * - 読み込みの版番号 ?v= が、index.html と app.js の import ですべて同じ値か
 * - 共通部品 archive.js と extension/src/archive.js が同じ内容か
 * - 比較元を渡したとき: app.js・fx.js・archive.js・zip.js のどれかを変えたなら、版番号も上げたか
 * 統括台帳の教訓-07（古い版が端末に残る）を仕組みで防ぐためのもの
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

// 版番号 ?v=数字 をすべて拾う（index.html の1か所と app.js の import 3か所）
function versions(text) {
  return [...text.matchAll(/\.js\?v=(\d+)/g)].map((m) => m[1]);
}

// --- 版番号がそろっているか ---
const indexVersions = versions(read('index.html'));
const appVersions = versions(read('app.js'));
assert.equal(indexVersions.length, 1, 'index.html の版番号は1か所のはず');
assert.equal(appVersions.length, 3, 'app.js の import の版番号は3か所のはず');
const all = new Set([...indexVersions, ...appVersions]);
assert.equal(all.size, 1, `版番号がそろっていない: ${[...all].join(', ')}`);
const current = [...all][0];
console.log(`OK: 版番号がそろっている（v=${current}）`);

// --- 共通部品が同じ内容か ---
assert.equal(read('archive.js'), read('extension/src/archive.js'), 'archive.js と extension/src/archive.js が食い違っている');
console.log('OK: archive.js と extension/src/archive.js が同じ内容');

// --- 比較元を渡したときだけ: 変更したのに版番号を上げ忘れていないか ---
const base = process.argv[2];
if (base) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const changed = git('diff', '--name-only', `${base}...HEAD`).split('\n').filter(Boolean);
  const watched = ['app.js', 'fx.js', 'archive.js', 'zip.js'];
  const touched = changed.filter((f) => watched.includes(f));
  if (touched.length > 0) {
    const baseVersion = versions(git('show', `${base}:index.html`))[0];
    assert.notEqual(current, baseVersion, `${touched.join('、')} を変えたのに版番号が v=${baseVersion} のまま`);
    console.log(`OK: ${touched.join('、')} の変更に合わせて版番号を上げている（v=${baseVersion} → v=${current}）`);
  } else {
    console.log('OK: 版番号の対象ファイルは変わっていない');
  }
}
console.log('約束の確認: すべて成功');
