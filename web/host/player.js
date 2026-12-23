import {loadProject, loadSB3File} from './loader.js';
import HostAudio from './audio.js';
import Monitors from './monitors.js';
import Interpolator from './interpolate.js';
import createFallbackRenderer from './fallback-renderer.js';
import {TargetOffset} from './targets.js';

const digest = items => {
    let hash = 0;
    for (const c of items.map(String).join('\n')) hash = ((hash * 31) + c.charCodeAt(0)) | 0;
    return hash;
};

const SUPERSEDED = 'superseded';
const realNow = performance.now.bind(performance);

async function createBestRenderer (canvas, options) {
    try {
        const module = await import('../render/index.js');
        return module.createRenderer(canvas, options);
    } catch (_) {
        return createFallbackRenderer(canvas, options);
    }
}

export class Player {
    constructor (root, {headless = false} = {}) {
        this.root = root;
        this.headless = headless;
        this.canvas = root.querySelector('canvas');
        this.stageBox = root.querySelector('.stage-box');
        this.monitorContainer = root.querySelector('.monitor-layer');
        this.askBox = root.querySelector('.ask-box');
        this.askQuestion = root.querySelector('.ask-question');
        this.askInput = root.querySelector('.ask-input');
        this.fpsEl = root.querySelector('[data-fps]');
        this.cpuEl = root.querySelector('[data-cpu]');
        this.runtime = null;
        this.renderer = null;
        this.monitors = null;
        this.audio = null;
        this.loopId = null;
        this.rafId = 0;
        this.frameCount = 0;
        this.fpsTime = 0;
        this.lastCpu = 0;
        this.cpuTotal = 0;
        this.stepTime = 0;
        this.interpolator = null;
        this.drawId = 0;
        if (!headless && typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.fitStage()).observe(this.stageBox);
        this.env = {
            now: () => Date.now(),
            perfNow: () => performance.now(),
            random: () => Math.random(),
            username: () => ''
        };
        this.installInput();
    }

    async ensureRenderer (width = 480, height = 360) {
        if (!this.renderer) this.renderer = await createBestRenderer(this.canvas, {width, height, hq: false});
        return this.renderer;
    }

    load (id, onProgress) {
        return this.open(options => loadProject(id, Object.assign(options, {saved: this.headless})), onProgress);
    }

    loadFile (file, onProgress) {
        return this.open(options => loadSB3File(file, options), onProgress);
    }

    async open (load, onProgress) {
        // Drop the old project first: two of them at once can be more than the machine has room for.
        this.close();
        const turn = this.turn = (this.turn || 0) + 1;
        await this.ensureRenderer();
        this.renderer.lazy = !this.headless;
        const audio = this.audio = new HostAudio({headless: this.headless, now: () => Date.now()});
        const result = await load({renderer: this.renderer, audio, env: this.env, onProgress});
        if (turn !== this.turn) {
            audio.dispose();
            throw new Error(SUPERSEDED);
        }
        this.installRuntime(result);
        return result;
    }

    close () {
        this.stopLoop();
        if (this.runtime) {
            this.runtime.stopAll();
            this.runtime.disposed = true;
        }
        if (this.audio) this.audio.dispose();
        this.showAsk(null);
        this.monitorContainer.textContent = '';
        if (this.renderer && this.renderer.reset) this.renderer.reset();
        this.runtime = this.monitors = this.audio = this.info = null;
    }

    installRuntime (result) {
        this.runtime = result.runtime;
        this.info = result.info;
        const {stageWidth, stageHeight, config} = this.runtime;
        this.stageBox.style.setProperty('--aspect', stageWidth / stageHeight);
        if (this.headless) {
            this.canvas.width = stageWidth;
            this.canvas.height = stageHeight;
            if (this.renderer.resize) this.renderer.resize(stageWidth, stageHeight);
        }
        if (this.renderer.setHQ) this.renderer.setHQ(!!config.hq);
        this.monitors = new Monitors(this.runtime, this.monitorContainer);
        this.runtime.monitors = this.monitors;
        this.monitors.install(this.info.monitors || []);
        this.runtime.onAsk = question => this.showAsk(question);
        if (this.headless) return;
        this.fitStage();
        this.setInterpolation(!!config.interpolation);
        this.startLoop();
        this.started = false;
        // After the start button has been painted.
        requestAnimationFrame(() => setTimeout(() => this.audio === result.runtime.audio && this.audio.begin(), 0));
        this.openCostumes(result.looksAtPictures);
        this.prepareCostumes();
    }

