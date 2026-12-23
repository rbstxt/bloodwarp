// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this file,
// You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Ported from TurboWarp/scratch-vm src/engine/sequencer.js and the thread
// lifecycle parts of src/engine/runtime.js. The executable representation is
// different (a compiled wasm entry point and one immutable frame per thread),
// but ordering, restarting, yielding, work-time, redraw, clone and stop rules
// intentionally follow those files.

export const STATUS_RUNNING = 0;
export const STATUS_PROMISE_WAIT = 1;
export const STATUS_YIELD = 2;
export const STATUS_YIELD_TICK = 3;
export const STATUS_DONE = 4;

// Returned when no hat starts; callers only read it.
const NO_THREADS = Object.freeze([]);
const HAT_RESTART = {restartExistingThreads: true};
const HAT_ADD = {restartExistingThreads: false};
const HAT_EDGE = {restartExistingThreads: false, edgeActivated: true};

let nextThreadSerial = 1;

export class CompiledThread {
    constructor (scheduler, script, target, opts = {}) {
        this.scheduler = scheduler;
        this.script = script;
        this.topBlock = script.id ?? script.index;
        this.func = script.func;
        this.frameSize = script.frame;
        this.target = target;
        this.stackClick = !!opts.stackClick;
        this.updateMonitor = !!opts.updateMonitor;
        this.status = STATUS_RUNNING;
        this.isKilled = false;
        this.executing = false;
        this.cleanedUp = false;
        this.serial = nextThreadSerial++;
        this.id = `${target.id}&${this.topBlock}`;

        const rt = scheduler.runtime.rt;
        this.framePtr = this.frameSize ? rt.rt_alloc(this.frameSize | 0) >>> 0 : 0;
        if (this.framePtr && rt.rt_root_add) rt.rt_root_add(this.framePtr, this.frameSize | 0);
    }

    get alive () {
        return this.status !== STATUS_DONE && !this.isKilled;
    }
}

class StepTimer {
    constructor (runtime) {
        this.runtime = runtime;
        this.startTime = 0;
    }
    start () {
        this.startTime = this.runtime.dateNow();
        this.runtime.values.writeF64(this.runtime.ioPtr + 96, this.startTime);
    }
    timeElapsed () { return this.runtime.dateNow() - this.startTime; }
}

export class Scheduler {
    constructor (runtime) {
        this.abandoned = [];
        this.runtime = runtime;
        this.timer = new StepTimer(runtime);
        this.activeThread = null;
        this.idle = 0; // threads of this pass that are only waiting
        this.unclocked = 0; // passes after which spin did not look at the clock
    }

    static get WARP_TIME () { return 500; }

    /** False where the time is made up, for comparing. */
    get inRealTime () { return this.timer.timeElapsed === StepTimer.prototype.timeElapsed; }

    threadDone (thread) {
        return thread.status === STATUS_DONE || thread.isKilled;
    }

    cleanupThread (thread) {
        if (!thread || thread.cleanedUp || thread.executing) return;
        thread.cleanedUp = true;
        const rt = this.runtime.rt;
        const values = this.runtime.values;
        values.refresh();
        if (!thread.framePtr) return;
        // Children are linked at +4. Generated code zeroes links it has already
        // released; external stops can still have a live chain. Every frame in
        // the chain can be a GC root, so unroot it before freeing it.
        let ptr = thread.framePtr >>> 0;
        let guard = 1024;
        while (ptr && guard-- > 0) {
            const child = values.dv.getInt32(ptr + 4, true) >>> 0;
            if (rt.rt_root_remove) rt.rt_root_remove(ptr);
            rt.rt_free(ptr);
            ptr = child;
        }
        thread.framePtr = 0;
    }

    retireThread (thread) {
        if (!thread) return;
        thread.status = STATUS_DONE;
        if (!thread.executing) this.cleanupThread(thread);
    }

    // Threads dropped by "stop all". Their memory can go only after the pass that may still run them.
    abandon (threads) {
        for (const thread of threads) this.abandoned.push(thread);
        if (!this.activeThread) this.sweep();
    }

