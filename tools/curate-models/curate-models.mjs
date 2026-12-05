// Curates the heavy terrain / mountain / cliff GLBs in models/ into small, globe-ready variants.
//
//   npm install
//   npm run survey      (no files written: shows what each source contains and what would be split or dropped)
//   npm run curate      (writes models/curated/*.glb and models/curated/manifest.json)
//   node curate-models.mjs --only snow_mountain_pack_05,hero_mountain     (just these sources; manifest is merged)
//
// What it does to every source in SOURCES:
//   1. flattens the scene and reads every triangle primitive with its world transform;
//   2. drops helper nodes (sky domes, cameras, ...), stray specks and exact duplicates;
//   3. splits packed files: primitives that stack on the same footprint with the same material are ALTERNATIVES
//      (e.g. seven overlapping terrain tiles), so each becomes its own variant instead of being drawn together;
//      small objects standing inside a tile, or a different material covering it, stay with that tile;
//      a companion that lies completely under its tile's surface is hidden geometry and is dropped;
//   4. normalises each variant: centred, ground level at y = 0, largest horizontal side = 1, edges feathered
//      to ground level and cropped to an ellipse so it can be set into the Earth without a visible rim;
//   5. writes three LODs per variant (lod0 near, lod1 regional, lod2 distant) with simplified geometry and
//      smaller textures. Materials and UVs are kept; lower LODs keep only the base colour texture.
//
// The globe (wwwroot/js/globe/scenery-library.js) reads models/curated/manifest.json. Without it the globe keeps
// its procedural terrain, so nothing breaks if this tool has not been run.

import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { flatten, weld, simplify, prune, textureCompress, cloneDocument } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ----- configuration ----------------------------------------------------------------------------------------

// kind: 'mountain' (peaks and ranges) or 'cliff' (steep rock, escarpments). biomes: which Earth colours the
// scenery picks it for: snow, desert, grass, rock, volcanic. Adjust freely: they only steer where it is used.
const SOURCES = [
    { file: 'snow_mountain_pack_05.glb', kind: 'mountain', biomes: ['snow'] },
    { file: 'mountain_low_poly.glb', kind: 'mountain', biomes: ['rock', 'grass', 'snow'] },
    { file: 'grassy_mountains_with_lakes.glb', kind: 'mountain', biomes: ['grass'] },
    { file: 'hero_mountain.glb', kind: 'mountain', biomes: ['rock', 'snow'] },
    { file: 'free_mountain.glb', kind: 'mountain', biomes: ['rock', 'grass'] },
    { file: 'moosstock_mountain_peak_3024_m.glb', kind: 'mountain', biomes: ['snow', 'rock'] },
    { file: 'rocky_glacier_-_snowy_landscape_-_terrain.glb', kind: 'mountain', biomes: ['snow'] },
    { file: 'peak_cliff_mountain_rock.glb', kind: 'cliff', biomes: ['rock', 'snow'] },
    { file: 'desert_cliffs_terrain_scan.glb', kind: 'cliff', biomes: ['desert'] },
    { file: 'wethumid_desert_-_terrain.glb', kind: 'mountain', biomes: ['desert'] },
    { file: 'volcano_terrain__environment.glb', kind: 'mountain', biomes: ['volcanic', 'rock'] },
    { file: 'terrain_ground1.glb', skip: 'flat ground tiles, no relief to use as mountains' }
];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const MODELS = path.resolve(args.models ?? path.join(HERE, '..', '..', 'models'));
const OUT = path.join(MODELS, 'curated');
const DRY = Boolean(args['dry-run']);
const ONLY = args.only ? String(args.only).split(',').map(s => s.trim()) : null;
const MAX_VARIANTS = Number(args['max-variants'] ?? 4);

const LODS = ['lod0', 'lod1', 'lod2'];
const TRIANGLES = { lod0: Number(args.lod0 ?? 50000), lod1: Number(args.lod1 ?? 6000), lod2: Number(args.lod2 ?? 600) };
const TEXTURE_SIZE = { lod0: 1024, lod1: 512, lod2: 128 };
const SIMPLIFY_ERROR = { lod0: 0.002, lod1: 0.02, lod2: 0.08 };

