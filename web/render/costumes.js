// MPL-2.0. Costume skin, SVG MIP and atlas logic ported from scratch-render BitmapSkin.js, SVGSkin.js and scratch-svg-renderer.
import {Silhouette} from './silhouette.js';
import {loadSvgString, serializeSvgToString} from './svg/load-svg.js';
import {getScratchFonts} from './fonts.js';
import {createTexture, uploadTexture} from './gl.js';

const INDEX_OFFSET = 8;
const PAD = 2;

const MISSING = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><rect x="1" y="1" width="38" height="38" fill="#ddd" stroke="#999"/><path d="M10 10 30 30M30 10 10 30" stroke="#999"/></svg>');

const imageSize = image => [
    image.naturalWidth || image.videoWidth || image.width,
    image.naturalHeight || image.videoHeight || image.height
];

class AtlasPage {
    constructor (gl, size) {
        this.gl = gl;
        this.size = size;
        this.texture = createTexture(gl, size, size, gl.LINEAR);
        this.free = [{x: 0, y: 0, w: size, h: size}];
        this.used = 0;
    }
    find (w, h) {
        let best = -1, bestX = 0, bestY = 0, bestShort = Infinity, bestLong = Infinity;
        for (let i = 0; i < this.free.length; i++) {
            const r = this.free[i];
            if (w <= r.w && h <= r.h) {
                const leftoverX = r.w - w, leftoverY = r.h - h;
                const short = Math.min(leftoverX, leftoverY);
                const long = Math.max(leftoverX, leftoverY);
                if (short < bestShort || (short === bestShort && long < bestLong)) {
                    best = i; bestX = r.x; bestY = r.y; bestShort = short; bestLong = long;
                }
            }
        }
        if (best < 0) return null;
        return {x: bestX, y: bestY};
    }
    split (x, y, w, h) {
        const placed = {x, y, w, h};
        const next = [];
        for (const r of this.free) {
            const ix = Math.max(r.x, x), iy = Math.max(r.y, y);
            const ir = Math.min(r.x + r.w, x + w), ib = Math.min(r.y + r.h, y + h);
            if (ix >= ir || iy >= ib) {
                next.push(r);
                continue;
            }
            if (r.x < x) next.push({x: r.x, y: r.y, w: x - r.x, h: r.h});
            if (r.x + r.w > x + w) next.push({x: x + w, y: r.y, w: r.x + r.w - (x + w), h: r.h});
            if (r.y < y) next.push({x: r.x, y: r.y, w: r.w, h: y - r.y});
            if (r.y + r.h > y + h) next.push({x: r.x, y: y + h, w: r.w, h: r.y + r.h - (y + h)});
        }
        const pruned = [];
        for (let i = 0; i < next.length; i++) {
            const a = next[i];
            let contained = false;
            for (let j = 0; j < next.length; j++) {
                if (i === j) continue;
                const b = next[j];
                if (a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h) {
                    contained = true;
                    break;
                }
            }
            if (!contained && a.w > 0 && a.h > 0) pruned.push(a);
        }
        this.free = pruned;
        this.used += w * h;
        return placed;
    }
}

class TextureAtlas {
    constructor (gl, pageSize = 1024) {
        this.gl = gl;
        this.pageSize = pageSize;
        this.pages = [];
        this.entries = new Map();
        this.padCanvas = document.createElement('canvas');
    }
    _paddedSource (source, w, h) {
        const cw = w + PAD * 2, ch = h + PAD * 2;
        const canvas = this.padCanvas;
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, cw, ch);
        ctx.drawImage(source, PAD, PAD, w, h);
        if (w > 0 && h > 0) {
            ctx.drawImage(source, 0, 0, w, 1, PAD, 0, w, PAD);
            ctx.drawImage(source, 0, h - 1, w, 1, PAD, PAD + h, w, PAD);
            ctx.drawImage(source, 0, 0, 1, h, 0, PAD, PAD, h);
            ctx.drawImage(source, w - 1, 0, 1, h, PAD + w, PAD, PAD, h);
            ctx.drawImage(source, 0, 0, 1, 1, 0, 0, PAD, PAD);
            ctx.drawImage(source, w - 1, 0, 1, 1, PAD + w, 0, PAD, PAD);
            ctx.drawImage(source, 0, h - 1, 1, 1, 0, PAD + h, PAD, PAD);
            ctx.drawImage(source, w - 1, h - 1, 1, 1, PAD + w, PAD + h, PAD, PAD);
        }
        return canvas;
    }
    insert (key, source, w, h) {
        if (this.entries.has(key)) return this.entries.get(key);
        w = Math.max(1, Math.floor(w));
        h = Math.max(1, Math.floor(h));
        const cellW = w + PAD * 2, cellH = h + PAD * 2;
        if (cellW > this.pageSize || cellH > this.pageSize) return null;
        let page = null, spot = null;
        for (const candidate of this.pages) {
            spot = candidate.find(cellW, cellH);
            if (spot) { page = candidate; break; }
        }
        if (!page) {
            page = new AtlasPage(this.gl, this.pageSize);
            this.pages.push(page);
            spot = page.find(cellW, cellH);
        }
        page.split(spot.x, spot.y, cellW, cellH);
        const gl = this.gl;
        gl.bindTexture(gl.TEXTURE_2D, page.texture);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, spot.x, spot.y, gl.RGBA, gl.UNSIGNED_BYTE, this._paddedSource(source, w, h));
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        const entry = {
            texture: page.texture,
            page,
            x: spot.x + PAD,
            y: spot.y + PAD,
            w,
            h,
            u0: (spot.x + PAD) / this.pageSize,
            v0: (spot.y + PAD) / this.pageSize,
            u1: (spot.x + PAD + w) / this.pageSize,
            v1: (spot.y + PAD + h) / this.pageSize
        };
        this.entries.set(key, entry);
        return entry;
    }
}