    // Opens the pictures nobody has needed yet: fast while the project waits for its start, then only
    // in spare moments. A project that reads pictures starts when all are open.
    openCostumes (needed) {
        const {runtime, renderer: {costumes}} = this;
        if (!costumes || !costumes.openSome) return;
        const idle = typeof requestIdleCallback === 'function' ? requestIdleCallback : callback => setTimeout(callback, 20);
        const all = (async () => {
            while (this.runtime === runtime && costumes.closed.size) {
                const calm = this.started && !needed;
                await new Promise(resolve => idle(resolve, calm ? undefined : {timeout: 50}));
                await costumes.openSome(calm ? 1 : 16);
            }
            await costumes.openAll();
        })();
        this.picturesReady = needed ? all : null;
        if (needed) all.then(() => { if (this.runtime === runtime) this.picturesReady = null; });
    }

    // Large drawings take long to examine, which would hold up the frame that first shows them.
    prepareCostumes () {
        if (typeof requestIdleCallback !== 'function') return;
        const {runtime, renderer: {costumes}} = this;
        const some = deadline => {
            if (this.runtime !== runtime || this.started) return;
            if (costumes.unready.size) return void setTimeout(() => requestIdleCallback(some), 100);
            let more = true;
            while (more && deadline.timeRemaining() > 5) more = costumes.prepareNext();
            if (more) requestIdleCallback(some);
        };
        requestIdleCallback(some);
    }

    // Draw at the size shown on screen, so vector costumes stay sharp.
    fitStage () {
        if (!this.runtime || this.headless) return;
        const {clientWidth, clientHeight} = this.stageBox;
        if (!clientWidth || !clientHeight) return;
        const {stageWidth, stageHeight} = this.runtime;
        const scale = Math.min(clientWidth / stageWidth, clientHeight / stageHeight);
        const width = stageWidth * scale, height = stageHeight * scale;
        this.canvas.style.width = `${width}px`;
        this.canvas.style.height = `${height}px`;
        Object.assign(this.monitorContainer.style, {
            width: `${stageWidth}px`, height: `${stageHeight}px`, transform: `scale(${scale})`,
            left: `${(clientWidth - width) / 2}px`, top: `${(clientHeight - height) / 2}px`
        });
        this.renderer.resize(width, height);
        this.runtime.drawFrame();
    }

    setInterpolation (on) {
        // Turned off halfway, the last step still has to be drawn.
        if (this.interpolator && !on && !this.interpolator.arrived) this.runtime.undrawn = true;
        this.interpolator = on && +this.runtime.config.framerate !== 0 ? new Interpolator(this.runtime) : null;
        this.runtime.deferDraw = !!this.interpolator;
        cancelAnimationFrame(this.drawId);
        const draw = shownAt => {
            if (!this.interpolator) return;
            this.drawId = requestAnimationFrame(draw);
            // The time of the screen's own beat: the time of this call wavers, and the movement would too.
            const time = (shownAt - this.stepTime) * this.runtime.config.framerate / 1000, a = realNow();
            if (this.interpolator.draw(Math.max(0, Math.min(1, time)))) this.cpuTotal += realNow() - a;
        };
        if (this.interpolator) this.drawId = requestAnimationFrame(draw);
        else if (this.runtime.undrawn) {
            // The picture may still show sprites on their way.
            this.runtime.undrawn = false;
            this.renderer.stale = true;
            this.runtime.drawFrame();
        }
    }

    startLoop () {
        if (!this.runtime) return;
        this.stopLoop();
        const fps = +this.runtime.config.framerate;
        const step = () => this.stepFrame();
        if (fps === 0) {
            const wrap = () => {
                step();
                this.rafId = requestAnimationFrame(wrap);
            };
            this.rafId = requestAnimationFrame(wrap);
        } else {
            this.loopId = setInterval(step, 1000 / fps);
        }
    }

    stopLoop () {
        if (this.loopId !== null) clearInterval(this.loopId);
        if (this.rafId) cancelAnimationFrame(this.rafId);
        this.loopId = null;
        this.rafId = 0;
    }

    setPaused (paused) {
        if (paused) this.stopLoop();
        else this.startLoop();
    }

