// Everything the page fetches. This small file runs first, inside the HTML, so that the chain
// project info -> project -> assets starts before the rest of the program has even arrived.
/* global BW_RT, BW_BWC */
const utf8decode = new TextDecoder();
const latin1 = new TextDecoder('latin1');

// Both copies of this file (in the HTML and in the player) work on the same downloads.
const state = globalThis.bwNet ||= {active: 0, costumes: [], sounds: [], engine: null, projects: new Map()};

// A project may have thousands of assets; browsers refuse that many requests at once.
const MAX_FETCHES = 128;
const ENGINE = typeof BW_RT === 'string' ? [BW_RT, BW_BWC] : ['/dist/rt.wasm', '/dist/bwc.wasm'];

// Sounds wait until no picture does: a project can start without them.
const waitForSlot = queue => {
    if (state.active < MAX_FETCHES && !(queue === state.sounds && state.costumes.length)) {
        state.active++;
        return null;
    }
    return new Promise(resolve => queue.push(resolve));
};
const freeSlot = () => {
    // Hand the slot straight to the next in line.
    const next = state.costumes.shift() || state.sounds.shift();
    if (next) next();
    else state.active--;
};

// Connections sometimes break, or go silent without breaking: ask once more. Only the few requests that
// everything waits for have a time limit, since assets may rightly take long to get their turn.
const PATIENCE = 8000;
async function answerOf (url, options, limit) {
    const control = new AbortController();
    const timer = limit ? setTimeout(() => control.abort(), limit) : 0;
    try {
        return await fetch(url, {...options, signal: control.signal});
    } finally {
        clearTimeout(timer);
    }
}

async function request (url, options, limit = 0) {
    const response = await answerOf(url, options, limit).catch(() => answerOf(url, options, limit * 3));
    if (!response.ok) {
        const reason = (response.headers.get('content-type') || '').startsWith('text/plain') ? await response.text() : '';
        throw new Error(reason || `${url}: HTTP ${response.status}`);
    }
    return response;
}

export async function fetchBytes (url, isSound = false) {
    await waitForSlot(isSound ? state.sounds : state.costumes);
    try {
        const response = await request(url, isSound ? {priority: 'low'} : undefined);
        return new Uint8Array(await response.arrayBuffer());
    } finally {
        freeSlot();
    }
}

const compile = async url => {
    const response = await request(url, undefined, PATIENCE);
    if (WebAssembly.compileStreaming && (response.headers.get('content-type') || '').startsWith('application/wasm')) {
        return WebAssembly.compileStreaming(response);
    }
    return WebAssembly.compile(await response.arrayBuffer());
};

// The compiled runtime and compiler; compiling happens while they download, on other threads.
export function engine () {
    if (!state.engine) {
        state.engine = Promise.all(ENGINE.map(compile));
        state.engine.catch(() => { state.engine = null; });
    }
    return state.engine;
}

// Finds the assets in project data as it arrives. This only decides what to fetch early, so a wrong
// guess costs a request and nothing else.
class AssetScanner {
    constructor (found) {
        this.found = found;
        this.rest = '';
        this.count = 0;
    }
    add (bytes) {
        const text = this.rest + latin1.decode(bytes);
        for (const [object, id] of text.matchAll(/\{[^{}]*"assetId"\s*:\s*"([0-9a-f]{32})"[^{}]*\}/g)) {
            const name = /"md5ext"\s*:\s*"([0-9a-f]{32}\.\w{1,4})"/.exec(object), format = /"dataFormat"\s*:\s*"(\w{1,4})"/.exec(object);
            if ((name || format) && this.count++ < 10000) this.found(name ? name[1] : `${id}.${format[1]}`);
        }
        const open = text.lastIndexOf('{');
        this.rest = open > text.lastIndexOf('}') && text.length - open < 4096 ? text.slice(open) : '';
    }
}

async function readAll (response, scanner) {
    const reader = response.body.getReader(), chunks = [];
    let size = 0;
    for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        // Some projects are stored as a whole sb3 file, which starts with PK.
        if (!size && value[0] === 0x50) scanner = null;
        if (scanner) scanner.add(value);
        chunks.push(value);
        size += value.length;
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
    return bytes;
}

// Scratch says when a project last changed, so one seen before need not be downloaded again.
const KEPT = 8;
const openStore = async () => { try { return await caches.open('projects-1'); } catch (_) { return null; } };
const keep = async (store, key, bytes) => {
    try {
        const id = key.split('?')[0];
        for (const old of await store.keys()) if (new URL(old.url).pathname === id) await store.delete(old);
        await store.put(key, new Response(bytes));
        const all = await store.keys();
        for (const old of all.slice(0, Math.max(0, all.length - KEPT))) await store.delete(old);
    } catch (_) { /* No room, or not allowed: the next visit downloads it again. */ }
};

const makeSource = (load, assetUrl) => {
    const cache = new Map();
    const asset = name => {
        if (!cache.has(name)) {
            const bytes = fetchBytes(assetUrl(name), /\.(wav|mp3)$/.test(name));
            // Whoever needs it sees the error; an early fetch that fails on its own is no problem.
            bytes.catch(() => {});
            cache.set(name, bytes);
        }
        return cache.get(name);
    };
    const project = load(new AssetScanner(asset));
    project.catch(() => {});
    return {project, asset};
};

// Projects saved on this machine, for tests and measurements.
const openSaved = id => makeSource(
    async scanner => ({bytes: await readAll(await request(`/corpus/${encodeURIComponent(id)}/project.json`), scanner)}),
    name => `/corpus/${encodeURIComponent(id)}/assets/${encodeURIComponent(name)}`
);

const openScratch = id => makeSource(
    async scanner => {
        const [answer, store] = await Promise.all([request(`/api/project/${id}`, undefined, PATIENCE), openStore()]);
        const {title, author, token, modified} = JSON.parse(utf8decode.decode(await answer.arrayBuffer()));
        const key = `/project/${id}?${encodeURIComponent(modified)}`, known = store && modified && await store.match(key).catch(() => null);
        const bytes = await readAll(known || await request(`https://projects.scratch.mit.edu/${id}?token=${encodeURIComponent(token)}`, undefined, PATIENCE), scanner);
        if (store && modified && !known && bytes.length < 0x2000000) setTimeout(() => keep(store, key, bytes), 3000);
        return {bytes, title, author};
    },
    name => `https://assets.scratch.mit.edu/internalapi/asset/${encodeURIComponent(name)}/get/`
);

/** Starts downloading a project, or returns the download already started by the HTML. */
export function openSource (id, saved = false) {
    const early = state.projects.get(id);
    state.projects.clear();
    return early || (saved ? openSaved(id) : openScratch(id));
}

/** For the HTML: begins with what the address asks for. */
export function begin () {
    engine().catch(() => {});
    const params = new URLSearchParams(location.search), id = ((params.get('id') || params.get('project') || '').match(/\d+/) || [])[0];
    if (id && !params.has('headless')) state.projects.set(id, openScratch(id));
}
