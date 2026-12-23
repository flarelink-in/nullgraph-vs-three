/**
 * The benchmark's scene on NullGraph.
 *
 * A frame is one compute stage and eighteen render passes. The stage moves every shard, finds out which of the views it
 * can be seen from, and writes the draws' instance counts itself, so that the browser never learns how many there are.
 * Then: the sun's shadows, the six pictures the core mirrors, the scene, the glow down and up its levels, and the
 * canvas. The lists of draws never change, so each pass is recorded once and replayed (`bundle`).
 */

import { Camera, NullGraph, type ComputeStageNode, type RenderPassNode, type RenderPipelineOptions } from 'null-graph';
import { GPUProfiler } from 'null-graph/profiler';
import { vec3 } from 'gl-matrix';

import type { OrbitCameraPose } from '../core/orbitCamera.ts';
import { DUEL_INKS, DUEL_MATERIALS, duelText, FLOOR_Y, SUN_TAPS, type DuelMaterial, type DuelMaterialName } from './duelLook.ts';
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
    GLOW_LEVELS,
    glowSizes,
    KIND_ROOM,
    KIND_START,
    kindCounts,
    KINDS,
    LENS_ANGLE,
    MIRRORED_EVERY,
    MIRRORED_SIZE,
    NEAR,
    railMesh,
    SAMPLES,
    SHARD_ROOM,
    shardMesh,
    SLAB_COUNT,
    slabMesh,
    SUN_MAP,
    type Mesh,
} from './workload.ts';

const PICTURE = 'rgba8unorm';
const GLOW_FORMAT = 'rgba16float';
/** Half the memory traffic of 24 bits, which is what the scene waits for on a small graphics chip. */
const DEPTH = 'depth16unorm';

/** A buffer may be bound from every 256th byte. */
const VIEW_STRIDE = 256;
/** The camera, and the core's six directions. */
const VIEWS = 7;
/** The sun's draw comes after those of the seven views. */
const SUN_DRAW = VIEWS * KINDS;

/** A shader with the part of the shared text it calls. */
const shader = (code: string) => /* wgsl */ `
struct View { matrix: mat4x4f, eye: vec4f };
struct Duel { paper: vec4f, inks: array<vec4f, 5>, counts: vec4f, time: vec4f };
${duelText(code)}
${code}`;

const MOVE_WGSL = shader(/* wgsl */ `
struct Draw { indices: u32, instances: atomic<u32>, firstIndex: u32, baseVertex: u32, firstInstance: u32 };

@group(0) @binding(0) var<uniform> duel: Duel;
@group(0) @binding(1) var<uniform> camera: View;
@group(0) @binding(2) var<storage, read> seeds: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> poses: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> lists: array<u32>;
@group(0) @binding(5) var<storage, read_write> draws: array<Draw>;

fn show(view: u32, kind: u32, start: u32, id: u32) {
    let at = atomicAdd(&draws[view * ${KINDS}u + kind].instances, 1u);
    lists[view * ${SHARD_ROOM}u + start + at] = id;
}

@compute @workgroup_size(64)
fn cs_main(@builtin(global_invocation_id) call: vec3u) {
    const START = array<u32, ${KINDS}>(${KIND_START.map((n) => `${n}u`).join(', ')});
    let counts = vec4u(duel.counts);
    var at = call.x;
    var kind = 0u;
    while (at >= counts[kind]) {
        at -= counts[kind];
        kind++;
        if (kind == ${KINDS}u) { return; }
    }
    let start = START[kind];
    let id = start + at;
    let a = seeds[id * 2u];
    let b = seeds[id * 2u + 1u];
    let place = duelPlace(a, b, duel.time.x);
    let p = place.xyz;
    poses[id * 2u] = place;
    poses[id * 2u + 1u] = vec4f(duelTurn(a, b, duel.time.x), duelHeat(p, b.w, duel.time.x));

    // The camera
    let clip = camera.matrix * vec4f(p, 1.0);
    let edge = clip.w + 0.35;
    if (clip.w > 0.0 && abs(clip.x) < edge && abs(clip.y) < edge) { show(0u, kind, start, id); }
    // What the core mirrors: a shard is in one of six directions from it, or on the border of two or three
    if (at % ${MIRRORED_EVERY}u == 0u) {
        let m = abs(p);
        if (m.x + 0.5 > max(m.y, m.z)) { show(select(2u, 1u, p.x > 0.0), kind, start, id); }
        if (m.y + 0.5 > max(m.x, m.z)) { show(select(4u, 3u, p.y > 0.0), kind, start, id); }
        if (m.z + 0.5 > max(m.x, m.y)) { show(select(6u, 5u, p.z > 0.0), kind, start, id); }
    }
    // The sun, before which the sparks are nothing
    if (kind < 3u) { show(${VIEWS}u, 0u, 0u, id); }
}`);

