// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this file,
// You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Rules ported from TurboWarp/scratch-vm src/engine/tw-interpolate.js.
import {TargetOffset as T} from './targets.js';

const GHOST = T.effects + (6 * 8);
const FIELDS = [T.x, T.y, T.direction, T.size, GHOST];
const RAD = Math.PI / 180;

export class Interpolator {
    constructor (runtime) {
        this.runtime = runtime;
        this.before = new Map();
    }

    // Called before a step: where everything was.
    remember () {
        this.before.clear();
        for (const target of this.runtime.targets) {
            if (target.isStage || !target.visible) continue;
            const {x, y, direction, size, costumeIndex, rotationStyle} = target;
            this.before.set(target, {x, y, direction, size, costumeIndex, rotationStyle, ghost: target.f64(GHOST)});
        }
    }

    // Draws the moment `time` (0 to 1) of the way through the last step. The project's own
    // numbers are put back before anything else runs.
    draw (time) {
        const {runtime, before} = this;
        if (runtime.held) return;
        const saved = [];
        for (const target of runtime.targets) {
            const old = before.get(target);
            if (!old || !target.visible) continue;
            saved.push(target, FIELDS.map(offset => target.f64(offset)));
            this.move(target, old, time);
        }
        try {
            runtime.renderer.drawFrame(runtime.memory, runtime.cmdPtr, runtime.targetPointersBackToFront());
        } finally {
            for (let i = 0; i < saved.length; i += 2) {
                FIELDS.forEach((offset, k) => saved[i].setF64(offset, saved[i + 1][k]));
            }
        }
    }

    move (target, old, time) {
        const {x, y, direction, size} = target;
        const dx = x - old.x, dy = y - old.y;
        if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) {
            // Long jumps are meant to be instant.
            const box = target.approximateBounds();
            const reach = Math.min(240, Math.max(50, 1.5 * (box.right - box.left + box.top - box.bottom)));
            if (Math.hypot(dx, dy) < reach) {
                target.setF64(T.x, old.x + (dx * time));
                target.setF64(T.y, old.y + (dy * time));
            }
        }
        const ghost = target.f64(GHOST), dg = ghost - old.ghost;
        if (dg && Math.abs(dg) < 25) target.setF64(GHOST, old.ghost + (dg * time));

        if (old.costumeIndex !== target.costumeIndex) return;
        if (direction !== old.direction && target.rotationStyle === 0 && old.rotationStyle === 0 &&
            (direction % 90 !== 0 || old.direction % 90 !== 0)) {
            const a = direction * RAD, b = old.direction * RAD;
            target.setF64(T.direction, Math.atan2(
                (Math.sin(a) * time) + (Math.sin(b) * (1 - time)),
                (Math.cos(a) * time) + (Math.cos(b) * (1 - time))
            ) / RAD);
        }
        const flipped = target.rotationStyle === 1 && (direction < 0) !== (old.direction < 0);
        if (!flipped && size !== old.size && Math.abs(size - old.size) < 100) {
            target.setF64(T.size, old.size + ((size - old.size) * time));
        }
    }
}

export default Interpolator;
