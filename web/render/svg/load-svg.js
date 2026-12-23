// MPL-2.0. Ported from @turbowarp/scratch-svg-renderer/src/load-svg-string.js and related files.
import {SvgElement} from './svg-element.js';
import fixupSvgString from './fixup-svg-string.js';
import transformStrokeWidths from './transform-applier.js';

let iframe = null;
const getSandbox = () => {
    if (!iframe) {
        iframe = document.createElement('iframe');
        iframe.className = 'scratch-svg-renderer-sandbox';
        iframe.sandbox = 'allow-same-origin';
        iframe.style.cssText = 'position:absolute;top:-10000px;left:-10000px;width:0;height:0;opacity:0;visibility:hidden;pointer-events:none';
        iframe.tabIndex = -1;
        iframe.ariaHidden = true;
        document.body.appendChild(iframe);
        iframe.contentDocument.open();
        iframe.contentDocument.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; font-src data:; img-src data:"></head><body></body></html>`);
        iframe.contentDocument.close();
    }
    return iframe.contentDocument.body;
};

const collectElements = (svgTag, tagName) => {
    const elts = [];
    const inner = domElement => {
        if ((domElement.localName === tagName || typeof tagName === 'undefined') && domElement.getAttribute) elts.push(domElement);
        for (let i = 0; i < domElement.childNodes.length; i++) inner(domElement.childNodes[i]);
    };
    inner(svgTag);
    return elts;
};

const transformGradients = svgTag => {
    for (const gradientElement of collectElements(svgTag, 'linearGradient')) {
        if (!gradientElement.getAttribute('x2')) gradientElement.setAttribute('x2', '0');
    }
};

const transformImages = svgTag => {
    const pixelatedImages = 'image-rendering: optimizespeed; image-rendering: pixelated;';
    for (const elt of collectElements(svgTag, 'image')) {
        elt.setAttribute('style', elt.getAttribute('style') ? `${pixelatedImages} ${elt.getAttribute('style')}` : pixelatedImages);
    }
};

const convertFonts = svgTag => {
    for (const textElement of collectElements(svgTag, 'text')) {
        const family = textElement.getAttribute('font-family');
        if (!family || family === 'Helvetica') textElement.setAttribute('font-family', 'Sans Serif');
        else if (family === 'Mystery') textElement.setAttribute('font-family', 'Curly');
        else if (family === 'Gloria') textElement.setAttribute('font-family', 'Handwriting');
        else if (family === 'Donegal') textElement.setAttribute('font-family', 'Serif');
    }
};

const transformText = svgTag => {
    const textElements = collectElements(svgTag, 'text');
    convertFonts(svgTag);
    for (const textElement of textElements) {
        textElement.removeAttribute('x');
        textElement.removeAttribute('y');
        textElement.setAttribute('alignment-baseline', 'text-before-edge');
        textElement.setAttribute('xml:space', 'preserve');
        if (!textElement.getAttribute('font-size')) textElement.setAttribute('font-size', '18');
        let text = textElement.textContent;
        const fontSize = parseFloat(textElement.getAttribute('font-size'));
        const tx = 2;
        let ty = 0;
        let spacing = 1.2;
        const family = textElement.getAttribute('font-family');
        if (family === 'Handwriting') { spacing = 2; ty = -11 * fontSize / 22; }
        else if (family === 'Scratch') { spacing = 0.89; ty = -3 * fontSize / 22; }
        else if (family === 'Curly') { spacing = 1.38; ty = -6 * fontSize / 22; }
        else if (family === 'Marker') { spacing = 1.45; ty = -6 * fontSize / 22; }
        else if (family === 'Sans Serif') { spacing = 1.13; ty = -3 * fontSize / 22; }
        else if (family === 'Serif') { spacing = 1.25; ty = -4 * fontSize / 22; }

        if (textElement.transform.baseVal.numberOfItems === 0) {
            const transform = svgTag.createSVGTransform();
            textElement.transform.baseVal.appendItem(transform);
        }
        const mtx = textElement.transform.baseVal.getItem(0).matrix;
        mtx.e += (mtx.a * tx) + (mtx.c * ty);
        mtx.f += (mtx.b * tx) + (mtx.d * ty);

        if (text && textElement.childElementCount === 0) {
            textElement.textContent = '';
            for (const line of text.split('\n')) {
                const tspanNode = SvgElement.create('tspan');
                tspanNode.setAttribute('x', '0');
                tspanNode.setAttribute('style', 'white-space: pre');
                tspanNode.setAttribute('dy', `${spacing}em`);
                tspanNode.textContent = line ? line : ' ';
                textElement.appendChild(tspanNode);
            }
        }
    }
};

const findLargestStrokeWidth = rootNode => {
    let largestStrokeWidth = 0;
    const collect = domElement => {
        if (domElement.getAttribute) {
            if (domElement.getAttribute('stroke')) largestStrokeWidth = Math.max(largestStrokeWidth, 1);
            if (domElement.getAttribute('stroke-width')) {
                largestStrokeWidth = Math.max(largestStrokeWidth, Number(domElement.getAttribute('stroke-width')) || 0);
            }
        }
        for (let i = 0; i < domElement.childNodes.length; i++) collect(domElement.childNodes[i]);
    };
    collect(rootNode);
    return largestStrokeWidth;
};