/** A point of a mesh in the world, and what the mesh knows about itself. `size` is for shards alone. */
const PLACE = {
    shard: /* wgsl */ `
@group(0) @binding(1) var<storage, read> poses: array<vec4f>;
@group(0) @binding(2) var<storage, read> list: array<u32>;
fn placed(p: vec3f, i: u32, size: f32) -> Placed {
    let place = poses[list[i] * 2u];
    let turn = poses[list[i] * 2u + 1u];
    return Placed(place.xyz + duelAim(p * (place.w * size), turn.xyz), vec3f(fract(place.w * 91.7), turn.w, 0.0));
}`,
    slab: /* wgsl */ `
@group(0) @binding(1) var<storage, read> slabs: array<vec4f>;
fn placed(p: vec3f, i: u32, size: f32) -> Placed {
    return Placed(duelSlab(p, slabs[i * 2u], slabs[i * 2u + 1u], duel.time.x), vec3f(0.0));
}`,
    rail: `fn placed(p: vec3f, i: u32, size: f32) -> Placed { return Placed(duelRailPoint(p), p); }`,
    core: `fn placed(p: vec3f, i: u32, size: f32) -> Placed { return Placed(duelCorePoint(p, duel.time.x), p); }`,
    floor: `fn placed(p: vec3f, i: u32, size: f32) -> Placed { return Placed(p, vec3f(0.0)); }`,
} as const;
type Thing = keyof typeof PLACE;
const thingOf = (name: DuelMaterialName): Thing => (name.startsWith('shard') ? 'shard' : (name as Thing));

const placeWgsl = (thing: Thing) => /* wgsl */ `
struct Placed { world: vec3f, own: vec3f };
@group(1) @binding(0) var<uniform> duel: Duel;
${PLACE[thing]}`;

const sunShader = (thing: Thing) => shader(/* wgsl */ `
${placeWgsl(thing)}
@vertex
fn vs_main(@location(0) p: vec3f, @builtin(instance_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(duelSun(placed(p, i, 1.0).world), 1.0);
}`);

/** `colour` ends in the colour of the point `p`, and in its fourth part how much of it glows. */
const viewShader = (thing: Thing, colour: string, more = '') => shader(/* wgsl */ `
${more}
${placeWgsl(thing)}
@group(0) @binding(0) var<uniform> view: View;
@group(1) @binding(1) var sunMap: texture_depth_2d;
@group(1) @binding(2) var sunTest: sampler_comparison;

struct Shown { @builtin(position) clip: vec4f, @location(0) world: vec3f, @location(1) own: vec3f };

@vertex
fn vs_main(@location(0) p: vec3f, @builtin(instance_index) i: u32) -> Shown {
    let at = placed(p, i, mix(${MIRRORED_SIZE}.0, 1.0, view.eye.w));
    return Shown(view.matrix * vec4f(at.world, 1.0), at.world, at.own);
}

fn sunAt(s: vec3f, x: f32, y: f32) -> f32 {
    return textureSampleCompareLevel(sunMap, sunTest, s.xy + vec2f(x, -y) / ${SUN_MAP}.0, s.z);
}

@fragment
fn fs_main(shown: Shown) -> @location(0) vec4f {
    let p = shown.world;
    ${colour}
}`);

const materialShader = (name: DuelMaterialName) => {
    const { shade, ink, taps, facets }: DuelMaterial = DUEL_MATERIALS[name];
    const looks = SUN_TAPS.slice(0, taps).map(([x, y]) => `sunAt(s, ${x.toFixed(1)}, ${y.toFixed(1)})`);
    return viewShader(
        thingOf(name),
        /* wgsl */ `
    let n = ${facets ? 'duelFacet(p, view.eye.xyz)' : 'vec3f(0.0, 1.0, 0.0)'};
    ${taps ? `let s = duelShade(p, n, -1.0);\n    let lit = (${looks.join(' + ')}) / ${taps}.0;` : 'let lit = 1.0;'}
    return ${shade}(p, n, view.eye, shown.own, lit, duel.inks[${ink}].rgb, duel.paper.rgb, duel.time.x);`,
    );
};

