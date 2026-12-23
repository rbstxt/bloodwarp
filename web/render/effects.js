// MPL-2.0. Effect conversion and CPU effect maths ported from scratch-render ShaderManager.js and EffectTransform.js.
export const EFFECT = {
    color: {mask: 1 << 0, converter: x => (x / 200) % 1},
    fisheye: {mask: 1 << 1, converter: x => Math.max(0, (x + 100) / 100)},
    whirl: {mask: 1 << 2, converter: x => -x * Math.PI / 180},
    pixelate: {mask: 1 << 3, converter: x => Math.abs(x) / 10},
    mosaic: {mask: 1 << 4, converter: x => {
        x = Math.round((Math.abs(x) + 10) / 10);
        return Math.max(1, Math.min(x, 512));
    }},
    brightness: {mask: 1 << 5, converter: x => Math.max(-100, Math.min(x, 100)) / 100},
    ghost: {mask: 1 << 6, converter: x => 1 - (Math.max(0, Math.min(x, 100)) / 100)}
};
export const EFFECT_NAMES = Object.keys(EFFECT);

export const effectMask = raw => {
    let mask = 0;
    for (let i = 0; i < 7; i++) if (raw[i]) mask |= 1 << i;
    return mask;
};
// Converts all seven effects in one pass and returns the mask of those present.
// Unrolled so the common case does not call through the EFFECT table by name.
export const convertEffects = (raw, out) => {
    let mask = 0, x;
    x = raw[0]; if (x) mask |= 1; out[0] = (x / 200) % 1;
    x = raw[1]; if (x) mask |= 2; out[1] = Math.max(0, (x + 100) / 100);
    x = raw[2]; if (x) mask |= 4; out[2] = -x * Math.PI / 180;
    x = raw[3]; if (x) mask |= 8; out[3] = Math.abs(x) / 10;
    x = raw[4]; if (x) mask |= 16; out[4] = Math.max(1, Math.min(Math.round((Math.abs(x) + 10) / 10), 512));
    x = raw[5]; if (x) mask |= 32; out[5] = Math.max(-100, Math.min(x, 100)) / 100;
    x = raw[6]; if (x) mask |= 64; out[6] = 1 - (Math.max(0, Math.min(x, 100)) / 100);
    return mask;
};

export const rgbToHsv = (rgb, dst) => {
    let r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
    let K = 0, tmp;
    if (g < b) { tmp = g; g = b; b = tmp; K = -1; }
    if (r < g) { tmp = r; r = g; g = tmp; K = (-2 / 6) - K; }
    const chroma = r - Math.min(g, b);
    dst[0] = Math.abs(K + ((g - b) / ((6 * chroma) + Number.EPSILON)));
    dst[1] = chroma / (r + Number.EPSILON);
    dst[2] = r;
    return dst;
};
export const hsvToRgb = (hsv, dst) => {
    let [h, s, v] = hsv;
    if (s === 0) {
        dst[0] = dst[1] = dst[2] = (v * 255) + 0.5;
        return dst;
    }
    h %= 1;
    const i = (h * 6) | 0;
    const f = (h * 6) - i;
    const p = v * (1 - s), q = v * (1 - (s * f)), t = v * (1 - (s * (1 - f)));
    let r = 0, g = 0, b = 0;
    switch (i) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    case 5: r = v; g = p; b = q; break;
    }
    dst[0] = (r * 255) + 0.5; dst[1] = (g * 255) + 0.5; dst[2] = (b * 255) + 0.5;
    return dst;
};

const hsvWork = [0, 0, 0];
export const transformColor = (fx, mask, inOutColor) => {
    if (inOutColor[3] === 0) return inOutColor;
    const enableColor = (mask & EFFECT.color.mask) !== 0;
    const enableBrightness = (mask & EFFECT.brightness.mask) !== 0;
    if (enableColor || enableBrightness) {
        const alpha = inOutColor[3] / 255;
        inOutColor[0] /= alpha; inOutColor[1] /= alpha; inOutColor[2] /= alpha;
        if (enableColor) {
            const hsv = rgbToHsv(inOutColor, hsvWork);
            const minV = 0.11 / 2.0, minS = 0.09;
            if (hsv[2] < minV) { hsv[0] = 0; hsv[1] = 1; hsv[2] = minV; }
            else if (hsv[1] < minS) { hsv[0] = 0; hsv[1] = minS; }
            hsv[0] = (fx[0] + hsv[0] + 1);
            hsvToRgb(hsv, inOutColor);
        }
        if (enableBrightness) {
            const brightness = fx[5] * 255;
            inOutColor[0] += brightness; inOutColor[1] += brightness; inOutColor[2] += brightness;
        }
        inOutColor[0] *= alpha; inOutColor[1] *= alpha; inOutColor[2] *= alpha;
    }
    if ((mask & EFFECT.ghost.mask) !== 0) {
        inOutColor[0] *= fx[6]; inOutColor[1] *= fx[6]; inOutColor[2] *= fx[6]; inOutColor[3] *= fx[6];
    }
    return inOutColor;
};

