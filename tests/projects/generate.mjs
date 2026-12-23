// Generates the BloodWarp micro-conformance projects. Plain node, no dependencies.
import { ProjectBuilder, N, PN, S } from './builder.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';

const root = new URL('./', import.meta.url).pathname;
const num = v => [4, String(v)];
const str = v => [10, String(v)];
const writeMeta = (name, meta) => writeFileSync(root + name + '/test.json', JSON.stringify(meta, null, 2));
function finish(name, b, meta = {}) {
  const dir = root + name;
  b.write(dir);
  writeMeta(name, { frames: 8, seed: 1234567, ...meta });
}
functionOperatorsCases();
functionComparisonFormatting();
functionListOps();
functionProceduresControl();
functionBroadcastsTimers();
functionClones();
functionMotionLooksPen();
functionSpecialArguments();
functionCloneLimit();
functionStopVariants();
functionStopAll();
functionEmptyPicture();
functionEffectLimits();
functionKeyNames();
function functionProceduresControl() {
  const b = new ProjectBuilder('procedures_control');
  const rec = (name, value) => b.setVar(name, value);
  const v = name => b.variableExpr(name);
  const gt0 = b.expr('operator_gt', { OPERAND1: b.argExpr('depth'), OPERAND2: num(0) });
  // Warp recursion: all visible effects happen before the first frame boundary.
  const recWarp = b.procedure('recWarp', [['depth', 's']], [], { warp: true, y: 100 });
  // Bodies have to be attached after the procedure object exists because recursion refers to it.
  {
    const cond = b.expr('operator_gt', { OPERAND1: b.argExpr('depth'), OPERAND2: num(0) });
    const sub = b.chain([
      b.callProc(recWarp, [b.expr('operator_subtract', { NUM1: b.argExpr('depth'), NUM2: num(1) })]),
      b.changeVar('out:recwarp', num(1))
    ]);
    const iff = b.stmt('control_if', { CONDITION: cond, SUBSTACK: sub });
    const first = b.chain([iff]);
    const def = Object.values(b.blocks).find(x => x.opcode === 'procedures_definition' && x.x === 40 && x.y === 100);
    b.blocks[def ? Object.keys(b.blocks).find(k => b.blocks[k] === def) : ''].next = first; b.blocks[first].parent = def ? Object.keys(b.blocks).find(k => b.blocks[k] === def) : null;
  }
  const recSlow = b.procedure('recSlow', [['depth', 's']], [], { warp: false, y: 300 });
  {
    const cond = b.expr('operator_gt', { OPERAND1: b.argExpr('depth'), OPERAND2: num(0) });
    const sub = b.chain([
      b.callProc(recSlow, [b.expr('operator_subtract', { NUM1: b.argExpr('depth'), NUM2: num(1) })]),
      b.changeVar('out:recslow', num(1))
    ]);
    const iff = b.stmt('control_if', { CONDITION: cond, SUBSTACK: sub });
    const first = b.chain([iff]);
    const defid = Object.keys(b.blocks).find(k => b.blocks[k].opcode === 'procedures_definition' && b.blocks[k].y === 300);
    b.blocks[defid].next = first; b.blocks[first].parent = defid;
  }
  const warpLoop = b.procedure('warpLoop', [['n', 's']], [], { warp: true, y: 500 });
  {
    const sub = b.chain([b.changeVar('out:warpcount', num(1))]);
    const rep = b.stmt('control_repeat', { TIMES: b.argExpr('n'), SUBSTACK: sub });
    const first = b.chain([rep, rec('out:warptime', b.expr('sensing_timer'))]);
    const defid = Object.keys(b.blocks).find(k => b.blocks[k].opcode === 'procedures_definition' && b.blocks[k].y === 500);
    b.blocks[defid].next = first; b.blocks[first].parent = defid;
  }
  const slowLoop = b.procedure('slowLoop', [['n', 's']], [], { warp: false, y: 700 });
  {
    const sub = b.chain([b.changeVar('out:slowcount', num(1))]);
    const rep = b.stmt('control_repeat', { TIMES: b.argExpr('n'), SUBSTACK: sub });
    const first = b.chain([rep, rec('out:slowdone', num(1))]);
    const defid = Object.keys(b.blocks).find(k => b.blocks[k].opcode === 'procedures_definition' && b.blocks[k].y === 700);
    b.blocks[defid].next = first; b.blocks[first].parent = defid;
  }
  // Warped procedures and recursion complete in frame one.
  b.flag([
    b.stmt('sensing_resettimer'),
    b.callProc(warpLoop, [num(5)]),
    rec('out:afterwarp', v('out:warpcount')),
    b.callProc(recWarp, [num(5)]),
    rec('out:afterrecwarp', v('out:recwarp'))
  ], 40, 40);
  // Non-warp custom blocks yield inside repeats, so this needs several frames.
  b.flag([
    b.callProc(slowLoop, [num(3)]),
    rec('out:afterslow', v('out:slowcount')),
    b.callProc(recSlow, [num(3)]),
    rec('out:afterrecslow', v('out:recslow'))
  ], 40, 120);
  // Waits inside a warp procedure are included deliberately: TurboWarp has special
  // behaviour for yielding inside a nominally atomic procedure.
  const warpYield = b.procedure('warpYield', [], [
    b.stmt('control_repeat', { TIMES: num(3), SUBSTACK: b.chain([
      b.changeVar('out:warpyield_count', num(1)),
      b.stmt('control_wait', { DURATION: PN(0.02) })
    ]) }),
    rec('out:warpyield_done', num(1))
  ], { warp: true, y: 860 });
  b.flag([b.callProc(warpYield, []), rec('out:warpyield_aftercall', v('out:warpyield_count'))], 40, 430);
  // for_each is TurboWarp's compatibility loop; the variable is visible inside the body.
  b.variable('idx', 0);
  const feBody = b.chain([b.changeVar('out:for_each_sum', v('idx')), rec('out:for_each_last', v('idx'))]);
  b.flag([b.stmt('control_for_each', { VALUE: num(5), SUBSTACK: feBody }, { VARIABLE: b.variable('idx') }), rec('out:for_each_done', num(1))], 40, 220);
  finish('procedures_control', b, { frames: 30 });
}

