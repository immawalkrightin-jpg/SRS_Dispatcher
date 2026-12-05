// Samples the Earth texture by latitude/longitude. The image is equirectangular with the NORTH pole on its top row
// (earth_dispatcher.glb; the model used before had the south pole there).
export class EarthSampler {
    constructor(image, width = 2048, height = 1024) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0, width, height);
        this.data = ctx.getImageData(0, 0, width, height).data;
        this.width = width;
        this.height = height;
    }

    sample(lat, lon, out) {
        const w = this.width;
        const h = this.height;
        const data = this.data;
        let fx = ((lon + 180) / 360) % 1;
        if (fx < 0) fx += 1;
        fx = fx * w - 0.5;
        const fy = Math.min(1, Math.max(0, (90 - lat) / 180)) * h - 0.5;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = fx - x0;
        const ty = fy - y0;
        const xa = ((x0 % w) + w) % w;
        const xb = (xa + 1) % w;
        const ya = Math.min(h - 1, Math.max(0, y0));
        const yb = Math.min(h - 1, Math.max(0, y0 + 1));
        const i00 = (ya * w + xa) * 4;
        const i10 = (ya * w + xb) * 4;
        const i01 = (yb * w + xa) * 4;
        const i11 = (yb * w + xb) * 4;
        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;
        out.r = (data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11) / 255;
        out.g = (data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11) / 255;
        out.b = (data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11) / 255;
        return out;
    }

    /**
     * Broad biome tint: the point averaged with four points `spread` degrees away. Points that differ in water
     * content from the centre count less, so sea color does not bleed onto coasts.
     */
    sampleMacro(lat, lon, spread, out) {
        this.sample(lat, lon, out);
        const water = this.waterness(out.r, out.g, out.b);
        const tap = this.tap || (this.tap = { r: 0, g: 0, b: 0 });
        let r = out.r;
        let g = out.g;
        let b = out.b;
        let total = 1;
        for (const [dLat, dLon] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            this.sample(lat + dLat * spread, lon + dLon * spread, tap);
            const weight = 1 - Math.abs(this.waterness(tap.r, tap.g, tap.b) - water);
            r += tap.r * weight;
            g += tap.g * weight;
            b += tap.b * weight;
            total += weight;
        }
        out.r = r / total;
        out.g = g / total;
        out.b = b / total;
        return out;
    }

    waterness(r, g, b) {
        const blue = Math.min(1, Math.max(0, (b - Math.max(r, g)) / 0.1));
        const dark = Math.min(1, Math.max(0, (0.38 - r) / 0.12));
        return blue * dark;
    }
}
