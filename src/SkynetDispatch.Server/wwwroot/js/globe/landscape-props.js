// Sparse country scenery for the follow view: a few small low buildings scattered over land around
// the terrain patch. Deterministic (a jittered grid hashed by cell index, so a place always looks the
// same), land-only (LandMask country outlines plus the Earth image water estimate) and lowland-only
// (never on hills, so no relief data is needed beyond the terrain patch's own function).
//
// Most of the landscape stays empty. Open country gets a lone farm or hamlet now and then; towns are
// only suggested a little more densely around airports (a city is where an airport is), and a few
// large metropolitan airports get a wider and somewhat denser ring. Airport props own the area close
// to each airport, so none of this is placed there.

import * as THREE from 'three';
import { GLOBE_RADIUS as R, geoToVec, localFrame } from './geo.js';
import { TERRAIN_LIFT } from './terrain-patch.js';
import { smoothstep } from './noise.js';
import { METRO_AIRPORTS } from './airport-props.js';

const DEG = Math.PI / 180;
const RADIUS_UNITS = 4.4;        // inside the terrain patch's fully opaque zone (about 5 units)
const CELL_UNITS = 0.45;         // one candidate site per cell
const MAX_LAT = 72;
const OPEN_CHANCE = 0.035;       // open country: roughly one site in thirty cells
const AIRPORT_CLEAR = 1.4;       // airport props own this circle
const TOWN = { radius: 3.2, chance: 0.2, cluster: 2 };
const METRO = { radius: 5.0, chance: 0.38, cluster: 3 };
const LAND_MARGIN_DEG = 0.12;    // coast and border buffer around a site (about 0.2 units)
const MAX_RELIEF = 0.012;        // only on flat ground, so buildings never sit on slopes
const SINK = 0.01;               // buildings start below the ground so slopes in the mesh cannot expose them
const SPREAD = 0.12;             // cluster radius (units)
const FOOTPRINT = [0.009, 0.02];
const HEIGHT = [0.004, 0.012];
const MAX_INSTANCES = 500;
const RECENTER_UNITS = 0.02;
const PALETTE = ['#d9cdb8', '#c4c9cf', '#e8e4dc', '#b9a58b', '#9aa4ad', '#cfc3a9'].map(c => new THREE.Color(c));

const SITE = new THREE.Vector3();
const UPV = new THREE.Vector3();
const EASTV = new THREE.Vector3();
const NORTHV = new THREE.Vector3();
const POS = new THREE.Vector3();
const PLACE = new THREE.Vector3();
const FWDV = new THREE.Vector3();
const SIDEV = new THREE.Vector3();
const BASIS = new THREE.Matrix4();
const QUAT = new THREE.Quaternion();
const SCALE = new THREE.Vector3();

