// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this file,
// You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Rules ported from TurboWarp/scratch-vm src/engine/tw-interpolate.js.
//
// Shows sprites on their way between two steps. After a step it lists the sprites that moved, and
// each picture touches only those: nothing is allocated, and a scene at rest costs nothing at all.
import {TargetOffset as T} from './targets.js';

const RAD = Math.PI / 180;
// 64-bit words from the start of a target.
const X = T.x >> 3, Y = T.y >> 3, DIRECTION = T.direction >> 3, SIZE = T.size >> 3, GHOST = (T.effects >> 3) + 6;
// One row of `before`: x, y, direction, size, ghost, costume, rotation style.
const ROW = 7;
// One row of `moves`: the target's first word, which of its numbers move, and then from and to of each.
const MOVE = 12;
const PLACE = 1, TURN = 2, SCALE = 4, FADE = 8;

export class Interpolator {
    constructor (runtime) {
        this.runtime = runtime;
        this.before = new Float64Array(64 * ROW);
        this.rows = new Map();
        this.moves = new Float64Array(64 * MOVE);
        this.count = 0;
        // Whether the picture shows the end of the last step.
        this.arrived = true;
        // Whether the last picture was left out because the GPU had not caught up.
        this.behind = false;
    }

    // Called before a step: where everything is.
    remember () {
        const {runtime, rows} = this, {values, targets} = runtime;
        values.refresh();
        const {f64, i32} = values;
        rows.clear();
        if (this.before.length < targets.length * ROW) this.before = new Float64Array(targets.length * ROW * 2);
        const before = this.before;
        let at = 0;
        for (const target of targets) {
            const word = target.ptr >> 3, half = target.ptr >> 2;
            if (target.isStage || !i32[half + (T.visible >> 2)]) continue;
            before[at] = f64[word + X];
            before[at + 1] = f64[word + Y];
            before[at + 2] = f64[word + DIRECTION];
            before[at + 3] = f64[word + SIZE];
            before[at + 4] = f64[word + GHOST];
            before[at + 5] = i32[half + (T.costume >> 2)];
            before[at + 6] = i32[half + (T.rotationStyle >> 2)];
            rows.set(target, at);
            at += ROW;
        }
    }

    // Called after a step: what has moved, and how.
    compare () {
        const {runtime, rows, before} = this, {values} = runtime;
        values.refresh();
        const {f64, i32} = values;
        if (this.moves.length < rows.size * MOVE) this.moves = new Float64Array(rows.size * MOVE * 2);
        const moves = this.moves;
        // Where a step cut the last movement short, the end of it was never shown.
        if (!this.arrived) runtime.undrawn = true;
        let at = 0;
        for (const target of runtime.targets) {
            const row = rows.get(target);
            if (row === undefined) continue;
            const word = target.ptr >> 3, half = target.ptr >> 2;
            const x = f64[word + X], y = f64[word + Y], direction = f64[word + DIRECTION], size = f64[word + SIZE], ghost = f64[word + GHOST];
            const x0 = before[row], y0 = before[row + 1], direction0 = before[row + 2], size0 = before[row + 3], ghost0 = before[row + 4];
            if ((x === x0 && y === y0 && direction === direction0 && size === size0 && ghost === ghost0) ||
                !i32[half + (T.visible >> 2)]) continue;
            let kinds = 0;
            const far = Math.hypot(x - x0, y - y0);
            // Long jumps are meant to be instant. No sprite reaches less than 50, so few need their size known.
            if ((Math.abs(x - x0) > 0.1 || Math.abs(y - y0) > 0.1) && (far < 50 || far < this.reach(target))) kinds = PLACE;
            if (ghost !== ghost0 && Math.abs(ghost - ghost0) < 25) kinds |= FADE;
            const style = i32[half + (T.rotationStyle >> 2)];
            if (i32[half + (T.costume >> 2)] === before[row + 5]) {
                // Quarter turns are meant to be instant too.
                if (direction !== direction0 && style === 0 && before[row + 6] === 0 &&
                    (direction % 90 !== 0 || direction0 % 90 !== 0)) kinds |= TURN;
                const flipped = style === 1 && (direction < 0) !== (direction0 < 0);
                if (size !== size0 && !flipped && Math.abs(size - size0) < 100) kinds |= SCALE;
            }
            if (!kinds) continue;
            moves[at] = word;
            moves[at + 1] = kinds;
            moves[at + 2] = x0; moves[at + 3] = x;
            moves[at + 4] = y0; moves[at + 5] = y;
            moves[at + 6] = direction0; moves[at + 7] = direction;
            moves[at + 8] = size0; moves[at + 9] = size;
            moves[at + 10] = ghost0; moves[at + 11] = ghost;
            at += MOVE;
        }
        this.count = at / MOVE;
        this.arrived = at === 0;
    }