function functionBroadcastsTimers() {
  const b = new ProjectBuilder('broadcasts_timers');
  const rec = (name, value) => b.setVar(name, value);
  const v = name => b.variableExpr(name);
  const append = (name, token) => rec(name, b.expr('operator_join', { STRING1: v(name), STRING2: str(token) }));
  const go = b.broadcast('go'), slow = b.broadcast('slow');
  // Non-waiting broadcast: receiver is started, then sender continues; exact ordering is observable in order variables.
  b.flag([b.stmt('event_broadcast', { BROADCAST_INPUT: go }), append('out:plain_order', 'sender|')], 40, 40);
  const h1 = b.block('event_whenbroadcastreceived', { topLevel: true, x: 300, y: 40, fields: { BROADCAST_OPTION: ['go', 'bc_go'] } });
  const r1 = b.chain([append('out:plain_order', 'receiver|'), rec('out:plain_receiver_frame_timer', b.expr('sensing_timer'))]);
  b.blocks[h1].next = r1; b.blocks[r1].parent = h1;
  // broadcast-and-wait resumes only after the receiver's timed wait finishes.
  b.flag([
    b.stmt('sensing_resettimer'),
    b.stmt('event_broadcastandwait', { BROADCAST_INPUT: slow }),
    append('out:wait_order', 'sender|'),
    rec('out:wait_sender_timer', b.expr('sensing_timer'))
  ], 40, 160);
  const h2 = b.block('event_whenbroadcastreceived', { topLevel: true, x: 300, y: 160, fields: { BROADCAST_OPTION: ['slow', 'bc_slow'] } });
  const r2 = b.chain([
    append('out:wait_order', 'receiver-before|'),
    b.stmt('control_wait', { DURATION: PN(0.07) }),
    append('out:wait_order', 'receiver-after|'),
    rec('out:wait_receiver_timer', b.expr('sensing_timer'))
  ]);
  b.blocks[h2].next = r2; b.blocks[r2].parent = h2;
  // Timer reset/wait edge cases, including zero and negative durations.
  b.flag([
    b.stmt('sensing_resettimer'),
    rec('out:timer_zero', b.expr('sensing_timer')),
    b.stmt('control_wait', { DURATION: PN(0) }),
    rec('out:timer_after_wait0', b.expr('sensing_timer')),
    b.stmt('control_wait', { DURATION: PN(-1) }),
    rec('out:timer_after_waitneg', b.expr('sensing_timer')),
    b.stmt('control_wait', { DURATION: PN(0.06) }),
    rec('out:timer_after_wait006', b.expr('sensing_timer'))
  ], 40, 300);
  finish('broadcasts_timers', b, { frames: 10 });
}

