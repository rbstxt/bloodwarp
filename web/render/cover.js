// Which parts of a costume have anything to see. Movies stack hundreds of large, mostly empty
// costumes in one frame; painting only the parts that show saves most of the GPU's work.

const SIZE = 256; // the costume is examined at this size
const CELLS = 16;
const MARGIN = 2; // pixels of that size: rounding and smoothing at the edges
const MOST = 12; // rectangles per costume; past this the plain box is cheaper

let canvas = null;

const NOTHING = [];
// The outermost pixels of a drawing with a fractional size are half transparent.
const INNER = [0.01, 0.01, 0.99, 0.99];

// Merges the marked cells of an n by n grid lying in `frame` into rectangles: along the row, then down
// while the whole row matches. Uses up `marked`.
const mergeCells = (marked, n, frame, limits) => {
    const rects = [], width = (frame[2] - frame[0]) / n, height = (frame[3] - frame[1]) / n;
    let area = 0;
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            if (!marked[(y * n) + x]) continue;
            let x1 = x, y1 = y + 1;
            while (x1 < n && marked[(y * n) + x1]) x1++;
            const whole = () => { for (let i = x; i < x1; i++) if (!marked[(y1 * n) + i]) return false; return true; };
            while (y1 < n && whole()) y1++;
            for (let j = y; j < y1; j++) marked.fill(0, (j * n) + x, (j * n) + x1);
            const rect = [
                Math.max(frame[0] + (x * width), limits[0]), Math.max(frame[1] + (y * height), limits[1]),
                Math.min(frame[0] + (x1 * width), limits[2]), Math.min(frame[1] + (y1 * height), limits[3])
            ];
            if (rect[2] <= rect[0] || rect[3] <= rect[1]) continue;
            rects.push(...rect);
            area += (rect[2] - rect[0]) * (rect[3] - rect[1]);
        }
    }
    return {rects, area};
};

export const clearHoles = (opaque, data, w, h) => {
    const edge = MARGIN + 1, cell = (value, size) => Math.max(0, Math.min(CELLS - 1, Math.floor(value * CELLS / size)));
    for (let y = 0; y < h; y++) {
        const y0 = cell(y - edge, h) * CELLS, y1 = cell(y + 1 + edge, h) * CELLS;
        for (let x = 0; x < w; x++) {
            if (data[(y * w) + x] >>> 24 === 255) continue;
            const x0 = cell(x - edge, w), x1 = cell(x + 1 + edge, w);
            // Usually one or two cells each way; more in a long, thin picture.
            for (let row = y0; row <= y1; row += CELLS) for (let c = x0; c <= x1; c++) opaque[row + c] = 0;
        }
    }
};

// The color (0 to 1) of a costume that has just one, however transparent in places, or null.
const onlyColor = (data, strongest) => {
    if (strongest >>> 24 < 200) return null;
    const r = strongest & 255, g = (strongest >>> 8) & 255, b = (strongest >>> 16) & 255;
    for (let i = 0; i < data.length; i++) {
        const pixel = data[i];
        if (pixel === strongest || pixel >>> 24 === 0) continue;
        const off = Math.max(Math.abs((pixel & 255) - r), Math.abs(((pixel >>> 8) & 255) - g), Math.abs(((pixel >>> 16) & 255) - b));
        if (off * (pixel >>> 24) > 510) return null; // two levels once drawn
    }
    return [r / 255, g / 255, b / 255];
};

