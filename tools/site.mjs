// 公開するファイルを out/site に集める。usage: node tools/site.mjs
import {cpSync, existsSync, rmSync, writeFileSync} from 'node:fs';
const root = new URL('../', import.meta.url).pathname, out = root + 'out/site/';
for (const name of ['rt.wasm', 'bwc.wasm']) if (!existsSync(root + 'dist/' + name)) throw new Error(`dist/${name} がありません。先に sh build.sh を実行してください`);
rmSync(out, {recursive: true, force: true});
cpSync(root + 'web', out, {recursive: true});
cpSync(root + 'assets', out + 'assets', {recursive: true});
cpSync(root + 'LICENSES', out + 'licenses', {recursive: true});
for (const name of ['rt.wasm', 'bwc.wasm']) cpSync(root + 'dist/' + name, out + 'dist/' + name);
writeFileSync(out + '_headers', '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n');
