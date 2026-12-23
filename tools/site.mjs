// 公開するファイルを out/site に集める。usage: node tools/site.mjs
// プログラムは1つにまとめて縮め、名前に中身のハッシュを付けて、ブラウザに長く覚えさせる。
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {basename, extname} from 'node:path';
import {build} from './ref/node_modules/esbuild/lib/main.js';

const root = new URL('../', import.meta.url).pathname, out = root + 'out/site/';
for (const name of ['rt.wasm', 'bwc.wasm']) if (!existsSync(root + 'dist/' + name)) throw new Error(`dist/${name} がありません。先に sh build.sh を実行してください`);
rmSync(out, {recursive: true, force: true});
mkdirSync(out + 'app', {recursive: true});
cpSync(root + 'assets', out + 'assets', {recursive: true});
cpSync(root + 'LICENSES', out + 'licenses', {recursive: true});

const publish = (path, bytes = readFileSync(path)) => {
    const kind = extname(path), hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    const url = `/app/${basename(path, kind)}-${hash}${kind}`;
    writeFileSync(out + url.slice(1), bytes);
    return url;
};
const fontDir = root + 'web/render/fonts/';
const fontName = file => basename(file, '.woff2').split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');
const define = {
    BW_RT: JSON.stringify(publish(root + 'dist/rt.wasm')),
    BW_BWC: JSON.stringify(publish(root + 'dist/bwc.wasm')),
    BW_MUSIC: JSON.stringify(publish(root + 'web/host/music.pack')),
    BW_FONTS: JSON.stringify(Object.fromEntries(readdirSync(fontDir).map(file => [fontName(file), publish(fontDir + file)])))
};
const bundle = async (entry, format) => (await build({
    entryPoints: [root + 'web/host/' + entry], bundle: true, minify: true, write: false, format, target: 'es2022', define, legalComments: 'none', charset: 'utf8',
    banner: {js: '/* BloodWarp, MPL-2.0: https://github.com/rbstxt/bloodwarp */'}
})).outputFiles[0].contents;

const player = publish('player.js', await bundle('player.js', 'esm'));
const boot = Buffer.from(await bundle('boot.js', 'iife')).toString().trim();
let html = readFileSync(root + 'web/index.html', 'utf8');
const swap = (from, to) => {
    if (html.split(from).length !== 2) throw new Error(`index.html に ${from} が1つだけあるはずです`);
    html = html.replace(from, () => to);
};
// The first script starts the downloads, so it comes before everything the page shows.
swap('<script type="module" src="./host/boot.js"></script>\n', '');
swap('<script type="module" src="./host/player.js"></script>', `<script type="module" src="${player}"></script>`);
swap('<title>', `<script>${boot}</script>\n<link rel="modulepreload" href="${player}">\n<title>`);
swap("script-src 'self'", `script-src 'self' 'sha256-${createHash('sha256').update(boot).digest('base64')}'`);
writeFileSync(out + 'index.html', html);
writeFileSync(out + '_headers', `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
/app/*
  Cache-Control: public, max-age=31536000, immutable
`);
