/**
 * The benchmark's scene on Three.js' WebGLRenderer.
 *
 * WebGL has no compute shaders, so a small pass moves the shards: it writes where each one is and how it is turned into
 * two textures, and every draw is instanced from these. No loop in JavaScript touches a shard. What WebGL cannot do is
 * leave out on the graphics card what a view does not see, so each view draws all its shards.
 */

import {
    AddEquation,
    BufferAttribute,
    BufferGeometry,
    Camera,
    Color,
    CustomBlending,
    DataTexture,
    DepthTexture,
    DoubleSide,
    FloatType,
    FrontSide,
    GLSL3,
    HalfFloatType,
    InstancedBufferGeometry,
    LessEqualCompare,
    LinearFilter,
    Matrix4,
    Mesh,
    NearestFilter,
    NoBlending,
    OneFactor,
    PerspectiveCamera,
    RawShaderMaterial,
    RedFormat,
    RGBAFormat,
    Scene,
    ShaderMaterial,
    UnsignedShortType,
    Vector3,
    Vector4,
    WebGLCubeRenderTarget,
    WebGLRenderer,
    WebGLRenderTarget,
    ZeroFactor,
    type IUniform,
    type Side,
    type Texture,
} from 'three';

import type { OrbitCameraPose } from '../core/orbitCamera.ts';
import { DUEL_INKS, DUEL_MATERIALS, duelText, FLOOR_Y, SUN_TAPS, type DuelMaterial, type DuelMaterialName } from './duelLook.ts';
import { toGlsl } from './glsl.ts';
import { GpuTimes, type DuelEngineRunner, type DuelSetup } from './runner.ts';
import {
    coreMesh,
    DUEL_MAX_COUNT,
    duelSeeds,
    duelSlabs,
    FACE,
    faceMatrices,
    FAR,
    floorMesh,
    GLOW,
    glowSizes,
    KIND_START,
    kindCounts,
    KINDS,
    LENS_ANGLE,
    MIRRORED_EVERY,
    MIRRORED_SIZE,
    NEAR,
    railMesh,
    ROW,
    SAMPLES,
    SHARD_ROOM,
    shardMesh,
    SLAB_COUNT,
    slabMesh,
    SUN_MAP,
    type Mesh as DuelMesh,
} from './workload.ts';

/** A shader with the part of the shared text it calls. */
const shader = (code: string) => /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;
precision highp samplerCube;
uniform vec3 uPaper;
uniform float uTime;
${toGlsl(duelText(code))}
${code}`;

/** Four strips of the textures, one for each kind, as long as there are shards of it. */
const MOVE_VERTEX = shader(/* glsl */ `
uniform vec4 uCounts;
void main() {
    const vec4 START = vec4(${KIND_START.map((start) => (start / ROW).toFixed(1)).join(', ')});
    float low = START[gl_InstanceID];
    float high = low + ceil(uCounts[gl_InstanceID] / ${ROW}.0);
    vec2 at = vec2(gl_VertexID % 2, gl_VertexID / 2);
    gl_Position = vec4(at.x * 2.0 - 1.0, mix(low, high, at.y) / ${SHARD_ROOM / ROW}.0 * 2.0 - 1.0, 0.0, 1.0);
}`);
const MOVE_FRAGMENT = shader(/* glsl */ `
uniform sampler2D uSeeds;
layout(location = 0) out vec4 place;
layout(location = 1) out vec4 turn;
void main() {
    ivec2 at = ivec2(gl_FragCoord.xy);
    vec4 a = texelFetch(uSeeds, ivec2(at.x * 2, at.y), 0);
    vec4 b = texelFetch(uSeeds, ivec2(at.x * 2 + 1, at.y), 0);
    place = duelPlace(a, b, uTime);
    turn = vec4(duelTurn(a, b, uTime), duelHeat(place.xyz, b.w, uTime));
}`);

/** A point of a mesh in the world, and what the mesh knows about itself. `mirrored` is for shards alone. */
const PLACE = {
    shard: /* glsl */ `
