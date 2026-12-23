# Bloodwarp architecture and contracts

Bloodwarp runs Scratch projects in the browser. It must behave exactly like TurboWarp (compiler on, default options) and be much faster, first for pen/stamp movie projects and pen 3D engines (`tools/corpus/projects.json`).

```
project.json ──> engine/compiler (Blood → bwc.wasm) ──> project.wasm + static image + info JSON
                                                            │ imports memory
web/host (JS: loader, scheduler, IO, audio) ── engine/rt (Blood → rt.wasm, owns the memory)
                                                            │ command buffer in memory
web/render (JS + WebGL2) <──────────────────────────────────┘
```

The source of truth for behaviour is TurboWarp at the pinned commits in `tools/ref/vendor/` (run `sh tools/ref/setup.sh`). When this file and TurboWarp disagree about *behaviour*, TurboWarp wins; when they disagree about *layout or names*, this file wins.

## Ownership (edit only your paths)

| Path | Role |
|---|---|
| `engine/compiler/` | project.json → IR → types → wasm. |
| `engine/rt/` | values, strings, lists, math, target state, pen commands, GC. |
| `web/render/` | WebGL2 renderer. |
| `web/host/`, `web/index.html` | loader, scheduler, input, audio, monitors, player page. |
| `tools/conform/`, `tests/` | micro projects, comparison with TurboWarp, benchmarks. |
| `docs/architecture.md` | contracts. Changes go through the lead. |

## Values

A value is a 64-bit word (`i64` in wasm), NaN-boxed:

- Any word below `0xFFF9_0000_0000_0000` (unsigned) is an `f64`. NaN is `0x7FF8…0` or `0xFFF8…0`.
- `0xFFF9_0000_0000_0000 | b` is a boolean (b = 0/1).
- `0xFFFA_0000_0000_0000 | p` is a string; `p` is the 32-bit address of a string object.

String object (16-byte header, 8-aligned, immutable): `+0 u32 len` (UTF-16 units), `+4 u32 numState` (0 unknown, 1 `num` valid, 2 JS `Number(s)` is NaN), `+8 f64 num`, `+16 u16[len]`.
A string whose text is exactly the JS text of a finite number (`String(Number(s)) === s`, and not "-0") may be replaced by that number, except where it can reach `switch costume/backdrop` in a project that has such a string as a costume name (a string means name lookup first, a number means index). The runtime never makes this replacement; only the compiler does, on project data.

List header (16 bytes, 8-aligned): `+0 u32 data`, `+4 u32 len`, `+8 u32 cap`, `+12 u32 flags`. Elements are values, 8 bytes each. flags bit 0 (`ALLNUM`): every element is an f64 that is not NaN. Whoever writes a tagged value or NaN clears it; clear() sets it. flags bit 1 (`STATIC`): data lies in the static image; never free it, clear the bit when the list is reallocated. There is no length limit (compiled TurboWarp has none).

Generated code reads and writes list data and variables directly.

## Target struct (256 bytes, 8-aligned)

```
+0 x f64   +8 y f64   +16 direction f64   +24 size f64   +32 volume f64
+40 effects f64[7]: color fisheye whirl pixelate mosaic brightness ghost
+96 costume i32 (0-based in the sprite)  +100 visible i32  +104 draggable i32  +108 rotationStyle i32 (0 all around, 1 left-right, 2 don't rotate)
+112 spriteIndex i32 (index in info.targets)  +116 cloneId i32 (0 = original)  +120 penDown i32  +124 isStage i32
+128 penSize f64 (default 1)  +136 penColor f64 (66.66)  +144 penSaturation f64 (100)  +152 penBrightness f64 (100)  +160 penTransparency f64 (0)
+168 penRGBA f32[4] (r,g,b premultiplied by a, then a)
+184 vars u32 (address of this target's variable block)  +188 costumeBase i32 (global id of costume 0)  +192 costumeCount i32
+196 dirty i32 (set to 1 whenever anything visible changes)  +200.. private to engine/rt (fence cache etc.)
```

