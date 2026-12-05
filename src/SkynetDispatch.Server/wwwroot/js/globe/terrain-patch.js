import * as THREE from 'three';
import { GLOBE_RADIUS as R, geoToVec } from './geo.js';
import { fbm3, ridged3, smoothstep } from './noise.js';
import { createTerrainMaterial } from './terrain-material.js';

export const TERRAIN_LIFT = 0.12;
export const AIRPORT_FLAT_RADIUS = 2.4;
export const RELIEF_UNITS = 0.34;

const DEG = Math.PI / 180;
const STEP_DEG = 0.05;
const RADIUS_UNITS = 7;
const RECENTER_UNITS = 2.2;
const FADE_START = 0.72;
export const AIRPORT_FLAT_BLEND = 1.2;
const MACRO_SPREAD_DEG = 0.12;               // averaging distance of the biome tint
const MAX_LAT = 84;
const VISIBLE_FRACTION = 0.85;
const PAD_RADIUS = 0.7;                      // runway, apron and airport model stand inside this circle
const MESH_COVER = TERRAIN_LIFT - 0.02;      // the patch may sit this far below the Earth mesh and still cover it

function unitsBetween(a, b) {
    return Math.acos(Math.min(1, Math.max(-1, a.dot(b)))) * R;
}

export class TerrainPatch {
    /** @param {{uSunDirection: object, uCityMap: object}} uniforms shared sun and city-light uniforms */
    constructor(uniforms) {
        this.group = new THREE.Group();
        this.group.visible = false;
        this.material = createTerrainMaterial(uniforms);
        this.mesh = null;
        this.sampler = null;
        this.surface = null;        // EarthSurface: height of the Earth mesh under the patch
        this.rawAirports = [];
        this.airports = [];         // { vec, height }: unit vector and Earth-mesh height of each airport
        this.center = new THREE.Vector3();
        this.hasCenter = false;
        this.job = null;
        this.vertex = new THREE.Vector3();
        this.probe = new THREE.Vector3();
        this.tint = new THREE.Color();
        this.pixel = { r: 0, g: 0, b: 0 };
        this.groundOut = { base: 0, flat: 1 };
        this.cutout = null;         // (lat, lon) => 0..1 multiplier of the generated relief (0 under curated scenery)
        this.centerLat = 0;
        this.centerLon = 0;
    }

    /** Sets the relief cutout and rebuilds the patch in place (the old mesh stays visible until the new one is ready). */
    setCutout(cutout) {
        this.cutout = cutout;
        if (this.hasCenter && !this.job) this.begin(this.centerLat, this.centerLon);
    }

    setSampler(sampler) {
        this.sampler = sampler;
        this.invalidate();
    }

    /** The patch rides on the Earth mesh: every vertex is lifted by the mesh height at its position. */
    setSurface(surface) {
        this.surface = surface;
        this.rebuildAirports();
        this.invalidate();
    }

    setAirports(airports) {
        this.rawAirports = airports || [];
        this.rebuildAirports();
        this.invalidate();
    }

    rebuildAirports() {
        this.airports = this.rawAirports.map(a => ({
            vec: geoToVec(a.latitude, a.longitude, 1, new THREE.Vector3()),
            // The highest mesh point under the airport, so the Earth mesh never pokes through the runway.
            height: this.surface ? this.surface.padHeight(a.latitude, a.longitude, PAD_RADIUS) : 0
        }));
    }

    /**
     * Height of the ground under a point, above the globe radius, before this patch's own generated relief.
     * It follows the Earth mesh, except around an airport, where it blends to the airport's own height so the
     * runway and the airport model stand on level ground. `flat` is 0 on the airport and 1 away from it.
     * Returns a shared object; read it before the next call.
     */
    ground(v, lat, lon, airports = this.airports) {
        const mesh = this.surface ? this.surface.heightAt(lat, lon) : 0;
        let base = mesh;
        let flat = 1;
        let anchor = null;
        for (const airport of airports) {
            const d = unitsBetween(v, airport.vec);
            const f = smoothstep(AIRPORT_FLAT_RADIUS, AIRPORT_FLAT_RADIUS + AIRPORT_FLAT_BLEND, d);
            if (f < flat) {
                flat = f;
                anchor = airport;
            }
        }
        if (anchor) base += (anchor.height - base) * (1 - flat);
        base = Math.max(base, mesh - MESH_COVER); // flattening never sinks the patch under a nearby mountain
        this.groundOut.base = base;
        this.groundOut.flat = flat;
        return this.groundOut;
    }

    invalidate() {
        this.job = null;
        this.hasCenter = false;
        if (this.mesh) this.mesh.visible = false;
    }

    update(lat, lon, show, budgetMs = 4) {
        this.group.visible = show;
        if (!show) {
            this.job = null;
            return;
        }
        if (!this.sampler) return;
        geoToVec(lat, lon, 1, this.probe);
        // A half-built patch for somewhere far away (the followed aircraft changed) is abandoned.
        if (this.job && unitsBetween(this.probe, this.job.center) > RADIUS_UNITS * VISIBLE_FRACTION) this.job = null;
        const drift = this.hasCenter ? unitsBetween(this.probe, this.center) : Infinity;
        if (!this.job && drift > RECENTER_UNITS) this.begin(lat, lon);
        if (this.mesh) this.mesh.visible = this.hasCenter && drift < RADIUS_UNITS * VISIBLE_FRACTION;
        if (this.job) this.advance(budgetMs);
    }