uniform sampler2D uPlaces;
uniform sampler2D uTurns;
vec3 placed(vec3 p, bool mirrored, out vec3 own) {
    int id = FIRST + gl_InstanceID * (mirrored ? ${MIRRORED_EVERY} : 1);
    ivec2 at = ivec2(id % ${ROW}, id / ${ROW});
    vec4 place = texelFetch(uPlaces, at, 0);
    vec4 turn = texelFetch(uTurns, at, 0);
    own = vec3(fract(place.w * 91.7), turn.w, 0.0);
    return place.xyz + duelAim(p * (place.w * (mirrored ? ${MIRRORED_SIZE}.0 : 1.0)), turn.xyz);
}`,
    slab: /* glsl */ `
uniform sampler2D uSlabs;
vec3 placed(vec3 p, bool mirrored, out vec3 own) {
    own = vec3(0.0);
    return duelSlab(p, texelFetch(uSlabs, ivec2(0, gl_InstanceID), 0), texelFetch(uSlabs, ivec2(1, gl_InstanceID), 0), uTime);
}`,
    rail: 'vec3 placed(vec3 p, bool mirrored, out vec3 own) { own = p; return duelRailPoint(p); }',
    core: 'vec3 placed(vec3 p, bool mirrored, out vec3 own) { own = p; return duelCorePoint(p, uTime); }',
    floor: 'vec3 placed(vec3 p, bool mirrored, out vec3 own) { own = vec3(0.0); return p; }',
} as const;
type Thing = keyof typeof PLACE;
const thingOf = (name: DuelMaterialName): Thing => (name.startsWith('shard') ? 'shard' : (name as Thing));

const viewVertex = (thing: Thing) => shader(/* glsl */ `
in vec3 position;
uniform mat4 uMatrix;
uniform vec4 uEye;
out vec3 vWorld;
out vec3 vOwn;
${PLACE[thing]}
void main() {
    vWorld = placed(position, uEye.w < 0.5, vOwn);
    gl_Position = uMatrix * vec4(vWorld, 1.0);
}`);

const sunVertex = (thing: Thing) => shader(/* glsl */ `
in vec3 position;
${PLACE[thing]}
void main() {
    vec3 own;
    vec3 at = duelSun(placed(position, false, own));
    gl_Position = vec4(at.xy, at.z * 2.0 - 1.0, 1.0);
}`);

/** `colour` ends in the colour of the point `p`, and in its fourth part how much of it glows. */
const viewFragment = (colour: string, more = '') => shader(/* glsl */ `
uniform vec4 uEye;
uniform vec3 uInk;
uniform sampler2DShadow uSunMap;
in vec3 vWorld;
in vec3 vOwn;
out vec4 shown;
float sunAt(vec3 s, float x, float y) { return texture(uSunMap, vec3(s.xy + vec2(x, y) / ${SUN_MAP}.0, s.z)); }
${more}
void main() {
    vec3 p = vWorld;
    ${colour}
}`);

const materialFragment = (name: DuelMaterialName): string => {
    const { shade, taps, facets }: DuelMaterial = DUEL_MATERIALS[name];
    const looks = SUN_TAPS.slice(0, taps).map(([x, y]) => `sunAt(s, ${x.toFixed(1)}, ${y.toFixed(1)})`);
    return viewFragment(/* glsl */ `
    vec3 n = ${facets ? 'duelFacet(p, uEye.xyz)' : 'vec3(0.0, 1.0, 0.0)'};
    ${taps ? `vec3 s = duelShade(p, n, 1.0);\n    float lit = (${looks.join(' + ')}) / ${taps}.0;` : 'float lit = 1.0;'}
    shown = ${shade}(p, n, uEye, vOwn, lit, uInk, uPaper, uTime);`);
};

const CORE_FRAGMENT = viewFragment(
    /* glsl */ `
    vec3 n = duelCoreNormal(vOwn, uTime);
    float lit = sunAt(duelShade(p, n, 1.0), 0.0, 0.0);
    // Four looks into the mirror a pixel, since a pixel at its rim sees half the room
    vec3 r = reflect(normalize(p - uEye.xyz), n);
    vec3 x = dFdx(r) * 0.25;
    vec3 y = dFdy(r) * 0.25;
    vec3 seen = (mirrored(r + x + y) + mirrored(r + x - y) + mirrored(r - x + y) + mirrored(r - x - y)) * 0.25;
    shown = duelCore(p, n, uEye, seen, lit, uPaper);`,
    /* glsl */ `
