import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mat4, vec4 } from 'gl-matrix';
import {
    coreMesh,
    DUEL_MAX_COUNT,
    DUEL_MIN_COUNT,
    duelSeeds,
    duelSlabs,
    faceMatrices,
    glowSizes,
    KIND_ROOM,
    KIND_START,
    kindCounts,
    KINDS,
    ROW,
    SEED_FLOATS,
    SHARD_ROOM,
    shardMesh,
    SLAB_COUNT,
    slabMesh,
    type Mesh,
} from '../../src/duel/workload.ts';
import { DUEL_MATERIALS, DUEL_WGSL, duelFunctions, duelText, type DuelFunction } from '../../src/duel/duelLook.ts';
import { toGlsl } from '../../src/duel/glsl.ts';

const names = (Object.keys(DUEL_WGSL) as (keyof typeof DUEL_WGSL)[]).filter((name): name is DuelFunction => name !== 'numbers');

describe('What the benchmark draws is the same for every engine', () => {
    it('splits any number of pieces into the four kinds, each within its room', () => {
        for (let count = DUEL_MIN_COUNT; count <= DUEL_MAX_COUNT; count += 977) {
            const kinds = kindCounts(count);
            assert.equal(kinds.reduce((sum, n) => sum + n, 0), count);
            kinds.forEach((n, kind) => assert.ok(n > 0 && n <= KIND_ROOM[kind]!, `${n} of kind ${kind} at ${count}`));
        }
        // The rooms lie one after the other, in whole rows of WebGL's textures, where a storage buffer may be bound as well
        KIND_START.forEach((start, kind) => {
            assert.equal(start, kind === 0 ? 0 : KIND_START[kind - 1]! + KIND_ROOM[kind - 1]!);
            assert.equal(start % ROW, 0);
            assert.equal((start * 4) % 256, 0);
        });
        assert.equal(SHARD_ROOM, KIND_START[KINDS - 1]! + KIND_ROOM[KINDS - 1]!);
    });

    it('builds the shards once, and gives every engine the same', async () => {
        const seeds = await duelSeeds();
        assert.equal(seeds, await duelSeeds(), 'built twice');
        assert.equal(seeds.length, SHARD_ROOM * SEED_FLOATS);
        assert.ok(seeds.every(Number.isFinite));
        for (let kind = 0; kind < KINDS; kind++) {
            for (let i = 0; i < KIND_ROOM[kind]!; i += 311) {
                const rail = seeds[(KIND_START[kind]! + i) * SEED_FLOATS + 7]!;
                assert.ok(kind === 3 ? [0, 1, 2].includes(rail) : rail === kind, `a shard of kind ${kind} on rail ${rail}`);
            }
        }
        const slabs = duelSlabs();
        assert.equal(slabs.length, SLAB_COUNT * 8);
        assert.ok(slabs.every(Number.isFinite));
    });

    it('turns every triangle of the closed meshes outward, or an engine would not draw it', () => {
        const volume = ({ points, indices }: Mesh, place = (n: number) => n): number => {
            const corner = (i: number) => [0, 1, 2].map((k) => place(points[indices[i]! * 3 + k]!)) as [number, number, number];
            let sum = 0;
            for (let i = 0; i < indices.length; i += 3) {
                const [a, b, c] = [corner(i), corner(i + 1), corner(i + 2)];
                const part = a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
                assert.ok(part >= -1e-9, `triangle ${i / 3} looks inward`);
                sum += part / 6;
            }
            return sum;
        };
        assert.equal(shardMesh().indices.length, 16 * 3);
        assert.equal(shardMesh(false).indices.length, 8 * 3);
        assert.ok(volume(shardMesh()) > volume(shardMesh(false)) * 0.5);
        assert.ok(Math.abs(volume(coreMesh()) - (4 / 3) * Math.PI) < 0.02, 'the core is a ball');
        // A slab's points are written 2 along the side they lie on; its bevel takes a little of the cube
        const slab = volume(slabMesh(), (n) => (Math.abs(n) > 1.5 ? n / 2 : n * 0.9));
        assert.ok(slab > 7 && slab < 8, `slab ${slab}`);
    });

    it('looks from the core in six directions, as a cube map wants them', () => {
        const ways = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
        for (const webgl of [false, true]) {
            faceMatrices(webgl, 0.3, 40).forEach((matrix, face) => {
                const at = (depth: number) => {
                    const [x, y, z] = ways[face]!;
                    const p = vec4.transformMat4(vec4.create(), [x * depth, y * depth, z * depth, 1], matrix as unknown as mat4);
                    return [p[0] / p[3], p[1] / p[3], p[2] / p[3], p[3]];
                };
                const [near, far] = [at(0.3), at(40)];
                assert.ok(Math.abs(near[0]!) < 1e-6 && Math.abs(near[1]!) < 1e-6 && near[3]! > 0);
                assert.ok(Math.abs(near[2]! - (webgl ? -1 : 0)) < 1e-4 && Math.abs(far[2]! - 1) < 1e-4, `depth ${near[2]} to ${far[2]}`);
            });
        }
    });

    it('halves the glow from level to level, down to one pixel', () => {
        assert.deepEqual(glowSizes(1440, 900), [[720, 450], [360, 225], [180, 112], [90, 56], [45, 28]]);
        assert.ok(glowSizes(20, 3).every(([w, h]) => w >= 1 && h >= 1));
    });
});

describe('One text of shaders for three engines', () => {
    it('gives a shader the functions it calls, those they call, each once and in order', () => {
        for (const { shade } of Object.values(DUEL_MATERIALS)) {
            const used = duelFunctions(`${shade}(p, n)`);
            assert.ok(used.includes(shade));
            used.forEach((name, i) => {
                for (const other of duelFunctions(DUEL_WGSL[name])) {
                    assert.ok(used.indexOf(other) <= i && used.includes(other), `${name} calls ${other}, which comes after it`);
                }
            });
            assert.equal(duelText(`${shade}(p, n)`).match(new RegExp(`\\bfn ${shade}\\b`, 'g'))?.length, 1);
        }
        assert.deepEqual(duelFunctions('return vec4f(1.0);'), []);
    });

    it('turns all of it into GLSL and leaves no WGSL behind', () => {
        for (const name of names) {
            const glsl = toGlsl(DUEL_WGSL[name]);
            assert.doesNotMatch(glsl, /\bfn\b|\blet\b|\bvar\b|->|\bvec[234]f\b|\bmat3x3f\b|\bf32\b|\bi32\b|\bdpd[xy]\b|\batan2\b|\bselect\b/, name);
            assert.match(glsl, new RegExp(`^\\s*(float|int|vec[234]|mat3) ${name}\\(`), name);
        }
        assert.doesNotMatch(toGlsl(DUEL_WGSL.numbers), /:/);
    });

    it('writes the same function in the other language', () => {
        assert.equal(
            toGlsl('fn duelTry(p: vec3f, k: f32) -> vec4f {\n    let a: f32 = atan2(p.z, p.x);\n    var q: vec3f = dpdx(p) * k;\n    return vec4f(q, a);\n}'),
            'vec4 duelTry(vec3 p, float k) {\n    float a = atan(p.z, p.x);\n    vec3 q = dFdx(p) * k;\n    return vec4(q, a);\n}',
        );
        assert.equal(toGlsl('const KEY: vec3f = vec3f(0.5, 0.5, 0.5);'), 'const vec3 KEY = vec3(0.5, 0.5, 0.5);');
        assert.throws(() => toGlsl('fn duelTry(p: vec3h) -> f32 {'), /vec3h/);
    });
});
