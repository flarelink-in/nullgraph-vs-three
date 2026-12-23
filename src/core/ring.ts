/**
 * The work ring's maths: posters round a ring with the eye in its middle.
 *
 * Units are CSS pixels, as in CSS 3D: x right, y down, z towards the eye, and an element at z = 0 shows at its own size.
 * The DOM takes these matrices as `matrix3d`, the GPU as instance data, so both draw one ring. No DOM, no GPU types.
 */

const TAU = Math.PI * 2;
/** The angle left open between two posters. */
const GAP = 0.034;

export const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
export const smooth = (x: number): number => {
    const t = clamp01(x);
    return t * t * (3 - 2 * t);
};

/** From `position` to card `index` round a ring of `count`, the short way: more than -count/2, at most count/2. */
export function ringDistance(index: number, position: number, count: number): number {
    const d = (((index - position) % count) + count) % count;
    return d > count / 2 ? d - count : d;
}

/** The card nearest to `position`, 0 to count - 1. */
export function nearestCard(position: number, count: number): number {
    return ((Math.round(position) % count) + count) % count;
}

/** Share of a step, at each end of it, in which scrolling leaves the card where it is. */
const DWELL = 0.2;

/** Cards moved on by after `steps` steps of scrolling: it rests at every whole step and turns between them. */
export function detent(steps: number): number {
    const whole = Math.floor(steps);
    const u = clamp01((steps - whole - DWELL) / (1 - 2 * DWELL));
    return whole + u * u * u * (u * (u * 6 - 15) + 10);
}

/** Where a ring let go of at `position` comes to rest, `velocity` in cards a second: always on a card. */
export function restingCard(position: number, velocity: number): number {
    // A flick moves on by one card even when it was short; a long throw may pass several
    const thrown = position + Math.min(2.4, Math.max(-2.4, velocity * 0.22));
    const lean = Math.abs(velocity) > 0.6 ? Math.sign(velocity) * 0.32 : 0;
    return Math.round(thrown + lean);
}

export interface Spring {
    value: number;
    velocity: number;
}

/** Critically damped spring, solved exactly, so its path is the same at 60 and at 144 frames a second. */
export function springTo(spring: Spring, target: number, stiffness: number, dt: number): void {
    const x = spring.value - target;
    const pull = spring.velocity + stiffness * x;
    const fade = Math.exp(-stiffness * dt);
    spring.value = target + (x + pull * dt) * fade;
    spring.velocity = (spring.velocity - stiffness * pull * dt) * fade;
}

/** How far a ring of `count` stands from the eye for a poster `width` wide to show at its own size. */
export function ringFocal(width: number, count: number): number {
    return width / 2 / Math.tan((TAU / count - GAP) / 2);
}

/** Where the eye is. All zero: in the middle of the ring, level. */
export interface RingView {
    /** Pulled back from the middle, in pixels. */
    push: number;
    /** Seen from above (positive) or below, in radians. */
    tilt: number;
    /** Cards the ring is turned on by while it is seen from outside. */
    spin: number;
    /** 0 in the middle of the ring, 1 where all of it is in view. */
    open: number;
    /** How far down the finished picture is moved, in pixels: a shifted lens, which keeps the posters in the frame. */
    lift: number;
}

const PUSH = 2.55;
const TILT = 0.46;
const SPIN = 1.7;

/**
 * The eye on its way between the middle of the ring (`out` 0) and its place outside (1), above the ring while the page
 * comes to it (`side` 1) and below it once it has been through (-1). Past 1 the ring only turns on.
 */
export function viewFrom(out: number, side: 1 | -1, focal: number, view: RingView): RingView {
    view.open = smooth(out);
    // The tilt comes first: the eye has to be over the near posters by the time it passes them
    view.tilt = side * TILT * smooth(out / 0.64);
    view.push = PUSH * focal * view.open;
    view.spin = side * SPIN * Math.max(0, out) ** 1.6;
    // Flying in, the eye looks at the poster in front; from outside, at the ring as a whole
    const front = (Math.sin(view.tilt) * focal) / (Math.cos(view.tilt) + view.push / focal);
    view.lift = front * (1 - smooth((out - 0.2) / 0.8));
    return view;
}

