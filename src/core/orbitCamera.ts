/**
 * A damped camera that circles a point. The benchmark keeps one for all its renderers, so the view stays when they change.
 * No page and no graphics card in here, so that it runs under Node.
 */

export interface OrbitCameraOptions {
    target?: [number, number, number];
    distance?: number;
    azimuth?: number;
    polar?: number;
    minDistance?: number;
    maxDistance?: number;
    minPolar?: number;
    maxPolar?: number;
    autoOrbitSpeed?: number;
    /** Left alone, the camera sways to and fro at this pace instead of going around: seconds for once there and back. */
    swaySeconds?: number;
    damping?: number;
    idleResumeSeconds?: number;
}

export interface OrbitCameraPose {
    eye: [number, number, number];
    target: [number, number, number];
    azimuth: number;
    polar: number;
    distance: number;
}

function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}

export class OrbitCameraController {
    private readonly initialTarget: [number, number, number];
    private readonly initialDistance: number;
    private readonly initialAzimuth: number;
    private readonly initialPolar: number;
    private readonly minDistance: number;
    private readonly maxDistance: number;
    private readonly minPolar: number;
    private readonly maxPolar: number;
    private readonly autoOrbitSpeed: number;
    private readonly swaySeconds: number;
    private readonly damping: number;
    private readonly idleResumeSeconds: number;

    public target: [number, number, number];
    private targetAzimuth: number;
    private targetPolar: number;
    private targetDistance: number;

    private currentAzimuth: number;
    private currentPolar: number;
    private currentDistance: number;

    private interacting = false;
    private idleElapsed = 99;
    private swayed = 0;

    constructor(opts: OrbitCameraOptions = {}) {
        const t = opts.target ?? [0, 0, 0];
        this.initialTarget = [t[0], t[1], t[2]];
        this.target = [t[0], t[1], t[2]];

        this.minDistance = opts.minDistance ?? 4.5;
        this.maxDistance = opts.maxDistance ?? 26;
        this.minPolar = opts.minPolar ?? 0.18;
        this.maxPolar = opts.maxPolar ?? Math.PI - 0.18;
        this.autoOrbitSpeed = opts.autoOrbitSpeed ?? 0.14;
        this.swaySeconds = opts.swaySeconds ?? 0;
        this.damping = opts.damping ?? 9.5;
        this.idleResumeSeconds = opts.idleResumeSeconds ?? 3.0;

        this.initialDistance = clamp(opts.distance ?? 12.2, this.minDistance, this.maxDistance);
        this.initialAzimuth = opts.azimuth ?? 0.35;
        this.initialPolar = clamp(opts.polar ?? 1.18, this.minPolar, this.maxPolar);

        this.targetDistance = this.initialDistance;
        this.targetAzimuth = this.initialAzimuth;
        this.targetPolar = this.initialPolar;

        this.currentDistance = this.initialDistance;
        this.currentAzimuth = this.initialAzimuth;
        this.currentPolar = this.initialPolar;
    }

    public setInteracting(active: boolean): void {
        this.interacting = active;
        if (active) this.idleElapsed = 0;
    }

    public rotate(deltaAzimuth: number, deltaPolar: number): void {
        this.targetAzimuth -= deltaAzimuth;
        this.targetPolar = clamp(this.targetPolar - deltaPolar, this.minPolar, this.maxPolar);
        this.idleElapsed = 0;
    }

    public zoom(deltaDistance: number): void {
        const scale = Math.max(0.25, this.targetDistance * 0.12);
        this.targetDistance = clamp(
            this.targetDistance + deltaDistance * scale,
            this.minDistance,
            this.maxDistance,
        );
        this.idleElapsed = 0;
    }

    public reset(): void {
        this.target = [this.initialTarget[0], this.initialTarget[1], this.initialTarget[2]];
        this.targetAzimuth = this.initialAzimuth;
        this.targetPolar = this.initialPolar;
        this.targetDistance = this.initialDistance;
        this.idleElapsed = 0;
    }

    public step(dtSeconds: number): OrbitCameraPose {
        const dt = clamp(dtSeconds, 0, 0.1);

        if (!this.interacting) {
            this.idleElapsed += dt;
            if (this.autoOrbitSpeed !== 0 && this.idleElapsed >= this.idleResumeSeconds) {
                const ramp = clamp((this.idleElapsed - this.idleResumeSeconds) / 1.5, 0, 1);
                this.swayed += ramp * dt;
                const way = this.swaySeconds > 0 ? Math.cos((this.swayed / this.swaySeconds) * Math.PI * 2) : 1;
                this.targetAzimuth += this.autoOrbitSpeed * way * ramp * dt;
            }
        }

        const alpha = 1 - Math.exp(-this.damping * dt);
        this.currentAzimuth += (this.targetAzimuth - this.currentAzimuth) * alpha;
        this.currentPolar += (this.targetPolar - this.currentPolar) * alpha;
        this.currentDistance += (this.targetDistance - this.currentDistance) * alpha;

        return this.getPose();
    }

    public getPose(): OrbitCameraPose {
        const sinP = Math.sin(this.currentPolar);
        const eye: [number, number, number] = [
            this.target[0] + this.currentDistance * sinP * Math.sin(this.currentAzimuth),
            this.target[1] + this.currentDistance * Math.cos(this.currentPolar),
            this.target[2] + this.currentDistance * sinP * Math.cos(this.currentAzimuth),
        ];
        return {
            eye,
            target: [this.target[0], this.target[1], this.target[2]],
            azimuth: this.currentAzimuth,
            polar: this.currentPolar,
            distance: this.currentDistance,
        };
    }
}
