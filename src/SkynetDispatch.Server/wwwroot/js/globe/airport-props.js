// Runway, apron, status beacon and the downloaded airport model at each airport in the follow view.
// Not surveyed layouts. The runway is deliberately long (1 unit is about 64 km) so the follow-view
// aircraft (0.35 units) has room to land. The airport model (AssetLibrary) stands beside the runway,
// beyond the aircraft's half span and no taller than MODEL_MAX_HEIGHT, so it never covers a landed
// aircraft. If the model cannot be loaded the runway, apron and beacon still mark the airport.
// The apron and model are placed using the LandMask; the runway always stays on the airport and takes
// the best on-land heading.

import * as THREE from 'three';
import { GLOBE_RADIUS as R, UNITS_PER_KM, geoToVec, localFrame, bearingVector } from './geo.js';
import { TERRAIN_LIFT } from './terrain-patch.js';
import { bakeParts } from './asset-library.js';

const SURFACE_LIFT = 0.0002;
const RUNWAY_LENGTH = 3.5 * UNITS_PER_KM;    // 3.5 km, about 0.055 units
const RUNWAY_WIDTH = 0.0038;                 // widened to suit the 4x aircraft
const RUNWAY_LIFT = 0.0003;
const USE_AIRPORT_MODEL = false;             // airport.glb stays unloaded until a lightweight version exists
const LAYOUT_SCALES = [1, 0.65, 0.45];

/** Height of the runway surface above the ground at the airport. The follow-view aircraft lands relative to this. */
export const RUNWAY_SURFACE = TERRAIN_LIFT + SURFACE_LIFT + RUNWAY_LIFT;

// Airports of broad metropolitan areas get somewhat larger town clusters around them (LandscapeProps).
export const METRO_AIRPORTS = new Set(['CAI', 'IST', 'LHR', 'CDG']);

// Flat indicators at scale 1: [along, across, lift, lengthAlong, height, widthAcross, color].
const APRON = [0, 0.13, 0.001, 0.46, 0.002, 0.08].map(v => v * RUNWAY_LENGTH).concat('#8d9399');
const BEACON_SPEC = [0.28, 0.13, 0.002, 0.012, 0.025, 0.012].map(v => v * RUNWAY_LENGTH);
const BEACON = { Closed: '#ef5b5b', alternate: '#f0b429', open: '#3fd0a0' };

// Airport model limits (scene units).
const MODEL_MAX_LENGTH = 0.6;      // along the runway
const MODEL_MAX_DEPTH = 0.35;      // away from the runway
const MODEL_MAX_HEIGHT = 0.09;
const MODEL_NEAR_EDGE = 0.2;       // distance from the runway centre line to the model's near side
const MODEL_LIFT = 0.002;
const MODEL_VISIBLE_UNITS = 12;    // models farther than this from the followed aircraft are not drawn
const MODEL_LOAD_UNITS = 8;        // the airport model is only downloaded once an airport is this close to the followed aircraft

const CENTER = new THREE.Vector3();
const UP = new THREE.Vector3();
const EAST = new THREE.Vector3();
const NORTH = new THREE.Vector3();
const DIR = new THREE.Vector3();
const SIDE = new THREE.Vector3();
const POINT = new THREE.Vector3();
const PROBE = new THREE.Vector3();
const UPL = new THREE.Vector3();
const FWDL = new THREE.Vector3();
const SIDEL = new THREE.Vector3();
const BASIS = new THREE.Matrix4();
const QUAT = new THREE.Quaternion();
const SCALE = new THREE.Vector3();

let base = R + TERRAIN_LIFT + SURFACE_LIFT; // radius of the current airport's pavement

