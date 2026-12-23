// Small Scratch 3 project JSON builder used by generate.mjs. No dependencies.
import { mkdirSync, writeFileSync } from 'node:fs';

let uid = 0;
const nid = () => 'b' + (uid++).toString(36) + Math.random().toString(36).slice(2, 6);
export const N = v => [4, String(v)];
export const PN = v => [5, String(v)];
export const S = v => [10, String(v)];
export const BROADCAST = (name, id = 'bc_' + name) => [11, name, id];

export class ProjectBuilder {
  constructor(name) {
    this.name = name; this.blocks = {}; this.variables = {}; this.lists = {}; this.broadcasts = {};
  }
  broadcast(name) {
    const id = 'bc_' + name.replace(/[^a-zA-Z0-9_]/g, '_');
    this.broadcasts[id] = name;
    return [11, name, id];
  }
  variable(name, initial = 0) {
    const id = 'v_' + name.replace(/[^a-zA-Z0-9_]/g, '_');
    if (!this.variables[id]) this.variables[id] = [name, initial];
    return [name, id];
  }
  list(name, initial = []) {
    const id = 'l_' + name.replace(/[^a-zA-Z0-9_]/g, '_');
    if (!this.lists[id]) this.lists[id] = [name, initial];
    return [name, id];
  }
  block(opcode, { inputs = {}, fields = {}, mutation, topLevel = false, x = 40, y = 40, shadow = false } = {}) {
    const id = nid();
    this.blocks[id] = { opcode, next: null, parent: null, inputs, fields, shadow, topLevel, ...(mutation ? { mutation } : {}), ...(topLevel ? { x, y } : {}) };
    return id;
  }
  input(value, numberType = 4) {
    if (Array.isArray(value)) return [1, value];
    if (typeof value === 'number') return [1, [numberType, String(value)]];
    if (typeof value === 'string' && this.blocks[value]) return [2, value];
    return [1, [10, String(value)]];
  }
  expr(opcode, inputs = {}, fields = {}) {
    const ii = {};
    const id = this.block(opcode, { fields });
    for (const [k, v] of Object.entries(inputs)) {
      ii[k] = this.input(v);
      if (typeof v === 'string' && this.blocks[v]) this.blocks[v].parent = id;
    }
    this.blocks[id].inputs = ii;
    return id;
  }
  variableExpr(name) { return this.expr('data_variable', {}, { VARIABLE: this.variable(name) }); }
  listLenExpr(name) { return this.expr('data_lengthoflist', {}, { LIST: this.list(name) }); }
  itemExpr(name, index) { return this.expr('data_itemoflist', { INDEX: index }, { LIST: this.list(name) }); }
  stmt(opcode, inputs = {}, fields = {}, extra = {}) {
    const id = this.block(opcode, { fields, ...extra });
    for (const [k, v] of Object.entries(inputs)) {
      if (k === 'SUBSTACK' || k === 'SUBSTACK2') {
        id && (this.blocks[id].inputs[k] = [2, v]);
        if (this.blocks[v]) this.blocks[v].parent = id;
      } else {
        this.blocks[id].inputs[k] = this.input(v);
        if (typeof v === 'string' && this.blocks[v]) this.blocks[v].parent = id;
      }
    }
    return id;
  }
  chain(ids) {
    const flat = ids.filter(Boolean);
    for (let i = 0; i < flat.length - 1; i++) {
      this.blocks[flat[i]].next = flat[i + 1];
      if (!this.blocks[flat[i + 1]].parent) this.blocks[flat[i + 1]].parent = flat[i];
    }
    return flat[0];
  }
  flag(statements, x = 40, y = 40) {
    const hat = this.block('event_whenflagclicked', { topLevel: true, x, y });
    const first = this.chain(statements);
    hat && (this.blocks[hat].next = first);
    if (first) this.blocks[first].parent = hat;
    return hat;
  }
  setVar(name, value) { return this.stmt('data_setvariableto', { VALUE: value }, { VARIABLE: this.variable(name) }); }
  changeVar(name, value) { return this.stmt('data_changevariableby', { VALUE: value }, { VARIABLE: this.variable(name) }); }
  addList(name, value) { return this.stmt('data_addtolist', { ITEM: value }, { LIST: this.list(name) }); }
  insertList(name, index, value) { return this.stmt('data_insertatlist', { INDEX: index, ITEM: value }, { LIST: this.list(name) }); }
  replaceList(name, index, value) { return this.stmt('data_replaceitemoflist', { INDEX: index, ITEM: value }, { LIST: this.list(name) }); }
  deleteList(name, index) { return this.stmt('data_deleteoflist', { INDEX: index }, { LIST: this.list(name) }); }
  clearList(name) { return this.stmt('data_deletealloflist', {}, { LIST: this.list(name) }); }
  procedure(name, args = [], body = [], { warp = false, x = 40, y = 200 } = {}) {
    const argumentids = [], argumentnames = [], argumentdefaults = [], inputs = {};
    const proto = nid();
    for (const [an, type] of args) {
      const aid = 'arg_' + an.replace(/[^a-zA-Z0-9_]/g, '_');
      argumentids.push(aid); argumentnames.push(an); argumentdefaults.push(type === 'b' ? 'false' : '');
      const rep = this.block(type === 'b' ? 'argument_reporter_boolean' : 'argument_reporter_string_number', { fields: { VALUE: [an] }, shadow: true });
      this.blocks[rep].parent = proto;
      inputs[aid] = [1, rep];
    }
    const mutation = { tagName: 'mutation', children: [], proccode: name + args.map(([, t]) => t === 'b' ? ' %b' : ' %s').join(''), argumentids: JSON.stringify(argumentids), argumentnames: JSON.stringify(argumentnames), argumentdefaults: JSON.stringify(argumentdefaults), warp: String(warp) };
    this.blocks[proto] = { opcode: 'procedures_prototype', next: null, parent: null, inputs, fields: {}, shadow: true, topLevel: false, mutation };
    const def = this.block('procedures_definition', { topLevel: true, x, y });
    this.blocks[proto].parent = def;
    this.blocks[def].inputs.custom_block = [1, proto];
    if (body.length) {
      const first = this.chain(body); this.blocks[def].next = first; this.blocks[first].parent = def;
    }
    return { proccode: mutation.proccode, argumentids, warp };
  }
  callProc(proc, values = []) {
    const inputs = {};
    const id = this.block('procedures_call', { mutation: { tagName: 'mutation', children: [], proccode: proc.proccode, argumentids: JSON.stringify(proc.argumentids), warp: String(proc.warp) } });
    proc.argumentids.forEach((aid, i) => {
      const v = values[i];
      inputs[aid] = this.input(v);
      if (typeof v === 'string' && this.blocks[v]) this.blocks[v].parent = id;
    });
    this.blocks[id].inputs = inputs;
    return id;
  }
  argExpr(name, boolean = false) { return this.expr(boolean ? 'argument_reporter_boolean' : 'argument_reporter_string_number', {}, { VALUE: [name] }); }
  json() {
    const hashes = { 'stage.svg': 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'box.svg': 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'dot.svg': 'cccccccccccccccccccccccccccccccc' };
    const costume = (name, file, w, h) => ({ name, dataFormat: 'svg', assetId: hashes[file], md5ext: hashes[file] + '.svg', rotationCenterX: w / 2, rotationCenterY: h / 2, bitmapResolution: 1 });
    return {
      targets: [
        { isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: this.broadcasts, blocks: {}, comments: {}, currentCostume: 0, costumes: [costume('backdrop1', 'stage.svg', 480, 360)], sounds: [], volume: 100, layerOrder: 0, tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null },
        { isStage: false, name: 'tester', variables: this.variables, lists: this.lists, broadcasts: {}, blocks: this.blocks, comments: {}, currentCostume: 0, costumes: [costume('box', 'box.svg', 20, 10), costume('dot', 'dot.svg', 4, 4)], sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around' }
      ],
      monitors: [], extensions: ['pen'], meta: { semver: '3.0.0', vm: '12.1.3', agent: 'bloodwarp micro generator' }
    };
  }
  write(dir) {
    mkdirSync(dir + '/assets', { recursive: true });
    writeFileSync(dir + '/project.json', JSON.stringify(this.json()));
    writeFileSync(dir + '/assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><rect width="480" height="360" fill="white"/></svg>');
    writeFileSync(dir + '/assets/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#e32b2e"/></svg>');
    writeFileSync(dir + '/assets/cccccccccccccccccccccccccccccccc.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#2457d6"/></svg>');
  }
}
