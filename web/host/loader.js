import HostRuntime from './runtime.js';
import createHostImports from './imports.js';
import HostAudio from './audio.js';
import {readSB3} from './zip.js';

const utf8 = new TextEncoder();
const utf8decode = new TextDecoder();

// Scratch 2 files are JSON too, but list "children" where Scratch 3 lists "targets".
function checkProject (bytes) {
    let project;
    try { project = JSON.parse(utf8decode.decode(bytes)); } catch (_) {
        throw new Error('プロジェクトのデータが壊れているか、Scratch 1.4の形式です。');
    }
    if (!Array.isArray(project.targets)) {
        throw new Error('Scratch 2.0の形式です。Scratch 3.0で保存し直した作品だけ読み込めます。');
    }
    return project;
}

async function instantiateWasm (bytes, imports = {}) {
    if (WebAssembly.instantiateStreaming && bytes instanceof Promise) {
        try { return await WebAssembly.instantiateStreaming(bytes, imports); } catch (_) {}
    }
    bytes = await bytes;
    const result = await WebAssembly.instantiate(bytes, imports);
    return result.instance ? result : {instance: result, module: null};
}

function instanceExports (result) {
    return result.instance ? result.instance.exports : result.exports;
}

function writeBytes (memory, ptr, bytes) {
    new Uint8Array(memory.buffer).set(bytes, ptr);
}

function readBytes (memory, ptr, len) {
    return new Uint8Array(memory.buffer).slice(ptr, ptr + len);
}

function scanAssetNames (value, out = new Set()) {
    if (Array.isArray(value)) {
        for (const item of value) scanAssetNames(item, out);
    } else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
            if (key === 'md5ext' && typeof item === 'string') out.add(item);
            else scanAssetNames(item, out);
        }
    }
    return out;
}

function bwcMemory (bwc) {
    if (!bwc.memory) throw new Error('bwc.wasm does not export memory');
    return bwc.memory;
}

function decodeBwcResult (bwc, res) {
    const memory = bwcMemory(bwc);
    const dv = new DataView(memory.buffer);
    const words = [];
    for (let i = 0; i < 8; i++) words.push(dv.getUint32(res + i * 4, true));
    const [wasmPtr, wasmLen, imagePtr, imageLen, infoPtr, infoLen, errorPtr, errorLen] = words;
    return {
        wasm: readBytes(memory, wasmPtr, wasmLen),
        image: readBytes(memory, imagePtr, imageLen),
        info: utf8decode.decode(readBytes(memory, infoPtr, infoLen)),
        error: utf8decode.decode(readBytes(memory, errorPtr, errorLen))
    };
}

// A project may have thousands of assets; browsers refuse that many requests at once.
const MAX_FETCHES = 48;
let fetching = 0;
const fetchQueue = [];

async function fetchBytes (url) {
    if (fetching >= MAX_FETCHES) await new Promise(resolve => fetchQueue.push(resolve));
    else fetching++;
    try {
        const response = await fetch(url);
        if (!response.ok) {
            const reason = (response.headers.get('content-type') || '').startsWith('text/plain') ? await response.text() : '';
            throw new Error(reason || `${url}: HTTP ${response.status}`);
        }
        return new Uint8Array(await response.arrayBuffer());
    } finally {
        // Hand the slot straight to the next in line.
        if (fetchQueue.length) fetchQueue.shift()();
        else fetching--;
    }
}

const once = get => {
    const cache = new Map();
    return name => {
        if (!cache.has(name)) cache.set(name, get(name));
        return cache.get(name);
    };
};

// Projects saved on this machine, for tests and measurements.
const savedSource = id => ({
    project: async () => ({bytes: await fetchBytes(`/corpus/${encodeURIComponent(id)}/project.json`)}),
    asset: name => fetchBytes(`/corpus/${encodeURIComponent(id)}/assets/${encodeURIComponent(name)}`)
});

const scratchSource = id => ({
    project: async () => {
        const {title, author, token} = JSON.parse(utf8decode.decode(await fetchBytes(`/api/project/${id}`)));
        const bytes = await fetchBytes(`https://projects.scratch.mit.edu/${id}?token=${encodeURIComponent(token)}`);
        return {bytes, title, author};
    },
    asset: name => fetchBytes(`https://assets.scratch.mit.edu/internalapi/asset/${encodeURIComponent(name)}/get/`)
});

