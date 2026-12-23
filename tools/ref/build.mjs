// TurboWarpのVM/レンダラ/音声を1つのscriptに束ねる（webpackローダー記法はここで解決）
import { build } from 'esbuild'; import { readFileSync, existsSync } from 'node:fs'; import { dirname, resolve } from 'node:path';
const here = import.meta.dirname, V = here + '/vendor/';
const alias = { 'scratch-vm': V + 'scratch-vm/src/index.js', 'scratch-render': V + 'scratch-render/src/index.js', 'scratch-audio': V + 'scratch-audio/src/index.js', 'scratch-parser': V + 'scratch-parser/index.js', 'scratch-render-fonts': V + 'scratch-render-fonts/src/index.js' };
const loaders = { name: 'webpack-loaders', setup (b) {
  b.onResolve({ filter: /!/ }, a => { const i = a.path.lastIndexOf('!'), l = a.path.slice(0, i), f = a.path.slice(i + 1);
    if (/ify-loader/.test(l)) return b.resolve(f, { resolveDir: a.resolveDir, kind: a.kind });
    if (/raw-loader/.test(l)) return { path: resolve(a.resolveDir, f), namespace: 'raw' }; if (/base64-loader/.test(l)) return { path: resolve(a.resolveDir, f), namespace: 'b64' };
    if (/arraybuffer-loader/.test(l)) return { path: resolve(a.resolveDir, f), namespace: 'ab' }; return { path: a.path, namespace: 'empty' }; });
  b.onResolve({ filter: /^scratch-(vm|render|audio|parser|render-fonts)$/ }, a => ({ path: alias[a.path] }));
  // IDの生成がMath.randomを食うと、作品側の乱数列がずれて比較できなくなる。別の乱数にする。
  b.onLoad({ filter: /scratch-vm\/src\/util\/uid\.js$/ }, a => ({ contents: 'let uidSeed = 7;\n' + readFileSync(a.path, 'utf8').replace('Math.random()', '((uidSeed = uidSeed * 16807 % 2147483647) / 2147483647)'), loader: 'js' }));
  // 「ランダムな場所へ行く」の途中、TWは使わない行き先を毎フレーム引き直す。動きは同じなのに乱数列だけずれるので、始めの1回だけにする。
  b.onLoad({ filter: /scratch-vm\/src\/blocks\/scratch3_motion\.js$/ }, a => ({ contents: readFileSync(a.path, 'utf8').replace(/(glideTo \(args, util\) \{\s*const targetXY = )/, '$1util.stackFrame.timer ? [0, 0] : '), loader: 'js' }));
  // 音の終わりは本物の音声装置の時刻で届く。仮想の時計で動かす間は、長さから決めた時刻に page.js が知らせる。
  b.onLoad({ filter: /scratch-audio\/src\/SoundPlayer\.js$/ }, a => ({ contents: readFileSync(a.path, 'utf8')
    .replace('if (event.type === ON_ENDED)', 'if (event.type === ON_ENDED && !window.ref.t)')
    .replace('this.startingUntil > this.audioEngine.currentTime', 'this.startingUntil > (window.ref.t ? performance.now() / 1000 : this.audioEngine.currentTime)')
    .replace('this.startingUntil = currentTime + DECAY_DURATION', 'this.startingUntil = (window.ref.t ? performance.now() / 1000 : currentTime) + DECAY_DURATION')
    .replace('this.outputNode.start();', '$&\n        if (window.ref.t) window.ref.sounds.push({ player: this, node: this.outputNode, end: performance.now() + (this.buffer.duration * 1000 / this.playbackRate) });'), loader: 'js' }));
  // 補間中のゴーストは「終わりの値＋変化量×時刻」と計算され、行き過ぎて見える。始めの値から進めるBloodwarpと、残りの絵だけを比べるために直す。
  b.onLoad({ filter: /scratch-vm\/src\/engine\/tw-interpolate\.js$/ }, a => ({ contents: readFileSync(a.path, 'utf8').replace('target.effects.ghost + (ghostChange * time)', 'interpolationData.ghost + (ghostChange * time)'), loader: 'js' }));
  // 文字の表をファイルから読む書き方なので、中身を埋め込む
  const trie = a => readFileSync(dirname(a.path) + '/classes.trie').toString('base64');
  b.onLoad({ filter: /linebreak\/src\/linebreaker\.js$/ }, a => ({ contents: readFileSync(a.path, 'utf8').replace("fs.readFileSync(__dirname + '/classes.trie', 'base64')", () => `"${trie(a)}"`), loader: 'js' }));
  b.onLoad({ filter: /grapheme-breaker\/src\/GraphemeBreaker\.js$/ }, a => ({ contents: readFileSync(a.path, 'utf8').replace("fs.readFileSync(__dirname + '/classes.trie')", () => `Uint8Array.from(atob("${trie(a)}"), c => c.charCodeAt(0))`), loader: 'js' }));
  b.onLoad({ filter: /.*/, namespace: 'raw' }, a => ({ contents: readFileSync(a.path), loader: 'text' })); b.onLoad({ filter: /.*/, namespace: 'b64' }, a => ({ contents: readFileSync(a.path), loader: 'base64' }));
  b.onLoad({ filter: /.*/, namespace: 'ab' }, a => ({ contents: 'module.exports = require("data").buffer', loader: 'js' })); b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'module.exports = class {}' }));
} };
await build({ entryPoints: [here + '/page.js'], bundle: true, outfile: here + '/dist/ref.js', format: 'iife', platform: 'browser', define: { global: 'globalThis', 'process.env.NODE_ENV': '"production"', 'process.env.DEBUG': 'false' },
  nodePaths: [here + '/node_modules'], plugins: [loaders], loader: { '.wasm': 'binary', '.mp3': 'binary', '.wav': 'binary', '.png': 'dataurl', '.svg': 'dataurl' }, logLevel: 'error', minify: false, inject: [here + '/shim.js'], alias: { stream: here + '/empty.cjs', fs: here + '/empty.cjs', path: here + '/empty.cjs' } });