function cloneMenu(b, name = '_myself_') {
  return b.block('control_create_clone_of_menu', { fields: { CLONE_OPTION: [name, null] }, shadow: true });
}
function touchingMenu(b, name) {
  return b.block('sensing_touchingobjectmenu', { fields: { TOUCHINGOBJECTMENU: [name, null] }, shadow: true });
}
function functionClones() {
  const b = new ProjectBuilder('clones_locals');
  b.variable('local', 1); b.list('localList', ['seed']);
  const menu = cloneMenu(b);
  b.flag([
    b.setVar('local', num(5)),
    b.addList('localList', str('before-clone')),
    b.stmt('control_create_clone_of', { CLONE_OPTION: menu }),
    b.stmt('control_create_clone_of', { CLONE_OPTION: cloneMenu(b) }),
    b.setVar('local', num(100)),
    b.addList('localList', str('after-clone')),
    b.setVar('out:touching_tester', b.expr('sensing_touchingobject', { TOUCHINGOBJECTMENU: touchingMenu(b, 'tester') })),
    b.setVar('out:touching_red', b.expr('sensing_touchingcolor', { COLOR: [9, '#e32b2e'] })),
    b.setVar('out:red_touching_red', b.expr('sensing_coloristouchingcolor', { COLOR: [9, '#e32b2e'], COLOR2: [9, '#e32b2e'] })),
    b.setVar('out:original_done', num(1))
  ]);
  const hat = b.block('control_start_as_clone', { topLevel: true, x: 300, y: 40 });
  const first = b.chain([
    b.changeVar('local', num(10)),
    b.addList('localList', str('clone')),
    b.changeVar('out:clone_scripts', num(1)),
    b.stmt('motion_changexby', { DX: num(10) })
  ]);
  b.blocks[hat].next = first; b.blocks[first].parent = hat;
  finish('clones_locals', b, { frames: 8 });

  const d = new ProjectBuilder('clone_delete');
  d.variable('local', 1);
  d.flag([d.setVar('local', num(5)), d.stmt('control_create_clone_of', { CLONE_OPTION: cloneMenu(d) }), d.setVar('out:original_done', num(1))]);
  const dh = d.block('control_start_as_clone', { topLevel: true, x: 300, y: 40 });
  const df = d.chain([d.changeVar('out:clone_started', num(1)), d.stmt('control_wait', { DURATION: PN(0.03) }), d.stmt('control_delete_this_clone')]);
  d.blocks[dh].next = df; d.blocks[df].parent = dh;
  finish('clone_delete', d, { frames: 9 });
}

