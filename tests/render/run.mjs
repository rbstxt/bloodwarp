// usage: node tests/render/run.mjs [--correctness] [--bench] [--hq] [--out DIR]
import { launch } from '../../tools/conform/common.mjs';
import { serve } from '../../tools/ref/server.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = key => {
    const i = args.indexOf(key);
    return i < 0 ? null : args.splice(i, 2)[1];
};
const has = key => {
    const i = args.indexOf(key);
    return i >= 0 && args.splice(i, 1).length;
};
const out = opt('--out') ?? 'out/render';
const benchRequested = has('--bench');
const correctnessRequested = has('--correctness');
const doCorrectness = correctnessRequested || !benchRequested;
const doBench = benchRequested;
const hq = has('--hq');

const server = await serve();
const browser = await launch();
const page = await browser.newPage({viewport: {width: 960, height: 720}});
const logs = [];
page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') logs.push(`${message.type()}: ${message.text()}`.slice(0, 500));
});
page.on('pageerror', error => logs.push(`pageerror: ${error}`.slice(0, 500)));
const results = {};
try {
    await page.goto(`http://127.0.0.1:${server.address().port}/tests/render/index.html`);
    await page.waitForFunction(() => window.renderTest, null, {timeout: 10000});
    results.init = await page.evaluate(() => renderTest.init());
    mkdirSync(out, {recursive: true});
    if (doCorrectness) {
        for (const highQuality of hq ? [true] : [false, true]) {
            const result = await page.evaluate(hq => renderTest.runCorrectness({hq}), highQuality);
            const name = highQuality ? 'correctness-hq' : 'correctness';
            results[name] = {
                diff: result.diff,
                counts: result.counts,
                stats: result.stats,
                metrics: result.metrics
            };
            writeFileSync(`${out}/${name}-ref.png`, Buffer.from(result.referencePixels.split(',')[1], 'base64'));
            writeFileSync(`${out}/${name}-ours.png`, Buffer.from(result.oursPixels.split(',')[1], 'base64'));
            console.log(JSON.stringify({test: name, max: result.diff.max, mean: +result.diff.mean.toFixed(4), over2: result.diff.over2, different: result.diff.different, stats: result.stats, worst: result.diff.worst}));
        }
    }
    if (doBench) {
        for (const kind of ['lines', 'stamps']) {
            const result = await page.evaluate(([kind, hq]) => renderTest.benchmark(kind, 10000, {hq, frames: 12}), [kind, hq]);
            results[`bench-${kind}`] = result;
            writeFileSync(`${out}/bench-${kind}.json`, JSON.stringify(result, null, 2));
            console.log(JSON.stringify({test: `bench-${kind}`, oursMedian: +result.oursMedian.toFixed(2), referenceMedian: +result.referenceMedian.toFixed(2), speedup: +result.speedup.toFixed(2), stats: result.stats, diffMax: result.diff.max, over2: result.diff.over2}));
        }
    }
    writeFileSync(`${out}/results.json`, JSON.stringify({results, logs}, null, 2));
    if (logs.length) console.log('browser logs', logs.slice(0, 5));
} catch (error) {
    console.error('FAILED', error, logs.slice(0, 10));
    process.exitCode = 1;
} finally {
    await browser.close();
    server.close();
}