const CORE_WGSL = viewShader(
    'core',
    /* wgsl */ `
    let n = duelCoreNormal(shown.own, duel.time.x);
    let lit = sunAt(duelShade(p, n, -1.0), 0.0, 0.0);
    // Four looks into the mirror a pixel, since a pixel at its rim sees half the room
    let r = reflect(normalize(p - view.eye.xyz), n);
    let x = dpdx(r) * 0.25;
    let y = dpdy(r) * 0.25;
    let seen = (mirrored(r + x + y) + mirrored(r + x - y) + mirrored(r - x + y) + mirrored(r - x - y)) * 0.25;
    return duelCore(p, n, view.eye, seen, lit, duel.paper.rgb);`,
    /* wgsl */ `
@group(1) @binding(3) var mirror: texture_cube<f32>;
@group(1) @binding(4) var linear: sampler;
fn mirrored(way: vec3f) -> vec3f { return textureSampleLevel(mirror, linear, way, 0.0).rgb; }`,
);

/** One triangle over the whole picture, behind everything: the studio, where a mirrored view sees nothing else. */
const STUDIO_WGSL = shader(/* wgsl */ `
@group(0) @binding(0) var<uniform> view: View;
@group(1) @binding(0) var<uniform> duel: Duel;
struct Shown { @builtin(position) clip: vec4f, @location(0) way: vec3f };
@vertex
fn vs_main(@builtin(vertex_index) i: u32) -> Shown {
    let at = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
    let m = transpose(view.matrix);
    return Shown(vec4f(at, 1.0, 1.0), m[0].xyz * at.x + m[1].xyz * at.y + m[3].xyz);
}
@fragment
fn fs_main(shown: Shown) -> @location(0) vec4f { return vec4f(duelStudio(normalize(shown.way), duel.paper.rgb), 0.0); }`);

const lensShader = (body: string) => shader(/* wgsl */ `
@group(0) @binding(0) var linear: sampler;
@group(0) @binding(1) var picture: texture_2d<f32>;
${body.includes('glow') ? '@group(0) @binding(2) var glow: texture_2d<f32>;' : ''}
struct Shown { @builtin(position) clip: vec4f, @location(0) uv: vec2f };
@vertex
fn vs_main(@builtin(vertex_index) i: u32) -> Shown {
    let at = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return Shown(vec4f(at * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), at);
}
fn at(uv: vec2f) -> vec4f { return textureSampleLevel(picture, linear, uv, 0.0); }
@fragment
fn fs_main(shown: Shown) -> @location(0) vec4f {
    let uv = shown.uv;
    let h = 0.5 / vec2f(textureDimensions(picture));
    ${body}
}`);

const LENS = {
    pick: lensShader('return duelPick(at(uv + h), at(uv - h), at(uv + vec2f(h.x, -h.y)), at(uv + vec2f(-h.x, h.y)));'),
    down: lensShader('return duelDown(at(uv), at(uv + 2.0 * h), at(uv - 2.0 * h), at(uv + vec2f(2.0, -2.0) * h), at(uv + vec2f(-2.0, 2.0) * h));'),
    up: lensShader(/* wgsl */ `
    let near = at(uv + h) + at(uv - h) + at(uv + vec2f(h.x, -h.y)) + at(uv + vec2f(-h.x, h.y));
    let far = at(uv + vec2f(2.0 * h.x, 0.0)) + at(uv - vec2f(2.0 * h.x, 0.0)) + at(uv + vec2f(0.0, 2.0 * h.y)) + at(uv - vec2f(0.0, 2.0 * h.y));
    return duelUp(near, far);`),
    finish: lensShader(/* wgsl */ `
    let light = textureSampleLevel(glow, linear, uv, 0.0).rgb * ${GLOW};
    return vec4f(duelFinish(at(uv).rgb, light, shown.clip.xy), 1.0);`),
};

const ADD: GPUBlendState = {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};

interface Uploaded {
    points: GPUBuffer;
    indices: GPUBuffer;
    count: number;
}

