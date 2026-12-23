// Small ZIP reader sufficient for .sb3 files: central directory, stored entries,
// and deflate entries through the platform DecompressionStream.

export async function readZipEntries (buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
        if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file');
    const count = dv.getUint16(eocd + 10, true);
    let pos = dv.getUint32(eocd + 16, true);
    const entries = new Map();
    const decoder = new TextDecoder();
    for (let n = 0; n < count; n++) {
        if (dv.getUint32(pos, true) !== 0x02014b50) throw new Error('bad zip central directory');
        const method = dv.getUint16(pos + 10, true);
        const compressedSize = dv.getUint32(pos + 20, true);
        const nameLength = dv.getUint16(pos + 28, true);
        const extraLength = dv.getUint16(pos + 30, true);
        const commentLength = dv.getUint16(pos + 32, true);
        const localOffset = dv.getUint32(pos + 42, true);
        const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
        entries.set(name, {method, compressedSize, localOffset});
        pos += 46 + nameLength + extraLength + commentLength;
    }
    const read = async name => {
        const entry = entries.get(name);
        if (!entry) return null;
        const lp = entry.localOffset;
        if (dv.getUint32(lp, true) !== 0x04034b50) throw new Error('bad zip local header');
        const nameLength = dv.getUint16(lp + 26, true);
        const extraLength = dv.getUint16(lp + 28, true);
        const start = lp + 30 + nameLength + extraLength;
        const compressed = bytes.slice(start, start + entry.compressedSize);
        if (entry.method === 0) return compressed;
        if (entry.method !== 8) throw new Error(`unsupported zip compression ${entry.method}`);
        if (typeof DecompressionStream === 'undefined') throw new Error('deflate zip entries need DecompressionStream');
        const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    };
    return {entries, read};
}

export async function readSB3 (file) {
    const zip = await readZipEntries(await file.arrayBuffer());
    const projectBytes = await zip.read('project.json');
    if (!projectBytes) throw new Error('sb3 has no project.json');
    const assets = new Map();
    for (const name of zip.entries.keys()) {
        if (name === 'project.json' || name.endsWith('/')) continue;
        assets.set(name, async () => zip.read(name));
    }
    return {projectBytes, assets};
}

export default readZipEntries;
