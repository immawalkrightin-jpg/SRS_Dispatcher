// Mountain and cliff scenery on the Earth, drawn from the curated variants (scenery-library.js) at three levels of detail.
//
// Where: sites are picked once from the Earth mesh itself (EarthSurface): the highest and steepest land, thinned so
// sites stay SPACING apart and kept away from airports. Each site gets a variant that suits the colour of the Earth
// texture there (snow, desert, grass, rock), a size, a yaw and a height, all deterministic.
//
// How much detail: by the camera's distance to the site relative to its size. Far away only the Earth mesh shows
// (the distant globe). Then the low variant (lod2), the regional one (lod1) and, only in the follow view and close to
// the followed aircraft or landing area, the full one (lod0). A site is drawn only if it is above the horizon, and
// three's frustum culling drops the rest. The number of sites drawn at each level is capped, nearest first, and a
// level that is not loaded yet shows the nearest level that is. A flight at cruise altitude is far above the ground,
// so sites below it stay at the regional level; they reach full detail only on descent. Repeated variants share
// geometry and materials, so only the sites in use cost anything.
//
// Placement: each site stands on the lowest Earth-mesh height under its footprint, so its feathered rim is always
// below the surface and it never floats. In the follow view the terrain patch lies TERRAIN_LIFT above the mesh, and
// sites inside it are raised by the same amount. The patch's procedural relief is cut out under each site
// (cutoutFactor) and the aircraft clears the site's peaks (reliefAt).

import * as THREE from 'three';
import { GLOBE_RADIUS as R, geoToVec, localFrame } from './geo.js';
import { TERRAIN_LIFT } from './terrain-patch.js';
import { smoothstep } from './noise.js';

const DEG = Math.PI / 180;
const MOUNTAIN_HEIGHT = 0.55;        // Earth-mesh height (units above sea level) of mountain country
const CLIFF_HEIGHT = 0.2;
const CLIFF_RELIEF = 0.32;           // height difference over RELIEF_PROBE that marks steep ground
const RELIEF_PROBE = 1.0;
const MAX_LAT = 78;
const SPACING = 3.2;
const MAX_SITES = 220;
const AIRPORT_EXCLUDE = 5.5;
const SIZES = { mountain: [2.6, 3.4], cliff: [2.2, 2.8] };
const LOD_RATIO = [2.6, 9, 26];      // camera distance / site size below which each level is drawn
const HYSTERESIS = 1.12;
const CAPS = [3, 10, 40];
const UPDATE_SECONDS = 0.07;
const PATCH_LIFT_UNITS = 5.5;        // sites this close to the terrain patch centre ride on it
const GRID_DEG = 4;

const UPV = new THREE.Vector3();
const EASTV = new THREE.Vector3();
const NORTHV = new THREE.Vector3();
const FWDV = new THREE.Vector3();
const SIDEV = new THREE.Vector3();
const POS = new THREE.Vector3();
const PROBE = new THREE.Vector3();
const BASIS = new THREE.Matrix4();
const PIXEL = { r: 0, g: 0, b: 0 };