/** Screens of scrolling: into the ring, a rest at its first and at its last card, from one card to the next, and out. */
const IN = 0.75;
const REST = 0.2;
const STEP = 0.55;
const OUT = 0.4;

/** Screens of scrolling the ring stays pinned for. */
export const ringScreens = (count: number): number => IN + REST + (count - 1) * STEP + REST + OUT;
/** Screens after which the eye has arrived in the middle, with the first card in front. */
export const RING_ENTERED = IN + REST / 2;

/** What scrolling has done to the ring. */
export interface RingCourse {
    /** For `viewFrom`: 0 in the ring, 1 outside, up to 2 a screen before the stage is pinned and a screen after. */
    out: number;
    side: 1 | -1;
    /** For `detent`: steps from card to card, 0 to count - 1. */
    steps: number;
}

/** `screens`: how far the page has scrolled since the ring's stage reached the top of the window. */
export function ringCourse(screens: number, count: number, course: RingCourse): RingCourse {
    const left = screens - (ringScreens(count) - OUT);
    course.side = left > 0 ? -1 : 1;
    if (left > 0) course.out = left < OUT ? left / OUT : 1 + left - OUT;
    else course.out = screens < 0 ? 1 - screens : 1 - screens / IN;
    course.out = Math.min(2, Math.max(0, course.out));
    course.steps = Math.min(count - 1, Math.max(0, (screens - IN - REST) / STEP));
    return course;
}

/** Stiffness of the spring a ring turned by hand moves on. */
const HAND = 8;

/**
 * Which card is in front: what scrolling turned the ring by, plus what the visitor turned it by. A ring has no ends, so
 * the two simply add up. Whenever nobody moves it, it is on its way to a card.
 */
export class RingTurn {
    /** The card in front, or the way between two. Counts on past the last card and below the first. */
    position = 0;
    /** Cards a second, smoothed. */
    speed = 0;
    private readonly count: number;
    private readonly own: Spring = { value: 0, velocity: 0 };
    /** Whole cards turned by hand. */
    private base = 0;
    private scrolled = 0;
    private held = false;

    constructor(count: number) {
        this.count = count;
    }

    /** The card it comes to rest on, 0 to count - 1. */
    get goal(): number {
        return nearestCard(Math.round(this.scrolled) + this.base, this.count);
    }

    get resting(): boolean {
        const aim = Math.round(this.scrolled) + this.base;
        return !this.held && Math.abs(this.position - aim) < 0.002 && Math.abs(this.own.velocity) < 0.01;
    }

    hold(): void {
        this.held = true;
        this.own.velocity = 0;
    }

    /** Held: goes with the hand. */
    drag(cards: number): void {
        this.own.value += cards;
    }

    /** Let go of at `velocity` cards a second. */
    release(velocity: number): void {
        this.held = false;
        this.own.velocity = velocity;
        this.base = restingCard(this.scrolled + this.own.value, velocity) - Math.round(this.scrolled);
    }

    turn(cards: number): void {
        this.base += cards;
    }

    /** To card `index`, the short way round. */
    turnTo(index: number): void {
        this.base += ringDistance(index, Math.round(this.scrolled) + this.base, this.count);
    }

    /** One frame on. `scrolled` is what `detent` says; `cut` goes there without a way between. */
    step(scrolled: number, scrolling: boolean, dt: number, cut = false): void {
        const { own } = this;
        this.scrolled = scrolled;
        // Scrolling moves from card to card by itself. When it stops between two, the hand's part makes up the rest.
        const aim = this.base + (scrolling ? 0 : Math.round(scrolled) - scrolled);
        if (cut) {
            own.value = aim;
            own.velocity = 0;
        } else if (!this.held) {
            springTo(own, aim, HAND, dt);
            if (Math.abs(own.value - aim) < 1e-4 && Math.abs(own.velocity) < 1e-3) {
                own.value = aim;
                own.velocity = 0;
            }
        }
        const position = scrolled + own.value;
        const now = cut ? 0 : (position - this.position) / Math.max(dt, 1e-3);
        this.speed += (now - this.speed) * (1 - Math.exp(-dt * 14));
        if (Math.abs(this.speed) < 1e-3) this.speed = 0;
        this.position = position;
    }
}

