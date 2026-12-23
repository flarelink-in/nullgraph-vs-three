/**
 * How the benchmark's scene moves and looks: one text for all three renderers, so that what is compared is the engine
 * and never the picture. NullGraph and Three.js WebGPU run this WGSL as it stands;
 * for Three.js WebGL `toGlsl` turns the same text into GLSL. `npm run measure` compares the pictures.
 *
 * What an engine adds is only what binds its buffers and textures. Colours are the ones that go to the screen. Written
 * in the part of WGSL that glsl.ts understands: every type written out, every number with a decimal point.
 */

/** Red, green and blue as they go to the screen. */
export type Ink = readonly [number, number, number];

export interface DuelInks {
    paper: Ink;
    /** The outer, the middle and the inner stream, the sparks, and the slabs. */
    inks: readonly [Ink, Ink, Ink, Ink, Ink];
}

/** The site's orange, `--c-flare`, which the stage lies on in both chambers. */
const FLARE: Ink = [1.0, 0.302, 0.0];

const WHITE: Ink = [0.98, 0.965, 0.935];
const BLACK: Ink = [0.075, 0.05, 0.048];
const GOLD: Ink = [1.0, 0.76, 0.2];
const EMBER: Ink = [1.0, 0.93, 0.7];

export const DUEL_INKS: Record<'dark' | 'light', DuelInks> = {
    dark: {
        paper: FLARE,
        inks: [WHITE, BLACK, GOLD, EMBER, BLACK],
    },
    light: {
        paper: FLARE,
        inks: [BLACK, WHITE, GOLD, EMBER, WHITE],
    },
};

/** Where the floor lies, how large the core is, and how far around the middle the sun's shadows reach. */
export const FLOOR_Y = -3.9;
const CORE_RADIUS = 1.42;
const SUN_REACH = 8.6;