    stepFrame () {
        if (!this.runtime) return 0;
        // Wait for the GPU instead of running ahead of it, so what is shown stays current.
        // With interpolation most steps are not drawn, so only a GPU that is late for the pictures counts.
        const {interpolator} = this;
        if (this.runtime.held || ((!interpolator || interpolator.behind) && this.renderer.isBehind && this.renderer.isBehind())) return 0;
        const a = realNow();
        if (interpolator) interpolator.remember();
        this.stepTime = a;
        this.runtime.step();
        if (interpolator) interpolator.compare();
        else if (this.renderer.submit) this.renderer.submit();
        const cpu = realNow() - a;
        this.lastCpu = cpu;
        this.cpuTotal += cpu;
        this.frameCount++;
        const now = realNow();
        if (!this.fpsTime) this.fpsTime = now;
        if (now - this.fpsTime >= 500) {
            const fps = this.frameCount * 1000 / (now - this.fpsTime);
            if (this.fpsEl) this.fpsEl.textContent = fps.toFixed(0);
            if (this.cpuEl) this.cpuEl.textContent = (this.cpuTotal / this.frameCount).toFixed(1);
            this.frameCount = 0;
            this.cpuTotal = 0;
            this.fpsTime = now;
            if (this.onStatus) this.onStatus();
        }
        return cpu;
    }

    showAsk (question) {
        if (!this.askBox) return;
        if (question === null) {
            this.askBox.hidden = true;
            this.askInput.value = '';
            return;
        }
        this.askQuestion.textContent = question;
        this.askBox.hidden = false;
        this.askInput.focus();
    }

    submitAsk () {
        if (this.runtime && this.askBox && !this.askBox.hidden) this.runtime.submitAnswer(this.askInput.value);
    }

    installInput () {
        const canvas = this.canvas;
        const position = event => {
            const rect = canvas.getBoundingClientRect();
            return [
                (event.clientX - rect.left) * canvas.width / Math.max(1, rect.width),
                (event.clientY - rect.top) * canvas.height / Math.max(1, rect.height)
            ];
        };
        let pointerDown = false;
        canvas.addEventListener('pointerdown', event => {
            if (!this.runtime) return;
            pointerDown = true;
            canvas.setPointerCapture(event.pointerId);
            const [x, y] = position(event);
            this.runtime.input.mouseCanvas(x, y, true, canvas.width, canvas.height);
            event.preventDefault();
        });
        canvas.addEventListener('pointermove', event => {
            if (!this.runtime) return;
            const [x, y] = position(event);
            this.runtime.input.mouseCanvas(x, y, undefined, canvas.width, canvas.height);
        });
        const up = event => {
            if (!this.runtime || !pointerDown) return;
            pointerDown = false;
            const [x, y] = position(event);
            this.runtime.input.mouseCanvas(x, y, false, canvas.width, canvas.height);
        };
        canvas.addEventListener('pointerup', up);
        canvas.addEventListener('pointercancel', up);
        window.addEventListener('keydown', event => {
            if (!this.runtime || event.repeat) return;
            const tag = event.target && event.target.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA') return;
            this.runtime.input.key(event.key, true);
            if (event.key === ' ' || event.key.startsWith('Arrow')) event.preventDefault();
        });
        window.addEventListener('keyup', event => {
            if (!this.runtime) return;
            this.runtime.input.key(event.key, false);
        });
    }
}

