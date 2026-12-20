# Xsave - Xポスト魚拓保存

X（旧Twitter）のポストのテキスト・画像・動画を、魚拓のように保存するツールです。

| 種類 | 対応端末 | 場所 |
|---|---|---|
| Web版（おすすめ） | iPhone・PC | このリポジトリ直下（GitHub Pages で公開） |
| Chrome拡張機能版 | PC（Chrome / Edge） | [extension/](extension/) |

## Web版の使い方

1. Xでポストの共有ボタンから「リンクをコピー」
2. Xsave を開いて「コピーしたポストを保存」を押す
3. ZIP（魚拓ページ index.html、post.json、画像・動画）が保存されます

- iPhone: Safari で開き「ホーム画面に追加」すると、アプリのように使えます
- PC: ページ下部の「Xsaveで保存」をブックマークバーに登録すると、X を見ながら1クリックで保存できます
- URL に `?url=ポストのURL` を付けて開くと、自動で保存を開始します

## 仕組み

- ポスト情報はオープンソースの公開サービス [FxTwitter](https://github.com/FxEmbed/FxEmbed)（api.fxtwitter.com）から取得します
- 画像・動画の取得と ZIP 作成はすべてブラウザ内で行い、独自のサーバーは使いません
- 鍵アカウント・削除済みのポストは保存できません

## ファイル構成

| ファイル | 役割 |
|---|---|
| `index.html` | 画面 |
| `app.js` | 取得・保存処理と画面制御 |
| `fx.js` | FxTwitter API 応答の変換 |
| `archive.js` | 保存フォルダ構成と魚拓 HTML の生成（拡張機能版と共通） |
| `zip.js` | ZIP 作成（外部ライブラリ不使用） |
| `test/run-tests.mjs` | 単体テスト（`node test/run-tests.mjs`） |

保存したコンテンツの権利は投稿者にあります。私的な記録・証拠保全の範囲でご利用ください。