function costumeMenu(b, name) { return b.block('looks_costume', { fields: { COSTUME: [name, null] }, shadow: true }); }
function penParamMenu(b, name) { return b.block('pen_menu_colorParam', { fields: { colorParam: [name, null] }, shadow: true }); }
function functionMotionLooksPen() {
  const b = new ProjectBuilder('motion_looks_pen');
  const rec = (name, value) => b.setVar(name, value);
  const xpos = () => b.expr('motion_xposition'), ypos = () => b.expr('motion_yposition'), dir = () => b.expr('motion_direction');
  const size = () => b.expr('looks_size');
  const cnum = () => b.expr('looks_costumenumbername', {}, { NUMBER_NAME: ['number', null] });
  const cname = () => b.expr('looks_costumenumbername', {}, { NUMBER_NAME: ['name', null] });
  b.flag([
    // Costume selection by exact name, number, numeric string and invalid values.
    b.stmt('looks_switchcostumeto', { COSTUME: costumeMenu(b, 'dot') }), rec('out:costume_name_number', cnum()), rec('out:costume_name_name', cname()),
    b.stmt('looks_switchcostumeto', { COSTUME: num(1) }), rec('out:costume_num1_number', cnum()), rec('out:costume_num1_name', cname()),
    b.stmt('looks_switchcostumeto', { COSTUME: str('2') }), rec('out:costume_str2_number', cnum()), rec('out:costume_str2_name', cname()),
    b.stmt('looks_switchcostumeto', { COSTUME: str('missing') }), rec('out:costume_missing_number', cnum()),
    // Size clamping.
    b.stmt('looks_setsizeto', { SIZE: num(10000) }), rec('out:size_huge', size()),
    b.stmt('looks_setsizeto', { SIZE: num(-5) }), rec('out:size_negative', size()),
    b.stmt('looks_setsizeto', { SIZE: num(0) }), rec('out:size_zero', size()),
    b.stmt('looks_setsizeto', { SIZE: num(100) }),
    // Fencing: these coordinates are intentionally far outside the stage.
    b.stmt('motion_gotoxy', { X: num(10000), Y: num(-10000) }), rec('out:fence_far_x', xpos()), rec('out:fence_far_y', ypos()),
    b.stmt('motion_setx', { X: str('NaN') }), rec('out:nan_x', xpos()), rec('out:nan_y', ypos()),
    b.stmt('motion_gotoxy', { X: num(0), Y: num(0) }),
    b.stmt('motion_pointindirection', { DIRECTION: num(90) }),
    b.stmt('motion_movesteps', { STEPS: num(300) }), rec('out:after_move_x', xpos()), rec('out:after_move_dir', dir()),
    b.stmt('motion_ifonedgebounce'), rec('out:after_bounce_x', xpos()), rec('out:after_bounce_dir', dir()),
    // Pen commands include direct colour, HSV-style parameters, transparency and size clamping.
    b.stmt('pen_clear'),
    b.stmt('pen_setPenColorToColor', { COLOR: [9, '#ff0000'] }),
    b.stmt('pen_setPenSizeTo', { SIZE: num(0) }),
    b.stmt('pen_penDown'),
    b.stmt('motion_gotoxy', { X: num(-100), Y: num(-100) }),
    b.stmt('motion_gotoxy', { X: num(100), Y: num(-100) }),
    b.stmt('pen_setPenColorParamTo', { COLOR_PARAM: penParamMenu(b, 'color'), VALUE: num(120) }),
    b.stmt('pen_setPenColorParamTo', { COLOR_PARAM: penParamMenu(b, 'saturation'), VALUE: num(50) }),
    b.stmt('pen_setPenColorParamTo', { COLOR_PARAM: penParamMenu(b, 'brightness'), VALUE: num(150) }),
    b.stmt('pen_setPenColorParamTo', { COLOR_PARAM: penParamMenu(b, 'transparency'), VALUE: num(25) }),
    b.stmt('pen_changePenColorParamBy', { COLOR_PARAM: penParamMenu(b, 'color'), VALUE: num(20) }),
    b.stmt('pen_setPenSizeTo', { SIZE: num(5000) }),
    b.stmt('motion_gotoxy', { X: num(100), Y: num(100) }),
    b.stmt('pen_stamp'),
    b.stmt('pen_penUp'),
    // Touching edge and mouse are deterministic at the final position.
    rec('out:touching_edge', b.expr('sensing_touchingobject', { TOUCHINGOBJECTMENU: touchingMenu(b, '_edge_') })),
    rec('out:touching_mouse', b.expr('sensing_touchingobject', { TOUCHINGOBJECTMENU: touchingMenu(b, '_mouse_') })),
    rec('out:final_x', xpos()), rec('out:final_y', ypos())
  ]);
  finish('motion_looks_pen', b, { frames: 8 });
}


function functionCloneLimit() {
  const b = new ProjectBuilder('clone_limit');
  const make = b.procedure('makeClones', [], [
    b.stmt('control_repeat', { TIMES: num(305), SUBSTACK: b.chain([b.stmt('control_create_clone_of', { CLONE_OPTION: cloneMenu(b) })]) }),
    b.setVar('out:made', num(1))
  ], { warp: true, y: 160 });
  b.flag([b.callProc(make, []), b.setVar('out:after', num(1))]);
  finish('clone_limit', b, { frames: 5 });
}

