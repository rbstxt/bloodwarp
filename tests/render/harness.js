import {createRenderer} from '/web/render/index.js';

const WIDTH = 480;
const HEIGHT = 360;
const EFFECT_NAMES = ['color', 'fisheye', 'whirl', 'pixelate', 'mosaic', 'brightness', 'ghost'];
const COSTUMES = [
    {
        gid: 0,
        path: '/corpus/1389090246/assets/91562f82b2c2e6e3ed02646ba16dfcf6.svg',
        dataFormat: 'svg', cx: 240.5, cy: 180.5, res: 1
    },
    {
        gid: 1,
        path: '/corpus/1389090246/assets/7c920e38469b4a0e3ea810084ae56ce7.png',
        dataFormat: 'png', cx: 64, cy: 64, res: 2
    },
    {
        gid: 2,
        path: '/corpus/1369125518/assets/b93f0c2e83288934f275568469cd42d6.svg',
        dataFormat: 'svg', cx: 23.85347264827132, cy: 30.8438907177526, res: 1
    }
];

const CMD = 1024;
const RUNS = 2048;
const LINES = 8192;
const STAMPS = 500000;
const TARGETS = 1500000;

const wait = () => new Promise(resolve => setTimeout(resolve, 0));

const decodeImage = bytes => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([bytes]));
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('image decode failed'));
    image.src = url;
});

const nearestResize = (image, width, height) => {
    const a = document.createElement('canvas');
    a.width = width;
    a.height = image.height;
    let ctx = a.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 0, 0, a.width, a.height);
    const b = document.createElement('canvas');
    b.width = width;
    b.height = height;
    ctx = b.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(a, 0, 0, b.width, b.height);
    b.reusable = false;
    return b;
};

const effectTransformForReference = spec => {
    let direction = spec.direction;
    let sx = spec.size;
    const sy = spec.size;
    if (spec.rotationStyle === 2) direction = 90;
    else if (spec.rotationStyle === 1) {
        direction = 90;
        sx = spec.direction < 0 ? -spec.size : spec.size;
    }
    return {direction, scale: [sx, sy]};
};

const applyDrawable = (renderer, id, skinId, spec) => {
    renderer.updateDrawableSkinId(id, skinId);
    renderer.updateDrawablePosition(id, [spec.x, spec.y]);
    const transformed = effectTransformForReference(spec);
    renderer.updateDrawableDirectionScale(id, transformed.direction, transformed.scale);
    renderer.updateDrawableVisible(id, spec.visible !== false);
    for (let i = 0; i < EFFECT_NAMES.length; i++) {
        renderer.updateDrawableEffect(id, EFFECT_NAMES[i], spec.effects?.[i] || 0);
    }
};

const writeTarget = (f64, i32, ptr, spec) => {
    const fi = ptr >> 3;
    const ii = ptr >> 2;
    f64[fi] = spec.x;
    f64[fi + 1] = spec.y;
    f64[fi + 2] = spec.direction;
    f64[fi + 3] = spec.size;
    for (let i = 0; i < 7; i++) f64[fi + 5 + i] = spec.effects?.[i] || 0;
    i32[ii + 24] = spec.costume;
    i32[ii + 25] = spec.visible === false ? 0 : 1;
    i32[ii + 27] = spec.rotationStyle || 0;
    i32[ii + 28] = spec.spriteIndex || 0;
    i32[ii + 31] = spec.isStage ? 1 : 0;
    i32[ii + 47] = 0;
    i32[ii + 48] = COSTUMES.length;
};

const rgb = i => [
    ((i * 73) % 191 + 40) / 255,
    ((i * 151) % 173 + 50) / 255,
    ((i * 37) % 211 + 25) / 255,
    [1, 0.82, 0.62, 0.42, 0.25][i % 5]
];

