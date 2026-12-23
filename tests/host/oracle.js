// Oracle harness that drives the pinned scratch-vm sequencer with synthetic
// compiled threads. This intentionally uses the real Runtime/Sequencer/Thread
// classes rather than reimplementing their ordering rules.
import {createRequire} from 'node:module';

const require = createRequire(new URL('../../tools/ref/package.json', import.meta.url));
const Runtime = require('../../tools/ref/vendor/scratch-vm/src/engine/runtime.js');
const Thread = require('../../tools/ref/vendor/scratch-vm/src/engine/thread.js');
const Sprite = require('../../tools/ref/vendor/scratch-vm/src/sprites/sprite.js');
const RenderedTarget = require('../../tools/ref/vendor/scratch-vm/src/sprites/rendered-target.js');

export const ORACLE_HAT_OPCODE = {
    flag: 'event_whenflagclicked',
    key: 'event_whenkeypressed',
    broadcast: 'event_whenbroadcastreceived',
    clone: 'control_start_as_clone',
    click: 'event_whenthisspriteclicked',
    backdrop: 'event_whenbackdropswitchesto',
    greater: 'event_whengreaterthan',
    touching: 'event_whentouchingobject'
};

function fieldFor (script) {
    if (script.hat === 'broadcast') return {BROADCAST_OPTION: {value: script.arg || ''}};
    if (script.hat === 'key') return {KEY_OPTION: {value: script.arg || ''}};
    if (script.hat === 'backdrop') return {BACKDROP: {value: script.arg || ''}};
    return {};
}

function* waitOracleThreads (thread, runtime, threads) {
    while (true) {
        const anyRunning = threads.some(other => runtime.threads.indexOf(other) !== -1);
        if (!anyRunning) return;
        const allWaiting = threads.every(other => runtime.isWaitingThread(other));
        if (allWaiting) thread.status = 3;
        yield;
    }
}

export function* oracleProgram (thread, runtime, script, log) {
    for (const action of script.actions || []) {
        switch (action.op) {
        case 'log':
            log.push(action.text);
            break;
        case 'step':
            log.push(`${thread.target.getName()}:${script.id}`);
            break;
        case 'yield':
            yield;
            break;
        case 'yieldTick':
            thread.status = 3;
            yield;
            break;
        case 'broadcast':
            runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: action.message});
            break;
        case 'broadcastWait':
            yield* waitOracleThreads(thread, runtime, runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: action.message}));
            break;
        case 'stopOthers':
            runtime.stopForTarget(thread.target, thread);
            break;
        case 'stopAll':
            runtime.stopAll();
            runtime.sequencer.retireThread(thread);
            return;
        case 'clone':
            runtime.ext_scratch3_control._createClone(action.name || '_myself_', thread.target);
            break;
        case 'deleteClone':
            if (!thread.target.isOriginal) {
                runtime.disposeTarget(thread.target);
                runtime.stopForTarget(thread.target);
                runtime.sequencer.retireThread(thread);
                return;
            }
            break;
        case 'redraw':
            runtime.requestRedraw();
            break;
        case 'foreverRedraw':
        case 'foreverRedrawWord':
            while (true) {
                log.push(`${thread.target.getName()}:${script.id}`);
                runtime.requestRedraw();
                yield;
            }
            break;
        default:
            throw new Error(`unknown oracle op ${action.op}`);
        }
    }
    runtime.sequencer.retireThread(thread);
}

export function createOracle ({targets, scripts}, log) {
    const runtime = new Runtime();
    runtime.currentStepTime = Infinity;
    const byName = new Map();
    const scriptByBlock = new Map();
    const oldTryCompile = Thread.prototype.tryCompile;

    Thread.prototype.tryCompile = function () {
        this.triedToCompile = true;
        this.isCompiled = true;
        this.procedures = {};
        this.compiledFunction = null;
        const script = scriptByBlock.get(this.topBlock);
        this.executableHat = script && (script.hat === 'greater' || script.hat === 'touching');
        this.generator = oracleProgram(this, runtime, script || {actions: []}, log);
    };

    try {
        for (const spec of targets) {
            const sprite = new Sprite(null, runtime);
            sprite.name = spec.name;
            const target = new RenderedTarget(sprite, runtime);
            sprite.clones.push(target);
            target.isStage = !!spec.stage;
            target.isOriginal = true;
            runtime.addTarget(target);
            byName.set(spec.name, target);
        }
        runtime.executableTargets.sort((a, b) => (targets.find(t => t.name === a.sprite.name)?.layer ?? 0) - (targets.find(t => t.name === b.sprite.name)?.layer ?? 0));

        scripts.forEach((script, index) => {
            script.index = index;
            script.id = script.id || `s${index}`;
            const target = byName.get(script.target);
            const opcode = ORACLE_HAT_OPCODE[script.hat];
            target.blocks.createBlock({
                id: script.id,
                opcode,
                fields: fieldFor(script),
                inputs: {},
                next: null,
                parent: null,
                shadow: false,
                topLevel: true,
                x: 0,
                y: index * 20
            });
            scriptByBlock.set(script.id, script);
        });
    } catch (error) {
        Thread.prototype.tryCompile = oldTryCompile;
        throw error;
    }

    return {
        runtime,
        byName,
        finish () { Thread.prototype.tryCompile = oldTryCompile; },
        greenFlag () { runtime.greenFlag(); },
        step () { runtime._step(); },
        key (key) { runtime.startHats('event_whenkeypressed', {KEY_OPTION: key}); runtime.startHats('event_whenkeypressed', {KEY_OPTION: 'any'}); },
        broadcast (message) { runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: message}); }
    };
}

export default createOracle;
