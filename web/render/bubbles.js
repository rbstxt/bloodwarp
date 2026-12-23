// MPL-2.0. Speech bubble rasterization and positioning ported from scratch-render TextBubbleSkin.js and scratch-vm scratch3_looks.js.
import {createTexture, uploadTexture} from './gl.js';

const STYLE = {
    maxLineWidth: 170,
    minWidth: 50,
    strokeWidth: 4,
    padding: 10,
    cornerRadius: 16,
    tailHeight: 12,
    font: 'Helvetica',
    fontSize: 14,
    fontHeightRatio: 0.9,
    lineHeight: 16,
    bubbleFill: 'white',
    bubbleStroke: 'rgba(0, 0, 0, 0.15)',
    textFill: '#575E75'
};
const MAX_SCALE = 10;
const LIMIT = 255;

const graphemes = function * (text) {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        const segmenter = graphemes.segmenter || (graphemes.segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'}));
        for (const part of segmenter.segment(text)) yield part.segment;
    } else {
        for (const ch of text) yield ch;
    }
};

// Unicode line breaking without the linebreak dependency. This preserves the important Scratch behaviour:
// preferred breaks at spaces and explicit newlines, with grapheme-cluster breaking for overlong words.
const wrapText = (measure, maxWidth, input) => {
    const text = input.normalize();
    const lines = [];
    for (const hardLine of text.split('\n')) {
        const words = hardLine.split(/(\s+)/).filter(s => s.length);
        let line = '';
        const flush = () => {
            if (line.length) lines.push(line);
            line = '';
        };
        for (const word of words) {
            const proposed = line + word;
            if (measure(proposed) <= maxWidth || !line) {
                if (measure(word) <= maxWidth || !line) {
                    line = proposed;
                    continue;
                }
            }
            if (measure(word) <= maxWidth) {
                flush();
                line = word.trimStart();
                continue;
            }
            for (const cluster of graphemes(word)) {
                const next = line + cluster;
                if (!line || measure(next) <= maxWidth) line = next;
                else {
                    flush();
                    line = cluster;
                }
            }
        }
        if (line.length || !hardLine.length) lines.push(line);
    }
    if (!lines.length) lines.push('');
    return lines;
};

