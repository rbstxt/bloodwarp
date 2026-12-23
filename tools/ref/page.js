import VM from 'scratch-vm'; import Render from 'scratch-render'; import Audio from 'scratch-audio';
import * as SS from '@turbowarp/scratch-storage'; import { BitmapAdapter } from '@turbowarp/scratch-svg-renderer';
const ScratchStorage = SS.ScratchStorage ?? SS.default?.ScratchStorage ?? SS.default;
// 計測台。フレームは自前で1つずつ進め、CPU時間とGPU完了までの時間を別々に取る。
const realNow = performance.now.bind(performance), realDate = Date.now.bind(Date);
window.ref = {
  sounds: [], timers: [],
  async load (id, { virtual = false, seed = 1 } = {}) {
    if (virtual) { 
      let s = seed, calls = 0; this.reseed = () => { s = seed; };
      Math.random = () => (s = s * 16807 % 2147483647) / 2147483647; this.t = 1e6;
      // The clock stands still inside a pass (engines read it a different number of times) and moves 1 ms per scheduler pass.
      this.tick = () => { this.t += 1; calls = 0; };
      const q = () => ++calls > 100000 ? (this.t += 1 / 128) : this.t;
      // Blocks such as "say for 2 seconds" wait with setTimeout: by the virtual clock too.
      const wait = window.setTimeout.bind(window);
      window.setTimeout = (f, ms, ...rest) => this.stepping && ms > 0 ? -this.timers.push({ f: () => f(...rest), end: this.t + ms }) : wait(f, ms, ...rest);
      performance.now = q; Date.now = () => Math.floor(1.7e12 + q()); }
    const canvas = document.querySelector('canvas'); const vm = this.vm = new VM(); const storage = new ScratchStorage();
    storage.addWebStore([storage.AssetType.ImageVector, storage.AssetType.ImageBitmap, storage.AssetType.Sound], a => `${location.origin}/corpus/${id}/assets/${a.assetId}.${a.dataFormat}`);
    vm.attachStorage(storage); this.render = new Render(canvas); vm.attachRenderer(this.render); try { vm.attachAudioEngine(new Audio()); } catch {} vm.attachV2BitmapAdapter(new BitmapAdapter());
    this.fps = 30; vm.setFramerate = (f => function (n) { return f.call(this, n); })(vm.setFramerate);
    const t0 = realNow(); const json = await (await fetch(`/corpus/${id}/project.json`)).text(); const t1 = realNow(); await vm.loadProject(json); const t2 = realNow();
    const rt = vm.runtime; rt.currentStepTime = 1000 / (rt.frameLoop.framerate || 30); const errs = this.errors = []; vm.on('COMPILE_ERROR', (t, e) => errs.push(`${t.sprite.name}: ${e}`));
    if (virtual) { const tm = rt.sequencer.timer, te = tm.timeElapsed.bind(tm); tm.timeElapsed = () => { this.tick(); return te(); }; }
    return { fetch_ms: t1 - t0, load_ms: t2 - t1, framerate: rt.frameLoop.framerate, runtimeOptions: rt.runtimeOptions, compilerOptions: rt.compilerOptions, size: [rt.stageWidth, rt.stageHeight], hq: this.render.useHighQualityRender, renderer: (() => { const g = this.render.gl, e = g.getExtension('WEBGL_debug_renderer_info'); return e && g.getParameter(e.UNMASKED_RENDERER_WEBGL); })() };
  },
  flag () { this.reseed?.(); this.vm.greenFlag(); },
  // n フレーム進める。フレームの間にPromiseの続きを走らせる（ブロックの待ちが解けるように）。gpu=true なら毎フレームreadPixelsで完了を待つ
  async step (n, { gpu = false, budget = 20000 } = {}) {
    const rt = this.vm.runtime, gl = this.render.gl, px = new Uint8Array(4), cpu = [], total = [], start = realNow();
    for (let i = 0; i < n; i++) { if (this.t) this.t = Math.floor(this.t / 1000 * 29.7 + 1.0001) * 1000 / 29.7; if (this.sounds.length) await this.endSounds(); if (this.timers.length) await this.ringTimers(); const a = realNow(); this.stepping = true; rt._step(); this.stepping = false; const b = realNow(); cpu.push(b - a); if (gpu) { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); total.push(realNow() - a); } if (b - start > budget) break; await null; }
    return { cpu, total, threads: rt.threads.length };
  },
  async between (times, { shots = false } = {}) {
    const rt = this.vm.runtime, gl = this.render.gl, px = new Uint8Array(4), out = [];
    // The frame loop is not running here; only its answers are needed.
    if (!rt.interpolationEnabled) { rt.interpolationEnabled = true; rt.frameLoop._interpolationAnimation = { cancel () {} }; }
    if (this.t) this.t = Math.floor(this.t / 1000 * 29.7 + 1.0001) * 1000 / 29.7;
    if (this.sounds.length) await this.endSounds(); const start = realNow(); rt._step(); const step = realNow() - start;
    const draws = []; for (const time of times) { await new Promise(done => setTimeout(done, 0));
      rt._lastStepTime = Date.now() - time * rt.currentStepTime;
      if (shots) this.render.dirty = true; const a = realNow(); rt._renderInterpolatedPositions(); draws.push(realNow() - a);
      if (shots) out.push(this.render.canvas.toDataURL('image/png')); else gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    }
    return { step, draws, shots: out };
  },
  async ringTimers () {
    const over = this.timers.filter(t => t.end <= this.t); if (!over.length) return;
    this.timers = this.timers.filter(t => t.end > this.t);
    for (const { f } of over) f();
    for (let i = 0; i < 8; i++) await null;
  },
  async endSounds () {
    const over = this.sounds.filter(s => s.end <= this.t); if (!over.length) return;
    this.sounds = this.sounds.filter(s => s.end > this.t);
    for (const { player, node } of over) if (player.outputNode === node && player.isPlaying) player.onEnded();
    for (let i = 0; i < 8; i++) await null;
  },
  key (key, isDown) { this.vm.postIOData('keyboard', { key, isDown }); }, mouse (x, y, isDown) { this.vm.postIOData('mouse', { x, y, isDown, canvasWidth: 480, canvasHeight: 360 }); },
  shot () { this.render.dirty = true; this.render.draw(); return this.render.canvas.toDataURL('image/png'); },
  digest (items) { let h = 0; for (const c of items.map(String).join('\n')) h = (h * 31 + c.charCodeAt(0)) | 0; return h; },
  state (looks = false) { return this.vm.runtime.targets.map(t => ({ name: t.getName(), clone: !t.isOriginal, x: t.x, y: t.y, ...(looks && { direction: t.direction, size: t.size, costume: t.currentCostume, visible: t.visible, effects: ['color', 'fisheye', 'whirl', 'pixelate', 'mosaic', 'brightness', 'ghost'].map(k => t.effects[k]) }), vars: Object.values(t.variables).filter(v => v.type === '').map(v => [v.name, v.value]), lists: Object.values(t.variables).filter(v => v.type === 'list').map(v => [v.name, v.value.length, ...(looks ? [this.digest(v.value.slice(0, 2000))] : [])]) })); }
};