    sweep () {
        for (const thread of this.abandoned.splice(0)) this.cleanupThread(thread);
    }

    _stopThread (thread) {
        thread.isKilled = true;
        this.runtime.values.writeI32(this.runtime.cmdPtr + 48, 1);
        this.retireThread(thread);
    }

    _pushThread (script, target, opts = {}) {
        const thread = new CompiledThread(this, script, target, opts);
        this.runtime.threads.push(thread);
        this.runtime.values.writeI32(this.runtime.cmdPtr + 48, 1);
        if (!thread.stackClick && !thread.updateMonitor) this.runtime.threadMap.set(thread.id, thread);
        return thread;
    }

    _restartThread (thread) {
        const replacement = new CompiledThread(this, thread.script, thread.target, {
            stackClick: thread.stackClick,
            updateMonitor: thread.updateMonitor
        });
        replacement.serial = thread.serial;
        replacement.id = thread.id;
        if (!replacement.stackClick && !replacement.updateMonitor) this.runtime.threadMap.set(replacement.id, replacement);
        const index = this.runtime.threads.indexOf(thread);
        this._stopThread(thread);
        if (index !== -1) {
            this.runtime.threads[index] = replacement;
            return replacement;
        }
        // This odd fallback is deliberate runtime.js behaviour.
        this.runtime.threads.push(thread);
        this.runtime.values.writeI32(this.runtime.cmdPtr + 48, 1);
        return thread;
    }

    isActiveThread (thread) {
        return thread.alive && this.runtime.threads.indexOf(thread) !== -1;
    }

    isWaitingThread (thread) {
        return thread.status === STATUS_PROMISE_WAIT || thread.status === STATUS_YIELD_TICK || !this.isActiveThread(thread);
    }

    // startHats, including the target order and restart rules of runtime.js.
    // Hat names are the compact names in the compiler's info JSON.
    startHats (requestedHat, argument = null, optTarget = null) {
        const runtime = this.runtime;
        const hatMeta = Scheduler.hatMeta(requestedHat);
        if (!hatMeta) return NO_THREADS;
        const sprites = runtime.scriptsByHat.get(argument === null ? requestedHat : runtime.hatKey(requestedHat, argument));
        if (!sprites) return NO_THREADS;
        const newThreads = [];
        const startingThreadListLength = runtime.threads.length;
        const targets = optTarget ? [optTarget] : runtime.executableTargets;

        for (let ti = targets.length - 1; ti >= 0; ti--) {
            const target = targets[ti];
            if (!target || target.disposed) continue;
            const scripts = sprites.get(target.infoIndex);
            if (!scripts) continue;
            for (let si = 0; si < scripts.length; si++) {
                const script = scripts[si];

                if (hatMeta.restartExistingThreads) {
                    const existing = runtime.threadMap.get(`${target.id}&${script.index}`);
                    if (existing) {
                        newThreads.push(this._restartThread(existing));
                        continue;
                    }
                } else {
                    let alreadyRunning = false;
                    for (let j = 0; j < startingThreadListLength; j++) {
                        const other = runtime.threads[j];
                        if (other && other.target === target && other.script === script && !other.stackClick && other.status !== STATUS_DONE) {
                            alreadyRunning = true;
                            break;
                        }
                    }
                    if (alreadyRunning) continue;
                }
                newThreads.push(this._pushThread(script, target));
            }
        }

        // Scratch evaluates edge-triggered hat predicates immediately after the
        // hats have been collected, before the ordinary sequencer pass. In the
        // compiled representation HAT_EDGE owns the previous-value state: when
        // the edge is inactive it retires here; when it fires it yields once and
        // the body is then run by the normal pass.
        if (hatMeta.edgeActivated) {
            for (const thread of newThreads) this.stepThread(thread);
        }
        return newThreads;
    }

    static hatMeta (hat) {
        switch (hat) {
        case 'flag': return HAT_RESTART;
        case 'key': return HAT_ADD;
        case 'broadcast': return HAT_RESTART;
        case 'clone': return HAT_ADD;
        case 'click': return HAT_RESTART;
        case 'backdrop': return HAT_RESTART;
        case 'greater': return HAT_EDGE;
        case 'touching': return HAT_EDGE;
        default: return null;
        }
    }

