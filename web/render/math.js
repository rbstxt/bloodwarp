// MPL-2.0. Matrix and geometry routines ported from scratch-render/Drawable.js and twgl.js.
export const ortho = (left, right, bottom, top, near, far, dst = new Float32Array(16)) => {
    dst[0] = 2 / (right - left); dst[1] = 0; dst[2] = 0; dst[3] = 0;
    dst[4] = 0; dst[5] = 2 / (top - bottom); dst[6] = 0; dst[7] = 0;
    dst[8] = 0; dst[9] = 0; dst[10] = 2 / (near - far); dst[11] = 0;
    dst[12] = (right + left) / (left - right);
    dst[13] = (top + bottom) / (bottom - top);
    dst[14] = (far + near) / (near - far);
    dst[15] = 1;
    return dst;
};

export const IDENTITY4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export class Affine {
    constructor () {
        this.m0 = 1; this.m1 = 0; this.m4 = 0; this.m5 = 1; this.m12 = 0; this.m13 = 0;
        this.offsetX = 0; this.offsetY = 0;
    }
    copyTo (out) {
        out.m0 = this.m0; out.m1 = this.m1; out.m4 = this.m4; out.m5 = this.m5; out.m12 = this.m12; out.m13 = this.m13;
        return out;
    }
    invert () {
        const det = (this.m0 * this.m5) - (this.m1 * this.m4);
        if (!det) {
            this.i0 = 0; this.i1 = 0; this.i4 = 0; this.i5 = 0; this.i12 = 0; this.i13 = 0;
        } else {
            const id = 1 / det;
            this.i0 = this.m5 * id;
            this.i1 = -this.m1 * id;
            this.i4 = -this.m4 * id;
            this.i5 = this.m0 * id;
            this.i12 = -((this.i0 * this.m12) + (this.i4 * this.m13));
            this.i13 = -((this.i1 * this.m12) + (this.i5 * this.m13));
        }
        // twgl keeps the inverse in a Float32Array; pixel tests on texel borders depend on it.
        this.i0 = Math.fround(this.i0); this.i1 = Math.fround(this.i1); this.i4 = Math.fround(this.i4);
        this.i5 = Math.fround(this.i5); this.i12 = Math.fround(this.i12); this.i13 = Math.fround(this.i13);
        return this;
    }
    transformX (x, y) { return (this.m0 * x) + (this.m4 * y) + this.m12; }
    transformY (x, y) { return (this.m1 * x) + (this.m5 * y) + this.m13; }
    inverseX (x, y) { return (this.i0 * x) + (this.i4 * y) + this.i12; }
    inverseY (x, y) { return (this.i1 * x) + (this.i5 * y) + this.i13; }
}

export const computeDrawableAffine = (out, x, y, direction, sizeX, sizeY, skinWidth, skinHeight, centerX, centerY, highQuality) => {
    // scratch-render stores positions, scales and matrix intermediates in twgl Float32Arrays.
    // Round at the same points or rotated antialiased edges can land a fraction of a texel away.
    if (!highQuality) {
        x = Math.round(x);
        y = Math.round(y);
    }
    x = Math.fround(x);
    y = Math.fround(y);
    sizeX = Math.fround(sizeX);
    sizeY = Math.fround(sizeY);
    const rotation = (270 - direction) * Math.PI / 180;
    const c = Math.cos(rotation);
    const s = Math.sin(rotation);
    const rotation00 = Math.fround(c);
    const rotation01 = Math.fround(s);
    const rotation10 = Math.fround(-s);
    const rotation11 = Math.fround(c);
    const adjusted0 = Math.fround((centerX - (skinWidth / 2)) * sizeX / 100);
    const adjusted1 = Math.fround(((centerY - (skinHeight / 2)) * sizeY / 100) * -1);
    const scale0 = Math.fround(skinWidth * sizeX / 100);
    const scale1 = Math.fround(skinHeight * sizeY / 100);
    out.m0 = Math.fround(scale0 * rotation00);
    out.m1 = Math.fround(scale0 * rotation01);
    out.m4 = Math.fround(scale1 * rotation10);
    out.m5 = Math.fround(scale1 * rotation11);
    out.offsetX = (rotation00 * adjusted0) + (rotation10 * adjusted1);
    out.offsetY = (rotation01 * adjusted0) + (rotation11 * adjusted1);
    out.m12 = Math.fround(out.offsetX + x);
    out.m13 = Math.fround(out.offsetY + y);
    return out.invert();
};

/** The same result as computeDrawableAffine when only the position changed. */
export const moveDrawableAffine = (out, x, y, highQuality) => {
    out.m12 = Math.fround(out.offsetX + Math.fround(highQuality ? x : Math.round(x)));
    out.m13 = Math.fround(out.offsetY + Math.fround(highQuality ? y : Math.round(y)));
    return out.invert();
};

export const aabbFromAffine = (affine, out) => {
    const x1 = affine.transformX(-0.5, -0.5);
    const y1 = affine.transformY(-0.5, -0.5);
    const x2 = affine.transformX(0.5, -0.5);
    const y2 = affine.transformY(0.5, -0.5);
    const x3 = affine.transformX(-0.5, 0.5);
    const y3 = affine.transformY(-0.5, 0.5);
    const x4 = affine.transformX(0.5, 0.5);
    const y4 = affine.transformY(0.5, 0.5);
    out.left = Math.min(x1, x2, x3, x4);
    out.right = Math.max(x1, x2, x3, x4);
    out.bottom = Math.min(y1, y2, y3, y4);
    out.top = Math.max(y1, y2, y3, y4);
    return out;
};

export class Bounds {
    constructor () { this.left = 0; this.right = 0; this.bottom = 0; this.top = 0; }
    get width () { return this.right - this.left; }
    get height () { return this.top - this.bottom; }
    copy (b) { this.left = b.left; this.right = b.right; this.bottom = b.bottom; this.top = b.top; return this; }
    clamp (left, right, bottom, top) {
        this.left = Math.min(Math.max(this.left, left), right);
        this.right = Math.min(Math.max(this.right, left), right);
        this.bottom = Math.min(Math.max(this.bottom, bottom), top);
        this.top = Math.min(Math.max(this.top, bottom), top);
        return this;
    }
    snapToInt () {
        this.left = Math.floor(this.left);
        this.right = Math.ceil(this.right);
        this.bottom = Math.floor(this.bottom);
        this.top = Math.ceil(this.top);
        return this;
    }
    intersects (b) { return this.left <= b.right && b.left <= this.right && this.bottom <= b.top && b.bottom <= this.top; }
    union (b) {
        this.left = Math.min(this.left, b.left); this.right = Math.max(this.right, b.right);
        this.bottom = Math.min(this.bottom, b.bottom); this.top = Math.max(this.top, b.top);
        return this;
    }
    intersection (b) {
        this.left = Math.max(this.left, b.left); this.right = Math.min(this.right, b.right);
        this.bottom = Math.max(this.bottom, b.bottom); this.top = Math.min(this.top, b.top);
        return this;
    }
}
