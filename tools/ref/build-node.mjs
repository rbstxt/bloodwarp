// Nodeから使うためのscratch-vmだけの束(描画なし)。出力: tools/ref/dist/vm.cjs
import { build } from 'esbuild'; import { readFileSync } from 'node:fs'; import { resolve } from 'node:path';
const here = import.meta.dirname, V = here + '/vendor/';
await build({ entryPoints: [V + 'scratch-vm/src/index.js'], bundle: true, outfile: here + '/dist/vm.cjs', format: 'cjs', platform: 'node', nodePaths: [here + '/node_modules'], logLevel: 'error', loader: { '.wasm': 'binary', '.mp3': 'binary', '.wav': 'binary', '.png': 'dataurl', '.svg': 'dataurl' },
  plugins: [{ name: 'loaders', setup (b) { b.onResolve({ filter: /!/ }, a => { const i = a.path.lastIndexOf('!'), f = a.path.slice(i + 1); return /raw-loader/.test(a.path) ? { path: resolve(a.resolveDir, f), namespace: 'raw' } : /ify-loader/.test(a.path) ? b.resolve(f, { resolveDir: a.resolveDir, kind: a.kind }) : { path: a.path, namespace: 'empty' }; });
    b.onResolve({ filter: /^scratch-parser$/ }, () => ({ path: V + 'scratch-parser/index.js' })); b.onLoad({ filter: /.*/, namespace: 'raw' }, a => ({ contents: readFileSync(a.path), loader: 'text' })); b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'module.exports = class {}' })); } }] });