const decodeImage = async bytes => {
    const blob = new Blob([bytes]);
    if (typeof createImageBitmap === 'function') return createImageBitmap(blob);
    const url = URL.createObjectURL(blob);
    try {
        return await new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('Costume image decode failed'));
            image.src = url;
        });
    } finally {
        // The image keeps its own reference to the blob data while in use.
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }
};

const resizeNearest = (image, newWidth, newHeight) => {
    const widthCanvas = document.createElement('canvas');
    widthCanvas.width = newWidth;
    widthCanvas.height = image.height;
    let context = widthCanvas.getContext('2d');
    context.imageSmoothingEnabled = false;
    context.drawImage(image, 0, 0, widthCanvas.width, widthCanvas.height);
    const heightCanvas = document.createElement('canvas');
    heightCanvas.width = newWidth;
    heightCanvas.height = newHeight;
    context = heightCanvas.getContext('2d');
    context.imageSmoothingEnabled = false;
    context.drawImage(widthCanvas, 0, 0, heightCanvas.width, heightCanvas.height);
    return heightCanvas;
};

export class CostumeStore {
    constructor (gl, maxTextureDimension = 2048) {
        this.gl = gl;
        this.maxTextureDimension = maxTextureDimension;
        this.costumes = [];
        this.atlas = new TextureAtlas(gl, 1024);
    }

    async addCostume (globalId, {bytes, dataFormat, cx, cy, res = 1}) {
        const format = String(dataFormat || '').toLowerCase();
        const own = this.costumes;
        let costume;
        try {
            if (!bytes) throw new Error('asset missing');
            costume = await (format === 'svg' ? this._addSvg(bytes, cx, cy) : this._addBitmap(bytes, cx, cy, res));
        } catch (error) {
            // One broken image must not keep the rest of the project from running.
            console.warn(`costume ${globalId}: ${error.message}`);
            costume = await this._addSvg(MISSING, 20, 20);
        }
        if (own !== this.costumes) return costume;
        costume.id = globalId;
        this.costumes[globalId] = costume;
        return {
            width: costume.width,
            height: costume.height,
            centerX: costume.centerX,
            centerY: costume.centerY
        };
    }

    async _addBitmap (bytes, cx, cy, res) {
        let image = await decodeImage(bytes);
        let effectiveRes = res || 2;
        if (effectiveRes === 1) {
            image = resizeNearest(image, image.width * 2, image.height * 2);
            effectiveRes = 2;
        }
        const [pixelWidth, pixelHeight] = imageSize(image);
        const costume = {
            type: 'bitmap',
            width: pixelWidth / effectiveRes,
            height: pixelHeight / effectiveRes,
            centerX: Math.fround(typeof cx === 'number' ? cx / (res || 2) : pixelWidth / effectiveRes / 2),
            centerY: Math.fround(typeof cy === 'number' ? cy / (res || 2) : pixelHeight / effectiveRes / 2),
            pixelWidth,
            pixelHeight,
            source: image,
            variants: new Map(),
            silhouettes: new Map(),
            maxTextureScale: 1
        };
        costume.silhouettes.set(0, new Silhouette());
        costume.silhouettes.get(0).update(image);
        return costume;
    }

    async _addSvg (bytes, cx, cy) {
        const text = new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
        const svgTag = loadSvgString(text, false);
        const fonts = getScratchFonts();
        const svgText = serializeSvgToString(svgTag, fonts);
        const {x, y, width, height} = svgTag.viewBox.baseVal;
        const maxDimension = Math.ceil(Math.max(width, height));
        let maxTextureScale = 1;
        for (let testScale = 2; maxDimension * testScale <= this.maxTextureDimension; testScale *= 2) {
            maxTextureScale = testScale;
        }
        const costume = {
            type: 'svg',
            width,
            height,
            centerX: Math.fround((typeof cx === 'number' ? cx : width / 2) - x),
            centerY: Math.fround((typeof cy === 'number' ? cy : height / 2) - y),
            pixelWidth: width,
            pixelHeight: height,
            source: new Image(),
            imageLoaded: false,
            variants: new Map(),
            silhouettes: new Map(),
            largestMIPScale: 0,
            maxTextureScale
        };
        // Match SVGSkin: decoding proceeds in parallel with the rest of project
        // loading. Metrics are already known from the viewBox, so addCostume does
        // not have to wait for the raster decoder.
        costume.source.onload = () => { costume.imageLoaded = true; };
        costume.source.src = `data:image/svg+xml;utf8,${encodeURIComponent(svgText)}`;
        return costume;
    }

