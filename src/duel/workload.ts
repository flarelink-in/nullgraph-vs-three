/**
 * What the benchmark's scene is made of, the same for all three renderers: where each
 * shard and slab starts, the meshes, and the views the scene is drawn from in a frame. How they move and look is in
 * duelLook.ts. No page and no graphics card in here, so that it runs under Node.
 */

import { mulberry32 } from '../core/random.ts';

export const DUEL_MIN_COUNT = 5_000;
export const DUEL_MAX_COUNT = 150_000;
export const DUEL_DEFAULT_COUNT = 60_000;

/** The camera's angle from top to bottom in degrees, and the nearest and farthest it sees, for a depth of 16 bits. */
export const LENS_ANGLE = 44;
export const NEAR = 1;
export const FAR = 60;

/** Samples per pixel of the picture. */
export const SAMPLES = 4;
/** Side of the sun's shadow map, and of each of the six pictures the core mirrors. */
export const SUN_MAP = 1536;
export const FACE = 256;
/** The core mirrors one shard in four, at twice its size: all of them would be a grey noise in pictures that small. */
export const MIRRORED_EVERY = 4;
export const MIRRORED_SIZE = 2;
/** The glow is spread over pictures of a half, a quarter, … of the size. */
export const GLOW_LEVELS = 5;
/** How strong it is laid over the picture. */
export const GLOW = 1.15;

// --- Shards ---------------------------------------------------------------------------------------------------------------

/**
 * Four kinds of shards, each with a material of its own: the outer, middle and inner stream, and the sparks, which fly
 * along all three. Their shares of any number of pieces, in hundredths.
 */
export const KIND_SHARE = [43, 34, 20, 3] as const;
export const KINDS = KIND_SHARE.length;

type Four = [number, number, number, number];

/** Of `count` pieces, how many are of each kind. */
export const kindCounts = (count: number): Four => {
    const [, middle, inner, sparks] = KIND_SHARE.map((share) => Math.floor((count * share) / 100)) as Four;
    return [count - middle - inner - sparks, middle, inner, sparks];
};
/** Shards in a row of the textures WebGL keeps them in. */
export const ROW = 512;
/** Room for each kind at the highest count, in whole rows. A storage buffer may be bound from there on as well. */
export const KIND_ROOM = kindCounts(DUEL_MAX_COUNT).map((most) => Math.ceil(most / ROW) * ROW) as Four;
/** Where each kind starts in the shared lists, and how long these are. */
export const KIND_START = KIND_ROOM.map((_, kind) => KIND_ROOM.slice(0, kind).reduce((sum, room) => sum + room, 0)) as Four;
export const SHARD_ROOM = KIND_ROOM.reduce((sum, room) => sum + room, 0);

/** Eight numbers a shard: angle, speed, distance from the rail, strand | spin, size, roll, rail. */
export const SEED_FLOATS = 8;

/** Strands of the three streams, how far they run from their rail, and how thick they are. */
const STRANDS = [5, 4, 3] as const;
const STRAND_AWAY = [0.47, 0.42, 0.31] as const;
const STRAND_THICK = [0.12, 0.1, 0.08] as const;

/** Around 0, from -1 to 1, most of it near the middle. */
const bell = (random: () => number): number => (random() + random() + random()) / 1.5 - 1;

function writeSeeds(out: Float32Array, kind: number, from: number, to: number, random: () => number): void {
    for (let i = from; i < to; i++) {
        const at = (KIND_START[kind]! + i) * SEED_FLOATS;
        const spark = kind === 3;
        const rail = spark ? Math.floor(random() * 3) : kind;
        // Most shards keep to their strand, some stray, and a spark goes where it likes
        const stray = spark || random() < 0.2;
        const strand = (Math.floor(random() * STRANDS[rail]!) / STRANDS[rail]!) * Math.PI * 2;
        const away = STRAND_AWAY[rail]!;
        out[at] = random() * Math.PI * 2;
        out[at + 1] = spark ? 1.7 + random() * 1.6 : 0.86 + random() * 0.28;
        out[at + 2] = stray ? away * (0.35 + random() * (spark ? 1.9 : 1.15)) : away + bell(random) * STRAND_THICK[rail]!;
        out[at + 3] = stray ? random() * Math.PI * 2 : strand + bell(random) * 0.42;
        out[at + 4] = (random() < 0.5 ? -1 : 1) * (0.8 + random() * 2.2);
        out[at + 5] = spark ? 0.3 + random() * 0.35 : 0.62 + Math.pow(random(), 1.4) * 0.66;
        out[at + 6] = random();
        out[at + 7] = rail;
    }
}

/** As many shards as are built in one go, about 3 ms of work. */
const SLICE = 8000;
let shared: Promise<Float32Array> | null = null;

