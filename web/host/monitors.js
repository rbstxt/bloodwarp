// Scratch-style variable and list monitors backed directly by wasm memory.

const ROW_HEIGHT = 16;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class Monitors {
    constructor (runtime, container) {
        this.runtime = runtime;
        this.container = container;
        this.items = new Map();
        container.classList.add('bw-monitors');
    }

    install (monitorInfo = []) {
        this.container.textContent = '';
        this.items.clear();
        for (const monitor of monitorInfo) {
            const item = this.create(monitor);
            if (item) this.items.set(monitor.id, item);
        }
        this.update(true);
    }

    create (monitor) {
        const target = this.findTarget(monitor);
        if (!target) return null;
        const isList = monitor.mode === 'list' || monitor.opcode === 'data_listcontents';
        const entry = isList ? this.findList(target, monitor) : this.findVariable(target, monitor);
        if (!entry) return null;
        const el = document.createElement('div');
        el.className = `bw-monitor bw-monitor-${monitor.mode || 'default'}${isList ? ' bw-monitor-list' : ''}`;
        el.style.left = `${clamp((+monitor.x || 0) / this.runtime.stageWidth * 100, 0, 100)}%`;
        el.style.top = `${clamp((+monitor.y || 0) / this.runtime.stageHeight * 100, 0, 100)}%`;
        if (+monitor.width > 0) el.style.width = `${+monitor.width}px`;
        if (+monitor.height > 0) el.style.height = `${+monitor.height}px`;

        let label = null, valueEl = null, slider = null, rows = null;
        if (isList) {
            const title = document.createElement('div');
            title.className = 'bw-monitor-list-title';
            title.textContent = entry.name;
            rows = document.createElement('div');
            rows.className = 'bw-monitor-list-rows';
            const space = document.createElement('div');
            space.className = 'bw-monitor-list-space';
            rows.append(space);
            el.append(title, rows);
        } else if (monitor.mode === 'large') {
            valueEl = document.createElement('div');
            valueEl.className = 'bw-monitor-large-value';
            el.append(valueEl);
        } else {
            label = document.createElement('span');
            label.className = 'bw-monitor-label';
            label.textContent = entry.name;
            valueEl = document.createElement('span');
            valueEl.className = 'bw-monitor-value';
            el.append(label, valueEl);
            if (monitor.mode === 'slider') {
                slider = document.createElement('input');
                slider.type = 'range';
                slider.min = monitor.sliderMin ?? 0;
                slider.max = monitor.sliderMax ?? 100;
                slider.step = monitor.isDiscrete === false ? 'any' : '1';
                slider.className = 'bw-monitor-slider';
                slider.addEventListener('input', () => {
                    target.writeVariable(entry, +slider.value);
                    this.update(true);
                });
                el.append(slider);
            }
        }
        this.container.append(el);
        return {monitor, target, entry, isList, el, valueEl, slider, rows, last: null, visible: !!monitor.visible};
    }

    findTarget (monitor) {
        if (!monitor.spriteName) return this.runtime.getTargetForStage();
        return this.runtime.getSpriteTargetByName(monitor.spriteName);
    }

    findVariable (target, monitor) {
        return target.variableById(monitor.id) || target.variableByName(monitor.params && (monitor.params.VARIABLE || monitor.params.var) || '');
    }

    findList (target, monitor) {
        return target.listById(monitor.id) || (target.info.lists || []).find(list => list.name === (monitor.params && monitor.params.LIST));
    }

    format (value) {
        if (typeof value === 'number') {
            if (Number.isInteger(value)) return String(value);
            return String(Math.round(value * 1e6) / 1e6);
        }
        return String(value);
    }

    setVisible (id, visible) {
        const item = this.items.get(id);
        if (!item) return;
        item.visible = !!visible;
        item.monitor.visible = !!visible;
        this.update(true);
    }

    targetDisposed () {
        // Original targets own monitors, so clones never need monitor migration here.
    }

    // Lists can hold 200,000 items, so only the rows in view are read and kept in the page.
    updateList (item, force) {
        const {rows, target, entry} = item;
        const length = target.listLength(entry);
        const first = Math.min(Math.floor(rows.scrollTop / ROW_HEIGHT), Math.max(0, length - 1));
        const count = Math.min(length - first, item.rowsInView ||= Math.ceil(rows.clientHeight / ROW_HEIGHT) + 1);
        const values = target.readListItems(entry, first, count);
        const key = `${length}:${first}:${values.map(value => this.format(value)).join('\u0001')}`;
        if (!force && key === item.last) return;
        item.last = key;
        rows.children[0].style.height = `${length * ROW_HEIGHT}px`;
        while (rows.children.length - 1 < count) {
            const row = document.createElement('div');
            row.className = 'bw-monitor-list-row';
            row.append(document.createElement('span'), document.createElement('span'));
            rows.append(row);
        }
        while (rows.children.length - 1 > count) rows.lastChild.remove();
        for (let i = 0; i < count; i++) {
            const row = rows.children[i + 1];
            row.style.top = `${(first + i) * ROW_HEIGHT}px`;
            row.children[0].textContent = String(first + i + 1);
            row.children[1].textContent = this.format(values[i]);
        }
    }

    update (force = false) {
        if (!this.items.size) return;
        for (const item of this.items.values()) {
            if (item.shown !== item.visible) {
                item.shown = item.visible;
                item.el.style.display = item.visible ? '' : 'none';
            }
            if (!item.visible) continue;
            if (item.isList) {
                this.updateList(item, force);
                continue;
            }
            const value = item.target.readVariable(item.entry);
            const text = this.format(value);
            if (!force && text === item.last) continue;
            item.last = text;
            item.valueEl.textContent = text;
            if (item.slider && document.activeElement !== item.slider) item.slider.value = text;
        }
    }
}

export default Monitors;