const makeLine = i => {
    const x0 = -230 + ((i * 47) % 460);
    const y0 = -170 + ((i * 83) % 340);
    const angle = (i * 2.399963229728653 + 0.17) % (Math.PI * 2);
    const length = 12 + (i % 29) * 3.7;
    const diameter = [1, 2, 3, 4.5, 7, 12][i % 6];
    const x1 = x0 + Math.cos(angle) * length;
    const y1 = y0 + Math.sin(angle) * length;
    return {x0, y0, x1, y1, diameter, color: rgb(i)};
};

const effectSet = i => {
    const out = [0, 0, 0, 0, 0, 0, 0];
    switch (i % 12) {
    case 1: out[0] = 65; break;
    case 2: out[1] = 55; break;
    case 3: out[2] = 80; break;
    case 4: out[3] = 35; break;
    case 5: out[4] = 40; break;
    case 6: out[5] = -55; break;
    case 7: out[6] = 55; break;
    case 8: out[0] = 30; out[5] = 25; out[6] = 25; break;
    case 9: out[1] = 30; out[2] = -30; break;
    case 10: out[3] = 20; out[4] = 30; break;
    }
    return out;
};

const makeStamp = i => ({
    costume: i % 2 ? 2 : 1,
    x: -215 + ((i * 67) % 430),
    y: -165 + ((i * 43) % 330),
    direction: -175 + ((i * 31) % 350),
    size: 42 + (i % 8) * 17,
    rotationStyle: i % 3,
    effects: effectSet(i),
    visible: true
});

const makeScene = ({lines = 40, stamps = 24, interleaved = true} = {}) => {
    const lineOps = Array.from({length: lines}, (_, i) => ({type: 'line', ...makeLine(i)}));
    const stampOps = Array.from({length: stamps}, (_, i) => ({type: 'stamp', ...makeStamp(i)}));
    const ops = [];
    if (interleaved) {
        for (let i = 0; i < Math.max(lines, stamps); i++) {
            if (i < lineOps.length) ops.push(lineOps[i]);
            if (i < stampOps.length) ops.push(stampOps[i]);
        }
    } else ops.push(...lineOps, ...stampOps);
    const sprites = [
        {costume: 1, x: 72.4, y: -28.6, direction: 132, size: 112, rotationStyle: 0, effects: [0, 0, 0, 0, 0, 0, 0], visible: true},
        {costume: 2, x: -90.3, y: 53.2, direction: -72, size: 145, rotationStyle: 0, effects: [30, 0, 0, 0, 0, 0, 35], visible: true},
        {costume: 1, x: -30.8, y: 104.2, direction: -118, size: 80, rotationStyle: 1, effects: [0, 0, 0, 0, 0, 0, 0], visible: true},
        {costume: 2, x: 145.1, y: 91.4, direction: 23, size: 96, rotationStyle: 2, effects: [0, 40, -35, 0, 0, 0, 0], visible: true},
        {costume: 1, x: 10.5, y: -120.8, direction: 90, size: 70, rotationStyle: 0, effects: [0, 0, 0, 25, 20, -20, 0], visible: true}
    ];
    return {ops, sprites};
};

const makeBenchmarkScene = (kind, count) => {
    const source = kind === 'lines' ?
        Array.from({length: count}, (_, i) => ({type: 'line', ...makeLine(i)})) :
        Array.from({length: count}, (_, i) => ({type: 'stamp', ...makeStamp(i)}));
    return {ops: source, sprites: []};
};

