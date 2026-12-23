/**
 * What a run of frame times comes to: mean, middle, the slow ones. Allocates nothing, so it may be asked while frames run.
 * No page and no graphics card in here, so that it runs under Node.
 */

export interface FrameSummary {
    count: number;
    meanMs: number;
    medianMs: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    /** Number of frames exceeding the target budget (e.g. 16.667 ms for 60 Hz). */
    spikesOverBudget: number;
}

function percentileSorted(sorted: Float64Array, count: number, p: number): number {
    if (count === 0) return 0;
    if (count === 1) return sorted[0] ?? 0;
    const rank = Math.min(count - 1, Math.max(0, Math.ceil(p * count) - 1));
    return sorted[rank] ?? 0;
}

/**
 * Summarize `count` frame-time samples from `samples` using caller-owned `scratch` (no allocation,
 * input buffer untouched). Non-finite values are skipped cleanly.
 */
export function summarizeFrameTimes(
    samples: ArrayLike<number>,
    count: number,
    scratch: Float64Array,
    budgetMs = 16.6667,
): FrameSummary {
    const limit = Math.min(count, samples.length, scratch.length);
    let valid = 0;
    let sum = 0;
    let spikes = 0;

    for (let i = 0; i < limit; i++) {
        const value = samples[i];
        if (value !== undefined && Number.isFinite(value) && value >= 0) {
            scratch[valid] = value;
            valid++;
            sum += value;
            if (value > budgetMs) spikes++;
        }
    }

    if (valid === 0) {
        return { count: 0, meanMs: 0, medianMs: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, spikesOverBudget: 0 };
    }

    const view = scratch.subarray(0, valid);
    view.sort();

    const mid = Math.floor(valid / 2);
    const medianMs =
        valid % 2 === 1
            ? (view[mid] ?? 0)
            : (((view[mid - 1] ?? 0) + (view[mid] ?? 0)) * 0.5);

    return {
        count: valid,
        meanMs: sum / valid,
        medianMs,
        p95Ms: percentileSorted(view, valid, 0.95),
        p99Ms: percentileSorted(view, valid, 0.99),
        maxMs: view[valid - 1] ?? 0,
        spikesOverBudget: spikes,
    };
}
