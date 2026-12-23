/**
 * The order in which a face made of square tiles comes apart: from the point where it is
 * touched outwards, each tile in its own time. No DOM.
 */

import { clamp01, smooth } from './ring.ts';

/** Share of the whole that one tile takes to leave. */
const LIFE = 0.52;
/** How far the wave is off a clean circle: a tile's own delay against that of its distance. */
const LOOSE = 0.26;

/**
 * How far one tile has gone at `t` (0: the face is whole, 1: every tile has left). `distance` is its way from the point
 * touched, 1 for the farthest tile, and `chance` a number of its own, both 0 to 1.
 */
export function tileGone(t: number, distance: number, chance: number): number {
    const start = (1 - LIFE) * (distance * (1 - LOOSE) + chance * LOOSE);
    return clamp01((t - start) / LIFE);
}

export interface TilePose {
    scale: number;
    /** Radians. */
    turn: number;
    /** Way from its place in tiles: along the line from the point touched, and up. */
    away: number;
    up: number;
}

/** A tile that has gone `gone` of its way: it comes loose, lifts off, turns and shrinks to nothing. */
export function tilePose(gone: number, chance: number, pose: TilePose): TilePose {
    pose.scale = 1 - smooth(gone);
    pose.turn = (chance - 0.5) * 2.4 * gone * gone;
    pose.away = 0.85 * gone * gone;
    pose.up = (0.25 + 0.5 * chance) * gone;
    return pose;
}