    _rasterizeSvgMIP (costume, mipScale) {
        const width = costume.width * mipScale;
        const height = costume.height * mipScale;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        if (canvas.width <= 0 || canvas.height <= 0 || costume.source.naturalWidth <= 0 || costume.source.naturalHeight <= 0) return null;
        const context = canvas.getContext('2d');
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.setTransform(mipScale, 0, 0, mipScale, 0, 0);
        context.drawImage(costume.source, 0, 0);
        return canvas;
    }

    variantFor (costume, scaleX = 100, scaleY = 100) {
        if (!costume) return null;
        if (costume.type === 'bitmap') {
            let variant = costume.variants.get(0);
            if (!variant) {
                const source = costume.source;
                const entry = this.atlas.insert(`${costume.id}:0`, source, costume.pixelWidth, costume.pixelHeight);
                let texture;
                if (entry) texture = entry.texture;
                else {
                    texture = createTexture(this.gl, 1, 1);
                    uploadTexture(this.gl, texture, source);
                }
                variant = {entry, texture, width: costume.pixelWidth, height: costume.pixelHeight, mipScale: 1};
                if (!entry) variant.ownTexture = texture;
                costume.variants.set(0, variant);
            }
            return variant;
        }

        const scaleMax = Math.max(Math.abs(scaleX), Math.abs(scaleY));
        const requestedScale = Math.min(scaleMax / 100, costume.maxTextureScale);
        const mipLevel = Math.max(Math.ceil(Math.log2(requestedScale)) + INDEX_OFFSET, 0);
        let variant = costume.variants.get(mipLevel);
        if (!variant) {
            if (!costume.imageLoaded || (costume.emptyMips && costume.emptyMips.has(mipLevel))) return null;
            const mipScale = Math.pow(2, mipLevel - INDEX_OFFSET);
            const canvas = this._rasterizeSvgMIP(costume, mipScale);
            if (!canvas) {
                // Less than a pixel at this scale. Remember it: queries ask again for every pixel.
                (costume.emptyMips ||= new Set()).add(mipLevel);
                return null;
            }
            const key = `${costume.id}:${mipLevel}`;
            const entry = this.atlas.insert(key, canvas, canvas.width, canvas.height);
            let texture = entry && entry.texture;
            if (!entry) {
                texture = createTexture(this.gl, 1, 1);
                uploadTexture(this.gl, texture, canvas);
            }
            variant = {entry, texture, width: canvas.width, height: canvas.height, mipScale, canvas};
            if (!entry) variant.ownTexture = texture;
            costume.variants.set(mipLevel, variant);
            if (mipScale > costume.largestMIPScale) {
                const silhouette = new Silhouette();
                silhouette.update(canvas);
                costume.silhouettes.set(mipLevel, silhouette);
                costume.largestMIPScale = mipScale;
                costume.largestMIPLevel = mipLevel;
            }
        }
        return variant;
    }

    silhouetteFor (costume, scaleX = 100, scaleY = 100) {
        if (!costume) return null;
        if (costume.type === 'bitmap') return costume.silhouettes.get(0);
        // Asking for the texture may make a larger, better silhouette. Without one the last silhouette stays.
        this.variantFor(costume, scaleX, scaleY);
        let level = costume.largestMIPLevel;
        if (level === undefined) {
            // The variant may have existed without becoming the largest MIP in unusual scale order.
            level = [...costume.silhouettes.keys()][0];
        }
        return costume.silhouettes.get(level) || null;
    }

    useNearest (costume, scaleX, scaleY, direction, effectsMask) {
        if (!costume) return true;
        if (costume.type === 'bitmap') return true;
        if ((effectsMask & ((1 << 1) | (1 << 2) | (1 << 3) | (1 << 4))) !== 0) return false;
        if (direction % 90 !== 0) return false;
        return Math.abs(scaleX) > 99 && Math.abs(scaleX) < 101 && Math.abs(scaleY) > 99 && Math.abs(scaleY) < 101;
    }

    dispose () {
        const gl = this.gl;
        for (const page of this.atlas.pages) gl.deleteTexture(page.texture);
        for (const costume of this.costumes) {
            if (!costume) continue;
            for (const variant of costume.variants.values()) if (variant.ownTexture) gl.deleteTexture(variant.ownTexture);
        }
        this.costumes = [];
        this.atlas.entries.clear();
        this.atlas.pages.length = 0;
    }
}
