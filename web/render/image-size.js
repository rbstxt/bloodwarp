// The size of a PNG or JPEG from its first bytes, without decoding it. Null when it cannot be told
// for certain; the caller then decodes the image to see.
export function imageHeader (bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    try {
        if (view.getUint32(0) === 0x89504e47 && view.getUint32(12) === 0x49484452) {
            for (let at = 8; ;) {
                const length = view.getUint32(at), kind = view.getUint32(at + 4);
                if (kind === 0x65584966) return null; // eXIf may turn the picture
                if (kind === 0x49444154) return [view.getUint32(16), view.getUint32(20)]; // IDAT
                at += length + 12;
            }
        }
        if (view.getUint16(0) === 0xffd8) {
            for (let at = 2; view.getUint8(at) === 0xff;) {
                const kind = view.getUint8(at + 1);
                if (kind === 0xe1) return null; // Exif may turn the picture
                if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) return [view.getUint16(at + 7), view.getUint16(at + 5)];
                at += view.getUint16(at + 2) + 2;
            }
        }
    } catch (_) { /* Cut short. */ }
    return null;
}
