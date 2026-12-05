// Loads the curated terrain variants (models/curated, made by tools/curate-models) on demand.
//
// manifest.json lists each variant with three files: lod0 (near, full detail), lod1 (regional), lod2 (distant).
// Nothing but the manifest is fetched up front; the scenery asks for a (variant, lod) with request() and shows
// whatever is already loaded in the meantime. One file is in flight at a time, nearest request first. Loaded
// templates are shared by every site that uses the variant (the same geometry and material are drawn at each
// site), counted while in use, and the least recently used ones are released when more than the budget is held.
// A missing manifest or a file that fails only means that scenery is not drawn.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { modelUrl } from './asset-library.js';

const FOLDER = 'curated/';
const MANIFEST = FOLDER + 'manifest.json';
const BUDGET = { 0: 3, 1: 8, 2: 16 };  // unused templates kept per LOD; lod0 is the heavy one, so it is the tightest

function matte(material) {
    const source = material.isMeshStandardMaterial ? material : null;
    const standard = source || new THREE.MeshStandardMaterial({
        name: material.name, color: material.color, map: material.map, normalMap: material.normalMap,
        side: material.side, vertexColors: material.vertexColors
    });
    standard.metalness = 0;
    standard.metalnessMap = null;
    if (!standard.roughnessMap) standard.roughness = 1;
    if (standard.map) standard.map.anisotropy = 4;
    if (standard !== material) material.dispose();
    return standard;
}

function disposeTemplate(template) {
    for (const part of template.parts) {
        part.geometry.dispose();
        const material = part.material;
        for (const value of Object.values(material)) if (value && value.isTexture) value.dispose();
        material.dispose();
    }
}

export class SceneryLibrary {
    constructor(onStatus) {
        this.onStatus = onStatus || null;
        this.assets = [];
        this.byId = new Map();
        this.templates = new Map();   // "id:lod" -> { parts, uses, last, lod, tris }
        this.wanted = new Map();      // "id:lod" -> { id, lod, priority }
        this.loading = null;
        this.failed = new Set();
        this.loader = new GLTFLoader();
        this.onReady = null;          // (id, lod) => void
        this.disposed = false;
    }

    /** Fetches the manifest. Resolves true when at least one variant is available. */
    async init() {
        try {
            const response = await fetch(modelUrl(MANIFEST));
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const manifest = await response.json();
            if (this.disposed) return false;
            this.assets = (manifest.assets || []).filter(a => a.files && a.files.lod2);
            for (const asset of this.assets) this.byId.set(asset.id, asset);
            return this.assets.length > 0;
        } catch (error) {
            console.info('No curated terrain scenery (run tools/curate-models to create models/curated); using the procedural terrain only.', error.message || error);
            return false;
        }
    }

    has(id, lod) {
        return this.templates.has(`${id}:${lod}`);
    }

    /** Parts of a loaded template, or null. Marks the template as recently used. */
    get(id, lod, time) {
        const template = this.templates.get(`${id}:${lod}`);
        if (!template) return null;
        template.last = time;
        return template;
    }

    /** Asks for a template; a lower `priority` number (the distance to the camera) is loaded first. */
    request(id, lod, priority) {
        const key = `${id}:${lod}`;
        if (this.disposed || this.templates.has(key) || this.failed.has(key)) return;
        if (this.loading && this.loading.id === id && this.loading.lod === lod) return;   // already downloading
        const queued = this.wanted.get(key);
        if (queued) queued.priority = Math.min(queued.priority, priority);
        else this.wanted.set(key, { id, lod, priority });
        this.pump();
    }

    /** Forgets requests nothing needs any more (called with the keys still wanted this pass). */
    resetWanted() {
        for (const entry of this.wanted.values()) entry.priority = Infinity;
    }

    async pump() {
        if (this.loading || this.disposed) return;
        let best = null;
        for (const entry of this.wanted.values()) {
            if (entry.priority === Infinity) continue;
            if (!best || entry.priority < best.priority || (entry.priority === best.priority && entry.lod > best.lod)) best = entry;
        }
        if (!best) return;
        this.wanted.delete(`${best.id}:${best.lod}`);
        this.loading = best;
        try {
            await this.load(best.id, best.lod);
        } finally {
            this.loading = null;
            this.pump();
        }
    }

    async load(id, lod) {
        const key = `${id}:${lod}`;
        const asset = this.byId.get(id);
        if (!asset || !asset.files || !asset.files[`lod${lod}`]) {
            this.failed.add(key);
            return;
        }
        try {
            const gltf = await this.loader.loadAsync(modelUrl(FOLDER + asset.files[`lod${lod}`]));
            if (this.disposed) return;
            gltf.scene.updateMatrixWorld(true);
            const parts = [];
            let tris = 0;
            gltf.scene.traverse(node => {
                if (!node.isMesh) return;
                const geometry = node.geometry;
                if (!node.matrixWorld.equals(new THREE.Matrix4())) geometry.applyMatrix4(node.matrixWorld);
                geometry.computeBoundingSphere();
                const material = Array.isArray(node.material) ? node.material[0] : node.material;
                parts.push({ geometry, material: matte(material) });
                tris += (geometry.index ? geometry.index.count : geometry.getAttribute('position').count) / 3;
            });
            this.templates.set(key, { parts, uses: 0, last: performance.now(), lod, tris, id });
            this.trim();
            if (this.onReady) this.onReady(id, lod);
        } catch (error) {
            console.warn(`${asset.files[`lod${lod}`]} could not be loaded; that scenery detail is skipped.`, error);
            this.failed.add(key);
        }
    }

    acquire(id, lod) {
        const template = this.templates.get(`${id}:${lod}`);
        if (template) template.uses++;
    }

    release(id, lod) {
        const template = this.templates.get(`${id}:${lod}`);
        if (template && template.uses > 0) template.uses--;
    }

    /**
     * Releases unused templates that the scenery no longer asks for. `keep` holds the "id:lod" keys still wanted;
     * anything else that no placement draws and that has not been used for `graceMs` is disposed, so the heavy
     * lod0/lod1 files of an area the aircraft has left do not stay in memory.
     */
    prune(keep, graceMs, now = performance.now()) {
        for (const [key, template] of this.templates) {
            if (template.uses > 0 || (keep && keep.has(key))) continue;
            if (now - template.last < graceMs) continue;
            disposeTemplate(template);
            this.templates.delete(key);
        }
    }

    /** Releases the least recently used unused templates beyond the per-LOD budget. */
    trim() {
        for (const lod of [0, 1, 2]) {
            const held = [...this.templates.values()].filter(t => t.lod === lod);
            let extra = held.length - BUDGET[lod];
            if (extra <= 0) continue;
            held.sort((a, b) => a.last - b.last);
            for (const template of held) {
                if (extra <= 0) break;
                if (template.uses > 0) continue;
                disposeTemplate(template);
                this.templates.delete(`${template.id}:${lod}`);
                extra--;
            }
        }
    }

    dispose() {
        this.disposed = true;
        this.onReady = null;
        this.wanted.clear();
        for (const template of this.templates.values()) disposeTemplate(template);
        this.templates.clear();
    }
}