export function setupPage () {
    const params = new URLSearchParams(location.search);
    const headless = params.has('headless');
    const root = document.querySelector('#player');
    const player = new Player(root, {headless});

    const $ = selector => root.querySelector(selector);
    const idInput = $('[data-project-id]');
    const fileInput = $('[data-project-file]');
    const interpolation = $('[data-interpolation]');
    const turboButton = $('[data-turbo]');
    const cover = $('.cover'), coverText = $('.cover-text'), bar = $('.cover-bar'), start = $('.cover-start');
    const notice = $('[data-notice]');

    const show = (text, {progress = null, ready = false, failed = false} = {}) => {
        cover.hidden = false;
        cover.classList.toggle('failed', failed);
        coverText.textContent = text;
        bar.hidden = progress === null;
        bar.value = progress ?? 0;
        start.hidden = !ready;
    };

    const open = async (name, load) => {
        document.title = `${name} - BloodWarp`;
        notice.textContent = '';
        show('読み込み中', {progress: 0});
        try {
            const result = await load((done, total) => show(`素材 ${done} / ${total}`, {progress: done / total}));
            interpolation.checked = !!result.info.config.interpolation;
            turboButton.classList.toggle('active', player.runtime.turboMode);
            const notes = [];
            const unsupported = result.info.unsupported || [];
            if (unsupported.length) notes.push(`未対応のブロック: ${unsupported.join(', ')}`);
            if (result.missing.length) notes.push(`読み込めなかった素材: ${result.missing.length}個`);
            notice.textContent = notes.join(' / ');
            console.info('project loaded', result.timing);
            show('', {ready: true});
            start.focus();
            return result;
        } catch (error) {
            if (error.message === SUPERSEDED) return null;
            console.error(error);
            show(`読み込めませんでした。${error.message}`, {failed: true});
            return null;
        }
    };

    const loadId = async () => {
        const id = (idInput.value.match(/\d+/) || [])[0];
        if (!id) return show('作品のIDかURLを入れてください。', {failed: true});
        idInput.value = id;
        history.replaceState(null, '', `?id=${id}`);
        const result = await open(id, progress => player.load(id, progress));
        if (result && result.title) document.title = `${result.title} - BloodWarp`;
    };
    const loadFile = file => {
        idInput.value = '';
        history.replaceState(null, '', location.pathname);
        return open(file.name, progress => player.loadFile(file, progress));
    };

    const flag = async () => {
        const {runtime} = player;
        if (!runtime) return;
        player.started = true;
        player.audio.begin();
        if (player.picturesReady) {
            if (!cover.hidden) show('画像を準備しています');
            await player.picturesReady;
            if (player.runtime !== runtime) return;
        }
        cover.hidden = true;
        runtime.greenFlag();
    };
    $('[data-flag]').addEventListener('click', flag);
    start.addEventListener('click', flag);
    $('[data-stop]').addEventListener('click', () => player.runtime && player.runtime.stopAll());
    turboButton.addEventListener('click', () => {
        if (!player.runtime) return;
        player.runtime.setTurboMode(!player.runtime.turboMode);
        turboButton.classList.toggle('active', player.runtime.turboMode);
    });
    $('[data-fullscreen]').addEventListener('click', () => {
        if (document.fullscreenElement) document.exitFullscreen();
        else player.stageBox.requestFullscreen();
    });
    idInput.addEventListener('keydown', event => { if (event.key === 'Enter') loadId(); });
    $('[data-load]').addEventListener('click', loadId);
    fileInput.addEventListener('change', () => {
        if (fileInput.files && fileInput.files[0]) loadFile(fileInput.files[0]);
        fileInput.value = '';
    });
    root.addEventListener('dragover', event => event.preventDefault());
    root.addEventListener('drop', event => {
        event.preventDefault();
        if (event.dataTransfer.files[0]) loadFile(event.dataTransfer.files[0]);
    });
    interpolation.addEventListener('change', () => {
        if (player.runtime) player.setInterpolation(interpolation.checked);
    });
    $('.ask-submit').addEventListener('click', () => player.submitAsk());
    $('.ask-input').addEventListener('keydown', event => {
        if (event.key === 'Enter') player.submitAsk();
        event.stopPropagation();
    });
    // A script that crashed stops alone, so say so without covering the stage.
    player.onStatus = () => {
        const errors = player.runtime.errors;
        if (errors.length) notice.textContent = `実行中のエラー ${errors.length}件: ${errors[0].split('\n')[0]}`;
    };

    const initialId = params.get('id') || params.get('project') || '';
    if (headless) cover.hidden = true;
    else if (initialId) {
        idInput.value = initialId;
        loadId();
    } else show('作品のIDかURLを入れるか、sb3ファイルをここに置いてください。');

    // tools/ref/run.mjs loads web/index.html without adding a query string, so
    // the reference API is always installed. It switches the player into
    // headless/manual-stepping mode only when its load method is actually used.
    installReferenceAPI(player);
    return player;
}

