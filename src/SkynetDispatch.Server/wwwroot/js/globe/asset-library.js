// Loads the downloaded airport and building models (and the populated-places points used to decide where
// scenery goes) from the local /models route and turns them into ready-to-use templates. Nothing here is
// fetched from outside the project. This is the only model loader the globe uses for scenery.
//
// Files (as they sit in the models folder):
//   airport.glb                      one airport, instanced for every airport in the simulation
//   buildings.glb                    generic mixed-use buildings (about ten separate buildings)
//   new_york_buildings.glb           New York style towers (about nineteen separate buildings)
//   realistic_chicago_buildings.glb  one Chicago city block
//   Trial to program earth surface/ne_10m_populated_places/*.shp   place points (coordinates only)
// star_wars_buildings_coruscant.glb and airport_final_big_scene.glb are deliberately not used: the first is a
// fictional city and the second is a whole scene rather than a single airport to repeat.
//
// The files were exported from different tools and their scale and orientation are not known up front, so
// every template is measured at load time (world-space bounding box with all node transforms applied),
// stood on y = 0 and centred. Building templates are scaled so their largest dimension is 1; the caller
// scales them to whatever size the scene needs. The airport template is rotated so its longest horizontal
// side lies along +X (the runway axis in AirportProps) and scaled to length 1.
//
// Nothing is downloaded when the library is created. The scene asks for a file with request(key) when the view
// needs it (the airport model when an airport is near the followed aircraft, a building set when scenery is
// placed). Each file is fetched at most once, one at a time, lightest first; a file that fails is not retried.
// bakeParts() flattens a template into a few geometry/material pairs so the scene can draw any number of copies
// with InstancedMesh instead of cloning a mesh hierarchy per placement.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PlaceIndex } from './places.js';

const BASE = '/models/';

export const ASSET_FILES = {
    airport: 'airport.glb',
    mixed: 'buildings.glb',
    newYork: 'new_york_buildings.glb',
    chicago: 'realistic_chicago_buildings.glb',
    places: 'Trial to program earth surface/ne_10m_populated_places/ne_10m_populated_places.shp'
};

export const EARTH_FILE = 'Trial to program earth surface/earth_dispatcher.glb';

// Container node whose children are the separate buildings of each file (null: the whole scene is one building).
const CONTAINERS = { mixed: 'RootNode', newYork: 'GLTF_SceneRootNode', chicago: null };
// Download order when several files are waiting: roughly smallest file first (airport.glb is by far the largest).
const LOAD_ORDER = { places: 0, chicago: 1, mixed: 2, newYork: 3, airport: 4 };
const LABELS = {
    airport: 'airport model', mixed: 'building models', newYork: 'New York building models',
    chicago: 'Chicago building models', places: 'populated places'
};

/** URL under /models for a file name that may contain spaces or other characters that must be escaped. */
export function modelUrl(file) {
    return BASE + file.split('/').map(encodeURIComponent).join('/');
}

function simplifyMaterial(material) {
    if (!material.isMeshPhysicalMaterial) return material;
    const simple = new THREE.MeshStandardMaterial({
        name: material.name,
        color: material.color,
        map: material.map,
        roughness: material.roughness,
        metalness: material.metalness,
        normalMap: material.normalMap,
        emissive: material.emissive,
        emissiveMap: material.emissiveMap,
        transparent: material.transparent,
        opacity: material.opacity,
        side: material.side,
        alphaTest: material.alphaTest,
        vertexColors: material.vertexColors
    });
    material.dispose(); // its textures now belong to the replacement
    return simple;
}

function lighten(root) {
    root.traverse(node => {
        if (!node.isMesh) return;
        node.material = Array.isArray(node.material) ? node.material.map(simplifyMaterial) : simplifyMaterial(node.material);
        node.castShadow = false;
        node.receiveShadow = false;
    });
}

function hasMesh(node) {
    let found = false;
    node.traverse(child => { if (child.isMesh) found = true; });
    return found;
}

/** Copy of `node` with its full world transform baked in, standing alone under a fresh group. */
function bake(node) {
    const holder = new THREE.Group();
    const copy = node.clone(true);
    copy.matrixAutoUpdate = false;
    copy.matrix.copy(node.matrixWorld);
    holder.add(copy);
    holder.updateMatrixWorld(true);
    return holder;
}

/**
 * Template whose footprint is centred on the origin and whose lowest point is y = 0, scaled so the largest
 * dimension is 1. `aspect` is height / largest dimension, `span` is the longer horizontal side, `width` and
 * `depth` are the x and z extents (after the optional quarter turn) as fractions of the largest dimension.
 */
