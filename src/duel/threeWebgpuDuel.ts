/**
 * The benchmark's scene on Three.js' WebGPURenderer.
 *
 * The same frame as NullGraph's, made of what Three.js has for it: one compute node moves the shards, sorts them into
 * the views they can be seen from and counts the draws, which are then indirect; the draws that never change are
 * recorded in a `BundleGroup`; and what all shaders read lies in a uniform group that is uploaded once a frame.
 */

import {
    BufferAttribute,
    BufferGeometry,
    BundleGroup,
    Color,
    CubeRenderTarget,
    CustomBlending,
    DepthTexture,
    DoubleSide,
    BackSide,
    FrontSide,
    HalfFloatType,
    IndirectStorageBufferAttribute,
    InstancedBufferGeometry,
    LessEqualCompare,
    LinearFilter,
    LinearSRGBColorSpace,
    Matrix4,
    Mesh,
    NoBlending,
    NodeMaterial,
    OneFactor,
    OrthographicCamera,
    PerspectiveCamera,
    QuadMesh,
    RenderTarget,
    Scene,
    StorageBufferAttribute,
    UnsignedShortType,
    Vector3,
    Vector4,
    WebGPURenderer,
    ZeroFactor,
    type Texture,
} from 'three/webgpu';
import * as TSL from 'three/tsl';
// @ts-expect-error: the types are one release behind, and the timer is new
import { GPUTimer } from 'three/webgpu';

import type { OrbitCameraPose } from '../core/orbitCamera.ts';
import {
    DUEL_INKS,
    DUEL_MATERIALS,
    DUEL_WGSL,
    duelFunctions,
    FLOOR_Y,
    SUN_TAPS,
    type DuelFunction,
    type DuelMaterial,
    type DuelMaterialName,
} from './duelLook.ts';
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
    SAMPLES,
    SHARD_ROOM,
    shardMesh,
    SLAB_COUNT,
    slabMesh,
    SUN_MAP,
    type Mesh as DuelMesh,
} from './workload.ts';

/** The camera, and the core's six directions. The sun's draw comes after those of these views. */
const VIEWS = 7;
const SUN_DRAW = VIEWS * KINDS;

// The shared text says what its functions take and give back; to TypeScript a node is a node
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const { atomicAdd, cubeTexture, Fn, If, instanceIndex, storage, texture, textureSize, uint, uniform, varying, vec2, vec3, vec4, vertexIndex, wgsl, wgslFn } =
    TSL as unknown as Record<string, Any>;

/** The functions of the shared text, each once, with those it calls. */
const numbers = wgsl(DUEL_WGSL.numbers);
const made = new Map<DuelFunction, Any>();
const text = (name: DuelFunction): Any => {
    let node = made.get(name);
    if (!node) {
        const used = duelFunctions(DUEL_WGSL[name]).filter((other) => other !== name);
        node = wgslFn(DUEL_WGSL[name], [numbers, ...used.map(text)]);
        made.set(name, node);
    }
    return node;
};

/** Which kind the shard of a call is of, where that kind's lists start, and which of its shards it is. */
const duelKind = wgslFn(/* wgsl */ `
fn duelKind(call: u32, counts: vec4f) -> vec3u {
    const START = array<u32, ${KINDS}>(${KIND_START.map((n) => `${n}u`).join(', ')});
    var at = call;
    var kind = 0u;
    while (kind < ${KINDS - 1}u && at >= u32(counts[kind])) {
        at -= u32(counts[kind]);
        kind++;
    }
    return vec3u(kind, START[kind], at);
}`);

