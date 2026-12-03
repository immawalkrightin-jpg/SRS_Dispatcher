// Generated runway, terminal buildings and a few low surrounding buildings at each airport.
// Visual placeholders, not surveyed layouts. The runway is deliberately long (1 unit is about 64 km)
// so the follow-view aircraft (0.35 units) has room to land, but everything else stays small and
// low: nothing beside the runway rises above the aircraft's wings, and the scatter around the
// airport is sparse. Everything is placed only where the LandMask reports land, except the runway,
// which always stays on the airport and takes the best on-land heading.

import * as THREE from 'three';
import { GLOBE_RADIUS as R, geoToVec, localFrame, bearingVector } from './geo.js';
import { TERRAIN_LIFT } from './terrain-patch.js';

const SURFACE_LIFT = 0.004;
const BASE = R + TERRAIN_LIFT + SURFACE_LIFT;
const RUNWAY_LENGTH = 1.0;
const RUNWAY_WIDTH = 0.045;
const RUNWAY_LIFT = 0.012;
const BUILDING_LIFT = 0.004;
const LAYOUT_SCALES = [1, 0.65, 0.45];

/** Height of the runway surface above the globe radius. The follow-view aircraft lands relative to this. */
export const RUNWAY_SURFACE = TERRAIN_LIFT + SURFACE_LIFT + RUNWAY_LIFT;

// Airports of broad metropolitan areas get a few more surrounding buildings. Everywhere else stays open.
export const METRO_AIRPORTS = new Set(['CAI', 'IST', 'LHR', 'CDG']);
const METRO = METRO_AIRPORTS;
const SCATTER_METRO = 8;
const SCATTER_DEFAULT = 3;
const SCATTER_INNER = 0.65;
const SCATTER_OUTER = 1.2;
const SCATTER_MARGIN = 0.05;   // clearance (units) that must also be land around a scattered building
const SCATTER_FOOTPRINT = [0.012, 0.022];
const SCATTER_HEIGHT = [0.004, 0.011];
const APPROACH_HALF_WIDTH = 0.22;                  // no scatter this close to the runway line...
const APPROACH_HALF_LENGTH = RUNWAY_LENGTH / 2 + 0.35; // ...or this close to its ends
const PALETTE = ['#d9cdb8', '#c4c9cf', '#e8e4dc', '#b9a58b', '#9aa4ad', '#cfc3a9'];
const BEACON = { Closed: '#ef5b5b', alternate: '#f0b429', open: '#3fd0a0' };

// Core layout at scale 1: [along, across, lift, lengthAlong, height, widthAcross, color].
// The follow-view 787 has a half span of about 0.19 units, so everything taller than the apron sits
// beyond 0.22 across; the tallest piece (beacon top) stays below the wings of an aircraft on the runway.
const CORE = [
    [0, 0.20, 0.001, 0.46, 0.002, 0.10, '#8d9399'],             // apron
    [0, 0.30, BUILDING_LIFT, 0.26, 0.014, 0.04, '#dfe5ea'],     // terminal
    [0, 0.25, BUILDING_LIFT, 0.03, 0.008, 0.06, '#cfd6dc'],     // pier
    [-0.30, 0.40, BUILDING_LIFT, 0.10, 0.02, 0.07, '#a9b2ba'],  // hangar
    [0.30, 0.40, BUILDING_LIFT, 0.10, 0.02, 0.07, '#a9b2ba'],   // hangar
    [0.22, 0.27, BUILDING_LIFT, 0.012, 0.02, 0.012, '#d7dde2']  // tower
];
const BEACON_SPEC = [0.22, 0.27, BUILDING_LIFT + 0.02, 0.02, 0.008, 0.02];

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

/** World position `along`/`across` units from the current airport (CENTER, DIR, SIDE). */
function at(along, across, lift, out) {
    return out.copy(CENTER).multiplyScalar(BASE)
        .addScaledVector(DIR, along)
        .addScaledVector(SIDE, across)
        .normalize()
        .multiplyScalar(BASE + lift);
}

export class AirportProps {
    constructor() {
        this.group = new THREE.Group();
        this.group.visible = false;
        this.airports = [];
        this.land = null;
        this.layouts = new Map();   // airport code -> { heading, scale } chosen for its runway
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
        this.build();
    }

