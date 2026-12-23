// プレイヤーの画面を人と同じように操作して確かめる。usage: node tools/conform/player.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { crc32 } from 'node:zlib';
import { launch, root } from './common.mjs';

// An sb3 is a zip; stored (uncompressed) entries are enough here.
function zip(files) {
  const parts = [], central = []; let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const n = Buffer.from(name), head = Buffer.alloc(30), entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt32LE(crc32(data), 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(n.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt32LE(crc32(data), 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, n, data); central.push(entry, n); at += 30 + n.length + data.length;
  }
  const c = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(c.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, c, end]);
}
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" onload="window.ranScript = true"><rect width="40" height="40" fill="#f00"/></svg>');
const block = (opcode, next, parent, inputs = {}, fields = {}) => ({ opcode, next, parent, inputs, fields, shadow: false, topLevel: !parent, x: 0, y: 0 });
const costume = (id, x) => ({ name: 'a', assetId: id, md5ext: id + '.svg', dataFormat: 'svg', rotationCenterX: x, rotationCenterY: x });
const project = {
  targets: [
    { isStage: true, name: 'Stage', variables: { v: ['frames', 0] }, lists: { l: ['long', Array.from({ length: 5000 }, (_, i) => i)] }, broadcasts: {}, blocks: {}, comments: {}, currentCostume: 0, costumes: [costume('00000000000000000000000000000000', 0)], sounds: [], volume: 100, layerOrder: 0 },
    { isStage: false, name: 'S', variables: {}, lists: {}, broadcasts: {}, comments: {}, currentCostume: 0, costumes: [costume('11111111111111111111111111111111', 20)], sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around',
      blocks: {
        a: block('event_whenflagclicked', 'b', null), b: block('sensing_askandwait', 'c', 'a', { QUESTION: [1, [10, 'name?']] }),
        c: block('control_forever', null, 'b', { SUBSTACK: [2, 'd'] }), d: block('data_changevariableby', null, 'c', { VALUE: [1, [4, 1]] }, { VARIABLE: ['frames', 'v'] })
      } }
  ],
  monitors: [
    { id: 'v', mode: 'default', opcode: 'data_variable', params: { VARIABLE: 'frames' }, spriteName: null, value: 0, width: 0, height: 0, x: 5, y: 5, visible: true },
    { id: 'l', mode: 'list', opcode: 'data_listcontents', params: { LIST: 'long' }, spriteName: null, value: [], width: 100, height: 200, x: 300, y: 5, visible: true }
  ], extensions: [], meta: { semver: '3.0.0' }
};
const sb3 = targets => zip({ 'project.json': Buffer.from(JSON.stringify(targets ? project : { objName: 'Stage', children: [] })), '11111111111111111111111111111111.svg': svg });

const port = 8641, server = spawn(process.execPath, [root + 'tools/serve.mjs', port], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(ok => server.stdout.once('data', ok));
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } }), crashes = [];
  page.on('pageerror', e => crashes.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/`);
  const open = async (name, buffer) => {
    await page.setInputFiles('[data-project-file]', { name, mimeType: 'application/zip', buffer });
    await page.waitForFunction(() => !document.querySelector('.cover-start').hidden || document.querySelector('.cover').classList.contains('failed'));
    return page.textContent('.cover-text');
  };
  assert.match(await open('old.sb3', sb3(false)), /Scratch 2\.0/);
  assert.match(await open('broken.sb3', Buffer.from('not a zip')), /読み込めませんでした/);
  assert.equal(await open('test.sb3', sb3(true)), '');
  assert.match(await page.textContent('[data-notice]'), /素材: 1個/);           // the backdrop is not in the file
  await page.click('.cover-start');
  await page.waitForSelector('.ask-box:not([hidden])');
  await page.fill('.ask-input', 'me'); await page.press('.ask-input', 'Enter');
  const frames = () => page.textContent('.bw-monitor-value').then(Number);
  await page.waitForFunction(() => +document.querySelector('.bw-monitor-value').textContent > 5);
  // Only the visible rows of a long list are in the page, and scrolling shows the end.
  assert.ok(await page.locator('.bw-monitor-list-row').count() < 40);
  await page.evaluate(() => { document.querySelector('.bw-monitor-list-rows').scrollTop = 1e9; });
  await page.waitForFunction(() => [...document.querySelectorAll('.bw-monitor-list-row')].some(r => r.children[0].textContent === '5000'));
  await page.check('[data-interpolation]');
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 700, height: 600 });
  await page.waitForTimeout(300);
  const canvas = page.locator('canvas'), box = await canvas.boundingBox();
  assert.ok(Math.abs(box.width / box.height - 4 / 3) < 0.01, `stage is ${box.width}x${box.height}`);
  const { data, width, height } = (await import('./png.mjs')).pngFromDataURL('data:image/png;base64,' + (await canvas.screenshot()).toString('base64'));
  const p = ((height >> 1) * width + (width >> 1)) * 4;
  assert.ok(data[p] > 240 && data[p + 1] < 20, `the middle of the stage is ${data.subarray(p, p + 3)}`);
  await page.click('[data-stop]');
  const stopped = await frames(); await page.waitForTimeout(200); assert.equal(await frames(), stopped);
  assert.equal(await page.evaluate(() => window.ranScript), undefined);
  assert.deepEqual(crashes, []);
  console.log('player ok');
} finally { await browser.close(); server.kill(); }