    begin(lat, lon) {
        this.centerLat = lat;
        this.centerLon = lon;
        const clampedLat = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
        const arc = (RADIUS_UNITS / R) / DEG;
        const lonSpan = arc / Math.max(0.2, Math.cos(clampedLat * DEG));
        const stride = Math.abs(clampedLat) > 72 ? 4 : Math.abs(clampedLat) > 55 ? 2 : 1;
        const latFrom = Math.ceil((clampedLat - arc) / STEP_DEG);
        const latTo = Math.floor((clampedLat + arc) / STEP_DEG);
        const lonFrom = Math.ceil((lon - lonSpan) / (STEP_DEG * stride));
        const lonTo = Math.floor((lon + lonSpan) / (STEP_DEG * stride));
        const rows = latTo - latFrom + 1;
        const cols = lonTo - lonFrom + 1;
        const center = geoToVec(lat, lon, 1, new THREE.Vector3());
        const reach = RADIUS_UNITS + AIRPORT_FLAT_RADIUS + AIRPORT_FLAT_BLEND;
        this.job = {
            latFrom,
            lonFrom,
            rows,
            cols,
            stride,
            row: 0,
            center,
            airports: this.airports.filter(a => unitsBetween(a.vec, center) < reach),
            positions: new Float32Array(rows * cols * 3),
            colors: new Float32Array(rows * cols * 4),
            surface: new Float32Array(rows * cols * 2)   // land, relief
        };
    }

    advance(budgetMs) {
        const job = this.job;
        const deadline = performance.now() + budgetMs;
        while (job.row < job.rows) {
            this.fillRow(job, job.row);
            job.row++;
            if (performance.now() >= deadline) break;
        }
        if (job.row >= job.rows) this.finish(job);
    }

    relief(v) {
        const broad = fbm3(v.x * 5 + 3.1, v.y * 5 + 1.7, v.z * 5 + 9.2, 3, 11);
        const hills = fbm3(v.x * 90, v.y * 90, v.z * 90, 4, 23);
        const ridges = ridged3(v.x * 28 + 5, v.y * 28 + 5, v.z * 28 + 5, 4, 37);
        const fine = fbm3(v.x * 330, v.y * 330, v.z * 330, 2, 41);
        const mountains = smoothstep(0.42, 0.72, broad);
        const raw = hills * 0.38 + ridges * 0.6 * mountains + fine * 0.08;
        const shaped = Math.min(1, Math.max(0, raw - 0.28) / 0.72);
        return Math.pow(shaped, 1.35);
    }

    fillRow(job, row) {
        const v = this.vertex;
        const px = this.pixel;
        const sampler = this.sampler;
        const lat = (job.latFrom + row) * STEP_DEG;
        const lonStep = STEP_DEG * job.stride;
        for (let col = 0; col < job.cols; col++) {
            const lon = (job.lonFrom + col) * lonStep;
            const i = row * job.cols + col;
            geoToVec(lat, lon, 1, v);
            sampler.sample(lat, lon, px);
            const land = 1 - sampler.waterness(px.r, px.g, px.b);
            const ground = this.ground(v, lat, lon, job.airports);
            const base = ground.base;
            let rel = 0;
            if (land > 0.01) rel = this.relief(v) * land * ground.flat * (this.cutout ? this.cutout(lat, lon) : 1);
            const radius = R + base + TERRAIN_LIFT + rel * RELIEF_UNITS;
            // Only the broad biome tint is stored; rock, snow and fine detail come from the material.
            sampler.sampleMacro(lat, lon, MACRO_SPREAD_DEG, px);
            this.tint.setRGB(px.r, px.g, px.b, THREE.SRGBColorSpace);
            const alpha = 1 - smoothstep(RADIUS_UNITS * FADE_START, RADIUS_UNITS, unitsBetween(v, job.center));
            job.positions[i * 3] = v.x * radius;
            job.positions[i * 3 + 1] = v.y * radius;
            job.positions[i * 3 + 2] = v.z * radius;
            job.colors[i * 4] = this.tint.r;
            job.colors[i * 4 + 1] = this.tint.g;
            job.colors[i * 4 + 2] = this.tint.b;
            job.colors[i * 4 + 3] = alpha;
            job.surface[i * 2] = land;
            job.surface[i * 2 + 1] = rel;
        }
    }

    finish(job) {
        const indices = [];
        for (let r = 0; r < job.rows - 1; r++) {
            for (let c = 0; c < job.cols - 1; c++) {
                const a = r * job.cols + c;
                const b = a + 1;
                const d = a + job.cols;
                const e = d + 1;
                if (job.colors[a * 4 + 3] + job.colors[b * 4 + 3] + job.colors[d * 4 + 3] + job.colors[e * 4 + 3] <= 0) continue;
                indices.push(a, b, d, b, e, d);
            }
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(job.positions, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(job.colors, 4));
        geometry.setAttribute('aSurface', new THREE.BufferAttribute(job.surface, 2));
        geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(indices), 1));
        geometry.computeVertexNormals();
        if (this.mesh) {
            this.mesh.geometry.dispose();
            this.mesh.geometry = geometry;
        } else {
            this.mesh = new THREE.Mesh(geometry, this.material);
            this.mesh.renderOrder = 1;
            this.group.add(this.mesh);
        }
        this.center.copy(job.center);
        this.hasCenter = true;
        this.mesh.visible = true;
        this.job = null;
    }

    dispose() {
        this.job = null;
        if (this.mesh) {
            this.group.remove(this.mesh);
            this.mesh.geometry.dispose();
            this.mesh = null;
        }
        this.material.dispose();
    }
}
