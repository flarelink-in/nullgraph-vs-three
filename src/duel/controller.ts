/**
 * Runs the live benchmark: one scene, three renderers,
 * one of them at a time, so that they never share the graphics card.
 *
 * - Scrolling through the stage loads the scene, from 5,000 pieces to 60,000. Once a visitor touches the slider or picks
 *   an engine, the number is theirs.
 * - Every engine keeps its last result beside its name, as long as the number of pieces stays the same.
 * - When the engine changes, the picture of the old one stands still until the new one draws, and then comes apart in
 *   squares over it. Nothing is measured while that runs, nor while the stage is mostly off the screen.
 * - It can be paused. Where nothing may move unasked it starts that way, drawn once, and waits for "Run". Turning the
 *   view then draws just the frames that takes.
 */

import { CHAMBER_EVENT, type ChamberEventDetail, type ChamberMode } from '../core/chamber.ts';
import type { BenchmarkEngine } from '../core/flags.ts';
import { OrbitCameraController, type OrbitCameraPose } from '../core/orbitCamera.ts';
import { clamp01, smooth } from '../core/ring.ts';
import { DUEL_EVENT, type DuelEventDetail } from '../core/turns.ts';
import { attachOrbitRig } from '../stage/orbitRig.ts';
import { cutInto, drawTiles, type TileCut } from '../ui/tileCanvas.ts';
import { EngineTrace } from './engineTrace.ts';
import { createNullGraphDuel } from './nullgraphDuel.ts';
import type { DuelEngineRunner } from './runner.ts';
import { DUEL_DEFAULT_COUNT, DUEL_MAX_COUNT, DUEL_MIN_COUNT, duelSeeds } from './workload.ts';

/** The same number of pixels for every engine, and at most this many: a large screen must not turn it into a test of the card alone. */
const MAX_PIXELS = 1_800_000;
/** Share of the stage that has to be on screen for the scene to run. */
const RUN_FROM = 0.35;
/** Seconds the old picture takes to come apart, and the side of its squares in CSS pixels. */
const VEIL_S = 1.15;
const VEIL_TILE = 72;
/** Frames an engine draws before its first one counts, and frames after which its result is worth keeping. */
const WARM_UP = 6;
const STEADY = 45;
/** Milliseconds between two updates of the numbers on screen. */
const READOUT_MS = 160;
/** Milliseconds until a view that was turned stands still again. */
const LOOK_MS = 900;

export interface DuelSnapshot {
    engine: BenchmarkEngine;
    count: number;
    /** False while the scroll sets the count. */
    ownCount: boolean;
    running: boolean;
    switching: boolean;
    initMs: number;
    framesDrawn: number;
    framesMeasured: number;
    workMs: number;
    fps: number;
    /** The graphics card's time for a frame and for its parts, where it is timed. */
    gpuMs: number | null;
    gpuParts: Record<string, number>;
    orbit: OrbitCameraPose;
}

export interface DuelHandle {
    selectEngine(engine: BenchmarkEngine): Promise<void>;
    setCount(count: number): void;
    orbitBy(deltaAzimuth: number, deltaPolar: number, deltaZoom?: number): void;
    resetCamera(): void;
    getSnapshot(): DuelSnapshot;
    /** Draws the scene as it is at `time` seconds from the first camera, and gives back the picture in `width` columns. */
    picture(time: number, width: number): ImageData | null;
    destroy(): void;
}

declare global {
    interface Window {
        __flarelinkDuel?: DuelHandle;
    }
}

interface EngineView {
    id: BenchmarkEngine;
    button: HTMLButtonElement;
    name: string;
    fps: HTMLElement;
    ms: HTMLElement;
    trace: EngineTrace;
}

/**
 * Where the camera starts, for a stage this much wider than high: aimed below the middle of the rings, which then stand
 * above the results, and farther back on an upright screen, where they still run over the sides.
 */