function functionSpecialArguments() {
  const b = new ProjectBuilder('special_arguments');
  b.flag([
    b.setVar('out:is_compiled', b.expr('argument_reporter_boolean', {}, { VALUE: ['is compiled?'] })),
    b.setVar('out:is_turbowarp', b.expr('argument_reporter_boolean', {}, { VALUE: ['is TurboWarp?'] })),
    b.setVar('out:missing_boolean', b.expr('argument_reporter_boolean', {}, { VALUE: ['missing'] })),
    b.setVar('out:missing_string', b.expr('argument_reporter_string_number', {}, { VALUE: ['missing'] }))
  ]);
  finish('special_arguments', b, { frames: 4 });
}


function functionStopVariants() {
  const b = new ProjectBuilder('stop_variants');
  // stop this script prevents only the following statement in its own stack.
  b.flag([b.changeVar('out:stopthis_before', num(1)), b.stmt('control_stop', {}, { STOP_OPTION: ['this script', null] }, { mutation: { tagName: 'mutation', children: [], hasnext: 'true' } }), b.changeVar('out:stopthis_after', num(1))], 40, 40);
  // stop other scripts terminates the independent loop but not the stopping script.
  b.flag([b.stmt('control_forever', { SUBSTACK: b.chain([b.changeVar('out:otherloop', num(1)), b.stmt('control_wait', { DURATION: PN(0) })]) })], 300, 40);
  b.flag([
    b.stmt('control_wait', { DURATION: PN(0.08) }),
    b.stmt('control_stop', {}, { STOP_OPTION: ['other scripts in sprite', null] }, { mutation: { tagName: 'mutation', children: [], hasnext: 'true' } }),
    b.setVar('out:stopother_done', num(1))
  ], 300, 180);
  finish('stop_variants', b, { frames: 10 });
}

function functionStopAll() {
  const b = new ProjectBuilder('stop_all');
  b.flag([b.changeVar('out:before', num(1)), b.stmt('control_stop', {}, { STOP_OPTION: ['all', null] }, { mutation: { tagName: 'mutation', children: [], hasnext: 'true' } }), b.changeVar('out:after', num(1))]);
  b.flag([b.stmt('control_forever', { SUBSTACK: b.chain([b.changeVar('out:other', num(1)), b.stmt('control_wait', { DURATION: PN(0) })]) })], 300, 40);
  finish('stop_all', b, { frames: 5 });
}

console.log('generated micro projects');

