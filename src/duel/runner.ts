/** What the benchmark asks of an engine, whichever it is. */

import type { OrbitCameraPose } from '../core/orbitCamera.ts';
import type { BenchmarkEngine } from '../core/flags.ts';

export interface DuelEngineRunner {
    readonly id: BenchmarkEngine;
    setCount(count: number): void;
    setChamber(light: boolean): void;
    resize(width: number, height: number): void;
    /** Draws the scene as it is at `simTime`. Gives back how long the browser worked on it, in milliseconds. */
    renderFrame(simTime: number, pose: OrbitCameraPose): number;
    /** The graphics card's milliseconds for each part of a frame, if the engine was made with `timed`. */
    readonly gpu?: GpuTimes;
    destroy(): void;
}

export interface DuelSetup {
    canvas: HTMLCanvasElement;
    count: number;
    light: boolean;
    /** Also times the graphics card. It costs the engines work of their own, so the page leaves it off. */
    timed: boolean;
}

/** Smoothed times of the parts of a frame. */
export class GpuTimes {
    readonly parts: Record<string, number> = {};
    private readonly sums = new Map<string, number>();

    /** One frame: pairs of a part and milliseconds, more than one for a part of several passes. */
    push(frame: Iterable<readonly [part: string, ms: number]>): void {
        this.sums.clear();
        for (const [part, ms] of frame) this.sums.set(part, (this.sums.get(part) ?? 0) + ms);
        for (const [part, ms] of this.sums) this.parts[part] = this.parts[part] === undefined ? ms : this.parts[part] * 0.9 + ms * 0.1;
    }

    /** The whole frame, or null before the first is known. */
    get whole(): number | null {
        const all = Object.values(this.parts);
        return all.length ? all.reduce((sum, ms) => sum + ms, 0) : null;
    }
}