const HELPER_NAMES = /(sky|dome|backdrop|background|cloud|camera|light|collision|proxy|helper|gizmo)/i;
const FEATHER_START = 0.8;     // elliptical radius where heights start to fall to ground level (1 = middle of an edge)
const FEATHER_END = 1.0;       // ... and where they reach it; triangles wholly beyond are cropped
const FLAT_ASPECT = 0.02;      // a variant lower than this fraction of its footprint is flat ground, not scenery

function parseArgs(list) {
    const result = {};
    for (let i = 0; i < list.length; i++) {
        if (!list[i].startsWith('--')) continue;
        const key = list[i].slice(2);
        const next = list[i + 1];
        if (next === undefined || next.startsWith('--')) result[key] = true;
        else { result[key] = next; i++; }
    }
    return result;
}

// ----- reading -----------------------------------------------------------------------------------------------

async function createIO() {
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    try {
        const draco3d = await import('draco3dgltf');
        io.registerDependencies({
            'draco3d.decoder': await draco3d.createDecoderModule(),
            'draco3d.encoder': await draco3d.createEncoderModule()
        });
    } catch {
        // Only needed for Draco-compressed sources: npm install draco3dgltf
    }
    return io;
}

async function readFlat(io, file) {
    const doc = await io.read(file);
    await doc.transform(flatten());
    return doc;
}

function floatsOf(accessor) {
    const array = accessor.getArray();
    if (array instanceof Float32Array && !accessor.getNormalized()) return array;
    const count = accessor.getCount();
    const size = accessor.getElementSize();
    const out = new Float32Array(count * size);
    const element = new Array(size).fill(0);
    for (let i = 0; i < count; i++) {
        accessor.getElement(i, element);
        for (let k = 0; k < size; k++) out[i * size + k] = element[k];
    }
    return out;
}

function transformed(accessor, m) {
    const source = floatsOf(accessor);
    const out = new Float32Array(source.length);
    for (let i = 0; i < source.length; i += 3) {
        const x = source[i], y = source[i + 1], z = source[i + 2];
        out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
        out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    return out;
}

function indicesOf(prim, vertexCount) {
    const accessor = prim.getIndices();
    if (accessor) return Uint32Array.from(accessor.getArray());
    const out = new Uint32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) out[i] = i;
    return out;
}

function boundsOf(positions) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
        for (let k = 0; k < 3; k++) {
            const v = positions[i + k];
            if (v < min[k]) min[k] = v;
            if (v > max[k]) max[k] = v;
        }
    }
    return { min, max };
}

/** One entry per triangle primitive: where it is in the file, what it is made of, and its world-space bounds. */
function collect(doc) {
    const entries = [];
    const nodes = doc.getRoot().listNodes();
    nodes.forEach((node, nodeIndex) => {
        const mesh = node.getMesh();
        if (!mesh) return;
        const matrix = node.getWorldMatrix();
        mesh.listPrimitives().forEach((prim, primIndex) => {
            const position = prim.getAttribute('POSITION');
            if (prim.getMode() !== 4 || !position) return;
            const positions = transformed(position, matrix);
            const { min, max } = boundsOf(positions);
            const triangles = (prim.getIndices() ? prim.getIndices().getCount() : position.getCount()) / 3;
            const material = prim.getMaterial();
            entries.push({
                id: `${nodeIndex}:${primIndex}`,
                name: node.getName() || mesh.getName() || `node${nodeIndex}`,
                prim, matrix, tris: triangles, min, max,
                material: material ? material.getName() || 'material' : 'none',
                area: Math.max(1e-12, (max[0] - min[0]) * (max[2] - min[2]))
            });
        });
    });
    return entries;
}

// ----- analysis: what to drop, what to split ------------------------------------------------------------------

function overlapArea(a, b) {
    const x = Math.min(a.max[0], b.max[0]) - Math.max(a.min[0], b.min[0]);
    const z = Math.min(a.max[2], b.max[2]) - Math.max(a.min[2], b.min[2]);
    return x > 0 && z > 0 ? x * z : 0;
}

function sameBounds(a, b) {
    const size = Math.max(a.max[0] - a.min[0], a.max[2] - a.min[2], a.max[1] - a.min[1]) || 1;
    return [0, 1, 2].every(k => Math.abs(a.min[k] - b.min[k]) < size * 1e-3 && Math.abs(a.max[k] - b.max[k]) < size * 1e-3);
}

