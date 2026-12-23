<img src="assets/icon.svg" width="64" height="64" alt="">

# BloodWarp

Scratchの作品をブラウザで動かすプレイヤーです。作品をその場でWebAssemblyに変換し、WebGL2で描きます。変換器と実行時の部品は[Blood](https://github.com/anomalyco/blood)で書いています。

https://bloodwarp.1zworks.com

動きの手本は[TurboWarp](https://turbowarp.org)です。ペンやスタンプを大量に使う映像作品と、ペンで描く3D作品を主な対象にしています。

## 使い方

作品のIDかURLを入れるか、sb3ファイルを画面に置いてください。`https://bloodwarp.1zworks.com/?id=作品のID` でも開けます。

動かないもの:

- 翻訳の「〜に翻訳する」、ビデオモーションセンサーなどの拡張機能（ペン、音楽、音声合成は使えます。音声合成はScratchと同じく、読み上げる文をScratchのサーバーに送ります）
- Scratch 2.0と1.4の形式のままの作品
- クラウド変数の共有（ふつうの変数として動きます）
- 音量（マイク）の値は常に-1です

未対応のブロックがある作品を開くと、画面の下にその名前が出ます。

## 手元で動かす

Blood 0.0.19、clang、lld、Node.js 24以降が必要です。

```sh
sh build.sh              # engine/ を dist/*.wasm にする
node tools/serve.mjs     # http://127.0.0.1:8620/
```

## 検査

`main`へのpushとpull requestごとに、GitHub Actionsが次を実行します。

- 実行時の部品の検査（`tests/rt`、`tests/host`）
- ランダムに作った作品をTurboWarpと両方で動かし、結果を比べる（`engine/compiler/test/fuzz.mjs`）
- 小さな作品をブラウザで動かし、TurboWarpの結果と比べる（`tools/conform/micro.mjs`）
- プレイヤーの画面操作（`tools/conform/player.mjs`）

実際の作品での比較と速度の計測は、Actionsの「Projects」を手で起動します。作品はその都度Scratchから取り、保存や公開はしません。

構成と内部の約束は[docs/architecture.md](docs/architecture.md)にあります。

## ライセンス

TurboWarpとScratchから移植したファイルはMPL-2.0です。該当するファイルの先頭に書いてあります。`web/render/matrix/`はMIT、フォントはSIL OFLなどです。全文は[LICENSES](LICENSES)と`web/render/matrix/LICENSE`にあります。

ScratchはScratch財団の登録商標です。BloodWarpはScratch財団ともTurboWarpとも関係ありません。