const fillCommandBuffer = (memory, ops) => {
    const u32 = new Uint32Array(memory.buffer);
    const i32 = new Int32Array(memory.buffer);
    const f32 = new Float32Array(memory.buffer);
    let lineCount = 0;
    let stampCount = 0;
    let runCount = 0;
    const pushRun = (kind, first, count) => {
        const ri = (RUNS + runCount * 12) >> 2;
        u32[ri] = kind;
        u32[ri + 1] = first;
        u32[ri + 2] = count;
        runCount++;
    };
    let pendingKind = -1;
    let pendingFirst = 0;
    let pendingCount = 0;
    const flushRun = () => {
        if (pendingCount) pushRun(pendingKind, pendingFirst, pendingCount);
        pendingKind = -1;
        pendingCount = 0;
    };
    for (const op of ops) {
        const kind = op.type === 'line' ? 0 : 1;
        const first = kind === 0 ? lineCount : stampCount;
        if (kind !== pendingKind) {
            flushRun();
            pendingKind = kind;
            pendingFirst = first;
        }
        if (kind === 0) {
            const offset = op.diameter === 1 || op.diameter === 3 ? 0.5 : 0;
            const x0 = op.x0 + offset;
            const y0 = op.y0 + offset;
            const x1 = op.x1 + offset;
            const y1 = op.y1 + offset;
            const dx = x1 - x0;
            const dy = y1 - y0;
            const fi = (LINES >> 2) + lineCount * 10;
            const [r, g, b, a] = op.color;
            f32[fi] = r * a;
            f32[fi + 1] = g * a;
            f32[fi + 2] = b * a;
            f32[fi + 3] = a;
            f32[fi + 4] = op.diameter;
            f32[fi + 5] = Math.hypot(dx, dy);
            f32[fi + 6] = x0;
            f32[fi + 7] = -y0;
            f32[fi + 8] = dx;
            f32[fi + 9] = -dy;
            lineCount++;
        } else {
            const fi = (STAMPS >> 2) + stampCount * 16;
            f32[fi] = op.costume;
            f32[fi + 1] = op.x;
            f32[fi + 2] = op.y;
            f32[fi + 3] = op.direction;
            f32[fi + 4] = op.size;
            f32[fi + 5] = op.rotationStyle;
            for (let i = 0; i < 7; i++) f32[fi + 6 + i] = op.effects[i] || 0;
            stampCount++;
        }
        pendingCount++;
    }
    flushRun();
    const ci = CMD >> 2;
    u32[ci] = LINES;
    u32[ci + 1] = lineCount;
    u32[ci + 2] = Math.max(lineCount, 1);
    u32[ci + 3] = STAMPS;
    u32[ci + 4] = stampCount;
    u32[ci + 5] = Math.max(stampCount, 1);
    u32[ci + 6] = RUNS;
    u32[ci + 7] = runCount;
    u32[ci + 8] = Math.max(runCount, 1);
    i32[ci + 9] = 1;
    i32[ci + 10] = -1;
    return {lineCount, stampCount, runCount};
};

const compareCanvases = (a, b) => {
    const ca = document.createElement('canvas');
    ca.width = a.width;
    ca.height = a.height;
    const cb = document.createElement('canvas');
    cb.width = b.width;
    cb.height = b.height;
    const xa = ca.getContext('2d', {willReadFrequently: true});
    const xb = cb.getContext('2d', {willReadFrequently: true});
    xa.drawImage(a, 0, 0);
    xb.drawImage(b, 0, 0);
    const da = xa.getImageData(0, 0, ca.width, ca.height).data;
    const db = xb.getImageData(0, 0, cb.width, cb.height).data;
    let max = 0;
    let sum = 0;
    let different = 0;
    let over2 = 0;
    let worst = null;
    for (let i = 0; i < da.length; i += 4) {
        let px = 0;
        for (let c = 0; c < 4; c++) {
            const d = Math.abs(da[i + c] - db[i + c]);
            max = Math.max(max, d);
            px = Math.max(px, d);
            sum += d;
        }
        if (px) different++;
        if (px > 2) {
            over2++;
            if (!worst || px > worst.diff) {
                worst = {x: (i / 4) % ca.width, y: Math.floor(i / 4 / ca.width), diff: px, a: [...da.slice(i, i + 4)], b: [...db.slice(i, i + 4)]};
            }
        }
    }
    return {
        width: ca.width,
        height: ca.height,
        max,
        mean: sum / da.length,
        different,
        over2,
        worst
    };
};

const loadCostumeBytes = async spec => {
    const response = await fetch(spec.path);
    return new Uint8Array(await response.arrayBuffer());
};

