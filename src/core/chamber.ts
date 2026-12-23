/**
 * Pure two-state color-scheme state machine for the Obsidian / Ceramic Dual-Chamber toggle
 *.
 * Imports no DOM and no GPU types so it runs headlessly under `node --test`.
 */

export type ChamberMode = 'dark' | 'light';
export type StoredScheme = ChamberMode | null;
export type MetaScheme = 'light dark' | ChamberMode;

export const CHAMBER_EVENT = 'flarelink:chamber';

export interface ChamberEventDetail {
    rendered: ChamberMode;
    immediate: boolean;
}

export interface ChamberTransition {
    /** Value to persist in localStorage (`null` means remove key and follow system). */
    stored: StoredScheme;
    /** Value to write to `<meta name="color-scheme">`. */
    meta: MetaScheme;
    /** Effective chamber currently rendered on screen. */
    rendered: ChamberMode;
}

/** Parse a raw value from localStorage or URL into a valid StoredScheme. */
export function parseStoredScheme(raw: string | null | undefined): StoredScheme {
    if (raw === 'dark' || raw === 'light') return raw;
    return null;
}

/** Resolve which chamber is actually rendered given an optional stored override and OS preference. */
export function resolveRenderedChamber(stored: StoredScheme, system: ChamberMode): ChamberMode {
    return stored ?? system;
}

/** Map a stored override (or null for system) to the `<meta name="color-scheme">` content value. */
export function toMetaScheme(stored: StoredScheme): MetaScheme {
    return stored ?? 'light dark';
}

/**
 * Compute the next state when the user clicks the chamber toggle:
 * 1. Target = opposite of currently *rendered* chamber.
 * 2. If target differs from the current OS preference, store it literally.
 * 3. If target matches the current OS preference, remove the stored value so the site
 *    returns to following system changes instead of invisibly pinning.
 */
export function nextChamberState(stored: StoredScheme, system: ChamberMode): ChamberTransition {
    const renderedNow = resolveRenderedChamber(stored, system);
    const target: ChamberMode = renderedNow === 'dark' ? 'light' : 'dark';
    const nextStored: StoredScheme = target === system ? null : target;
    return {
        stored: nextStored,
        meta: toMetaScheme(nextStored),
        rendered: target,
    };
}
