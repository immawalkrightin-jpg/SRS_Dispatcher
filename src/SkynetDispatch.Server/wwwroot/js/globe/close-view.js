// Follow (chase) view and its close-up scenery. GlobeView owns one of these. The scenery is
// built on the first follow, reused afterwards and released in dispose().

import * as THREE from 'three';
import { GLOBE_RADIUS as R, geoToVec } from './geo.js';
import { FollowRig } from './follow-rig.js';
import { EarthSampler } from './earth-sampler.js';
import { LandMask } from './land-mask.js';
import { TerrainPatch, RELIEF_UNITS, TERRAIN_LIFT } from './terrain-patch.js';
import { AssetLibrary } from './asset-library.js';
import { AirportProps } from './airport-props.js';
import { LandscapeProps } from './landscape-props.js';
import { Atmosphere } from './atmosphere.js';
import { smoothstep } from './noise.js';
import { daylight } from './sun.js';

const OVERVIEW_DISTANCE = R * 2.4;
const ATMOSPHERE_RADIUS = R * 1.03;
const ATMOSPHERE_STRENGTH = 0.45;
const PROPS_MIX = 0.35;

// Distance fog (FogExp2), follow view only. Densities are per scene unit (about 64 km).
const FOG_LOW_DENSITY = 0.35;       // at or below FOG_LOW_FT: hides the terrain patch edge, about 5 units out
const FOG_HIGH_DENSITY = 0.1;       // at or above FOG_HIGH_FT
const FOG_LOW_FT = 5000;
const FOG_HIGH_FT = 35000;
const FOG_FADE_NEAR = 1.5;          // fog thins as the camera zooms out between these distances from the aircraft
const FOG_FADE_FAR = 8;

const PROBE = new THREE.Vector3();
const PIXEL = { r: 0, g: 0, b: 0 };
const DEG = Math.PI / 180;

