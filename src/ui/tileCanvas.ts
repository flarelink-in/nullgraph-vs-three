/**
 * Cuts a picture of a piece of the page into squares and draws them on their way. Used
 * at three sizes: buttons, the duel's stage when the engine changes, and the sheets of the recognition section.
 */

import { tileGone, tilePose, type TilePose } from '../core/tileWave.ts';

/** Everything in here is measured in the pixels of the canvas that shows the squares. */
export interface TileCut {
    /** The picture that comes apart. */
    skin: HTMLCanvasElement;
    /** The part of it that is cut. */
    left: number;
    top: number;
    width: number;
    height: number;
    columns: number;
    rows: number;
    /** Where the first square comes loose. */
    from: { x: number; y: number };
}

/** Side of a square on something as large as the window, in CSS pixels: sixteen across a desktop, six across a phone. */
export const TILE = (width: number): number => Math.max(64, width / 16);

const pose: TilePose = { scale: 1, turn: 0, away: 0, up: 0 };

/** A number of its own for every square, 0 to 1. */
const chance = (i: number): number => {
    const x = Math.sin(i * 127.1 + 11.7) * 43758.5453;
    return x - Math.floor(x);
};

/** As many squares of about `size` as fill the cut. */
export function cutInto(cut: TileCut, size: number): void {
    cut.rows = Math.max(1, Math.round(cut.height / size));
    cut.columns = Math.max(1, Math.round((cut.width / cut.height) * cut.rows));
}

/** Draws the squares as they are at `t`, 0 (the picture is whole) to 1 (nothing of it is left). */
export function drawTiles(ink: CanvasRenderingContext2D, cut: TileCut, t: number): void {
    const { skin, from, left, top, width, height, columns, rows } = cut;
    const w = width / columns;
    const h = height / rows;
    ink.setTransform(1, 0, 0, 1, 0, 0);
    ink.clearRect(0, 0, ink.canvas.width, ink.canvas.height);
    const reach = Math.hypot(
        Math.max(from.x - left, left + width - from.x),
        Math.max(from.y - top, top + height - from.y),
    );
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
            const i = row * columns + column;
            // Edges on whole pixels, so that squares that have not moved join without a seam
            const x0 = left + Math.round(column * w);
            const x1 = left + Math.round((column + 1) * w);
            const y0 = top + Math.round(row * h);
            const y1 = top + Math.round((row + 1) * h);
            const dx = (x0 + x1) / 2 - from.x;
            const dy = (y0 + y1) / 2 - from.y;
            const distance = Math.hypot(dx, dy) || 1;
            const gone = tileGone(t, Math.min(1, distance / reach), chance(i));
            if (gone >= 1) continue;
            if (gone <= 0) {
                ink.setTransform(1, 0, 0, 1, 0, 0);
                ink.drawImage(skin, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
                continue;
            }
            tilePose(gone, chance(i + 1000), pose);
            const way = (pose.away * w) / distance;
            const c = Math.cos(pose.turn) * pose.scale;
            const s = Math.sin(pose.turn) * pose.scale;
            ink.setTransform(c, s, -s, c, (x0 + x1) / 2 + dx * way, (y0 + y1) / 2 + dy * way - pose.up * h);
            ink.drawImage(skin, x0, y0, x1 - x0, y1 - y0, (x0 - x1) / 2, (y0 - y1) / 2, x1 - x0, y1 - y0);
        }
    }
}

/** Where a skin lies on the screen: its scale and the screen pixel of its corner. */
export interface SkinView {
    ratio: number;
    originX: number;
    originY: number;
}

/**
 * Paints an element and what is in it as they stand on the screen: boxes, borders, words, icons and canvases, which is
 * all this page is made of. Browsers put boxes and baselines on whole pixels of the screen, so the painting is laid on
 * the same grid, or the element would jump when it takes over.
 */
export function paintElement(ink: CanvasRenderingContext2D, el: Element, view: SkinView, alpha = 1): void {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || box.width <= 1 || box.height <= 1) return;
    alpha *= Number(style.opacity);
    ink.globalAlpha = alpha;
    if (el instanceof SVGSVGElement) return paintIcon(ink, el, box, view);
    if (el instanceof HTMLCanvasElement) {
        const { ratio, originX, originY } = view;
        ink.drawImage(el, box.left * ratio - originX, box.top * ratio - originY, box.width * ratio, box.height * ratio);
        return;
    }
    paintBox(ink, style, box, view);
    for (const node of el.childNodes) {
        if (node instanceof Element) paintElement(ink, node, view, alpha);
        else if (node instanceof Text) paintWords(ink, node, style, view);
        ink.globalAlpha = alpha;
    }
}

