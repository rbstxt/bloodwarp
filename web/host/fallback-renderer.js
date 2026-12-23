// Headless/no-op implementation of the web/render contract. It lets the host and
// test harness run before or without the WebGL renderer; it is not a visual renderer.

export function createFallbackRenderer (canvas, {width = 480, height = 360} = {}) {
    const metrics = new Map();
    return {
        async addCostume (globalId, spec) {
            const scale = +spec.res || 1;
            const result = {
                width: (+spec.cx || 0) * 2 / scale,
                height: (+spec.cy || 0) * 2 / scale,
                centerX: (+spec.cx || 0) / scale,
                centerY: (+spec.cy || 0) / scale
            };
            metrics.set(globalId, result);
            return result;
        },
        drawFrame () {},
        flushPen () {},
        setBubble () {},
        resize (w, h) { width = w; height = h; if (canvas) { canvas.width = w; canvas.height = h; } },
        setHQ () {},
        screenshot () { return canvas && canvas.toDataURL ? canvas.toDataURL('image/png') : 'data:image/png;base64,'; },
        touchingColor () { return false; },
        touchingTargets () { return false; },
        touchingPoint () { return false; },
        pick (memory, x, y, targetPtrs) { return targetPtrs && targetPtrs.length ? targetPtrs.length - 1 : -1; },
        stats () { return {fallback: true, costumes: metrics.size}; },
        dispose () {}
    };
}

export default createFallbackRenderer;