function functionOperatorsCases() {
  const b = new ProjectBuilder('operators_casts'), out = [];
  const op = (opcode, inputs, fields) => b.expr(opcode, inputs, fields);
  const rec = (name, value) => { b.variable(name, 0); out.push(b.setVar(name, value)); };
  const vals = { nan: str('NaN'), inf: str('Infinity'), ninf: str('-Infinity'), negzero: str('-0'), empty: str(''), space: str(' '), hex: str('0x10'), exp: str('1e3'), big: str('9007199254740993'), booltrue: str('true'), boolfalse: str('false') };
  for (const [n, v] of Object.entries(vals)) {
    rec('out:add:' + n, op('operator_add', { NUM1: v, NUM2: num(0) }));
    rec('out:mul:' + n, op('operator_multiply', { NUM1: v, NUM2: num(2) }));
  }
  // Actual boolean reporters (not just the strings "true"/"false") as scalar inputs.
  const boolExpr = yes => op('operator_equals', { OPERAND1: num(1), OPERAND2: num(yes ? 1 : 2) });
  rec('out:add:boolean-true', op('operator_add', { NUM1: boolExpr(true), NUM2: num(0) }));
  rec('out:add:boolean-false', op('operator_add', { NUM1: boolExpr(false), NUM2: num(0) }));
  rec('out:mul:boolean-true', op('operator_multiply', { NUM1: boolExpr(true), NUM2: num(2) }));
  rec('out:mul:boolean-false', op('operator_multiply', { NUM1: boolExpr(false), NUM2: num(2) }));
  rec('out:join:boolean-true', op('operator_join', { STRING1: str(''), STRING2: boolExpr(true) }));
  rec('out:join:boolean-false', op('operator_join', { STRING1: str(''), STRING2: boolExpr(false) }));
  for (const [n, a, c] of [
    ['div-zero-zero', 0, 0], ['div-one-zero', 1, 0], ['div-negzero-one', '-0', 1], ['div-inf-inf', 'Infinity', 'Infinity'],
    ['mod-neg', '-7', 3], ['mod-neg2', 7, '-3'], ['mod-zero', 1, 0], ['mod-fraction', '5.5', '2.25'], ['mod-nan', 'NaN', 2],
    ['round-half', '0.5', 0], ['round-neghalf', '-0.5', 0], ['round-25', '2.5', 0], ['round-big', '4503599627370496.5', 0], ['round-nan', 'NaN', 0],
    ['random-int', 1, 3], ['random-float', '0.5', '1.5'], ['random-reversed', 3, 1], ['random-hex', '0x10', '0x12']
  ]) {
    const opcode = n.startsWith('div') ? 'operator_divide' : n.startsWith('mod') ? 'operator_mod' : n.startsWith('round') ? 'operator_round' : 'operator_random';
    rec('out:' + n, op(opcode, opcode === 'operator_round' ? { NUM: str(a) } : opcode === 'operator_random' ? { NUM1: str(a), NUM2: str(c) } : { NUM1: str(a), NUM2: str(c) }));
  }
  for (const [f, input] of [['abs', '-3.5'], ['floor', '-3.5'], ['ceiling', '-3.5'], ['sqrt', '-1'], ['sqrt', 'Infinity'], ['sin', '90'], ['sin', '1e10'], ['cos', '180'], ['tan', '90'], ['asin', '2'], ['acos', '-2'], ['atan', 'Infinity'], ['ln', '0'], ['ln', '-1'], ['log', '0'], ['log', '100'], ['e ^', '2'], ['e ^', 'Infinity'], ['10 ^', '3'], ['10 ^', '-Infinity']]) {
    rec(`out:math:${f}:${input}`, op('operator_mathop', { NUM: str(input) }, { OPERATOR: [f, null] }));
  }
  rec('out:join', op('operator_join', { STRING1: str('a'), STRING2: num(1e21) }));
  rec('out:join-empty', op('operator_join', { STRING1: str(''), STRING2: str('-0') }));
  for (const [n, idx, s] of [['letter-zero', 0, 'abc'], ['letter-neg', -1, 'abc'], ['letter-frac', '1.5', 'abc'], ['letter-nan', 'NaN', 'abc'], ['letter-inf', 'Infinity', 'abc'], ['letter-str', '2', 'abc'], ['letter-big', '1e100', 'abc']]) rec('out:' + n, op('operator_letter_of', { LETTER: str(idx), STRING: str(s) }));
  for (const [n, s] of [['length-empty', ''], ['length-space', ' '], ['length-unicode', '猫🐱'], ['length-0x', '0x10']]) rec('out:' + n, op('operator_length', { STRING: str(s) }));
  for (const [n, a, c] of [['contains-case', 'Abc', 'b'], ['contains-case2', 'Abc', 'B'], ['contains-empty', 'abc', ''], ['contains-space', 'abc', ' '], ['contains-num', '12345', 23]]) rec('out:' + n, op('operator_contains', { STRING1: str(a), STRING2: str(c) }));
  const truth = x => op('operator_equals', { OPERAND1: str(x), OPERAND2: str(x) });
  rec('out:not-empty', op('operator_not', { OPERAND: str('') }));
  rec('out:not-zero-string', op('operator_not', { OPERAND: str('0') }));
  rec('out:not-false-string', op('operator_not', { OPERAND: str('false') }));
  rec('out:not-space', op('operator_not', { OPERAND: str(' ') }));
  rec('out:and-mixed', op('operator_and', { OPERAND1: truth('1'), OPERAND2: str('0') }));
  rec('out:or-mixed', op('operator_or', { OPERAND1: truth('1'), OPERAND2: str('0') }));
  b.flag(out);
  finish('operators_casts', b, { frames: 4 });
}

