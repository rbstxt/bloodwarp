// MPL-2.0. Costume skin, SVG MIP and atlas logic ported from scratch-render BitmapSkin.js, SVGSkin.js and scratch-svg-renderer.
import {Silhouette} from './silhouette.js';
import {loadSvgString, serializeSvgToString, inlineSvgFonts} from './svg/load-svg.js';
import {findCover} from './cover.js';
import {fontsFor} from './fonts.js';
import {imageHeader} from './image-size.js';
import {createTexture, uploadTexture} from './gl.js';

const INDEX_OFFSET = 8;
const PAD = 2;
// Images up to this size share pages; larger ones would leave most of a page empty.
const SHARED_SIZE = 340;
// Video memory for costume images. Movies can need gigabytes in total but little at a time, so
// what has not been drawn for longest is dropped and made again if it comes back.
const TEXTURE_BUDGET = (typeof navigator !== 'undefined' && navigator.deviceMemory >= 8 ? 512 : 256) * 0x100000;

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
        this.bytes = size * size * 4;
        this.lastUse = 0;
        this.variants = [];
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
        return placed;
    }
}

class TextureAtlas {
    constructor (gl, pageSize = 1024) {
        this.gl = gl;
        this.pageSize = pageSize;
        this.pages = [];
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
    insert (source, w, h) {
        w = Math.max(1, Math.floor(w));
        h = Math.max(1, Math.floor(h));
        const cellW = w + PAD * 2, cellH = h + PAD * 2;
        if (w > SHARED_SIZE || h > SHARED_SIZE) return null;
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
        return {page, x: spot.x + PAD, y: spot.y + PAD};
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
        // Everything that owns a texture: shared pages and single large images.
        this.holders = new Set();
        this.bytes = 0;
        this.time = 0;
        this.prepared = 0;
        // Opening a drawing costs the browser some 2 ms, so a player that can wait for a picture opens
        // them when they are needed, and the rest while nothing else is going on.
        this.lazy = false;
        this.closed = new Set();
        this.unready = new Set();
        // Counts the changes to what a costume's outline is read from.
        this.outlines = 0;
        this.canvas = document.createElement('canvas');
    }

    _outlineChanged () {
        this.outlines++;
        if (this.onOutline) this.onOutline();
    }

    // Pictures drawn since the last call may still be waiting in a batch, so they are kept.
    nextPass () { this.time++; }

    // `region` is the part of the whole picture that `source` holds: left, top, and the whole size.
    _store (costume, level, source, width, height, region = [0, 0, width, height]) {
        const entry = this.atlas.insert(source, width, height);
        let holder = entry && entry.page;
        if (!holder) {
            const texture = createTexture(this.gl, 1, 1);
            uploadTexture(this.gl, texture, source);
            holder = {texture, bytes: width * height * 4, lastUse: 0, variants: []};
        }
        if (!this.holders.has(holder)) {
            this.holders.add(holder);
            this.bytes += holder.bytes;
        }
        const size = this.atlas.pageSize, [left, top, wholeWidth, wholeHeight] = region;
        const x = entry ? entry.x : 0, y = entry ? entry.y : 0, w = entry ? size : width, h = entry ? size : height;
        const variant = {
            texture: holder.texture, holder, costume, level, width, height,
            partial: width !== wholeWidth || height !== wholeHeight,
            // Size of the whole texture, for sampling single texels.
            textureWidth: w, textureHeight: h,
            // Where the whole costume would lie in the texture, and the part that is really there.
            u: (x - left) / w, v: (y - top) / h, uw: wholeWidth / w, vh: wholeHeight / h,
            u0: x / w, v0: y / h, u1: (x + width) / w, v1: (y + height) / h
        };
        holder.variants.push(variant);
        holder.lastUse = this.time;
        costume.variants.set(level, variant);
        if (this.bytes > TEXTURE_BUDGET) this._evict();
        return variant;
    }

    _evict () {
        const old = [...this.holders].filter(holder => holder.lastUse < this.time).sort((a, b) => a.lastUse - b.lastUse);
        for (const holder of old) {
            if (this.bytes <= TEXTURE_BUDGET * 0.8) break;
            this.gl.deleteTexture(holder.texture);
            for (const variant of holder.variants) variant.costume.variants.delete(variant.level);
            const page = this.atlas.pages.indexOf(holder);
            if (page !== -1) this.atlas.pages.splice(page, 1);
            this.holders.delete(holder);
            this.bytes -= holder.bytes;
        }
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
        if (costume.imageLoaded) return this._metrics(costume);
        this.unready.add(costume);
        if (this.lazy) this.closed.add(costume);
        else this.open(costume);
        return this._metrics(costume);
    }

    _metrics (costume) {
        return {
            width: costume.width,
            height: costume.height,
            centerX: costume.centerX,
            centerY: costume.centerY
        };
    }

    /** Makes the picture of a costume ready to draw. The promise never fails. */
    open (costume) {
        this.closed.delete(costume);
        return costume.opening ||= costume.open().catch(error => console.warn(`costume ${costume.id}: ${error.message}`)).then(() => {
            costume.imageLoaded = true;
            this._outlineChanged();
            this.unready.delete(costume);
        });
    }

    /** Opens the next costumes nobody has asked for yet. Null when all are open. */
    openSome (count) {
        const work = [];
        for (const costume of this.closed) {
            if (work.length === count) break;
            work.push(this.open(costume));
        }
        return work.length ? Promise.all(work) : null;
    }

    /** Opens every costume there is. */
    openAll () { return Promise.all([...this.unready].map(costume => this.open(costume))); }

    async _addBitmap (bytes, cx, cy, res) {
        const known = imageHeader(bytes), image = known ? null : await decodeImage(bytes);
        const enlarged = res === 1 ? 2 : 1, effectiveRes = enlarged === 2 ? 2 : res || 2;
        const [pixelWidth, pixelHeight] = (known || imageSize(image)).map(size => size * enlarged);
        const costume = {
            type: 'bitmap',
            width: pixelWidth / effectiveRes,
            height: pixelHeight / effectiveRes,
            centerX: Math.fround(typeof cx === 'number' ? cx / (res || 2) : pixelWidth / effectiveRes / 2),
            centerY: Math.fround(typeof cy === 'number' ? cy / (res || 2) : pixelHeight / effectiveRes / 2),
            pixelWidth,
            pixelHeight,
            source: null,
            imageLoaded: false,
            variants: new Map(),
            silhouette: new Silhouette(),
            maxTextureScale: 1,
            open: async () => {
                const decoded = image || await decodeImage(bytes);
                costume.source = enlarged === 2 ? resizeNearest(decoded, pixelWidth, pixelHeight) : decoded;
                costume.silhouette.update(costume.source);
            }
        };
        if (!this.lazy || !known) await this.open(costume);
        return costume;
    }

    async _addSvg (bytes, cx, cy) {
        const text = new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
        const svgTag = loadSvgString(text, false);
        const plain = serializeSvgToString(svgTag);
        const svgText = plain.includes('font-family="') ? inlineSvgFonts(plain, await fontsFor(plain)) : plain;
        const {x, y, width, height} = svgTag.viewBox.baseVal;
        const maxDimension = Math.ceil(Math.max(width, height));
        let maxTextureScale = 1;
        for (let testScale = 2; maxDimension * testScale <= this.maxTextureDimension; testScale *= 2) {
            maxTextureScale = testScale;
        }
        // scratch-render never gets as far as the center of a picture without an area, and the fence uses it.
        const empty = width === 0 || height === 0;
        const costume = {
            type: 'svg',
            width,
            height,
            centerX: empty ? 0 : Math.fround((typeof cx === 'number' ? cx : width / 2) - x),
            centerY: empty ? 0 : Math.fround((typeof cy === 'number' ? cy : height / 2) - y),
            pixelWidth: width,
            pixelHeight: height,
            source: new Image(),
            photo: svgText.includes('<image'),
            imageLoaded: false,
            variants: new Map(),
            silhouette: null,
            silhouetteScale: 0,
            largestMIPScale: 0,
            maxTextureScale,
            // Not waited for: the size is already known.
            open: () => new Promise((resolve, reject) => {
                costume.source.onload = resolve;
                costume.source.onerror = () => reject(new Error('the drawing cannot be shown'));
                costume.source.src = `data:image/svg+xml;utf8,${encodeURIComponent(svgText)}`;
            })
        };
        return costume;
    }

    // Draws the whole costume, or only the texels of `region`. The canvas is shared: use the picture
    // before the next call.
    _rasterizeSvgMIP (costume, mipScale, region = null) {
        const canvas = this.canvas;
        canvas.width = region ? region[4] : costume.width * mipScale;
        canvas.height = region ? region[5] : costume.height * mipScale;
        if (canvas.width <= 0 || canvas.height <= 0 || costume.source.naturalWidth <= 0 || costume.source.naturalHeight <= 0) return null;
        const context = canvas.getContext('2d');
        context.setTransform(mipScale, 0, 0, mipScale, region ? -region[0] : 0, region ? -region[1] : 0);
        context.drawImage(costume.source, 0, 0);
        return canvas;
    }

    // Movies put one small drawing on a costume larger than the stage. Only the part with the
    // drawing needs a texture.
    _visibleRegion (costume, mipScale) {
        const width = Math.floor(costume.width * mipScale), height = Math.floor(costume.height * mipScale);
        if (width * height < 200000 || costume.source.naturalWidth <= 0 || costume.source.naturalHeight <= 0) return null;
        const {box} = costume.cover ||= findCover(costume);
        if (!box.length) return [0, 0, width, height, 1, 1];
        const left = Math.floor(box[0] * width), top = Math.floor(box[1] * height);
        return [left, top, width, height, Math.ceil(box[2] * width) - left, Math.ceil(box[3] * height) - top];
    }

    // Does one more piece of slow work ahead of its first use. False when none is left.
    prepareNext () {
        while (this.prepared < this.costumes.length) {
            const costume = this.costumes[this.prepared];
            // A photo inside a drawing is decoded again for every size.
            const level = costume && costume.photo && costume.imageLoaded && this.bytes < TEXTURE_BUDGET / 4 ? this._nextShared(costume) : 0;
            if (level) {
                this.variantFor(costume, 100 * level, 100 * level);
                return true;
            }
            this.prepared++;
            if (!costume || costume.type === 'bitmap' || costume.cover || !costume.imageLoaded) continue;
            if (costume.width * costume.height < 50000 || costume.source.naturalWidth <= 0 || costume.source.naturalHeight <= 0) continue;
            costume.cover = findCover(costume);
            return true;
        }
        return false;
    }

    // The largest size that fits a shared page and is not made yet, down to 1/32, or 0.
    _nextShared (costume) {
        const most = Math.max(costume.width, costume.height);
        for (let scale = costume.maxTextureScale; scale >= 1 / 32; scale /= 2) {
            const level = Math.log2(scale) + INDEX_OFFSET;
            if (most * scale <= SHARED_SIZE && !costume.variants.has(level) && !(costume.emptyMips && costume.emptyMips.has(level))) return scale;
        }
        return 0;
    }

    variantFor (costume, scaleX = 100, scaleY = 100) {
        if (!costume) return null;
        let level = 0;
        if (costume.type !== 'bitmap') {
            const scaleMax = Math.max(Math.abs(scaleX), Math.abs(scaleY));
            const requestedScale = Math.min(scaleMax / 100, costume.maxTextureScale);
            level = Math.max(Math.ceil(Math.log2(requestedScale)) + INDEX_OFFSET, 0);
        }
        const variant = costume.variants.get(level);
        if (variant) {
            variant.holder.lastUse = this.time;
            return variant;
        }
        if (costume.type === 'bitmap' && !costume.source) return null;
        if (costume.type === 'bitmap') return this._store(costume, 0, costume.source, costume.pixelWidth, costume.pixelHeight);

        if (!costume.imageLoaded || (costume.emptyMips && costume.emptyMips.has(level))) return null;
        const mipScale = Math.pow(2, level - INDEX_OFFSET);
        const region = this._visibleRegion(costume, mipScale);
        const canvas = this._rasterizeSvgMIP(costume, mipScale, region);
        if (!canvas) {
            // Less than a pixel at this scale. Remember it: queries ask again for every pixel.
            (costume.emptyMips ||= new Set()).add(level);
            return null;
        }
        if (mipScale > costume.largestMIPScale) {
            costume.largestMIPScale = mipScale;
            this._outlineChanged();
        }
        return this._store(costume, level, canvas, canvas.width, canvas.height, region || undefined);
    }

    // As in SVGSkin, the outline comes from the largest picture made so far. It is read from the
    // picture only when a project asks, because most costumes are only ever drawn.
    silhouetteFor (costume, scaleX = 100, scaleY = 100) {
        if (!costume || costume.type === 'bitmap') return costume ? costume.silhouette : null;
        this.variantFor(costume, scaleX, scaleY);
        const scale = costume.largestMIPScale;
        if (scale && costume.silhouetteScale !== scale) {
            const canvas = this._rasterizeSvgMIP(costume, scale);
            costume.silhouette = new Silhouette();
            costume.silhouette.update(canvas);
            costume.silhouette.unlazy();
            costume.silhouetteScale = scale;
        }
        return costume.silhouette;
    }

    useNearest (costume, scaleX, scaleY, direction, effectsMask) {
        if (!costume) return true;
        if (costume.type === 'bitmap') return true;
        if ((effectsMask & ((1 << 1) | (1 << 2) | (1 << 3) | (1 << 4))) !== 0) return false;
        if (direction % 90 !== 0) return false;
        return Math.abs(scaleX) > 99 && Math.abs(scaleX) < 101 && Math.abs(scaleY) > 99 && Math.abs(scaleY) < 101;
    }

    dispose () {
        for (const holder of this.holders) this.gl.deleteTexture(holder.texture);
        this.holders.clear();
        this.atlas.pages.length = 0;
        this.bytes = 0;
        this.costumes = [];
        this.closed.clear();
        this.unready.clear();
        this.prepared = 0;
    }
}