const forbiddenTags = new Set(['script', 'foreignObject', 'iframe', 'audio', 'video', 'canvas', 'a', 'animate', 'set']);
const isSafeUrl = value => {
    const v = String(value || '').replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
    return v.startsWith('#') || v.startsWith('data:') || v === '';
};

const sanitizeElement = element => {
    for (const child of [...element.children]) {
        if (forbiddenTags.has(child.localName)) {
            child.remove();
            continue;
        }
        for (const attr of [...child.attributes]) {
            const name = attr.name.toLowerCase();
            const value = attr.value;
            if (
                name.startsWith('on') ||
                ((name === 'href' || name === 'xlink:href' || name === 'src') && !isSafeUrl(value)) ||
                (name === 'style' && /(?:url\(\s*['"]?(?!#|data:)|javascript:|import\s)/i.test(value))
            ) child.removeAttribute(attr.name);
        }
        sanitizeElement(child);
    }
    return element;
};

const transformMeasurements = svgTag => {
    const sandbox = getSandbox();
    const svgSpot = document.createElement('span');
    const copy = svgTag.cloneNode(true);
    sanitizeElement(copy);
    let bbox;
    try {
        svgSpot.appendChild(copy);
        sandbox.appendChild(svgSpot);
        bbox = svgSpot.children[0].getBBox();
    } finally {
        if (svgSpot.parentNode) svgSpot.parentNode.removeChild(svgSpot);
    }

    let halfStrokeWidth;
    if (bbox.width === 0 || bbox.height === 0) halfStrokeWidth = 0;
    else halfStrokeWidth = findLargestStrokeWidth(svgTag) / 2;
    const width = bbox.width + (halfStrokeWidth * 2);
    const height = bbox.height + (halfStrokeWidth * 2);
    const x = bbox.x - halfStrokeWidth;
    const y = bbox.y - halfStrokeWidth;
    svgTag.setAttribute('width', width);
    svgTag.setAttribute('height', height);
    svgTag.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
};

const setGradientStrokeRoundedness = svgTag => {
    for (const elt of collectElements(svgTag)) {
        if (!elt.style) continue;
        const stroke = elt.style.stroke || elt.getAttribute('stroke');
        if (stroke && stroke.match(/^url\(#.*\)$/)) {
            elt.style['stroke-linejoin'] = 'round';
            elt.style['stroke-linecap'] = 'round';
        }
    }
};

const normalizeSvg = (svgTag, fromVersion2) => {
    if (fromVersion2) transformGradients(svgTag);
    transformStrokeWidths(svgTag, window);
    transformImages(svgTag);
    if (fromVersion2) {
        transformText(svgTag);
        transformMeasurements(svgTag);
        setGradientStrokeRoundedness(svgTag);
    } else if (!svgTag.getAttribute('viewBox')) {
        transformMeasurements(svgTag);
    } else if (!svgTag.getAttribute('width') || !svgTag.getAttribute('height')) {
        svgTag.setAttribute('width', svgTag.viewBox.baseVal.width);
        svgTag.setAttribute('height', svgTag.viewBox.baseVal.height);
    }
};

export const loadSvgString = (svgString, fromVersion2 = false) => {
    const parser = new DOMParser();
    svgString = fixupSvgString(svgString);
    const svgDom = parser.parseFromString(svgString, 'text/xml');
    if (svgDom.childNodes.length < 1 || svgDom.documentElement.localName !== 'svg') {
        throw new Error('Document does not appear to be SVG.');
    }
    const svgTag = svgDom.documentElement;
    normalizeSvg(svgTag, fromVersion2);
    return svgTag;
};

const xmlEscape = str => str.replace(/[<>&'"]/g, c => ({'<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;'}[c]));
export const inlineSvgFonts = (svgString, fontFaces) => {
    const fontsNeeded = new Set();
    const fontRegex = /font-family="([^"]*)"/g;
    let matches = fontRegex.exec(svgString);
    while (matches) {
        fontsNeeded.add(matches[1]);
        matches = fontRegex.exec(svgString);
    }
    if (!fontsNeeded.size) return svgString;
    let str = '<defs><style>';
    for (const font of fontsNeeded) {
        const escaped = xmlEscape(font);
        if (Object.prototype.hasOwnProperty.call(fontFaces, escaped)) str += fontFaces[escaped];
        else if (Object.prototype.hasOwnProperty.call(fontFaces, font)) str += fontFaces[font];
    }
    str += '</style></defs>';
    return svgString.replace(/<svg[^>]*>/, `$&${str}`);
};

export const serializeSvgToString = (svgTag, fontFaces) => {
    sanitizeElement(svgTag);
    let string = new XMLSerializer().serializeToString(svgTag);
    if (fontFaces) string = inlineSvgFonts(string, fontFaces);
    return string;
};