/** Highest surface of a set of triangles on a coarse XZ grid (-Infinity where nothing covers a cell). */
class HeightRaster {
    constructor(min, max, n = 160) {
        this.n = n;
        this.minX = min[0];
        this.minZ = min[2];
        this.invX = n / Math.max(1e-9, max[0] - min[0]);
        this.invZ = n / Math.max(1e-9, max[2] - min[2]);
        this.h = new Float32Array(n * n).fill(-Infinity);
    }

    add(positions, indices) {
        const { n, minX, minZ, invX, invZ, h } = this;
        for (let t = 0; t < indices.length; t += 3) {
            const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
            const ax = (positions[a] - minX) * invX, az = (positions[a + 2] - minZ) * invZ;
            const bx = (positions[b] - minX) * invX, bz = (positions[b + 2] - minZ) * invZ;
            const cx = (positions[c] - minX) * invX, cz = (positions[c + 2] - minZ) * invZ;
            const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
            if (Math.abs(den) < 1e-12) continue;
            const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
            const x1 = Math.min(n - 1, Math.floor(Math.max(ax, bx, cx)));
            const z0 = Math.max(0, Math.floor(Math.min(az, bz, cz)));
            const z1 = Math.min(n - 1, Math.floor(Math.max(az, bz, cz)));
            for (let j = z0; j <= z1; j++) {
                for (let i = x0; i <= x1; i++) {
                    const px = i + 0.5, pz = j + 0.5;
                    const w0 = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / den;
                    const w1 = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / den;
                    const w2 = 1 - w0 - w1;
                    if (w0 < 0 || w1 < 0 || w2 < 0) continue;
                    const y = w0 * positions[a + 1] + w1 * positions[b + 1] + w2 * positions[c + 1];
                    if (y > h[j * n + i]) h[j * n + i] = y;
                }
            }
        }
    }

    /** Share of this raster's covered cells that lie under `other`'s surface by more than `margin`. */
    hiddenUnder(other, margin) {
        let covered = 0;
        let hidden = 0;
        for (let i = 0; i < this.h.length; i++) {
            if (this.h[i] === -Infinity) continue;
            covered++;
            if (other.h[i] !== -Infinity && this.h[i] < other.h[i] - margin) hidden++;
        }
        return covered ? hidden / covered : 0;
    }
}

function rasterOf(entry, bounds) {
    const raster = new HeightRaster(bounds.min, bounds.max);
    const positions = transformed(entry.prim.getAttribute('POSITION'), entry.matrix);
    raster.add(positions, indicesOf(entry.prim, positions.length / 3));
    return raster;
}

function plan(entries) {
    const dropped = [];
    const total = entries.reduce((sum, e) => sum + e.tris, 0) || 1;
    const unionArea = (() => {
        const b = { min: [Infinity, 0, Infinity], max: [-Infinity, 0, -Infinity] };
        for (const e of entries) for (const k of [0, 2]) { b.min[k] = Math.min(b.min[k], e.min[k]); b.max[k] = Math.max(b.max[k], e.max[k]); }
        return Math.max(1e-12, (b.max[0] - b.min[0]) * (b.max[2] - b.min[2]));
    })();

    let live = entries.filter(e => {
        if (HELPER_NAMES.test(e.name)) { dropped.push({ name: e.name, tris: e.tris, reason: 'helper node (sky, camera, light ...)' }); return false; }
        if (e.tris < total * 0.005 && e.area < unionArea * 0.02) { dropped.push({ name: e.name, tris: e.tris, reason: 'stray speck' }); return false; }
        return true;
    });

    live.sort((a, b) => b.area - a.area || b.tris - a.tris);
    const variants = [];
    for (const e of live) {
        let owner = null;
        let duplicate = false;
        for (const v of variants) {
            const a = v.anchor;
            const inter = overlapArea(e, a);
            const iou = inter / (e.area + a.area - inter);
            const contained = inter / e.area;
            if (iou > 0.9 && e.tris === a.tris && e.material === a.material && sameBounds(e, a)) { duplicate = true; break; }
            if (iou >= 0.5) {
                if (e.material !== a.material) { owner = v; break; }  // another material over the same tile
                continue;                                              // same material, same footprint: an alternative
            }
            if (contained >= 0.8 && e.area <= a.area * 0.5) { owner = v; break; } // a small object standing on the tile
        }
        if (duplicate) dropped.push({ name: e.name, tris: e.tris, reason: 'exact duplicate of another primitive' });
        else if (owner) owner.companions.push(e);
        else variants.push({ anchor: e, companions: [] });
    }

    // A companion that lies entirely under its tile's surface is never seen.
    for (const v of variants) {
        if (!v.companions.length) continue;
        const bounds = { min: v.anchor.min, max: v.anchor.max };
        const base = rasterOf(v.anchor, bounds);
        const margin = Math.max(1e-6, (v.anchor.max[1] - v.anchor.min[1]) * 0.01);
        v.companions = v.companions.filter(c => {
            const hiddenShare = rasterOf(c, bounds).hiddenUnder(base, margin);
            if (hiddenShare < 0.97) return true;
            dropped.push({ name: c.name, tris: c.tris, reason: `hidden under ${v.anchor.name} (${Math.round(hiddenShare * 100)}% below its surface)` });
            return false;
        });
    }

    for (const v of variants) {
        const size = Math.max(v.anchor.max[0] - v.anchor.min[0], v.anchor.max[2] - v.anchor.min[2]) || 1;
        v.relief = (v.anchor.max[1] - v.anchor.min[1]) / size;
        v.tris = v.anchor.tris + v.companions.reduce((s, c) => s + c.tris, 0);
    }
    const flat = variants.filter(v => v.relief < FLAT_ASPECT);
    for (const v of flat) dropped.push({ name: v.anchor.name, tris: v.tris, reason: 'flat (no relief)' });
    let kept = variants.filter(v => v.relief >= FLAT_ASPECT).sort((a, b) => b.relief - a.relief);
    for (const v of kept.slice(MAX_VARIANTS)) dropped.push({ name: v.anchor.name, tris: v.tris, reason: `beyond the ${MAX_VARIANTS} most pronounced variants` });
    kept = kept.slice(0, MAX_VARIANTS);
    return { variants: kept, dropped };
}