const solidRects = opaque => (opaque.includes(1) ? mergeCells(opaque.slice(), CELLS, [0, 0, 1, 1], INNER).rects : NOTHING);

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
    let left = w, right = -1, top = h, bottom = -1, strongest = 0;
    const cell = (value, size) => Math.max(0, Math.min(CELLS - 1, Math.floor(value * CELLS / size)));
    const cellLeft = new Uint8Array(w), cellRight = new Uint8Array(w);
    for (let x = 0; x < w; x++) {
        cellLeft[x] = cell(x - MARGIN, w);
        cellRight[x] = cell(x + 1 + MARGIN, w);
    }
    for (let y = 0; y < h; y++) {
        const y0 = cell(y - MARGIN, h) * CELLS, y1 = cell(y + 1 + MARGIN, h) * CELLS, row = y * w;
        let some = false;
        for (let x = 0; x < w; x++) {
            const pixel = data[row + x];
            if (pixel >>> 24 === 0) continue;
            if (pixel >>> 24 > strongest >>> 24) strongest = pixel;
            if (x < left) left = x;
            if (x > right) right = x;
            some = true;
            // Usually one or two cells; a dot of a tiny picture spans many.
            for (let row = y0; row <= y1; row += CELLS) for (let c = cellLeft[x]; c <= cellRight[x]; c++) filled[row + c] = 1;
        }
        if (some) {
            if (y < top) top = y;
            bottom = y;
        }
    }
    const color = onlyColor(data, strongest);
    // Cells that hide everything below them, smoothing at the edges included.
    const opaque = new Uint8Array(CELLS * CELLS);
    if (strongest >>> 24 === 255 && w >= CELLS && h >= CELLS) {
        opaque.fill(1);
        clearHoles(opaque, data, w, h);
    }
    if (right < 0) return {box: [], cells: [], filled, color: null, opaque: null, solid: NOTHING};
    const kept = filled.slice();
    const box = [
        Math.max(0, (left - MARGIN) / w), Math.max(0, (top - MARGIN) / h),
        Math.min(1, (right + 1 + MARGIN) / w), Math.min(1, (bottom + 1 + MARGIN) / h)
    ];

    const {rects: cells, area} = mergeCells(filled, CELLS, [0, 0, 1, 1], box);
    const worth = cells.length <= MOST * 4 && area < (box[2] - box[0]) * (box[3] - box[1]) * 0.8;
    const cover = {box, cells: worth ? cells : box, filled: kept, color, opaque, solid: NOTHING, wanted: 0};
    if (type === 'bitmap') cover.solid = solidRects(opaque);
    else cover.unproven = opaque.includes(1);
    return cover;
};

/**
 * Finishes `solid` for a drawing made of shapes. Where two shapes meet there is a faint line, but not
 * if it falls between two pixels; half a pixel further it shows. That takes drawing it once more, so
 * it is done only for costumes that keep covering others.
 */
export const proveSolid = costume => {
    const {width, height, source, cover} = costume, scale = SIZE / Math.max(width, height);
    const w = Math.max(1, Math.floor(width * scale)), h = Math.max(1, Math.floor(height * scale));
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    context.setTransform(scale, 0, 0, scale, 0.5, 0.5);
    context.drawImage(source, 0, 0);
    clearHoles(cover.opaque, new Uint32Array(context.getImageData(0, 0, w, h).data.buffer), w, h);
    cover.solid = solidRects(cover.opaque);
    cover.unproven = false;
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
const SOLID_GRID = 14;

// Calls `see` with the cells of the costume that each piece of an n by n grid over `box` can show.
const eachPiece = (box, n, fisheye, see) => {
    const lines = [0, 1].map(axis => Array.from({length: n + 1}, (_, i) => box[axis] + ((box[axis + 2] - box[axis]) * i / n)));
    const cell = v => Math.max(0, Math.min(CELLS - 1, Math.floor(v * CELLS)));
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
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
            see(i, j, cell(x0), cell(y0), cell(x1), cell(y1), left, top, right, bottom);
        }
    }
};

/**
 * Splits `box` (already moved by the fisheye) into a grid and keeps the squares with something to
 * see. Neighbours share their corners exactly, so rotated pieces leave no gaps between them.
 */
export const gridCover = (cover, box, fisheye) => {
    if (!box.length) return box;
    const {filled} = cover, parts = [];
    eachPiece(box, GRID, fisheye, (i, j, x0, y0, x1, y1, ...rect) => {
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (filled[(y * CELLS) + x]) { parts.push(...rect); return; }
    });
    return parts.length <= GRID * GRID * 4 * 0.7 ? parts : box;
};

/** The parts of a costume moved by the fisheye that hide everything below them. */
export const gridSolid = (cover, box, fisheye) => {
    if (!box.length || !cover.solid.length) return NOTHING;
    const {opaque} = cover, marked = new Uint8Array(SOLID_GRID * SOLID_GRID);
    eachPiece(box, SOLID_GRID, fisheye, (i, j, x0, y0, x1, y1) => {
        if (x0 === 0 || y0 === 0 || x1 === CELLS - 1 || y1 === CELLS - 1) return;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (!opaque[(y * CELLS) + x]) return;
        marked[(j * SOLID_GRID) + i] = 1;
    });
    return mergeCells(marked, SOLID_GRID, box, box).rects;
};