function makeAssetFetcherSB3 (assets) {
    const cache = new Map();
    return name => {
        if (!cache.has(name)) {
            const getter = assets.get(name);
            if (!getter) throw new Error(`sb3 asset missing: ${name}`);
            cache.set(name, getter());
        }
        return cache.get(name);
    };
}

export async function compileProject ({projectBytes, rtBytes, bwcBytes, renderer, audio, env, monitors, rtImportsExtra = {}}) {
    const timing = {fetch: 0, compile: 0, instantiate: 0, assets: 0};
    const now = env && env.perfNow ? env.perfNow : () => performance.now();
    let t0 = now();
    const [rtResult, bwcResult] = await Promise.all([
        instantiateWasm(rtBytes),
        instantiateWasm(bwcBytes)
    ]);
    const rt = instanceExports(rtResult);
    const bwc = instanceExports(bwcResult);
    timing.instantiate += now() - t0;

    if (rt.rt_init) rt.rt_init();
    // The state behind "item random of list" (C_RNG in rt.blood); it must not be zero.
    const random = (env && env.random) || Math.random;
    new Uint32Array(rt.memory.buffer).set([(random() * 0x100000000) | 1, random() * 0x100000000], (1024 + 40) >> 2);
    t0 = now();
    const bm = bwcMemory(bwc);
    const inputPtr = bwc.bwc_alloc(projectBytes.length) >>> 0;
    writeBytes(bm, inputPtr, projectBytes);
    const ctx = bwc.bwc_parse(inputPtr, projectBytes.length) >>> 0;
    if (!ctx) throw new Error('bwc_parse failed');
    const staticSize = bwc.bwc_size(ctx) >>> 0;
    const base = rt.rt_alloc(staticSize) >>> 0;
    const res = bwc.bwc_emit(ctx, base) >>> 0;
    const output = decodeBwcResult(bwc, res);
    if (output.error) throw new Error(output.error);
    timing.compile = now() - t0;

    let info;
    try {
        info = JSON.parse(output.info);
    } catch (error) {
        throw new Error(`compiler produced invalid info JSON: ${error.message}`);
    }

    // The static image belongs at the base supplied to bwc_emit.
    rt.memory && writeBytes(rt.memory, base, output.image);

    const runtime = new HostRuntime({
        rt,
        projectExports: {run: () => 0},
        info,
        renderer,
        audio,
        monitors,
        env
    });

    t0 = now();
    const rtImport = {};
    for (const [key, value] of Object.entries(rt)) rtImport[key] = value;
    if (renderer && renderer.touchBounds) rtImport.rt_bounce = ptr => runtime.bounce(runtime.targetFromPtr(ptr));
    Object.assign(rtImport, rtImportsExtra);
    const projectResult = await instantiateWasm(output.wasm, {
        rt: rtImport,
        h: createHostImports(runtime)
    });
    runtime.projectExports = instanceExports(projectResult);
    timing.instantiate += now() - t0;
    return {runtime, info, output, timing, base};
}