uniform samplerCube uMirror;
vec3 mirrored(vec3 way) { return textureLod(uMirror, way, 0.0).rgb; }`,
);

/** One triangle over the whole picture. */
const SCREEN_GLSL = 'vec2 at = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);';
const STUDIO_VERTEX = shader(/* glsl */ `
uniform mat4 uMatrix;
out vec3 vWay;
void main() {
    ${SCREEN_GLSL}
    at = at * 2.0 - 1.0;
    mat4 m = transpose(uMatrix);
    vWay = m[0].xyz * at.x + m[1].xyz * at.y + m[3].xyz;
    gl_Position = vec4(at, 1.0, 1.0);
}`);
const STUDIO_FRAGMENT = shader(/* glsl */ `
in vec3 vWay;
out vec4 shown;
void main() { shown = vec4(duelStudio(normalize(vWay), uPaper), 0.0); }`);

const LENS_VERTEX = shader(/* glsl */ `
out vec2 vUv;
void main() {
    ${SCREEN_GLSL}
    vUv = at;
    gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0);
}`);
const lensFragment = (body: string) => shader(/* glsl */ `
uniform sampler2D uPicture;
uniform sampler2D uGlow;
in vec2 vUv;
out vec4 shown;
vec4 look(vec2 uv) { return textureLod(uPicture, uv, 0.0); }
void main() {
    vec2 uv = vUv;
    vec2 h = 0.5 / vec2(textureSize(uPicture, 0));
    ${body}
}`);
const LENS = {
    pick: lensFragment('shown = duelPick(look(uv + h), look(uv - h), look(uv + vec2(h.x, -h.y)), look(uv + vec2(-h.x, h.y)));'),
    down: lensFragment('shown = duelDown(look(uv), look(uv + 2.0 * h), look(uv - 2.0 * h), look(uv + vec2(2.0, -2.0) * h), look(uv + vec2(-2.0, 2.0) * h));'),
    up: lensFragment(/* glsl */ `
    vec4 near = look(uv + h) + look(uv - h) + look(uv + vec2(h.x, -h.y)) + look(uv + vec2(-h.x, h.y));
    vec4 far = look(uv + vec2(2.0 * h.x, 0.0)) + look(uv - vec2(2.0 * h.x, 0.0)) + look(uv + vec2(0.0, 2.0 * h.y)) + look(uv - vec2(0.0, 2.0 * h.y));
    shown = duelUp(near, far);`),
    finish: lensFragment(/* glsl */ `
    vec3 light = textureLod(uGlow, uv, 0.0).rgb * ${GLOW};
    vec2 at = vec2(gl_FragCoord.x, 0.5 / h.y - gl_FragCoord.y);
    shown = vec4(duelFinish(look(uv).rgb, light, at), 1.0);`),
};

/** The graphics card's time for the parts of a frame, one after the other. */
class GlTimer {
    private readonly gl: WebGL2RenderingContext;
    private readonly times: GpuTimes;
    private readonly extension: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
    private readonly waiting: [part: string, query: WebGLQuery][][] = [];
    private frame: [string, WebGLQuery][] = [];

    constructor(gl: WebGL2RenderingContext, times: GpuTimes) {
        this.gl = gl;
        this.times = times;
        this.extension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    }

    part(name: string): void {
        if (!this.extension) return;
        if (this.frame.length) this.gl.endQuery(this.extension.TIME_ELAPSED_EXT);
        const query = this.gl.createQuery()!;
        this.gl.beginQuery(this.extension.TIME_ELAPSED_EXT, query);
        this.frame.push([name, query]);
    }

    end(): void {
        const { gl, extension } = this;
        if (!extension) return;
        gl.endQuery(extension.TIME_ELAPSED_EXT);
        this.waiting.push(this.frame);
        this.frame = [];
        while (this.waiting.length && this.waiting[0]!.every(([, query]) => gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE))) {
            const done = this.waiting.shift()!;
            if (!gl.getParameter(extension.GPU_DISJOINT_EXT)) {
                this.times.push(done.map(([name, query]) => [name, (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6] as const));
            }
            for (const [, query] of done) gl.deleteQuery(query);
        }
    }
}

export async function createThreeWebglDuel({ canvas, count, light, timed }: DuelSetup): Promise<DuelEngineRunner> {
    // Not premultiplied: the scene is cleared to the colour of the paper with a glow, its alpha, of 0
    const renderer = new WebGLRenderer({ canvas, antialias: false, depth: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
    renderer.setSize(canvas.width, canvas.height, false);
    renderer.autoClear = false;
    renderer.sortObjects = false;
    const owned: { dispose(): void }[] = [];
    const own = <T extends { dispose(): void }>(thing: T): T => {
        owned.push(thing);
        return thing;
    };

    // --- Data ---------------------------------------------------------------------------------------------------------
    const data = (values: Float32Array, width: number, height: number): DataTexture => {
        const texture = own(new DataTexture(values as Float32Array<ArrayBuffer>, width, height, RGBAFormat, FloatType));
        texture.needsUpdate = true;
        return texture;
    };
    const rows = SHARD_ROOM / ROW;
    const seeds = data(await duelSeeds(), ROW * 2, rows);
    const slabs = data(duelSlabs(), 2, SLAB_COUNT);
    const poses = own(
        new WebGLRenderTarget(ROW, rows, { count: 2, type: FloatType, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false }),
    );

    // --- Pictures -----------------------------------------------------------------------------------------------------
    const depth16 = (width: number, height: number): DepthTexture => own(new DepthTexture(width, height, UnsignedShortType));
    // WebGLRenderTarget always has a colour of its own; nothing writes to this one
    const sun = own(new WebGLRenderTarget(SUN_MAP, SUN_MAP, { format: RedFormat, depthTexture: depth16(SUN_MAP, SUN_MAP) }));
    const sunMap = sun.depthTexture!;
    sunMap.compareFunction = LessEqualCompare;
    sunMap.minFilter = sunMap.magFilter = LinearFilter;
    const mirror = own(new WebGLCubeRenderTarget(FACE));
    const picture = own(
        new WebGLRenderTarget(canvas.width, canvas.height, {
            samples: SAMPLES,
            depthTexture: depth16(canvas.width, canvas.height),
            resolveDepthBuffer: false,
            storeMultisampledColorBuffer: false,
            storeMultisampledDepthBuffer: false,
        }),
    );
    const levels = glowSizes(canvas.width, canvas.height).map(([width, height]) =>
        own(new WebGLRenderTarget(width, height, { type: HalfFloatType, depthBuffer: false })),
    );

    // --- What shaders read --------------------------------------------------------------------------------------------
    const paper = { value: new Vector3() };
    const inks = DUEL_INKS.dark.inks.map(() => ({ value: new Vector3() }));
    const time = { value: 0 };
    const counts = { value: new Vector4() };
    const common = { uPaper: paper, uTime: time };
    const placing = {
        uPlaces: { value: poses.textures[0] },
        uTurns: { value: poses.textures[1] },
        uSlabs: { value: slabs },
    };
    const cameraView = { uMatrix: { value: new Matrix4() }, uEye: { value: new Vector4(0, 0, 0, 1) } };
    const mirroredView = { uMatrix: { value: new Matrix4() }, uEye: { value: new Vector4(0, 0, 0, 0) } };
    const faces = faceMatrices(true).map((matrix) => new Matrix4().fromArray(matrix));

    const material = (vertexShader: string, fragmentShader: string, uniforms: Record<string, IUniform>, more: Partial<ShaderMaterial> = {}) => {
        const made = own(new RawShaderMaterial({ glslVersion: GLSL3, vertexShader, fragmentShader, uniforms: { ...common, ...uniforms }, blending: NoBlending }));
        return Object.assign(made, more);
    };
    const flat = { depthTest: false, depthWrite: false } as const;

    // --- Meshes -------------------------------------------------------------------------------------------------------
    const attributes = (mesh: DuelMesh) => ({ points: new BufferAttribute(mesh.points, 3), indices: new BufferAttribute(mesh.indices, 1) });
    const shapes = {
        shard: attributes(shardMesh()),
        shardFar: attributes(shardMesh(false)),
        slab: attributes(slabMesh()),
        rail: attributes(railMesh()),
        core: attributes(coreMesh()),
        floor: attributes(floorMesh(FLOOR_Y)),
    };
    const geometry = (shape: keyof typeof shapes, instances: number): InstancedBufferGeometry => {
        const made = own(new InstancedBufferGeometry());
        made.setAttribute('position', shapes[shape].points);
        made.setIndex(shapes[shape].indices);
        made.instanceCount = instances;
        return made;
    };
    const add = (scene: Scene, shape: BufferGeometry, look: ShaderMaterial) => {
        const mesh = new Mesh(shape, look);
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false;
        scene.add(mesh);
    };
    const newScene = (): Scene => {
        const scene = new Scene();
        scene.matrixWorldAutoUpdate = false;
        return scene;
    };
    /** One triangle, or for the pass that moves the shards two for each kind. */
    const screen = own(new BufferGeometry());
    screen.setDrawRange(0, 3);
    /** The shards' draws, whose instances follow the count. */
    const counted: { shape: InstancedBufferGeometry; kind: number; every: number }[] = [];
    const shards = (kind: number, every: number, shape: 'shard' | 'shardFar'): InstancedBufferGeometry => {
        const made = geometry(shape, 0);
        counted.push({ shape: made, kind, every });
        return made;
    };
    const first = (kind: number, shader: string) => shader.replace('FIRST', String(KIND_START[kind]));

    // --- Passes -------------------------------------------------------------------------------------------------------
    const moving = newScene();
    const strips = own(new InstancedBufferGeometry());
    strips.setIndex([0, 1, 2, 2, 1, 3]);
    strips.instanceCount = KINDS;
    add(moving, strips, material(MOVE_VERTEX, MOVE_FRAGMENT, { uSeeds: { value: seeds }, uCounts: counts }, flat));

    const sunny = newScene();
    const dark = shader('void main() {}');
    const casts = { colorWrite: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 1 } as const;
    for (let kind = 0; kind < 3; kind++) add(sunny, shards(kind, 1, 'shardFar'), material(first(kind, sunVertex('shard')), dark, placing, casts));
    add(sunny, geometry('slab', SLAB_COUNT), material(sunVertex('slab'), dark, placing, casts));
    add(sunny, geometry('core', 1), material(sunVertex('core'), dark, placing, casts));

    const drawView = (scene: Scene, view: typeof cameraView, every: number, side: Side) => {
        for (const name of Object.keys(DUEL_MATERIALS) as DuelMaterialName[]) {
            const [thing, kind] = [thingOf(name), Number(name.slice(-1))];
            const uniforms = { ...placing, ...view, uSunMap: { value: sunMap }, uInk: inks[DUEL_MATERIALS[name].ink]! };
            const shape =
                thing === 'shard'
                    ? shards(kind, every, every === 1 ? 'shard' : 'shardFar')
                    : geometry(thing, thing === 'slab' ? SLAB_COUNT : 1);
            add(scene, shape, material(first(kind, viewVertex(thing)), materialFragment(name), uniforms, { side }));
        }
    };
    const seen = newScene();
    add(seen, geometry('core', 1), material(viewVertex('core'), CORE_FRAGMENT, { ...cameraView, uSunMap: { value: sunMap }, uMirror: { value: mirror.texture } }));
    drawView(seen, cameraView, 1, FrontSide);
    const mirrored = newScene();
    // Flipped once more than in WebGPU, whose pictures start at the top
    drawView(mirrored, mirroredView, MIRRORED_EVERY, FrontSide);
    add(mirrored, screen, material(STUDIO_VERTEX, STUDIO_FRAGMENT, { uMatrix: mirroredView.uMatrix }, { depthWrite: false }));

    const lens = (name: keyof typeof LENS, from: Texture, glow: Texture | null = null, more: Partial<ShaderMaterial> = {}): Scene => {
        const scene = newScene();
        add(scene, screen, material(LENS_VERTEX, LENS[name], { uPicture: { value: from }, uGlow: { value: glow } }, { ...flat, ...more }));
        return scene;
    };
    const adds = { blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor } as const;
    const downs = levels.map((_, level) => (level === 0 ? lens('pick', picture.texture) : lens('down', levels[level - 1]!.texture)));
    const ups = levels.slice(1).map((from) => lens('up', from.texture, null, adds));
    const finish = lens('finish', picture.texture, levels[0]!.texture);

    // --- Running ------------------------------------------------------------------------------------------------------
    const camera = new PerspectiveCamera(LENS_ANGLE, canvas.width / canvas.height, NEAR, FAR);
    /** The passes bring their own matrices. */
    const still = new Camera();
    still.matrixWorldAutoUpdate = false;
    const target = new Vector3();
    const background = new Color();
    const setCount = (next: number) => {
        counts.value.fromArray(kindCounts(Math.min(DUEL_MAX_COUNT, Math.max(1, Math.round(next)))));
        for (const { shape, kind, every } of counted) shape.instanceCount = Math.ceil(counts.value.getComponent(kind) / every);
    };
    const setChamber = (lightMode: boolean) => {
        const look = DUEL_INKS[lightMode ? 'light' : 'dark'];
        paper.value.fromArray(look.paper);
        look.inks.forEach((ink, i) => inks[i]!.value.fromArray(ink));
        renderer.setClearColor(background.setRGB(...look.paper), 0);
    };
    setCount(count);
    setChamber(light);
    const scenes = [moving, sunny, mirrored, seen, ...downs, ...ups, finish];
    await Promise.all(scenes.map((scene) => renderer.compileAsync(scene, still)));

    const gpu = timed ? new GpuTimes() : undefined;
    const timer = gpu ? new GlTimer(renderer.getContext() as WebGL2RenderingContext, gpu) : null;
    const pass = (scene: Scene, to: WebGLRenderTarget | null, face = 0) => {
        renderer.setRenderTarget(to, face);
        renderer.render(scene, still);
    };

    return {
        id: 'three-webgl',
        gpu,
        setCount,
        setChamber,
        resize(width: number, height: number) {
            renderer.setSize(width, height, false);
            picture.setSize(width, height);
            glowSizes(width, height).forEach(([w, h], level) => levels[level]!.setSize(w, h));
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
        },
        renderFrame(simTime: number, pose: OrbitCameraPose) {
            const started = performance.now();
            time.value = simTime;
            camera.position.fromArray(pose.eye);
            camera.lookAt(target.fromArray(pose.target));
            camera.updateMatrixWorld();
            cameraView.uMatrix.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            cameraView.uEye.value.set(...pose.eye, 1);

            timer?.part('move');
            pass(moving, poses);
            timer?.part('sun');
            renderer.setRenderTarget(sun);
            renderer.clear(false, true, false);
            renderer.render(sunny, still);
            timer?.part('mirror');
            for (let face = 0; face < 6; face++) {
                mirroredView.uMatrix.value.copy(faces[face]!);
                renderer.setRenderTarget(mirror, face);
                renderer.clear(false, true, false);
                renderer.render(mirrored, still);
            }
            timer?.part('scene');
            renderer.setRenderTarget(picture);
            renderer.clear(true, true, false);
            renderer.render(seen, still);
            timer?.part('glow');
            for (let level = 0; level < levels.length; level++) pass(downs[level]!, levels[level]!);
            for (let level = levels.length - 2; level >= 0; level--) pass(ups[level]!, levels[level]!);
            timer?.part('canvas');
            pass(finish, null);
            timer?.end();
            return performance.now() - started;
        },
        destroy() {
            for (const thing of owned) thing.dispose();
            renderer.dispose();
            renderer.forceContextLoss();
        },
    };
}
