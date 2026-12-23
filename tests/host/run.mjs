import Interpolator from '../../web/host/interpolate.js';
import {clearHoles} from '../../web/render/cover.js';
import assert from 'node:assert/strict';
import {makeRuntime} from './fakes.js';
import {createOracle} from './oracle.js';

function* hostProgram (thread, runtime, script, log) {
    const waitThreads = function* (threads) {
        while (true) {
            const anyRunning = threads.some(other => runtime.threads.indexOf(other) !== -1);
            if (!anyRunning) return;
            const allWaiting = threads.every(other => runtime.scheduler.isWaitingThread(other));
            yield allWaiting ? 'tick' : 'yield';
        }
    };
    for (const action of script.actions || []) {
        switch (action.op) {
        case 'log':
            log.push(action.text);
            break;
        case 'step':
            log.push(`${thread.target.name}:${script.id}`);
            break;
        case 'yield':
            yield 'yield';
            break;
        case 'yieldTick':
            yield 'tick';
            break;
        case 'broadcast':
            runtime.startHats('broadcast', action.message);
            break;
        case 'broadcastWait':
            yield* waitThreads(runtime.startHats('broadcast', action.message));
            break;
        case 'stopOthers':
            runtime.stopForTarget(thread.target, thread);
            break;
        case 'stopAll':
            runtime.stopAll();
            return;
        case 'clone': {
            const source = action.name && action.name !== '_myself_' ? runtime.getSpriteTargetByName(action.name) : thread.target;
            if (source) source.makeClone();
            break;
        }
        case 'deleteClone':
            if (!thread.target.isOriginal) {
                runtime.disposeTarget(thread.target, thread);
                return;
            }
            break;
        case 'redraw':
            runtime.requestRedraw();
            break;
        case 'foreverRedraw':
            while (true) {
                log.push(`${thread.target.name}:${script.id}`);
                runtime.requestRedraw();
                yield 'yield';
            }
            break;
        // The way compiled code asks: straight into memory, past the host.
        case 'foreverRedrawWord':
            while (true) {
                log.push(`${thread.target.name}:${script.id}`);
                new DataView(runtime.values.memory.buffer).setInt32(runtime.ioPtr + 20, 1, true);
                yield 'yield';
            }
            break;
        default:
            throw new Error(`unknown host op ${action.op}`);
        }
    }
}

function behaviorFor (script, log) {
    const generations = new Map();
    return context => {
        let generator = generations.get(context.framePtr);
        if (!generator) {
            generator = hostProgram(context.thread, context.runtime, script, log);
            generations.set(context.framePtr, generator);
        }
        const result = generator.next();
        if (result.done) {
            generations.delete(context.framePtr);
            return 0;
        }
        return result.value === 'tick' ? 2 : 1;
    };
}

function createHost (scenario, log) {
    const names = scenario.targets.map(t => t.name);
    const layers = scenario.targets.map(t => t.layer ?? 0);
    const indexOf = new Map(names.map((name, index) => [name, index]));
    const behaviors = {};
    const scriptSpecs = scenario.scripts.map((script, index) => {
        script.index = index;
        script.id = script.id || `s${index}`;
        behaviors[script.id] = behaviorFor(script, log);
        return {
            target: indexOf.get(script.target),
            hat: script.hat,
            arg: script.arg,
            behavior: script.id
        };
    });
    const harness = makeRuntime({
        scriptSpecs,
        behaviors,
        targetCount: names.length,
        targetNames: names,
        layers,
        env: scenario.env || {}
    });
    return harness;
}