    setLand(land) {
        this.land = land;
        this.build();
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

    /** True when the centre and the four corners (plus margin) of a footprint are all land. */
    footprintOnLand(along, across, sizeAlong, sizeAcross, margin = 0) {
        const a = sizeAlong / 2 + margin;
        const c = sizeAcross / 2 + margin;
        return this.landAt(along, across)
            && this.landAt(along - a, across - c) && this.landAt(along - a, across + c)
            && this.landAt(along + a, across - c) && this.landAt(along + a, across + c);
    }

    setAxis(heading) {
        bearingVector(heading, EAST, NORTH, DIR);
        SIDE.crossVectors(DIR, UP);
    }

    /** Picks runway heading, building side and size so that as much of the airport as possible is on land. */
    layout(base) {
        let best = { heading: base, side: 1, scale: LAYOUT_SCALES[0], score: -1 };
        for (const scale of LAYOUT_SCALES) {
            for (let k = 0; k < 18; k++) {
                const heading = (base + k * 10) % 180;
                this.setAxis(heading);
                for (const side of [1, -1]) {
                    let hit = 0;
                    let total = 0;
                    for (const t of [-0.5, -0.25, 0, 0.25, 0.5]) {
                        total++;
                        if (this.landAt(t * RUNWAY_LENGTH * scale, 0)) hit++;
                    }
                    for (const spec of CORE) {
                        total++;
                        if (this.footprintOnLand(spec[0] * scale, spec[1] * scale * side, spec[3] * scale, spec[5] * scale)) hit++;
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
    }

    build() {
        this.clear();
        this.layouts.clear();
        if (!this.airports.length || !this.land) return;
        const boxes = [];
        const runways = [];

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
            const { heading, side, scale } = this.layout(Math.floor(rand() * 18) * 10);
            this.setAxis(heading);
            this.layouts.set(code, { heading, scale });

            at(0, 0, RUNWAY_LIFT, POINT);
            orient(POINT, QUAT);
            SCALE.set(RUNWAY_LENGTH * scale, 1, RUNWAY_WIDTH);
            runways.push(new THREE.Matrix4().compose(POINT.clone(), QUAT.clone(), SCALE.clone()));

            for (const [along, across, lift, la, up, ac, color] of CORE) {
                const x = along * scale;
                const y = across * scale * side;
                if (this.footprintOnLand(x, y, la * scale, ac * scale)) addBox(x, y, lift, la * scale, up, ac * scale, color);
            }
            const [bx, by, bl, bla, bup, bac] = BEACON_SPEC;
            if (this.footprintOnLand(bx * scale, by * scale * side, bla, bac)) {
                const color = airport.status === 'Closed' ? BEACON.Closed : airport.isAlternate ? BEACON.alternate : BEACON.open;
                addBox(bx * scale, by * scale * side, bl, bla, bup, bac, color);
            }

            const wanted = METRO.has(code) ? SCATTER_METRO : SCATTER_DEFAULT;
            let placed = 0;
            for (let i = 0; i < wanted * 4 && placed < wanted; i++) {
                const angle = rand() * Math.PI * 2;
                const distance = SCATTER_INNER + Math.sqrt(rand()) * (SCATTER_OUTER - SCATTER_INNER);
                const footA = SCATTER_FOOTPRINT[0] + rand() * (SCATTER_FOOTPRINT[1] - SCATTER_FOOTPRINT[0]);
                const footB = SCATTER_FOOTPRINT[0] + rand() * (SCATTER_FOOTPRINT[1] - SCATTER_FOOTPRINT[0]);
                const height = SCATTER_HEIGHT[0] + rand() * rand() * (SCATTER_HEIGHT[1] - SCATTER_HEIGHT[0]);
                const color = PALETTE[Math.floor(rand() * PALETTE.length)];
                const along = Math.cos(angle) * distance;
                const across = Math.sin(angle) * distance;
                if (Math.abs(across) < APPROACH_HALF_WIDTH && Math.abs(along) < APPROACH_HALF_LENGTH) continue; // keep the runway line clear
                if (!this.footprintOnLand(along, across, footA, footB, SCATTER_MARGIN)) continue;
                addBox(along, across, BUILDING_LIFT, footA, height, footB, color);
                placed++;
            }
        }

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
