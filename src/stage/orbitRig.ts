/**
 * Mouse, touch, trackpad and keys for an `OrbitCameraController`. It listens on the box around the canvas: a new renderer brings
 * a canvas of its own, and a drag must not end with the old one.
 */

import type { OrbitCameraController } from '../core/orbitCamera.ts';

export interface OrbitRigOptions {
    rotateSpeed?: number;
    zoomSpeed?: number;
    onInteract?: () => void;
}

export interface OrbitRigHandle {
    destroy(): void;
}

export function attachOrbitRig(
    host: HTMLElement,
    orbit: OrbitCameraController,
    opts: OrbitRigOptions = {},
): OrbitRigHandle {
    const rotateSpeed = opts.rotateSpeed ?? 0.0068;
    const zoomSpeed = opts.zoomSpeed ?? 0.0022;
    const pointers = new Map<number, { x: number; y: number }>();
    let prevPinchDist = 0;

    const pinchDist = (): number => {
        const [a, b] = Array.from(pointers.values());
        if (!a || !b) return 0;
        return Math.hypot(b.x - a.x, b.y - a.y);
    };

    const onPointerDown = (e: PointerEvent) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        // Ignore clicks on overlay buttons inside the host
        if ((e.target as HTMLElement | null)?.closest('button, a, input')) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        host.setPointerCapture?.(e.pointerId);
        orbit.setInteracting(true);
        host.dataset.orbiting = 'true';
        if (pointers.size === 2) {
            prevPinchDist = pinchDist();
        }
    };

    const onPointerMove = (e: PointerEvent) => {
        const prev = pointers.get(e.pointerId);
        if (!prev) return;

        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        prev.x = e.clientX;
        prev.y = e.clientY;

        if (pointers.size === 1) {
            orbit.rotate(dx * rotateSpeed, dy * rotateSpeed);
            if (dx !== 0 || dy !== 0) opts.onInteract?.();
        } else if (pointers.size === 2) {
            const dist = pinchDist();
            if (prevPinchDist > 0) {
                orbit.zoom((prevPinchDist - dist) * 0.025);
            }
            prevPinchDist = dist;
        }
    };

    const releasePointer = (e: PointerEvent) => {
        if (!pointers.delete(e.pointerId)) return;
        if (pointers.size < 2) prevPinchDist = 0;
        if (pointers.size === 0) {
            orbit.setInteracting(false);
            delete host.dataset.orbiting;
        }
    };

    const onWheel = (e: WheelEvent) => {
        // The wheel is the page's. Pinching on a trackpad, which arrives as a wheel with Ctrl, zooms the scene.
        if (!e.ctrlKey) return;
        e.preventDefault();
        orbit.zoom(e.deltaY * zoomSpeed);
        opts.onInteract?.();
    };

    const onDblClick = (e: MouseEvent) => {
        if ((e.target as HTMLElement | null)?.closest('button, a, input')) return;
        orbit.reset();
        opts.onInteract?.();
    };

    const onKeyDown = (e: KeyboardEvent) => {
        const step = 0.14;
        if (e.key === 'ArrowLeft') {
            e.preventDefault();
            orbit.rotate(-step, 0);
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            orbit.rotate(step, 0);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            orbit.rotate(0, -step);
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            orbit.rotate(0, step);
        } else if (e.key === '+' || e.key === '=') {
            e.preventDefault();
            orbit.zoom(-0.6);
        } else if (e.key === '-' || e.key === '_') {
            e.preventDefault();
            orbit.zoom(0.6);
        } else if (e.key === 'r' || e.key === 'R') {
            orbit.reset();
        } else {
            return;
        }
        opts.onInteract?.();
    };

    host.addEventListener('pointerdown', onPointerDown);
    host.addEventListener('pointermove', onPointerMove);
    host.addEventListener('pointerup', releasePointer);
    host.addEventListener('pointercancel', releasePointer);
    host.addEventListener('wheel', onWheel, { passive: false });
    host.addEventListener('dblclick', onDblClick);
    host.addEventListener('keydown', onKeyDown);

    return {
        destroy() {
            host.removeEventListener('pointerdown', onPointerDown);
            host.removeEventListener('pointermove', onPointerMove);
            host.removeEventListener('pointerup', releasePointer);
            host.removeEventListener('pointercancel', releasePointer);
            host.removeEventListener('wheel', onWheel);
            host.removeEventListener('dblclick', onDblClick);
            host.removeEventListener('keydown', onKeyDown);
            pointers.clear();
            delete host.dataset.orbiting;
        },
    };
}
