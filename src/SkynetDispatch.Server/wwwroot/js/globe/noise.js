function hash(ix, iy, iz, seed) {
    let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1442695041) + Math.imul(seed, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

function fade(t) {
    return t * t * t * (t * (t * 6 - 15) + 10);
}

function mix(a, b, t) {
    return a + (b - a) * t;
}

export function valueNoise3(x, y, z, seed = 0) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const fx = fade(x - ix);
    const fy = fade(y - iy);
    const fz = fade(z - iz);
    const x1 = ix + 1;
    const y1 = iy + 1;
    const z1 = iz + 1;
    return mix(
        mix(mix(hash(ix, iy, iz, seed), hash(x1, iy, iz, seed), fx), mix(hash(ix, y1, iz, seed), hash(x1, y1, iz, seed), fx), fy),
        mix(mix(hash(ix, iy, z1, seed), hash(x1, iy, z1, seed), fx), mix(hash(ix, y1, z1, seed), hash(x1, y1, z1, seed), fx), fy),
        fz);
}

export function fbm3(x, y, z, octaves = 4, seed = 0) {
    let sum = 0;
    let amplitude = 0.5;
    let total = 0;
    let frequency = 1;
    for (let i = 0; i < octaves; i++) {
        sum += valueNoise3(x * frequency, y * frequency, z * frequency, seed + i) * amplitude;
        total += amplitude;
        amplitude *= 0.5;
        frequency *= 2.03;
    }
    return sum / total;
}

export function ridged3(x, y, z, octaves = 4, seed = 0) {
    let sum = 0;
    let amplitude = 0.5;
    let total = 0;
    let frequency = 1;
    for (let i = 0; i < octaves; i++) {
        let n = 1 - Math.abs(valueNoise3(x * frequency, y * frequency, z * frequency, seed + i) * 2 - 1);
        n *= n;
        sum += n * amplitude;
        total += amplitude;
        amplitude *= 0.5;
        frequency *= 2.03;
    }
    return sum / total;
}

export function periodic2(x, y, period, seed = 0) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = fade(x - ix);
    const fy = fade(y - iy);
    const x0 = ((ix % period) + period) % period;
    const y0 = ((iy % period) + period) % period;
    const x1 = (x0 + 1) % period;
    const y1 = (y0 + 1) % period;
    return mix(
        mix(hash(x0, y0, 0, seed), hash(x1, y0, 0, seed), fx),
        mix(hash(x0, y1, 0, seed), hash(x1, y1, 0, seed), fx),
        fy);
}

export function smoothstep(edge0, edge1, x) {
    const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}