function cellRandom(i, j) {
    let a = (Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ 0x9E3779B9) >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function unitsBetween(a, b) {
    return Math.acos(Math.min(1, Math.max(-1, a.dot(b)))) * R;
}

function wrapLon(lon) {
    return ((lon + 540) % 360) - 180;
}

export class LandscapeProps {
    constructor() {
        this.group = new THREE.Group();
        this.group.visible = false;
        this.land = null;
        this.probe = null;          // (lat, lon) => terrain height above R + TERRAIN_LIFT, in units
        this.airports = [];         // { vec, metro }
        this.center = new THREE.Vector3();
        this.built = false;
        this.mesh = null;
        this.material = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.05 });
        this.geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    }

    setAirports(airports) {
        this.airports = (airports || []).map(a => ({
            vec: geoToVec(a.latitude, a.longitude, 1, new THREE.Vector3()),
            metro: METRO_AIRPORTS.has(String(a.code))
        }));
        this.invalidate();
    }

    setLand(land) {
        this.land = land;
        this.invalidate();
    }

    setProbe(probe) {
        this.probe = probe;
        this.invalidate();
    }

    invalidate() {
        this.built = false;
    }

    /** Rebuilds around `center` (a unit vector, the terrain patch centre) when it has moved. */
    update(center) {
        if (!this.land || !this.probe) return;
        if (this.built && unitsBetween(center, this.center) < RECENTER_UNITS) return;
        this.build(center);
    }

    clear() {
        if (!this.mesh) return;
        this.group.remove(this.mesh);
        this.mesh.dispose();
        this.mesh = null;
    }

    build(center) {
        this.clear();
        this.center.copy(center);
        this.built = true;

        const lat0 = Math.asin(Math.min(1, Math.max(-1, center.y))) / DEG;
        const lon0 = Math.atan2(center.x, center.z) / DEG;
        const reach = RADIUS_UNITS + METRO.radius;
        const near = this.airports.filter(a => unitsBetween(a.vec, center) < reach);

        const boxes = [];
        const latSpan = RADIUS_UNITS / R / DEG;
        const dLat = CELL_UNITS / R / DEG;
        const iFrom = Math.floor((lat0 - latSpan) / dLat);
        const iTo = Math.ceil((lat0 + latSpan) / dLat);
        for (let i = iFrom; i <= iTo && boxes.length < MAX_INSTANCES; i++) {
            const rowLat = i * dLat;
            if (Math.abs(rowLat) > MAX_LAT) continue;
            const cosLat = Math.max(0.2, Math.cos(rowLat * DEG));
            const lonStep = dLat / cosLat;
            const lonSpan = latSpan / cosLat;
            const jFrom = Math.floor((lon0 - lonSpan) / lonStep);
            const jTo = Math.ceil((lon0 + lonSpan) / lonStep);
            for (let j = jFrom; j <= jTo && boxes.length < MAX_INSTANCES; j++) {
                this.site(i, j, dLat, lonStep, center, near, boxes);
            }
        }

        if (!boxes.length) return;
        this.mesh = new THREE.InstancedMesh(this.geometry, this.material, boxes.length);
        boxes.forEach((box, k) => {
            this.mesh.setMatrixAt(k, box.matrix);
            this.mesh.setColorAt(k, box.color);
        });
        this.mesh.instanceMatrix.needsUpdate = true;
        if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
        this.group.add(this.mesh);
    }

    /** One candidate site; appends its buildings to `boxes` when it passes every test. */
    site(i, j, dLat, lonStep, center, near, boxes) {
        const rand = cellRandom(i, j);
        const roll = rand();
        const lat = (i + rand()) * dLat;
        const lon = (j + rand()) * lonStep;
        const yawBase = rand() * Math.PI * 2;
        geoToVec(lat, lon, 1, SITE);
        if (unitsBetween(SITE, center) > RADIUS_UNITS) return;

        let chance = OPEN_CHANCE;
        let cluster = 1;
        for (const airport of near) {
            const d = unitsBetween(SITE, airport.vec);
            if (d < AIRPORT_CLEAR) return;
            const kind = airport.metro ? METRO : TOWN;
            if (d >= kind.radius) continue;
            const weight = 1 - smoothstep(AIRPORT_CLEAR, kind.radius, d); // 1 beside the airport, 0 at the edge
            chance = Math.max(chance, OPEN_CHANCE + (kind.chance - OPEN_CHANCE) * weight);
            cluster = Math.max(cluster, 1 + Math.round((kind.cluster - 1) * weight));
        }
        if (roll > chance) return;

        const siteLon = wrapLon(lon);
        if (!this.land.isLandBuffered(lat, siteLon, LAND_MARGIN_DEG)) return;
        const siteRelief = this.probe(lat, siteLon);
        if (siteRelief > MAX_RELIEF) return;

        localFrame(lat, lon, UPV, EASTV, NORTHV);
        const count = 1 + Math.floor(rand() * cluster);
        for (let k = 0; k < count; k++) {
            const angle = rand() * Math.PI * 2;
            const distance = k === 0 ? 0 : SPREAD * (0.35 + 0.65 * rand());
            const footA = FOOTPRINT[0] + rand() * (FOOTPRINT[1] - FOOTPRINT[0]);
            const footB = FOOTPRINT[0] + rand() * (FOOTPRINT[1] - FOOTPRINT[0]);
            const height = HEIGHT[0] + rand() * rand() * (HEIGHT[1] - HEIGHT[0]);
            const color = PALETTE[Math.floor(rand() * PALETTE.length)];
            const yaw = yawBase + (rand() - 0.5) * 0.6;

            POS.copy(UPV)
                .addScaledVector(EASTV, (Math.cos(angle) * distance) / R)
                .addScaledVector(NORTHV, (Math.sin(angle) * distance) / R)
                .normalize();
            const boxLat = Math.asin(Math.min(1, Math.max(-1, POS.y))) / DEG;
            const boxLon = wrapLon(Math.atan2(POS.x, POS.z) / DEG);
            const relief = k === 0 ? siteRelief : this.probe(boxLat, boxLon);
            if (relief > MAX_RELIEF) continue;

            PLACE.copy(POS).multiplyScalar(R + TERRAIN_LIFT + relief - SINK);
            FWDV.copy(EASTV).multiplyScalar(Math.cos(yaw)).addScaledVector(NORTHV, Math.sin(yaw));
            FWDV.addScaledVector(POS, -FWDV.dot(POS)).normalize();
            SIDEV.crossVectors(FWDV, POS);
            BASIS.makeBasis(FWDV, POS, SIDEV);
            QUAT.setFromRotationMatrix(BASIS);
            SCALE.set(footA, height + SINK, footB);
            boxes.push({ matrix: new THREE.Matrix4().compose(PLACE, QUAT, SCALE), color });
            if (boxes.length >= MAX_INSTANCES) return;
        }
    }

    dispose() {
        this.clear();
        this.geometry.dispose();
        this.material.dispose();
    }
}