function paintBox(ink: CanvasRenderingContext2D, style: CSSStyleDeclaration, box: DOMRect, view: SkinView): void {
    const { ratio, originX, originY } = view;
    const left = Math.round(box.left * ratio) - originX;
    const top = Math.round(box.top * ratio) - originY;
    const width = Math.round(box.right * ratio) - originX - left;
    const height = Math.round(box.bottom * ratio) - originY - top;
    const radius = Math.min(parseFloat(style.borderTopLeftRadius) * ratio || 0, height / 2, width / 2);
    ink.beginPath();
    ink.roundRect(left, top, width, height, radius);
    ink.fillStyle = style.backgroundColor;
    ink.fill();
    const line = (edge: string) => (parseFloat(edge) > 0 ? Math.max(1, Math.floor(parseFloat(edge) * ratio)) : 0);
    const [t, r, b, l] = [line(style.borderTopWidth), line(style.borderRightWidth), line(style.borderBottomWidth), line(style.borderLeftWidth)];
    if (t > 0 && t === r && r === b && b === l) {
        ink.beginPath();
        ink.roundRect(left + t / 2, top + t / 2, width - t, height - t, Math.max(0, radius - t / 2));
        ink.lineWidth = t;
        ink.strokeStyle = style.borderTopColor;
        ink.stroke();
        return;
    }
    if (t > 0) {
        ink.fillStyle = style.borderTopColor;
        ink.fillRect(left, top, width, t);
    }
    if (b > 0) {
        ink.fillStyle = style.borderBottomColor;
        ink.fillRect(left, top + height - b, width, b);
    }
}

const range = document.createRange();

function paintWords(ink: CanvasRenderingContext2D, node: Text, style: CSSStyleDeclaration, view: SkinView): void {
    const { ratio, originX, originY } = view;
    ink.fillStyle = style.color;
    const spacing = style.letterSpacing === 'normal' ? 0 : parseFloat(style.letterSpacing);
    // Word by word, so that a label on two lines is painted on two lines
    for (const word of node.data.matchAll(/\S+/g)) {
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const at = range.getBoundingClientRect();
        if (at.width === 0) continue;
        const write = (size: number) => {
            ink.font = `${style.fontStyle} ${style.fontWeight} ${size}px ${style.fontFamily}`;
            if ('letterSpacing' in ink) ink.letterSpacing = `${spacing * ratio}px`;
            return ink.measureText(word[0]);
        };
        const size = parseFloat(style.fontSize);
        const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = write(size);
        // `font-size-adjust` makes the page's type a touch smaller or larger than its size says
        const wide = write(size * ratio).width;
        const drawn = wide > 0 ? (at.width * ratio) / wide : 1;
        write(size * ratio * drawn);
        // The box of a word is as high as its font, so its baseline divides that height as the font's does
        const baseline = Math.round((at.height * ascent) / (ascent + descent));
        ink.fillText(word[0], at.left * ratio - originX, Math.round((at.top + baseline) * ratio) - originY);
    }
}

function paintIcon(ink: CanvasRenderingContext2D, svg: SVGSVGElement, box: DOMRect, view: SkinView): void {
    const { ratio, originX, originY } = view;
    const sheet = svg.viewBox.baseVal;
    if (!sheet || sheet.width === 0) return;
    ink.save();
    ink.translate(box.left * ratio - originX, box.top * ratio - originY);
    ink.scale((box.width * ratio) / sheet.width, (box.height * ratio) / sheet.height);
    ink.translate(-sheet.x, -sheet.y);
    for (const path of svg.querySelectorAll('path')) {
        const own = getComputedStyle(path);
        if (own.display === 'none') continue;
        const shape = new Path2D(path.getAttribute('d') ?? '');
        if (own.fill !== 'none') {
            ink.fillStyle = own.fill;
            ink.fill(shape);
        }
        if (own.stroke !== 'none') {
            ink.strokeStyle = own.stroke;
            ink.lineWidth = parseFloat(own.strokeWidth) || 1;
            ink.lineCap = own.strokeLinecap as CanvasLineCap;
            ink.lineJoin = own.strokeLinejoin as CanvasLineJoin;
            ink.stroke(shape);
        }
    }
    ink.restore();
}
