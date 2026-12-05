// Airport structures for the follow view: a terminal, two hangars and a control tower beside each generated
// runway. The open countryside is left empty. These are plain instanced boxes, so nothing is downloaded.
//
// A structure is placed only when it is close to its airport, its centre and corners are land (LandMask, which
// also checks the Earth image through EarthSampler), the ground under it is nearly level and no curated
// mountain covers it.

import * as THREE from 'three';
import { GLOBE_RADIUS as R, geoToVec, localFrame, bearingVector } from './geo.js';
import { TERRAIN_LIFT } from './terrain-patch.js';

const DEG = Math.PI / 180;
const MAX_RADIUS = 0.025;      // scene units from the airport centre (about 1.6 km)
const MAX_SLOPE = 0.05;        // height difference across a footprint divided by its diagonal
const LIFT = 0.0001;

// At runway layout scale 1, in scene units: along the runway, away from it, length, height, depth, color.
const STRUCTURES = [
    [0, 0.0115, 0.012, 0.0008, 0.0025, '#c3c9cf'],        // terminal
    [-0.012, 0.013, 0.0045, 0.0012, 0.0045, '#8f989f'],   // hangar
    [0.0135, 0.013, 0.0045, 0.0012, 0.0045, '#8f989f'],   // hangar
    [0.0085, 0.0115, 0.0006, 0.0025, 0.0006, '#d8dde2']   // control tower
];

const CENTER = new THREE.Vector3();
const UP = new THREE.Vector3();
const EAST = new THREE.Vector3();
const NORTH = new THREE.Vector3();
const DIR = new THREE.Vector3();
const SIDE = new THREE.Vector3();
const POINT = new THREE.Vector3();
const NORMAL = new THREE.Vector3();
const FORWARD = new THREE.Vector3();
const RIGHT = new THREE.Vector3();
const BASIS = new THREE.Matrix4();
const QUAT = new THREE.Quaternion();
const SCALE = new THREE.Vector3();
const COLOR = new THREE.Color();

function latOf(v) {
    return Math.asin(Math.min(1, Math.max(-1, v.y / (v.length() || 1)))) / DEG;
}

function lonOf(v) {
    return Math.atan2(v.x, v.z) / DEG;
}

export class LandscapeProps {
    constructor() {
        this.group = new THREE.Group();
        this.group.visible = false;
        this.land = null;
        this.ground = null;         // (lat, lon) => ground height above the globe radius
        this.probe = null;          // (lat, lon) => relief on top of the ground
        this.layout = null;         // (airport code) => runway { heading, side, scale }
        this.exclude = null;        // (lat, lon) => true under curated mountains
        this.airports = [];
        this.built = false;
        this.mesh = null;
        this.geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
        this.material = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 });
    }

    get hasContent() {
        return this.mesh !== null;
    }

    setAirports(airports) {
        this.airports = airports || [];
        this.invalidate();
    }

    setLand(land) {
        this.land = land;
        this.invalidate();
    }

    setGround(ground) {
        this.ground = ground;
        this.invalidate();
    }

    setProbe(probe) {
        this.probe = probe;
        this.invalidate();
    }

    setLayout(layout) {
        this.layout = layout;
        this.invalidate();
    }

    setExclude(exclude) {
        this.exclude = exclude;
        this.invalidate();
    }

    invalidate() {
        this.built = false;
    }

    update() {
        if (this.built || !this.land || !this.ground || !this.probe || !this.layout) return;
        this.built = true;
        try {
            this.build();
        } catch (error) {
            console.warn('Airport structures could not be built.', error);
            this.clear();
        }
    }

    clear() {
        if (!this.mesh) return;
        this.group.remove(this.mesh);
        this.mesh.dispose(); // instance buffers; geometry and material are reused until dispose()
        this.mesh = null;
    }

    /** World direction (unit vector) `along`/`across` units from the current airport. */
    at(along, across, out) {
        return out.copy(CENTER).multiplyScalar(R)
            .addScaledVector(DIR, along)
            .addScaledVector(SIDE, across)
            .normalize();
    }

    /** True when the footprint is land, nearly level and clear of curated mountains. */
    usable(along, across, length, depth) {
        let low = Infinity;
        let high = -Infinity;
        for (const [a, c] of [[0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]]) {
            this.at(along + (a * length) / 2, across + (c * depth) / 2, POINT);
            const lat = latOf(POINT);
            const lon = lonOf(POINT);
            if (!this.land.isLand(lat, lon)) return false;
            if (this.exclude && this.exclude(lat, lon)) return false;
            const height = this.ground(lat, lon) + this.probe(lat, lon);
            low = Math.min(low, height);
            high = Math.max(high, height);
        }
        return (high - low) / Math.hypot(length, depth) <= MAX_SLOPE;
    }

    build() {
        this.clear();
        const placed = [];
        for (const airport of this.airports) {
            const layout = this.layout(String(airport.code));
            if (!layout) continue;
            geoToVec(airport.latitude, airport.longitude, 1, CENTER);
            localFrame(airport.latitude, airport.longitude, UP, EAST, NORTH);
            bearingVector(layout.heading, EAST, NORTH, DIR);
            SIDE.crossVectors(DIR, UP);
            for (const [a, c, l, height, depth, color] of STRUCTURES) {
                const along = a * layout.scale;
                const across = c * layout.side;
                const length = l * layout.scale;
                if (Math.hypot(along, across) > MAX_RADIUS || !this.usable(along, across, length, depth)) continue;
                this.at(along, across, NORMAL);
                const lat = latOf(NORMAL);
                const lon = lonOf(NORMAL);
                POINT.copy(NORMAL).multiplyScalar(R + this.ground(lat, lon) + this.probe(lat, lon) + TERRAIN_LIFT + LIFT);
                FORWARD.copy(DIR).addScaledVector(NORMAL, -DIR.dot(NORMAL)).normalize();
                RIGHT.crossVectors(FORWARD, NORMAL);
                BASIS.makeBasis(FORWARD, NORMAL, RIGHT);
                QUAT.setFromRotationMatrix(BASIS);
                SCALE.set(length, height, depth);
                placed.push({ matrix: new THREE.Matrix4().compose(POINT, QUAT, SCALE), color });
            }
        }
        if (!placed.length) return;
        this.mesh = new THREE.InstancedMesh(this.geometry, this.material, placed.length);
        placed.forEach((item, i) => {
            this.mesh.setMatrixAt(i, item.matrix);
            this.mesh.setColorAt(i, COLOR.set(item.color));
        });
        this.mesh.instanceMatrix.needsUpdate = true;
        this.mesh.instanceColor.needsUpdate = true;
        this.group.add(this.mesh);
    }

    dispose() {
        this.clear();
        this.geometry.dispose();
        this.material.dispose();
    }
}