const createReferenceScene = async (costumeData, hq) => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const RenderCtor = window.ref.render.constructor;
    const renderer = new RenderCtor(canvas);
    renderer.setLayerGroupOrdering(['background', 'pen', 'sprite']);
    if (hq) renderer.resize(WIDTH * 2, HEIGHT * 2);
    renderer.setUseHighQualityRender(!!hq);
    const skinIds = new Map();
    for (const spec of costumeData) {
        let skinId;
        if (spec.dataFormat === 'svg') {
            const text = new TextDecoder().decode(spec.bytes);
            skinId = renderer.createSVGSkin(text, [spec.cx, spec.cy]);
        } else {
            let image = await decodeImage(spec.bytes);
            let cx = spec.cx;
            let cy = spec.cy;
            let res = spec.res || 2;
            if (res === 1) {
                image = nearestResize(image, image.width * 2, image.height * 2);
                cx *= 2;
                cy *= 2;
                res = 2;
            }
            skinId = renderer.createBitmapSkin(image, res, [cx / res, cy / res]);
        }
        skinIds.set(spec.gid, skinId);
    }
    for (const spec of costumeData.filter(c => c.dataFormat === 'svg')) {
        const skin = renderer._allSkins[skinIds.get(spec.gid)];
        for (let i = 0; i < 200 && !skin._svgImageLoaded; i++) await wait();
        if (!skin._svgImageLoaded) throw new Error(`reference SVG skin ${spec.gid} did not load`);
    }
    const backdrop = renderer.createDrawable('background');
    const penSkin = renderer.createPenSkin();
    const penDrawable = renderer.createDrawable('pen');
    renderer.updateDrawableSkinId(penDrawable, penSkin);
    renderer.updateDrawableVisible(penDrawable, true);
    const stampDrawable = renderer.createDrawable('sprite');
    renderer.updateDrawableVisible(stampDrawable, false);
    return {renderer, canvas, skinIds, backdrop, penSkin, penDrawable, stampDrawable, sprites: []};
};

const setup = async ({hq = false, costumeData = COSTUMES} = {}) => {
    if (!window.ref.vm) await window.ref.load('1240343042', {virtual: false});
    const loaded = [];
    for (const spec of costumeData) loaded.push({...spec, bytes: await loadCostumeBytes(spec)});
    const reference = await createReferenceScene(loaded, hq);
    const oursCanvas = document.createElement('canvas');
    document.body.appendChild(oursCanvas);
    const ours = createRenderer(oursCanvas, {width: WIDTH, height: HEIGHT, hq});
    if (hq) ours.resize(WIDTH * 2, HEIGHT * 2);
    const metrics = {};
    await Promise.all(loaded.map(async spec => {
        metrics[spec.gid] = await ours.addCostume(spec.gid, spec);
    }));
    for (const costume of ours.costumes.costumes) {
        if (!costume || costume.type !== 'svg') continue;
        for (let i = 0; i < 200 && !costume.imageLoaded; i++) await wait();
        if (!costume.imageLoaded) throw new Error(`bloodwarp SVG costume ${costume.id} did not load`);
    }
    return {reference, ours, oursCanvas, loaded, metrics};
};