export class CloseView {
    constructor({ scene, camera, canvas, controls, countries, surface, sunUniforms, onFollowChange, onStatus }) {
        this.scene = scene;
        this.sunUniforms = sunUniforms;     // sun direction and city lights, shared with the globe
        this.surface = surface || null;     // EarthSurface of the loaded Earth mesh
        this.assets = null;                 // AssetLibrary, loaded on the first follow
        this.countries = countries || [];
        this.onStatus = onStatus || null;
        this.airports = [];
        this.entry = null;
        this.terrain = null;
        this.props = null;
        this.landscape = null;
        this.scenery = null;                // TerrainScenery (curated mountains and cliffs), owned by GlobeView; absent without models/curated
        this.atmosphere = null;
        this.fog = new THREE.FogExp2(0x000000, 0);
        this.fogLevel = 0;                  // 0 low-altitude haze .. 1 clear cruise air, eased between ticks
        this.built = false;
        this.disposed = false;
        this.rig = new FollowRig({
            camera, canvas, controls,
            globeRadius: R,
            overviewDistance: OVERVIEW_DISTANCE,
            onChange: onFollowChange,
            groundHeight: position => {
                const radius = position.length() || 1;
                const lat = Math.asin(Math.max(-1, Math.min(1, position.y / radius))) / DEG;
                const lon = Math.atan2(position.x, position.z) / DEG;
                return this.cameraFloor(lat, lon);
            }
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
            this.atmosphere = new Atmosphere(ATMOSPHERE_RADIUS + (this.surface ? this.surface.maxHeight : 0));
            this.atmosphere.mesh.visible = false;
            this.scene.add(this.atmosphere.mesh);
            const sampler = new EarthSampler(earthImage);
            this.terrain = new TerrainPatch(this.sunUniforms);
            this.terrain.setSampler(sampler);
            this.terrain.setSurface(this.surface);
            this.terrain.setAirports(this.airports);
            this.syncCutout();
            this.scene.add(this.terrain.group);
            const land = new LandMask(this.countries, sampler);
            this.createAssets();
            this.props = new AirportProps();
            this.props.setGround((lat, lon) => this.groundAt(lat, lon));
            this.props.setAirports(this.airports);
            this.props.setAssets(this.assets);
            this.props.setLand(land);
            this.scene.add(this.props.group);
            this.landscape = new LandscapeProps();
            this.landscape.setAirports(this.airports);
            this.landscape.setGround((lat, lon) => this.groundAt(lat, lon));
            this.landscape.setProbe((lat, lon) => this.reliefAt(lat, lon));
            this.landscape.setLayout(code => this.props.layouts.get(code));
            this.landscape.setLand(land);
            this.landscape.setExclude((lat, lon) => Boolean(this.scenery) && this.scenery.covers(lat, lon));
            this.scene.add(this.landscape.group);
        } catch (error) {
            console.warn('Close-up scenery could not be built; follow view continues without it.', error);
            if (this.onStatus) this.onStatus('Close-up scenery unavailable');
        }
    }

    /**
     * Curated mountains (GlobeView creates them once the Earth is loaded). The terrain patch's own relief is cut out under
     * each site, and buildings keep off them.
     */
    setScenery(scenery) {
        this.scenery = scenery;
        scenery.onChange = () => this.syncCutout();
        this.syncCutout();
    }

    syncCutout() {
        if (!this.terrain) return;
        const scenery = this.scenery;
        this.terrain.setCutout(scenery && scenery.hasSites ? (lat, lon) => scenery.cutoutFactor(lat, lon) : null);
        if (this.landscape) this.landscape.invalidate();
    }

    /** Height the chase camera must stay above: ground, the terrain patch lying on it, and the relief on that. */
    cameraFloor(lat, lon) {
        const patch = this.terrain && this.terrain.hasCenter ? TERRAIN_LIFT : 0;
        return this.groundAt(lat, lon) + patch + this.reliefAt(lat, lon);
    }

    /**
     * The model library starts empty: nothing is downloaded on the first follow. Only AirportProps can request a
     * model (the airport, currently switched off there). Runways, structures and terrain never wait for it.
     */
    createAssets() {
        const library = new AssetLibrary(this.onStatus);
        this.assets = library;
        library.onReady = key => {
            if (this.disposed || key !== 'airport') return;
            if (this.props) this.props.setAssets(library); // rebuilds the airports with the model
        };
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
        this.clearFog();                    // space is clear as soon as the exit starts
        if (immediate) this.applyScenery(0);
    }

    /** Runway axis (compass degrees, 0-180) of an airport's generated runway, or null. */
    runwayHeading(code) {
        return this.props ? this.props.runwayHeading(code) : null;
    }

    /** Height of the ground (Earth mesh, levelled at airports) above the globe radius, without patch relief. */
    groundAt(lat, lon) {
        const terrain = this.terrain;
        if (!terrain) return this.surface ? this.surface.heightAt(lat, lon) : 0;
        return terrain.ground(geoToVec(lat, lon, 1, PROBE), lat, lon).base;
    }

    /**
     * Generated relief of the close-view terrain on top of the ground at a point, in scene units. Same
     * function as the terrain mesh. 0 over water, flat airport surroundings, or before the terrain exists.
     */
    /**
     * Relief on top of the ground at a point, in scene units: the generated terrain relief (cut out under curated
     * mountains) or the peaks of a curated mountain site, whichever is higher.
     */
    reliefAt(lat, lon) {
        const procedural = this.proceduralRelief(lat, lon);
        const scenery = this.scenery;
        if (!scenery) return procedural;
        return Math.max(procedural * scenery.cutoutFactor(lat, lon), scenery.reliefAt(lat, lon));
    }

    proceduralRelief(lat, lon) {
        const terrain = this.terrain;
        if (!terrain || !terrain.sampler) return 0;
        const v = geoToVec(lat, lon, 1, PROBE);
        terrain.sampler.sample(lat, lon, PIXEL);
        const land = 1 - terrain.sampler.waterness(PIXEL.r, PIXEL.g, PIXEL.b);
        if (land <= 0.01) return 0;
        const flat = terrain.ground(v, lat, lon).flat;
        if (flat <= 0) return 0;
        return terrain.relief(v) * land * flat * RELIEF_UNITS;
    }

    /** Highest ground plus relief at the point and at four points `spread` units away (an aircraft's footprint). */
    heightNear(lat, lon, spread) {
        const dLat = (spread / R) / DEG;
        const dLon = dLat / Math.max(0.2, Math.cos(lat * DEG));
        let height = 0;
        for (const [a, b] of [[0, 0], [dLat, 0], [-dLat, 0], [0, dLon], [0, -dLon]]) {
            height = Math.max(height, this.groundAt(lat + a, lon + b) + this.reliefAt(lat + a, lon + b));
        }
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

    clearFog() {
        if (this.scene.fog === this.fog) this.scene.fog = null;
    }

    /** Fog and sky haze for the followed aircraft's altitude; none unless following. */
    updateFog(dt, entry, mix, camera, sunDir) {
        if (!this.rig.engaged || !this.atmosphere) {
            this.clearFog();
            return;
        }
        const altitude = (entry.pose || entry.data).altitudeFt || 0;
        const target = smoothstep(FOG_LOW_FT, FOG_HIGH_FT, altitude);
        this.fogLevel = this.scene.fog === this.fog
            ? this.fogLevel + (target - this.fogLevel) * (1 - Math.exp(-dt * 2))
            : target;
        const reach = 1 - smoothstep(FOG_FADE_NEAR, FOG_FADE_FAR, camera.position.distanceTo(entry.group.position));
        const elevation = PROBE.copy(entry.group.position).normalize().dot(sunDir);
        this.fog.density = (FOG_LOW_DENSITY + (FOG_HIGH_DENSITY - FOG_LOW_DENSITY) * this.fogLevel) * mix * reach
            * (0.55 + 0.45 * daylight(elevation));   // thinner haze at night
        this.atmosphere.setHaze(1 - this.fogLevel, ATMOSPHERE_STRENGTH * mix, this.fog.color, elevation);
        this.scene.fog = this.fog;
    }

    /** Airport structures are shown only while the terrain patch is. */
    syncLandscape(mix) {
        const landscape = this.landscape;
        const terrain = this.terrain;
        if (!landscape) return;
        const ready = mix > PROPS_MIX && terrain && terrain.hasCenter && terrain.mesh && terrain.mesh.visible;
        if (ready) landscape.update();
        landscape.group.visible = Boolean(ready) && landscape.hasContent;
    }

    /**
     * Poses the camera and advances scenery for one frame. `live` is the followed aircraft's current
     * entry. GlobeView keeps a landed aircraft in place, so `live` normally exists for the whole follow;
     * if it ever disappears from the scene the follow ends instead of tracking an object nobody can see.
     * @returns {number} 0 (globe overview) to 1 (fully in follow view)
     */
    update(dt, live, sunDir, camera) {
        if (!this.rig.active) {
            this.entry = null;
            return 0;
        }
        if (live) this.entry = live;
        else if (this.rig.engaged && (!this.entry || !this.entry.group.parent)) this.exit();
        const entry = this.entry;
        if (!entry) {
            this.rig.stop(null, true);
            this.clearFog();
            this.applyScenery(0);
            return 0;
        }
        const mix = this.rig.update(dt, entry);
        this.applyScenery(mix);
        this.updateFog(dt, entry, mix, camera, sunDir);
        if (this.props) this.props.focus(entry.data.lat, entry.data.lon);
        if (this.terrain && mix > 0.01) this.terrain.update(entry.data.lat, entry.data.lon, true);
        this.syncLandscape(mix);
        return mix;
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.clearFog();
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
        if (this.assets) this.assets.dispose(); // after the props, which draw its templates
        if (this.scenery) this.scenery.onChange = null; // owned by GlobeView; drop the callback into this view
        this.atmosphere = this.terrain = this.props = this.landscape = this.scenery = this.assets = this.entry = null;
    }
}
