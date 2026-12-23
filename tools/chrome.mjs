/**
 * Starts and drives headless Chrome for the tools in this folder. No dependencies.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Where Chrome installs itself. CHROME_PATH names another. */
const CHROME = {
    win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
};

export const delay = (ms) => new Promise((r) => setTimeout(r, ms));

export const freePort = () =>
    new Promise((resolvePort, reject) => {
        const s = createNetServer();
        s.once('error', reject);
        s.listen(0, '127.0.0.1', () => {
            const addr = s.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            s.close(() => resolvePort(port));
        });
    });

/**
 * A headless Chrome of its own, with its own profile, driven over the DevTools protocol. Of a laptop's two graphics cards
 * Chrome picks the built-in one by itself; with `gpu` 'nvidia' or 'discrete' it takes the other. `onNewDocument` runs in
 * every page before the page's own scripts. `scale` makes a screen of that many pixels to one CSS pixel, as a display
 * set to 125 % is: boxes and type snap to its pixels, while an emulated `deviceScaleFactor` snaps them to CSS pixels.
 */
export async function openChrome(width, height, gpu, onNewDocument = '', scale = 0) {
    const port = await freePort();
    const profile = await mkdtemp(join(tmpdir(), `flarelink-${gpu}-`));
    const chromePath = process.env.CHROME_PATH || CHROME[process.platform] || 'google-chrome';
    const extraFlags = gpu === 'nvidia' || gpu === 'discrete' ? ['--force_high_performance_gpu'] : [];
    if (scale > 0) extraFlags.push(`--force-device-scale-factor=${scale}`);
    const child = spawn(
        chromePath,
        [
            '--headless=new',
            '--no-first-run',
            '--no-default-browser-check',
            '--enable-unsafe-webgpu',
            ...extraFlags,
            `--remote-debugging-port=${port}`,
            `--user-data-dir=${profile}`,
            `--window-size=${width},${height}`,
            'about:blank',
        ],
        { stdio: 'ignore' },
    );

    let tabs;
    for (let i = 0; i < 60 && !tabs; i++) {
        try {
            tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        } catch {
            await delay(200);
        }
    }
    if (!tabs?.length) {
        child.kill();
        throw new Error(`Chrome debugger did not respond on port ${port}`);
    }

    const pageTab = tabs.find((t) => t.type === 'page');
    const ws = new WebSocket(pageTab.webSocketDebuggerUrl);
    await new Promise((resolveOpen, reject) => {
        ws.addEventListener('open', resolveOpen, { once: true });
        ws.addEventListener('error', reject, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    const errors = [];
    const requests = [];

    ws.addEventListener('message', ({ data }) => {
        const msg = JSON.parse(String(data));
        if (msg.id) {
            const h = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) h?.reject(new Error(`${h.method}: ${JSON.stringify(msg.error)}`));
            else h?.resolve(msg.result);
        }
        if (msg.method === 'Runtime.exceptionThrown') {
            errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
        }
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
            errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
        }
        // What the browser itself complains about: a file that is missing, or one the page's policy forbids
        if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
            errors.push(`${msg.params.entry.text} ${msg.params.entry.url ?? ''}`.trim());
        }
        if (msg.method === 'Network.requestWillBeSent') {
            requests.push(msg.params.request.url);
        }
    });

    const send = (method, params = {}) =>
        new Promise((resolveSend, reject) => {
            const id = ++seq;
            pending.set(id, { resolve: resolveSend, reject, method });
            ws.send(JSON.stringify({ id, method, params }));
        });

    await send('Runtime.enable');
    await send('Log.enable');
    await send('Page.enable');
    await send('Network.enable');
    // A window without a screen never has the focus, and without it no focus event is told
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    if (onNewDocument) await send('Page.addScriptToEvaluateOnNewDocument', { source: onNewDocument });
    if (scale === 0) {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    }

    const evaluate = async (expression) => {
        const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
        }
        return res.result.value;
    };

    const goto = async (url) => {
        errors.length = 0;
        requests.length = 0;
        const loaded = new Promise((r) => {
            const onMsg = ({ data }) => {
                const msg = JSON.parse(String(data));
                if (msg.method === 'Page.loadEventFired') {
                    ws.removeEventListener('message', onMsg);
                    r();
                }
            };
            ws.addEventListener('message', onMsg);
        });
        await send('Page.navigate', { url });
        await loaded;
        await evaluate('document.fonts.ready');
        await delay(200);
    };

    /** The visible page as an image, written to `path`. `options` go to Page.captureScreenshot. */
    const shot = async (path, options = { format: 'png' }) => {
        const { data } = await send('Page.captureScreenshot', options);
        const buf = Buffer.from(data, 'base64');
        await writeFile(path, buf);
        return buf;
    };

    const close = async () => {
        ws.close();
        child.kill();
        await delay(250);
        await rm(profile, { recursive: true, force: true }).catch(() => {});
    };

    return { send, evaluate, goto, shot, close, errors, requests };
}
