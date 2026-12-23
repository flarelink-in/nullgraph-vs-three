/**
 * The last 120 frames of one engine in the duel: how long the browser worked on each, how far apart they came, and a
 * line of the first under the engine's name. Nothing in here allocates while frames run.
 */

import { summarizeFrameTimes } from '../core/stats.ts';

const HISTORY = 120;
/** What the height of the line stands for: a little less than a third of a frame at 60 a second. */
const TOP_MS = 5;

export class EngineTrace {
    private readonly canvas: HTMLCanvasElement;
    private readonly ink: CanvasRenderingContext2D | null;
    private readonly work = new Float64Array(HISTORY);
    private readonly gaps = new Float64Array(HISTORY);
    private readonly scratch = new Float64Array(HISTORY);
    private head = 0;
    private count = 0;

    constructor(canvas: HTMLCanvasElement) {
        this.canvas = canvas;
        this.ink = canvas.getContext('2d');
    }

    /** Frames it knows, at most the 120 it keeps. */
    get frames(): number {
        return this.count;
    }

    push(workMs: number, gapMs: number): void {
        this.work[this.head] = workMs;
        this.gaps[this.head] = gapMs;
        this.head = (this.head + 1) % HISTORY;
        if (this.count < HISTORY) this.count++;
    }

    clear(): void {
        this.head = 0;
        this.count = 0;
    }

    /** Milliseconds of work for a frame: the middle one of all. */
    workMs(): number {
        return summarizeFrameTimes(this.work, this.count, this.scratch).medianMs;
    }

    /** Frames a second, on average. */
    fps(): number {
        const { meanMs } = summarizeFrameTimes(this.gaps, this.count, this.scratch);
        return meanMs > 0 ? 1000 / meanMs : 0;
    }

    draw(): void {
        const { canvas, ink } = this;
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(canvas.clientWidth * ratio);
        const h = Math.round(canvas.clientHeight * ratio);
        if (!ink || w === 0 || h === 0) return;
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
        ink.clearRect(0, 0, w, h);
        if (this.count < 2) return;
        const line = 2 * ratio;
        ink.lineWidth = line;
        ink.lineJoin = 'round';
        ink.strokeStyle = getComputedStyle(canvas).color;
        ink.beginPath();
        for (let i = 0; i < this.count; i++) {
            const ms = this.work[(this.head - this.count + i + HISTORY) % HISTORY]!;
            const y = h - line / 2 - Math.min(1, ms / TOP_MS) * (h - line);
            if (i === 0) ink.moveTo(0, y);
            else ink.lineTo((i / (HISTORY - 1)) * w, y);
        }
        ink.stroke();
    }
}
