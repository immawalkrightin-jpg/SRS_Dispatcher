// Where the sun is, from simulation time. The server clock runs faster than real time (SimulationOptions.TimeScale),
// so between samples the browser advances its own copy smoothly.

import { geoToVec } from './geo.js';
import { smoothstep } from './noise.js';

const DAY_MS = 86400000;

/** World unit vector towards the sun at simulation time `simMs` (UTC milliseconds). */
export function sunDirection(simMs, out) {
    const date = new Date(simMs);
    const dayOfYear = (simMs - Date.UTC(date.getUTCFullYear(), 0, 0)) / DAY_MS;
    const hours = (((simMs % DAY_MS) + DAY_MS) % DAY_MS) / 3600000;
    const declination = -23.44 * Math.cos((2 * Math.PI * (dayOfYear + 10)) / 365); // same formula as ClimateField
    return geoToVec(declination, (12 - hours) * 15, 1, out);
}

/** 0 night .. 1 day, from the sine of the sun's elevation (dot of local up and the sun direction). */
export function daylight(elevation) {
    return smoothstep(-0.12, 0.18, elevation);
}

/** 1 with the sun on the horizon, fading to 0 away from it. */
export function twilight(elevation) {
    const t = elevation / 0.13;
    return Math.exp(-t * t);
}

export class SunClock {
    constructor(rate = 60) {
        this.rate = rate;               // simulated milliseconds per real millisecond
        this.baseSim = Date.now();
        this.baseReal = performance.now();
        this.reference = null;          // earlier sample, used to measure the rate
    }

    now() {
        return this.baseSim + (performance.now() - this.baseReal) * this.rate;
    }

    sync(simMs) {
        if (!Number.isFinite(simMs)) return;
        const real = performance.now();
        if (!this.reference) {
            this.reference = { sim: simMs, real };
        } else if (real - this.reference.real > 5000) {
            const rate = (simMs - this.reference.sim) / (real - this.reference.real);
            if (rate >= 0 && rate <= 3600) this.rate = rate; // a server restart gives nonsense once; ignore it
            this.reference = { sim: simMs, real };
        }
        this.baseSim = simMs;
        this.baseReal = real;
    }
}