    reach (target) {
        const box = target.approximateBounds();
        return Math.min(240, Math.max(50, 1.5 * (box.right - box.left + box.top - box.bottom)));
    }

    // Draws the moment `time` (0 to 1) of the way through the last step. True if it drew.
    draw (time) {
        const {runtime} = this, {renderer} = runtime;
        if (runtime.held || !renderer) return false;
        if (this.arrived && !runtime.undrawn && !renderer.penChanged && renderer.stale === false) return false;
        // A picture on top of ones still waiting would only make all of them late.
        this.behind = !!renderer.isBehind && renderer.isBehind();
        if (this.behind) return false;
        if (time >= 1) this.arrived = true;
        const moving = !this.arrived;
        if (moving) this.place(time);
        try {
            renderer.drawFrame(runtime.memory, runtime.cmdPtr, runtime.targetPointersBackToFront());
        } finally {
            // The project's own numbers are put back before anything else runs.
            if (moving) this.putBack();
        }
        runtime.undrawn = false;
        if (renderer.submit) renderer.submit();
        return true;
    }

    place (time) {
        const {moves} = this, {values} = this.runtime;
        values.refresh();
        const f64 = values.f64, rest = 1 - time, whole = this.runtime.renderer.hq === false;
        for (let at = 0, end = this.count * MOVE; at < end; at += MOVE) {
            const word = moves[at];
            // Between steps the green flag, or somebody dragging it, may have moved the sprite or removed
            // it. What holds other numbers now is left alone, for good.
            if (f64[word + X] !== moves[at + 3] || f64[word + Y] !== moves[at + 5] || f64[word + DIRECTION] !== moves[at + 7] ||
                f64[word + SIZE] !== moves[at + 9] || f64[word + GHOST] !== moves[at + 11]) moves[at + 1] = 0;
            const kinds = moves[at + 1];
            if (kinds & PLACE) {
                const x = moves[at + 2] + ((moves[at + 3] - moves[at + 2]) * time);
                const y = moves[at + 4] + ((moves[at + 5] - moves[at + 4]) * time);
                // The renderer rounds like this too. Done here, a picture that would come out the same
                // as the last one is not drawn.
                f64[word + X] = whole ? Math.round(x) : x;
                f64[word + Y] = whole ? Math.round(y) : y;
            }
            if (kinds & TURN) {
                const a = moves[at + 7] * RAD, b = moves[at + 6] * RAD;
                f64[word + DIRECTION] = Math.atan2(
                    (Math.sin(a) * time) + (Math.sin(b) * rest),
                    (Math.cos(a) * time) + (Math.cos(b) * rest)
                ) / RAD;
            }
            if (kinds & SCALE) f64[word + SIZE] = moves[at + 8] + ((moves[at + 9] - moves[at + 8]) * time);
            if (kinds & FADE) f64[word + GHOST] = moves[at + 10] + ((moves[at + 11] - moves[at + 10]) * time);
        }
    }

    putBack () {
        const {moves} = this, f64 = this.runtime.values.f64;
        for (let at = 0, end = this.count * MOVE; at < end; at += MOVE) {
            if (!moves[at + 1]) continue;
            const word = moves[at];
            f64[word + X] = moves[at + 3];
            f64[word + Y] = moves[at + 5];
            f64[word + DIRECTION] = moves[at + 7];
            f64[word + SIZE] = moves[at + 9];
            f64[word + GHOST] = moves[at + 11];
        }
    }
}

export default Interpolator;
