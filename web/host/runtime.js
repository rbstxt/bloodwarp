import Values from './values.js';
import HostTarget, {TargetOffset} from './targets.js';
import Scheduler from './scheduler.js';
import Input from './input.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class HostRuntime {
    constructor ({rt, projectExports, info, renderer, audio = null, monitors = null, env = {}}) {
        this.rt = rt;
        this.memory = rt.memory;
        this.values = new Values(rt);
        this.projectExports = projectExports;
        this.info = info;
        this.renderer = renderer;
        this.audio = audio;
        this.monitors = monitors;
        this.env = Object.assign({
            now: () => Date.now(),
            random: () => Math.random(),
            username: () => '',
            online: () => typeof navigator !== 'object' || navigator.onLine !== false
        }, env);

        this.config = Object.assign({
            framerate: 30, turbo: false, hq: false, interpolation: false,
            maxClones: 300, fencing: true, miscLimits: true,
            width: 480, height: 360
        }, info.config || {});
        if (this.config.framerate > 250) this.config.framerate = 250;
        if (this.config.framerate < 0) this.config.framerate = 1;
        this.stageWidth = +this.config.width || 480;
        this.stageHeight = +this.config.height || 360;
        this.currentStepTime = this.config.framerate === 0 ? 1000 / 60 : 1000 / this.config.framerate;
        this.turboMode = !!this.config.turbo;
        this.fencing = this.config.fencing !== false;
        this.miscLimits = this.config.miscLimits !== false;
        this.errors = [];
        this.pictureChanged = true;

        this.ioPtr = rt.rt_io() >>> 0;
        this.cmdPtr = rt.rt_cmd() >>> 0;
        this.initializeIO();

        this.targets = [];
        this.executableTargets = [];
        this.targetByPtr = new Map();
        this.threads = [];
        this.threadMap = new Map();
        this.handles = new Map();
        this.nextHandle = 1;
        this.cloneCounter = 0;
        this.pendingMemoryFrees = [];
        this.askQueue = [];
        this.currentAsk = null;
        this.bubbleState = new Map();
        this.costumeMetrics = [];
        this.projectTimerStart = this.dateNow();
        this.currentMSecs = this.projectTimerStart;

        this.edgeAddresses = (info.edges || []).map(addr => addr >>> 0);
        this.scripts = (info.scripts || []).map((script, index) => Object.assign({}, script, {
            index,
            id: script.id ?? index,
            arg: this.decodeHatArgument(script.arg)
        }));
        this.scriptsByTarget = new Map();
        for (const script of this.scripts) {
            if (!this.scriptsByTarget.has(script.target)) this.scriptsByTarget.set(script.target, []);
            this.scriptsByTarget.get(script.target).push(script);
        }

        this.installTargets();
        this.scheduler = new Scheduler(this);
        this.input = new Input(this);
    }

    initializeIO () {
        const io = this.ioPtr;
        this.values.refresh();
        this.values.u8.fill(0, io, io + 512);
        this.values.writeF64(io + 32, this.stageWidth);
        this.values.writeF64(io + 40, this.stageHeight);
        this.values.writeI32(io + 48, this.fencing ? 1 : 0);
        this.values.writeI32(io + 52, this.miscLimits ? 1 : 0);
        this.values.writeI32(io + 56, this.config.hq ? 1 : 0);
        this.values.writeI32(io + 60, this.turboMode ? 1 : 0);
        this.values.writeValueBits(io + 64, this.values.allocateString(this.env.username() || ''));
        this.values.writeValueBits(io + 72, this.values.allocateString(''));
    }

    installTargets () {
        const entries = (this.info.targets || []).map((targetInfo, infoIndex) => {
            const target = new HostTarget(this, targetInfo, targetInfo.ptr >>> 0, true);
            target.infoIndex = infoIndex;
            target.layerOrder = +targetInfo.layerOrder || 0;
            return target;
        });
        for (const target of entries) {
            this.targets.push(target);
            this.executableTargets.push(target);
            this.targetByPtr.set(target.ptr, target);
        }
        this.executableTargets.sort((a, b) => (b.isStage - a.isStage) || (a.layerOrder - b.layerOrder));
    }

    registerCostumeMetrics (count) {
        const ptr = this.rt.rt_metrics(count) >>> 0;
        this.costumeMetrics = new Array(count);
        for (let i = 0; i < count; i++) {
            this.costumeMetrics[i] = {
                width: this.values.readF64(ptr + i * 32),
                height: this.values.readF64(ptr + i * 32 + 8),
                centerX: this.values.readF64(ptr + i * 32 + 16),
                centerY: this.values.readF64(ptr + i * 32 + 24)
            };
        }
    }

    readCostumeMetrics () {
        // Metrics are filled asynchronously by the loader. Refresh the JS mirror once
        // costumes have all arrived instead of reading memory in every collision query.
        let count = 0;
        for (const target of this.info.targets || []) count += (target.costumes || []).length;
        this.registerCostumeMetrics(count);
    }

    dateNow () { return this.env.now(); }
    // Asked by scripts that run without screen refresh, to give up after half a second.
    warpNow () { return this.dateNow(); }
    random () { return this.env.random(); }
    updateCurrentMSecs () {
        this.currentMSecs = this.dateNow();
        this.values.writeF64(this.ioPtr + 88, this.currentMSecs);
        // Scratch's clock uses currentMSecs, which is constant during one
        // sequencer step. Keep the wasm-visible project timer on that clock.
        this.values.writeF64(this.ioPtr + 24, Math.max(0, (this.currentMSecs - this.projectTimerStart) / 1000));
    }

    get redrawRequested () {
        return this.values.readI32(this.ioPtr + 20) !== 0;
    }
    set redrawRequested (value) {
        if (value) this.pictureChanged = true;
        this.values.writeI32(this.ioPtr + 20, value ? 1 : 0);
    }
    requestRedraw () { this.redrawRequested = true; }

    updateFrameIO () {
        this.values.writeI32(this.ioPtr + 48, this.fencing ? 1 : 0);
        this.values.writeI32(this.ioPtr + 52, this.miscLimits ? 1 : 0);
        this.values.writeI32(ioOr0(this) + 60, this.turboMode ? 1 : 0);
    }

    resetProjectTimer () {
        this.projectTimerStart = this.currentMSecs;
        this.values.writeF64(this.ioPtr + 24, 0);
    }

    clonesAvailable () { return this.cloneCounter < (+this.config.maxClones || 0); }
    changeCloneCounter (delta) { this.cloneCounter = Math.max(0, this.cloneCounter + delta); }

    addTarget (target) {
        this.targets.push(target);
        this.executableTargets.push(target);
        this._pointers = null;
        this.targetByPtr.set(target.ptr, target);
        target.infoIndex = target.info.spriteIndex ?? target.infoIndex ?? (target.info.spriteIndex || 0);
    }

    getTargetForStage () {
        for (const target of this.targets) if (target.isStage) return target;
        return this.targets[0] || null;
    }

    getSpriteTargetByName (name) {
        name = String(name);
        for (const target of this.targets) {
            if (!target.isStage && target.name === name) return target;
        }
        return null;
    }

    targetFromPtr (ptr) {
        return this.targetByPtr.get(ptr >>> 0) || null;
    }

    targetPointersBackToFront () {
        // Shared until the layer order changes; callers must not modify it.
        if (this._pointers) return this._pointers;
        const out = [];
        for (const t of this.executableTargets) if (!t.disposed) out.push(t.ptr);
        return (this._pointers = out);
    }

    targetPointersFrontToBack () {
        return this.targetPointersBackToFront().slice().reverse();
    }

    removeExecutable (target) {
        const index = this.executableTargets.indexOf(target);
        if (index !== -1) this.executableTargets.splice(index, 1);
        this._pointers = null;
    }

    moveExecutable (target, delta) {
        const oldIndex = this.executableTargets.indexOf(target);
        if (oldIndex === -1) return -1;
        this.executableTargets.splice(oldIndex, 1);
        this._pointers = null;
        let newIndex = oldIndex + delta;
        if (newIndex > this.executableTargets.length) newIndex = this.executableTargets.length;
        if (newIndex <= 0) {
            newIndex = this.executableTargets.length > 0 && this.executableTargets[0].isStage ? 1 : 0;
        }
        this.executableTargets.splice(newIndex, 0, target);
        return newIndex;
    }

    setExecutablePosition (target, position) {
        const oldIndex = this.executableTargets.indexOf(target);
        if (oldIndex === -1) return -1;
        return this.moveExecutable(target, position - oldIndex);
    }

    placeBehindOther (target, other) {
        const position = this.executableTargets.indexOf(other);
        this.setExecutablePosition(target, position);
    }

    layer (target, mode, amount) {
        if (!target || target.isStage) return;
        if (mode === 0) this.setExecutablePosition(target, Infinity);
        else if (mode === 1) this.setExecutablePosition(target, -Infinity);
        else this.moveExecutable(target, amount);
        this.requestRedraw();
    }

    startHats (hat, fields = null, target = null) {
        return this.scheduler ? this.scheduler.startHats(hat, fields, target) : [];
    }

    stopForTarget (target, exception = null) {
        for (const thread of this.threads) {
            if (thread !== exception && thread.target === target) this.scheduler._stopThread(thread);
        }
        this.clearTargetQuestions(target);
        if (this.audio) this.audio.stopTarget(target);
    }

    disposeTarget (target, exception = null) {
        if (!target || target.disposed || target.isOriginal) return;
        target.disposed = true;
        this._pointers = null;
        this.stopForTarget(target, exception);
        if (this.renderer && this.renderer.setBubble) this.renderer.setBubble(target.ptr, null, false);
        this.removeExecutable(target);
        this.targets = this.targets.filter(other => other !== target);
        this.targetByPtr.delete(target.ptr);
        const siblings = target.original.clones;
        const index = siblings.indexOf(target);
        if (index !== -1) siblings.splice(index, 1);
        this.changeCloneCounter(-1);
        this.pendingMemoryFrees.push(target);
        if (this.monitors && this.monitors.targetDisposed) this.monitors.targetDisposed(target);
        this.requestRedraw();
    }

    flushPendingMemoryFrees () {
        // Target structs are tiny and a script can still be unwinding after
        // delete_this_clone, so defer the actual rt_free until frame end.
        for (const target of this.pendingMemoryFrees.splice(0)) target.disposeCloneMemory();
    }

    greenFlag () {
        this.stopAll();
        this.updateCurrentMSecs();
        this.resetProjectTimer();
        for (const addr of this.edgeAddresses) this.values.writeF64(addr, 0);
        for (const target of this.targets) {
            target.clearEdgeActivatedValues();
            if (this.rt.rt_effects_clear) this.rt.rt_effects_clear(target.ptr);
            if (this.renderer && this.renderer.setBubble) this.renderer.setBubble(target.ptr, null, false);
        }
        this.clearAsk();
        this.resetAnswer();
        this.startHats('flag');
    }

    stopAll () {
        if (this.audio) this.audio.stopAll();
        this.clearAsk();
        const survivors = [];
        for (const target of [...this.targets]) {
            if (!target.isOriginal) this.disposeTarget(target);
            else {
                survivors.push(target);
                target.soundEffects.pitch = 0;
                target.soundEffects.pan = 0;
                if (this.audio) this.audio.updateTarget(target);
                if (this.rt.rt_effects_clear) this.rt.rt_effects_clear(target.ptr);
                if (this.renderer && this.renderer.setBubble) this.renderer.setBubble(target.ptr, null, false);
            }
        }
        this.targets = survivors;
        this.executableTargets = this.executableTargets.filter(target => target.isOriginal && !target.disposed);
        this._pointers = null;
        // As in scratch-vm, only the script that asked stops at once: the others in the same pass
        // still get their turn, and nothing runs them again.
        const active = this.scheduler && this.scheduler.activeThread;
        if (active) this.scheduler._stopThread(active);
        else for (const thread of this.threads) this.scheduler._stopThread(thread);
        this.scheduler.abandon(this.threads);
        this.threads = [];
        this.threadMap.clear();
    }

    decodeHatArgument (arg) {
        if (typeof arg !== 'string') return arg;
        const text = arg.trim();
        if ((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']'))) {
            try { return JSON.parse(text); } catch (_) {}
        }
        return arg;
    }

    edgeNumericArgument (arg) {
        if (arg && typeof arg === 'object') {
            return {
                menu: String(arg.menu ?? arg.WHENGREATERTHANMENU ?? arg.option ?? arg.type ?? 'timer').toLowerCase(),
                value: +(arg.value ?? arg.VALUE ?? arg.threshold ?? 0)
            };
        }
        const text = String(arg ?? '');
        let match = text.match(/^([^>:=|]+)\s*[>:=|]\s*(.+)$/);
        if (match) return {menu: match[1].trim().toLowerCase(), value: +match[2]};
        return {menu: 'timer', value: +text || 0};
    }

    evaluateEdgeHat (target, script) {
        if (script.hat === 'greater') {
            const {menu, value} = this.edgeNumericArgument(script.arg);
            if (menu === 'loudness') return (this.audio ? this.audio.getLoudness() : -1) > value;
            return this.values.readF64(this.ioPtr + 24) > value;
        }
        if (script.hat === 'touching') {
            let object = script.arg;
            if (object && typeof object === 'object') object = object.TOUCHINGOBJECTMENU ?? object.value ?? object.menu;
            return this.touchingObject(target, object);
        }
        return true;
    }

    touchingObject (target, object) {
        if (!target || target.isStage || !this.renderer) return false;
        object = String(object);
        if (object === '_mouse_') {
            if (!this.renderer.touchingPoint) return false;
            return !!this.renderer.touchingPoint(this.memory, target.ptr, this.input.mouseX, this.input.mouseY);
        }
        if (object === '_edge_') {
            if (this.renderer.touchingEdge) return this.renderer.touchingEdge(this.memory, target.ptr);
            const bounds = target.approximateBounds();
            return bounds.left < -this.stageWidth / 2 || bounds.right > this.stageWidth / 2 ||
                bounds.top > this.stageHeight / 2 || bounds.bottom < -this.stageHeight / 2;
        }
        const first = this.getSpriteTargetByName(object);
        if (!first || !this.renderer.touchingTargets) return false;
        const candidates = first.original.clones.filter(clone => !clone.dragging && !clone.disposed).map(clone => clone.ptr);
        return !!this.renderer.touchingTargets(this.memory, target.ptr, candidates);
    }

    // Port of scratch-vm motion _ifOnEdgeBounce and keepInFence, which measure the visible outline.
    bounce (target) {
        const box = this.renderer.touchBounds(this.memory, target.ptr);
        if (!box) return;
        const w = this.stageWidth / 2, h = this.stageHeight / 2;
        const gaps = [w + box.left, h - box.top, w - box.right, h + box.bottom].map(gap => Math.max(0, gap));
        const nearest = Math.min(...gaps);
        if (!(nearest <= 0)) return;
        const radians = (90 - target.direction) * Math.PI / 180;
        let dx = Math.cos(radians), dy = -Math.sin(radians);
        const edge = gaps.indexOf(nearest);
        if (edge === 0) dx = Math.max(0.2, Math.abs(dx));
        else if (edge === 1) dy = Math.max(0.2, Math.abs(dy));
        else if (edge === 2) dx = 0 - Math.max(0.2, Math.abs(dx));
        else dy = 0 - Math.max(0.2, Math.abs(dy));
        this.rt.rt_dir(target.ptr, (Math.atan2(dy, dx) * 180 / Math.PI) + 90);
        const turned = this.renderer.touchBounds(this.memory, target.ptr);
        let moveX = 0, moveY = 0;
        if (turned.left < -w) moveX += -w - turned.left;
        if (turned.right > w) moveX += w - turned.right;
        if (turned.top > h) moveY += h - turned.top;
        if (turned.bottom < -h) moveY += -h - turned.bottom;
        this.rt.rt_goto(target.ptr, target.x + moveX, target.y + moveY);
    }

    flushPenForReadback () {
        this.values.refresh();
        const n = this.values.dv, at = this.cmdPtr;
        if (!n.getInt32(at + 4, true) && !n.getInt32(at + 16, true) &&
            !n.getInt32(at + 28, true) && !n.getInt32(at + 36, true)) return;
        // Emptying the buffer would hide these pen changes from syncVisualRedraw.
        this.requestRedraw();
        if (this.renderer && this.renderer.flushPen) this.renderer.flushPen(this.memory, this.cmdPtr);
        if (this.rt.rt_cmd_reset) this.rt.rt_cmd_reset();
    }


    syncVisualRedraw () {
        // rt.wasm records visual target mutations in Target.dirty and pen mutations
        // in the command buffer. scratch-vm turns those mutations into
        // redrawRequested immediately; mirroring that here is what prevents a
        // non-warp loop from running more than one iteration in a frame.
        const v = this.values;
        v.refresh();
        if (v.readI32(this.cmdPtr + 4) || v.readI32(this.cmdPtr + 16) ||
            v.readI32(this.cmdPtr + 28) || v.readI32(this.cmdPtr + 36)) {
            this.redrawRequested = true;
        }
        for (const target of this.targets) {
            if (target.disposed) continue;
            if (v.readI32(target.ptr + TargetOffset.dirty) && (target.visible || target.isStage)) {
                this.redrawRequested = true;
                break;
            }
        }
    }

    clearTargetDirty () {
        for (const target of this.targets) this.values.writeI32(target.ptr + TargetOffset.dirty, 0);
    }

    // Movies often hold a picture for many frames; drawing it again would only cost GPU time.
    needsDraw () {
        this.syncVisualRedraw();
        if (this.pictureChanged || !this.renderer || this.renderer.stale !== false) return true;
        for (const target of this.targets) if (this.values.readI32(target.ptr + TargetOffset.dirty)) return true;
        return false;
    }

    drawFrame () {
        if (!this.renderer) return;
        const targets = this.targetPointersBackToFront();
        const missing = this.renderer.missingImages && this.renderer.missingImages(this.memory, this.cmdPtr, targets);
        if (missing) {
            // The frame stays as it is, pen commands and all, until its pictures are there.
            this.held = missing.then(() => {
                this.held = null;
                if (!this.disposed) this.drawFrame();
            });
            return;
        }
        this.pictureChanged = false;
        // With interpolation the picture is drawn between steps; only the pen has to keep up here.
        if (this.deferDraw) this.renderer.flushPen(this.memory, this.cmdPtr);
        else if (this.renderer.drawFrame) this.renderer.drawFrame(this.memory, this.cmdPtr, targets);
        if (this.rt.rt_cmd_reset) this.rt.rt_cmd_reset();
        this.clearTargetDirty();
    }

    _step () {
        // Remove threads killed outside the previous sequencer pass, mirroring runtime._step.
        if (this.threads.some(thread => thread.isKilled)) {
            const kept = [];
            for (const thread of this.threads) {
                if (thread.isKilled) this.scheduler.cleanupThread(thread);
                else kept.push(thread);
            }
            this.threads = kept;
            this.threadMap.clear();
            for (const thread of this.threads) if (!thread.stackClick && !thread.updateMonitor) this.threadMap.set(thread.id, thread);
        }

        this.updateFrameIO();
        // Edge-activated hats are evaluated before every execution pass.
        this.startHats('touching');
        this.startHats('greater');
        this.redrawRequested = false;
        const doneThreads = this.scheduler.stepThreads();
        this.flushPendingMemoryFrees();
        if (this.monitors && this.monitors.update) this.monitors.update();
        if (this.needsDraw()) this.drawFrame();
        if (this.rt.rt_gc_maybe) {
            this.values.refresh();
            this.rt.rt_gc_maybe();
            this.values.refresh();
        }
        return doneThreads;
    }

    step () { return this._step(); }

    setTurboMode (value) {
        this.turboMode = !!value;
        this.values.writeI32(this.ioPtr + 60, this.turboMode ? 1 : 0);
    }

    allocateHandle (data) {
        const id = this.nextHandle++;
        this.handles.set(id, data);
        return id;
    }

    handleBusy (id) {
        // Generated wait_handle returns this value directly as the wasm thread status:
        // 0 finished, 1 runnable work remains, 2 a tick/promise-style wait.
        const handle = this.handles.get(id | 0);
        if (!handle) return 0;
        if (handle.threads) {
            let anyRunning = false;
            for (const thread of handle.threads) {
                if (this.threads.indexOf(thread) !== -1) {
                    anyRunning = true;
                    break;
                }
            }
            if (!anyRunning) {
                this.handles.delete(id | 0);
                return 0;
            }
            return handle.threads.every(thread => this.scheduler.isWaitingThread(thread)) ? 2 : 1;
        }
        if (handle.player) {
            if (handle.player.finished()) {
                this.handles.delete(id | 0);
                return 0;
            }
            if (handle.first) handle.first = false;
            return 2;
        }
        if (handle.ask) {
            if (handle.ask.done) {
                this.handles.delete(id | 0);
                return 0;
            }
            return 2;
        }
        if (Object.prototype.hasOwnProperty.call(handle, 'sleepUntil')) {
            const first = handle.first;
            handle.first = false;
            if (first || this.dateNow() < handle.sleepUntil) return 2;
            this.handles.delete(id | 0);
            return 0;
        }
        return 0;
    }

    clearAsk () {
        for (const ask of this.askQueue) ask.done = true;
        this.askQueue.length = 0;
        if (this.currentAsk) this.currentAsk.done = true;
        this.currentAsk = null;
        if (this.onAsk) this.onAsk(null);
    }

    clearTargetQuestions (target) {
        for (const ask of this.askQueue) {
            if (ask.target === target) ask.done = true;
        }
        this.askQueue = this.askQueue.filter(ask => ask.target !== target);
        if (!this.currentAsk || this.currentAsk.target !== target) return;
        const ask = this.currentAsk;
        ask.done = true;
        this.currentAsk = null;
        if (ask.visible && !target.isStage && this.renderer && this.renderer.setBubble) {
            this.renderer.setBubble(target.ptr, null, false);
        }
        if (this.askQueue.length) this.askNext();
        else if (this.onAsk) this.onAsk(null);
    }

    resetAnswer () {
        this.values.writeValueBits(this.ioPtr + 72, this.values.allocateString(''));
    }

    submitAnswer (text) {
        this.values.writeValueBits(this.ioPtr + 72, this.values.allocateString(String(text)));
        if (this.currentAsk) {
            const ask = this.currentAsk;
            this.currentAsk = null;
            ask.done = true;
            if (ask.visible && !ask.target.isStage && this.renderer && this.renderer.setBubble) {
                this.renderer.setBubble(ask.target.ptr, null, false);
            }
            this.askNext();
        }
    }

    askNext () {
        if (this.currentAsk || this.askQueue.length === 0) return;
        const ask = this.currentAsk = this.askQueue.shift();
        if (ask.visible && !ask.target.isStage) {
            if (this.renderer && this.renderer.setBubble) this.renderer.setBubble(ask.target.ptr, ask.question, false);
            if (this.onAsk) this.onAsk('');
        } else if (this.onAsk) {
            this.onAsk(ask.question);
        }
    }

    enqueueAsk (target, question) {
        const ask = {target, question: String(question), done: false, visible: target.visible};
        this.askQueue.push(ask);
        this.askNext();
        return ask;
    }
}

function ioOr0 (runtime) { return runtime.ioPtr; }

export default HostRuntime;
