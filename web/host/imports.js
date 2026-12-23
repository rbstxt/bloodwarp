// Implementations of every h.* host import used by compiled projects.

const wrapClamp = (n, min, max) => {
    const range = max - min + 1;
    return min + ((((n - min) % range) + range) % range);
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const keyArgToScratch = value => {
    if (typeof value === 'number') {
        if (value >= 48 && value <= 90) return String.fromCharCode(value);
        switch (value) {
        case 32: return 'space';
        case 37: return 'left arrow';
        case 38: return 'up arrow';
        case 39: return 'right arrow';
        case 40: return 'down arrow';
        }
    }
    value = String(value);
    const specials = new Set(['space', 'left arrow', 'up arrow', 'right arrow', 'down arrow', 'enter', 'backspace', 'delete', 'shift', 'caps lock', 'scroll lock', 'control', 'escape', 'insert', 'home', 'end', 'page up', 'page down']);
    if (value.length > 1 && specials.has(value)) return value;
    if (value.length > 1) value = value[0];
    if (value === ' ') return 'space';
    if (value === '\r') return 'enter';
    if (value === '\u001b') return 'escape';
    return value.toUpperCase();
};

export function createHostImports (runtime) {
    const V = runtime.values;
    const rt = runtime.rt;
    const js = bits => V.bitsToJS(bits);
    const str = bits => String(js(bits));
    const target = ptr => runtime.targetFromPtr(ptr | 0);
    // Volume and sound effect blocks return Promise.resolve() in scratch-vm, which costs one
    // frame. Without the misc limits they only ask for a redraw.
    const nextFrame = () => {
        if (runtime.miscLimits) return runtime.allocateHandle({sleepUntil: -Infinity, first: true});
        runtime.requestRedraw();
        return 0;
    };
    const threadHandle = threads => threads.length ? runtime.allocateHandle({threads}) : 0;

    const findSoundIndex = (targetObject, name) => {
        const sounds = targetObject.getSounds();
        if (!sounds.length) return -1;
        name = String(name);
        for (let i = 0; i < sounds.length; i++) if (sounds[i].name === name) return i;
        const oneIndexed = parseInt(name, 10);
        if (!Number.isNaN(oneIndexed)) return wrapClamp(oneIndexed - 1, 0, sounds.length - 1);
        return -1;
    };

    const colorArgs = mask => {
        runtime.flushPenForReadback();
        return [runtime.memory, runtime.cmdPtr, runtime.targetPointersBackToFront(), mask];
    };

    return {
        now: () => runtime.dateNow(),
        days: () => {
            const msPerDay = 24 * 60 * 60 * 1000;
            const start = new Date(2000, 0, 1);
            const today = new Date(runtime.dateNow());
            const dstAdjust = today.getTimezoneOffset() - start.getTimezoneOffset();
            let ms = today.valueOf() - start.valueOf();
            ms += (today.getTimezoneOffset() - dstAdjust) * 60 * 1000;
            return ms / msPerDay;
        },
        // The builtins themselves, not wrappers: V8 then compiles these calls directly.
        sin: Math.sin, cos: Math.cos, asin: Math.asin, acos: Math.acos, atan: Math.atan,
        ln: Math.log, log10: Math.log10, exp: Math.exp, pow: Math.pow,
        tan: angle => {
            switch (angle % 360) {
            case -270: case 90: return Infinity;
            case -90: case 270: return -Infinity;
            }
            return Math.round(Math.tan((Math.PI * angle) / 180) * 1e10) / 1e10;
        },
        random: () => runtime.random(),

        key: value => runtime.input.isKeyDown(keyArgToScratch(js(value))) ? 1 : 0,

        broadcast: (ptr, value, wait) => {
            const name = str(value);
            const started = runtime.startHats('broadcast', {BROADCAST_OPTION: name});
            return wait ? threadHandle(started) : 0;
        },
        busy: handle => runtime.handleBusy(handle | 0),

        ask: (ptr, value) => {
            const t = target(ptr);
            if (!t) return 0;
            const ask = runtime.enqueueAsk(t, str(value));
            return runtime.allocateHandle({ask});
        },

        clone: (ptr, value) => {
            const self = target(ptr);
            if (!self) return;
            const name = str(value);
            const cloneSource = name === '_myself_' ? self : runtime.getSpriteTargetByName(name);
            if (cloneSource) cloneSource.makeClone();
        },
        delete_clone: ptr => {
            const t = target(ptr);
            if (!t || t.isOriginal) return 0;
            runtime.disposeTarget(t, runtime.scheduler.activeThread);
            return 1;
        },
        stop_others: ptr => {
            const t = target(ptr);
            if (t) runtime.stopForTarget(t, runtime.scheduler.activeThread);
        },
        stop_all: () => runtime.stopAll(),

        touching: (ptr, value) => runtime.touchingObject(target(ptr), str(value)) ? 1 : 0,
        touching_color: (ptr, value) => {
            const t = target(ptr);
            if (!t || !runtime.renderer || !runtime.renderer.touchingColor) return 0;
            const rgb = V.rgb(value);
            const [memory, cmdPtr, targets] = colorArgs(null);
            return runtime.renderer.touchingColor(memory, cmdPtr, t.ptr, targets, rgb, null) ? 1 : 0;
        },
        color_touching: (ptr, targetColor, maskColor) => {
            const t = target(ptr);
            if (!t || !runtime.renderer || !runtime.renderer.touchingColor) return 0;
            const rgb = V.rgb(targetColor);
            const mask = V.rgb(maskColor);
            const [memory, cmdPtr, targets] = colorArgs(mask);
            return runtime.renderer.touchingColor(memory, cmdPtr, t.ptr, targets, rgb, mask) ? 1 : 0;
        },

        distance: (ptr, value) => {
            const t = target(ptr);
            if (!t || t.isStage) return 10000;
            const name = str(value);
            let x, y;
            if (name === '_mouse_') {
                x = runtime.input.mouseX;
                y = runtime.input.mouseY;
            } else {
                const other = runtime.getSpriteTargetByName(name);
                if (!other) return 10000;
                x = other.x;
                y = other.y;
            }
            const dx = t.x - x, dy = t.y - y;
            return Math.sqrt(dx * dx + dy * dy);
        },

        goto: (ptr, value) => {
            const t = target(ptr);
            if (!t) return;
            const name = str(value);
            let x, y;
            if (name === '_mouse_') {
                x = runtime.input.mouseX;
                y = runtime.input.mouseY;
            } else if (name === '_random_') {
                x = Math.round(runtime.stageWidth * (runtime.random() - 0.5));
                y = Math.round(runtime.stageHeight * (runtime.random() - 0.5));
            } else {
                const other = runtime.getSpriteTargetByName(name);
                if (!other) return;
                x = other.x;
                y = other.y;
            }
            rt.rt_goto(t.ptr, x, y);
        },

        towards: (ptr, value) => {
            const t = target(ptr);
            if (!t) return;
            const name = str(value);
            if (name === '_random_') {
                rt.rt_dir(t.ptr, Math.round(runtime.random() * 360) - 180);
                return;
            }
            let x, y;
            if (name === '_mouse_') {
                x = runtime.input.mouseX;
                y = runtime.input.mouseY;
            } else {
                const other = runtime.getSpriteTargetByName(name);
                if (!other) return;
                x = other.x;
                y = other.y;
            }
            const dx = x - t.x, dy = y - t.y;
            rt.rt_dir(t.ptr, 90 - Math.atan2(dy, dx) * 180 / Math.PI);
        },

        backdrop: (ptr, value, wait) => {
            const stage = runtime.getTargetForStage();
            if (!stage) return 0;
            const requested = js(value);
            if (typeof requested === 'string' && stage.getCostumeIndexByName(requested) === -1) {
                const count = stage.getCostumes().length;
                if (requested === 'next backdrop') {
                    rt.rt_costume_index(stage.ptr, stage.costumeIndex + 1);
                } else if (requested === 'previous backdrop') {
                    rt.rt_costume_index(stage.ptr, stage.costumeIndex - 1);
                } else if (requested === 'random backdrop' && count > 1) {
                    let index = Math.floor(runtime.random() * (count - 1));
                    if (index >= stage.costumeIndex) index++;
                    rt.rt_costume_index(stage.ptr, index);
                } else {
                    rt.rt_costume(stage.ptr, value);
                }
            } else {
                rt.rt_costume(stage.ptr, value);
            }
            const costume = stage.currentCostume || {};
            const started = runtime.startHats('backdrop', {BACKDROP: costume.name || ''});
            runtime.requestRedraw();
            return wait ? threadHandle(started) : 0;
        },

        sound: (ptr, value, wait) => {
            const t = target(ptr);
            if (!t || !runtime.audio) return 0;
            const index = findSoundIndex(t, str(value));
            if (index < 0) return 0;
            const player = runtime.audio.play(t, t.infoIndex, index);
            if (!player) return 0;
            player.waiting = !!wait;
            return wait ? runtime.allocateHandle({player}) : 0;
        },
        sound_stop: () => {
            if (runtime.audio) runtime.audio.stopAll();
        },
        sound_effect: (ptr, which, value, change) => {
            const t = target(ptr);
            if (!t) return 0;
            const name = (which | 0) === 0 ? 'pitch' : 'pan';
            let next = +value + (change ? t.soundEffects[name] : 0);
            const limits = runtime.miscLimits ?
                (name === 'pitch' ? [-360, 360] : [-100, 100]) :
                (name === 'pitch' ? [-1000, 1000] : [-100, 100]);
            t.soundEffects[name] = clamp(next, limits[0], limits[1]);
            if (runtime.audio) runtime.audio.updateTarget(t);
            return nextFrame();
        },
        sound_effects_clear: ptr => {
            const t = target(ptr);
            if (t && runtime.audio) runtime.audio.clearEffects(t);
        },
        volume: (ptr, value, change) => {
            const t = target(ptr);
            if (!t) return 0;
            const next = clamp((change ? t.volume : 0) + +value, 0, 100);
            t.setVolume(next);
            if (runtime.audio) runtime.audio.updateTarget(t);
            return nextFrame();
        },

        of: (objectValue, propertyValue, ptr) => {
            const objectName = str(objectValue);
            const property = str(propertyValue);
            const object = objectName === '_stage_' ? runtime.getTargetForStage() : runtime.getSpriteTargetByName(objectName);
            const self = target(ptr);
            let result = 0;
            if (object) {
                if (object.isStage) {
                    if (property === 'background #' || property === 'backdrop #') result = object.costumeIndex + 1;
                    else if (property === 'backdrop name') result = object.currentCostume.name || '';
                    else if (property === 'volume') result = object.volume;
                    else {
                        const variable = object.variableByName(property);
                        if (variable) result = object.readVariable(variable);
                    }
                } else {
                    if (property === 'x position') result = object.x;
                    else if (property === 'y position') result = object.y;
                    else if (property === 'direction') result = object.direction;
                    else if (property === 'costume #') result = object.costumeIndex + 1;
                    else if (property === 'costume name') result = object.currentCostume.name || '';
                    else if (property === 'size') result = object.size;
                    else if (property === 'volume') result = object.volume;
                    else {
                        const variable = object.variableByName(property);
                        if (variable) result = object.readVariable(variable);
                    }
                }
            } else if (self) {
                result = 0;
            }
            return V.jsToBits(result);
        },

        layer: (ptr, mode, amount) => runtime.layer(target(ptr), mode | 0, +amount),
        monitor: (ptr, idValue, visible) => {
            if (runtime.monitors && runtime.monitors.setVisible) runtime.monitors.setVisible(str(idValue), !!visible);
        },
        say: (ptr, value, think) => {
            const t = target(ptr);
            if (!t || !runtime.renderer || !runtime.renderer.setBubble) return;
            const raw = js(value);
            let text = raw;
            if (typeof raw === 'number' && Math.abs(raw) >= 0.01 && raw % 1 !== 0) text = raw.toFixed(2);
            text = String(text).substr(0, 330);
            if (text === '') text = null;
            runtime.renderer.setBubble(t.ptr, text, !!think);
            runtime.bubbleState.set(t.ptr, {text, think: !!think});
        },
        drag: (ptr, draggable) => {
            const t = target(ptr);
            if (t) t.setDraggable(!!draggable);
        },
        current: which => {
            const date = new Date();
            switch (which | 0) {
            case 0: return date.getFullYear();
            case 1: return date.getMonth() + 1;
            case 2: return date.getDate();
            case 3: return date.getDay() + 1;
            case 4: return date.getHours();
            case 5: return date.getMinutes();
            case 6: return date.getSeconds();
            }
            return 0;
        },
        timer_reset: () => runtime.resetProjectTimer(),
        sleep: seconds => {
            const duration = Math.max(0, +seconds * 1000);
            return runtime.allocateHandle({sleepUntil: runtime.dateNow() + duration, first: true});
        },
        unsay: (ptr, value) => {
            const t = target(ptr);
            if (!t || !runtime.renderer || !runtime.renderer.setBubble) return;
            // The compiler supplies the original message rather than a bubble usage id.
            // Clearing unconditionally is wrong when another say/think replaced it; the
            // closest implementable rule is to clear only when the current text matches.
            const state = runtime.bubbleState && runtime.bubbleState.get(t.ptr);
            const raw = js(value);
            let expected = raw;
            if (typeof raw === 'number' && Math.abs(raw) >= 0.01 && raw % 1 !== 0) expected = raw.toFixed(2);
            expected = String(expected).substr(0, 330);
            if (!state || state.text === expected) runtime.renderer.setBubble(t.ptr, null, false);
        },
        last_key: () => V.allocateString(runtime.input.lastKeyPressed || ''),
        loudness: () => runtime.audio ? runtime.audio.getLoudness() : -1,
        online: () => runtime.env.online() ? 1 : 0,
        user_id: () => V.allocateString(runtime.env.userId ? runtime.env.userId() : '')
    };
}

export default createHostImports;