Costume metrics table (address `rt_metrics(count)`, written by the host once costumes are measured), 32 bytes per global costume id: `f64 width, height, centerX, centerY` in Scratch units (skin size and rotation centre).

## IO block (address `rt_io()`, 512 bytes)

```
+0 mouseX f64  +8 mouseY f64  +16 mouseDown i32  +20 redraw i32 (redrawRequested)
+24 timer f64 (seconds, updated once per frame like TurboWarp)  +32 stageWidth f64  +40 stageHeight f64
+48 fencing i32  +52 miscLimits i32  +56 highQualityPen i32  +60 turbo i32
+64 username value  +72 answer value  +80 loudness f64  +88 currentMSecs f64 (constant during a step)  +96 frameStart f64 (Date.now ms when stepThreads started)
+128 keys u8[256]: index = char code of the upper-case letter/digit/symbol, 32 space, 128 left, 129 up, 130 right, 131 down, 132 enter, 133 backspace, 134 delete, 135 shift, 136 caps lock, 137 scroll lock, 138 control, 139 escape, 140 insert, 141 home, 142 end, 143 page up, 144 page down, 0 any
```

## Pen command buffer (address `rt_cmd()`)

```
+0 lines ptr  +4 lineCount  +8 lineCap      line  = 10 f32 (r,g,b,a premultiplied; thickness; length; x0; -y0; dx; -dy) — TurboWarp's PenSkin attribute layout before renderQuality scaling
+12 stamps ptr +16 stampCount +20 stampCap  stamp = 16 f32 (globalCostumeId, x, y, direction, size, rotationStyle, color, fisheye, whirl, pixelate, mosaic, brightness, ghost, 0, 0, 0) (raw Scratch effect values)
+24 runs ptr  +28 runCount  +32 runCap      run   = 3 u32 (kind 0 line / 1 stamp, first, count), in draw order
+36 cleared i32 (1: clear the pen layer before the runs)  +40 lastKind i32 (-1 none)
+44 anyDirty i32 (set along with any target's dirty)  +48 i32 (host: a thread was started or stopped)  +52 i32 (passes of the last `spin` that did not look at the clock)
+64 the same three buffers as at +0, holding the frame before
```

`pen_clear` empties the buffer and sets `cleared`. The renderer consumes it once per frame (or before a colour readback), then calls `rt_cmd_reset()`. That swaps the buffers with those of the frame before, so that `rt_pen_repeats()` can tell when a project wiped the pen layer and drew the same thing again; the renderer then leaves the layer alone.

## rt.wasm exports

`v` = i64 value, `l` = list header address, `T` = target address, addresses are i32.

