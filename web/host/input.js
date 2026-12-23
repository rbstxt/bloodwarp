// Keyboard and mouse input, following scratch-vm src/io/keyboard.js and mouse.js.

const SPECIAL_KEY_INDEX = {
    'left arrow': 128,
    'up arrow': 129,
    'right arrow': 130,
    'down arrow': 131,
    'enter': 132,
    'backspace': 133,
    'delete': 134,
    'shift': 135,
    'caps lock': 136,
    'scroll lock': 137,
    'control': 138,
    'escape': 139,
    'insert': 140,
    'home': 141,
    'end': 142,
    'page up': 143,
    'page down': 144
};

export const domKeyToScratch = key => {
    key = String(key);
    switch (key) {
    case ' ': return 'space';
    case 'ArrowLeft': case 'Left': return 'left arrow';
    case 'ArrowUp': case 'Up': return 'up arrow';
    case 'ArrowRight': case 'Right': return 'right arrow';
    case 'ArrowDown': case 'Down': return 'down arrow';
    case 'Enter': return 'enter';
    case 'Backspace': return 'backspace';
    case 'Delete': return 'delete';
    case 'Shift': return 'shift';
    case 'CapsLock': return 'caps lock';
    case 'ScrollLock': return 'scroll lock';
    case 'Control': return 'control';
    case 'Escape': return 'escape';
    case 'Insert': return 'insert';
    case 'Home': return 'home';
    case 'End': return 'end';
    case 'PageUp': return 'page up';
    case 'PageDown': return 'page down';
    }
    if (key.length > 1) return '';
    return key;
};