function functionComparisonFormatting() {
  const b = new ProjectBuilder('comparisons_formatting'), out = [];
  const op = (opcode, inputs) => b.expr(opcode, inputs);
  const rec = (name, value) => { b.variable(name, 0); out.push(b.setVar(name, value)); };
  const triples = [
    ['eq-num-str', 'operator_equals', 1, '1'], ['eq-leading', 'operator_equals', 1, '01'], ['eq-space', 'operator_equals', 1, ' 1 '], ['eq-exp', 'operator_equals', 100, '1e2'], ['eq-nan', 'operator_equals', 'NaN', 'NaN'], ['eq-inf', 'operator_equals', 'Infinity', 'Infinity'], ['eq-negzero', 'operator_equals', '-0', 0], ['eq-case', 'operator_equals', 'abc', 'ABC'], ['eq-unicode-case', 'operator_equals', 'İ', 'i'], ['eq-empty-zero', 'operator_equals', '', 0], ['eq-space-zero', 'operator_equals', ' ', 0], ['eq-hex', 'operator_equals', '0x10', 16],
    ['lt-numstr', 'operator_lt', '10', 9], ['lt-alpha', 'operator_lt', 'abc', 'abd'], ['lt-case', 'operator_lt', 'A', 'a'], ['lt-numalpha', 'operator_lt', '10', 'abc'], ['lt-nan', 'operator_lt', 'NaN', 1], ['lt-negzero', 'operator_lt', '-0', 0], ['lt-infninf', 'operator_lt', '-Infinity', 'Infinity'], ['lt-big', 'operator_lt', '9007199254740993', '9007199254740992'],
    ['gt-numstr', 'operator_gt', '10', 9], ['gt-alpha', 'operator_gt', 'abc', 'abd'], ['gt-case', 'operator_gt', 'A', 'a'], ['gt-numalpha', 'operator_gt', '10', 'abc'], ['gt-nan', 'operator_gt', 'NaN', 1], ['gt-negzero', 'operator_gt', '-0', 0]
  ];
  for (const [n, opcode, a, c] of triples) rec('out:' + n, op(opcode, { OPERAND1: str(a), OPERAND2: str(c) }));
  // Formatting is observable after join forces numbers through Scratch's string conversion.
  for (const x of ['1e21', '1e20', '1e-7', '0.000001', '-0', 'NaN', 'Infinity', '-Infinity', '9007199254740993', '0.30000000000000004', '5e-324', '1.7976931348623157e308']) rec('out:format:' + x, op('operator_join', { STRING1: str(''), STRING2: str(x) }));
  for (const x of [0.1 + 0.2, 1e21, 1e-7, -0, 9007199254740993]) rec('out:formatnum:' + String(x), op('operator_join', { STRING1: str(''), STRING2: num(x) }));
  // Names are text even where the compiler knows them: 'box' is not 0.
  const names = [['costume', () => op('looks_costumenumbername', {}, { NUMBER_NAME: ['name', null] })], ['backdrop', () => op('looks_backdropnumbername', {}, { NUMBER_NAME: ['name', null] })],
    ['letter', () => op('operator_letter_of', { LETTER: num(1), STRING: str('box') })], ['join', () => op('operator_join', { STRING1: str('b'), STRING2: str('ox') })]];
  for (const [n, value] of names) for (const x of ['0', 'box', '']) for (const kind of ['equals', 'lt', 'gt']) rec(`out:name:${n}:${kind}:${x}`, op('operator_' + kind, { OPERAND1: value(), OPERAND2: str(x) }));
  b.flag(out);
  finish('comparisons_formatting', b, { frames: 4 });
}