/** Every shard the benchmark can show, the same for all engines. Built once, in slices, so that the page goes on scrolling. */
export function duelSeeds(): Promise<Float32Array> {
    shared ??= (async () => {
        const out = new Float32Array(SHARD_ROOM * SEED_FLOATS);
        const random = mulberry32(2026);
        for (let kind = 0; kind < KINDS; kind++) {
            for (let i = 0; i < KIND_ROOM[kind]!; i += SLICE) {
                writeSeeds(out, kind, i, Math.min(KIND_ROOM[kind]!, i + SLICE), random);
                await new Promise((next) => setTimeout(next));
            }
        }
        return out;
    })();
    return shared;
}

// --- Slabs ----------------------------------------------------------------------------------------------------------------

/** 100 around the core, 180 around everything. */
export const SLAB_COUNT = 280;
const SLABS_INSIDE = 100;

/** Eight numbers a slab: angle, distance from the middle, height, wave | half its size along, up and across, speed. */
export function duelSlabs(): Float32Array {
    const random = mulberry32(9001);
    const out = new Float32Array(SLAB_COUNT * 8);
    for (let i = 0; i < SLAB_COUNT; i++) {
        const inside = i < SLABS_INSIDE;
        const share = inside ? i / SLABS_INSIDE : (i - SLABS_INSIDE) / (SLAB_COUNT - SLABS_INSIDE);
        const turn = share * Math.PI * 2;
        out.set(
            inside
                ? [turn, 2.0, 0, turn * 2, 0.1, 0.3 + 0.12 * Math.sin(turn * 5), 0.022, 0.16]
                : [turn, 7.35, -1.9, turn * 2, 0.3, 0.72 + 0.4 * Math.sin(turn * 4) + random() * 0.08, 0.036, -0.045],
            i * 8,
        );
    }
    return out;
}

// --- Meshes ---------------------------------------------------------------------------------------------------------------

/** Three numbers a point; the triangles run against the clock, seen from outside. */
export interface Mesh {
    points: Float32Array;
    indices: Uint16Array;
}

type V3 = readonly [number, number, number];

/** Turns every triangle so that it looks away from `inside(corner)`. `place` says where a point really is. */
function facingOut(points: readonly V3[], triangles: readonly V3[], place: (p: V3) => V3, inside: (p: V3) => V3): Mesh {
    const indices = new Uint16Array(triangles.length * 3);
    triangles.forEach(([a, b, c], i) => {
        const [p, q, r] = [place(points[a]!), place(points[b]!), place(points[c]!)];
        const u: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        const v: V3 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
        const normal: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const middle = inside(points[a]!);
        const out = normal.reduce((sum, n, k) => sum + n * ((p[k]! + q[k]! + r[k]!) / 3 - middle[k]!), 0);
        indices.set(out >= 0 ? [a, b, c] : [a, c, b], i * 3);
    });
    return { points: new Float32Array(points.flat()), indices };
}
const same = (p: V3): V3 => p;
const origin = (): V3 => [0, 0, 0];

/** A shard, its tip along y: a blade of 16 facets from 10 points. `near` false gives eight facets, for shadows and mirrors. */
export function shardMesh(near = true): Mesh {
    const sides = 4;
    const tip = 0.15;
    const rings: readonly [y: number, r: number][] = near ? [[0.046, 0.03], [-0.058, 0.021]] : [[0.022, 0.029]];
    const points: V3[] = [[0, tip, 0], [0, -tip, 0]];
    for (const [y, r] of rings) {
        for (let i = 0; i < sides; i++) {
            const a = (i / sides) * Math.PI * 2;
            // Flat, like a scale: it shows a broad side and an edge as it rolls
            points.push([Math.cos(a) * r * 1.35, y, Math.sin(a) * r * 0.75]);
        }
    }
    const triangles: V3[] = [];
    const last = 2 + sides * (rings.length - 1);
    for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        triangles.push([0, 2 + i, 2 + j], [1, last + i, last + j]);
        if (near) triangles.push([2 + i, 2 + j, last + j], [2 + i, last + j, last + i]);
    }
    return facingOut(points, triangles, same, origin);
}