// ----- building a variant -------------------------------------------------------------------------------------

function smoothstep(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}

function percentile(values, p) {
    const stride = Math.max(1, Math.floor(values.length / 200000));
    const sample = [];
    for (let i = 0; i < values.length; i += stride) sample.push(values[i]);
    sample.sort((a, b) => a - b);
    return sample[Math.min(sample.length - 1, Math.floor(sample.length * p))];
}

function smoothNormals(doc, prim) {
    const position = floatsOf(prim.getAttribute('POSITION'));
    const index = prim.getIndices().getArray();
    const n = new Float32Array(position.length);
    for (let t = 0; t < index.length; t += 3) {
        const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
        const e1x = position[b] - position[a], e1y = position[b + 1] - position[a + 1], e1z = position[b + 2] - position[a + 2];
        const e2x = position[c] - position[a], e2y = position[c + 1] - position[a + 1], e2z = position[c + 2] - position[a + 2];
        const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
        for (const o of [a, b, c]) { n[o] += nx; n[o + 1] += ny; n[o + 2] += nz; }
    }
    for (let i = 0; i < n.length; i += 3) {
        const len = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
        n[i] /= len; n[i + 1] /= len; n[i + 2] /= len;
    }
    prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(n));
}

/**
 * Rebuilds the chosen primitives as new, independent geometry: world transforms applied, centred, ground level
 * at y = 0, scaled so the largest horizontal side is 1, edges feathered and cropped. Everything else in the
 * file is removed. Returns { footprint, aspect }.
 */
