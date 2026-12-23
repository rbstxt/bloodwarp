// NaN-boxed Scratch values at the wasm boundary.

export const NUMBER_TAG_LIMIT = 0xFFF9000000000000n;
export const BOOL_TAG = 0xFFF9000000000000n;
export const STRING_TAG = 0xFFFA000000000000n;
export const TAG_MASK = 0xFFFF000000000000n;
export const PAYLOAD_MASK = 0x0000FFFFFFFFFFFFn;
export const MASK64 = 0xFFFFFFFFFFFFFFFFn;

const conv = new ArrayBuffer(8);
const convF64 = new Float64Array(conv);
const convU64 = new BigUint64Array(conv);

export const normalizeBits = value => {
    if (typeof value === 'bigint') return BigInt.asUintN(64, value);
    return BigInt.asUintN(64, BigInt(value));
};

export const numberToBits = value => {
    if (Number.isNaN(value)) return 0x7FF8000000000000n;
    convF64[0] = +value;
    return convU64[0];
};

export const bitsToNumber = bits => {
    convU64[0] = normalizeBits(bits);
    return convF64[0];
};

export const boolToBits = value => BOOL_TAG | (value ? 1n : 0n);
export const stringPointerBits = ptr => STRING_TAG | BigInt(ptr >>> 0);
export const isBoolBits = bits => (normalizeBits(bits) & TAG_MASK) === BOOL_TAG;
export const isStringBits = bits => (normalizeBits(bits) & TAG_MASK) === STRING_TAG;
export const isNumberBits = bits => normalizeBits(bits) < NUMBER_TAG_LIMIT;
export const stringPointer = bits => Number(normalizeBits(bits) & PAYLOAD_MASK) >>> 0;

export class Values {
    constructor (rt) {
        this.rt = rt;
        this.memory = rt.memory;
        this._buffer = null;
        this._views();
    }

    _views () {
        const buffer = this.memory.buffer;
        if (buffer === this._buffer) return;
        this._buffer = buffer;
        this.u8 = new Uint8Array(buffer);
        this.u16 = new Uint16Array(buffer);
        this.u32 = new Uint32Array(buffer);
        this.f64 = new Float64Array(buffer);
        this.i32 = new Int32Array(buffer);
        this.dv = new DataView(buffer);
    }

    refresh () {
        this._views();
    }

    readF64 (ptr) {
        this._views();
        return this.dv.getFloat64(ptr, true);
    }

    writeF64 (ptr, value) {
        this._views();
        this.dv.setFloat64(ptr, value, true);
    }

    readI32 (ptr) {
        this._views();
        return this.dv.getInt32(ptr, true);
    }

    writeI32 (ptr, value) {
        this._views();
        this.dv.setInt32(ptr, value | 0, true);
    }

    readU32 (ptr) {
        this._views();
        return this.dv.getUint32(ptr, true);
    }

    writeU32 (ptr, value) {
        this._views();
        this.dv.setUint32(ptr, value >>> 0, true);
    }

    readValueBits (ptr) {
        this._views();
        return this.dv.getBigUint64(ptr, true);
    }

    writeValueBits (ptr, bits) {
        this._views();
        this.dv.setBigUint64(ptr, normalizeBits(bits), true);
    }

    readString (ptr) {
        this._views();
        ptr >>>= 0;
        if (!ptr) return '';
        const len = this.dv.getUint32(ptr, true);
        // Flag 0x100: the text is in a shared buffer whose address is at +16.
        const start = ((this.dv.getUint32(ptr + 4, true) & 0x100) ? this.dv.getUint32(ptr + 16, true) : ptr + 16) / 2;
        let result = '';
        // String.fromCharCode in moderately sized chunks is much faster than concatenating units.
        for (let i = 0; i < len; i += 8192) {
            const n = Math.min(8192, len - i);
            result += String.fromCharCode.apply(null, this.u16.subarray(start + i, start + i + n));
        }
        return result;
    }

    writeStringData (ptr, text) {
        this._views();
        ptr >>>= 0;
        const len = Math.min(text.length, this.dv.getUint32(ptr, true));
        const start = (ptr + 16) >> 1;
        for (let i = 0; i < len; i++) this.u16[start + i] = text.charCodeAt(i);
    }

    allocateString (text) {
        text = String(text);
        const bits = normalizeBits(this.rt.rt_str(text.length));
        const ptr = stringPointer(bits);
        this.writeStringData(ptr, text);
        return bits;
    }

    bitsToJS (bits) {
        bits = normalizeBits(bits);
        if (isStringBits(bits)) return this.readString(stringPointer(bits));
        if (isBoolBits(bits)) return (bits & 1n) !== 0n;
        return bitsToNumber(bits);
    }

    jsToBits (value) {
        if (typeof value === 'number') return numberToBits(value);
        if (typeof value === 'boolean') return boolToBits(value);
        if (typeof value === 'bigint') return normalizeBits(value);
        if (value === null || typeof value === 'undefined') return this.allocateString('');
        return this.allocateString(String(value));
    }

    readValue (ptr) {
        return this.bitsToJS(this.readValueBits(ptr));
    }

    writeValue (ptr, value) {
        this.writeValueBits(ptr, this.jsToBits(value));
    }

    scratchNumber (value) {
        if (typeof value === 'number') return Number.isNaN(value) ? 0 : value;
        const n = Number(value);
        return Number.isNaN(n) ? 0 : n;
    }

    scratchString (bits) {
        const value = this.bitsToJS(bits);
        return String(value);
    }

    scratchBoolean (bits) {
        const value = this.bitsToJS(bits);
        if (typeof value === 'boolean') return value;
        if (typeof value === 'string') {
            return !(value === '' || value === '0' || value.toLowerCase() === 'false');
        }
        return Boolean(value);
    }

    // Port of the observable behaviour of scratch-vm util/color decimalToRgb/hexToRgb.
    rgb (bits) {
        const value = this.bitsToJS(bits);
        if (typeof value === 'string' && value.startsWith('#')) {
            let hex = value.slice(1);
            const parsed = parseInt(hex, 16);
            if (!Number.isNaN(parsed)) {
                if (hex.length === 6) return [(parsed >> 16) & 255, (parsed >> 8) & 255, parsed & 255];
                if (hex.length === 3) {
                    const r = (parsed >> 8) & 15, g = (parsed >> 4) & 15, b = parsed & 15;
                    return [(r << 4) | r, (g << 4) | g, (b << 4) | b];
                }
            }
            return [0, 0, 0];
        }
        const decimal = this.scratchNumber(value) | 0;
        return [(decimal >> 16) & 255, (decimal >> 8) & 255, decimal & 255];
    }

    listInfo (ptr) {
        this._views();
        return {
            data: this.dv.getUint32(ptr, true),
            len: this.dv.getUint32(ptr + 4, true),
            cap: this.dv.getUint32(ptr + 8, true),
            flags: this.dv.getUint32(ptr + 12, true)
        };
    }

    listItems (ptr, first = 0, count = Infinity) {
        const {data, len} = this.listInfo(ptr);
        const out = new Array(Math.max(0, Math.min(len - first, count)));
        for (let i = 0; i < out.length; i++) out[i] = this.bitsToJS(this.readValueBits(data + (first + i) * 8));
        return out;
    }
}

export default Values;
