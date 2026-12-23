// Which parts of a costume have anything to see. Movies stack hundreds of large, mostly empty
// costumes in one frame; painting only the parts that show saves most of the GPU's work.

const SIZE = 256; // the costume is examined at this size
const CELLS = 16;
const MARGIN = 2; // pixels of that size: rounding and smoothing at the edges
const MOST = 12; // rectangles per costume; past this the plain box is cheaper

let canvas = null;

/** Rectangles as [left, top, right, bottom] flattened, in 0 to 1 of the costume's texture. */
export const findCover = costume => {
    const {width, height, type, source} = costume;
    const scale = Math.min(type === 'bitmap' ? 1 : Infinity, SIZE / Math.max(width, height));
    // Shrinking a bitmap could lose single dots, so bitmaps are read at full size.
    const w = Math.max(1, type === 'bitmap' ? costume.pixelWidth : Math.floor(width * scale));
    const h = Math.max(1, type === 'bitmap' ? costume.pixelHeight : Math.floor(height * scale));
    canvas ||= document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    if (type !== 'bitmap') context.setTransform(scale, 0, 0, scale, 0, 0);
    context.drawImage(source, 0, 0);
    const data = new Uint32Array(context.getImageData(0, 0, w, h).data.buffer);

    const filled = new Uint8Array(CELLS * CELLS);
    let left = w, right = -1, top = h, bottom = -1;
    const cell = (value, size) => Math.max(0, Math.min(CELLS - 1, Math.floor(value * CELLS / size)));
    for (let y = 0; y < h; y++) {
        const y0 = cell(y - MARGIN, h) * CELLS, y1 = cell(y + 1 + MARGIN, h) * CELLS;
        for (let x = 0; x < w; x++) {
            if (data[(y * w) + x] >>> 24 === 0) continue;
            if (x < left) left = x;
            if (x > right) right = x;
            if (y < top) top = y;
            bottom = y;
            const x0 = cell(x - MARGIN, w), x1 = cell(x + 1 + MARGIN, w);
            filled[y0 + x0] = filled[y0 + x1] = filled[y1 + x0] = filled[y1 + x1] = 1;
        }
    }
    if (right < 0) return {box: [], cells: [], filled};
    const kept = filled.slice();
    const box = [
        Math.max(0, (left - MARGIN) / w), Math.max(0, (top - MARGIN) / h),
        Math.min(1, (right + 1 + MARGIN) / w), Math.min(1, (bottom + 1 + MARGIN) / h)
    ];

    // Merge filled cells into rectangles: along the row, then down while the whole row matches.
    const cells = [];
    let area = 0;
    for (let y = 0; y < CELLS; y++) {
        for (let x = 0; x < CELLS; x++) {
            if (!filled[(y * CELLS) + x]) continue;
            let x1 = x, y1 = y + 1;
            while (x1 < CELLS && filled[(y * CELLS) + x1]) x1++;
            const whole = () => { for (let i = x; i < x1; i++) if (!filled[(y1 * CELLS) + i]) return false; return true; };
            while (y1 < CELLS && whole()) y1++;
            for (let j = y; j < y1; j++) filled.fill(0, (j * CELLS) + x, (j * CELLS) + x1);
            const rect = [Math.max(x / CELLS, box[0]), Math.max(y / CELLS, box[1]), Math.min(x1 / CELLS, box[2]), Math.min(y1 / CELLS, box[3])];
            if (rect[2] <= rect[0] || rect[3] <= rect[1]) continue;
            cells.push(...rect);
            area += (rect[2] - rect[0]) * (rect[3] - rect[1]);
        }
    }
    const worth = cells.length <= MOST * 4 && area < (box[2] - box[0]) * (box[3] - box[1]) * 0.8;
    return {box, cells: worth ? cells : box, filled: kept};
};

/**
 * The box (as in findCover) that a costume's visible box fills once fisheye and whirl have moved it.
 * The shader asks, for each place on screen, which place of the costume shows there; this follows the
 * edge of the box the other way.
 */