export async function createThreeWebgpuDuel({ canvas, count, light, timed }: DuelSetup): Promise<DuelEngineRunner> {
    const renderer = new WebGPURenderer({ canvas, antialias: false, alpha: false, depth: false, powerPreference: 'high-performance' });
    await renderer.init();
    renderer.setSize(canvas.width, canvas.height, false);
    // The colours are the ones that go to the screen, which also spares a pass that would convert them
    renderer.outputColorSpace = LinearSRGBColorSpace;
    renderer.sortObjects = false;
    const owned: { dispose(): void }[] = [];
    const own = <T extends { dispose(): void }>(thing: T): T => {
        owned.push(thing);
        return thing;
    };

    // --- Buffers --------------------------------------------------------------------------------------------------------
    const seedValues = await duelSeeds();
    const slabValues = duelSlabs();
    const shapes = {
        shard: shardMesh(),
        shardFar: shardMesh(false),
        slab: slabMesh(),
        rail: railMesh(),
        core: coreMesh(),
        floor: floorMesh(FLOOR_Y),
    };
    const draws = new Uint32Array((SUN_DRAW + 1) * 5);
    for (let i = 0; i <= SUN_DRAW; i++) draws[i * 5] = (i < KINDS ? shapes.shard : shapes.shardFar).indices.length;
    const buffers = {
        seeds: new StorageBufferAttribute(seedValues, 4),
        poses: new StorageBufferAttribute(SHARD_ROOM * 2, 4),
        lists: new StorageBufferAttribute(new Uint32Array(SHARD_ROOM * (VIEWS + 1)), 1),
        slabs: new StorageBufferAttribute(slabValues, 4),
        draws: new IndirectStorageBufferAttribute(draws, 1),
    };
    const read = (attribute: StorageBufferAttribute, type: string) => storage(attribute, type, attribute.count).toReadOnly();
    const [seeds, poses, lists, slabs] = [read(buffers.seeds, 'vec4'), read(buffers.poses, 'vec4'), read(buffers.lists, 'uint'), read(buffers.slabs, 'vec4')];

    // --- Pictures -------------------------------------------------------------------------------------------------------
    const depth16 = (width: number, height: number): DepthTexture => own(new DepthTexture(width, height, UnsignedShortType));
    const sunMap = depth16(SUN_MAP, SUN_MAP);
    sunMap.compareFunction = LessEqualCompare;
    sunMap.minFilter = sunMap.magFilter = LinearFilter;
    const sun = own(new RenderTarget(SUN_MAP, SUN_MAP, { count: 0, depthTexture: sunMap }));
    const mirror = own(new CubeRenderTarget(FACE));
    const picture = own(
        new RenderTarget(canvas.width, canvas.height, {
            samples: SAMPLES,
            depthTexture: depth16(canvas.width, canvas.height),
            resolveDepthBuffer: false,
            storeMultisampledColorBuffer: false,
            storeMultisampledDepthBuffer: false,
        }),
    );
    const levels = glowSizes(canvas.width, canvas.height).map(([width, height]) =>
        own(new RenderTarget(width, height, { type: HalfFloatType, depthBuffer: false })),
    );

    // --- What shaders read ----------------------------------------------------------------------------------------------
    /** Uploaded when it says so, which is once a frame. */
    const frameGroup = (TSL as unknown as { sharedUniformGroup(name: string): Any }).sharedUniformGroup('duel');
    const everyFrame = (value: unknown) => uniform(value).setGroup(frameGroup);
    /** Uploaded for every picture. */
    const everyView = (value: unknown, type?: string) => uniform(value, type).setGroup((TSL as Any).renderGroup);
    const paper = everyFrame(new Vector3());
    const inks = DUEL_INKS.dark.inks.map(() => everyFrame(new Vector3()));
    const time = everyFrame(0);
    const counts = everyFrame(new Vector4());
    const cameraMatrix = everyFrame(new Matrix4());
    const cameraView = { matrix: cameraMatrix, eye: everyFrame(new Vector4(0, 0, 0, 1)), number: uint(0) };
    const mirroredView = { matrix: everyView(new Matrix4()), eye: vec4(0, 0, 0, 0), number: everyView(1, 'uint') };
    const faces = faceMatrices().map((matrix) => new Matrix4().fromArray(matrix));

    // --- Moving the shards ----------------------------------------------------------------------------------------------
    const posesOut = storage(buffers.poses, 'vec4', buffers.poses.count);
    const listsOut = storage(buffers.lists, 'uint', buffers.lists.count);
    const drawsOut = storage(buffers.draws, 'uint', buffers.draws.count).toAtomic();
    const move = Fn(() => {
        const found = duelKind({ call: instanceIndex, counts }).toVar();
        const [kind, start, at] = [found.x, found.y, found.z];
        const id = start.add(at).toVar();
        const [a, b] = [seeds.element(id.mul(2)).toVar(), seeds.element(id.mul(2).add(1)).toVar()];
        const place = text('duelPlace')({ a, b, t: time }).toVar();
        const p = place.xyz;
        posesOut.element(id.mul(2)).assign(place);
        posesOut.element(id.mul(2).add(1)).assign(vec4(text('duelTurn')({ a, b, t: time }), text('duelHeat')({ p, k: b.w, t: time })));

        const show = (view: number | Any, list = kind, from = start) => {
            const next = atomicAdd(drawsOut.element(uint(view).mul(KINDS).add(list).mul(5).add(1)), uint(1)).toVar();
            listsOut.element(uint(view).mul(SHARD_ROOM).add(from).add(next)).assign(id);
        };
        const clip = cameraMatrix.mul(vec4(p, 1)).toVar();
        const edge = clip.w.add(0.35);
        If(clip.w.greaterThan(0).and(clip.x.abs().lessThan(edge)).and(clip.y.abs().lessThan(edge)), () => show(0));
        If(at.mod(MIRRORED_EVERY).equal(0), () => {
            const m = p.abs().toVar();
            If(m.x.add(0.5).greaterThan(m.y.max(m.z)), () => show(p.x.greaterThan(0).select(uint(1), uint(2))));
            If(m.y.add(0.5).greaterThan(m.x.max(m.z)), () => show(p.y.greaterThan(0).select(uint(3), uint(4))));
            If(m.z.add(0.5).greaterThan(m.x.max(m.y)), () => show(p.z.greaterThan(0).select(uint(5), uint(6))));
        });
        If(kind.lessThan(3), () => show(VIEWS, uint(0), uint(0)));
    })().compute(count, [64]);

    // --- Materials ------------------------------------------------------------------------------------------------------
    const point = (TSL as Any).positionGeometry;
    type Thing = 'shard' | 'slab' | 'rail' | 'core' | 'floor';
    const thingOf = (name: DuelMaterialName): Thing => (name.startsWith('shard') ? 'shard' : (name as Thing));
    /** A point of a mesh in the world, and what the mesh knows about itself. */
    const placed = (thing: Thing, first: Any = uint(0), size: Any = 1): { world: Any; own: Any } => {
        if (thing === 'shard') {
            const id = lists.element(first.add(instanceIndex)).toVar();
            const [place, turn] = [poses.element(id.mul(2)).toVar(), poses.element(id.mul(2).add(1)).toVar()];
            return { world: place.xyz.add(text('duelAim')({ p: point.mul(place.w.mul(size)), q: turn.xyz })), own: vec3(place.w.mul(91.7).fract(), turn.w, 0) };
        }
        if (thing === 'slab') {
            const [a, b] = [slabs.element(instanceIndex.mul(2)).toVar(), slabs.element(instanceIndex.mul(2).add(1)).toVar()];
            return { world: text('duelSlab')({ p: point, a, b, t: time }), own: vec3(0) };
        }
        if (thing === 'rail') return { world: text('duelRailPoint')({ q: point }), own: point };
        if (thing === 'core') return { world: text('duelCorePoint')({ d: point, t: time }), own: point };
        return { world: point, own: vec3(0) };
    };
    const material = (vertexNode: Any, fragmentNode: Any, more: Partial<NodeMaterial> = {}): NodeMaterial => {
        const look = own(new NodeMaterial());
        Object.assign(look, { vertexNode, fragmentNode, blending: NoBlending, ...more });
        return look;
    };
    const sunAt = (s: Any, x = 0, y = 0) => texture(sunMap, s.xy.add(vec2(x / SUN_MAP, -y / SUN_MAP))).compare(s.z);
    /** `colour` gives the colour of the point `p`, and in its fourth part how much of it glows. */
    const viewMaterial = (thing: Thing, view: typeof cameraView, first: Any, colour: (p: Any, own: Any) => Any, side: NodeMaterial['side']): NodeMaterial => {
        const at = placed(thing, first, view === cameraView ? 1 : MIRRORED_SIZE);
        const world = varying(at.world);
        const mine = varying(at.own);
        return material(view.matrix.mul(vec4(world, 1)), Fn(() => colour(world, mine))(), { side });
    };
    const lookOf = (name: DuelMaterialName, view: typeof cameraView): NodeMaterial => {
        const { shade, ink, taps, facets }: DuelMaterial = DUEL_MATERIALS[name];
        const first = uint(view.number).mul(SHARD_ROOM).add(KIND_START[Number(name.slice(-1))] ?? 0);
        return viewMaterial(
            thingOf(name),
            view,
            first,
            (p, mine) => {
                const n = facets ? text('duelFacet')({ p, eye: view.eye.xyz }).toVar() : vec3(0, 1, 0);
                const s = taps ? text('duelShade')({ p, n, up: -1 }).toVar() : null;
                const lit = s ? SUN_TAPS.slice(0, taps).map(([x, y]) => sunAt(s, x, y)).reduce((sum: Any, look: Any) => sum.add(look)).div(taps) : 1;
                return text(shade)({ p, n, eye: view.eye, own: mine, lit, ink: inks[ink], paper, t: time });
            },
            // The triangles of a mirrored view turn the other way around
            view === cameraView ? FrontSide : BackSide,
        );
    };
    const mirrored = (way: Any) => cubeTexture(mirror.texture, vec3(way.x.negate(), way.yz)).level(0).rgb;
    const coreLook = viewMaterial(
        'core',
        cameraView,
        uint(0),
        (p, mine) => {
            const n = text('duelCoreNormal')({ own: mine, t: time }).toVar();
            const lit = sunAt(text('duelShade')({ p, n, up: -1 }).toVar());
            // Four looks into the mirror a pixel, since a pixel at its rim sees half the room
            const r = p.sub(cameraView.eye.xyz).normalize().reflect(n).toVar();
            const [x, y] = [r.dFdx().mul(0.25).toVar(), r.dFdy().mul(0.25).toVar()];
            const seen = mirrored(r.add(x).add(y)).add(mirrored(r.add(x).sub(y))).add(mirrored(r.sub(x).add(y))).add(mirrored(r.sub(x).sub(y))).mul(0.25);
            return text('duelCore')({ p, n, eye: cameraView.eye, seen, lit, paper });
        },
        FrontSide,
    );
    /** One triangle over the whole picture. */
    const corner = vec2(vertexIndex.shiftLeft(1).bitAnd(2), vertexIndex.bitAnd(2));
    const onScreen = corner.mul(2).sub(1);
    const rows = mirroredView.matrix.transpose();
    const way = varying(rows.element(0).xyz.mul(onScreen.x).add(rows.element(1).xyz.mul(onScreen.y)).add(rows.element(3).xyz));
    const studio = material(vec4(onScreen, 1, 1), vec4(text('duelStudio')({ d: way.normalize(), paper }), 0), { depthWrite: false });
    const cast = (thing: Thing): NodeMaterial => {
        const at = placed(thing, uint(VIEWS * SHARD_ROOM));
        return material(vec4(text('duelSun')({ p: at.world }), 1), vec4(0), { side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 1 });
    };

    // --- Draws ----------------------------------------------------------------------------------------------------------
    const attributes = (mesh: DuelMesh) => ({ points: new BufferAttribute(mesh.points, 3), indices: new BufferAttribute(mesh.indices, 1) });
    const uploads = Object.fromEntries(Object.entries(shapes).map(([name, mesh]) => [name, attributes(mesh)])) as Record<keyof typeof shapes, ReturnType<typeof attributes>>;
    const geometry = (shape: keyof typeof shapes, amount: { instances: number } | { draw: number }): BufferGeometry => {
        const made = own(new InstancedBufferGeometry());
        made.setAttribute('position', uploads[shape].points);
        made.setIndex(uploads[shape].indices);
        if ('draw' in amount) made.setIndirect(buffers.draws, amount.draw * 20);
        else made.instanceCount = amount.instances;
        return made;
    };
    const once = { instances: 1 };
    const newScene = (...meshes: [BufferGeometry, NodeMaterial][]): Scene => {
        const scene = new Scene();
        scene.matrixWorldAutoUpdate = false;
        for (const [shape, look] of meshes) {
            const mesh = new Mesh(shape, look);
            mesh.frustumCulled = false;
            scene.add(mesh);
        }
        return scene;
    };
    const names = Object.keys(DUEL_MATERIALS) as DuelMaterialName[];
    const drawsOf = (view: number, looks: NodeMaterial[]): [BufferGeometry, NodeMaterial][] =>
        names.map((name, i) => {
            const thing = thingOf(name);
            const shape =
                thing === 'shard'
                    ? geometry(view === 0 ? 'shard' : 'shardFar', { draw: view * KINDS + Number(name.slice(-1)) })
                    : geometry(thing, thing === 'slab' ? { instances: SLAB_COUNT } : once);
            return [shape, looks[i]!];
        });
    const seen = newScene([geometry('core', once), coreLook], ...drawsOf(0, names.map((name) => lookOf(name, cameraView))));
    const mirroredLooks = names.map((name) => lookOf(name, mirroredView));
    const whole = own(new BufferGeometry());
    whole.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
    const mirrors = faces.map((_, face) => newScene(...drawsOf(face + 1, mirroredLooks), [whole, studio]));
    const sunny = newScene(
        [geometry('shardFar', { draw: SUN_DRAW }), cast('shard')],
        [geometry('slab', { instances: SLAB_COUNT }), cast('slab')],
        [geometry('core', once), cast('core')],
    );

    // --- Glow -----------------------------------------------------------------------------------------------------------
    const lens = (from: Texture, colour: (look: (x: number, y: number) => Any, uv: Any) => Any, more: Partial<NodeMaterial> = {}): QuadMesh => {
        const uv = varying(vec2(corner.x, corner.y.oneMinus()));
        const h = vec2(0.5).div(vec2(textureSize(texture(from), 0)));
        const look = (x: number, y: number) => texture(from, uv.add(h.mul(vec2(x, y)))).level(0);
        return new QuadMesh(material(vec4(onScreen, 0, 1), Fn(() => colour(look, uv))(), { depthTest: false, depthWrite: false, ...more }));
    };
    const adds = { blending: CustomBlending, blendSrc: OneFactor, blendDst: OneFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor } as const;
    const downs = levels.map((_, level) =>
        level === 0
            ? lens(picture.texture, (look) => text('duelPick')({ a: look(1, 1), b: look(-1, -1), c: look(1, -1), d: look(-1, 1) }))
            : lens(levels[level - 1]!.texture, (look) => text('duelDown')({ middle: look(0, 0), a: look(2, 2), b: look(-2, -2), c: look(2, -2), d: look(-2, 2) })),
    );
    const ups = levels.slice(1).map((from) =>
        lens(
            from.texture,
            (look) => {
                const near = look(1, 1).add(look(-1, -1)).add(look(1, -1)).add(look(-1, 1));
                const far = look(2, 0).add(look(-2, 0)).add(look(0, 2)).add(look(0, -2));
                return text('duelUp')({ near, far });
            },
            adds,
        ),
    );
    const finish = lens(picture.texture, (look, uv) => {
        const glow = texture(levels[0]!.texture, uv).level(0).rgb.mul(GLOW);
        return vec4(text('duelFinish')({ c: look(0, 0).rgb, glow, at: (TSL as Any).screenCoordinate.xy }), 1);
    });

    // --- Running --------------------------------------------------------------------------------------------------------
    const camera = new PerspectiveCamera(LENS_ANGLE, canvas.width / canvas.height, NEAR, FAR);
    /** The passes bring their own matrices. */
    const still = new OrthographicCamera();
    still.matrixWorldAutoUpdate = false;
    const target = new Vector3();
    const background = new Color();
    const setCount = (next: number) => {
        const pieces = Math.min(DUEL_MAX_COUNT, Math.max(1, Math.round(next)));
        counts.value.fromArray(kindCounts(pieces));
        move.count = pieces;
    };
    const setChamber = (lightMode: boolean) => {
        const look = DUEL_INKS[lightMode ? 'light' : 'dark'];
        paper.value.fromArray(look.paper);
        look.inks.forEach((ink, i) => inks[i]!.value.fromArray(ink));
        renderer.setClearColor(background.setRGB(...look.paper), 0);
    };
    setCount(count);
    setChamber(light);

    await renderer.computeAsync(move);
    const ready = async (scene: Scene | QuadMesh, to: RenderTarget | null, face = 0) => {
        // It prepares every pass for the canvas' depth, whatever it draws to; the canvas itself has none
        renderer.depth = to?.depthBuffer ?? false;
        renderer.setRenderTarget(to, face);
        await renderer.compileAsync(scene, still);
        if (!(scene instanceof Scene)) return;
        // Recorded once and played back from then on. `compileAsync` passes over what is in a bundle, so it goes in after
        const recorded = new BundleGroup();
        recorded.add(...scene.children);
        scene.add(recorded);
    };
    await Promise.all([
        ready(sunny, sun),
        ...mirrors.map((scene, face) => ready(scene, mirror, face)),
        ready(seen, picture),
        ...downs.map((lens, level) => ready(lens, levels[level]!)),
        ...ups.map((lens, level) => ready(lens, levels[level]!)),
        ready(finish, null),
    ]);

    const gpu = timed ? new GpuTimes() : undefined;
    const timer = timed ? new GPUTimer(renderer) : null;
    let times: Promise<readonly [string, number]>[] = [];
    /** Runs one pass, timed if asked for: each on its own, so that the waits between them count for nobody. */
    const run = (part: string, work: () => void) => {
        timer?.begin();
        work();
        if (timer) times.push(timer.end().then((took: { delta: number } | null) => [part, took?.delta ?? 0] as const));
    };
    const pass = (part: string, scene: Scene | QuadMesh, to: RenderTarget | null, face = 0) => {
        renderer.setRenderTarget(to, face);
        run(part, () => renderer.render(scene, still));
    };

    return {
        id: 'three-webgpu',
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
            cameraMatrix.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            cameraView.eye.value.set(...pose.eye, 1);
            frameGroup.needsUpdate = true;

            buffers.draws.needsUpdate = true;
            run('move', () => renderer.compute(move));
            pass('sun', sunny, sun);
            for (let face = 0; face < 6; face++) {
                mirroredView.matrix.value.copy(faces[face]!);
                mirroredView.number.value = face + 1;
                pass('mirror', mirrors[face]!, mirror, face);
            }
            pass('scene', seen, picture);
            for (let level = 0; level < levels.length; level++) pass('glow', downs[level]!, levels[level]!);
            renderer.autoClear = false;
            for (let level = levels.length - 2; level >= 0; level--) pass('glow', ups[level]!, levels[level]!);
            renderer.autoClear = true;
            pass('canvas', finish, null);
            if (gpu) {
                void Promise.all(times).then((all) => gpu.push(all));
                times = [];
            }
            return performance.now() - started;
        },
        destroy() {
            for (const thing of owned) thing.dispose();
            move.dispose();
            renderer.dispose();
        },
    };
}