/** A slab with bevelled edges: 44 triangles from 24 points, each 2 along the side it lies on, as `duelSlab` reads them. */
export function slabMesh(): Mesh {
    const signs = [-1, 1] as const;
    const points: V3[] = [];
    for (const x of signs) for (const y of signs) for (const z of signs) points.push([2 * x, y, z], [x, 2 * y, z], [x, y, 2 * z]);
    /** The point of the corner in that direction that lies on the side along `axis`. */
    const point = (corner: readonly number[], axis: number): number =>
        ((corner[0]! > 0 ? 4 : 0) + (corner[1]! > 0 ? 2 : 0) + (corner[2]! > 0 ? 1 : 0)) * 3 + axis;
    const triangles: V3[] = [];
    const quad = (a: number, b: number, c: number, d: number) => triangles.push([a, b, c], [a, c, d]);
    for (let k = 0; k < 3; k++) {
        const [i, j] = [(k + 1) % 3, (k + 2) % 3];
        const corner = (a: number, b: number, c: number): number[] => {
            const s = [0, 0, 0];
            [s[k], s[i], s[j]] = [a, b, c];
            return s;
        };
        // The two sides that look along this axis, and the four bevels that run along it
        for (const a of signs) quad(point(corner(a, -1, -1), k), point(corner(a, 1, -1), k), point(corner(a, 1, 1), k), point(corner(a, -1, 1), k));
        for (const b of signs) for (const c of signs) {
            quad(point(corner(-1, b, c), i), point(corner(1, b, c), i), point(corner(1, b, c), j), point(corner(-1, b, c), j));
        }
    }
    for (let i = 0; i < points.length; i += 3) triangles.push([i, i + 1, i + 2]);
    return facingOut(points, triangles, (p) => p.map((n) => (Math.abs(n) > 1.5 ? n / 2 : n * 0.8)) as unknown as V3, origin);
}

/** The three rails, as points around each: along it, around its bar, and which one. `duelRailPoint` bends them. */
export function railMesh(along = 176, around = 8): Mesh {
    const points: V3[] = [];
    const triangles: V3[] = [];
    for (let k = 0; k < 3; k++) {
        for (let i = 0; i <= along; i++) for (let j = 0; j <= around; j++) points.push([i / along, j / around, k]);
        const start = k * (along + 1) * (around + 1);
        for (let i = 0; i < along; i++) {
            for (let j = 0; j < around; j++) {
                const a = start + i * (around + 1) + j;
                const b = a + around + 1;
                triangles.push([a, b, b + 1], [a, b + 1, a + 1]);
            }
        }
    }
    const bent = ([u, v]: V3, bar: number): V3 => {
        const [a, c] = [u * Math.PI * 2, v * Math.PI * 2];
        const ring = 4 + bar * Math.cos(c);
        return [Math.cos(a) * ring, bar * Math.sin(c), Math.sin(a) * ring];
    };
    // Measured from the middle of the bar, half a step along, where the triangle's own middle lies
    return facingOut(points, triangles, (p) => bent(p, 1), (p) => bent([p[0] + 0.5 / along, p[1], p[2]], 0));
}

/** Directions from the middle of the core. */
export function coreMesh(around = 96, up = 48): Mesh {
    const points: V3[] = [];
    const triangles: V3[] = [];
    for (let i = 0; i <= up; i++) {
        const polar = (i / up) * Math.PI;
        for (let j = 0; j <= around; j++) {
            const a = (j / around) * Math.PI * 2;
            points.push([Math.sin(polar) * Math.cos(a), Math.cos(polar), Math.sin(polar) * Math.sin(a)]);
        }
    }
    for (let i = 0; i < up; i++) {
        for (let j = 0; j < around; j++) {
            const a = i * (around + 1) + j;
            const b = a + around + 1;
            // At the poles a whole row of points falls together
            if (i > 0) triangles.push([a, b, a + 1]);
            if (i < up - 1) triangles.push([a + 1, b, b + 1]);
        }
    }
    return facingOut(points, triangles, same, origin);
}

/** The floor, far beyond where the air has taken it. */
export const floorMesh = (y: number, reach = 60): Mesh => ({
    points: new Float32Array([-reach, y, -reach, -reach, y, reach, reach, y, reach, reach, y, -reach]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
});

// --- Views ----------------------------------------------------------------------------------------------------------------

/** From the core along +x, -x, +y, -y, +z and -z: to the right of the picture, up, and into it, as a cube map wants it. */
const FACES: readonly (readonly [right: V3, up: V3, into: V3])[] = [
    [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
    [[0, 0, 1], [0, 1, 0], [-1, 0, 0]],
    [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
    [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
];

/**
 * The matrix of each of the six views, by columns. WebGPU fills a picture from the top and counts depth from 0 to 1,
 * WebGL from the bottom and from -1 to 1. The core lies in the middle of the world, so they never change.
 */
export function faceMatrices(webgl = false, near = 0.3, far = 40): Float32Array[] {
    const deep = far - near;
    const [stretch, shift] = webgl ? [(far + near) / deep, (-2 * far * near) / deep] : [far / deep, (-far * near) / deep];
    const flip = webgl ? -1 : 1;
    return FACES.map(([right, up, into]) => {
        const column = (k: 0 | 1 | 2) => [right[k], flip * up[k], stretch * into[k], into[k]];
        return new Float32Array([...column(0), ...column(1), ...column(2), 0, 0, shift, 0]);
    });
}

/** Width and height of the picture's glow at each of its levels. */
export const glowSizes = (width: number, height: number): [number, number][] =>
    Array.from({ length: GLOW_LEVELS }, (_, level) => [Math.max(1, width >> (level + 1)), Math.max(1, height >> (level + 1))]);
