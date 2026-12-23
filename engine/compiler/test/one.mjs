// 保存されたfuzzプロジェクト1つについて、TurboWarpが生成したJSと両エンジンの出力を見る。usage: node one.mjs out/fuzz-<seed>.json [正規表現]
import fs from 'fs'; import { tw, bw } from './fuzz.mjs';
const p = JSON.parse(fs.readFileSync(process.argv[2])), re = new RegExp(process.argv[3] ?? '.');
const F = globalThis.Function;
console.log(JSON.stringify((await tw(p)).out).slice(0, 1500)); console.log(JSON.stringify(bw(p).out).slice(0, 1500));