const draw = async (scene, context) => {
    const {reference, ours, oursCanvas} = context;
    const r = reference.renderer;
    const backdropSpec = {costume: 0, x: 0, y: 0, direction: 90, size: 100, rotationStyle: 0, effects: [0, 0, 0, 0, 0, 0, 0], visible: true, isStage: true};
    applyDrawable(r, reference.backdrop, reference.skinIds.get(0), backdropSpec);
    const spriteIds = [];
    const targetSpecs = [backdropSpec, ...scene.sprites];
    for (const spec of scene.sprites) {
        const id = r.createDrawable('sprite');
        applyDrawable(r, id, reference.skinIds.get(spec.costume), spec);
        spriteIds.push(id);
    }
    for (const op of scene.ops) {
        if (op.type === 'line') {
            r.penLine(reference.penSkin, {color4f: op.color, diameter: op.diameter}, op.x0, op.y0, op.x1, op.y1);
        } else {
            applyDrawable(r, reference.stampDrawable, reference.skinIds.get(op.costume), op);
            r.penStamp(reference.penSkin, reference.stampDrawable);
        }
    }
    r.dirty = true;
    r.draw();

    const memory = new WebAssembly.Memory({initial: 32});
    const counts = fillCommandBuffer(memory, scene.ops);
    const f64 = new Float64Array(memory.buffer);
    const i32 = new Int32Array(memory.buffer);
    const ptrs = targetSpecs.map((spec, index) => {
        const ptr = TARGETS + index * 256;
        writeTarget(f64, i32, ptr, spec);
        return ptr;
    });
    ours.drawFrame(memory, CMD, ptrs);
    await wait();
    const diff = compareCanvases(reference.canvas, oursCanvas);
    return {
        diff,
        counts,
        stats: ours.stats(),
        referencePixels: reference.canvas.toDataURL('image/png'),
        oursPixels: oursCanvas.toDataURL('image/png')
    };
};

window.renderTestInternals = {setup, draw, makeScene, makeBenchmarkScene, compareCanvases, fillCommandBuffer, writeTarget, TARGETS, CMD};
window.renderTest = {
    async init () {
        if (!window.ref.vm) await window.ref.load('1240343042', {virtual: false});
        return {ok: true, renderer: window.ref.render.gl.getParameter(window.ref.render.gl.VERSION)};
    },
    async runCorrectness ({hq = false} = {}) {
        const context = await setup({hq});
        const result = await draw(makeScene(), context);
        return {...result, metrics: context.metrics};
    },
    async benchmark (kind, count = 10000, {hq = false, frames = 12} = {}) {
        const context = await setup({hq});
        const scene = makeBenchmarkScene(kind, count);
        const first = await draw(scene, context);
        const memory = new WebAssembly.Memory({initial: 32});
        fillCommandBuffer(memory, scene.ops);
        const f64 = new Float64Array(memory.buffer);
        const i32 = new Int32Array(memory.buffer);
        const ptr = TARGETS;
        writeTarget(f64, i32, ptr, {costume: 0, x: 0, y: 0, direction: 90, size: 100, rotationStyle: 0, effects: [0, 0, 0, 0, 0, 0, 0], visible: true, isStage: true});
        const targetPtrs = [ptr];
        const oursTimes = [];
        for (let i = 0; i < frames; i++) {
            const start = performance.now();
            context.ours.drawFrame(memory, CMD, targetPtrs);
            context.oursCanvas.getContext('webgl2').readPixels(0, 0, 1, 1, context.oursCanvas.getContext('webgl2').RGBA, context.oursCanvas.getContext('webgl2').UNSIGNED_BYTE, new Uint8Array(4));
            oursTimes.push(performance.now() - start);
        }
        const r = context.reference.renderer;
        const referenceTimes = [];
        for (let i = 0; i < frames; i++) {
            r.penClear(context.reference.penSkin);
            const start = performance.now();
            for (const op of scene.ops) {
                if (op.type === 'line') r.penLine(context.reference.penSkin, {color4f: op.color, diameter: op.diameter}, op.x0, op.y0, op.x1, op.y1);
                else {
                    applyDrawable(r, context.reference.stampDrawable, context.reference.skinIds.get(op.costume), op);
                    r.penStamp(context.reference.penSkin, context.reference.stampDrawable);
                }
            }
            r.dirty = true;
            r.draw();
            r.gl.readPixels(0, 0, 1, 1, r.gl.RGBA, r.gl.UNSIGNED_BYTE, new Uint8Array(4));
            referenceTimes.push(performance.now() - start);
        }
        const med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
        return {
            kind,
            count,
            hq,
            frames,
            diff: first.diff,
            stats: context.ours.stats(),
            oursTimes,
            referenceTimes,
            oursMedian: med(oursTimes),
            referenceMedian: med(referenceTimes),
            speedup: med(referenceTimes) / med(oursTimes)
        };
    }
};