function normalise(node, { alignLongestToX = false } = {}) {
    let holder = bake(node);
    let box = new THREE.Box3().setFromObject(holder);
    const size = box.getSize(new THREE.Vector3());
    let turn = 0;
    if (alignLongestToX && size.z > size.x) turn = Math.PI / 2;

    const outer = new THREE.Group();
    outer.add(holder);
    outer.rotation.y = turn;
    outer.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(outer);
    box.getSize(size);

    const largest = Math.max(size.x, size.y, size.z) || 1;
    const unit = 1 / largest;
    const center = box.getCenter(new THREE.Vector3());
    const wrapper = new THREE.Group();
    wrapper.add(outer);
    wrapper.scale.setScalar(unit);
    wrapper.position.set(-center.x * unit, -box.min.y * unit, -center.z * unit);

    const template = new THREE.Group();
    template.add(wrapper);
    template.userData.aspect = size.y / largest;
    template.userData.span = Math.max(size.x, size.z) / largest;
    template.userData.width = size.x / largest;
    template.userData.depth = size.z / largest;
    return template;
}

/** Separate buildings inside a file: the children of the named container node, or the whole scene. */
function parts(gltf, containerName) {
    gltf.scene.updateMatrixWorld(true);
    let container = null;
    gltf.scene.traverse(node => { if (!container && node.name === containerName) container = node; });
    const list = container ? container.children.filter(hasMesh) : [];
    return list.length ? list : [gltf.scene];
}

function disposeTree(root) {
    root.traverse(node => {
        if (node.geometry) node.geometry.dispose();
        if (node.material) {
            for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
                for (const value of Object.values(material)) if (value && value.isTexture) value.dispose();
                material.dispose();
            }
        }
    });
}

// ----- instancing parts ---------------------------------------------------------------------------------------

const KEPT_ATTRIBUTES = ['position', 'normal', 'uv', 'color'];
const partsCache = new WeakMap();

/** Copy of a geometry with only the attributes the scenery needs, transformed by `matrix`, always indexed. */
function reduced(geometry, matrix) {
    const copy = geometry.clone();
    for (const name of Object.keys(copy.attributes)) if (!KEPT_ATTRIBUTES.includes(name)) copy.deleteAttribute(name);
    copy.morphAttributes = {};
    copy.applyMatrix4(matrix);
    const count = copy.getAttribute('position').count;
    if (!copy.getAttribute('uv')) copy.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    if (!copy.index) {
        const sequence = new Uint32Array(count);
        for (let i = 0; i < count; i++) sequence[i] = i;
        copy.setIndex(new THREE.BufferAttribute(sequence, 1));
    }
    if (!copy.getAttribute('normal')) copy.computeVertexNormals();
    return copy;
}

/**
 * Flattens a template into `[{ geometry, material }]`, with every mesh's transform (relative to the template root)
 * baked into the geometry and meshes that share a material merged. Draw one InstancedMesh per entry and give every
 * instance the placement matrix of the template. Results are cached per template and are owned by it: callers must
 * not dispose them (AssetLibrary.dispose() releases the source models).
 */
export function bakeParts(template) {
    const cached = partsCache.get(template);
    if (cached) return cached;
    template.updateMatrixWorld(true);
    const inverse = new THREE.Matrix4().copy(template.matrixWorld).invert();
    const byMaterial = new Map();
    const result = [];
    const relative = new THREE.Matrix4();

    template.traverse(node => {
        if (!node.isMesh || node.isSkinnedMesh || !node.geometry.getAttribute('position')) return;
        relative.multiplyMatrices(inverse, node.matrixWorld);
        if (Array.isArray(node.material)) {
            // Several materials in one geometry (draw groups): kept whole, never merged.
            result.push({ geometry: reduced(node.geometry, relative), material: node.material, groups: true });
            return;
        }
        let list = byMaterial.get(node.material);
        if (!list) byMaterial.set(node.material, list = []);
        list.push(reduced(node.geometry, relative));
    });

    for (const [material, list] of byMaterial) {
        let merged = null;
        try {
            merged = list.length === 1 ? list[0] : mergeGeometries(list, false);
        } catch (error) {
            merged = null;
        }
        if (merged) {
            if (merged !== list[0]) list.forEach(geometry => geometry.dispose());
            result.push({ geometry: merged, material });
        } else {
            for (const geometry of list) result.push({ geometry, material }); // attribute sets differ: keep them apart
        }
    }
    partsCache.set(template, result);
    return result;
}

function disposeParts(template) {
    const cached = partsCache.get(template);
    if (!cached) return;
    for (const part of cached) part.geometry.dispose();
    partsCache.delete(template);
}

// ----- library -----------------------------------------------------------------------------------------------