async function buildVariantDocument(io, file, variant) {
    const doc = await readFlat(io, file);
    const byId = new Map(collect(doc).map(e => [e.id, e]));
    const chosen = [variant.anchor, ...variant.companions].map(e => byId.get(e.id));
    const anchorPositions = transformed(chosen[0].prim.getAttribute('POSITION'), chosen[0].matrix);
    const { min, max } = boundsOf(anchorPositions);
    const sx = max[0] - min[0] || 1;
    const sz = max[2] - min[2] || 1;
    const cx = (min[0] + max[0]) / 2;
    const cz = (min[2] + max[2]) / 2;
    const scale = 1 / Math.max(sx, sz);
    const ys = new Float32Array(anchorPositions.length / 3);
    for (let i = 0; i < ys.length; i++) ys[i] = anchorPositions[i * 3 + 1];
    const ground = percentile(ys, 0.05);

    const mesh = doc.createMesh('terrain');
    let peak = 0;
    for (const entry of chosen) {
        const prim = entry.prim;
        const source = transformed(prim.getAttribute('POSITION'), entry.matrix);
        const vertexCount = source.length / 3;
        const radius = new Float32Array(vertexCount);
        const position = new Float32Array(source.length);
        for (let i = 0; i < vertexCount; i++) {
            const x = source[i * 3], y = source[i * 3 + 1], z = source[i * 3 + 2];
            const r = Math.hypot((x - cx) / (sx / 2), (z - cz) / (sz / 2));
            radius[i] = r;
            const h = Math.max(y - ground, 0) * (1 - smoothstep(FEATHER_START, FEATHER_END, r));
            position[i * 3] = (x - cx) * scale;
            position[i * 3 + 1] = h * scale;
            position[i * 3 + 2] = (z - cz) * scale;
            if (entry === chosen[0] && position[i * 3 + 1] > peak) peak = position[i * 3 + 1];
        }

        // Keep only triangles that touch the feathered ellipse, and only the vertices they use.
        const index = indicesOf(prim, vertexCount);
        const remap = new Int32Array(vertexCount).fill(-1);
        const keep = [];
        let used = 0;
        for (let t = 0; t < index.length; t += 3) {
            const a = index[t], b = index[t + 1], c = index[t + 2];
            if (Math.min(radius[a], radius[b], radius[c]) > FEATHER_END) continue;
            for (const v of [a, b, c]) { if (remap[v] < 0) remap[v] = used++; keep.push(remap[v]); }
        }
        if (!keep.length) continue;

        const outputPosition = new Float32Array(used * 3);
        const uvSource = prim.getAttribute('TEXCOORD_0') ? floatsOf(prim.getAttribute('TEXCOORD_0')) : null;
        const outputUv = uvSource ? new Float32Array(used * 2) : null;
        const colorAccessor = prim.getAttribute('COLOR_0');
        const colorSource = colorAccessor ? floatsOf(colorAccessor) : null;
        const colorSize = colorAccessor ? colorAccessor.getElementSize() : 0;
        const outputColor = colorSource ? new Float32Array(used * colorSize) : null;
        for (let v = 0; v < vertexCount; v++) {
            const o = remap[v];
            if (o < 0) continue;
            outputPosition.set(position.subarray(v * 3, v * 3 + 3), o * 3);
            if (outputUv) outputUv.set(uvSource.subarray(v * 2, v * 2 + 2), o * 2);
            if (outputColor) outputColor.set(colorSource.subarray(v * colorSize, (v + 1) * colorSize), o * colorSize);
        }

        const out = doc.createPrimitive()
            .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(outputPosition))
            .setIndices(doc.createAccessor().setType('SCALAR').setArray(Uint32Array.from(keep)))
            .setMaterial(prim.getMaterial());
        if (outputUv) out.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(outputUv));
        if (outputColor) out.setAttribute('COLOR_0', doc.createAccessor().setType(colorSize === 4 ? 'VEC4' : 'VEC3').setArray(outputColor));
        mesh.addPrimitive(out);
    }

    // Replace the original scene content with the rebuilt mesh.
    const scene = doc.getRoot().listScenes()[0];
    for (const child of scene.listChildren()) { scene.removeChild(child); child.dispose(); }
    scene.addChild(doc.createNode('terrain').setMesh(mesh));
    await doc.transform(prune(), weld());
    for (const p of mesh.listPrimitives()) smoothNormals(doc, p);
    await doc.transform(prune());
    return { doc, footprint: [sx * scale, sz * scale], aspect: peak };
}

function triangleCount(doc) {
    let total = 0;
    for (const mesh of doc.getRoot().listMeshes()) {
        for (const prim of mesh.listPrimitives()) {
            total += prim.getIndices() ? prim.getIndices().getCount() / 3 : prim.getAttribute('POSITION').getCount() / 3;
        }
    }
    return total;
}