const home = (aspect: number) => ({
    target: [0, -1.05, 0] as [number, number, number],
    distance: 14.8 * Math.max(1, 1.7 - aspect * 0.55),
    azimuth: 0.48,
    polar: 1.04,
    minDistance: 6,
    maxDistance: 30,
});

export async function mountFrameDuel(opts: {
    initialEngine: BenchmarkEngine;
    initialCount?: number;
    initialChamber: ChamberMode;
    /** No moving count, no squares, and nothing runs before it is asked to. */
    calm: boolean;
    /** Also times the graphics card, which costs every engine work of its own. */
    timed: boolean;
}): Promise<DuelHandle | null> {
    const run = document.getElementById('duel-card');
    const stage = document.getElementById('duel-stage');
    const canvasHost = document.getElementById('duel-canvas-host');
    const viewport = document.getElementById('duel-viewport-wrap');
    const slider = document.getElementById('duel-slider') as HTMLInputElement | null;
    const countText = document.getElementById('duel-count-value');
    const status = document.getElementById('duel-status');
    const pauseButton = document.getElementById('duel-pause');
    if (!run || !stage || !canvasHost || !viewport || !slider || !countText || !status || !pauseButton) return null;
    const calm = opts.calm || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const views = [...document.querySelectorAll<HTMLButtonElement>('[data-duel-engine]')].map(
        (button): EngineView => ({
            id: button.dataset.duelEngine as BenchmarkEngine,
            button,
            name: button.querySelector('.duel-name')!.textContent!,
            fps: button.querySelector<HTMLElement>('.duel-fps')!,
            ms: button.querySelector<HTMLElement>('.duel-ms')!,
            trace: new EngineTrace(button.querySelector<HTMLCanvasElement>('.duel-trace')!),
        }),
    );
    const viewOf = (id: BenchmarkEngine): EngineView => views.find((view) => view.id === id)!;

    const aspect = () => canvasHost.clientWidth / Math.max(1, canvasHost.clientHeight);
    const orbit = new OrbitCameraController({ ...home(aspect()), autoOrbitSpeed: 0.14, swaySeconds: 24, damping: 9.5, idleResumeSeconds: 3.5 });
    const orbitRig = attachOrbitRig(viewport, orbit, {
        onInteract() {
            stage.toggleAttribute('data-turned', true);
            look();
        },
    });

    let engine = opts.initialEngine;
    let ownCount = calm || opts.initialCount !== undefined;
    let count = opts.initialCount ?? (ownCount ? DUEL_DEFAULT_COUNT : DUEL_MIN_COUNT);
    let light = opts.initialChamber === 'light';
    let runner: DuelEngineRunner | null = null;
    let switching = false;
    let destroyed = false;
    let seen = false;
    let running = false;
    let paused = calm;
    /** While paused: until when the view may still be moving. */
    let lookUntil = 0;
    let simTime = 0;
    let lastNow = 0;
    let lastReadout = 0;
    let framesDrawn = 0;
    let framesMeasured = 0;
    let initMs = 0;
    let raf = 0;
    let ticket = 0;

    // --- The picture of the engine before ---------------------------------------------------------------------------
    const veil = document.createElement('canvas');
    veil.className = 'duel-veil';
    veil.hidden = true;
    const veilInk = veil.getContext('2d')!;
    const cut: TileCut = {
        skin: document.createElement('canvas'),
        left: 0, top: 0, width: 1, height: 1, columns: 1, rows: 1, from: { x: 0, y: 0 },
    };
    let veilT = 1;

    /** Keeps what the running engine shows. A canvas can only be read in the task that draws it. */
    const keepPicture = (at: { x: number; y: number }) => {
        const canvas = canvasHost.querySelector<HTMLCanvasElement>('canvas:not(.duel-veil)');
        if (!runner || !canvas || calm) return;
        runner.renderFrame(simTime, orbit.getPose());
        const { skin } = cut;
        veil.width = skin.width = canvas.width;
        veil.height = skin.height = canvas.height;
        skin.getContext('2d')!.drawImage(canvas, 0, 0);
        const box = canvasHost.getBoundingClientRect();
        const ratio = canvas.width / box.width;
        Object.assign(cut, { left: 0, top: 0, width: canvas.width, height: canvas.height });
        cut.from = { x: (at.x - box.left) * ratio, y: (at.y - box.top) * ratio };
        cutInto(cut, VEIL_TILE * ratio);
        veilT = 0;
        drawTiles(veilInk, cut, 0);
        veil.hidden = false;
    };

    // --- What is written on the stage -------------------------------------------------------------------------------
    const small = (text: string) => {
        const unit = document.createElement('small');
        unit.textContent = text;
        return unit;
    };
    const write = (view: EngineView, state: 'idle' | 'starting' | 'live' | 'done' | 'failed') => {
        const { trace } = view;
        view.button.dataset.state = state;
        if (state === 'live' || state === 'done') {
            view.fps.replaceChildren(String(Math.round(trace.fps())), ' ', small('FPS'));
            view.ms.textContent = `${trace.workMs().toFixed(1)} ms per frame`;
        } else {
            view.fps.textContent = state === 'starting' ? 'Starting' : state === 'failed' ? 'Not here' : 'Run';
            view.ms.textContent = '';
        }
        trace.draw();
    };
    const writeCount = () => {
        countText.textContent = count.toLocaleString('en-US');
        slider.value = String(count);
        slider.parentElement!.style.setProperty('--fill', String((count - DUEL_MIN_COUNT) / (DUEL_MAX_COUNT - DUEL_MIN_COUNT)));
    };

    const applyCount = (next: number) => {
        if (next === count) return;
        count = next;
        runner?.setCount(count);
        writeCount();
        // A result belongs to the number of pieces it was measured with
        framesMeasured = 0;
        for (const view of views) {
            view.trace.clear();
            if (view.id !== engine && view.button.dataset.state === 'done') write(view, 'idle');
        }
    };
    /** From here on the number of pieces is the visitor's. */
    const takeCount = () => {
        if (ownCount) return;
        ownCount = true;
        applyCount(DUEL_DEFAULT_COUNT);
    };

    // --- Engines ----------------------------------------------------------------------------------------------------
    const pixels = (): [number, number] => {
        const { clientWidth: w, clientHeight: h } = canvasHost;
        const ratio = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(MAX_PIXELS / Math.max(1, w * h)));
        return [Math.max(320, Math.round(w * ratio)), Math.max(220, Math.round(h * ratio))];
    };

    const selectEngine = async (next: BenchmarkEngine, at?: { x: number; y: number }) => {
        const mine = ++ticket;
        const before = viewOf(engine);
        switching = true;
        if (runner) {
            const box = canvasHost.getBoundingClientRect();
            keepPicture(at ?? { x: box.left + box.width / 2, y: box.bottom });
            runner.destroy();
            runner = null;
            write(before, before.trace.frames >= STEADY ? 'done' : 'idle');
        }
        engine = next;
        const view = viewOf(next);
        for (const other of views) other.button.setAttribute('aria-pressed', String(other === view));
        view.trace.clear();
        framesDrawn = 0;
        framesMeasured = 0;
        write(view, 'starting');

        canvasHost.querySelector('canvas:not(.duel-veil)')?.remove();
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = pixels();
        canvasHost.prepend(canvas);
        const started = performance.now();
        try {
            const setup = { canvas, count, light, timed: opts.timed };
            const created =
                next === 'nullgraph'
                    ? await createNullGraphDuel(setup)
                    : next === 'three-webgpu'
                      ? await (await import('./threeWebgpuDuel.ts')).createThreeWebgpuDuel(setup)
                      : await (await import('./threeWebglDuel.ts')).createThreeWebglDuel(setup);
            if (destroyed || mine !== ticket) {
                created.destroy();
                return;
            }
            // The scroll or the chamber may have moved on meanwhile
            created.setCount(count);
            created.setChamber(light);
            // The first frame builds what is still missing, so it belongs to the start
            created.renderFrame(simTime, orbit.getPose());
            initMs = performance.now() - started;
            runner = created;
            if (paused) write(view, 'idle');
            else view.button.dataset.state = 'live';
            status.textContent = `${view.name} is ${paused ? 'ready' : 'running'}`;
        } catch (error) {
            if (destroyed || mine !== ticket) return;
            console.warn(`[flarelink duel] ${next}`, error);
            write(view, 'failed');
            status.textContent = `${view.name} is not available in this browser`;
            veil.hidden = true;
        } finally {
            if (mine === ticket) switching = false;
        }
        wake();
    };

    // --- Frames -----------------------------------------------------------------------------------------------------
    /** How far the page has scrolled through the pinned stage. */
    const scrolled = (): number => {
        const box = run.getBoundingClientRect();
        const way = box.height - window.innerHeight;
        return way > 1 ? clamp01(-box.top / way) : 1;
    };

    const tick = (now: number) => {
        raf = 0;
        if (destroyed || !(running || (paused && now < lookUntil))) return;
        const gap = Math.min(250, Math.max(0, now - lastNow));
        lastNow = now;
        const dt = Math.min(0.1, gap / 1000);

        if (!ownCount && running) {
            const share = smooth(clamp01((scrolled() - 0.06) / 0.62));
            applyCount(Math.round((DUEL_MIN_COUNT + share * (DUEL_DEFAULT_COUNT - DUEL_MIN_COUNT)) / 1000) * 1000);
        }
        if (runner && !switching) {
            if (running) simTime += dt;
            const worked = runner.renderFrame(simTime, orbit.step(dt));
            framesDrawn++;
            if (!running) {
                // The visitor turns a scene that stands still: nothing to measure
            } else if (veilT < 1) {
                veilT = Math.min(1, veilT + dt / VEIL_S);
                veil.hidden = veilT >= 1;
                if (!veil.hidden) drawTiles(veilInk, cut, veilT);
                framesMeasured = -WARM_UP;
            } else if (++framesMeasured > 0) {
                if (framesDrawn > WARM_UP) viewOf(engine).trace.push(worked, gap);
            }
            if (now - lastReadout >= READOUT_MS && viewOf(engine).trace.frames > 1) {
                lastReadout = now;
                write(viewOf(engine), 'live');
            }
        }
        raf = window.requestAnimationFrame(tick);
    };
    const start = () => {
        if (raf !== 0) return;
        lastNow = performance.now();
        raf = window.requestAnimationFrame(tick);
    };
    const wake = () => {
        const want = seen && !document.hidden && !destroyed && !paused;
        if (want !== running) {
            running = want;
            // The hero and the ring stop for it: whatever else draws would show up in the numbers
            window.dispatchEvent(new CustomEvent<DuelEventDetail>(DUEL_EVENT, { detail: { running } }));
        }
        if (running && raf === 0) {
            framesMeasured = Math.min(framesMeasured, -WARM_UP);
            start();
        }
    };
    /** The view has been turned. A scene that runs shows it by itself. */
    const look = () => {
        lookUntil = performance.now() + LOOK_MS;
        if (paused && runner) start();
    };
    const setPaused = (on: boolean) => {
        paused = on;
        pauseButton.classList.toggle('is-paused', on);
        pauseButton.setAttribute('aria-label', on ? 'Play animation' : 'Pause animation');
        if (on) {
            veilT = 1;
            veil.hidden = true;
        }
        if (runner) status.textContent = `${viewOf(engine).name} is ${on ? 'paused' : 'running'}`;
        wake();
    };

    // --- What moves it ----------------------------------------------------------------------------------------------
    for (const view of views) {
        view.button.addEventListener('click', () => {
            takeCount();
            setPaused(false);
            if (view.id === engine && view.button.dataset.state !== 'failed') return;
            const box = view.button.getBoundingClientRect();
            void selectEngine(view.id, { x: box.left + box.width / 2, y: box.top });
        });
    }
    slider.addEventListener('input', () => {
        ownCount = true;
        applyCount(Number(slider.value));
    });
    pauseButton.addEventListener('click', () => setPaused(!paused));
    document.getElementById('duel-reset-cam')?.addEventListener('click', () => {
        orbit.reset();
        look();
        stage.removeAttribute('data-turned');
        viewport.focus({ preventScroll: true });
    });

    const onChamber = (event: Event) => {
        light = (event as CustomEvent<ChamberEventDetail>).detail.rendered === 'light';
        runner?.setChamber(light);
        // The wipe photographs the page before the next frame
        if (runner && !switching) runner.renderFrame(simTime, orbit.getPose());
    };
    window.addEventListener(CHAMBER_EVENT, onChamber);
    document.addEventListener('visibilitychange', wake);

    const io = new IntersectionObserver(
        (entries) => {
            seen = entries[entries.length - 1]!.intersectionRatio >= RUN_FROM;
            wake();
        },
        { threshold: [0, RUN_FROM] },
    );
    io.observe(stage);

    const ro = new ResizeObserver(() => {
        const canvas = canvasHost.querySelector<HTMLCanvasElement>('canvas:not(.duel-veil)');
        const [w, h] = pixels();
        if (!runner || !canvas || (canvas.width === w && canvas.height === h)) return;
        canvas.width = w;
        canvas.height = h;
        runner.resize(w, h);
        runner.renderFrame(simTime, orbit.getPose());
        for (const view of views) view.trace.draw();
    });
    ro.observe(canvasHost);

    canvasHost.append(veil);
    writeCount();
    setPaused(paused);
    document.documentElement.dataset.duel = 'on';
    // The same work for every engine, so none is charged for it
    await duelSeeds();
    await selectEngine(engine);

    const handle: DuelHandle = {
        selectEngine,
        setCount(next) {
            ownCount = true;
            applyCount(next);
        },
        orbitBy(deltaAzimuth, deltaPolar, deltaZoom = 0) {
            orbit.rotate(deltaAzimuth, deltaPolar);
            if (deltaZoom !== 0) orbit.zoom(deltaZoom);
        },
        resetCamera() {
            orbit.reset();
        },
        getSnapshot() {
            const { trace } = viewOf(engine);
            return {
                engine,
                count,
                ownCount,
                running,
                switching: switching || veilT < 1,
                initMs,
                framesDrawn,
                framesMeasured: trace.frames,
                workMs: trace.workMs(),
                fps: trace.fps(),
                gpuMs: runner?.gpu?.whole ?? null,
                gpuParts: { ...runner?.gpu?.parts },
                orbit: orbit.getPose(),
            };
        },
        picture(time, width) {
            const canvas = canvasHost.querySelector<HTMLCanvasElement>('canvas:not(.duel-veil)');
            if (!runner || !canvas) return null;
            const flat = document.createElement('canvas');
            flat.width = width;
            flat.height = Math.round((width * canvas.height) / canvas.width);
            const ink = flat.getContext('2d')!;
            ink.imageSmoothingQuality = 'high';
            runner.renderFrame(time, new OrbitCameraController(home(aspect())).getPose());
            ink.drawImage(canvas, 0, 0, flat.width, flat.height);
            return ink.getImageData(0, 0, flat.width, flat.height);
        },
        destroy() {
            destroyed = true;
            window.cancelAnimationFrame(raf);
            window.removeEventListener(CHAMBER_EVENT, onChamber);
            document.removeEventListener('visibilitychange', wake);
            orbitRig.destroy();
            io.disconnect();
            ro.disconnect();
            runner?.destroy();
            runner = null;
            wake();
            delete window.__flarelinkDuel;
        },
    };
    window.__flarelinkDuel = handle;
    return handle;
}