function installReferenceAPI (player) {
    const ref = {
        errors: [],
        player,
        async load (id, {virtual = false, seed = 1} = {}) {
            player.headless = true;
            player.stopLoop();
            if (virtual) {
                let s = seed, calls = 0; this.reseed = () => { s = seed; };
                Math.random = () => (s = s * 16807 % 2147483647) / 2147483647; this.t = 1e6;
                // The clock stands still inside a pass (engines read it a different number of times) and moves 1 ms per scheduler pass.
                this.tick = () => { this.t += 1; calls = 0; };
                const q = () => ++calls > 100000 ? (this.t += 1 / 128) : this.t;
                performance.now = q;
                Date.now = () => Math.floor(1.7e12 + q());
            }
            const t0 = realNow();
            const result = await player.load(id);
            player.stopLoop();
            this.errors = result.runtime.errors;
            ref.errors = this.errors;
            const timing = result.timing;
            if (virtual) {
                const timer = result.runtime.scheduler.timer;
                const elapsed = timer.timeElapsed.bind(timer);
                timer.timeElapsed = () => { this.tick(); return elapsed(); };
                const {runtime} = result, warpNow = runtime.warpNow.bind(runtime);
                runtime.warpNow = () => { this.tick(); return warpNow(); };
            }
            return {
                fetch_ms: timing.fetch,
                load_ms: realNow() - t0 - timing.fetch,
                fetch: timing.fetch,
                compile: timing.compile,
                instantiate: timing.instantiate,
                assets: timing.assets,
                framerate: result.runtime.config.framerate,
                runtimeOptions: {
                    maxClones: result.runtime.config.maxClones,
                    miscLimits: result.runtime.miscLimits,
                    fencing: result.runtime.fencing
                },
                compilerOptions: {enabled: true, warpTimer: false},
                size: [result.runtime.stageWidth, result.runtime.stageHeight],
                hq: !!result.runtime.config.hq,
                renderer: (result.runtime.renderer.stats && result.runtime.renderer.stats().renderer) || 'bloodwarp'
            };
        },
        flag () { this.reseed?.(); player.runtime.greenFlag(); },
        async step (n, {gpu = false, budget = 20000} = {}) {
            const cpu = [], total = [], start = realNow();
            for (let i = 0; i < n; i++) {
                if (this.t) this.t = Math.floor(this.t / 1000 * 29.7 + 1.0001) * 1000 / 29.7;
                const a = realNow();
                player.runtime.step();
                const b = realNow();
                cpu.push(b - a);
                if (gpu) {
                    if (player.runtime.renderer.finish) player.runtime.renderer.finish();
                    else if (player.runtime.renderer.screenshot) player.runtime.renderer.screenshot();
                    total.push(realNow() - a);
                }
                if (b - start > budget) break;
                await null;
            }
            return {cpu, total, threads: player.runtime.threads.length};
        },
        // One step with interpolation, and pictures at the given moments of it.
        async between (times, {shots = false} = {}) {
            const {runtime} = player, it = player.interpolator ||= new Interpolator(runtime);
            runtime.deferDraw = true;
            if (this.t) this.t = Math.floor(this.t / 1000 * 29.7 + 1.0001) * 1000 / 29.7;
            const start = realNow();
            it.remember();
            runtime.step();
            it.compare();
            const step = realNow() - start, out = [], draws = [];
            for (const time of times) {
                // As between two beats of a screen: the GPU has time to finish and to say so.
                await new Promise(done => setTimeout(done, 0));
                if (shots) runtime.renderer.stale = true; // or there is nothing to photograph
                const a = realNow();
                it.draw(time);
                draws.push(realNow() - a);
                if (shots) out.push(runtime.renderer.screenshot());
                else if (runtime.renderer.finish) runtime.renderer.finish();
            }
            return {step, draws, shots: out};
        },
        key (key, isDown) { player.runtime.input.key(key, isDown); },
        mouse (x, y, isDown) { player.runtime.input.mouseCanvas(x, y, isDown, 480, 360); },
        shot () {
            player.runtime.renderer.stale = true;
            player.runtime.drawFrame();
            return player.runtime.renderer.screenshot();
        },
        state (looks = false) {
            return player.runtime.targets.map(t => ({
                name: t.name,
                clone: !t.isOriginal,
                x: t.x,
                y: t.y,
                ...(looks && {
                    direction: t.direction, size: t.size, costume: t.costumeIndex, visible: t.visible,
                    effects: [0, 1, 2, 3, 4, 5, 6].map(i => t.f64(TargetOffset.effects + (i * 8)))
                }),
                vars: (t.info.variables || []).map(v => [v.name, t.readVariable(v)]),
                lists: (t.info.lists || []).map(v => [v.name, t.listLength(v), ...(looks ? [digest(t.readListItems(v, 0, 2000))] : [])])
            }));
        }
    };
    window.ref = ref;
    window.addEventListener('error', event => ref.errors.push(String(event.error || event.message)));
    window.addEventListener('unhandledrejection', event => ref.errors.push(String(event.reason)));
}

if (typeof document !== 'undefined') {
    try { sessionStorage.removeItem('reloads'); } catch (_) { /* It is only there after a failed load; see boot.js. */ }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setupPage);
    else setupPage();
}

export default Player;