export class AssetLibrary {
    /** @param {(text: string) => void} [onStatus] */
    constructor(onStatus) {
        this.loader = new GLTFLoader();
        this.onStatus = onStatus || null;
        this.onReady = null;        // (key) => void, called after a file has been loaded and prepared
        this.airport = null;
        this.buildings = { mixed: [], newYork: [], chicago: [] };
        this.places = null;
        this.sources = [];
        this.states = new Map();    // key -> 'queued' | 'loading' | 'ready' | 'failed'
        this.tasks = new Map();     // key -> Promise<boolean>
        this.queue = [];
        this.running = false;
        this.disposed = false;
    }

    /** 'idle' until something asks for the file, then 'queued', 'loading', 'ready' or 'failed'. */
    status(key) {
        return this.states.get(key) || 'idle';
    }

    /**
     * Asks for one file. Each file is fetched at most once and only one is in flight at a time, lightest first.
     * Resolves true when the file is ready and false when it is not available (missing, unreadable, or the
     * library was disposed). Never rejects, so callers can ignore the result and check status() later.
     */
    request(key) {
        if (this.disposed || !(key in ASSET_FILES)) return Promise.resolve(false);
        let task = this.tasks.get(key);
        if (!task) {
            this.states.set(key, 'queued');
            task = new Promise(resolve => this.queue.push({ key, resolve }));
            this.tasks.set(key, task);
            this.pump();
        }
        return task;
    }

    say(text) {
        if (this.onStatus && !this.disposed) this.onStatus(text);
    }

    async pump() {
        if (this.running) return;
        this.running = true;
        try {
            while (this.queue.length && !this.disposed) {
                this.queue.sort((a, b) => LOAD_ORDER[a.key] - LOAD_ORDER[b.key]);
                const { key, resolve } = this.queue.shift();
                this.states.set(key, 'loading');
                this.say(`Loading ${LABELS[key]}`);
                const ok = await this.loadFile(key);
                this.states.set(key, ok ? 'ready' : 'failed');
                this.say(ok ? `${LABELS[key]} ready` : `${LABELS[key]} unavailable`);
                resolve(ok);
                if (ok && !this.disposed && this.onReady) {
                    try {
                        this.onReady(key);
                    } catch (error) {
                        console.warn(`${LABELS[key]} could not be applied to the scene.`, error);
                    }
                }
            }
        } finally {
            for (const job of this.queue.splice(0)) { // only left over when the library was disposed
                this.states.set(job.key, 'failed');
                job.resolve(false);
            }
            this.running = false;
        }
    }

    /** Loads and prepares one file. Never throws; false means the scenery that needs it is skipped. */
    async loadFile(key) {
        if (key === 'places') return this.loadPlaces();
        let gltf;
        try {
            gltf = await this.loader.loadAsync(modelUrl(ASSET_FILES[key]));
        } catch (error) {
            console.warn(`${ASSET_FILES[key]} could not be loaded; scenery that needs it is skipped.`, error);
            return false;
        }
        if (this.disposed) {
            disposeTree(gltf.scene);
            return false;
        }
        this.sources.push(gltf.scene);
        try {
            lighten(gltf.scene);
            gltf.scene.updateMatrixWorld(true);
            if (key === 'airport') {
                this.airport = normalise(gltf.scene, { alignLongestToX: true });
            } else {
                this.buildings[key] = parts(gltf, CONTAINERS[key]).map(node => normalise(node));
            }
            return true;
        } catch (error) {
            console.warn(`${ASSET_FILES[key]} could not be prepared; scenery that needs it is skipped.`, error);
            if (key === 'airport') this.airport = null;
            else this.buildings[key] = [];
            return false;
        }
    }

    async loadPlaces() {
        try {
            const response = await fetch(modelUrl(ASSET_FILES.places));
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const places = PlaceIndex.parse(await response.arrayBuffer());
            if (this.disposed) return false;
            this.places = places;
            return Boolean(places);
        } catch (error) {
            console.warn('Populated places could not be loaded; no city scenery is placed.', error);
            return false;
        }
    }

    /** True when at least one building template exists. */
    get hasBuildings() {
        return Object.values(this.buildings).some(list => list.length > 0);
    }

    dispose() {
        this.disposed = true;
        this.onReady = null;
        for (const job of this.queue.splice(0)) job.resolve(false);
        if (this.airport) disposeParts(this.airport);
        for (const list of Object.values(this.buildings)) list.forEach(disposeParts);
        for (const source of this.sources) disposeTree(source);
        this.sources = [];
        this.airport = null;
        this.buildings = { mixed: [], newYork: [], chicago: [] };
        this.places = null;
    }
}
