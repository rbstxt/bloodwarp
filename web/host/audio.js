// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this file,
// You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Playback semantics and the IMA ADPCM decoder are ported from
// TurboWarp/scratch-audio (src/SoundBank.js, src/effects/*, ADPCMSoundDecoder.js).

const STEP_TABLE = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
    50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
    253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
    1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
    3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
    12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
];
const INDEX_TABLE = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
let DELTA_TABLE = null;
const deltaTable = () => {
    if (!DELTA_TABLE) {
        DELTA_TABLE = new Array(STEP_TABLE.length * 16);
        let i = 0;
        for (const step of STEP_TABLE) {
            for (let code = 0; code < 16; code++) {
                let delta = 0;
                if (code & 4) delta += step;
                if (code & 2) delta += step >> 1;
                if (code & 1) delta += step >> 2;
                delta += step >> 3;
                DELTA_TABLE[i++] = code & 8 ? -delta : delta;
            }
        }
    }
    return DELTA_TABLE;
};

const wavChunks = bytes => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunks = new Map();
    let pos = 12;
    while (pos + 8 <= bytes.byteLength) {
        const tag = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
        const size = dv.getUint32(pos + 4, true);
        chunks.set(tag, {pos: pos + 8, size, dv});
        pos += 8 + size + (size & 1);
    }
    return chunks;
};

export function decodeADPCMWav (bytes) {
    if (bytes.length < 44 || String.fromCharCode(...bytes.slice(0, 4)) !== 'RIFF') throw new Error('incorrect adpcm wav header');
    const chunks = wavChunks(bytes);
    const fmt = chunks.get('fmt ');
    const data = chunks.get('data');
    if (!fmt || !data) throw new Error('incorrect adpcm wav header');
    const fdv = fmt.dv, fp = fmt.pos;
    const encoding = fdv.getUint16(fp, true);
    const rate = fdv.getUint32(fp + 4, true);
    const samplesPerBlock = fdv.getUint16(fp + 20, true);
    if (encoding !== 2 || !samplesPerBlock) throw new Error('not adpcm wav');
    const blockSize = ((samplesPerBlock - 1) / 2) + 4;
    const compressed = bytes.subarray(data.pos, data.pos + data.size);
    const blockCount = Math.floor(compressed.length / blockSize);
    const lastSize = compressed.length % blockSize;
    const sampleCount = (blockCount * samplesPerBlock) + (lastSize ? Math.max(0, (lastSize - 4) * 2 + 1) : 0);
    const out = new Float32Array(sampleCount);
    const deltas = deltaTable();
    let output = 0;
    for (let block = 0; block < blockCount + (lastSize ? 1 : 0); block++) {
        const base = block * blockSize;
        if (base + 4 > compressed.length) break;
        const avail = Math.min(blockSize, compressed.length - base);
        let sample = compressed[base] | (compressed[base + 1] << 8);
        if (sample & 0x8000) sample -= 0x10000;
        let index = Math.min(88, compressed[base + 2]);
        if (output < out.length) out[output++] = sample / 32768;
        for (let pos = 4; pos < avail && output < out.length; pos++) {
            const byte = compressed[base + pos];
            for (const shift of [0, 4]) {
                if (output >= out.length) break;
                const code = (byte >>> shift) & 15;
                const delta = deltas[index * 16 + code];
                index += INDEX_TABLE[code];
                index = Math.max(0, Math.min(88, index));
                sample = Math.max(-32768, Math.min(32767, sample + delta));
                out[output++] = sample / 32768;
            }
        }
    }
    return {samples: out, rate};
}

export class HostAudio {
    constructor ({headless = false, now = () => Date.now(), AudioContextClass = null, output = null} = {}) {
        this.headless = headless;
        this.now = now;
        this.AudioContextClass = AudioContextClass || (typeof AudioContext !== 'undefined' ? AudioContext : null);
        // `output`, a node of somebody else's context, takes the place of a context of our own.
        this.output = output;
        this.context = output ? output.context : null;
        this.sounds = new Map();
        this.players = new Set();
        this.bySpriteSound = new Map();
        this.begun = headless ? Promise.resolve() : new Promise(resolve => { this.begin = resolve; });
    }

    /** Opening the sound device can stop the page for half a second: called once all else is done. */
    begin () {}

    ensureContext () {
        if (this.headless || !this.AudioContextClass) return null;
        if (!this.context) this.context = new this.AudioContextClass();
        if (this.context.state === 'suspended' && !this.output) this.context.resume().catch(() => {});
        return this.context;
    }

    async decodeBuffer (bytes, meta = {}) {
        await this.begun;
        const ctx = this.ensureContext();

        if (ctx) {
            try {
                // Decoding takes the buffer away, so give it a copy.
                return await ctx.decodeAudioData(bytes.slice().buffer);
            } catch (_) {
                // ADPCM is intentionally not supported by browser decoders.
            }
        }
        if ((meta.dataFormat || '').toLowerCase() === 'wav' || (bytes[0] === 82 && bytes[1] === 73)) {
            try {
                const decoded = decodeADPCMWav(bytes);
                if (ctx) {
                    const buffer = ctx.createBuffer(1, decoded.samples.length, decoded.rate);
                    buffer.getChannelData(0).set(decoded.samples);
                    return buffer;
                }
                return {duration: decoded.samples.length / decoded.rate, headless: true};
            } catch (_) {
                // Ordinary PCM wavs are decoded by Web Audio above. In headless mode
                // the compiler-supplied sample metadata is enough for wait timing.
            }
        }
        if (meta.sampleCount && meta.rate) return {duration: meta.sampleCount / meta.rate, headless: true};
        return {duration: 0, headless: true};
    }

