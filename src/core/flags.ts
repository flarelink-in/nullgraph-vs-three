/**
 * Deterministic URL flag parser for testing, dual-chamber pinning, and benchmark presets
 *.
 * Pure TypeScript: imports no DOM and no GPU types.
 */

import type { ChamberMode } from './chamber.ts';

export type BenchmarkEngine = 'nullgraph' | 'three-webgpu' | 'three-webgl';
export type HeroEngineOverride = 'nullgraph' | 'three';

export interface SiteFlags {
    /** Force plain mode without loading any WebGPU/WebGL stage chunk (`?nogpu`). */
    nogpu: boolean;
    /** Start paused / calm motion (`?calm`). */
    calm: boolean;
    /** Optional initial chamber override from URL (`?chamber=dark|light`). */
    chamber: ChamberMode | null;
    /** Optional fixed clock seconds for deterministic GPU screenshots (`?t=`). */
    clock: number | null;
    /** Optional device pixel ratio cap (`?dpr=`). */
    dpr: number | null;
    /** The benchmark starts with this many pieces (`?entities=5000..150000`). */
    entities: number | null;
    /** Optional benchmark engine preset (`?renderer=nullgraph|three-webgpu|three-webgl`). */
    renderer: BenchmarkEngine | null;
    /** Optional hero renderer override (`?hero=nullgraph|three`, forces Three.js fallback test). */
    hero: HeroEngineOverride | null;
    /** The work ring starts with this card in front (`?work=1..7`). */
    work: number | null;
    /** The benchmark times the graphics card as well (`?timed`), which costs its engines work of their own. */
    timed: boolean;
}

/** `DUEL_MIN_COUNT` and `DUEL_MAX_COUNT`, which the page's first script does not load for this. */
const MIN_ENTITIES = 5_000;
const MAX_ENTITIES = 150_000;

function parseEngine(value: string | null): BenchmarkEngine | null {
    if (value === 'nullgraph' || value === 'three-webgpu' || value === 'three-webgl') {
        return value;
    }
    return null;
}

function parseFinite(value: string | null, min: number, max: number): number | null {
    if (value === null || value.trim() === '') return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return null;
    return Math.min(max, Math.max(min, parsed));
}

function parseEntities(value: string | null): number | null {
    const num = parseFinite(value, MIN_ENTITIES, MAX_ENTITIES);
    return num === null ? null : Math.round(num);
}

function parseHero(value: string | null): HeroEngineOverride | null {
    if (value === 'nullgraph' || value === 'three') return value;
    return null;
}

function parseWork(value: string | null): number | null {
    const num = parseFinite(value, 1, 7);
    return num === null ? null : Math.round(num);
}

const parseSwitch = (params: URLSearchParams, name: string): boolean =>
    params.has(name) && params.get(name) !== '0' && params.get(name) !== 'false';

/** Parse a URL query string (with or without leading `?`) into validated flags. */
export function parseFlags(search: string): SiteFlags {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const rawChamber = params.get('chamber');

    return {
        nogpu: parseSwitch(params, 'nogpu'),
        calm: parseSwitch(params, 'calm'),
        chamber: rawChamber === 'dark' || rawChamber === 'light' ? rawChamber : null,
        clock: parseFinite(params.get('t'), 0, 10_000),
        dpr: parseFinite(params.get('dpr'), 0.5, 2.5),
        entities: parseEntities(params.get('entities')),
        renderer: parseEngine(params.get('renderer')),
        hero: parseHero(params.get('hero')),
        work: parseWork(params.get('work')),
        timed: parseSwitch(params, 'timed'),
    };
}
