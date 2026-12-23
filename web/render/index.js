// MPL-2.0. WebGL renderer behaviour ported from TurboWarp scratch-render.
import {findCover, proveSolid, gridCover, gridSolid, moveBox} from './cover.js';
import {tightBounds} from './hull.js';
import {ortho, Affine, computeDrawableAffine, moveDrawableAffine, aabbFromAffine, Bounds} from './math.js';
import {convertEffects, tintColor, transformColor, transformPoint} from './effects.js';
import {CostumeStore} from './costumes.js';
import {BubbleStore} from './bubbles.js';
import {Silhouette} from './silhouette.js';
import {createProgram, spriteSources, uniformLocations, createTexture, setTextureFilter} from './gl.js';

const FLOATS_PER_LINE = 10;
const LINE_CAP_FLOATS = 65536;
const MOST_LINES = 100000;
const INSTANCE_STRIDE = 36;
const INSTANCE_CAPACITY = 8192;
const BG = [1, 1, 1, 1];

const INSTANCED_VERT = `#version 300 es
precision highp float;
in vec2 a_texCoord;
in vec4 a_modelA;
in vec2 a_modelB;
in vec4 a_uvRect;
in vec4 a_fx0;
in vec4 a_fx1;
in vec2 a_skinSize;
in vec4 a_place;
in vec4 a_texture;
in vec4 a_part;
in vec4 a_limit;
out vec2 v_texCoord;
flat out vec4 v_uvRect;
flat out vec4 v_fx1;
flat out vec4 v_texture;
flat out vec4 v_limit;
flat out vec4 v_fx0;
flat out vec2 v_skinSize;
void main() {
    // Only the part of the costume that shows. Texture x runs against stage x.
    vec2 at = mix(a_part.xy, a_part.zw, a_texCoord);
    vec2 corner = vec2(0.5 - at.x, at.y - 0.5);
    vec2 world = a_modelA.xy * corner.x + a_modelA.zw * corner.y + a_modelB;
    gl_Position = vec4(world * a_place.xy + a_place.zw, 1.0 - a_texture.z / 8192.0, 1.0); // later is nearer
    v_texCoord = at;
    v_uvRect = a_uvRect;
    v_fx1 = a_fx1;
    v_texture = a_texture;
    v_limit = a_limit;
    v_fx0 = a_fx0;
    v_skinSize = a_skinSize;
}`;

