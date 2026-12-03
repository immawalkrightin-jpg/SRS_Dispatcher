import * as THREE from 'three';
import { GLOBE_RADIUS as R, geoToVec } from './geo.js';
import { fbm3, ridged3, periodic2, smoothstep } from './noise.js';

export const TERRAIN_LIFT = 0.12;
export const AIRPORT_FLAT_RADIUS = 2.4;

const DEG = Math.PI / 180;
const STEP_DEG = 0.05;
const RADIUS_UNITS = 7;
const RECENTER_UNITS = 2.2;
const RELIEF_UNITS = 0.34;
const FADE_START = 0.72;
const AIRPORT_FLAT_BLEND = 1.2;
const TILES_PER_DEG = 6;
const MAX_LAT = 84;
const VISIBLE_FRACTION = 0.85;

function unitsBetween(a, b) {
    return Math.acos(Math.min(1, Math.max(-1, a.dot(b)))) * R;
}

function createDetailTexture() {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            let value = 0;
            let amplitude = 0.5;
            let total = 0;
            let frequency = 4;
            for (let octave = 0; octave < 4; octave++) {
                value += periodic2((x / size) * frequency, (y / size) * frequency, frequency, octave) * amplitude;
                total += amplitude;
                amplitude *= 0.5;
                frequency *= 2;
            }
            const shade = Math.round(185 + (value / total) * 70);
            const o = (y * size + x) * 4;
            image.data[o] = shade;
            image.data[o + 1] = shade;
            image.data[o + 2] = shade;
            image.data[o + 3] = 255;
        }
    }
    ctx.putImageData(image, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.NoColorSpace;
    texture.anisotropy = 4;
    return texture;
}

export class TerrainPatch {
    constructor() {
        this.group = new THREE.Group();
        this.group.visible = false;
        this.detail = createDetailTexture();
        this.material = new THREE.MeshStandardMaterial({
            map: this.detail,
            vertexColors: true,
            transparent: true,
            roughness: 1,
            metalness: 0
        });
        this.mesh = null;
        this.sampler = null;
        this.airports = [];
        this.center = new THREE.Vector3();
        this.hasCenter = false;
        this.job = null;
        this.vertex = new THREE.Vector3();
        this.probe = new THREE.Vector3();
        this.tint = new THREE.Color();
        this.pixel = { r: 0, g: 0, b: 0 };
    }

    setSampler(sampler) {
        this.sampler = sampler;
        this.invalidate();
    }

    setAirports(airports) {
        this.airports = (airports || []).map(a => geoToVec(a.latitude, a.longitude, 1, new THREE.Vector3()));
        this.invalidate();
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
            airports: this.airports.filter(a => unitsBetween(a, center) < reach),
            positions: new Float32Array(rows * cols * 3),
            colors: new Float32Array(rows * cols * 4),
            uvs: new Float32Array(rows * cols * 2)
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
            let rel = 0;
            let shade = 1;
            if (land > 0.01) {
                let flat = 1;
                for (let a = 0; a < job.airports.length; a++) {
                    const d = unitsBetween(v, job.airports[a]);
                    flat = Math.min(flat, smoothstep(AIRPORT_FLAT_RADIUS, AIRPORT_FLAT_RADIUS + AIRPORT_FLAT_BLEND, d));
                }
                rel = this.relief(v) * land * flat;
                shade = 0.86 + 0.28 * fbm3(v.x * 260, v.y * 260, v.z * 260, 2, 7);
            }
            const radius = R + TERRAIN_LIFT + rel * RELIEF_UNITS;
            const rock = smoothstep(0.35, 0.8, rel) * 0.55;
            const snow = smoothstep(0.78, 0.96, rel);
            let r = px.r * shade;
            let g = px.g * shade;
            let b = px.b * shade;
            r += (0.46 - r) * rock;
            g += (0.44 - g) * rock;
            b += (0.41 - b) * rock;
            r += (0.93 - r) * snow;
            g += (0.94 - g) * snow;
            b += (0.96 - b) * snow;
            this.tint.setRGB(Math.min(1, r), Math.min(1, g), Math.min(1, b), THREE.SRGBColorSpace);
            const alpha = 1 - smoothstep(RADIUS_UNITS * FADE_START, RADIUS_UNITS, unitsBetween(v, job.center));
            job.positions[i * 3] = v.x * radius;
            job.positions[i * 3 + 1] = v.y * radius;
            job.positions[i * 3 + 2] = v.z * radius;
            job.colors[i * 4] = this.tint.r;
            job.colors[i * 4 + 1] = this.tint.g;
            job.colors[i * 4 + 2] = this.tint.b;
            job.colors[i * 4 + 3] = alpha;
            job.uvs[i * 2] = lon * TILES_PER_DEG;
            job.uvs[i * 2 + 1] = lat * TILES_PER_DEG;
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
        geometry.setAttribute('uv', new THREE.BufferAttribute(job.uvs, 2));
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
        this.detail.dispose();
    }
}