- Memory: `memory`, `rt_init()`, `rt_alloc(bytes) -> ptr` (16-aligned, zeroed), `rt_free(ptr)`, `rt_io()`, `rt_cmd()`, `rt_cmd_reset()`, `rt_cmd_grow(kind)`, `rt_metrics(count) -> ptr`.
- Strings for JS: `rt_str(units) -> v` (allocates; JS fills the u16 data), then usable everywhere.
- Casts (TurboWarp `cast.js`/`jsexecute.js` semantics): `rt_num(v)->f64` (NaN→0), `rt_num_nan(v)->f64` (plain JS Number), `rt_bool(v)->i32`, `rt_string(v)->v`.
- Compare: `rt_eq(v,v)->i32`, `rt_lt(v,v)`, `rt_gt(v,v)`.
- Text: `rt_join(v,v)->v`, `rt_letter(f64 index, v)->v`, `rt_length(v)->f64`, `rt_contains(v,v)->i32`.
- Math: `rt_mod(f64,f64)`, `rt_round(f64)`, `rt_sin/cos/tan` (degrees, TurboWarp rounding). The other functions come from the browser's `Math` as `h.*`, so they match TurboWarp to the last bit. `rt_random(r f64 in [0,1), a v, b v) -> f64`.
- Lists: `rt_list_get(l, idx v)->v`, `rt_list_push(l,v)`, `rt_list_insert(l,idx v,v)`, `rt_list_replace(l,idx v,v)`, `rt_list_delete(l,idx v)`, `rt_list_clear(l)`, `rt_list_find(l,v)->f64` (1-based, 0 = absent), `rt_list_has(l,v)->i32`, `rt_list_string(l)->v`, `rt_list_grow(l,minCap)`, `rt_list_copy(dst l, src l)`. Index values may be "last", "random", "all" exactly as in TurboWarp.
- Targets: `rt_goto(T,x,y)`, `rt_set_x`, `rt_set_y`, `rt_dir(T,f64)`, `rt_size(T,f64)`, `rt_costume(T,v)`, `rt_costume_index(T,f64 0-based)`, `rt_effect_set(T,i32 effect,f64)`, `rt_effect_change`, `rt_effects_clear(T)`, `rt_show(T,i32)`, `rt_rotation_style(T,i32)`, `rt_move(T,f64 steps,f64 cos,f64 sin)` (of the angle, from the browser's `Math`), `rt_bounce(T)` (the loader replaces it with `HostRuntime.bounce`, which measures the visible outline). Fencing, clamping and wrap rules as in `rendered-target.js` / `getFencedPositionOfDrawable`.
- Pen: `rt_pen_clear()`, `rt_pen_down(T)`, `rt_pen_up(T)`, `rt_pen_size(T,f64)`, `rt_pen_size_change`, `rt_pen_color(T,v)`, `rt_pen_param(T,i32 0 color 1 saturation 2 brightness 3 transparency,f64)`, `rt_pen_param_change`, `rt_pen_stamp(T)`. Moving with the pen down emits a line, as TurboWarp's pen extension does.
- Colors: `rt_look()`, `rt_look_others`, `rt_look_keep`, `rt_saw(T,v,v,i32)->i32`. The host keeps the colors it saw behind a sprite in the `rt_look` block. `rt_saw` answers "touching color" from them (0 or 1) as long as nothing on the stage changed, and returns 2 when the host has to look.
- Costume names for `rt_costume(T,v)`: `rt_costume_names(base i32, count i32, ptr to count values)`, called by the host per sprite.
- GC: `rt_root_add(ptr,bytes)`, `rt_root_remove(ptr)`: 8-aligned ranges of words that may hold values. `rt_list_root(l)`, `rt_list_unroot(l)`. `rt_gc_maybe()` is called by the host between frames only; it may move strings and must update every rooted word.
- Lists may start some way into their block (gap in the upper flag bits), so removing from the front does not move the rest.
- Strings neither move nor change between collections. Tables keyed by address (number spellings, short joins, costume names) rely on this and are emptied by every collection.

All of these are callable from JS and from generated code. They must not trap on any input.

## Compiler: bwc.wasm

`bwc_alloc(n)->ptr`, `bwc_parse(ptr,len)->ctx` (UTF-8 project.json), `bwc_size(ctx)->bytes` of the static image, `bwc_emit(ctx, base)->res`. The host allocates `base = rt_alloc(size)`, copies the image there, instantiates the module.
`res` = 8 u32: `wasm ptr,len, image ptr,len, info ptr,len, error ptr,len` (texts are UTF-8).

The generated module imports `rt.*` (every rt export it needs, plus `rt.memory`) and `h.*` (below), and exports `run(func i32, T i32, frame i32) -> i32` and `spin(func, T, frame, cmd i32, until f64) -> i32`. `spin` repeats `run` for a project's only thread until the picture changes, a thread starts or stops, or the time `until` is reached.

Status returned by `run`: 0 finished, 1 yielded (runnable), 2 waiting (runnable, but does not count as active in the sequencer loop), 3 yielded where it had yielded before, having changed nothing and read nothing that could differ within the frame.
A frame is `rt_alloc(frameSize)` bytes, zeroed: `+0 i32 state`, `+4 i32 child frame`, `+8 i32` private, 8-byte slots from `+16`. Generated code allocates, roots and frees children. The host roots the top frame, and when a thread stops early it walks the `+4` chain, calling `rt_root_remove` and `rt_free` on each. `"frame": 0` means the script never yields; pass 0.
Retiring from nested calls unwinds inside the generated module; `run` just returns 0.

### info JSON

```
{ "config": {"framerate":30,"turbo":false,"hq":false,"interpolation":false,"maxClones":300,"fencing":true,"miscLimits":true,"width":480,"height":360},
  "targets": [{"name","isStage","ptr","vars","varsSize","layerOrder","currentCostume","costumes":[{"name","md5ext","dataFormat","cx","cy","res"}],"costumeBase",
               "sounds":[{"name","md5ext","dataFormat","rate","sampleCount"}],"variables":[{"id","name","addr"}],"lists":[{"id","name","addr"}],"volume","tempo"}],
  "scripts": [{"target":0,"hat":"flag|key|broadcast|clone|click|backdrop|greater","arg":"...","func":3,"frame":64}],
  "monitors": [ ...verbatim project.json monitors without list values... ] }
```

A sprite's variables and list headers sit in one block `[vars, vars+varsSize)`: scalars first, then list headers. A clone gets a new block: scalars copied, lists deep-copied with `rt_list_copy`; `T.vars` points at it. Generated code addresses sprite-local variables through `T.vars`, stage variables at constant addresses.

### Host imports (`h.*`)

`now()->f64` (ms, Date.now), `days()->f64` (days since 2000), `random()->f64`, `key(v)->i32`, `broadcast(T,v,wait i32)->i32` (handle), `busy(handle)->i32` (a thread status: 0 finished, 1 running, 2 everything waited for is itself waiting, or a promise-style wait), `ask(T,v)->i32` (handle), `clone(T,v)`, `delete_clone(T)->i32` (1 if it was a clone), `stop_others(T)`, `stop_all()`, `touching(T,v)->i32`, `touching_color(T,v)->i32`, `color_touching(T,v,v)->i32`, `distance(T,v)->f64`, `goto(T,v)`, `towards(T,v)`, `backdrop(T,v,wait)->i32`, `sound(T,v,wait)->i32` (handle), `sound_stop()`, `sound_effect(T,i32 0 pitch 1 pan,f64,i32 change)->i32` (handle: Scratch waits one frame), `sound_effects_clear(T)`, `volume(T,f64,i32 change)->i32` (handle, as above), `of(v object, v property, T)->v`, `layer(T,i32 0 front 1 back 2 forward by,f64)`, `monitor(T,v id,i32 visible)`, `say(T,v,i32 think)`, `drag(T,i32)`, `current(i32)->f64` (year month date dayofweek hour minute second), `timer_reset()`, `sleep(f64 seconds)->i32` (handle), `unsay(T,v)`, `last_key()->v`, `loudness()->f64`, `online()->i32`, `user_id()->v`, `ext(T,i32 kind,v,v)->v` and `ext_do(T,i32 kind,v,v)->i32` (handle; kinds of 16 and more are waited for): the blocks of the music, text to speech and translate extensions, Scratch 2's pen hue and shade, and "glide to"; the kinds are listed in `front.blood` (`ext_stmt`) and `web/host/extensions.js`.

A rest or note ends between frames, up to a frame late, and the next one counts from when it should have ended. TurboWarp keeps asking within the frame instead, so there a note can end one frame earlier.

## Scheduler (host)

A port of `sequencer.js` `stepThreads` + `runtime.js` `_step`/`startHats` for compiled threads: same thread order, restart rules, `WORK_TIME`, `redrawRequested`, turbo, edge-activated hats, clone and stop semantics. One difference that cannot be observed: scratch-vm repeats passes until 75% of the frame time is used up, even if every script is only waiting. When all of them return 3, the next pass would go the same way, so the frame ends there.

## Test page API

`web/index.html?headless` exposes `window.ref` with the same methods as `tools/ref/page.js` (`load(id,{virtual,seed})`, `flag`, `step(n,{gpu,budget})`, `key`, `mouse`, `shot`, `state`), so `node tools/ref/run.mjs --page web/index.html ...` drives either engine. With `virtual: true` both use the same virtual clock and `Math.random` sequence.

## Fast paths in compiled code

- Numeric expressions are computed without type checks, because every non-number word reads as NaN. One NaN check at the root decides whether to repeat the work on the exact path.
- `batch.blood` does the same for a run of plain numeric `set` and `if` statements: it works on copies, checks once, and throws the copies away if anything was not a number.
- Scripts that cannot pause keep variables in wasm locals and write them back at calls and at the end. Scripts that can pause also write to memory every time.

## Renderer

- Costumes become textures when first drawn. Small ones share 1024x1024 pages. Large SVGs are rasterized only where `cover.js` found something to see.
- Textures have a budget (512 MB, or 256 MB on small devices). What was drawn longest ago is deleted and made again when needed. Nothing used in the current pass is deleted.
- Sprites and stamps are instances; one draw reads up to 16 textures. Each mix of effects gets its own shader program, compiled in the background; until it is ready the program with every effect is used. Costumes of a single color take color effects as a tint computed once on the CPU.
- When pictures cover the stage more than three times over, their opaque parts are first written to the depth buffer, so nothing is painted where it would be hidden. A part counts as opaque only after a second look half a pixel further (`proveSolid`), because seams between shapes can hide between two pixels.
- Between loading and the green flag, idle time goes to the slow work (`prepareNext`): examining large drawings, and all page-sized versions of drawings that contain a photo.
- Fully transparent stamps are skipped, and large ones are painted in pieces that leave out empty areas. Both must leave the picture unchanged.
- A frame is drawn only when something changed: a target's `dirty`, a pen command, `requestRedraw`, or `renderer.stale`. Even then nothing is drawn if every target looks as it did and the pen layer is the same; the browser keeps showing the last picture.
- The player skips a step while the GPU has two frames left to finish, so the displayed FPS is what was really drawn.

## Loading

- `web/host/net.js` runs first, inside the HTML (`boot.js`). It starts the engine download, the project's title and token, the project, and each asset as soon as its name appears in the project data that is still arriving. Sounds wait until no picture does.
- Projects are kept in the Cache API under the time Scratch says they last changed.
- When nothing at all arrives for five seconds, whatever is still open is dropped and asked for again.
- Pictures are opened (parsed, decoded) when first needed; `image-size.js` reads a bitmap's size from its header. If a frame needs a picture that is not open yet, `runtime.held` keeps the frame as it is until it is. Projects that measure outlines (`looksAtPictures`) open all pictures before they start.
- Fonts are downloaded only for drawings that use them. The `AudioContext` is made after the start button is shown.

## Site

`tools/site.mjs` bundles the scripts and gathers the published files in `out/site`, under names that contain a hash and may be cached for good, and `wrangler deploy` publishes them. `worker/api.js` only passes on a project's title and token, since Scratch does not let other sites read them. `tools/serve.mjs` serves the same layout locally.

## Building

Blood 0.0.19 (`~/.blood/bin/blood`), a wasm-capable clang in `BLOOD_CC` and `wasm-ld` on PATH. `sh build.sh` builds every wasm into `dist/`.

`tools/rtcc` stands in for clang when building the runtime. Blood saves and restores its arena around every exported function; the runtime never uses the arena and is called a million times a frame, so those wrappers are replaced by plain calls. The build fails if runtime code ever touches the arena. The check that a raw pointer is not 0 is dropped as well, and the runtime's functions are marked `@overflow(wrap)`: both would add a branch to every memory access.