export const moveBox = (box, fisheye, whirled) => {
    if (!box.length) return box;
    const [left, top, right, bottom] = box;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, far = 0, gap = 0, lastX = 0, lastY = 0;
    const steps = 24;
    for (let i = 0; i <= steps * 4; i++) {
        const side = Math.min(3, Math.floor(i / steps)), t = (i / steps) - side;
        let x = side === 0 ? left + ((right - left) * t) : side === 1 ? right : side === 2 ? right - ((right - left) * t) : left;
        let y = side === 0 ? top : side === 1 ? top + ((bottom - top) * t) : side === 2 ? bottom : bottom - ((bottom - top) * t);
        x = (x * 2) - 1; y = (y * 2) - 1; // from the middle, edges at 1
        const length = Math.hypot(x, y);
        if (fisheye !== 1 && length > 0 && length < 1) {
            const k = Math.pow(length, (1 / fisheye) - 1);
            x *= k; y *= k;
        }
        far = Math.max(far, Math.hypot(x, y));
        if (i) gap = Math.max(gap, Math.hypot(x - lastX, y - lastY));
        lastX = x; lastY = y;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    if (whirled) { // turns everything within reach of the middle, so any side can hold it
        x0 = Math.min(x0, -far); x1 = Math.max(x1, far); y0 = Math.min(y0, -far); y1 = Math.max(y1, far);
    }
    const slack = 0.01 + (gap / 2);
    const place = v => Math.max(0, Math.min(1, (v + 1) / 2));
    return [place(x0 - slack), place(y0 - slack), place(x1 + slack), place(y1 + slack)];
};

const GRID = 6;

/**
 * Splits `box` (already moved by the fisheye) into a grid and keeps the squares with something to
 * see. Neighbours share their corners exactly, so rotated pieces leave no gaps between them.
 */
export const gridCover = (cover, box, fisheye) => {
    if (!box.length) return box;
    const {filled} = cover, parts = [];
    const lines = [0, 1].map(axis => Array.from({length: GRID + 1}, (_, i) => box[axis] + ((box[axis + 2] - box[axis]) * i / GRID)));
    const cell = v => Math.max(0, Math.min(CELLS - 1, Math.floor(v * CELLS)));
    for (let j = 0; j < GRID; j++) {
        for (let i = 0; i < GRID; i++) {
            const left = lines[0][i], right = lines[0][i + 1], top = lines[1][j], bottom = lines[1][j + 1];
            let x0 = left, x1 = right, y0 = top, y1 = bottom;
            if (fisheye !== 1) {
                x0 = y0 = Infinity; x1 = y1 = -Infinity;
                let gap = 0, lastX = 0, lastY = 0;
                for (let k = 0; k <= 16; k++) {
                    const side = Math.min(3, k >> 2), t = (k / 4) - side;
                    const x = ((side === 0 ? left + ((right - left) * t) : side === 1 ? right : side === 2 ? right - ((right - left) * t) : left) * 2) - 1;
                    const y = ((side === 0 ? top : side === 1 ? top + ((bottom - top) * t) : side === 2 ? bottom : bottom - ((bottom - top) * t)) * 2) - 1;
                    const length = Math.hypot(x, y);
                    const scale = length > 0 && length < 1 ? Math.pow(length, fisheye - 1) : 1;
                    const ax = ((x * scale) + 1) / 2, ay = ((y * scale) + 1) / 2;
                    if (k) gap = Math.max(gap, Math.hypot(ax - lastX, ay - lastY));
                    lastX = ax; lastY = ay;
                    x0 = Math.min(x0, ax); x1 = Math.max(x1, ax); y0 = Math.min(y0, ay); y1 = Math.max(y1, ay);
                }
                x0 -= gap / 2; x1 += gap / 2; y0 -= gap / 2; y1 += gap / 2;
            }
            let seen = false;
            for (let y = cell(y0); y <= cell(y1) && !seen; y++) for (let x = cell(x0); x <= cell(x1); x++) if (filled[(y * CELLS) + x]) { seen = true; break; }
            if (seen) parts.push(left, top, right, bottom);
        }
    }
    return parts.length <= GRID * GRID * 4 * 0.7 ? parts : box;
};