function seeded(code) {
    let h = 2166136261;
    for (let i = 0; i < code.length; i++) h = Math.imul(h ^ code.charCodeAt(i), 16777619);
    let a = h >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function createRunwayTexture() {
    const width = 1024;
    const height = 48;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#2a2e33';
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 1400; i++) {
        const shade = 32 + Math.floor(Math.random() * 18);
        ctx.fillStyle = `rgb(${shade},${shade + 2},${shade + 5})`;
        ctx.fillRect(Math.random() * width, Math.random() * height, 2, 1);
    }
    ctx.fillStyle = '#e9edf0';
    ctx.fillRect(0, 3, width, 2);
    ctx.fillRect(0, height - 5, width, 2);
    for (let x = 90; x < width - 90; x += 56) ctx.fillRect(x, height / 2 - 1, 34, 2);
    for (const side of [0, 1]) {
        const x0 = side ? width - 40 : 12;
        for (let k = 0; k < 7; k++) ctx.fillRect(x0, 8 + k * 5, 28, 3);
        const x1 = side ? width - 200 : 172;
        ctx.fillRect(x1, 12, 22, 4);
        ctx.fillRect(x1, 32, 22, 4);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return texture;
}

function orient(point, quaternion) {
    UPL.copy(point).normalize();
    FWDL.copy(DIR).addScaledVector(UPL, -DIR.dot(UPL)).normalize();
    SIDEL.crossVectors(FWDL, UPL);
    BASIS.makeBasis(FWDL, UPL, SIDEL);
    quaternion.setFromRotationMatrix(BASIS);
}

/** World position `along`/`across` units from the current airport (CENTER, DIR, SIDE, base). */
function at(along, across, lift, out) {
    return out.copy(CENTER).multiplyScalar(base)
        .addScaledVector(DIR, along)
        .addScaledVector(SIDE, across)
        .normalize()
        .multiplyScalar(base + lift);
}

/** Size of the airport model for a template: uniform scale plus the resulting depth across the runway axis. */
function modelSize(template) {
    const { width, depth, aspect } = template.userData;
    const scale = Math.min(MODEL_MAX_LENGTH / (width || 1), MODEL_MAX_DEPTH / (depth || 1), MODEL_MAX_HEIGHT / (aspect || 0.1));
    return { scale, depth: (depth || 1) * scale };
}

export class AirportProps {
    constructor() {
        this.group = new THREE.Group();
        this.group.visible = false;
        this.airports = [];
        this.vectors = [];          // unit vector of each airport, for the model download check
        this.land = null;
        this.ground = null;         // (lat, lon) => ground height above the globe radius
        this.assets = null;         // AssetLibrary
        this.layouts = new Map();   // airport code -> { heading, side, scale } chosen for its runway
        this.models = [];           // { holder, vec }
        this.focusVec = new THREE.Vector3();
        this.focused = false;
        this.runwayMesh = null;
        this.boxMesh = null;
        this.runwayTexture = createRunwayTexture();
        this.runwayMaterial = new THREE.MeshStandardMaterial({ map: this.runwayTexture, roughness: 0.9, metalness: 0 });
        this.boxMaterial = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0.05 });
        this.runwayGeometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
        this.boxGeometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    }

    setAirports(airports) {
        this.airports = airports || [];
        this.vectors = this.airports.map(a => geoToVec(a.latitude, a.longitude, 1, new THREE.Vector3()));
        this.build();
    }

    setLand(land) {
        this.land = land;
        this.build();
    }

    setGround(ground) {
        this.ground = ground;
    }

    setAssets(assets) {
        this.assets = assets;
        this.build();
    }

    /** Only airport models near the followed aircraft are drawn, and only then is the (large) model downloaded. */
    focus(lat, lon) {
        geoToVec(lat, lon, 1, this.focusVec);
        this.focused = true;
        this.requestModel();
        this.applyFocus();
    }

    /**
     * Asks the AssetLibrary for the airport model the first time an airport is within MODEL_LOAD_UNITS of the
     * followed aircraft. Runways, aprons and beacons never wait for it; the library calls back when it is ready.
     */
    requestModel() {
        const assets = this.assets;
        if (!USE_AIRPORT_MODEL || !assets || assets.status('airport') !== 'idle') return;
        const limit = Math.cos(MODEL_LOAD_UNITS / R);
        if (this.vectors.some(vec => vec.dot(this.focusVec) >= limit)) assets.request('airport');
    }

    applyFocus() {
        if (!this.focused) return;
        const limit = Math.cos(MODEL_VISIBLE_UNITS / R);
        for (const model of this.models) model.holder.visible = model.vec.dot(this.focusVec) >= limit;
    }

    /** Runway axis (compass degrees, 0-180) generated for an airport, or null when it has none. */
    runwayHeading(code) {
        const layout = this.layouts.get(String(code));
        return layout ? layout.heading : null;
    }

    landAt(along, across) {
        if (!this.land) return false;
        at(along, across, 0, PROBE);
        const lat = Math.asin(Math.max(-1, Math.min(1, PROBE.y / PROBE.length()))) / (Math.PI / 180);
        const lon = Math.atan2(PROBE.x, PROBE.z) / (Math.PI / 180);
        return this.land.isLand(lat, lon);
    }

    /** True when the centre and the four corners of a footprint are all land. */
    footprintOnLand(along, across, sizeAlong, sizeAcross) {
        const a = sizeAlong / 2;
        const c = sizeAcross / 2;
        return this.landAt(along, across)
            && this.landAt(along - a, across - c) && this.landAt(along - a, across + c)
            && this.landAt(along + a, across - c) && this.landAt(along + a, across + c);
    }

    setAxis(heading) {
        bearingVector(heading, EAST, NORTH, DIR);
        SIDE.crossVectors(DIR, UP);
    }

    /** Picks runway heading, building side and size so that as much of the airport as possible is on land. */
    layout(start) {
        const zones = [[APRON[0], APRON[1], APRON[3], APRON[5]]];
        if (USE_AIRPORT_MODEL) zones.push([0, MODEL_NEAR_EDGE + MODEL_MAX_DEPTH / 2, MODEL_MAX_LENGTH, MODEL_MAX_DEPTH]);
        let best = { heading: start, side: 1, scale: LAYOUT_SCALES[0], score: -1 };
        for (const scale of LAYOUT_SCALES) {
            for (let k = 0; k < 18; k++) {
                const heading = (start + k * 10) % 180;
                this.setAxis(heading);
                for (const side of [1, -1]) {
                    let hit = 0;
                    let total = 0;
                    for (const t of [-0.5, -0.25, 0, 0.25, 0.5]) {
                        total++;
                        if (this.landAt(t * RUNWAY_LENGTH * scale, 0)) hit++;
                    }
                    for (const [along, across, la, ac] of zones) {
                        total++;
                        if (this.footprintOnLand(along * scale, across * side, la * scale, ac)) hit++;
                    }
                    const score = hit / total;
                    if (score > best.score) best = { heading, side, scale, score };
                    if (score === 1) return best;
                }
            }
        }
        return best;
    }

    clear() {
        for (const mesh of [this.runwayMesh, this.boxMesh]) {
            if (!mesh) continue;
            this.group.remove(mesh);
            mesh.dispose();
        }
        this.runwayMesh = null;
        this.boxMesh = null;
        // Model geometry and materials belong to the AssetLibrary; only the holders are dropped.
        for (const model of this.models) this.group.remove(model.holder);
        this.models = [];
    }

    build() {
        this.clear();
        this.layouts.clear();
        if (!this.airports.length || !this.land) return;
        const boxes = [];
        const runways = [];

        let template = null;
        let parts = null;
        try {
            if (this.assets && this.assets.airport) {
                template = this.assets.airport;
                parts = bakeParts(template);
            }
        } catch (error) {
            console.warn('The airport model could not be placed; runways stay.', error);
            parts = null;
        }

        const addBox = (along, across, lift, sizeAlong, sizeUp, sizeAcross, color) => {
            at(along, across, lift, POINT);
            orient(POINT, QUAT);
            SCALE.set(sizeAlong, sizeUp, sizeAcross);
            boxes.push({ matrix: new THREE.Matrix4().compose(POINT.clone(), QUAT.clone(), SCALE.clone()), color: new THREE.Color(color) });
        };

        for (const airport of this.airports) {
            const code = String(airport.code);
            const rand = seeded(code);
            geoToVec(airport.latitude, airport.longitude, 1, CENTER);
            localFrame(airport.latitude, airport.longitude, UP, EAST, NORTH);
            const height = this.ground ? this.ground(airport.latitude, airport.longitude) : 0;
            base = R + height + TERRAIN_LIFT + SURFACE_LIFT;
            const { heading, side, scale } = this.layout(Math.floor(rand() * 18) * 10);
            this.setAxis(heading);
            this.layouts.set(code, { heading, side, scale });

            at(0, 0, RUNWAY_LIFT, POINT);
            orient(POINT, QUAT);
            SCALE.set(RUNWAY_LENGTH * scale, 1, RUNWAY_WIDTH);
            runways.push(new THREE.Matrix4().compose(POINT.clone(), QUAT.clone(), SCALE.clone()));

            const [along, across, lift, la, up, ac, color] = APRON;
            if (this.footprintOnLand(along * scale, across * side, la * scale, ac)) {
                addBox(along * scale, across * side, lift, la * scale, up, ac, color);
            }
            const [bx, by, bl, bla, bup, bac] = BEACON_SPEC;
            const beacon = airport.status === 'Closed' ? BEACON.Closed : airport.isAlternate ? BEACON.alternate : BEACON.open;
            addBox(bx * scale, by * side, bl, bla, bup, bac, beacon);

            if (parts) {
                const size = modelSize(template);
                const holder = new THREE.Group();
                at(0, (MODEL_NEAR_EDGE + size.depth / 2) * side, MODEL_LIFT, holder.position);
                orient(holder.position, holder.quaternion);
                holder.scale.setScalar(size.scale);
                for (const part of parts) holder.add(new THREE.Mesh(part.geometry, part.material));
                this.group.add(holder);
                this.models.push({ holder, vec: CENTER.clone() });
            }
        }
        this.applyFocus();

        this.runwayMesh = new THREE.InstancedMesh(this.runwayGeometry, this.runwayMaterial, runways.length);
        runways.forEach((matrix, i) => this.runwayMesh.setMatrixAt(i, matrix));
        this.runwayMesh.instanceMatrix.needsUpdate = true;
        this.group.add(this.runwayMesh);

        if (!boxes.length) return;
        this.boxMesh = new THREE.InstancedMesh(this.boxGeometry, this.boxMaterial, boxes.length);
        boxes.forEach((box, i) => {
            this.boxMesh.setMatrixAt(i, box.matrix);
            this.boxMesh.setColorAt(i, box.color);
        });
        this.boxMesh.instanceMatrix.needsUpdate = true;
        if (this.boxMesh.instanceColor) this.boxMesh.instanceColor.needsUpdate = true;
        this.group.add(this.boxMesh);
    }

    dispose() {
        this.clear();
        this.layouts.clear();
        this.runwayGeometry.dispose();
        this.boxGeometry.dispose();
        this.runwayMaterial.dispose();
        this.boxMaterial.dispose();
        this.runwayTexture.dispose();
    }
}