async function makeLod(io, base, lod) {
    const doc = cloneDocument(base);
    const target = TRIANGLES[lod];
    let error = SIMPLIFY_ERROR[lod];
    for (let pass = 0; pass < 3; pass++) {
        const have = triangleCount(doc);
        if (have <= target * 1.15) break;
        await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: target / have, error }));
        error *= 3;
    }
    for (const material of doc.getRoot().listMaterials()) {
        // Ground is matte. Without its metallic-roughness texture a factor of 1 would render the terrain as black metal.
        material.setMetallicFactor(0);
        if (lod !== 'lod0') {
            material.setNormalTexture(null).setOcclusionTexture(null).setMetallicRoughnessTexture(null).setEmissiveTexture(null);
            material.setRoughnessFactor(1);
        }
    }
    await doc.transform(prune());
    const size = TEXTURE_SIZE[lod];
    await doc.transform(textureCompress({
        encoder: sharp, targetFormat: 'webp', resize: [size, size], quality: lod === 'lod2' ? 60 : lod === 'lod1' ? 72 : 82,
        slots: /^(?!normal)/
    }));
    if (lod === 'lod0') {
        await doc.transform(textureCompress({ encoder: sharp, targetFormat: 'webp', quality: 92, resize: [size, size], slots: /normal/ }));
    }
    return doc;
}

// ----- main --------------------------------------------------------------------------------------------------

function slug(file, index) {
    return `${file.replace(/\.glb$/i, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}-${index}`;
}

async function exists(file) {
    try { await fs.access(file); return true; } catch { return false; }
}

async function main() {
    await MeshoptSimplifier.ready;
    const io = await createIO();
    const report = { generated: new Date().toISOString(), sources: [] };
    const assets = [];

    for (const source of SOURCES) {
        if (ONLY && !ONLY.some(name => source.file.startsWith(name))) continue;
        const file = path.join(MODELS, source.file);
        if (source.skip) { console.log(`- ${source.file}: skipped (${source.skip})`); report.sources.push({ file: source.file, skipped: source.skip }); continue; }
        if (!await exists(file)) { console.log(`- ${source.file}: not found, skipped`); continue; }

        console.log(`\n${source.file}`);
        const doc = await readFlat(io, file);
        const entries = collect(doc);
        const result = plan(entries);
        const row = { file: source.file, primitives: entries.length, triangles: entries.reduce((s, e) => s + e.tris, 0), dropped: result.dropped, variants: [] };
        console.log(`  ${entries.length} primitives, ${row.triangles} triangles -> ${result.variants.length} variant(s), ${result.dropped.length} dropped`);
        for (const d of result.dropped) console.log(`    dropped ${d.name} (${d.tris} tris): ${d.reason}`);

        let index = 0;
        for (const variant of result.variants) {
            const id = slug(source.file, index++);
            row.variants.push({ id, anchor: variant.anchor.name, companions: variant.companions.map(c => c.name), triangles: variant.tris, relief: +variant.relief.toFixed(3) });
            console.log(`  ${id}: ${variant.tris} tris, relief ${variant.relief.toFixed(3)}, ${variant.companions.length} companion(s)`);
            if (DRY) continue;

            const built = await buildVariantDocument(io, file, variant);
            const files = {};
            const tris = {};
            const bytes = {};
            for (const lod of LODS) {
                const lodDoc = await makeLod(io, built.doc, lod);
                const name = `${id}.${lod}.glb`;
                const binary = await io.writeBinary(lodDoc);
                await fs.mkdir(OUT, { recursive: true });
                await fs.writeFile(path.join(OUT, name), binary);
                files[lod] = name;
                tris[lod] = triangleCount(lodDoc);
                bytes[lod] = binary.byteLength;
                console.log(`    ${name}: ${tris[lod]} tris, ${(binary.byteLength / 1024).toFixed(0)} KB`);
            }
            assets.push({
                id, source: source.file, kind: source.kind, biomes: source.biomes,
                footprint: built.footprint.map(v => +v.toFixed(4)), aspect: +built.aspect.toFixed(4),
                files, tris, bytes
            });
        }
        report.sources.push(row);
    }

    if (DRY) { console.log('\nSurvey only: nothing written.'); return; }

    const manifestPath = path.join(OUT, 'manifest.json');
    let merged = assets;
    if (ONLY && await exists(manifestPath)) {
        const old = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
        const touched = new Set(assets.map(a => a.source));
        merged = [...old.assets.filter(a => !touched.has(a.source)), ...assets];
    }
    await fs.mkdir(OUT, { recursive: true });
    await fs.writeFile(manifestPath, JSON.stringify({ version: 1, generated: report.generated, lods: LODS, assets: merged }, null, 2));
    await fs.writeFile(path.join(OUT, 'curation-report.json'), JSON.stringify(report, null, 2));
    console.log(`\nWrote ${merged.length} asset(s) to ${OUT}`);
}

main().catch(error => { console.error(error); process.exit(1); });