function compareScenario (name, scenario, commands) {
    const oracleLog = [], hostLog = [];
    const oracle = createOracle(scenario, oracleLog);
    const host = createHost(scenario, hostLog);
    try {
        oracle.greenFlag();
        host.runtime.greenFlag();
        for (const command of commands) {
            if (command.key) {
                oracle.key(command.key);
                host.runtime.input.key(command.key === 'space' ? ' ' : command.key, true);
            }
            if (command.broadcast) {
                oracle.broadcast(command.broadcast);
                host.runtime.startHats('broadcast', command.broadcast);
            }
            oracle.step();
            host.runtime.step();
            assert.deepEqual(hostLog, oracleLog, `${name}: divergence after ${JSON.stringify(command)}`);
            assert.equal(host.runtime.threads.length, oracle.runtime.threads.length, `${name}: thread count after ${JSON.stringify(command)}`);
        }
    } finally {
        oracle.finish();
    }
    console.log(`ok - ${name}`);
}

const T = [
    {name: 'Stage', stage: true, layer: 0},
    {name: 'A', layer: 1},
    {name: 'B', layer: 2}
];

compareScenario('green flag target order', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'flag', id: 'a', actions: [{op: 'step'}]},
        {target: 'B', hat: 'flag', id: 'b', actions: [{op: 'step'}]}
    ]
}, [{}]);

compareScenario('yield interleaving within one tick', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'flag', id: 'a', actions: [{op: 'step'}, {op: 'yield'}, {op: 'log', text: 'a-resume'}]},
        {target: 'B', hat: 'flag', id: 'b', actions: [{op: 'step'}]}
    ]
}, [{}]);

compareScenario('broadcast starts a thread during the current pass', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'flag', id: 'send', actions: [{op: 'step'}, {op: 'broadcast', message: 'go'}, {op: 'log', text: 'send-done'}]},
        {target: 'B', hat: 'broadcast', arg: 'go', id: 'recv', actions: [{op: 'step'}]}
    ]
}, [{}]);

compareScenario('broadcast and wait with tick-waiting receiver', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'flag', id: 'send', actions: [{op: 'step'}, {op: 'broadcastWait', message: 'go'}, {op: 'log', text: 'wait-done'}]},
        {target: 'B', hat: 'broadcast', arg: 'go', id: 'recv', actions: [{op: 'step'}, {op: 'yieldTick'}, {op: 'log', text: 'recv-done'}]}
    ]
}, [{}, {}]);

compareScenario('broadcast restarts an existing receiver in place', {
    targets: T,
    scripts: [
        {target: 'B', hat: 'broadcast', arg: 'go', id: 'recv', actions: [{op: 'step'}, {op: 'yield'}, {op: 'log', text: 'recv-end'}]}
    ]
}, [{broadcast: 'go'}, {broadcast: 'go'}, {}]);

compareScenario('key hats do not restart while running', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'key', arg: 'space', id: 'keyed', actions: [{op: 'step'}, {op: 'yield'}, {op: 'log', text: 'key-end'}]}
    ]
}, [{key: 'space'}, {key: 'space'}, {}]);

compareScenario('clone starts clone hats during the current pass', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'flag', id: 'maker', actions: [{op: 'step'}, {op: 'clone'}, {op: 'yield'}, {op: 'log', text: 'maker-end'}]},
        {target: 'A', hat: 'clone', id: 'born', actions: [{op: 'step'}]}
    ]
}, [{}, {}]);

compareScenario('stop other scripts in sprite', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'flag', id: 'killer', actions: [{op: 'step'}, {op: 'stopOthers'}, {op: 'log', text: 'killer-end'}]},
        {target: 'A', hat: 'flag', id: 'victim', actions: [{op: 'step'}, {op: 'yield'}, {op: 'log', text: 'victim-end'}]}
    ]
}, [{}]);

compareScenario('stop all', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'flag', id: 'stopper', actions: [{op: 'step'}, {op: 'stopAll'}]},
        {target: 'B', hat: 'flag', id: 'other', actions: [{op: 'step'}, {op: 'yield'}, {op: 'log', text: 'other-end'}]}
    ]
}, [{}]);

compareScenario('redraw stops the inner sequencer loop', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'flag', id: 'loop', actions: [{op: 'foreverRedraw'}]}
    ]
}, [{}, {}]);

