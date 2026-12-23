/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Ported from scratch-render (RenderWebGL._getConvexHullPointsForDrawable and
 * Drawable._getTransformedHullPoints): the tight bounds used for "touching edge". */
import {transformPoint} from './effects.js';

const SHAPE = (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4);
const det = (ax, ay, bx, by, cx, cy) => ((bx - ax) * (cy - ay)) - ((by - ay) * (cx - ax));

const buildHull = (silhouette, width, height, mask, fx) => {
    const pos = [0, 0], shaped = (mask & SHAPE) !== 0;
    const hit = (x, y) => {
        pos[0] = Math.fround(x / width); pos[1] = Math.fround(y / height);
        if (shaped) {
            transformPoint(fx, mask, width, height, pos[0], pos[1], pos);
            pos[0] = Math.fround(pos[0]); pos[1] = Math.fround(pos[1]);
        }
        return silhouette.isTouchingLinear(pos);
    };
    const lx = [], ly = [], rx = [], ry = [];
    for (let y = 0; y < height; y++) {
        let x = 0;
        while (x < width && !hit(x, y)) x++;
        if (x >= width) continue;
        while (lx.length > 1 && det(lx.at(-1), ly.at(-1), lx.at(-2), ly.at(-2), x, y) <= 0) { lx.pop(); ly.pop(); }
        lx.push(x); ly.push(y);
        // As in the original: with a fractional width the scan from the right may miss; the left point is kept then.
        for (let r = width - 1; r >= 0; r--) if (hit(r, y)) { x = r; break; }
        while (rx.length > 1 && det(rx.at(-1), ry.at(-1), rx.at(-2), ry.at(-2), x, y) >= 0) { rx.pop(); ry.pop(); }
        rx.push(x); ry.push(y);
    }
    const points = new Float32Array((lx.length + rx.length) * 2);
    const put = (i, x, y) => {
        points[i * 2] = 0.5 + (-x / width) - (1 / width / 2);
        points[(i * 2) + 1] = (y / height) - 0.5 + (1 / height / 2);
    };
    lx.forEach((x, i) => put(i, x, ly[i]));
    rx.forEach((x, i) => put(lx.length + i, x, ry[i]));
    return points;
};

const cache = new WeakMap();

/** Hull points in the drawable's unit space; empty when nothing is opaque. */
const hullFor = (silhouette, state) => {
    const {width, height} = state.costume;
    const shape = state.mask & SHAPE;
    const key = shape ? `${shape},${Array.prototype.join.call(state.fx)}` : '';
    const old = cache.get(silhouette);
    if (old && old.key === key && old.data === silhouette._colorData) return old.points;
    const points = buildHull(silhouette, width, height, state.mask, state.fx);
    cache.set(silhouette, {key, points, data: silhouette._colorData});
    return points;
};

/**
 * Writes the bounds scratch-render's getBounds would return into out, or with `slice` those of the
 * points at most that far below the highest.
 */
export const tightBounds = (state, silhouette, out, slice = 0) => {
    const points = state.visible && silhouette && state.costume.width && state.costume.height ? hullFor(silhouette, state) : null;
    if (!points || !points.length) return out.copy(state.bounds);
    const {m0, m1, m4, m5, m12, m13} = state.affine;
    let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity, lowest = -Infinity;
    if (slice) {
        for (let i = 0; i < points.length; i += 2) lowest = Math.max(lowest, Math.fround((points[i] * m1) + (points[i + 1] * m5) + m13));
        lowest -= slice;
    }
    for (let i = 0; i < points.length; i += 2) {
        const px = points[i], py = points[i + 1];
        const x = Math.fround((px * m0) + (py * m4) + m12), y = Math.fround((px * m1) + (py * m5) + m13);
        if (slice && y <= lowest) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y > top) top = y;
        if (y < bottom) bottom = y;
    }
    out.left = left; out.right = right; out.top = top; out.bottom = bottom;
    return out;
};