// What the color and brightness effects make of one color (0 to 1), as the shader does it. The shader's
// clamp turns "not a number" into 0; projects set the color effect to Infinity, which gives that.
const unit = x => (x > 0 ? Math.min(x, 1) : 0);
export const tintColor = (color, fx, mask, out) => {
    const e = 1e-3;
    let r = Math.min(color[0] / (1 + e), 1), g = Math.min(color[1] / (1 + e), 1), b = Math.min(color[2] / (1 + e), 1);
    if ((mask & 1) !== 0) {
        // convertRGB2HSV
        const blue = b > g, top = blue ? b : g, second = blue ? g : b, red = r > top;
        const v0 = red ? r : top, last = red ? top : r, offset = red ? (blue ? -1 : 0) : (blue ? 2 / 3 : -1 / 3);
        const c = v0 - Math.min(second, last);
        let hue = Math.abs(offset + ((last - second) / ((6 * c) + e))), s = c / (v0 + e), v = v0;
        if (v < 0.055) { hue = 0; s = 1; v = 0.055; } else if (s < 0.09) { hue = 0; s = 0.09; }
        hue += fx[0];
        hue -= Math.floor(hue);
        const k = v * s;
        r = (unit(Math.abs((hue * 6) - 3) - 1) * k) + v - k;
        g = (unit(2 - Math.abs((hue * 6) - 2)) * k) + v - k;
        b = (unit(2 - Math.abs((hue * 6) - 4)) * k) + v - k;
    }
    if ((mask & 32) !== 0) { r = unit(r + fx[5]); g = unit(g + fx[5]); b = unit(b + fx[5]); }
    out[0] = r * (1 + e); out[1] = g * (1 + e); out[2] = b * (1 + e);
};

export const transformPoint = (fx, mask, skinWidth, skinHeight, srcX, srcY, dst) => {
    let x = srcX, y = srcY;
    if ((mask & EFFECT.mosaic.mask) !== 0) {
        x = (fx[4] * x) % 1;
        y = (fx[4] * y) % 1;
    }
    if ((mask & EFFECT.pixelate.mask) !== 0) {
        const texelX = skinWidth / fx[3];
        const texelY = skinHeight / fx[3];
        x = (Math.floor(x * texelX) + 0.5) / texelX;
        y = (Math.floor(y * texelY) + 0.5) / texelY;
    }
    if ((mask & EFFECT.whirl.mask) !== 0) {
        const offsetX = x - 0.5, offsetY = y - 0.5;
        const offsetMagnitude = Math.sqrt((offsetX * offsetX) + (offsetY * offsetY));
        const whirlFactor = Math.max(1 - (offsetMagnitude / 0.5), 0);
        const whirlActual = fx[2] * whirlFactor * whirlFactor;
        const sinWhirl = Math.sin(whirlActual), cosWhirl = Math.cos(whirlActual);
        x = (cosWhirl * offsetX) + (sinWhirl * offsetY) + 0.5;
        y = (-sinWhirl * offsetX) + (cosWhirl * offsetY) + 0.5;
    }
    if ((mask & EFFECT.fisheye.mask) !== 0) {
        const vX = (x - 0.5) / 0.5, vY = (y - 0.5) / 0.5;
        const vLength = Math.sqrt((vX * vX) + (vY * vY));
        const r = Math.pow(Math.min(vLength, 1), fx[1]) * Math.max(1, vLength);
        const unitX = vX / vLength, unitY = vY / vLength;
        x = 0.5 + (r * unitX * 0.5);
        y = 0.5 + (r * unitY * 0.5);
    }
    dst[0] = x; dst[1] = y;
    return dst;
};
