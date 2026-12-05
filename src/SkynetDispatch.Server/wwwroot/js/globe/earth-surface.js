// Height of the Earth mesh above the globe radius, read from the mesh itself.
//
// earth_dispatcher.glb displaces its sphere by an elevation map, so land is up to about 3.4 scene units
// above sea level (GLOBE_RADIUS). Anything that sits on the surface (airports, scenery, the follow-view
// terrain patch) or must clear it (aircraft, route rails, hazard rings) needs that height. The vertex grid is
// regular (see EARTH_GRID_COLS/ROWS in geo.js), so the radius of every vertex is kept in a flat array and
// interpolated with the same triangle split earth.py used: each cell is cut along the diagonal from its
// east-top to its south-west vertex. The result follows the rendered triangles to within the chord sag of one
// cell (a few thousandths of a unit), which is far smaller than the clearances applied on top of it.

import { GLOBE_RADIUS as R, EARTH_GRID_COLS, EARTH_GRID_ROWS } from './geo.js';

export class EarthSurface {
    /**
     * @param {Float32Array} radii  scene-unit radius of each vertex, row-major; row 0 = latitude 90,
     *                              column 0 = longitude -180
     */
    constructor(radii, cols = EARTH_GRID_COLS, rows = EARTH_GRID_ROWS) {
        this.radii = radii;
        this.cols = cols;
        this.rows = rows;
        let max = 0;
        for (let i = 0; i < radii.length; i++) max = Math.max(max, radii[i]);
        this.maxHeight = Math.max(0, max - R);
    }

    /** Builds the sampler from the baked (scene-unit) Earth geometry, or returns null when the grid is not the expected one. */
    static fromGeometry(geometry) {
        const position = geometry.getAttribute('position');
        if (!position || position.count !== EARTH_GRID_COLS * EARTH_GRID_ROWS) return null;
        const radii = new Float32Array(position.count);
        for (let i = 0; i < position.count; i++) {
            radii[i] = Math.hypot(position.getX(i), position.getY(i), position.getZ(i));
        }
        return new EarthSurface(radii);
    }

    /** Mesh radius (scene units) at a latitude/longitude. */
    radiusAt(lat, lon) {
        const { radii, cols, rows } = this;
        let wrapped = ((lon + 180) % 360 + 360) % 360;
        const fx = (wrapped / 360) * (cols - 1);
        const fy = ((90 - Math.max(-90, Math.min(90, lat))) / 180) * (rows - 1);
        const j = Math.min(cols - 2, Math.floor(fx));
        const i = Math.min(rows - 2, Math.floor(fy));
        const tx = fx - j;
        const ty = fy - i;
        const r0 = radii[i * cols + j];
        const r1 = radii[i * cols + j + 1];
        const r2 = radii[(i + 1) * cols + j];
        const r3 = radii[(i + 1) * cols + j + 1];
        if (tx + ty <= 1) return r0 + tx * (r1 - r0) + ty * (r2 - r0);
        return r3 + (1 - tx) * (r2 - r3) + (1 - ty) * (r1 - r3);
    }

    /** Height above sea level (GLOBE_RADIUS) in scene units; never negative. */
    heightAt(lat, lon) {
        return Math.max(0, this.radiusAt(lat, lon) - R);
    }

    /** Highest mesh height within `radius` scene units of a point (centre plus two rings of eight samples). */
    padHeight(lat, lon, radius) {
        const dLat = (radius / R) * (180 / Math.PI);
        const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
        let max = this.heightAt(lat, lon);
        for (let k = 0; k < 8; k++) {
            const angle = (k * Math.PI) / 4;
            for (const f of [0.5, 1]) {
                max = Math.max(max, this.heightAt(lat + Math.sin(angle) * dLat * f, lon + (Math.cos(angle) * dLat * f) / cosLat));
            }
        }
        return max;
    }

    /** Largest height difference between the point and four neighbours `spread` scene units away. */
    relief(lat, lon, spread) {
        const dLat = (spread / R) * (180 / Math.PI);
        const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
        const here = this.heightAt(lat, lon);
        return Math.max(
            Math.abs(this.heightAt(lat + dLat, lon) - here),
            Math.abs(this.heightAt(lat - dLat, lon) - here),
            Math.abs(this.heightAt(lat, lon + dLon) - here),
            Math.abs(this.heightAt(lat, lon - dLon) - here));
    }
}