function functionListOps() {
  const b = new ProjectBuilder('lists_odd_indexes'), out = [];
  b.list('work', ['a', 'b', 'c', '10', '']);
  b.list('letters', ['a', 'b', 'c']);
  b.list('mixed', [1, '1', '01', 'abc', '']);
  const op = (opcode, inputs, fields) => b.expr(opcode, inputs, fields);
  const rec = (name, value) => { b.variable(name, 0); out.push(b.setVar(name, value)); };
  // Pure reporters before mutation.
  for (const idx of ['0', '-1', '1.5', '2.5', 'NaN', 'Infinity', '', ' ', '1x', '2', 'last', 'random', 'all']) rec('out:item:' + idx, op('data_itemoflist', { INDEX: str(idx) }, { LIST: b.list('work') }));
  for (const x of ['1', 1, '01', 'abc', 'ABC', '', 'missing']) rec('out:itemnum:' + x, op('data_itemnumoflist', { ITEM: str(x) }, { LIST: b.list('mixed') }));
  for (const x of ['1', 1, '01', 'abc', 'ABC', '', 'missing']) rec('out:contains:' + x, op('data_listcontainsitem', { ITEM: str(x) }, { LIST: b.list('mixed') }));
  rec('out:contents:mixed', op('data_listcontents', {}, { LIST: b.list('mixed') }));
  rec('out:contents:letters', op('data_listcontents', {}, { LIST: b.list('letters') }));
  // Mutation probes use independent lists so one odd index cannot affect the next.
  let n = 0;
  const mutate = (kind, idx) => {
    const lname = 'm' + (++n), initial = ['a', 'b', 'c'];
    b.list(lname, initial);
    const stmts = kind === 'insert' ? [b.insertList(lname, str(idx), str('X'))] : kind === 'replace' ? [b.replaceList(lname, str(idx), str('X'))] : [b.deleteList(lname, str(idx))];
    out.push(...stmts);
    rec(`out:${kind}:${idx}:len`, b.listLenExpr(lname));
    rec(`out:${kind}:${idx}:contents`, op('data_listcontents', {}, { LIST: b.list(lname) }));
  };
  for (const kind of ['insert', 'replace', 'delete']) for (const idx of ['0', '-1', '1.5', '2.5', 'NaN', 'Infinity', '', ' ', '1x', '2', 'last', 'random', 'all']) mutate(kind, idx);
  // A huge preloaded list exercises the 200000-item misc limit without a slow loop.
  b.list('huge', Array(200000).fill('x'));
  out.push(b.addList('huge', str('overflow')));
  rec('out:huge:len', b.listLenExpr('huge'));
  b.flag(out);
  finish('lists_odd_indexes', b, { frames: 5 });
}

// A drawing without an area has no center either, so the edge of the stage stops it at the usual place.
function functionEmptyPicture() {
  const b = new ProjectBuilder('empty_picture');
  const dot = b.json; b.json = function () { const p = dot.call(this), c = p.targets[1].costumes[1]; c.rotationCenterX = 240; c.rotationCenterY = 180; return p; };
  const go = (n, x, y) => [b.stmt('motion_gotoxy', { X: num(x), Y: num(y) }), b.setVar(`out:x${n}`, b.expr('motion_xposition')), b.setVar(`out:y${n}`, b.expr('motion_yposition'))];
  b.flag([b.stmt('looks_switchcostumeto', { COSTUME: costumeMenu(b, 'dot') }), ...go(1, 0, 80), ...go(2, -100, -120), ...go(3, 900, 900), ...go(4, -900, -900)]);
  finish('empty_picture', b, { frames: 4 });
  writeFileSync(root + 'empty_picture/assets/cccccccccccccccccccccccccccccccc.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" viewBox="0 0 0 0"></svg>');
}

// Ghost and brightness stop at their ends, so what goes over is not there to come back from.
function functionEffectLimits() {
  const b = new ProjectBuilder('effect_limits');
  const change = (effect, n) => b.stmt('looks_changeeffectby', { CHANGE: num(n) }, { EFFECT: [effect, null] });
  const set = (effect, n) => b.stmt('looks_seteffectto', { VALUE: num(n) }, { EFFECT: [effect, null] });
  b.flag([change('GHOST', -50), change('GHOST', 30), set('BRIGHTNESS', 300), change('BRIGHTNESS', -50), change('COLOR', 500), change('FISHEYE', -500), set('WHIRL', 900), set('PIXELATE', -300), change('MOSAIC', 300)]);
  finish('effect_limits', b, { frames: 3, looks: true });
}

// Key names that are only known while the project runs.
function functionKeyNames() {
  const b = new ProjectBuilder('key_names'), out = [];
  b.variable('k', 0);
  for (const k of ['space', 'any', 'ANY', 'b', 'B', 'bat', 'a', 's', 'shift', 'up arrow', 'left arrow', 'enter', ' ', '', '5', '4']) {
    b.variable('out:' + k, 0);
    out.push(b.setVar('k', str(k)), b.setVar('out:' + k, b.expr('sensing_keypressed', { KEY_OPTION: b.variableExpr('k') })));
  }
  b.flag(out);
  finish('key_names', b, { frames: 3, keys: [' ', 'b', 'ArrowUp', '5'] });
}
