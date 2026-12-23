// Scratch's fonts, packaged from scratch-render-fonts.
// Licences: LICENSES/OFL-fonts.txt and LICENSES/scratch-render-fonts.txt.
/* global BW_FONTS */
const FILES = typeof BW_FONTS === 'object' ? BW_FONTS : Object.fromEntries(
    ['Sans Serif', 'Serif', 'Handwriting', 'Marker', 'Curly', 'Pixel', 'Scratch']
        .map(name => [name, `/web/render/fonts/${name.toLowerCase().replace(' ', '-')}.woff2`]));
const faces = new Map();

const load = async name => {
    const response = await fetch(FILES[name]);
    if (!response.ok) throw new Error(`font ${name}: HTTP ${response.status}`);
    const blob = new Blob([await response.arrayBuffer()], {type: 'font/woff2'});
    const url = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
    return `@font-face {font-family: "${name}";src: url("${url}");}`;
};

/** The font rules a drawing needs. A drawing cannot load anything itself, so they hold the fonts. */
export async function fontsFor (svgText) {
    const found = {};
    for (const [, name] of svgText.matchAll(/font-family="([^"]*)"/g)) {
        if (!Object.hasOwn(FILES, name)) continue;
        if (!faces.has(name)) faces.set(name, load(name).catch(error => { console.warn(error); faces.delete(name); return ''; }));
        found[name] = await faces.get(name);
    }
    return found;
}
