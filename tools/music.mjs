// Packs the sounds of the music blocks into web/host/music.pack, one file that only projects using
// them fetch: a length, a JSON table, then the mp3s. The sounds come from scratch-vm (MPL-2.0).
// usage: sh tools/ref/setup.sh && node tools/music.mjs
import {readFileSync, writeFileSync} from 'node:fs';
const root = new URL('../', import.meta.url).pathname, from = root + 'tools/ref/vendor/scratch-vm/src/extensions/scratch3_music/';
const source = readFileSync(from + 'index.js', 'utf8');
const table = name => {
    const at = source.indexOf(`get ${name} () {`), end = source.indexOf('\n    }\n', at);
    if (at < 0 || end < 0) throw new Error(`${name} not found`);
    return new Function('formatMessage', source.slice(source.indexOf('{', at) + 1, end))(() => '');
};
const parts = [];
let size = 0;
const add = file => {
    const bytes = readFileSync(`${from}assets/${file}.mp3`), place = [size, bytes.length];
    parts.push(bytes);
    size += bytes.length;
    return place;
};
const info = {
    drums: table('DRUM_INFO').map(drum => add(`drums/${drum.fileName}`)),
    instruments: table('INSTRUMENT_INFO').map(x => ({
        release: x.releaseTime ?? 0.01, notes: x.samples, files: x.samples.map(note => add(`instruments/${x.dirName}/${note}`))
    })),
    midiInstruments: table('MIDI_INSTRUMENTS'),
    midiDrums: table('MIDI_DRUMS').map(x => x[0])
};
const json = Buffer.from(JSON.stringify(info)), head = Buffer.alloc(4);
head.writeUInt32LE(json.length);
writeFileSync(root + 'web/host/music.pack', Buffer.concat([head, json, ...parts]));
console.log(info.drums.length, 'drums', info.instruments.length, 'instruments', size, 'bytes');
