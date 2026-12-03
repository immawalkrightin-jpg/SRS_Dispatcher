// Follow (chase) view and its close-up scenery. GlobeView owns one of these. The scenery is
// built on the first follow, reused afterwards and released in dispose().

import * as THREE from 'three';
import { GLOBE_RADIUS as R, geoToVec, localFrame } from './geo.js';
import { FollowRig } from './follow-rig.js';
import { EarthSampler } from './earth-sampler.js';
import { LandMask } from './land-mask.js';
import { TerrainPatch, AIRPORT_FLAT_RADIUS } from './terrain-patch.js';
import { AirportProps } from './airport-props.js';
import { LandscapeProps } from './landscape-props.js';
import { Atmosphere } from './atmosphere.js';
import { smoothstep } from './noise.js';

const OVERVIEW_DISTANCE = R * 2.4;
const ATMOSPHERE_RADIUS = R * 1.03;
const ATMOSPHERE_STRENGTH = 0.45;
const PROPS_MIX = 0.35;

// These two mirror the private constants RELIEF_UNITS and AIRPORT_FLAT_BLEND in terrain-patch.js, so
// reliefAt() reproduces the height the terrain mesh is built with. Keep them in step with that file.
const RELIEF_UNITS = 0.34;
const FLAT_BLEND = 1.2;

const UP = new THREE.Vector3();
const EAST = new THREE.Vector3();
const NORTH = new THREE.Vector3();
const PROBE = new THREE.Vector3();
const PIXEL = { r: 0, g: 0, b: 0 };
const DEG = Math.PI / 180;

export class CloseView {
    constructor({ scene, camera, canvas, controls, countries, onFollowChange, onStatus }) {
        this.scene = scene;
        this.countries = countries || [];
        this.onStatus = onStatus || null;
        this.airports = [];
        this.entry = null;
        this.terrain = null;
        this.props = null;
        this.landscape = null;
        this.atmosphere = null;
        this.built = false;
        this.disposed = false;
        this.rig = new FollowRig({
            camera, canvas, controls,
            globeRadius: R,
            overviewDistance: OVERVIEW_DISTANCE,
            onChange: onFollowChange
        });
    }

    /** True from entering follow view until the exit transition has finished. */
    get active() {
        return this.rig.active;
    }

    /** True while following; false as soon as an exit starts. */
    get following() {
        return this.rig.engaged;
    }

    get followId() {
        return this.rig.engaged ? this.rig.id : null;
    }

    get id() {
        return this.rig.id;
    }

    setAirports(airports) {
        if (this.disposed) return;
        this.airports = airports || [];
        if (this.terrain) this.terrain.setAirports(this.airports);
        if (this.props) this.props.setAirports(this.airports);
        if (this.landscape) this.landscape.setAirports(this.airports);
    }

    build(earthImage) {
        if (this.built) return;
        this.built = true;
        try {
            this.atmosphere = new Atmosphere(ATMOSPHERE_RADIUS);
            this.atmosphere.mesh.visible = false;
            this.scene.add(this.atmosphere.mesh);
            const sampler = new EarthSampler(earthImage);
            this.terrain = new TerrainPatch();
            this.terrain.setSampler(sampler);
            this.terrain.setAirports(this.airports);
            this.scene.add(this.terrain.group);
            const land = new LandMask(this.countries, sampler);
            this.props = new AirportProps();
            this.props.setAirports(this.airports);
            this.props.setLand(land);
            this.scene.add(this.props.group);
            this.landscape = new LandscapeProps();
            this.landscape.setAirports(this.airports);
            this.landscape.setProbe((lat, lon) => this.reliefAt(lat, lon));
            this.landscape.setLand(land);
            this.scene.add(this.landscape.group);
        } catch (error) {
            console.warn('Close-up scenery could not be built; follow view continues without it.', error);
            if (this.onStatus) this.onStatus('Close-up scenery unavailable');
        }
    }

    follow(entry, earthImage) {
        this.build(earthImage);
        this.entry = entry;
        this.rig.start(entry.id);
    }

    exit(direction, immediate, distance) {
        if (!this.rig.active) return;
        if (!direction && this.entry) direction = this.entry.group.position;
        this.rig.stop(direction, immediate, distance);
        if (immediate) this.applyScenery(0);
    }

    /** Runway axis (compass degrees, 0-180) of an airport's generated runway, or null. */
    runwayHeading(code) {
        return this.props ? this.props.runwayHeading(code) : null;
    }