function seeded(index) {
    let a = (Math.imul(index + 7, 668265263) ^ 0x85EBCA6B) >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function biomeOf(r, g, b) {
    const high = Math.max(r, g, b);
    const low = Math.min(r, g, b);
    if (low > 0.78) return 'snow';
    if (high < 0.32) return 'volcanic';
    if (r > g * 1.05 && g > b * 1.12 && r > 0.45) return 'desert';
    if (g >= r * 1.02 && g > b) return 'grass';
    return 'rock';
}

function cell(lat, lon) {
    const wrapped = ((lon + 180) % 360 + 360) % 360 - 180;
    return [Math.floor((lat + 90) / GRID_DEG), Math.floor((wrapped + 180) / GRID_DEG)];
}

export class TerrainScenery {
    /**
     * @param {{scene: THREE.Scene, camera: THREE.Camera, surface: object, sampler: object, library: object}} options
     */
    constructor({ scene, camera, surface, sampler, library }) {
        this.scene = scene;
        this.camera = camera;
        this.surface = surface;
        this.sampler = sampler;
        this.library = library;
        this.group = new THREE.Group();
        this.scene.add(this.group);
        this.sites = [];
        this.grid = new Map();
        this.airports = [];
        this.onChange = null;          // () => void, when the set of sites that cut the terrain changes
        this.accum = 1;
        this.buckets = [[], [], []];
        this.lifted = false;
        library.onReady = () => { this.accum = 1; };
    }

    get hasSites() {
        return this.sites.some(site => !site.blocked);
    }

    setAirports(airports) {
        this.airports = (airports || []).map(a => geoToVec(a.latitude, a.longitude, 1, new THREE.Vector3()));
        this.markBlocked();
        if (this.onChange) this.onChange();
    }

    markBlocked() {
        const limit = Math.cos(AIRPORT_EXCLUDE / R);
        for (const site of this.sites) {
            site.blocked = this.airports.some(vec => vec.dot(site.dir) > limit);
            if (site.blocked) this.hide(site);
        }
    }

    // ----- site selection ----------------------------------------------------------------------------------

    build() {
        const { radii, cols, rows } = this.surface;
        const candidates = [];
        for (let i = 0; i < rows; i++) {
            const lat = 90 - (i / (rows - 1)) * 180;
            if (Math.abs(lat) > MAX_LAT) continue;
            for (let j = 0; j < cols - 1; j++) {
                const height = radii[i * cols + j] - R;
                if (height < CLIFF_HEIGHT) continue;
                const lon = -180 + (j / (cols - 1)) * 360;
                const relief = this.surface.relief(lat, lon, RELIEF_PROBE);
                const kind = relief >= CLIFF_RELIEF ? 'cliff' : height >= MOUNTAIN_HEIGHT ? 'mountain' : null;
                if (kind) candidates.push({ lat, lon, height, relief, kind, score: height + 1.5 * relief });
            }
        }
        candidates.sort((a, b) => b.score - a.score);

        const apart = Math.cos(SPACING / R);
        for (const c of candidates) {
            if (this.sites.length >= MAX_SITES) break;
            const dir = geoToVec(c.lat, c.lon, 1, new THREE.Vector3());
            if (this.sites.some(site => site.dir.dot(dir) > apart)) continue;
            const site = this.makeSite(this.sites.length, c, dir);
            if (site) this.sites.push(site);
        }
        for (const site of this.sites) {
            const [a, b] = cell(site.lat, site.lon);
            const key = `${a}:${b}`;
            if (!this.grid.has(key)) this.grid.set(key, []);
            this.grid.get(key).push(site);
        }
        this.markBlocked();
        for (const id of new Set(this.sites.map(s => s.asset.id))) this.library.request(id, 2, 1e6);
        if (this.onChange) this.onChange();
    }

    makeSite(index, c, dir) {
        const library = this.library;
        const rand = seeded(index);
        this.sampler.sample(c.lat, c.lon, PIXEL);
        const biome = biomeOf(PIXEL.r, PIXEL.g, PIXEL.b);
        let options = library.assets.filter(a => a.kind === c.kind && a.biomes.includes(biome));
        if (!options.length) options = library.assets.filter(a => a.kind === c.kind);
        if (!options.length) options = library.assets;
        if (!options.length) return null;
        const asset = options[Math.floor(rand() * options.length)];

        const [low, high] = SIZES[c.kind];
        const size = low + rand() * (high - low);
        const natural = Math.max(0.02, asset.aspect) * size;
        const target = c.kind === 'cliff' ? Math.min(0.8, Math.max(0.4, size * 0.22)) : Math.min(0.7, Math.max(0.3, size * 0.17));
        const yMul = Math.min(2.2, Math.max(0.5, target / natural));

        // Lowest mesh height under the footprint: the rim of the variant is at ground level, so it must not be above it.
        const ring = size * 0.4;
        const dLat = (ring / R) / DEG;
        const dLon = dLat / Math.max(0.2, Math.cos(c.lat * DEG));
        let base = this.surface.heightAt(c.lat, c.lon);
        for (let k = 0; k < 8; k++) {
            const angle = (k * Math.PI) / 4;
            base = Math.min(base, this.surface.heightAt(c.lat + Math.sin(angle) * dLat, c.lon + Math.cos(angle) * dLon));
        }
        base -= 0.01;

        const yaw = rand() * Math.PI * 2;
        localFrame(c.lat, c.lon, UPV, EASTV, NORTHV);
        FWDV.copy(EASTV).multiplyScalar(Math.cos(yaw)).addScaledVector(NORTHV, Math.sin(yaw));
        SIDEV.crossVectors(FWDV, UPV);
        BASIS.makeBasis(FWDV, UPV, SIDEV);
        const quaternion = new THREE.Quaternion().setFromRotationMatrix(BASIS);

        const peak = natural * yMul;
        return {
            index, lat: c.lat, lon: c.lon, dir, asset, size, yMul, base, peak, quaternion,
            angular: (size * 0.5) / R + Math.acos(R / (R + c.height + peak)),
            blocked: false, lift: false, want: -1, group: null, shownId: null, shownLod: -1, dist: 0
        };
    }

    // ----- queries used by the follow view -----------------------------------------------------------------

    nearSites(lat, lon, visit) {
        const [a, b] = cell(lat, lon);
        const lonCells = Math.round(360 / GRID_DEG);
        for (let da = -1; da <= 1; da++) {
            for (let db = -1; db <= 1; db++) {
                const list = this.grid.get(`${a + da}:${(((b + db) % lonCells) + lonCells) % lonCells}`);
                if (list) for (const site of list) if (!site.blocked) visit(site);
            }
        }
    }

    distanceTo(site, lat, lon) {
        geoToVec(lat, lon, 1, PROBE);
        return Math.acos(Math.min(1, Math.max(-1, PROBE.dot(site.dir)))) * R;
    }

    /** 1 away from sites, falling to 0 under them: multiplies the terrain patch's procedural relief. */
    cutoutFactor(lat, lon) {
        let factor = 1;
        this.nearSites(lat, lon, site => {
            const d = this.distanceTo(site, lat, lon);
            factor = Math.min(factor, smoothstep(site.size * 0.55, site.size * 0.9, d));
        });
        return factor;
    }

    /** True inside a site's footprint: buildings are not placed there. */
    covers(lat, lon) {
        let inside = false;
        this.nearSites(lat, lon, site => {
            if (!inside && this.distanceTo(site, lat, lon) < site.size * 0.6) inside = true;
        });
        return inside;
    }

    /** Upper bound of a site's peaks above the Earth mesh at a point (the aircraft clears this). */
    reliefAt(lat, lon) {
        let best = 0;
        this.nearSites(lat, lon, site => {
            const r = this.distanceTo(site, lat, lon) / (site.size * 0.5);
            if (r >= 0.95) return;
            const envelope = site.peak * (1 - smoothstep(0.35, 0.95, r));
            best = Math.max(best, envelope - (this.surface.heightAt(lat, lon) - site.base));
        });
        return best;
    }

    // ----- per frame ---------------------------------------------------------------------------------------

    /**
     * @param {number} dt seconds
     * @param {number} closeMix 0 overview .. 1 follow view
     * @param {THREE.Vector3|null} patchCenter unit vector of the terrain patch centre while it is shown
     * @param {number} time ms, for the library's recently-used bookkeeping
     */
    update(dt, closeMix, patchCenter, time) {
        this.accum += dt;
        if (this.accum < UPDATE_SECONDS || !this.sites.length) return;
        this.accum = 0;

        const library = this.library;
        library.resetWanted();
        for (const id of new Set(this.sites.map(s => s.asset.id))) library.request(id, 2, 1e6);

        const camera = this.camera.position;
        const length = camera.length() || 1;
        const horizon = Math.acos(Math.min(1, R / length));
        const lift = Math.cos(PATCH_LIFT_UNITS / R);
        for (const bucket of this.buckets) bucket.length = 0;

        for (const site of this.sites) {
            if (site.blocked) continue;
            const wantLift = patchCenter !== null && patchCenter.dot(site.dir) > lift;
            if (wantLift !== site.lift) {
                site.lift = wantLift;
                if (site.group) this.place(site);
            }
            // Above the horizon (with room for the site's size and height)?
            const angle = Math.acos(Math.min(1, Math.max(-1, site.dir.dot(POS.copy(camera).divideScalar(length)))));
            if (angle > horizon + site.angular) { site.want = -1; continue; }

            POS.copy(site.dir).multiplyScalar(R + site.base);
            site.dist = POS.distanceTo(camera);
            const ratio = site.dist / site.size;
            let want = ratio < LOD_RATIO[0] ? 0 : ratio < LOD_RATIO[1] ? 1 : ratio < LOD_RATIO[2] ? 2 : -1;
            const had = site.want;
            if (had >= 0 && had !== want) { // keep the current level until the distance clearly leaves its range
                const outer = LOD_RATIO[had] * HYSTERESIS;
                const inner = had > 0 ? LOD_RATIO[had - 1] / HYSTERESIS : 0;
                if (ratio < outer && ratio >= inner) want = had;
            }
            if (want === 0 && closeMix < 0.5) want = 1;  // full detail belongs to the follow view
            site.want = want;
            if (want >= 0) this.buckets[want].push(site);
        }

        // Caps, nearest first: a site over its level's cap drops to the next coarser level.
        for (let lod = 0; lod < 3; lod++) {
            const bucket = this.buckets[lod];
            if (bucket.length > CAPS[lod]) {
                bucket.sort((a, b) => a.dist - b.dist);
                const overflow = bucket.splice(CAPS[lod]);
                for (const site of overflow) {
                    site.want = lod === 2 ? -1 : lod + 1;
                    if (lod < 2) this.buckets[lod + 1].push(site);
                }
            }
        }

        for (const site of this.sites) {
            if (site.blocked) continue;
            if (site.want < 0) this.hide(site);
            else this.show(site, time);
        }
    }

    show(site, time) {
        const library = this.library;
        const id = site.asset.id;
        let lod = -1;
        for (const candidate of [site.want, site.want + 1, site.want + 2, site.want - 1, site.want - 2]) {
            if (candidate < 0 || candidate > 2) continue;
            if (library.has(id, candidate)) { lod = candidate; break; }
        }
        if (!library.has(id, site.want)) library.request(id, site.want, site.dist);
        else library.get(id, site.want, time);
        if (lod < 0) { this.hide(site); return; }

        if (!site.group) {
            site.group = new THREE.Group();
            this.group.add(site.group);
            this.place(site);
        }
        if (site.shownId !== id || site.shownLod !== lod) {
            this.clearMeshes(site);
            const template = library.get(id, lod, time);
            library.acquire(id, lod);
            for (const part of template.parts) site.group.add(new THREE.Mesh(part.geometry, part.material));
            site.shownId = id;
            site.shownLod = lod;
        }
        site.group.visible = true;
    }

    clearMeshes(site) {
        if (!site.group) return;
        for (const child of [...site.group.children]) site.group.remove(child);
        if (site.shownLod >= 0) this.library.release(site.shownId, site.shownLod);
        site.shownId = null;
        site.shownLod = -1;
    }

    hide(site) {
        if (!site.group) return;
        site.group.visible = false;
        this.clearMeshes(site); // frees the template for eviction; shared geometry makes re-adding cheap
        site.want = -1;
    }

    place(site) {
        const group = site.group;
        geoToVec(site.lat, site.lon, R + site.base + (site.lift ? TERRAIN_LIFT : 0), group.position);
        group.quaternion.copy(site.quaternion);
        group.scale.set(site.size, site.size * site.yMul, site.size);
        group.updateMatrixWorld(true);
    }

    dispose() {
        for (const site of this.sites) this.clearMeshes(site);
        this.scene.remove(this.group);
        this.sites = [];
        this.grid.clear();
    }
}
