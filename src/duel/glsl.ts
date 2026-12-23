/**
 * WebGL has no WGSL. The benchmark's shaders are written once, in a plain part of WGSL, and this turns that part into
 * GLSL ES 3.0, so that no engine draws from a text of its own (duelLook.ts).
 *
 * What it understands: functions of vectors, matrices and numbers, `const`, `let` and `var` with their type written out,
 * numbers with a decimal point, and what both languages call the same.
 */

const TYPES: Record<string, string> = {
    f32: 'float',
    i32: 'int',
    vec2f: 'vec2',
    vec3f: 'vec3',
    vec4f: 'vec4',
    mat3x3f: 'mat3',
};

const NAMES: Record<string, string> = { dpdx: 'dFdx', dpdy: 'dFdy', atan2: 'atan' };

const typeOf = (type: string): string => {
    const known = TYPES[type.trim()];
    if (!known) throw new Error(`[flarelink duel] glsl.ts does not know the type ${type}`);
    return known;
};

export function toGlsl(wgsl: string): string {
    return wgsl
        .replace(/\bfn\s+(\w+)\s*\(([^)]*)\)\s*->\s*(\w+)/g, (_, name: string, params: string, result: string) => {
            const list = params
                .split(',')
                .filter((param) => param.trim())
                .map((param) => {
                    const [label, type] = param.split(':') as [string, string];
                    return `${typeOf(type)} ${label.trim()}`;
                });
            return `${typeOf(result)} ${name}(${list.join(', ')})`;
        })
        .replace(/\b(const|let|var)\s+(\w+)\s*:\s*(\w+)\s*=/g, (_, kind: string, name: string, type: string) =>
            `${kind === 'const' ? 'const ' : ''}${typeOf(type)} ${name} =`,
        )
        .replace(/\b(vec[234]f|mat3x3f|dpdx|dpdy|atan2)\b(?=\s*\()/g, (name) => TYPES[name] ?? NAMES[name]!);
}