compareScenario('a redraw asked for by compiled code stops it too', {
    targets: T,
    scripts: [
        {target: 'A', hat: 'flag', id: 'loop', actions: [{op: 'foreverRedrawWord'}]}
    ]
}, [{}, {}]);

// Cells near a see-through pixel hide nothing, also where a cell is smaller than a pixel's surroundings.
for (const [w, h] of [[256, 19], [19, 256], [256, 256], [16, 16]]) {
    for (const [x, y] of [[w >> 1, h >> 1], [0, 0], [w - 1, h - 1], [w >> 2, h >> 1]]) {
        const data = new Uint32Array(w * h).fill(0xffffffff), opaque = new Uint8Array(256).fill(1);
        data[(y * w) + x] = 0;
        clearHoles(opaque, data, w, h);
        for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
            const px = x + dx, py = y + dy;
            if (px < 0 || py < 0 || px >= w || py >= h) continue;
            assert.equal(opaque[(Math.floor(py * 16 / h) * 16) + Math.floor(px * 16 / w)], 0, `hole at ${x},${y} of ${w}x${h}`);
        }
    }
}
console.log('ok - holes in costumes');

// Interpolation: pictures on the way, nothing left behind in the project's numbers, no work at rest.
{
    const buffer = new ArrayBuffer(4096), f64 = new Float64Array(buffer), i32 = new Int32Array(buffer);
    const at = offset => (512 + offset) >> 3, seen = [];
    const target = {ptr: 512, isStage: false, approximateBounds: () => ({left: 0, right: 10, bottom: 0, top: 10})};
    const set = (x, y, direction, size, ghost) => [x, y, direction, size].forEach((v, i) => { f64[at(0) + i] = v; }) || (f64[at(40) + 6] = ghost);
    const get = () => [...f64.subarray(at(0), at(0) + 4), f64[at(40) + 6]];
    const renderer = {stale: false, penChanged: false, hq: true, late: false, isBehind () { return this.late; }, drawFrame () { seen.push(get()); }};
    const runtime = {values: {f64, i32, refresh () {}}, targets: [target], renderer, targetPointersBackToFront: () => [512]};
    const it = new Interpolator(runtime), step = (...to) => { it.remember(); set(...to); it.compare(); };
    i32[(512 + 100) >> 2] = 1;
    set(0, 0, 90, 100, 0);
    step(10, 20, 90, 150, 20);
    assert.equal(it.draw(0.5), true);
    assert.deepEqual(seen.pop(), [5, 10, 90, 125, 10]);
    assert.deepEqual(get(), [10, 20, 90, 150, 20]);
    assert.equal(it.draw(1), true);
    assert.deepEqual(seen.pop(), [10, 20, 90, 150, 20]);
    assert.equal(it.draw(1), false, 'arrived');
    step(10, 20, 90, 150, 20);
    assert.equal(it.draw(0.5), false, 'at rest');
    step(200, 20, 90, 150, 20);
    assert.equal(it.draw(0.5), false, 'a jump is drawn by the step that asks for it');
    step(204, 20, 90, 150, 20);
    it.draw(0.5);
    seen.length = 0;
    step(204, 20, 90, 150, 20);
    assert.equal(it.draw(0.1), true, 'the end of a movement that was cut short');
    assert.deepEqual(seen.pop(), [204, 20, 90, 150, 20]);
    step(208, 20, 90, 150, 20);
    f64[at(0)] = -50;
    it.draw(0.5);
    assert.equal(f64[at(0)], -50, 'moved by somebody else between steps');
    step(-46, 20, 90, 150, 20);
    renderer.late = true;
    assert.equal(it.draw(0.5), false, 'the GPU is late');
    renderer.late = false;
    assert.equal(it.draw(1), true);
    console.log('ok - interpolation');
}

console.log('scheduler comparison tests passed');