export const keyIndex = key => {
    if (key === 'any') return 0;
    key = String(key);
    if (SPECIAL_KEY_INDEX[key] !== undefined) return SPECIAL_KEY_INDEX[key];
    if (key === 'space') return 32;
    if (key.length > 1) key = key[0];
    if (key === ' ') return 32;
    if (key === '\r') return SPECIAL_KEY_INDEX.enter;
    if (key === '\u001b') return SPECIAL_KEY_INDEX.escape;
    const code = key.toUpperCase().charCodeAt(0);
    return code >= 0 && code < 256 ? code : 0;
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round3 = n => Math.round(n * 1000) / 1000;

export class Input {
    constructor (runtime) {
        this.runtime = runtime;
        this.keys = new Set();
        this.lastKeyPressed = '';
        // The stage pixel under the pointer, which may lie off the stage. scratch-vm leaves an unmoved
        // pointer in the top left corner here, though the mouse x and y blocks report 0.
        this.pointerX = -runtime.stageWidth / 2;
        this.pointerY = runtime.stageHeight / 2;
        this.scratchXRaw = 0;
        this.scratchYRaw = 0;
        this.isDown = false;
        this.dragTarget = null;
        this.dragMoved = false;
    }

    io () { return this.runtime.ioPtr; }

    writeMouse () {
        const rt = this.runtime;
        const x = rt.miscLimits ? Math.round(this.scratchXRaw) : round3(this.scratchXRaw);
        const y = rt.miscLimits ? Math.round(this.scratchYRaw) : round3(this.scratchYRaw);
        rt.values.writeF64(this.io() + 0, x);
        rt.values.writeF64(this.io() + 8, y);
    }

    key (domKey, down) {
        const cased = domKeyToScratch(domKey);
        const scratch = cased.length === 1 ? cased.toUpperCase() : cased;
        if (!scratch) return;
        if (down) this.lastKeyPressed = cased;
        const index = keyIndex(scratch);
        const had = this.keys.has(scratch);
        if (down && !had) this.keys.add(scratch);
        if (!down && had) this.keys.delete(scratch);
        this.updateKeyByte(scratch);
        if (down) {
            this.runtime.startHats('key', scratch);
            this.runtime.startHats('key', 'any');
        }
    }

    updateKeyByte (scratch) {
        const index = keyIndex(scratch);
        if (!index && scratch !== 'any') return;
        this.runtime.values.u8[this.io() + 128 + index] = this.keys.has(scratch) ? 1 : 0;
        this.runtime.values.u8[this.io() + 128] = this.keys.size ? 1 : 0;
    }

    isKeyDown (scratch) {
        if (scratch === 'any') return this.keys.size > 0;
        scratch = String(scratch);
        if (scratch.length > 1 && SPECIAL_KEY_INDEX[scratch] === undefined) scratch = scratch[0];
        if (scratch === ' ') scratch = 'space';
        if (scratch.length === 1) scratch = scratch.toUpperCase();
        return this.keys.has(scratch);
    }

    clearKeys () {
        for (const key of [...this.keys]) {
            this.keys.delete(key);
            this.updateKeyByte(key);
        }
        this.runtime.values.u8.fill(0, this.io() + 128, this.io() + 256);
    }

    mouseCanvas (x, y, isDown, canvasWidth = this.runtime.stageWidth, canvasHeight = this.runtime.stageHeight, extra = {}) {
        const rt = this.runtime;
        this.pointerX = Math.floor(rt.stageWidth * ((x / canvasWidth) - 0.5));
        this.pointerY = Math.ceil(rt.stageHeight * (0.5 - (y / canvasHeight)));
        this.scratchXRaw = clamp(rt.stageWidth * ((x / canvasWidth) - 0.5), -rt.stageWidth / 2, rt.stageWidth / 2);
        this.scratchYRaw = clamp(-rt.stageHeight * ((y / canvasHeight) - 0.5), -rt.stageHeight / 2, rt.stageHeight / 2);
        this.writeMouse();
        if (typeof isDown === 'undefined') {
            this.updateDrag();
            return;
        }
        const previous = this.isDown;
        this.isDown = !!isDown;
        rt.values.writeI32(this.io() + 16, this.isDown ? 1 : 0);
        if (previous === this.isDown) return;
        if (extra.wasDragged) return;
        if (!(x > 0 && x < canvasWidth && y > 0 && y < canvasHeight)) return;
        const picked = this.pick(x, y);
        if (this.isDown) {
            if (picked && picked.draggable && !picked.isStage) {
                this.dragTarget = picked;
                picked.dragging = true;
                this.dragMoved = false;
            } else if (picked) {
                rt.startHats('click', null, picked);
            }
        } else {
            const dragged = this.dragTarget;
            if (dragged) {
                dragged.dragging = false;
                this.dragTarget = null;
                if (!this.dragMoved && picked === dragged) rt.startHats('click', null, dragged);
            }
        }
        this.updateDrag();
    }

    mouseScratch (x, y, isDown) {
        const w = this.runtime.stageWidth, h = this.runtime.stageHeight;
        this.mouseCanvas((x / w + 0.5) * w, (-y / h + 0.5) * h, isDown, w, h);
    }

    updateDrag () {
        const target = this.dragTarget;
        if (!target || target.disposed) return;
        if (target.x !== this.mouseX || target.y !== this.mouseY) this.dragMoved = true;
        // Drags are forced in scratch-vm and bypass script motion while active.
        this.runtime.rt.rt_goto(target.ptr, this.mouseX, this.mouseY);
    }

    get mouseX () { this.runtime.values.refresh(); return this.runtime.values.readF64(this.io() + 0); }
    get mouseY () { this.runtime.values.refresh(); return this.runtime.values.readF64(this.io() + 8); }

    pick (canvasX, canvasY) {
        const rt = this.runtime;
        if (!rt.renderer || !rt.renderer.pick) return rt.getTargetForStage();
        // The host renderer contract uses Scratch coordinates for geometric queries.
        // Renderer target arrays are back-to-front everywhere in the host contract;
        // pick walks them in reverse and returns an index into this same array.
        const ptrs = rt.targetPointersBackToFront();
        const index = rt.renderer.pick(rt.memory, this.pointerX, this.pointerY, ptrs) | 0;
        return rt.targetByPtr.get(ptrs[index]) || rt.getTargetForStage();
    }
}

export default Input;