export async function loadProjectData ({projectBytes, assetBytes, rtBytes, bwcBytes, renderer, audio, env, monitors, rtImportsExtra, onProgress}) {
    const result = await compileProject({projectBytes, rtBytes, bwcBytes, renderer, audio, env, monitors, rtImportsExtra});
    const {runtime, info, timing} = result;
    const rt = runtime.rt;
    const now = env && env.perfNow ? env.perfNow : () => performance.now();
    const t0 = now();

    if (renderer.reset) renderer.reset(runtime.stageWidth, runtime.stageHeight);
    let costumeCount = 0;
    for (const target of info.targets || []) costumeCount += (target.costumes || []).length;
    const metricsPtr = costumeCount ? rt.rt_metrics(costumeCount) >>> 0 : 0;

    const jobs = [];
    let finished = 0;
    const missing = result.missing = [];
    // A project with a missing file still runs, as it does in Scratch.
    const asset = async name => {
        try { return await assetBytes(name); } catch (error) {
            missing.push(name);
            console.warn(String(error));
            return null;
        }
    };
    const job = promise => jobs.push(promise.then(() => {
        finished++;
        if (onProgress) onProgress(finished, jobs.length);
    }));
    for (const targetInfo of info.targets || []) {
        // The variable block contains both scalar values and list headers. Root the
        // block and each backing list before compiled code can allocate or collect.
        if (targetInfo.vars && targetInfo.varsSize) rt.rt_root_add(targetInfo.vars >>> 0, targetInfo.varsSize >>> 0);
        for (const list of targetInfo.lists || []) rt.rt_list_root(list.addr >>> 0);

        const names = targetInfo.costumes || [];
        if (names.length) {
            const namePtr = rt.rt_alloc(names.length * 8) >>> 0;
            for (let i = 0; i < names.length; i++) {
                runtime.values.writeValueBits(namePtr + i * 8, runtime.values.allocateString(names[i].name || ''));
            }
            // rt.wasm keeps this array in its costume-name registry. Leave the
            // allocation in place and root the words so their strings survive GC.
            rt.rt_costume_names(targetInfo.costumeBase | 0, names.length | 0, namePtr);
            if (rt.rt_root_add) rt.rt_root_add(namePtr, names.length * 8);
        }

        for (let i = 0; i < names.length; i++) {
            const costume = names[i];
            const globalId = (targetInfo.costumeBase | 0) + i;
            job((async () => {
                const bytes = await asset(costume.md5ext);
                const measured = await renderer.addCostume(globalId, {
                    bytes,
                    dataFormat: costume.dataFormat,
                    cx: costume.cx,
                    cy: costume.cy,
                    res: costume.res
                });
                if (metricsPtr) {
                    runtime.values.writeF64(metricsPtr + globalId * 32, +measured.width || 0);
                    runtime.values.writeF64(metricsPtr + globalId * 32 + 8, +measured.height || 0);
                    runtime.values.writeF64(metricsPtr + globalId * 32 + 16, +measured.centerX || 0);
                    runtime.values.writeF64(metricsPtr + globalId * 32 + 24, +measured.centerY || 0);
                }
            })());
        }

        const sounds = targetInfo.sounds || [];
        const targetIndex = (info.targets || []).indexOf(targetInfo);
        for (let i = 0; i < sounds.length; i++) {
            const sound = sounds[i];
            if (audio) job((async () => {
                const bytes = await asset(sound.md5ext);
                if (bytes) await audio.loadSound(`${targetIndex}:${i}`, bytes, sound);
            })());
        }
    }
    await Promise.all(jobs);
    runtime.readCostumeMetrics();
    if (monitors && monitors.install) monitors.install(info.monitors || []);
    timing.assets = now() - t0;
    return result;
}

const engine = options => Promise.all([
    fetchBytes(options.rtUrl || '/dist/rt.wasm'),
    fetchBytes(options.bwcUrl || '/dist/bwc.wasm')
]);

export async function loadProject (id, options = {}) {
    const env = options.env || {};
    const now = env.perfNow || (() => performance.now());
    const t0 = now();
    const source = options.saved ? savedSource(id) : scratchSource(id);
    const [found, [rtBytes, bwcBytes]] = await Promise.all([source.project(), engine(options)]);
    const fetchMs = now() - t0;

    let projectBytes = found.bytes, assetBytes = once(source.asset);
    // Some projects are stored as a whole sb3 file.
    if (projectBytes[0] === 0x50 && projectBytes[1] === 0x4b) {
        const sb3 = await readSB3(new Blob([projectBytes]));
        const inside = makeAssetFetcherSB3(sb3.assets), outside = assetBytes;
        projectBytes = sb3.projectBytes;
        assetBytes = name => (sb3.assets.has(name) ? inside(name) : outside(name));
    }
    const parsed = checkProject(projectBytes);
    // Start independent asset fetches before the compiler has finished.
    for (const name of scanAssetNames({targets: parsed.targets.map(t => [t.costumes, t.sounds])})) assetBytes(name).catch(() => {});

    const result = await loadProjectData(Object.assign({}, options, {projectBytes, rtBytes, bwcBytes, assetBytes}));
    result.timing.fetch = fetchMs;
    result.title = found.title;
    result.author = found.author;
    return result;
}

export async function loadSB3File (file, options = {}) {
    const env = options.env || {};
    const now = env.perfNow || (() => performance.now());
    const t0 = now();
    const [sb3, [rtBytes, bwcBytes]] = await Promise.all([readSB3(file), engine(options)]);
    checkProject(sb3.projectBytes);
    const result = await loadProjectData(Object.assign({}, options, {
        projectBytes: sb3.projectBytes,
        rtBytes,
        bwcBytes,
        assetBytes: makeAssetFetcherSB3(sb3.assets)
    }));
    result.timing.fetch = now() - t0;
    return result;
}

export default loadProject;