/**
 * Poster `distance` cards from the front, as a column-major 4x4 at `out[at]`:
 * T(0, 0, focal) · eye · turn · T(0, 0, -focal). It is 1 for the front poster with the eye in the middle.
 */
export function posterMatrix(distance: number, count: number, focal: number, view: RingView, out: Float32Array, at = 0): void {
    const turn = (distance * TAU) / count;
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const [ct, st] = [Math.cos(view.tilt), Math.sin(view.tilt)];
    out[at] = c;
    out[at + 1] = st * s;
    out[at + 2] = ct * s;
    out[at + 3] = 0;
    out[at + 4] = 0;
    out[at + 5] = ct;
    out[at + 6] = -st;
    out[at + 7] = 0;
    out[at + 8] = -s;
    out[at + 9] = st * c;
    out[at + 10] = ct * c;
    out[at + 11] = 0;
    out[at + 12] = s * focal;
    out[at + 13] = -st * c * focal;
    out[at + 14] = focal - ct * c * focal - view.push;
    out[at + 15] = 1;
}

/** Size on screen of a poster with matrix `m[at…]`: 1 at rest in front, 0 behind the eye. */
export function posterScale(m: Float32Array, at: number, focal: number): number {
    const depth = (focal - m[at + 14]!) / focal;
    return depth > 0.02 ? 1 / depth : 0;
}

/**
 * Whether any of a poster `width` x `height` can be on a stage of `stageWidth` x `stageHeight` whose middle the ring's
 * front is away from by `middleX`, `middleY`.
 */
export function posterOnStage(
    m: Float32Array,
    at: number,
    focal: number,
    width: number,
    height: number,
    stageWidth: number,
    stageHeight: number,
    middleX: number,
    middleY: number,
): boolean {
    // One bit per side of the picture; a poster is out if all its corners are past the same one
    let past = 31;
    for (let corner = 0; corner < 4; corner++) {
        const x = (corner & 1 ? 0.5 : -0.5) * width;
        const y = (corner & 2 ? 0.5 : -0.5) * height;
        const depth = (focal - (m[at + 2]! * x + m[at + 6]! * y + m[at + 14]!)) / focal;
        const px = m[at]! * x + m[at + 4]! * y + m[at + 12]! + middleX * depth;
        const py = m[at + 1]! * x + m[at + 5]! * y + m[at + 13]! + middleY * depth;
        const [w, h] = [(depth * stageWidth) / 2, (depth * stageHeight) / 2];
        past &= (px > w ? 1 : 0) | (px < -w ? 2 : 0) | (py > h ? 4 : 0) | (py < -h ? 8 : 0) | (depth < 0.02 ? 16 : 0);
    }
    return past === 0;
}

/** True where the poster shows its face, false where it is seen from behind, through the ring. */
export function posterFaces(m: Float32Array, at: number, focal: number): boolean {
    return -m[at + 8]! * m[at + 12]! - m[at + 9]! * m[at + 13]! + m[at + 10]! * (focal - m[at + 14]!) > 0;
}

export interface PosterBox {
    /** From the stage's top left corner, in CSS pixels. */
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * The front poster's box on a stage, between `top` and `bottom` and with at least `side` left on either side for its
 * neighbours, at most `widest` times as wide as high. Its edges lie on whole pixels of a screen with `ratio` of them to
 * a CSS pixel, so picture and type stay sharp.
 */
export function posterBox(
    stageWidth: number,
    stageHeight: number,
    space: { top: number; bottom: number; side: number; widest: number },
    ratio: number,
): PosterBox {
    const snap = (v: number) => Math.round(v * ratio) / ratio;
    const height = snap(Math.max(120, stageHeight - space.top - space.bottom));
    const width = snap(Math.max(120, Math.min(stageWidth - 2 * space.side, height * space.widest)));
    return { x: snap((stageWidth - width) / 2), y: snap(space.top), width, height };
}