// Marks where opaque parts will be, so that nothing is painted below them.
const SOLID_VERT = `#version 300 es
precision highp float;
in vec2 a_texCoord;
in vec4 a_modelA;
in vec4 a_modelB; // offset, order
in vec4 a_place;
in vec4 a_part;
void main() {
    vec2 at = mix(a_part.xy, a_part.zw, a_texCoord);
    vec2 world = a_modelA.xy * (0.5 - at.x) + a_modelA.zw * (at.y - 0.5) + a_modelB.xy;
    gl_Position = vec4(world * a_place.xy + a_place.zw, 1.0 - a_modelB.z / 8192.0, 1.0);
}`;
const SOLID_FRAG = `#version 300 es
precision mediump float;
out vec4 color;
void main() { color = vec4(0.0); }`;
const SOLID_STRIDE = 16;
const SOLID_CAPACITY = 4096;
// Every effect is compiled in only where it is used: movie projects cover the stage a hundred times over
// in one frame, so each test per pixel counts. TINT: the costume has one color, worked out beforehand.
const INSTANCED_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_skins[16];
in vec2 v_texCoord;
flat in vec4 v_limit; // the texels of this costume: left, top, right, bottom
flat in vec4 v_texture; // slot, tint green, order
flat in vec4 v_uvRect;
flat in vec4 v_fx1; // mosaic, brightness, ghost, mask
flat in vec4 v_fx0; // color, fisheye, whirl, pixelate
flat in vec2 v_skinSize;
out vec4 color;
const float epsilon = 1e-3;
#ifdef COLOR
vec3 convertRGB2HSV(vec3 rgb) {
    const vec4 hueOffsets = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 temp1 = rgb.b > rgb.g ? vec4(rgb.bg, hueOffsets.wz) : vec4(rgb.gb, hueOffsets.xy);
    vec4 temp2 = rgb.r > temp1.x ? vec4(rgb.r, temp1.yzx) : vec4(temp1.xyw, rgb.r);
    float m = min(temp2.y, temp2.w);
    float C = temp2.x - m;
    float V = temp2.x;
    return vec3(abs(temp2.z + (temp2.w - temp2.y) / (6.0 * C + epsilon)), C / (temp2.x + epsilon), V);
}
vec3 convertHue2RGB(float hue) {
    float r = abs(hue * 6.0 - 3.0) - 1.0;
    float g = 2.0 - abs(hue * 6.0 - 2.0);
    float b = 2.0 - abs(hue * 6.0 - 4.0);
    return clamp(vec3(r, g, b), 0.0, 1.0);
}
vec3 convertHSV2RGB(vec3 hsv) {
    vec3 rgb = convertHue2RGB(hsv.x);
    float c = hsv.z * hsv.y;
    return rgb * c + hsv.z - c;
}
#endif
const vec2 kCenter = vec2(0.5, 0.5);
vec4 skin(vec2 uv) {
#ifdef SINGLE
    return textureLod(u_skins[0], uv, 0.0);
#else
    switch (int(v_texture.x)) {
${Array.from({length: 16}, (_, i) => `    case ${i}: return textureLod(u_skins[${i}], uv, 0.0);`).join('\n')}
    }
    return vec4(0.0);
#endif
}
void main() {
    int mask = int(v_fx1.w);
    vec2 at = v_texCoord;
#ifdef MOSAIC
    if ((mask & 16) != 0) at = fract(v_fx1.x * at);
#endif
#ifdef PIXELATE
    if ((mask & 8) != 0) {
        vec2 pixelTexelSize = v_skinSize / v_fx0.w;
        at = (floor(at * pixelTexelSize) + kCenter) / pixelTexelSize;
    }
#endif
#ifdef WHIRL
    if ((mask & 4) != 0) {
        const float kRadius = 0.5;
        vec2 offset = at - kCenter;
        float whirlFactor = max(1.0 - (length(offset) / kRadius), 0.0);
        float whirlActual = v_fx0.z * whirlFactor * whirlFactor;
        float sinWhirl = sin(whirlActual);
        float cosWhirl = cos(whirlActual);
        at = mat2(cosWhirl, -sinWhirl, sinWhirl, cosWhirl) * offset + kCenter;
    }
#endif
#ifdef FISHEYE
    if ((mask & 2) != 0) {
        vec2 vec = (at - kCenter) / kCenter;
        float vecLength = length(vec);
        float r = pow(min(vecLength, 1.0), v_fx0.y) * max(1.0, vecLength);
        at = kCenter + r * (vec / vecLength) * kCenter;
    }
#endif
    vec2 uv = v_uvRect.xy + at * v_uvRect.zw;
#ifdef LIMIT
    uv = clamp(uv, v_limit.xy, v_limit.zw);
#endif
    color = skin(uv);
    if (color.a == 0.0) {
        color = vec4(0.0);
        return;
    }
    if ((mask & 256) != 0) color.rgb = vec3(v_fx0.x, v_texture.y, v_fx1.y) * color.a;
#if defined(COLOR) || defined(BRIGHTNESS)
    if ((mask & 33) != 0) {
        color.rgb = clamp(color.rgb / (color.a + epsilon), 0.0, 1.0);
#ifdef COLOR
        if ((mask & 1) != 0) {
            vec3 hsv = convertRGB2HSV(color.xyz);
            const float minLightness = 0.11 / 2.0;
            const float minSaturation = 0.09;
            if (hsv.z < minLightness) hsv = vec3(0.0, 1.0, minLightness);
            else if (hsv.y < minSaturation) hsv = vec3(0.0, minSaturation, hsv.z);
            hsv.x = mod(hsv.x + v_fx0.x, 1.0);
            if (hsv.x < 0.0) hsv.x += 1.0;
            color.rgb = convertHSV2RGB(hsv);
        }
#endif
        if ((mask & 32) != 0) color.rgb = clamp(color.rgb + vec3(v_fx1.y), vec3(0), vec3(1));
        color.rgb *= color.a + epsilon;
    }
#endif
    color *= v_fx1.z;
}`;
// Textures one draw can read from.
const TEXTURE_SLOTS = 16;
// Words of a target that decide its picture: x, y, direction, size, effects, costume, visible,
// rotation style, costume base and count.
const SEEN = [0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27, 47, 48];
const SEEN_WORDS = SEEN.length;
// Draws that begin at this picture or later share one description of the instance buffer.
const SHARED_PLACE = 256;
const WHOLE = [0, 0, 1, 1];
const MOVING_EFFECTS = 6; // fisheye, whirl
const SCATTERING_EFFECTS = 24; // pixelate, mosaic: any part can show anywhere
const COLOR_EFFECTS = 33; // color, brightness
const TINT = 256;
const FEATURES = ['COLOR', 'FISHEYE', 'WHIRL', 'PIXELATE', 'MOSAIC', 'BRIGHTNESS', 'LIMIT', 'SINGLE']; // the bits of effectMask, but the last two
const LIMIT = 64; // the effects can lead outside of what the texture holds of the costume
const ALL_FEATURES = 127;
const SINGLE = 128; // every picture of the draw comes from the same texture
// Past this many changes of program in a frame, one program with everything is quicker.
const MOST_SPLITS = 64;

const colorMatches = (a, b, offset = 0) => (
    (a[0] & 0b11111000) === (b[offset + 0] & 0b11111000) &&
    (a[1] & 0b11111000) === (b[offset + 1] & 0b11111000) &&
    (a[2] & 0b11110000) === (b[offset + 2] & 0b11110000)
);
const maskMatches = (a, b) => (
    a[3] > 0 &&
    (a[0] & 0b11111100) === (b[0] & 0b11111100) &&
    (a[1] & 0b11111100) === (b[1] & 0b11111100) &&
    (a[2] & 0b11111100) === (b[2] & 0b11111100)
);
const packColor = color => ((color[0] & 255) << 16) | ((color[1] & 255) << 8) | (color[2] & 255);
const unpackColor = packed => [(packed >>> 16) & 255, (packed >>> 8) & 255, packed & 255];
const LOOK_BYTES = 112, LOOK_COLORS = 64; // as in rt.blood

class Renderer {
    constructor (canvas, {width = 480, height = 360, hq = false} = {}) {
        this.canvas = canvas;
        const gl = canvas.getContext('webgl2', {
            alpha: true,
            depth: true,
            antialias: false,
            powerPreference: 'default'
        });
        if (!gl) throw new Error('WebGL2 is not available');
        this.gl = gl;
        this.stageWidth = width;
        this.stageHeight = height;
        this.hq = !!hq;
        this.costumes = new CostumeStore(gl);
        this.bubbles = new BubbleStore(gl);
        this.projection = ortho(-width / 2, width / 2, -height / 2, height / 2, -1, 1);
        this.drawStats = {drawCalls: 0, stamps: 0, lines: 0, totalDrawCalls: 0, totalStamps: 0, totalLines: 0};
        this._affine = new Affine();
        this._bounds = new Bounds();
        this._queryStates = new Map();
        this._position = [0, 0];
        this._candidates = [];
        this._union = new Bounds();
        this.penReads = 0;
        this._scene = {layers: [], target: 0, costumes: null, outlines: 0, penReads: 0, hq: false, age: 0, ages: new Uint32Array(0), colors: new Uint32Array(0), across: 0, middleX: 0, middleY: 0};
        this._queryBox = new Bounds();
        this._rawEffects = new Float64Array(7);
        this._fx = new Float64Array(7);
        this._color = new Uint8ClampedArray(4);
        this._blend = new Uint8ClampedArray(4);
        this._local = [0, 0];
        this.fences = [];
        this.batchCount = 0;
        this.batchFeatures = 0;
        this.splits = 0; // changes of program in this frame
        this.examined = 0; // costumes looked through in this frame
        this._tint = [0, 0, 0];
        this._block = {u: 0, v: 0, uw: 0, vh: 0};
        this._blockPart = [0, 0, 1, 1];
        this.batchTextures = [];
        this.batchFilters = [];
        this.segments = []; // draws waiting for _flushInstances
        this.segmentStart = 0;
        this.pointedAt = -1;
        this.solidCount = 0;
        this.batchArea = 0;
        this.boundTextures = [];
        this.boundSamplers = [];
        // Set when something other than the project changed the picture: a new size, bubble or image.
        this.stale = true;
        this._quadModel = new Float32Array(16);
        this._quadUniforms = new Map();
        this._programs = new Map();
        // Last WebGL state set through the helpers below, to skip repeated calls.
        this._glProgram = null;
        this._glFramebuffer = null;
        this._glVAO = null;
        this._glViewportW = -1;
        this._glViewportH = -1;
        this._glActiveTexture = 0;
        this._clearR = NaN; this._clearG = NaN; this._clearB = NaN; this._clearA = NaN;
        this._quadTexture = null;
        this._quadNearest = false;
        this._lineView = null;
        this._segmentPool = [];
        this._batchPool = [];
        this._initGL();
        canvas.width = width;
        canvas.height = height;
        this.penQuality = 1;
        this._createPenLayer(width, height);
        this._setHQ(hq, true);
    }

    _initGL () {
        const gl = this.gl;
        this._depthAttachment = [gl.DEPTH_ATTACHMENT];
        gl.disable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

        // Shared quad geometry, exactly matching scratch-render's position/texture-coordinate pairs.
        const quad = new Float32Array([
            -0.5, -0.5, 1, 0,
            0.5, -0.5, 0, 0,
            -0.5, 0.5, 1, 1,
            -0.5, 0.5, 1, 1,
            0.5, -0.5, 0, 0,
            0.5, 0.5, 0, 1
        ]);
        this.quadBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

        this.spriteVAO = gl.createVertexArray();
        gl.bindVertexArray(this.spriteVAO);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);

        this.instanceData = new Float32Array(INSTANCE_CAPACITY * INSTANCE_STRIDE);
        this.instanceBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.instanceData.byteLength, gl.DYNAMIC_DRAW);
        // By the first picture of a draw; see _instancesFrom.
        this.instanceVAOs = [];
        gl.bindVertexArray(null);

        this.solidProgram = createProgram(gl, SOLID_VERT, SOLID_FRAG, {a_texCoord: 1, a_modelA: 2, a_modelB: 3, a_place: 4, a_part: 5});
        this.solidVAO = gl.createVertexArray();
        gl.bindVertexArray(this.solidVAO);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
        this.solidData = new Float32Array(SOLID_CAPACITY * SOLID_STRIDE);
        this.solidBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.solidBuffer);
        for (let i = 0; i < 4; i++) {
            gl.enableVertexAttribArray(2 + i);
            gl.vertexAttribPointer(2 + i, 4, gl.FLOAT, false, SOLID_STRIDE * 4, i * 16);
            gl.vertexAttribDivisor(2 + i, 1);
        }
        gl.bindVertexArray(null);

        // Pen line geometry and attributes.
        this.lineProgram = createProgram(gl, ...spriteSources('line', 0), {
            a_position: 0,
            a_lineColor: 2,
            a_lineThicknessAndLength: 3,
            a_penPoints: 4
        });
        this.lineUniforms = uniformLocations(gl, this.lineProgram, ['u_stageSize', 'u_skin']);
        this.lineVAO = gl.createVertexArray();
        gl.bindVertexArray(this.lineVAO);
        this.linePositionBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.linePositionBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([1, 0, 0, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
        this.lineDataBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineDataBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, LINE_CAP_FLOATS * 4, gl.STREAM_DRAW);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 40, 0);
        gl.vertexAttribDivisor(2, 1);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 40, 16);
        gl.vertexAttribDivisor(3, 1);
        gl.enableVertexAttribArray(4);
        gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 40, 24);
        gl.vertexAttribDivisor(4, 1);
        gl.bindVertexArray(null);

        [this.nearestSampler, this.linearSampler] = [gl.NEAREST, gl.LINEAR].map(filter => {
            const sampler = gl.createSampler();
            for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.samplerParameteri(sampler, name, filter);
            for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.samplerParameteri(sampler, name, gl.CLAMP_TO_EDGE);
            return sampler;
        });
        this.parallelCompile = gl.getExtension('KHR_parallel_shader_compile');
        this.instancePrograms = new Array(SINGLE * 2).fill(null);
        for (const features of [0, ALL_FEATURES]) this._finishProgram(features, this._startProgram(features));
        this.lineScaleData = new Float32Array(LINE_CAP_FLOATS);
    }

    // WebGL state is repeated every frame; a compare is cheaper than the call.
    _useProgram (program) {
        if (this._glProgram !== program) {
            this.gl.useProgram(program);
            this._glProgram = program;
        }
    }

    _bindFramebuffer (framebuffer) {
        if (this._glFramebuffer !== framebuffer) {
            this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, framebuffer);
            this._glFramebuffer = framebuffer;
        }
    }

    _setViewport (width, height) {
        if (this._glViewportW !== width || this._glViewportH !== height) {
            this.gl.viewport(0, 0, width, height);
            this._glViewportW = width;
            this._glViewportH = height;
        }
    }

    _setClearColor (r, g, b, a) {
        if (this._clearR !== r || this._clearG !== g || this._clearB !== b || this._clearA !== a) {
            this.gl.clearColor(r, g, b, a);
            this._clearR = r; this._clearG = g; this._clearB = b; this._clearA = a;
        }
    }

    _bindVertexArray (vao) {
        if (this._glVAO !== vao) {
            this.gl.bindVertexArray(vao);
            this._glVAO = vao;
        }
    }

    _activeTexture (unit) {
        if (this._glActiveTexture !== unit) {
            this.gl.activeTexture(this.gl.TEXTURE0 + unit);
            this._glActiveTexture = unit;
        }
    }

    // Describing where a draw's first picture lies takes 30 calls, more than all the rest of a small draw.
    // Scenes break at the same few places picture after picture, so each place is described once.
    _instancesFrom (first) {
        const at = Math.min(first, SHARED_PLACE), {gl} = this;
        let vao = this.instanceVAOs[at];
        const fresh = !vao;
        if (fresh) vao = this.instanceVAOs[at] = gl.createVertexArray();
        this._bindVertexArray(vao);
        if (fresh) {
            gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
            gl.enableVertexAttribArray(1);
            gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
        }
        if (at === SHARED_PLACE ? this.pointedAt !== first : fresh) {
            gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
            this._pointInstances(first);
            if (at === SHARED_PLACE) this.pointedAt = first;
        }
    }

    // Where the draw's first picture lies in the instance buffer.
    _pointInstances (first) {
        const gl = this.gl, stride = INSTANCE_STRIDE * 4, start = first * stride;
        const attr = (location, size, offset) => {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, start + (offset * 4));
            gl.vertexAttribDivisor(location, 1);
        };
        attr(2, 4, 0);  // model m0,m1,m4,m5
        attr(3, 2, 4);  // model m12,m13
        attr(4, 4, 6);  // uv origin+size
        attr(5, 4, 10); // color fisheye whirl pixelate
        attr(6, 4, 14); // mosaic brightness ghost, effect bits, 256: one color
        attr(7, 2, 18); // logical skin width/height
        attr(8, 4, 20); // scale and offset from stage to clip space
        attr(9, 4, 24); // texture slot, tint green, order
        attr(10, 4, 28); // part of the costume to draw
        attr(11, 4, 32); // edges of the costume in the texture
    }

    _startProgram (features) {
        const gl = this.gl, program = gl.createProgram();
        const defines = FEATURES.filter((_, i) => features & (1 << i)).map(name => `#define ${name}\n`).join('');
        for (const [type, source] of [[gl.VERTEX_SHADER, INSTANCED_VERT], [gl.FRAGMENT_SHADER, INSTANCED_FRAG]]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source.replace('es\n', `es\n${defines}`));
            gl.compileShader(shader);
            gl.attachShader(program, shader);
            gl.deleteShader(shader);
        }
        ['a_texCoord', 'a_modelA', 'a_modelB', 'a_uvRect', 'a_fx0', 'a_fx1', 'a_skinSize', 'a_place', 'a_texture', 'a_part', 'a_limit']
            .forEach((name, i) => gl.bindAttribLocation(program, i + 1, name));
        gl.linkProgram(program);
        return program;
    }

    _finishProgram (features, program) {
        const gl = this.gl;
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(`WebGL program link failed: ${gl.getProgramInfoLog(program)} ${gl.getAttachedShaders(program).map(x => gl.getShaderInfoLog(x)).join(' ')}`);
        }
        this._useProgram(program);
        gl.uniform1iv(gl.getUniformLocation(program, 'u_skins'), Array.from({length: TEXTURE_SLOTS}, (_, i) => i));
        this.instancePrograms[features] = {program, ready: true};
    }

    // The set of effects to draw with: the exact one once the browser has compiled it in the
    // background, and everything until then, so that a new effect never stops the movie.
    _programFor (features, otherwise = ALL_FEATURES) {
        const entry = this.instancePrograms[features];
        if (entry && entry.ready) return features;
        if (!this.parallelCompile) return otherwise;
        if (!entry) this.instancePrograms[features] = {program: this._startProgram(features), ready: false};
        else if (entry.asked !== this.costumes.time) {
            entry.asked = this.costumes.time;
            if (this.gl.getProgramParameter(entry.program, this.parallelCompile.COMPLETION_STATUS_KHR)) {
                this._finishProgram(features, entry.program);
                return features;
            }
        }
        return otherwise;
    }

    _spriteProgram (mode = 'default', effects = 0) {
        const key = `${mode}:${effects}`;
        let program = this._programs.get(key);
        if (!program) {
            program = createProgram(this.gl, ...spriteSources(mode, effects), {a_position: 0, a_texCoord: 1});
            this._programs.set(key, program);
        }
        return program;
    }

    _createPenLayer (width, height) {
        const gl = this.gl;
        if (this.penTexture) gl.deleteTexture(this.penTexture);
        if (this.penFramebuffer) gl.deleteFramebuffer(this.penFramebuffer);
        this.penWidth = Math.max(1, Math.round(width));
        this.penHeight = Math.max(1, Math.round(height));
        this.penTexture = createTexture(gl, this.penWidth, this.penHeight, gl.NEAREST);
        this.penFramebuffer = gl.createFramebuffer();
        this._bindFramebuffer(this.penFramebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.penTexture, 0);
        if (this.penDepth) gl.deleteRenderbuffer(this.penDepth);
        this.penDepth = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, this.penDepth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, this.penWidth, this.penHeight);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.penDepth);
        this._setClearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this._bindFramebuffer(null);
        this.penSilhouette = new Silhouette();
        this.penPixels = new Uint8ClampedArray(this.penWidth * this.penHeight * 4);
        this.penSilDirty = this.penEmpty = true;
        this.penLost = true; // whatever was drawn before
    }

    _copyOldPenTexture (oldTexture) {
        // Preserve the previous pen image exactly like TurboWarp does when render quality changes.
        const gl = this.gl;
        this._bindFramebuffer(this.penFramebuffer);
        this._setViewport(this.penWidth, this.penHeight);
        const program = this._spriteProgram('default', 0);
        this._useProgram(program);
        this._bindVertexArray(this.spriteVAO);
        const locations = uniformLocations(this.gl, program, ['u_projectionMatrix', 'u_modelMatrix', 'u_skin', 'u_skinSize']);
        const projection = ortho(this.penWidth / 2, this.penWidth / -2, this.penHeight / -2, this.penHeight / 2, -1, 1, new Float32Array(16));
        const model = new Float32Array(16);
        model[0] = this.penWidth; model[5] = this.penHeight; model[10] = 1; model[15] = 1;
        gl.uniformMatrix4fv(locations.u_projectionMatrix, false, projection);
        gl.uniformMatrix4fv(locations.u_modelMatrix, false, model);
        gl.uniform2f(locations.u_skinSize, this.penWidth, this.penHeight);
        this._activeTexture(0);
        gl.bindTexture(gl.TEXTURE_2D, oldTexture);
        setTextureFilter(gl, oldTexture, true);
        gl.uniform1i(locations.u_skin, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        this._bindFramebuffer(null);
    }

    _setHQ (hq, initial = false) {
        this.stale = true;
        const oldTexture = this.penTexture;
        const oldFramebuffer = this.penFramebuffer;
        const oldQuality = this.penQuality;
        this.hq = !!hq;
        const quality = this.hq ? this.canvas.width / this.stageWidth : 1;
        if (!initial && quality === oldQuality) return;
        this.penQuality = quality;
        const width = Math.round(this.stageWidth * quality);
        const height = Math.round(this.stageHeight * quality);
        if (!initial && oldTexture && (width !== this.penWidth || height !== this.penHeight)) {
            this.penTexture = null;
            this.penFramebuffer = null;
            const empty = this.penEmpty;
            this._createPenLayer(width, height);
            this._copyOldPenTexture(oldTexture);
            this.penEmpty = empty;
            this.gl.deleteTexture(oldTexture);
            this.gl.deleteFramebuffer(oldFramebuffer);
        } else if (initial) {
            this._createPenLayer(width, height);
        }
    }

    async addCostume (globalId, data) {
        return this.costumes.addCostume(globalId, data);
    }

    // Forget the previous project: its textures, bubbles and pen marks.
    reset (width = this.stageWidth, height = this.stageHeight) {
        this.costumes.dispose();
        this.bubbles.dispose();
        this.costumes = new CostumeStore(this.gl);
        this.costumes.lazy = !!this.lazy;
        this.costumes.onOutline = () => this.forgetLook();
        this.rt = null;
        this.bubbles = new BubbleStore(this.gl);
        this._queryStates.clear();
        this._candidates.length = this._scene.layers.length = 0;
        this._scene.target = 0;
        this._viewsBuffer = this._views = null;
        this.setStageSize(width, height);
        this._createPenLayer(Math.round(width * this.penQuality), Math.round(height * this.penQuality));
    }

    setStageSize (width, height) {
        if (width === this.stageWidth && height === this.stageHeight) return;
        this.stageWidth = width;
        this.stageHeight = height;
        this.projection = ortho(-width / 2, width / 2, -height / 2, height / 2, -1, 1);
        this._createPenLayer(Math.round(width * this.penQuality), Math.round(height * this.penQuality));
    }

    resize (width, height) {
        this.stale = true;
        const ratio = window.devicePixelRatio || 1;
        const newWidth = Math.round(width * ratio);
        const newHeight = Math.round(height * ratio);
        if (this.canvas.width !== newWidth || this.canvas.height !== newHeight) {
            this.canvas.width = newWidth;
            this.canvas.height = newHeight;
        }
        this._setHQ(this.hq);
    }

    setHQ (hq) {
        this._setHQ(hq);
    }

    setBubble (targetPtr, text, isThink) {
        this.stale = true;
        this.bubbles.setBubble(targetPtr, text, isThink);
    }

    _memoryViews (memory) {
        const buffer = memory.buffer;
        if (this._viewsBuffer === buffer) return this._views;
        const views = {
            buffer,
            u8: new Uint8Array(buffer),
            i32: new Int32Array(buffer),
            u32: new Uint32Array(buffer),
            f32: new Float32Array(buffer),
            f64: new Float64Array(buffer)
        };
        this._viewsBuffer = buffer;
        this._views = views;
        return views;
    }

    _consumePen (v, cmdPtr) {
        const ci = cmdPtr >> 2;
        if (!this._penChanges(v, ci)) return;
        const linesPtr = v.u32[ci];
        const stampsPtr = v.u32[(ci + 3)];
        const runsPtr = v.u32[(ci + 6)];
        const runCount = v.u32[(ci + 7)];
        this.penChanged = this.drew = true;
        this.forgetLook();
        this.costumes.nextPass();
        const gl = this.gl;
        this._bindFramebuffer(this.penFramebuffer);
        this._setViewport(this.penWidth, this.penHeight);
        if (v.i32[(ci + 9)]) {
            this._setClearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            this.penSilDirty = this.penEmpty = true;
        }
        let hasLines = false;
        for (let r = 0; r < runCount; r++) {
            const ri = (runsPtr + r * 12) >> 2;
            if (v.u32[ri] === 0 && v.u32[ri + 2]) {
                hasLines = true;
                break;
            }
        }
        const lineCount = v.u32[(ci + 1)], many = lineCount > MOST_LINES;
        if (hasLines && !many) this._uploadLines(v, linesPtr, lineCount);
        for (let r = 0; r < runCount; r++) {
            const ri = (runsPtr + r * 12) >> 2;
            const kind = v.u32[ri];
            const first = v.u32[ri + 1];
            const count = v.u32[ri + 2];
            if (!count) continue;
            this.penEmpty = false;
            if (kind === 0 && many) {
                // A project can draw millions in one frame, more than fits in one buffer.
                for (let at = first, end = first + count; at < end; at += MOST_LINES) {
                    const part = Math.min(MOST_LINES, end - at);
                    this._uploadLines(v, linesPtr + (at * FLOATS_PER_LINE * 4), part);
                    this._drawLines(0, part);
                }
            } else if (kind === 0) this._drawLines(first, count);
            else this._drawStamps(v, stampsPtr, first, count);
        }
        // Depth is only of use within one run of stamps: spare the GPU keeping it.
        gl.invalidateFramebuffer(gl.FRAMEBUFFER, this._depthAttachment);
        this._bindFramebuffer(null);
    }

    flushPen (memory, cmdPtr) {
        this._consumePen(this._memoryViews(memory), cmdPtr);
    }

    _lineFloats (v, byteOffset, floats) {
        const view = this._lineView;
        if (view && view.buffer === v.buffer && view.byteOffset === byteOffset && view.length === floats) return view;
        return (this._lineView = new Float32Array(v.buffer, byteOffset, floats));
    }

    _uploadLines (v, linesPtr, lineCount) {
        if (!lineCount) return;
        const gl = this.gl;
        const floats = lineCount * FLOATS_PER_LINE;
        if (!this.lineCapacityFloats || this.lineCapacityFloats < floats) {
            let capacity = Math.max(LINE_CAP_FLOATS, this.lineCapacityFloats || 0);
            while (capacity < floats) capacity *= 2;
            this.lineCapacityFloats = capacity;
            this.lineScaleData = new Float32Array(capacity);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineDataBuffer);
        const source = this._lineFloats(v, linesPtr, floats);
        // A new buffer of just this size: writing into the old one can wait for the draws that still use it.
        if (this.penQuality === 1) {
            gl.bufferData(gl.ARRAY_BUFFER, source, gl.STREAM_DRAW);
        } else {
            const scaled = this.lineScaleData;
            const q = this.penQuality;
            for (let i = 0; i < floats; i += FLOATS_PER_LINE) {
                scaled[i] = source[i]; scaled[i + 1] = source[i + 1]; scaled[i + 2] = source[i + 2]; scaled[i + 3] = source[i + 3];
                scaled[i + 4] = source[i + 4] * q;
                scaled[i + 5] = source[i + 5] * q;
                scaled[i + 6] = source[i + 6] * q;
                scaled[i + 7] = source[i + 7] * q;
                scaled[i + 8] = source[i + 8] * q;
                scaled[i + 9] = source[i + 9] * q;
            }
            gl.bufferData(gl.ARRAY_BUFFER, scaled, gl.STREAM_DRAW, 0, floats);
        }
    }

    _drawLines (first, count) {
        const gl = this.gl;
        this._useProgram(this.lineProgram);
        gl.uniform2f(this.lineUniforms.u_stageSize, this.penWidth, this.penHeight);
        this._bindVertexArray(this.lineVAO);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineDataBuffer);
        const byteOffset = first * FLOATS_PER_LINE * 4;
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 40, byteOffset);
        gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 40, byteOffset + 16);
        gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 40, byteOffset + 24);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        this.drawStats.drawCalls++;
        this.drawStats.lines += count;
        this.penSilDirty = true;
    }

    _targetState (v, ptr, out = {}) {
        const fi = ptr >> 3, ii = ptr >> 2, f64 = v.f64, i32 = v.i32, raw = out.rawEffects;
        out.x = f64[fi];
        out.y = f64[fi + 1];
        out.direction = f64[fi + 2];
        out.size = f64[fi + 3];
        raw[0] = f64[fi + 5]; raw[1] = f64[fi + 6]; raw[2] = f64[fi + 7]; raw[3] = f64[fi + 8];
        raw[4] = f64[fi + 9]; raw[5] = f64[fi + 10]; raw[6] = f64[fi + 11];
        out.costumeIndex = i32[ii + 24];
        out.visible = !!i32[ii + 25];
        out.rotationStyle = i32[ii + 27];
        out.spriteIndex = i32[ii + 28];
        out.isStage = !!i32[ii + 31];
        out.costumeBase = i32[ii + 47];
        out.costumeCount = i32[ii + 48];
        out.globalCostume = out.costumeBase + out.costumeIndex;
        return out;
    }

    // Whether what was worked out for this place in the order last time still holds, once moved. Most
    // sprites of most pictures stand still or only move.
    _stillReady (v, ptr, state, fbScaleX, fbScaleY) {
        const f = v.f64, n = v.i32, fi = ptr >> 3, ii = ptr >> 2, e = state.rawEffects, {costume, variant} = state;
        if (!variant || state.direction !== f[fi + 2] || state.size !== f[fi + 3] || state.rotationStyle !== n[ii + 27] ||
            costume !== this.costumes.costumes[n[ii + 47] + n[ii + 24]] || state.globalCostume !== n[ii + 47] + n[ii + 24] ||
            state.stageHQ !== this.hq || state.fbScaleX !== fbScaleX || state.fbScaleY !== fbScaleY ||
            costume.variants.get(variant.level) !== variant) return false;
        variant.holder.lastUse = this.costumes.time;
        state.visible = !!n[ii + 25];
        state.isStage = !!n[ii + 31];
        const x = f[fi], y = f[fi + 1];
        if (state.x !== x || state.y !== y) {
            state.x = x; state.y = y;
            moveDrawableAffine(state.affine, x, y, this.hq);
            aabbFromAffine(state.affine, state.bounds);
        }
        let same = true;
        for (let k = 0; k < 7; k++) if (e[k] !== f[fi + 5 + k]) { e[k] = f[fi + 5 + k]; same = false; }
        if (!same) {
            state.mask = convertEffects(e, state.fx);
            state.nearest = this.costumes.useNearest(costume, state.drawableScaleX, state.drawableScaleY, state.renderDirection, state.mask);
        }
        return true;
    }

    _newTargetState () {
        return {rawEffects: new Float64Array(7), fx: new Float64Array(7), affine: new Affine(), bounds: new Bounds()};
    }

    _prepareCostumeState (state, costume, fbScaleX = 1, fbScaleY = 1) {
        let direction = state.direction;
        let sx = state.size, sy = state.size;
        if (state.rotationStyle === 2) direction = 90;
        else if (state.rotationStyle === 1) {
            direction = 90;
            sx = (state.direction < 0 ? -1 : 1) * state.size;
        }
        state.costume = costume;
        state.stageHQ = this.hq;
        state.fbScaleX = fbScaleX;
        state.fbScaleY = fbScaleY;
        state.renderDirection = direction;
        state.scaleX = sx;
        state.scaleY = sy;
        state.mask = convertEffects(state.rawEffects, state.fx);
        state.drawableScaleX = sx * fbScaleX;
        state.drawableScaleY = sy * fbScaleY;
        computeDrawableAffine(
            state.affine, state.x, state.y, direction, sx, sy,
            costume.width, costume.height, costume.centerX, costume.centerY, this.hq
        );
        aabbFromAffine(state.affine, state.bounds);
        state.variant = this.costumes.variantFor(costume, state.drawableScaleX, state.drawableScaleY);
        state.nearest = this.costumes.useNearest(costume, state.drawableScaleX, state.drawableScaleY, direction, state.mask);
        return state;
    }

    // Adds the visible parts of one picture to the batch.
    _addInstance (state, scaleX, scaleY, offsetX, offsetY) {
        // Too faint to change any 8-bit color, wherever it lands.
        if (state.fx[6] < 0.0019) return;
        const {costume, bounds, variant} = state;
        const large = bounds.width * bounds.height > 4000;
        let parts = WHOLE, mask = state.mask;
        if (large || (mask & COLOR_EFFECTS) !== 0) {
            // Examining a costume costs about as much as drawing it a few times.
            if (costume.cover) {
                if (large && (mask & SCATTERING_EFFECTS) === 0) parts = this._visibleParts(state, costume);
                const {color} = costume.cover;
                if (color && (mask & COLOR_EFFECTS) !== 0) {
                    tintColor(color, state.fx, mask, this._tint);
                    mask = (mask & ~COLOR_EFFECTS) | TINT;
                }
            } else if ((costume.uses = (costume.uses || 0) + 1) > 6 && this.examined < 2) {
                this.examined++;
                costume.cover = findCover(costume);
            }
        }
        state.drawMask = mask;
        // Pixelate so strong that only a few blocks are left: each is a rectangle of one color.
        if ((mask & 31) === 8 && costume.width / state.fx[3] <= 3 && costume.height / state.fx[3] <= 3) {
            state.drawMask = mask &= ~8;
            this._selectProgram(mask & 63);
            this._addBlocks(state, costume.width / state.fx[3], costume.height / state.fx[3], scaleX, scaleY, offsetX, offsetY);
            return;
        }
        const features = (mask & 63) | ((mask & 8) !== 0 || (variant.partial && ((mask & 31) !== 0 || parts === WHOLE)) ? LIMIT : 0);
        this._selectProgram(features);
        // Counted roughly: only to tell whether many pictures lie on top of each other.
        this.batchArea += Math.min(bounds.width, this.stageWidth) * Math.min(bounds.height, this.stageHeight);
        const order = this.batchCount;
        for (let i = 0; i < parts.length; i += 4) this._addPart(state, parts, i, scaleX, scaleY, offsetX, offsetY);
        // One texel must stay inside the margin that the opaque parts keep.
        if (large && costume.cover && this.batchCount > order && state.fx[6] === 1 && (mask & 28) === 0 && this._hides(costume) &&
            (costume.type === 'bitmap' || Math.max(variant.uw * variant.textureWidth, variant.vh * variant.textureHeight) >= 250)) {
            this._addSolid(state, (mask & 2) !== 0 ? this._solidParts(state, costume) : costume.cover.solid, order, scaleX, scaleY, offsetX, offsetY);
        }
    }

    _hides (costume) {
        const {cover} = costume;
        if (cover.unproven && ++cover.wanted > 8 && this.examined < 2) {
            this.examined++;
            proveSolid(costume);
        }
        return cover.solid.length > 0;
    }

    _selectProgram (features) {
        if (features !== this.batchFeatures) {
            const wanted = this._programFor(this.splits < MOST_SPLITS ? features : features | this.batchFeatures);
            if (wanted !== this.batchFeatures) {
                if (this.batchCount > this.segmentStart) {
                    this._endSegment();
                    this.splits++;
                }
                this.batchFeatures = wanted;
            }
        }
    }

    // Where the pixelate effect in the shader is constant, for `across` by `down` blocks per costume.
    _addBlocks (state, across, down, scaleX, scaleY, offsetX, offsetY) {
        const {variant} = state, part = this._blockPart, block = this._block, clamp = (v, a, b) => Math.min(b, Math.max(a, v));
        block.uw = block.vh = 0;
        for (let y = 0; y < down; y++) {
            for (let x = 0; x < across; x++) {
                part[0] = x / across; part[1] = y / down;
                part[2] = Math.min(1, (x + 1) / across); part[3] = Math.min(1, (y + 1) / down);
                // The shader's clamp to the picture.
                block.u = clamp(variant.u + ((x + 0.5) / across * variant.uw), variant.u0, variant.u1);
                block.v = clamp(variant.v + ((y + 0.5) / down * variant.vh), variant.v0, variant.v1);
                this._addPart(state, part, 0, scaleX, scaleY, offsetX, offsetY, block);
            }
        }
    }

    _visibleParts (state, costume) {
        const {cover} = costume, moving = (state.mask & MOVING_EFFECTS) !== 0;
        if (!moving && state.renderDirection % 90 === 0) return cover.cells;
        const fisheye = moving ? state.fx[1] : 1, whirl = moving ? state.fx[2] : 0;
        if (fisheye < 0.05) return WHOLE;
        if (cover.fisheye !== fisheye || cover.whirl !== whirl) {
            cover.fisheye = fisheye;
            cover.whirl = whirl;
            cover.moved = moving ? moveBox(cover.box, fisheye, whirl !== 0) : cover.box;
            cover.grid = cover.gridSolid = null;
            cover.same = 0;
        }
        cover.same++;
        // Many pieces are worth it only for something large.
        const large = state.bounds.width * state.bounds.height > this.stageWidth * this.stageHeight / 4;
        // Nor for an effect that changes with every picture.
        if (whirl !== 0 || !large || cover.same < 4) return cover.moved;
        return cover.grid ||= gridCover(cover, cover.moved, fisheye);
    }

    _solidParts (state, costume) {
        const {cover} = costume;
        if (cover.fisheye !== state.fx[1] || cover.whirl !== state.fx[2] || cover.same < 12) return [];
        return cover.gridSolid ||= gridSolid(cover, cover.moved, cover.fisheye);
    }

    // Pictures from up to TEXTURE_SLOTS textures go out in one draw.
    _addPart (state, parts, part, scaleX, scaleY, offsetX, offsetY, place = state.variant) {
        const {affine, fx, costume, variant} = state;
        let textures = this.batchTextures, filters = this.batchFilters;
        const filter = state.nearest ? this.nearestSampler : this.linearSampler;
        let slot = textures.length - 1;
        while (slot >= 0 && (textures[slot] !== variant.texture || filters[slot] !== filter)) slot--;
        if (slot === -1) {
            if (textures.length === TEXTURE_SLOTS) {
                this._endSegment();
                textures = this.batchTextures;
                filters = this.batchFilters;
            }
            slot = textures.push(variant.texture) - 1;
            filters[slot] = filter;
        }
        const mask = state.drawMask, tinted = (mask & TINT) !== 0, tint = this._tint;
        const d = this.instanceData, at = this.batchCount++ * INSTANCE_STRIDE;
        d[at] = affine.m0; d[at + 1] = affine.m1; d[at + 2] = affine.m4; d[at + 3] = affine.m5;
        d[at + 4] = affine.m12; d[at + 5] = affine.m13;
        d[at + 6] = place.u; d[at + 7] = place.v; d[at + 8] = place.uw; d[at + 9] = place.vh;
        d[at + 10] = tinted ? tint[0] : fx[0]; d[at + 11] = fx[1]; d[at + 12] = fx[2]; d[at + 13] = fx[3];
        d[at + 14] = fx[4]; d[at + 15] = tinted ? tint[2] : fx[5]; d[at + 16] = fx[6]; d[at + 17] = mask;
        d[at + 18] = costume.width; d[at + 19] = costume.height;
        d[at + 20] = scaleX; d[at + 21] = scaleY; d[at + 22] = offsetX; d[at + 23] = offsetY;
        d[at + 24] = slot; d[at + 25] = tint[1]; d[at + 26] = this.batchCount;
        d[at + 28] = parts[part]; d[at + 29] = parts[part + 1]; d[at + 30] = parts[part + 2]; d[at + 31] = parts[part + 3];
        d[at + 32] = variant.u0; d[at + 33] = variant.v0; d[at + 34] = variant.u1; d[at + 35] = variant.v1;
        if (this.batchCount === INSTANCE_CAPACITY) this._flushInstances();
    }

    // Remembers the opaque parts of the picture added last.
    _addSolid (state, parts, order, scaleX, scaleY, offsetX, offsetY) {
        const {affine} = state, d = this.solidData;
        for (let i = 0; i < parts.length; i += 4) {
            if (this.solidCount === SOLID_CAPACITY) return;
            const at = this.solidCount++ * SOLID_STRIDE;
            d[at] = affine.m0; d[at + 1] = affine.m1; d[at + 2] = affine.m4; d[at + 3] = affine.m5;
            // Half a step behind the first part of the picture itself.
            d[at + 4] = affine.m12; d[at + 5] = affine.m13; d[at + 6] = order - 0.5;
            d[at + 8] = scaleX; d[at + 9] = scaleY; d[at + 10] = offsetX; d[at + 11] = offsetY;
            d[at + 12] = parts[i]; d[at + 13] = parts[i + 1]; d[at + 14] = parts[i + 2]; d[at + 15] = parts[i + 3];
        }
    }

    // Ends the run of pictures that share a program and textures. They are drawn by _flushInstances.
    _endSegment () {
        const first = this.segmentStart, count = this.batchCount - first;
        if (!count) return;
        const segment = this._segmentPool.pop() || {first: 0, count: 0, features: 0, textures: null, filters: null};
        segment.first = first;
        segment.count = count;
        segment.features = this.batchFeatures;
        segment.textures = this.batchTextures;
        segment.filters = this.batchFilters;
        this.segments.push(segment);
        this.batchTextures = this._batchPool.pop() || [];
        this.batchFilters = this._batchPool.pop() || [];
        this.segmentStart = this.batchCount;
    }

    _flushInstances () {
        this._endSegment();
        const count = this.batchCount;
        if (!count) return;
        const gl = this.gl;
        // Worth it once the pictures cover the stage a few times.
        const hiding = this.solidCount > 0 && this.batchArea > this.stageWidth * this.stageHeight * 3;
        if (hiding) {
            gl.enable(gl.DEPTH_TEST);
            gl.depthFunc(gl.LESS);
            gl.clear(gl.DEPTH_BUFFER_BIT);
            gl.colorMask(false, false, false, false);
            this._useProgram(this.solidProgram);
            this._bindVertexArray(this.solidVAO);
            gl.bindBuffer(gl.ARRAY_BUFFER, this.solidBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, this.solidData, gl.STREAM_DRAW, 0, this.solidCount * SOLID_STRIDE);
            gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.solidCount);
            gl.colorMask(true, true, true, true);
            gl.depthMask(false);
            this.drawStats.drawCalls++;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
        // Only what this draw uses: a buffer of full size costs megabytes on every call.
        gl.bufferData(gl.ARRAY_BUFFER, this.instanceData, gl.STREAM_DRAW, 0, count * INSTANCE_STRIDE);
        for (const segment of this.segments) {
            this._drawSegment(segment);
            segment.textures.length = 0;
            segment.filters.length = 0;
            this._batchPool.push(segment.textures, segment.filters);
            this._segmentPool.push(segment);
        }
        if (hiding) {
            gl.depthMask(true);
            gl.disable(gl.DEPTH_TEST);
        }
        this.boundTextures[0] = this.boundSamplers[0] = null; // unit 0 is also used for uploads and the pen
        gl.bindSampler(0, null);
        this.batchCount = this.segmentStart = this.segments.length = this.solidCount = this.batchArea = 0;
    }

    _drawSegment ({first, count, features, textures, filters}) {
        const gl = this.gl;
        const chosen = textures.length === 1 ? this._programFor(features | SINGLE, features) : features;
        this._useProgram(this.instancePrograms[chosen].program);
        // A slot without a texture of its own still has to hold one that can be read.
        for (let i = 0; i < (chosen & SINGLE ? 1 : TEXTURE_SLOTS); i++) {
            const texture = textures[i] || textures[0], filter = filters[textures[i] ? i : 0];
            if (this.boundSamplers[i] !== filter) {
                gl.bindSampler(i, filter);
                this.boundSamplers[i] = filter;
            }
            if (this.boundTextures[i] === texture) continue;
            this._activeTexture(i);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            this.boundTextures[i] = texture;
        }
        this._activeTexture(0);
        this._instancesFrom(first);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
        this.drawStats.drawCalls++;
    }

    _drawStamps (v, stampsPtr, first, count) {
        const state = this._stampState || (this._stampState = this._newTargetState());
        const q = this.penQuality, f32 = v.f32, costumes = this.costumes.costumes;
        for (let i = 0; i < count; i++) {
            const baseF = (stampsPtr >> 2) + (first + i) * 16;
            const gid = Math.round(f32[baseF]);
            const costume = costumes[gid];
            if (!costume) continue;
            state.x = f32[baseF + 1];
            state.y = f32[baseF + 2];
            state.direction = f32[baseF + 3];
            state.size = f32[baseF + 4];
            state.rotationStyle = f32[baseF + 5] | 0;
            for (let e = 0; e < 7; e++) state.rawEffects[e] = f32[baseF + 6 + e];
            this._prepareCostumeState(state, costume, q, q);
            if (!state.variant) {
                // Its image is still decoding: the same commands may give another picture.
                if (costume.imageLoaded === false) this.penLost = true;
                continue;
            }
            const bounds = state.bounds;
            // Clamp in Scratch space, snap in device space, then return to Scratch space exactly like penStamp.
            bounds.clamp(-this.stageWidth / 2, this.stageWidth / 2, -this.stageHeight / 2, this.stageHeight / 2);
            const left = Math.floor(bounds.left * q) / q;
            const right = Math.ceil(bounds.right * q) / q;
            const bottom = Math.floor(bounds.bottom * q) / q;
            const top = Math.ceil(bounds.top * q) / q;
            if (right - left === 0 || top - bottom === 0) continue;
            // Compose two transforms into the model matrix: first the stamp-specific orthographic
            // projection, then the small viewport's transform into full-framebuffer NDC.
            const deviceLeft = Math.floor(bounds.left * q);
            const deviceRight = Math.ceil(bounds.right * q);
            const deviceBottom = Math.floor(bounds.bottom * q);
            const deviceTop = Math.ceil(bounds.top * q);
            const leftS = deviceLeft / q;
            const rightS = deviceRight / q;
            const bottomS = deviceBottom / q;
            const topS = deviceTop / q;
            const sx = 2 / (rightS - leftS);
            const tx = (rightS + leftS) / (leftS - rightS);
            // scratch-render deliberately passes top as bottom and bottom as top for this query framebuffer.
            const sy = 2 / (bottomS - topS);
            const ty = (bottomS + topS) / (topS - bottomS);
            const viewX = (this.stageWidth * 0.5 * q) + deviceLeft;
            const viewY = (this.stageHeight * 0.5 * q) - deviceTop;
            const viewW = deviceRight - deviceLeft;
            const viewH = deviceTop - deviceBottom;
            const vx = viewW / this.penWidth;
            const txv = ((2 * viewX + viewW) / this.penWidth) - 1;
            const vy = viewH / this.penHeight;
            const tyv = ((2 * viewY + viewH) / this.penHeight) - 1;
            this._addInstance(state, vx * sx, vy * sy, (vx * tx) + txv, (vy * ty) + tyv);
            this.drawStats.stamps++;
        }
        this._flushInstances();
        if (count) this.penSilDirty = true;
    }

    _drawQuad (texture, width, height, centerX, centerY, x, y, scaleX, scaleY, nearest = true) {
        const gl = this.gl;
        const program = this._spriteProgram('default', 0);
        let locations = this._quadUniforms.get(program);
        if (!locations) {
            locations = uniformLocations(gl, program, ['u_projectionMatrix', 'u_modelMatrix', 'u_skin', 'u_skinSize']);
            this._quadUniforms.set(program, locations);
        }
        const affine = this._affine;
        computeDrawableAffine(affine, x, y, 90, scaleX, scaleY, width, height, centerX, centerY, true);
        const model = this._quadModel;
        model[0] = affine.m0; model[1] = affine.m1; model[4] = affine.m4; model[5] = affine.m5;
        model[2] = 0; model[3] = 0; model[6] = 0; model[7] = 0;
        model[8] = 0; model[9] = 0; model[10] = 1; model[11] = 0;
        model[12] = affine.m12; model[13] = affine.m13; model[14] = 0; model[15] = 1;
        this._useProgram(program);
        gl.uniformMatrix4fv(locations.u_projectionMatrix, false, this.projection);
        gl.uniformMatrix4fv(locations.u_modelMatrix, false, model);
        gl.uniform2f(locations.u_skinSize, width, height);
        this._activeTexture(0);
        if (this._quadTexture !== texture || this._quadNearest !== nearest) {
            setTextureFilter(gl, texture, nearest);
            this._quadTexture = texture;
            this._quadNearest = nearest;
        } else gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(locations.u_skin, 0);
        this._bindVertexArray(this.spriteVAO);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        this.drawStats.drawCalls++;
    }

    // Whether the waiting pen commands leave the pen layer other than it is. Projects that wipe and
    // draw a whole scene each frame often draw the same one again.
    _penChanges (v, ci) {
        const runs = v.u32[ci + 7];
        if (!v.i32[ci + 9]) return runs !== 0;
        if (!runs) return !this.penEmpty;
        const lost = this.penLost;
        this.penLost = false;
        return lost || !this.rt || !this.rt.rt_pen_repeats();
    }

    // Whether every target looks as it did in the frame before. Scripts often set things to what they
    // are already.
    _unchanged (v, targetPtrs) {
        const need = targetPtrs.length * SEEN_WORDS;
        if (!this._seen || this._seen.length < need) {
            this._seen = new Int32Array(need * 2);
            this._seenLength = -1;
        }
        const seen = this._seen, i32 = v.i32;
        let at = 0, same = true;
        for (let i = 0; i < targetPtrs.length; i++) {
            const ii = targetPtrs[i] >> 2;
            if (!i32[ii + 25] && !i32[ii + 31]) continue; // hidden
            for (let k = 0; k < SEEN.length; k++) {
                const word = i32[ii + SEEN[k]];
                if (seen[at] !== word) { seen[at] = word; same = false; }
                at++;
            }
        }
        if (at !== this._seenLength) { this._seenLength = at; same = false; }
        return same;
    }

    /** Null if everything this frame shows can be drawn, else a promise for when it can. */
    missingImages (memory, cmdPtr, targetPtrs) {
        const {costumes, unready, lazy} = this.costumes;
        if (!lazy || !unready.size) return null;
        const v = this._memoryViews(memory), {i32, u32, f32} = v, ci = cmdPtr >> 2, wanted = new Set();
        const want = costume => { if (costume && !costume.imageLoaded) wanted.add(costume); };
        for (const ptr of targetPtrs) {
            const ii = ptr >> 2;
            if (i32[ii + 25] || i32[ii + 31]) want(costumes[i32[ii + 47] + i32[ii + 24]]);
        }
        for (let i = 0, at = u32[ci + 3] >> 2; i < u32[ci + 4]; i++, at += 16) want(costumes[Math.round(f32[at])]);
        if (!wanted.size) return null;
        return Promise.all([...wanted].map(costume => this.costumes.open(costume)));
    }

    drawFrame (memory, cmdPtr, targetPtrs) {
        this.splits = this.examined = 0;
        this.costumes.nextPass();
        this.drawStats.drawCalls = 0;
        this.drawStats.stamps = 0;
        this.drawStats.lines = 0;
        const v = this._memoryViews(memory);
        this._consumePen(v, cmdPtr);
        // The browser keeps showing the last picture as long as nothing is drawn.
        if (this._unchanged(v, targetPtrs) && !this.stale && !this.penChanged) return;
        this.stale = this.penChanged = false;
        this.drew = true;
        const gl = this.gl;
        this._bindFramebuffer(null);
        this._setViewport(this.canvas.width, this.canvas.height);
        this._setClearColor(BG[0] * BG[3], BG[1] * BG[3], BG[2] * BG[3], BG[3]);
        gl.clear(gl.COLOR_BUFFER_BIT);

        const fbScaleX = this.canvas.width / this.stageWidth;
        const fbScaleY = this.canvas.height / this.stageHeight;
        const states = this._targetStates || (this._targetStates = []);
        const placeX = 2 / this.stageWidth, placeY = 2 / this.stageHeight;
        // The pen layer lies just above the backdrop, whether or not the backdrop has anything to show.
        // While it is empty there is nothing to put between the backdrop and the sprites.
        let penShown = false;
        for (let i = 0; i < targetPtrs.length; i++) {
            const ptr = targetPtrs[i];
            const state = states[i] || (states[i] = this._newTargetState());
            const ready = this._stillReady(v, ptr, state, fbScaleX, fbScaleY);
            if (!ready) this._targetState(v, ptr, state);
            if (!state.isStage && !penShown) {
                penShown = true;
                if (!this.penEmpty) this._drawPenLayer(fbScaleX, fbScaleY);
            }
            const costume = this.costumes.costumes[state.globalCostume];
            if (!ready) state.variant = null;
            if (!costume) continue;
            if (!state.visible && !state.isStage) continue;
            if (!ready) this._prepareCostumeState(state, costume, fbScaleX, fbScaleY);
            if (!state.variant) {
                // Its image is still decoding: look again next frame.
                if (costume.imageLoaded === false) this.stale = true;
                continue;
            }
            this._addInstance(state, placeX, placeY, 0, 0);
        }
        if (!penShown && !this.penEmpty) this._drawPenLayer(fbScaleX, fbScaleY);
        this._flushInstances();
        this._drawBubbles(v, targetPtrs, fbScaleX, fbScaleY);
        this.drawStats.totalDrawCalls += this.drawStats.drawCalls;
        this.drawStats.totalStamps += this.drawStats.stamps;
        this.drawStats.totalLines += this.drawStats.lines;
    }

    _drawPenLayer (fbScaleX, fbScaleY) {
        this._flushInstances();
        this._drawQuad(this.penTexture, this.stageWidth, this.stageHeight, this.stageWidth / 2, this.stageHeight / 2,
            0, 0, 100, 100, fbScaleX >= 1 && fbScaleY >= 1);
    }

    _drawBubbles (v, targetPtrs, fbScaleX, fbScaleY) {
        if (!this.bubbles.bubbles.size) return;
        const bounds = this._bubbleBounds ||= new Bounds();
        for (const ptr of targetPtrs) {
            if (!this.bubbles.bubbles.has(ptr)) continue;
            const state = this._prepareQueryTarget(v, ptr);
            if (!state.visible) continue;
            // A bubble sits beside the top 8 pixels of the sprite's outline.
            if (state.costume) tightBounds(state, state.silhouette, bounds, 8);
            else {
                bounds.left = bounds.right = state.x;
                bounds.bottom = bounds.top = state.y;
            }
            const layout = this.bubbles.layout(ptr, bounds, this.stageWidth, this.stageHeight);
            if (!layout) continue;
            const scale = Math.max(fbScaleX, fbScaleY) * 100;
            const texture = this.bubbles.textureFor(ptr, scale);
            if (texture) this._drawQuad(texture, layout.width, layout.height, 0, 0, layout.x, layout.y, 100, 100, true);
        }
    }

    // True while the GPU still has two drawn frames to finish. Going on would only pile up work that
    // reaches the screen later and later.
    isBehind () {
        const gl = this.gl, waiting = this.fences;
        while (waiting.length && gl.clientWaitSync(waiting[0], 0, 0) !== gl.TIMEOUT_EXPIRED) gl.deleteSync(waiting.shift());
        return waiting.length >= 2;
    }

    // Marks the end of a frame for isBehind, if anything was drawn in it.
    submit () {
        if (!this.drew) return;
        this.drew = false;
        const gl = this.gl;
        this.fences.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
        gl.flush();
    }

    finish () {
        const gl = this.gl;
        const pixel = this._finishPixel || (this._finishPixel = new Uint8Array(4));
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    }

    screenshot () {
        return this.canvas.toDataURL('image/png');
    }

    _updatePenSilhouette () {
        if (!this.penSilDirty) return;
        const gl = this.gl;
        this._bindFramebuffer(this.penFramebuffer);
        gl.readPixels(0, 0, this.penWidth, this.penHeight, gl.RGBA, gl.UNSIGNED_BYTE, this.penPixels);
        this._bindFramebuffer(null);
        this.penSilhouette.updatePixels(this.penWidth, this.penHeight, this.penPixels, true);
        this.penSilDirty = false;
        this.penReads++;
    }

    // The result array is reused by the next call.
    _localPosition (state, x, y) {
        const a = state.affine, out = this._position;
        let lx = Math.fround(0.5 - a.inverseX(x, y));
        let ly = Math.fround(a.inverseY(x, y) + 0.5);
        if (Math.abs(lx) < 1e-6) lx = 0;
        if (Math.abs(ly) < 1e-6) ly = 0;
        if (state.mask !== 0 && lx >= 0 && lx < 1 && ly >= 0 && ly < 1) {
            transformPoint(state.fx, state.mask, state.costume.width, state.costume.height, lx, ly, this._local);
            lx = Math.fround(this._local[0]); ly = Math.fround(this._local[1]);
        }
        out[0] = lx; out[1] = ly;
        return out;
    }

    _touchingCostume (state, x, y) {
        const local = this._localPosition(state, x, y);
        const silhouette = state.silhouette;
        if (!silhouette) return false;
        const vec = local;
        return state.nearestCPU ? silhouette.isTouchingNearest(vec) : silhouette.isTouchingLinear(vec);
    }

    _sampleCostume (state, x, y, dst, mask = state.mask) {
        const local = this._localPosition(state, x, y);
        if (local[0] < 0 || local[1] < 0 || local[0] > 1 || local[1] > 1) return dst.fill(0);
        const silhouette = state.silhouette;
        if (!silhouette) return dst.fill(0);
        silhouette.colorAtNearest(local, dst);
        if (!mask) return dst;
        return transformColor(state.fx, mask, dst);
    }

    // Projects read images by asking "touching color" for every pixel, so states are kept and only
    // what changed since the last question is recomputed.
    _prepareQueryTarget (v, ptr) {
        let state = this._queryStates.get(ptr);
        if (!state) {
            state = this._newTargetState();
            state.costume = null;
            state.snapped = new Bounds();
            this._queryStates.set(ptr, state);
        }
        const f = v.f64, n = v.i32, fi = ptr >> 3, ii = ptr >> 2, e = state.rawEffects;
        const costume = this.costumes.costumes[n[ii + 47] + n[ii + 24]];
        if (costume && state.costume === costume && state.direction === f[fi + 2] && state.size === f[fi + 3] &&
            state.rotationStyle === n[ii + 27] && state.stageHQ === this.hq &&
            e[0] === f[fi + 5] && e[1] === f[fi + 6] && e[2] === f[fi + 7] && e[3] === f[fi + 8] &&
            e[4] === f[fi + 9] && e[5] === f[fi + 10] && e[6] === f[fi + 11]) {
            state.visible = !!n[ii + 25];
            const x = f[fi], y = f[fi + 1];
            if (state.x !== x || state.y !== y) {
                state.x = x; state.y = y;
                moveDrawableAffine(state.affine, x, y, this.hq);
                aabbFromAffine(state.affine, state.bounds);
                state.snapped.copy(state.bounds).snapToInt();
            }
            // Once this scale has its own texture, only a larger one elsewhere can change the silhouette.
            if (!state.settled || state.silhouetteScale !== costume.largestMIPScale) this._querySilhouette(state, costume);
            return state;
        }
        this._targetState(v, ptr, state);
        state.costume = costume;
        if (!costume) return state;
        state.stageHQ = this.hq;
        this._prepareCostumeState(state, costume, 1, 1);
        state.nearestCPU = this.costumes.useNearest(costume, state.size, state.size, state.renderDirection, state.mask);
        state.snapped.copy(state.bounds).snapToInt();
        this._querySilhouette(state, costume);
        return state;
    }

    _querySilhouette (state, costume) {
        state.silhouette = this.costumes.silhouetteFor(costume, state.size, state.size);
        state.silhouetteScale = costume.largestMIPScale;
        state.settled = costume.imageLoaded;
    }

    _queryBounds (state) {
        const b = this._queryBox.copy(state.bounds);
        b.clamp(-this.stageWidth / 2, this.stageWidth / 2, -this.stageHeight / 2, this.stageHeight / 2);
        b.snapToInt();
        if (!b.width || !b.height) return null;
        return b;
    }

    touchingTargets (memory, targetPtr, otherPtrs) {
        const v = this._memoryViews(memory);
        const target = this._prepareQueryTarget(v, targetPtr);
        if (!target.visible || !target.costume) return false;
        const tb = this._queryBounds(target);
        if (!tb) return false;
        const candidates = [];
        for (const ptr of otherPtrs) {
            if (ptr === targetPtr || !v.i32[(ptr >> 2) + 25]) continue;
            const c = this._prepareQueryTarget(v, ptr);
            if (!c.costume) continue;
            if (tb.intersects(c.snapped)) candidates.push({state: c, bounds: c.snapped});
        }
        if (!candidates.length) return false;
        for (let x = Math.floor(tb.left); x <= tb.right; x++) {
            for (let y = Math.floor(tb.bottom); y <= tb.top; y++) {
                if (!this._touchingCostume(target, x, y)) continue;
                for (const c of candidates) if (this._touchingCostume(c.state, x, y)) return true;
            }
        }
        return false;
    }

    // The box around the visible part of a sprite, or null without a costume.
    touchBounds (memory, targetPtr) {
        const target = this._prepareQueryTarget(this._memoryViews(memory), targetPtr);
        return target.costume ? tightBounds(target, target.silhouette, new Bounds()) : null;
    }

    touchingEdge (memory, targetPtr) {
        const b = this.touchBounds(memory, targetPtr);
        if (!b) return false;
        return b.left < -this.stageWidth / 2 || b.right > this.stageWidth / 2 ||
            b.top > this.stageHeight / 2 || b.bottom < -this.stageHeight / 2;
    }

    touchingPoint (memory, targetPtr, x, y) {
        const v = this._memoryViews(memory);
        const target = this._prepareQueryTarget(v, targetPtr);
        if (!target.costume) return false;
        return this._touchingCostume(target, x, y);
    }

    pick (memory, x, y, targetPtrs) {
        const v = this._memoryViews(memory);
        for (let i = targetPtrs.length - 1; i >= 0; i--) {
            const state = this._prepareQueryTarget(v, targetPtrs[i]);
            if (!state.visible || !state.costume || state.fx[6] === 0) continue;
            if (this._touchingCostume(state, x, y)) return i;
        }
        return -1;
    }

    // Asks for the color in the rt_look block; rt_saw answers when nothing has changed since.
    touchingColor (memory, cmdPtr, targetPtr, targetPtrs) {
        if (cmdPtr) this._consumePen(this._memoryViews(memory), cmdPtr);
        this._updatePenSilhouette();
        const scene = this._sceneFor(targetPtr, targetPtrs), v = this._memoryViews(memory), {u32} = v, look = this._look.at >> 2;
        const wanted = u32[look + 7], maskKey = u32[look + 8];
        const rgb = unpackColor(wanted), maskRgb = maskKey === 0xffffffff ? null : unpackColor(maskKey);
        u32[look] = 0;
        const target = this._prepareQueryTarget(v, targetPtr);
        if (!target.costume) return false;
        const tb = this._queryBounds(target);
        if (!tb) return false;

        // Topmost first, like scratch-render: sprites, then the pen layer just above the backdrop.
        const candidates = this._candidates, union = this._union;
        let count = 0, shared = true;
        const add = (state, bounds) => {
            if (!tb.intersects(bounds)) return;
            const c = candidates[count] ||= {state: null, bounds: new Bounds()};
            c.bounds.copy(tb).intersection(bounds);
            // What only touches the edge does not count, so then colors depend on who asks.
            if (!c.bounds.width || !c.bounds.height) { shared = false; return; }
            c.state = state;
            if (count++) union.union(c.bounds);
            else union.copy(c.bounds);
        };
        const {layers} = scene;
        if (!layers.length) {
            for (let i = targetPtrs.length - 1; i >= 0; i--) {
                if (i === 0) layers.push(null);
                const ptr = targetPtrs[i];
                if (ptr === targetPtr || !v.i32[(ptr >> 2) + 25]) continue;
                const s = this._prepareQueryTarget(v, ptr);
                if (s.costume) layers.push(s);
            }
        }
        for (let i = 0; i < layers.length; i++) add(layers[i], layers[i] ? layers[i].snapped : tb);
        const checkingBackground = colorMatches(rgb, [255, 255, 255], 0);
        if (!checkingBackground && !count) return false;
        const bounds = checkingBackground ? tb : union;
        const color = this._color, blend = this._blend;
        const effectMaskNoGhost = target.mask & ~(1 << 6);
        const small = shared && (tb.width + 1) * (tb.height + 1) <= LOOK_COLORS;
        const area = small ? tb : bounds;
        let found = false, kept = 0;
        for (let y = area.bottom; y <= area.top; y++) {
            for (let x = area.left; x <= area.right; x++) {
                const onTarget = maskRgb ?
                    maskMatches(this._sampleCostume(target, x, y, color, effectMaskNoGhost), maskRgb) :
                    this._touchingCostume(target, x, y);
                if (!onTarget) continue;
                const cell = ((y + scene.middleY) * scene.across) + x + scene.middleX;
                if (shared && scene.ages[cell] === scene.age) {
                    const known = scene.colors[cell];
                    if (small) u32[look + 10 + kept++] = known;
                    if (((known ^ wanted) & 0xf8f8f0) === 0) {
                        if (!small) return true;
                        found = true;
                    }
                    continue;
                }
                // Composite candidates topmost-first over the white background.
                color[0] = color[1] = color[2] = 0;
                let alpha = 1;
                for (let k = 0; k < count; k++) {
                    if (alpha === 0) break;
                    const c = candidates[k];
                    if (x < c.bounds.left || x > c.bounds.right || y < c.bounds.bottom || y > c.bounds.top) continue;
                    if (c.state) this._sampleCostume(c.state, x, y, blend);
                    else this._penScratchColor(x, y, blend);
                    color[0] += blend[0] * alpha;
                    color[1] += blend[1] * alpha;
                    color[2] += blend[2] * alpha;
                    alpha *= 1 - (blend[3] / 255);
                }
                color[0] += 255 * alpha;
                color[1] += 255 * alpha;
                color[2] += 255 * alpha;
                color[3] = 255 * (1 - alpha);
                if (shared) {
                    scene.ages[cell] = scene.age;
                    scene.colors[cell] = packColor(color);
                    if (small) u32[look + 10 + kept++] = scene.colors[cell];
                }
                if (colorMatches(color, rgb, 0)) {
                    if (!small) return true;
                    found = true;
                }
            }
        }
        if (small) {
            u32[look + 2] = maskKey;
            u32[look + 6] = kept;
            u32[look] = 1;
        }
        return found;
    }

    // The rt_look block of rt.blood, where the runtime finds what the last question saw.
    bindRuntime (rt) {
        this.rt = rt;
        this._look = {at: rt.rt_look() >>> 0, list: 0, words: 0, room: 0, pointers: null};
    }

    // Things the runtime cannot see have changed: the pen layer, a costume's outline.
    forgetLook () { if (this.rt) this._memoryViews(this.rt.memory).u32[this._look.at >> 2] = 0; }

    // The colors behind one sprite, kept for as long as nothing else on the stage changes.
    _sceneFor (targetPtr, targetPtrs) {
        const scene = this._scene, look = this._look, {costumes, rt} = this;
        let same = scene.target === targetPtr && scene.costumes === costumes &&
            scene.outlines === costumes.outlines && scene.penReads === this.penReads && scene.hq === this.hq;
        if (look.pointers !== targetPtrs) {
            same = false;
            const count = targetPtrs.length;
            if (count > look.room) {
                if (look.room) { rt.rt_free(look.list); rt.rt_free(look.words); }
                look.room = count * 2;
                look.list = rt.rt_alloc(look.room * 4) >>> 0;
                look.words = rt.rt_alloc((look.room + 1) * LOOK_BYTES) >>> 0;
            }
            const {u32} = this._memoryViews(rt.memory);
            u32.set(targetPtrs, look.list >> 2);
            u32[(look.at >> 2) + 3] = count;
            u32[(look.at >> 2) + 4] = look.list;
            u32[(look.at >> 2) + 5] = look.words;
            look.pointers = targetPtrs;
        }
        same = same && rt.rt_look_others(targetPtr) === 1;
        rt.rt_look_keep(targetPtr, same ? 0 : 1);
        if (same) return scene;
        scene.layers.length = 0;
        const middleX = Math.ceil(this.stageWidth / 2) + 1, middleY = Math.ceil(this.stageHeight / 2) + 1, cells = ((middleX * 2) + 1) * ((middleY * 2) + 1);
        if (scene.ages.length !== cells) {
            scene.ages = new Uint32Array(cells);
            scene.colors = new Uint32Array(cells);
        }
        Object.assign(scene, {target: targetPtr, costumes, outlines: costumes.outlines, penReads: this.penReads, hq: this.hq, across: (middleX * 2) + 1, middleX, middleY});
        if (++scene.age === 0x100000000) {
            scene.ages.fill(0);
            scene.age = 1;
        }
        return scene;
    }

    _penScratchColor (x, y, dst) {
        // Pen skin occupies the full stage. Its texture coordinate orientation follows the same
        // drawable transform as every other skin; high-quality pen only increases texel density.
        const lx = x / (this.stageWidth / 2);
        const ly = y / (this.stageHeight / 2);
        const u = 0.5 + (lx / 2);
        const v = 0.5 - (ly / 2);
        this._position[0] = u; this._position[1] = v;
        this.penSilhouette.colorAtNearest(this._position, dst);
        return dst;
    }

    stats () {
        return {
            drawCalls: this.drawStats.drawCalls,
            stamps: this.drawStats.stamps,
            lines: this.drawStats.lines,
            totalDrawCalls: this.drawStats.totalDrawCalls,
            totalStamps: this.drawStats.totalStamps,
            totalLines: this.drawStats.totalLines
        };
    }

    dispose () {
        const gl = this.gl;
        this.costumes.dispose();
        this.bubbles.dispose();
        for (const program of this._programs.values()) gl.deleteProgram(program);
        gl.deleteProgram(this.lineProgram);
        for (const program of this.instancePrograms) gl.deleteProgram(program);
        gl.deleteTexture(this.penTexture);
        gl.deleteFramebuffer(this.penFramebuffer);
        gl.deleteBuffer(this.quadBuffer);
        gl.deleteBuffer(this.instanceBuffer);
        gl.deleteBuffer(this.linePositionBuffer);
        gl.deleteBuffer(this.lineDataBuffer);
        gl.deleteVertexArray(this.spriteVAO);
        for (const vao of this.instanceVAOs) if (vao) gl.deleteVertexArray(vao);
        gl.deleteVertexArray(this.lineVAO);
    }
}

export const createRenderer = (canvas, options) => new Renderer(canvas, options);
export default createRenderer;