export class BubbleStore {
    constructor (gl) {
        this.gl = gl;
        this.bubbles = new Map();
        this.canvas = document.createElement('canvas');
    }
    setBubble (targetPtr, text, isThink) {
        if (text === null || text === undefined || text === '') {
            const old = this.bubbles.get(targetPtr);
            if (old && old.texture) this.gl.deleteTexture(old.texture);
            this.bubbles.delete(targetPtr);
            return;
        }
        let bubble = this.bubbles.get(targetPtr);
        if (!bubble) {
            bubble = {onSpriteRight: true, texture: null, canvas: document.createElement('canvas'), width: 0, height: 0, renderedScale: 0, dirty: true};
            this.bubbles.set(targetPtr, bubble);
        }
        text = String(text).substr(0, LIMIT);
        if (bubble.text !== text || bubble.isThink !== !!isThink) {
            bubble.text = text;
            bubble.isThink = !!isThink;
            bubble.dirty = true;
        }
    }
    _measure (ctx, text) {
        return ctx.measureText(text).width;
    }
    _reflow (bubble) {
        const canvas = bubble.canvas;
        const ctx = canvas.getContext('2d');
        ctx.font = `${STYLE.fontSize}px ${STYLE.font}, sans-serif`;
        const lines = wrapText(s => ctx.measureText(s).width, STYLE.maxLineWidth, bubble.text);
        let longest = 0;
        for (const line of lines) longest = Math.max(longest, ctx.measureText(line).width);
        bubble.lines = lines;
        bubble.paddedWidth = Math.max(longest, STYLE.minWidth) + STYLE.padding * 2;
        bubble.paddedHeight = STYLE.lineHeight * lines.length + STYLE.padding * 2;
        bubble.width = bubble.paddedWidth + STYLE.strokeWidth;
        bubble.height = bubble.paddedHeight + STYLE.strokeWidth + STYLE.tailHeight;
    }
    _render (bubble, scale) {
        if (!bubble.lines) this._reflow(bubble);
        const canvas = bubble.canvas;
        const ctx = canvas.getContext('2d');
        const paddedWidth = bubble.paddedWidth, paddedHeight = bubble.paddedHeight;
        canvas.width = Math.ceil(bubble.width * scale);
        canvas.height = Math.ceil(bubble.height * scale);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.font = `${STYLE.fontSize}px ${STYLE.font}, sans-serif`;
        ctx.scale(scale, scale);
        ctx.translate(STYLE.strokeWidth * 0.5, STYLE.strokeWidth * 0.5);
        ctx.save();
        if (bubble.onSpriteRight) {
            ctx.scale(-1, 1);
            ctx.translate(-paddedWidth, 0);
        }
        ctx.beginPath();
        ctx.moveTo(STYLE.cornerRadius, paddedHeight);
        ctx.arcTo(0, paddedHeight, 0, paddedHeight - STYLE.cornerRadius, STYLE.cornerRadius);
        ctx.arcTo(0, 0, paddedWidth, 0, STYLE.cornerRadius);
        ctx.arcTo(paddedWidth, 0, paddedWidth, paddedHeight, STYLE.cornerRadius);
        ctx.arcTo(paddedWidth, paddedHeight, paddedWidth - STYLE.cornerRadius, paddedHeight, STYLE.cornerRadius);
        ctx.save();
        ctx.translate(paddedWidth - STYLE.cornerRadius, paddedHeight);
        if (!bubble.isThink) {
            ctx.bezierCurveTo(0, 4, 4, 8, 4, 10);
            ctx.arcTo(4, 12, 2, 12, 2);
            ctx.bezierCurveTo(-1, 12, -11, 8, -16, 0);
            ctx.closePath();
        } else {
            ctx.arc(-16, 0, 4, 0, Math.PI);
            ctx.closePath();
            ctx.moveTo(-7, 7.25);
            ctx.arc(-9.25, 7.25, 2.25, 0, Math.PI * 2);
            ctx.moveTo(0, 9.5);
            ctx.arc(-1.5, 9.5, 1.5, 0, Math.PI * 2);
        }
        ctx.restore();
        ctx.fillStyle = STYLE.bubbleFill;
        ctx.strokeStyle = STYLE.bubbleStroke;
        ctx.lineWidth = STYLE.strokeWidth;
        ctx.stroke();
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = STYLE.textFill;
        for (let n = 0; n < bubble.lines.length; n++) {
            ctx.fillText(bubble.lines[n], STYLE.padding, STYLE.padding + STYLE.lineHeight * n + STYLE.fontHeightRatio * STYLE.fontSize);
        }
        bubble.renderedScale = scale;
        bubble.dirty = false;
        if (!bubble.texture) bubble.texture = createTexture(this.gl, 1, 1, this.gl.NEAREST);
        uploadTexture(this.gl, bubble.texture, canvas);
    }
    textureFor (targetPtr, scale) {
        const bubble = this.bubbles.get(targetPtr);
        if (!bubble) return null;
        const requestedScale = Math.min(MAX_SCALE, scale / 100);
        if (!bubble.lines) this._reflow(bubble);
        if (bubble.dirty || bubble.renderedScale !== requestedScale) this._render(bubble, requestedScale);
        return bubble.texture;
    }
    layout (targetPtr, targetBounds, stageWidth, stageHeight) {
        const bubble = this.bubbles.get(targetPtr);
        if (!bubble) return null;
        if (!bubble.lines) this._reflow(bubble);
        const bubbleWidth = bubble.width, bubbleHeight = bubble.height;
        const stage = {left: -stageWidth / 2, right: stageWidth / 2, top: stageHeight / 2, bottom: -stageHeight / 2};
        if (bubble.onSpriteRight && bubbleWidth + targetBounds.right > stage.right && targetBounds.left - bubbleWidth > stage.left) {
            bubble.onSpriteRight = false;
            bubble.dirty = true;
        } else if (!bubble.onSpriteRight && targetBounds.left - bubbleWidth < stage.left && bubbleWidth + targetBounds.right < stage.right) {
            bubble.onSpriteRight = true;
            bubble.dirty = true;
        }
        return {
            x: bubble.onSpriteRight ?
                Math.max(stage.left, Math.min(stage.right - bubbleWidth, targetBounds.right)) :
                Math.min(stage.right - bubbleWidth, Math.max(stage.left, targetBounds.left - bubbleWidth)),
            y: Math.min(stage.top, targetBounds.bottom + bubbleHeight),
            width: bubbleWidth,
            height: bubbleHeight,
            textureScale: 100
        };
    }
    dispose () {
        for (const bubble of this.bubbles.values()) if (bubble.texture) this.gl.deleteTexture(bubble.texture);
        this.bubbles.clear();
    }
}