    /**
     * Height of the close-view terrain above (globe radius + TERRAIN_LIFT) at a point, in scene units.
     * Same function as the terrain mesh, so the aircraft and scenery can be kept clear of it without
     * reading vertices. 0 over water, flat airport surroundings, or before the terrain exists.
     */
    reliefAt(lat, lon) {
        const terrain = this.terrain;
        if (!terrain || !terrain.sampler) return 0;
        const v = geoToVec(lat, lon, 1, PROBE);
        terrain.sampler.sample(lat, lon, PIXEL);
        const land = 1 - terrain.sampler.waterness(PIXEL.r, PIXEL.g, PIXEL.b);
        if (land <= 0.01) return 0;
        let flat = 1;
        for (const airport of terrain.airports) {
            const d = Math.acos(Math.min(1, Math.max(-1, v.dot(airport)))) * R;
            if (d < AIRPORT_FLAT_RADIUS + FLAT_BLEND) flat = Math.min(flat, smoothstep(AIRPORT_FLAT_RADIUS, AIRPORT_FLAT_RADIUS + FLAT_BLEND, d));
        }
        if (flat <= 0) return 0;
        return terrain.relief(v) * land * flat * RELIEF_UNITS;
    }

    /** Highest terrain at the point and at four points `spread` units away (an aircraft's footprint). */
    reliefNear(lat, lon, spread) {
        let height = this.reliefAt(lat, lon);
        if (!this.terrain || height >= RELIEF_UNITS) return height;
        const dLat = (spread / R) / DEG;
        const dLon = dLat / Math.max(0.2, Math.cos(lat * DEG));
        height = Math.max(height, this.reliefAt(lat + dLat, lon), this.reliefAt(lat - dLat, lon),
            this.reliefAt(lat, lon + dLon), this.reliefAt(lat, lon - dLon));
        return height;
    }

    applyScenery(mix) {
        if (this.atmosphere) {
            this.atmosphere.mesh.visible = mix > 0.01;
            this.atmosphere.material.uniforms.strength.value = ATMOSPHERE_STRENGTH * mix;
        }
        if (this.props) this.props.group.visible = mix > PROPS_MIX;
        if (this.landscape && mix <= PROPS_MIX) this.landscape.group.visible = false;
        if (this.terrain) {
            this.terrain.material.opacity = mix;
            if (mix <= 0.01) this.terrain.group.visible = false;
        }
    }

    /** Country scenery follows the terrain patch: same centre, shown only while the patch is. */
    syncLandscape(mix) {
        const landscape = this.landscape;
        const terrain = this.terrain;
        if (!landscape) return;
        const ready = mix > PROPS_MIX && terrain && terrain.hasCenter && terrain.mesh && terrain.mesh.visible;
        if (ready) landscape.update(terrain.center);
        landscape.group.visible = Boolean(ready) && landscape.mesh !== null;
    }

    /**
     * Poses the camera and advances scenery for one frame. `live` is the followed aircraft's current
     * entry. GlobeView keeps a landed aircraft in place, so `live` normally exists for the whole follow;
     * if it ever disappears from the scene the follow ends instead of tracking an object nobody can see.
     * @returns {number} 0 (globe overview) to 1 (fully in follow view)
     */
    update(dt, live, sun, camera) {
        if (!this.rig.active) {
            this.entry = null;
            return 0;
        }
        if (live) this.entry = live;
        else if (this.rig.engaged && (!this.entry || !this.entry.group.parent)) this.exit();
        const entry = this.entry;
        if (!entry) {
            this.rig.stop(null, true);
            this.applyScenery(0);
            return 0;
        }
        const mix = this.rig.update(dt, entry);
        this.applyScenery(mix);
        if (this.terrain && mix > 0.01) this.terrain.update(entry.data.lat, entry.data.lon, true);
        this.syncLandscape(mix);
        if (this.rig.active) {
            // Light from a low angle in close view so the relief reads; headlight in the overview.
            localFrame(entry.data.lat, entry.data.lon, UP, EAST, NORTH);
            UP.addScaledVector(EAST, 0.8).addScaledVector(NORTH, 0.3).normalize().multiplyScalar(camera.position.length());
            sun.position.copy(camera.position).lerp(UP, mix);
        }
        return mix;
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.rig.dispose();
        if (this.atmosphere) {
            this.scene.remove(this.atmosphere.mesh);
            this.atmosphere.dispose();
        }
        if (this.terrain) {
            this.scene.remove(this.terrain.group);
            this.terrain.dispose();
        }
        if (this.props) {
            this.scene.remove(this.props.group);
            this.props.dispose();
        }
        if (this.landscape) {
            this.scene.remove(this.landscape.group);
            this.landscape.dispose();
        }
        this.atmosphere = this.terrain = this.props = this.landscape = this.entry = null;
    }
}