    stepThread (thread, until = 0) {
        if (!thread.alive || !thread.target || thread.target.disposed) {
            this.retireThread(thread);
            return;
        }
        thread.executing = true;
        let result = 0;
        try {
            const {projectExports, threads, cmdPtr, values} = this.runtime;
            if (until && threads.length === 1) {
                // Passes with nothing else to do between them need not come back here.
                values.writeI32(cmdPtr + 48, 0);
                result = projectExports.spin(thread.func | 0, thread.target.ptr | 0, thread.framePtr | 0, cmdPtr | 0, until) | 0;
                this.unclocked += values.readI32(cmdPtr + 52);
            } else result = projectExports.run(thread.func | 0, thread.target.ptr | 0, thread.framePtr | 0) | 0;
            // 3: it stopped where it had stopped before, and changed nothing on the way there.
            if (result === 3) this.idle++;
        } catch (error) {
            this.runtime.errors.push(`${thread.target.name}: ${error && error.stack || error}`);
            result = 0;
        } finally {
            thread.executing = false;
        }

        if (thread.status !== STATUS_DONE && !thread.isKilled) {
            if (result === 0) {
                thread.status = STATUS_DONE;
            } else if (result === 2) {
                thread.status = STATUS_YIELD_TICK;
            } else {
                // A wasm yield is a suspension, not STATUS_YIELD_TICK: the thread
                // remains runnable and may continue in a later inner sequencer pass.
                thread.status = STATUS_RUNNING;
            }
        }
        if (thread.status === STATUS_DONE) this.cleanupThread(thread);
    }

    stepThreads () {
        const runtime = this.runtime;
        const WORK_TIME = 0.75 * runtime.currentStepTime;
        runtime.updateCurrentMSecs();
        this.timer.start();
        // Measurements that count the passes replace timeElapsed.
        const until = this.inRealTime && !runtime.turboMode ? this.timer.startTime + WORK_TIME : 0;
        let numActiveThreads = Infinity;
        let ranFirstTick = false;
        let doneThreads = null;

        while (runtime.threads.length > 0 &&
               numActiveThreads > 0 &&
               this.timer.timeElapsed() < WORK_TIME &&
               (runtime.turboMode || !runtime.redrawRequested)) {
            numActiveThreads = this.idle = 0;
            let stoppedThread = false;
            const threads = runtime.threads;
            for (let i = 0; i < threads.length; i++) {
                const activeThread = this.activeThread = threads[i];
                if (!activeThread) continue;
                if (this.threadDone(activeThread)) {
                    stoppedThread = true;
                    continue;
                }
                if (activeThread.status === STATUS_YIELD_TICK && !ranFirstTick) {
                    activeThread.status = STATUS_RUNNING;
                }
                if (activeThread.status === STATUS_RUNNING || activeThread.status === STATUS_YIELD) {
                    this.stepThread(activeThread, until);
                }
                if (activeThread.status === STATUS_RUNNING) numActiveThreads++;
                if (this.threadDone(activeThread)) stoppedThread = true;
            }
            ranFirstTick = true;
            this.activeThread = null;
            runtime.syncVisualRedraw();

            if (stoppedThread) {
                let nextActiveThread = 0;
                for (let i = 0; i < runtime.threads.length; i++) {
                    const thread = runtime.threads[i];
                    if (!this.threadDone(thread)) {
                        runtime.threads[nextActiveThread] = thread;
                        nextActiveThread++;
                    } else {
                        runtime.threadMap.delete(thread.id);
                        this.cleanupThread(thread);
                        (doneThreads || (doneThreads = [])).push(thread);
                    }
                }
                runtime.threads.length = nextActiveThread;
            } else if (numActiveThreads === this.idle) {
                // Neither the time, the input nor any variable is different in the next pass, so it would
                // go the same way. scratch-vm repeats it until the time for this frame has run out.
                break;
            }
        }

        this.activeThread = null;
        this.sweep();
        return doneThreads || NO_THREADS;
    }
}

export default Scheduler;