type V3 = [number, number, number];
const unit = ([x, y, z]: V3): V3 => {
    const long = Math.hypot(x, y, z);
    return [x / long, y / long, z / long];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const written = (name: string, v: V3) => `const ${name}: vec3f = vec3f(${v.map((n) => n.toFixed(6)).join(', ')});`;
const number = (name: string, n: number) => `const ${name}: f32 = ${n.toFixed(4)};`;

/** Where the sun stands, and where the studio's second lamp. */
const KEY = unit([0.62, 0.86, 0.1]);
const KEY_X = unit(cross([0, 1, 0], KEY));
const STRIP = unit([-0.8, 0, 0.6]);
/** The axles of the three rails. From where the camera starts, the inner one is seen almost along its axle, around the core. */
const [OUTER, MIDDLE, INNER] = [unit([0.16, 0.96, -0.23]), unit([-0.32, 0.84, 0.45]), unit([0.93, 0.34, 0.14])];

/** Every function by its name, each after those it uses. */
export const DUEL_WGSL = {
    /** The sun, the two directions that span its view, the studio's second lamp, the rails' axles, and two sizes. */
    numbers: [
        ...Object.entries({ KEY, KEY_X, KEY_Y: cross(KEY, KEY_X), STRIP, OUTER, MIDDLE, INNER }).map(([name, v]) => written(name, v)),
        number('CORE_RADIUS', CORE_RADIUS),
        number('SUN_REACH', SUN_REACH),
    ].join('\n'),

    // --- Motion ---------------------------------------------------------------------------------------------------------
    /** The rail a stream winds around: its radius, how often the strands go around it, its speed, and its bar's radius. */
    duelRail: `
fn duelRail(k: f32) -> vec4f {
    let outer: vec4f = vec4f(5.35, 8.0, 0.2, 0.032);
    let middle: vec4f = vec4f(4.35, 7.0, -0.25, 0.028);
    let inner: vec4f = vec4f(2.72, 5.0, 0.4, 0.022);
    return mix(outer, mix(middle, inner, step(1.5, k)), step(0.5, k));
}`,
    /** The way its axle points. */
    duelAxle: `
fn duelAxle(k: f32) -> vec3f {
    return mix(OUTER, mix(MIDDLE, INNER, step(1.5, k)), step(0.5, k));
}`,
    /** Turns what stands along y to stand along `up`, by the shortest way; `back` -1 turns it back. */
    duelTilt: `
fn duelTilt(p: vec3f, up: vec3f, back: f32) -> vec3f {
    let hinge: vec3f = vec3f(up.z, 0.0, -up.x);
    return p * up.y + cross(hinge, p) * back + hinge * (dot(hinge, p) / (1.0 + up.y));
}`,
    /** Where a shard is, and its size. The strands of a stream open up at two places that travel along it. */
    duelPlace: `
fn duelPlace(a: vec4f, b: vec4f, t: f32) -> vec4f {
    let rail: vec4f = duelRail(b.w);
    let turn: f32 = a.x + t * rail.z * a.y;
    let open: f32 = 1.0 + 1.15 * pow(0.5 + 0.5 * sin(turn * 2.0 - t * 0.42 + rail.x), 6.0);
    let swirl: f32 = a.w + turn * rail.y - t * rail.z * 1.6;
    let away: f32 = a.z * open;
    let ring: f32 = rail.x + away * cos(swirl);
    return vec4f(duelTilt(vec3f(cos(turn) * ring, away * sin(swirl), sin(turn) * ring), duelAxle(b.w), 1.0), b.y);
}`,
    /** How a shard is turned that stood along y: tip first where it flies, and rolling. Three parts of a quaternion, whose fourth is never negative. */
    duelTurn: `
fn duelTurn(a: vec4f, b: vec4f, t: f32) -> vec3f {
    let way: vec3f = normalize(duelPlace(a, b, t + 0.06).xyz - duelPlace(a, b, t).xyz);
    let q: vec4f = normalize(vec4f(way.z, 0.0, -way.x, 1.0 + way.y));
    let c: f32 = cos(b.z * 6.2832 + t * b.x);
    let s: f32 = sin(b.z * 6.2832 + t * b.x);
    return vec3f(q.x * c - q.z * s, q.w * s, q.z * c + q.x * s) * (2.0 * step(0.0, q.w * c) - 1.0);
}`,
    /** A point of a shard that is turned by `q`. */
    duelAim: `
fn duelAim(p: vec3f, q: vec3f) -> vec3f {
    let w: f32 = sqrt(max(0.0, 1.0 - dot(q, q)));
    return p + cross(q, cross(q, p) + p * w) * 2.0;
}`,
    /** A corner of a slab: `p` is 2 along the side it lies on and 1 along the others, which its bevel cuts back. */
    duelSlab: `
fn duelSlab(p: vec3f, a: vec4f, b: vec4f, t: f32) -> vec3f {
    let reach: vec3f = b.xyz - vec3f(0.014) * (vec3f(1.0) - step(vec3f(1.5), abs(p)));
    let q: vec3f = sign(p) * reach;
    let turn: f32 = a.x + t * b.w;
    let wave: f32 = sin(turn * 3.0 - t * 0.8 + a.w);
    let lean: f32 = 0.42 * wave;
    let across: f32 = q.x * cos(lean) - q.z * sin(lean);
    let along: f32 = q.x * sin(lean) + q.z * cos(lean);
    let ring: f32 = a.y + across;
    return vec3f(cos(turn) * ring - sin(turn) * along, a.z + 0.42 * wave * a.y / 7.0 + q.y, sin(turn) * ring + cos(turn) * along);
}`,
    /** A point of a rail, from `railMesh`. */
    duelRailPoint: `
fn duelRailPoint(q: vec3f) -> vec3f {
    let rail: vec4f = duelRail(q.z);
    let a: f32 = q.x * 6.2832;
    let c: f32 = q.y * 6.2832;
    let ring: f32 = rail.x + rail.w * cos(c);
    return duelTilt(vec3f(cos(a) * ring, rail.w * sin(c), sin(a) * ring), duelAxle(q.z), 1.0);
}`,
    /** The waves on the core at `d`, a direction from its middle: their slope, and their height. */
    duelRipple: `
fn duelRipple(d: vec3f, t: f32) -> vec4f {
    let k1: vec3f = vec3f(2.3, 3.1, -1.7);
    let k2: vec3f = vec3f(-3.7, 1.9, 2.6);
    let k3: vec3f = vec3f(4.9, -4.3, 3.9);
    let k4: vec3f = vec3f(-6.1, -5.2, -7.3);
    let a1: f32 = dot(d, k1) + t * 0.7;
    let a2: f32 = dot(d, k2) - t * 0.9;
    let a3: f32 = dot(d, k3) + t * 1.1 + sin(a1);
    let a4: f32 = dot(d, k4) - t * 1.4 + sin(a2);
    return vec4f(k1 * cos(a1), sin(a1)) * 0.045 + vec4f(k2 * cos(a2), sin(a2)) * 0.034
        + vec4f(k3 * cos(a3), sin(a3)) * 0.014 + vec4f(k4 * cos(a4), sin(a4)) * 0.0045;
}`,

    /** A point of the core, from `coreMesh`. */
    duelCorePoint: `
fn duelCorePoint(d: vec3f, t: f32) -> vec3f { return d * (CORE_RADIUS + duelRipple(d, t).w); }`,

    // --- Light ----------------------------------------------------------------------------------------------------------
    /** Where a point lies in the sun's view: from -1 to 1 across it, and from 0 to 1 into it. */
    duelSun: `
fn duelSun(p: vec3f) -> vec3f {
    let q: vec3f = p - vec3f(0.0, -0.9, 0.0);
    return vec3f(dot(q, KEY_X), dot(q, KEY_Y), 0.5 * SUN_REACH - 0.5 * dot(q, KEY)) / SUN_REACH;
}`,
    /** Where to look into the shadow map for a surface at `p` along `n`, and how deep. `up` is -1 where a picture starts at its top. */
    duelShade: `
fn duelShade(p: vec3f, n: vec3f, up: f32) -> vec3f {
    let s: vec3f = duelSun(p + n * 0.03);
    return vec3f(s.x * 0.5 + 0.5, s.y * 0.5 * up + 0.5, min(s.z - 0.0018, 0.9999));
}`,
    /** The way a facet points that is seen from `eye`. */
    duelFacet: `
fn duelFacet(p: vec3f, eye: vec3f) -> vec3f {
    let n: vec3f = normalize(cross(dpdx(p), dpdy(p)));
    return n * (2.0 * step(0.0, dot(n, eye - p)) - 1.0);
}`,
    /** Lights run along each rail: how bright it is at `turn`, which goes once around it. */
    duelPulse: `
fn duelPulse(turn: f32, k: f32, t: f32) -> f32 {
    let at: f32 = fract(turn * sign(duelRail(k).z) * 3.0 - t * (0.16 + 0.07 * k) + k * 0.37);
    return 0.16 + 0.84 * pow(at, 9.0) * (1.0 - smoothstep(0.97, 1.0, at));
}`,
    /** How much of that light reaches a shard at `p`. */
    duelHeat: `
fn duelHeat(p: vec3f, k: f32, t: f32) -> f32 {
    let level: vec3f = duelTilt(p, duelAxle(k), -1.0);
    let ring: f32 = length(level.xz) - duelRail(k).x;
    return duelPulse(atan2(level.z, level.x) / 6.2832, k, t) / (1.0 + 7.0 * (ring * ring + level.y * level.y));
}`,
    /** What it adds to a surface at `p`, which points along `n`. */
    duelWarm: `
fn duelWarm(p: vec3f, n: vec3f, ink: vec3f, k: f32, heat: f32) -> vec3f {
    let up: vec3f = duelAxle(k);
    let level: vec3f = p - up * dot(p, up);
    let way: vec3f = normalize(level * (duelRail(k).x / length(level)) - p);
    return (ink * 0.8 + vec3f(0.2)) * vec3f(1.0, 0.8, 0.5) * (heat * max(0.2 + 0.8 * dot(n, way), 0.0) * 1.7);
}`,
    /** The studio, as polished things mirror it: the floor below, a dark ceiling, one wide lamp and one narrow. */
    duelStudio: `
fn duelStudio(d: vec3f, paper: vec3f) -> vec3f {
    let ceiling: vec3f = mix(paper * vec3f(0.66, 0.4, 0.4), vec3f(0.085, 0.02, 0.016), smoothstep(0.0, 0.7, d.y));
    let room: vec3f = mix(paper, ceiling, smoothstep(-0.03, 0.12, d.y));
    let wide: f32 = smoothstep(0.84, 0.88, dot(d, KEY));
    let across: f32 = 1.0 - smoothstep(0.07, 0.1, abs(d.x * STRIP.z - d.z * STRIP.x));
    let narrow: f32 = across * step(0.0, dot(d, STRIP)) * smoothstep(0.1, 0.16, d.y) * (1.0 - smoothstep(0.74, 0.8, d.y));
    return mix(mix(room, vec3f(1.0, 0.9, 0.76), narrow), vec3f(1.0, 0.99, 0.965), wide);
}`,
    /**
     * The farther a piece is behind the nearest ones, the more of the paper is between it and the eye: red first, or
     * black would turn brown. In what the core mirrors, `eye.w` is 0 and there is no air.
     */
    duelAir: `
fn duelAir(c: vec3f, p: vec3f, eye: vec4f, paper: vec3f) -> vec3f {
    let depth: f32 = clamp((distance(p, eye.xyz) - length(eye.xyz) + 4.0) / 16.0, 0.0, 1.0);
    return mix(c, paper, vec3f(0.72, 0.46, 0.62) * (depth * eye.w));
}`,

    // --- Materials ------------------------------------------------------------------------------------------------------
    //
    // The colour of a surface at `p` that points along `n`, seen from `eye`, and in the fourth part how much of it
    // glows. `lit` is 1 in the sun and 0 in the shade. `own` is what a mesh knows about itself (see each).

    /** The outer stream, matt: the sides that look down have the orange of the floor. `own`: a mark that tells shards apart, and the light of the rail. */
    duelPorcelain: `
fn duelPorcelain(p: vec3f, n: vec3f, eye: vec4f, own: vec3f, lit: f32, ink: vec3f, paper: vec3f, t: f32) -> vec4f {
    let v: vec3f = normalize(eye.xyz - p);
    let sun: f32 = max(dot(n, KEY), 0.0) * lit;
    let shade: vec3f = mix(ink * vec3f(0.62, 0.47, 0.44), paper * vec3f(0.9, 0.95, 1.0), 0.55 - 0.45 * n.y);
    let glint: f32 = pow(max(dot(n, normalize(v + KEY)), 0.0), 70.0) * lit;
    let c: vec3f = mix(shade, ink * (0.9 + 0.1 * own.x), smoothstep(0.0, 0.95, sun)) + vec3f(glint * 0.4);
    return vec4f(duelAir(c + duelWarm(p, n, ink, 0.0, own.y), p, eye, paper), min(own.y * 0.4, 1.0));
}`,
    /** The middle stream mirrors the studio, deeper red the darker it is; the more it is looked along, the less of its own colour is left. */
    duelChrome: `
fn duelChrome(p: vec3f, n: vec3f, eye: vec4f, own: vec3f, lit: f32, ink: vec3f, paper: vec3f, t: f32) -> vec4f {
    let v: vec3f = normalize(eye.xyz - p);
    let along: f32 = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 4.0);
    let room: vec3f = duelStudio(reflect(-v, n), paper);
    let seen: vec3f = mix(room * room, room, ink);
    let metal: vec3f = mix(vec3f(0.56), ink, 0.62) + vec3f(0.1 * own.x);
    let sun: f32 = max(dot(n, KEY), 0.0) * lit;
    let c: vec3f = seen * mix(metal, vec3f(1.0), along) * (0.62 + 0.38 * lit) + ink * (0.1 + 0.3 * sun);
    return vec4f(duelAir(c + duelWarm(p, n, ink, 1.0, own.y), p, eye, paper), min(own.y * 0.4, 1.0));
}`,
    /** The inner stream, brushed metal: a soft light under a hard one. */
    duelBrass: `
fn duelBrass(p: vec3f, n: vec3f, eye: vec4f, own: vec3f, lit: f32, ink: vec3f, paper: vec3f, t: f32) -> vec4f {
    let v: vec3f = normalize(eye.xyz - p);
    let bright: f32 = dot(duelStudio(reflect(-v, n), paper), vec3f(0.34, 0.5, 0.16));
    let sun: f32 = max(dot(n, KEY), 0.0) * lit;
    let low: vec3f = mix(ink * vec3f(0.52, 0.3, 0.2), paper * 0.85, 0.35 - 0.35 * n.y);
    let c: vec3f = mix(low, ink * (0.94 + 0.06 * own.x), clamp(sun * 0.95 + 0.18, 0.0, 1.0)) + mix(ink, vec3f(1.0), 0.5) * bright * bright * 0.5;
    return vec4f(duelAir(c + duelWarm(p, n, ink, 2.0, own.y), p, eye, paper), min(own.y * 0.4, 1.0));
}`,
    /** The sparks: hot, so without a shadow side, and flickering. */
    duelSpark: `
fn duelSpark(p: vec3f, n: vec3f, eye: vec4f, own: vec3f, lit: f32, ink: vec3f, paper: vec3f, t: f32) -> vec4f {
    let beat: f32 = 0.75 + 0.25 * sin(t * (3.0 + own.x * 5.0) + own.x * 40.0);
    let facing: f32 = clamp(dot(n, normalize(eye.xyz - p)) * 1.3, 0.0, 1.0);
    return vec4f(mix(vec3f(1.0, 0.62, 0.16), ink, facing) * beat + vec3f(0.12), 1.0);
}`,
    /** The slabs, lacquered. */
    duelLacquer: `
fn duelLacquer(p: vec3f, n: vec3f, eye: vec4f, own: vec3f, lit: f32, ink: vec3f, paper: vec3f, t: f32) -> vec4f {
    let v: vec3f = normalize(eye.xyz - p);
    let along: f32 = 0.05 + 0.95 * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);
    let room: vec3f = duelStudio(reflect(-v, n), paper);
    let seen: vec3f = mix(room * room, room, ink);
    let sun: f32 = max(dot(n, KEY), 0.0) * lit;
    let body: vec3f = mix(ink * 0.8 + paper * vec3f(0.03, 0.02, 0.02), ink * 1.05 + vec3f(0.03, 0.022, 0.022), sun);
    return vec4f(duelAir(mix(body, seen, along * (0.55 + 0.45 * lit)), p, eye, paper), 0.0);
}`,
    /** A rail is a line of light. `own`: how far around it, how far around its bar, and which rail. */
    duelRailLight: `
fn duelRailLight(p: vec3f, n: vec3f, eye: vec4f, own: vec3f, lit: f32, ink: vec3f, paper: vec3f, t: f32) -> vec4f {
    let pulse: f32 = duelPulse(own.x, floor(own.z + 0.5), t);
    return vec4f(mix(vec3f(1.0, 0.6, 0.26), vec3f(1.0, 0.97, 0.88), clamp(pulse * 1.6, 0.0, 1.0)), 0.35 + 0.65 * pulse);
}`,
    /** The floor: paper, a dial drawn on it in a darker orange, and shadows. */
    duelFloor: `
fn duelFloor(p: vec3f, n: vec3f, eye: vec4f, own: vec3f, lit: f32, ink: vec3f, paper: vec3f, t: f32) -> vec4f {
    let r: f32 = length(p.xz);
    let fine: f32 = length(fwidth(p.xz));
    let tick: f32 = abs(fract(atan2(p.z, p.x) / 6.2832 * 120.0) - 0.5) / 120.0 * 6.2832 * r;
    let ticks: f32 = (1.0 - smoothstep(0.012, 0.012 + fine, tick)) * step(8.9, r) * step(r, 9.35);
    let circles: f32 = 1.0 - smoothstep(0.012, 0.012 + fine, min(abs(r - 8.9), abs(r - 9.9)));
    let drawn: vec3f = mix(paper, paper * vec3f(0.8, 0.55, 1.0), max(ticks, circles) * 0.55);
    let shadow: vec3f = paper * vec3f(0.6, 0.2, 0.2) + vec3f(0.0, 0.0, 0.012);
    return vec4f(duelAir(mix(drawn, shadow, (1.0 - lit) * (1.0 - smoothstep(7.0, 15.0, r)) * 0.92), p, eye, paper), 0.0);
}`,
    /** The core's surface: which way it points. `own` is the direction from its middle. */
    duelCoreNormal: `
fn duelCoreNormal(own: vec3f, t: f32) -> vec3f {
    let d: vec3f = normalize(own);
    let slope: vec3f = duelRipple(d, t).xyz;
    return normalize(d - (slope - d * dot(slope, d)) / CORE_RADIUS);
}`,
    /** The core shows what it mirrors, darker where it is looked straight at. */
    duelCore: `
fn duelCore(p: vec3f, n: vec3f, eye: vec4f, seen: vec3f, lit: f32, paper: vec3f) -> vec4f {
    let v: vec3f = normalize(eye.xyz - p);
    let along: f32 = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0);
    let glint: f32 = pow(max(dot(n, normalize(v + KEY)), 0.0), 220.0) * lit;
    return vec4f(duelAir(seen * mix(0.8, 1.0, along) + vec3f(glint * 0.7), p, eye, paper), 0.0);
}`,

    // --- Glow -----------------------------------------------------------------------------------------------------------
    /** Four pixels of the picture: only what glows, by how much it does. */
    duelPick: `
fn duelPick(a: vec4f, b: vec4f, c: vec4f, d: vec4f) -> vec4f {
    return vec4f((a.xyz * a.w + b.xyz * b.w + c.xyz * c.w + d.xyz * d.w) * 0.25, 1.0);
}`,
    /** To a picture of half the size: the middle, and the four corners around it. */
    duelDown: `
fn duelDown(middle: vec4f, a: vec4f, b: vec4f, c: vec4f, d: vec4f) -> vec4f {
    return vec4f((middle.xyz * 4.0 + a.xyz + b.xyz + c.xyz + d.xyz) / 8.0, 1.0);
}`,
    /** Back to one of twice the size: the sums of the four nearest looks, and of the four farther ones. */
    duelUp: `
fn duelUp(near: vec4f, far: vec4f) -> vec4f { return vec4f((near.xyz * 2.0 + far.xyz) / 12.0, 1.0); }`,
    /** The glow laid over the picture, and a grain too fine to see, which keeps the soft parts from showing steps. */
    duelFinish: `
fn duelFinish(c: vec3f, glow: vec3f, at: vec2f) -> vec3f {
    let grain: f32 = fract(52.9829 * fract(dot(at, vec2f(0.06711, 0.00584)))) - 0.5;
    let bright: vec3f = clamp(glow, vec3f(0.0), vec3f(1.0));
    return vec3f(1.0) - (vec3f(1.0) - clamp(c, vec3f(0.0), vec3f(1.0))) * (vec3f(1.0) - bright) + vec3f(grain / 255.0);
}`,
} as const;

export type DuelFunction = Exclude<keyof typeof DUEL_WGSL, 'numbers'>;

const FUNCTIONS = Object.keys(DUEL_WGSL).filter((name) => name !== 'numbers') as DuelFunction[];

/** The functions that a piece of WGSL or GLSL calls, and those that these call, each after those it uses. */
export function duelFunctions(code: string): DuelFunction[] {
    const found = new Set<DuelFunction>();
    const search = (text: string) => {
        for (const name of FUNCTIONS) {
            if (found.has(name) || !new RegExp(`\\b${name}\\(`).test(text)) continue;
            found.add(name);
            search(DUEL_WGSL[name]);
        }
    };
    search(code);
    return FUNCTIONS.filter((name) => found.has(name));
}

/** The part of the text that a shader needs. */
export const duelText = (code: string): string => [DUEL_WGSL.numbers, ...duelFunctions(code).map((name) => DUEL_WGSL[name])].join('\n');

export interface DuelMaterial {
    /** The function of the text that gives the colour. */
    shade: DuelFunction;
    /** Which of the inks it gets. */
    ink: number;
    /** How often it looks into the sun's shadow map: not at all, once, or once at each of `SUN_TAPS`. */
    taps: 0 | 1 | 5;
    /** Whether it points where its facets do; if not, upwards. */
    facets: boolean;
}

/** What every view shows, in the order it is drawn. The core comes before all of it, where it is seen at all. */
export const DUEL_MATERIALS = {
    rail: { shade: 'duelRailLight', ink: 0, taps: 0, facets: false },
    slab: { shade: 'duelLacquer', ink: 4, taps: 1, facets: true },
    shard0: { shade: 'duelPorcelain', ink: 0, taps: 1, facets: true },
    shard1: { shade: 'duelChrome', ink: 1, taps: 1, facets: true },
    shard2: { shade: 'duelBrass', ink: 2, taps: 1, facets: true },
    shard3: { shade: 'duelSpark', ink: 3, taps: 0, facets: true },
    floor: { shade: 'duelFloor', ink: 0, taps: 5, facets: false },
} as const satisfies Record<string, DuelMaterial>;
export type DuelMaterialName = keyof typeof DUEL_MATERIALS;

/** Where the floor looks into the shadow map around a point, in its pixels: the edges of the shadows get soft. */
export const SUN_TAPS = [[0, 0], [1.6, 0.6], [-0.6, 1.6], [-1.6, -0.6], [0.6, -1.6]] as const;