export async function createNullGraphDuel({ canvas, count, light, timed }: DuelSetup): Promise<DuelEngineRunner> {
    const engine = new NullGraph();
    const init = await engine.init(canvas, { powerPreference: 'high-performance', width: canvas.width, height: canvas.height });
    if (!init.success) throw new Error(init.error ?? 'NullGraph could not start');
    const { device } = engine;
    const owned: { destroy(): void }[] = [];
    const own = <T extends { destroy(): void }>(thing: T): T => {
        owned.push(thing);
        return thing;
    };

    // --- Buffers --------------------------------------------------------------------------------------------------------
    const { STORAGE, UNIFORM, INDIRECT, VERTEX, INDEX, COPY_DST } = GPUBufferUsage;
    const filled = (label: string, usage: number, data: Float32Array | Uint16Array | Uint32Array): GPUBuffer => {
        const buffer = own(device.createBuffer({ label, size: Math.ceil(data.byteLength / 4) * 4, usage, mappedAtCreation: true }));
        new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        buffer.unmap();
        return buffer;
    };
    const empty = (label: string, size: number, usage: number) => own(device.createBuffer({ label, size, usage }));
    const upload = (label: string, mesh: Mesh): Uploaded => ({
        points: filled(`${label}-points`, VERTEX, mesh.points),
        indices: filled(`${label}-indices`, INDEX, mesh.indices),
        count: mesh.indices.length,
    });

    const seeds = filled('duel-seeds', STORAGE, await duelSeeds());
    const poses = empty('duel-poses', SHARD_ROOM * 32, STORAGE);
    // One list of shards for the camera, for each mirrored view, and for the sun
    const lists = empty('duel-lists', SHARD_ROOM * (VIEWS + 1) * 4, STORAGE);
    const slabs = filled('duel-slabs', STORAGE, duelSlabs());
    const meshes: Record<Thing | 'shardFar', Uploaded> = {
        shard: upload('duel-shard', shardMesh()),
        shardFar: upload('duel-shard-far', shardMesh(false)),
        slab: upload('duel-slab', slabMesh()),
        rail: upload('duel-rail', railMesh()),
        core: upload('duel-core', coreMesh()),
        floor: upload('duel-floor', floorMesh(FLOOR_Y)),
    };

    /** Five numbers a draw, of which the graphics card counts up the second. */
    const draws = new Uint32Array((SUN_DRAW + 1) * 5);
    for (let i = 0; i <= SUN_DRAW; i++) draws[i * 5] = i < KINDS ? meshes.shard.count : meshes.shardFar.count;
    const drawBuffer = filled('duel-draws', STORAGE | INDIRECT | COPY_DST, draws);

    const views = new Float32Array((VIEWS * VIEW_STRIDE) / 4);
    faceMatrices().forEach((matrix, face) => views.set(matrix, ((face + 1) * VIEW_STRIDE) / 4));
    const viewBuffer = filled('duel-views', UNIFORM | COPY_DST, views);
    const frame = new Float32Array(32);
    const [COUNTS, TIME] = [24, 28];
    const frameBuffer = empty('duel-frame', frame.byteLength, UNIFORM | COPY_DST);

    // --- Pictures and passes --------------------------------------------------------------------------------------------
    const { RENDER_ATTACHMENT, TEXTURE_BINDING } = GPUTextureUsage;
    const sunMap = own(device.createTexture({ label: 'duel-sun', size: [SUN_MAP, SUN_MAP], format: DEPTH, usage: RENDER_ATTACHMENT | TEXTURE_BINDING }));
    const mirror = own(device.createTexture({ label: 'duel-mirror', size: [FACE, FACE, 6], format: PICTURE, usage: RENDER_ATTACHMENT | TEXTURE_BINDING }));
    const mirrorDepth = own(device.createTexture({ label: 'duel-mirror-depth', size: [FACE, FACE], format: DEPTH, usage: RENDER_ATTACHMENT }));
    const sunTest = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
    const linear = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

    // What follows the size of the canvas gets its view in `build`, before anything is drawn
    const colour = (view?: GPUTextureView, loadOp: GPULoadOp = 'clear', storeOp: GPUStoreOp = 'store') =>
        ({ view, loadOp, storeOp, clearValue: [0, 0, 0, 0] }) as unknown as GPURenderPassColorAttachment;
    const depth = (view?: GPUTextureView, depthStoreOp: GPUStoreOp = 'discard') =>
        ({ view, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp }) as GPURenderPassDepthStencilAttachment;

    const sunPass = engine.createPass({
        name: 'sun',
        isMainScreenPass: false,
        colorAttachments: [],
        depthStencilAttachment: depth(sunMap.createView(), 'store'),
        depthFormat: DEPTH,
        bundle: { colorFormats: [], depthStencilFormat: DEPTH },
    });
    const facePasses = Array.from({ length: 6 }, (_, face) =>
        engine.createPass({
            name: `mirror-${face}`,
            isMainScreenPass: false,
            colorAttachments: [colour(mirror.createView({ dimension: '2d', baseArrayLayer: face, arrayLayerCount: 1 }))],
            depthStencilAttachment: depth(mirrorDepth.createView()),
            depthFormat: DEPTH,
            bundle: { colorFormats: [PICTURE], depthStencilFormat: DEPTH },
        }),
    );
    const sceneColour = colour(undefined, 'clear', 'discard');
    const sceneDepth = depth();
    const scenePass = engine.createPass({
        name: 'scene',
        isMainScreenPass: false,
        colorAttachments: [sceneColour],
        depthStencilAttachment: sceneDepth,
        depthFormat: DEPTH,
        bundle: { colorFormats: [PICTURE], depthStencilFormat: DEPTH, sampleCount: SAMPLES },
    });
    const lensPass = (name: string, format: GPUTextureFormat, loadOp: GPULoadOp = 'clear') =>
        engine.createPass({ name, isMainScreenPass: false, colorAttachments: [colour(undefined, loadOp)], bundle: { colorFormats: [format] } });
    const downPasses = Array.from({ length: GLOW_LEVELS }, (_, level) => lensPass(`glow-down-${level}`, GLOW_FORMAT));
    const upPasses = Array.from({ length: GLOW_LEVELS - 1 }, (_, level) => lensPass(`glow-up-${level}`, GLOW_FORMAT, 'load'));
    const canvasPass = lensPass('canvas', engine.ctx.format);

    // --- Pipelines ------------------------------------------------------------------------------------------------------
    const vertexLayouts: GPUVertexBufferLayout[] = [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }];
    const compile = (pass: RenderPassNode, label: string, options: Omit<RenderPipelineOptions, 'label'>) =>
        engine.compileRenderPipelineAsync(pass, { label: `duel-${label}`, ...options });
    /** For the scene, and for the mirrored views, whose triangles turn the other way around. */
    const material = async (name: DuelMaterialName) => {
        const shared = { shaderCode: materialShader(name), vertexLayouts, targetFormat: PICTURE, depthFormat: DEPTH } as const;
        const [seen, mirrored] = await Promise.all([
            compile(scenePass, name, { ...shared, cullMode: 'back', multisample: { count: SAMPLES } }),
            compile(facePasses[0]!, `${name}-mirrored`, { ...shared, cullMode: 'front' }),
        ]);
        return { name, seen, mirrored };
    };
    const shadowOf = (thing: Thing) =>
        compile(sunPass, `sun-${thing}`, {
            shaderCode: sunShader(thing),
            vertexLayouts,
            depthOnly: true,
            depthFormat: DEPTH,
            cullMode: 'none',
            depthBias: 1,
            depthBiasSlopeScale: 1.5,
        });
    const lens = (name: keyof typeof LENS, targetFormat: GPUTextureFormat, blend?: GPUBlendState) =>
        compile(canvasPass, name, { shaderCode: LENS[name], targetFormat, blend });

    let pieces = count;
    const [move, core, studio, sunShard, sunSlab, sunCore, pick, down, up, finish, materials] = await Promise.all([
        engine.createComputeStageAsync({
            name: 'move',
            shaderCode: MOVE_WGSL,
            dispatchCount: () => [Math.ceil(pieces / 64), 1, 1],
            preClearBuffers: [{ buffer: drawBuffer, offset: 0, data: draws }],
        }),
        compile(scenePass, 'core', { shaderCode: CORE_WGSL, vertexLayouts, targetFormat: PICTURE, depthFormat: DEPTH, cullMode: 'back', multisample: { count: SAMPLES } }),
        compile(facePasses[0]!, 'studio', { shaderCode: STUDIO_WGSL, targetFormat: PICTURE, depthFormat: DEPTH, depthCompare: 'less-equal', depthWriteEnabled: false }),
        shadowOf('shard'),
        shadowOf('slab'),
        shadowOf('core'),
        lens('pick', GLOW_FORMAT),
        lens('down', GLOW_FORMAT),
        lens('up', GLOW_FORMAT, ADD),
        lens('finish', engine.ctx.format),
        Promise.all((Object.keys(DUEL_MATERIALS) as DuelMaterialName[]).map(material)),
    ]);

    // --- Draws ----------------------------------------------------------------------------------------------------------
    const bound = (...resources: GPUBindingResource[]): GPUBindGroupEntry[] => resources.map((resource, binding) => ({ binding, resource }));
    const whole = (buffer: GPUBuffer): GPUBindingResource => ({ buffer });
    const viewAt = (view: number): GPUBindingResource => ({ buffer: viewBuffer, offset: view * VIEW_STRIDE, size: 80 });
    const listAt = (view: number, kind: number): GPUBindingResource => ({
        buffer: lists,
        offset: (view * SHARD_ROOM + (view < VIEWS ? KIND_START[kind]! : 0)) * 4,
        size: (view < VIEWS ? KIND_ROOM[kind]! : SHARD_ROOM) * 4,
    });
    const sunlit = [whole(frameBuffer), sunMap.createView(), sunTest];
    const unlit = sunlit.slice(0, 1);

    /** `amount` is how many are drawn, or for shards the number of the draw that the graphics card counts. */
    const draw = (
        pass: RenderPassNode,
        pipeline: GPURenderPipeline,
        mesh: Uploaded | null,
        amount: { instances: number } | { draw: number },
        group0: GPUBindGroupEntry[],
        group1: GPUBindingResource[] = [],
    ) => {
        const counted = 'draw' in amount ? { isIndirect: true, indirectBuffer: drawBuffer, indirectOffset: amount.draw * 20 } : {};
        const batch = engine.createBatch(pass, { pipeline, group0, ...counted });
        if (mesh) engine.setBatchGeometry(batch, mesh.points, mesh.indices, mesh.count, 'uint16');
        batch.currentInstanceCount = 'draw' in amount ? 0 : amount.instances;
        if (group1.length) engine.setRenderPassBindGroup(batch, bound(...group1), 1);
    };
    const once = { instances: 1 };
    const drawView = (pass: RenderPassNode, view: number) => {
        for (const { name, seen, mirrored } of materials) {
            const [thing, pipeline] = [thingOf(name), view === 0 ? seen : mirrored];
            const group1 = DUEL_MATERIALS[name].taps ? sunlit : unlit;
            if (thing === 'shard') {
                const kind = Number(name.slice(-1));
                draw(pass, pipeline, view === 0 ? meshes.shard : meshes.shardFar, { draw: view * KINDS + kind }, bound(viewAt(view), whole(poses), listAt(view, kind)), group1);
            } else if (thing === 'slab') {
                draw(pass, pipeline, meshes.slab, { instances: SLAB_COUNT }, bound(viewAt(view), whole(slabs)), group1);
            } else {
                draw(pass, pipeline, meshes[thing], once, bound(viewAt(view)), group1);
            }
        }
    };
    draw(scenePass, core, meshes.core, once, bound(viewAt(0)), [...sunlit, mirror.createView({ dimension: 'cube' }), linear]);
    drawView(scenePass, 0);
    facePasses.forEach((pass, face) => {
        drawView(pass, face + 1);
        draw(pass, studio, null, once, bound(viewAt(face + 1)), unlit);
    });
    draw(sunPass, sunShard, meshes.shardFar, { draw: SUN_DRAW }, [{ binding: 1, resource: whole(poses) }, { binding: 2, resource: listAt(VIEWS, 0) }]);
    draw(sunPass, sunSlab, meshes.slab, { instances: SLAB_COUNT }, [{ binding: 1, resource: whole(slabs) }], unlit);
    draw(sunPass, sunCore, meshes.core, once, [], unlit);
    engine.setComputePassBindGroup(move, bound(whole(frameBuffer), viewAt(0), whole(seeds), whole(poses), whole(lists), whole(drawBuffer)), 0);

    // --- What follows the size of the canvas ----------------------------------------------------------------------------
    let sized: GPUTexture[] = [];
    const lensPasses = [...downPasses, ...upPasses, canvasPass];
    const build = (width: number, height: number) => {
        for (const texture of sized.splice(0)) texture.destroy();
        for (const pass of lensPasses) for (const batch of [...pass.batches]) engine.clearBatch(pass, batch);
        const texture = (label: string, size: [number, number], format: GPUTextureFormat, sampleCount = 1) => {
            const usage = sampleCount > 1 ? RENDER_ATTACHMENT : RENDER_ATTACHMENT | TEXTURE_BINDING;
            const made = device.createTexture({ label, size, format, sampleCount, usage });
            sized.push(made);
            return made.createView();
        };
        const picture = texture('duel-picture', [width, height], PICTURE);
        sceneColour.view = texture('duel-samples', [width, height], PICTURE, SAMPLES);
        sceneColour.resolveTarget = picture;
        sceneDepth.view = texture('duel-depth', [width, height], DEPTH, SAMPLES);
        const levels = glowSizes(width, height).map((size, level) => texture(`duel-glow-${level}`, size, GLOW_FORMAT));
        downPasses.forEach((pass, level) => {
            pass.colorAttachments[0]!.view = levels[level]!;
            draw(pass, level === 0 ? pick : down, null, once, bound(linear, level === 0 ? picture : levels[level - 1]!));
        });
        upPasses.forEach((pass, level) => {
            pass.colorAttachments[0]!.view = levels[level]!;
            draw(pass, up, null, once, bound(linear, levels[level + 1]!));
        });
        draw(canvasPass, finish, null, once, bound(linear, picture, levels[0]!));
    };
    build(canvas.width, canvas.height);

    const camera = new Camera(LENS_ANGLE, canvas.width / canvas.height, NEAR, FAR);
    const [eye, target, upwards] = [vec3.create(), vec3.create(), vec3.fromValues(0, 1, 0)];
    const setChamber = (lightMode: boolean) => {
        const { paper, inks } = DUEL_INKS[lightMode ? 'light' : 'dark'];
        sceneColour.clearValue = [...paper, 0];
        frame.set(paper, 0);
        inks.forEach((ink, i) => frame.set(ink, 4 + i * 4));
    };
    setChamber(light);
    const setCount = (next: number) => {
        pieces = Math.min(DUEL_MAX_COUNT, Math.max(1, Math.round(next)));
        frame.set(kindCounts(pieces), COUNTS);
    };
    setCount(count);

    // The glow comes up from its smallest picture
    const sequence: (ComputeStageNode | RenderPassNode)[] = [move, sunPass, ...facePasses, scenePass, ...downPasses, ...[...upPasses].reverse(), canvasPass];
    const profiler = timed ? new GPUProfiler(device, { maxTracked: sequence.length }) : null;
    const gpu = timed ? new GpuTimes() : undefined;
    for (const node of sequence) profiler?.track(node, node.name.split('-')[0]!);

    return {
        id: 'nullgraph',
        gpu,
        setCount,
        setChamber,
        resize(width: number, height: number) {
            engine.resize(width, height);
            build(width, height);
            camera.updateProjection(width / height);
        },
        renderFrame(simTime: number, pose: OrbitCameraPose) {
            const started = performance.now();
            vec3.copy(eye, pose.eye);
            vec3.copy(target, pose.target);
            camera.updateView(eye, target, upwards);
            views.set(camera.bufferData.subarray(0, 16), 0);
            views.set(pose.eye, 16);
            views[19] = 1;
            device.queue.writeBuffer(viewBuffer, 0, views, 0, 20);
            frame[TIME] = simTime;
            device.queue.writeBuffer(frameBuffer, 0, frame);
            canvasPass.colorAttachments[0]!.view = engine.ctx.context!.getCurrentTexture().createView();
            profiler?.begin();
            engine.render(sequence);
            profiler?.end(
                () => {},
                (timings) => {
                    if (timings.every(({ ms }) => ms !== null && ms < 200)) gpu!.push(timings.map(({ label, ms }) => [label, ms!] as const));
                },
            );
            return performance.now() - started;
        },
        destroy() {
            for (const thing of [...owned, ...sized]) thing.destroy();
            engine.destroy();
        },
    };
}
