/**
 * Measures the built page in headless Chrome, one renderer at a time, and checks that all three draw the same picture.
 *
 *   npm run measure [-- --gpu default,discrete] [--pieces 5000,60000,150000] [--runs 1] [--timed]
 *
 * Every run starts a browser of its own, and the renderers take turns at being first. Printed for each: how long the browser
 * worked on a frame (the middle one of 120), frames a second, how long it took to start, and how far its picture is from
 * NullGraph's. With `--timed` also the graphics card's time, which costs every renderer work of its own, so such a run is only
 * good for that. Run nothing else meanwhile, on mains, and write down card, browser and power mode with the numbers.
 *
 * `--gpu default` takes the card Chrome picks, `discrete` the faster one of a laptop that has two. The picture of each
 * renderer goes to `out/`. CHROME_PATH names another Chrome.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

import { delay, openChrome } from './chrome.mjs';

const ENGINES = ['nullgraph', 'three-webgpu', 'three-webgl'];
const [WIDTH, HEIGHT] = [1440, 900];
const root = fileURLToPath(new URL('..', import.meta.url));
const option = (name, normally) => {
    const at = process.argv.indexOf(name);
    return (at < 0 ? normally : process.argv[at + 1]).split(',').map((s) => s.trim());
};
const pieces = option('--pieces', '5000,60000,150000').map(Number);
const [runs] = option('--runs', '1').map(Number);
const timed = process.argv.includes('--timed');

const middle = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const span = (values, digits) => `${middle(values).toFixed(digits)}${values.length > 1 ? ` (${Math.min(...values).toFixed(digits)} to ${Math.max(...values).toFixed(digits)})` : ''}`;

/** Waits until `expression` holds in the page. */
async function until(browser, expression, seconds) {
    for (let i = 0; i < seconds * 10; i++) {
        if (await browser.evaluate(expression)) return;
        await delay(100);
    }
    throw new Error(`Never came true: ${expression}\n${browser.errors.join('\n')}`);
}

/** The same moment of the scene from the first camera, as the pixels of a picture 640 wide. */
const PICTURE = `(() => {
    const { width, height, data } = window.__flarelinkDuel.picture(7.3, 640);
    const flat = new OffscreenCanvas(width, height);
    flat.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
    return flat.convertToBlob({ type: 'image/png' }).then(async (blob) => {
        let text = '';
        for (const byte of new Uint8Array(await blob.arrayBuffer())) text += String.fromCharCode(byte);
        return btoa(text);
    });
})()`;
const GAP = (a, b) => `(async () => {
    const pixels = async (text) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))]));
        const ink = new OffscreenCanvas(image.width, image.height).getContext('2d');
        ink.drawImage(image, 0, 0);
        return ink.getImageData(0, 0, image.width, image.height).data;
    };
    const [a, b] = [await pixels('${a}'), await pixels('${b}')];
    let gap = 0;
    for (let i = 0; i < a.length; i++) gap += Math.abs(a[i] - b[i]);
    return gap / (a.length * 0.75);
})()`;

const server = await preview({ root, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
await mkdir(`${root}/out`, { recursive: true });
try {
    for (const gpu of option('--gpu', 'default')) {
        const found = {};
        const gaps = {};
        for (let run = 0; run < runs; run++) {
            const browser = await openChrome(WIDTH, HEIGHT, gpu);
            try {
                const pictures = {};
                await browser.goto(url);
                if (run === 0) {
                    const card = await browser.evaluate(`navigator.gpu?.requestAdapter(${gpu === 'discrete' ? "{ powerPreference: 'high-performance' }" : ''}).then((a) => a ? a.info.vendor + ' ' + a.info.architecture : 'no WebGPU')`);
                    console.log(`\n${card}, ${await browser.evaluate(`navigator.userAgent.match(/Chrome\\/\\d+/)[0]`)}, ${WIDTH}x${HEIGHT}, ${runs} run(s)${timed ? ', graphics card timed' : ''}`);
                }
                for (let turn = 0; turn < ENGINES.length; turn++) {
                    const engine = ENGINES[(turn + run) % ENGINES.length];
                    await browser.goto(`${url}/?chamber=dark&renderer=${engine}&entities=${pieces[0]}${timed ? '&timed' : ''}`);
                    await until(browser, `(window.__flarelinkDuel?.getSnapshot().framesDrawn ?? 0) > 20`, 20);
                    for (const count of pieces) {
                        await browser.evaluate(`window.__flarelinkDuel.setCount(${count})`);
                        // The first frames after a change belong to the change
                        await delay(500);
                        await browser.evaluate(`window.__flarelinkDuel.setCount(${count + 1})`);
                        await until(browser, `window.__flarelinkDuel.getSnapshot().framesMeasured >= 120`, 30);
                        const s = await browser.evaluate(`window.__flarelinkDuel.getSnapshot()`);
                        if (s.engine !== engine) throw new Error(`${engine} did not start: ${s.engine} runs`);
                        const kept = ((found[count] ??= {})[engine] ??= { work: [], fps: [], start: [], card: [] });
                        kept.work.push(s.workMs);
                        kept.fps.push(s.fps);
                        kept.start.push(s.initMs);
                        if (s.gpuMs !== null) kept.card.push(s.gpuMs);
                    }
                    await browser.evaluate(`window.__flarelinkDuel.setCount(60000)`);
                    pictures[engine] = await browser.evaluate(PICTURE);
                    await writeFile(`${root}/out/${gpu}-${engine}.png`, Buffer.from(pictures[engine], 'base64'));
                }
                for (const engine of ENGINES) (gaps[engine] ??= []).push(await browser.evaluate(GAP(pictures.nullgraph, pictures[engine])));
                if (browser.errors.length > 0) throw new Error(browser.errors.join('\n'));
            } finally {
                await browser.close();
            }
        }
        for (const count of pieces) {
            console.log(`  ${count.toLocaleString('en-US')} pieces`);
            for (const engine of ENGINES) {
                const { work, fps, start, card } = found[count][engine];
                console.log(`    ${engine.padEnd(13)} browser ${span(work, 2)} ms, ${span(fps, 0)} FPS${count === pieces[0] ? `, start ${span(start, 0)} ms` : ''}${card.length > 0 ? `, graphics card ${span(card, 1)} ms` : ''}`);
            }
        }
        console.log(`  Mean distance from NullGraph's picture, of 255 levels: ${ENGINES.slice(1).map((engine) => `${engine} ${span(gaps[engine], 3)}`).join(', ')}`);
    }
} finally {
    await server.close();
}
process.exit(0);