    // `arriving` is a promise of the file. Until it is here and decoded the sound can already be
    // played: it is silent and lasts as long as the project says.
    async expectSound (key, arriving, meta = {}) {
        const sound = {buffer: null, pending: true, duration: meta.sampleCount && meta.rate ? meta.sampleCount / meta.rate : 0, meta};
        this.sounds.set(key, sound);
        try {
            const bytes = await arriving;
            if (bytes) {
                sound.buffer = await this.decodeBuffer(bytes, meta);
                sound.duration = sound.buffer.duration || sound.duration;
            }
        } catch (error) {
            sound.error = error;
        }
        sound.pending = false;
        for (const player of this.players) if (player.sound === sound && !player.source) this.startSource(player);
    }

    loadSound (key, bytes, meta) { return this.expectSound(key, bytes, meta); }

    makePanGraph (ctx) {
        const input = ctx.createGain();
        const left = ctx.createGain();
        const right = ctx.createGain();
        const merger = ctx.createChannelMerger(2);
        input.connect(left);
        input.connect(right);
        left.connect(merger, 0, 0);
        right.connect(merger, 0, 1);
        return {input, output: merger, left, right};
    }

    applyEffects (player) {
        const target = player.target;
        const pitch = target.soundEffects ? target.soundEffects.pitch : 0;
        const pan = target.soundEffects ? target.soundEffects.pan : 0;
        player.rate = Math.pow(2, ((pitch / 10) / 12));
        if (player.source) player.source.playbackRate.value = player.rate;
        if (player.gain) player.gain.gain.value = Math.max(0, Math.min(1, target.volume / 100));
        if (player.panNodes) {
            const p = (Math.max(-100, Math.min(100, pan)) + 100) / 200;
            player.panNodes.left.gain.value = Math.cos(p * Math.PI / 2);
            player.panNodes.right.gain.value = Math.sin(p * Math.PI / 2);
        }
    }

    play (target, spriteIndex, soundIndex) {
        const key = `${spriteIndex}:${soundIndex}`;
        const sound = this.sounds.get(key);
        if (!sound || (!sound.buffer && !sound.pending)) return null;
        const old = this.bySpriteSound.get(key);
        if (old) this.stopPlayer(old);
        const player = {
            target, key, sound,
            done: false,
            endedAt: Infinity,
            source: null, gain: null, panNodes: null,
            rate: 1
        };
        this.applyEffects(player);
        player.startedAt = this.now();
        if (!this.startSource(player)) player.timerEnd = this.now() + (sound.duration * 1000 / Math.max(1e-9, player.rate));
        player.finished = () => player.done || (!player.source && this.now() >= player.timerEnd);
        player.stop = () => this.stopPlayer(player);
        this.players.add(player);
        this.bySpriteSound.set(key, player);
        return player;
    }

    startSource (player) {
        const {buffer} = player.sound, ctx = buffer && !buffer.headless && this.ensureContext();
        if (!ctx) return false;
        const late = Math.max(0, this.now() - player.startedAt) / 1000 * player.rate;
        if (late > 0.02 && late >= buffer.duration) return false;
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        const pan = this.makePanGraph(ctx);
        source.buffer = buffer;
        source.playbackRate.value = player.rate;
        source.connect(gain);
        gain.connect(pan.input);
        pan.output.connect(this.output || ctx.destination);
        player.source = source;
        player.gain = gain;
        player.panNodes = pan;
        this.applyEffects(player);
        source.onended = () => {
            if (!player.stopped) player.done = true;
            player.endedAt = this.now();
        };
        source.start(0, late > 0.02 ? late : 0);
        return true;
    }

    stopPlayer (player) {
        if (!player || player.stopped) return;
        player.stopped = true;
        player.done = true;
        if (player.source) {
            try { player.source.onended = null; player.source.stop(); } catch (_) {}
            try { player.source.disconnect(); } catch (_) {}
        }
        this.players.delete(player);
        if (this.bySpriteSound.get(player.key) === player) this.bySpriteSound.delete(player.key);
    }

    stopTarget (target) {
        for (const player of [...this.players]) {
            if (player.target === target && player.waiting) this.stopPlayer(player);
        }
    }

    stopAll () {
        for (const player of [...this.players]) this.stopPlayer(player);
    }

    dispose () {
        this.stopAll();
        this.sounds.clear();
        if (this.context && !this.output) this.context.close().catch(() => {});
        this.context = null;
    }

    updateTarget (target) {
        for (const player of this.players) if (player.target === target && !player.fixed) this.applyEffects(player);
    }

    clearEffects (target) {
        target.soundEffects.pitch = 0;
        target.soundEffects.pan = 0;
        this.updateTarget(target);
    }

    getLoudness () { return -1; }
}

export default HostAudio;
