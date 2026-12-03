import { readFileSync, writeFileSync } from 'node:fs';
import { feature } from 'topojson-client';

const SOURCE = process.argv[2] || 'node_modules/world-atlas/countries-50m.json';
const TOLERANCE = Number(process.argv[3] || 0.1);
const OUTPUT = process.argv[4] || '../../src/SkynetDispatch.Server/wwwroot/js/world-data.js';
const MIN_AREA = Number(process.argv[5] || 0.05);
const LABEL_AREA = 6;
const PRECISION = 100;
const BOX = { west: -20, east: 72, south: 8, north: 64 };

const atX = (a, b, x) => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])];
const atY = (a, b, y) => [a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]), y];

const EDGES = [
    [p => p[0] >= BOX.west, (a, b) => atX(a, b, BOX.west)],
    [p => p[0] <= BOX.east, (a, b) => atX(a, b, BOX.east)],
    [p => p[1] >= BOX.south, (a, b) => atY(a, b, BOX.south)],
    [p => p[1] <= BOX.north, (a, b) => atY(a, b, BOX.north)]
];

function clipRing(ring) {
    let points = ring.slice(0, -1);
    for (const [inside, intersect] of EDGES) {
        if (points.length === 0) break;
        const out = [];
        for (let i = 0; i < points.length; i++) {
            const current = points[i];
            const previous = points[(i + points.length - 1) % points.length];
            const currentIn = inside(current);
            const previousIn = inside(previous);
            if (currentIn) {
                if (!previousIn) out.push(intersect(previous, current));
                out.push(current);
            } else if (previousIn) {
                out.push(intersect(previous, current));
            }
        }
        points = out;
    }
    return points;
}

function perpendicular(p, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = dx * dx + dy * dy;
    if (length === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function douglasPeucker(points) {
    if (points.length < 3) return points;
    let index = 0;
    let max = 0;
    const first = points[0];
    const last = points[points.length - 1];
    for (let i = 1; i < points.length - 1; i++) {
        const d = perpendicular(points[i], first, last);
        if (d > max) {
            max = d;
            index = i;
        }
    }
    if (max <= TOLERANCE) return [first, last];
    const left = douglasPeucker(points.slice(0, index + 1));
    const right = douglasPeucker(points.slice(index));
    return left.slice(0, -1).concat(right);
}

function simplifyRing(points) {
    if (points.length < 4) return points;
    let far = 1;
    let max = 0;
    for (let i = 1; i < points.length; i++) {
        const d = Math.hypot(points[i][0] - points[0][0], points[i][1] - points[0][1]);
        if (d > max) {
            max = d;
            far = i;
        }
    }
    const a = douglasPeucker(points.slice(0, far + 1));
    const b = douglasPeucker(points.slice(far).concat([points[0]]));
    return a.slice(0, -1).concat(b.slice(0, -1));
}

function area(points) {
    let sum = 0;
    for (let i = 0; i < points.length; i++) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[(i + 1) % points.length];
        sum += x1 * y2 - x2 * y1;
    }
    return sum / 2;
}

function centroid(points) {
    let cx = 0;
    let cy = 0;
    let a = 0;
    for (let i = 0; i < points.length; i++) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[(i + 1) % points.length];
        const f = x1 * y2 - x2 * y1;
        cx += (x1 + x2) * f;
        cy += (y1 + y2) * f;
        a += f;
    }
    a /= 2;
    return a === 0 ? points[0] : [cx / (6 * a), cy / (6 * a)];
}

function encodeSigned(value) {
    let v = value < 0 ? ~(value << 1) : value << 1;
    let out = '';
    while (v >= 0x20) {
        out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
        v >>= 5;
    }
    return out + String.fromCharCode(v + 63);
}

function encodeRing(points) {
    let lat = 0;
    let lon = 0;
    let out = '';
    for (const [x, y] of points) {
        const nextLat = Math.round(y * PRECISION);
        const nextLon = Math.round(x * PRECISION);
        out += encodeSigned(nextLat - lat) + encodeSigned(nextLon - lon);
        lat = nextLat;
        lon = nextLon;
    }
    return out;
}

const topology = JSON.parse(readFileSync(SOURCE, 'utf8'));
const collection = feature(topology, topology.objects.countries);
const countries = [];
let pointCount = 0;

for (const item of collection.features) {
    const geometry = item.geometry;
    if (!geometry) continue;
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const rings = [];
    let largest = null;

    for (const polygon of polygons) {
        polygon.forEach((ring, ringIndex) => {
            const clipped = clipRing(ring);
            if (clipped.length < 3) return;
            const simplified = simplifyRing(clipped);
            const size = Math.abs(area(simplified));
            if (simplified.length < 3 || size < MIN_AREA) return;
            rings.push(encodeRing(simplified));
            pointCount += simplified.length;
            if (ringIndex === 0 && (!largest || size > largest.size)) largest = { size, points: simplified };
        });
    }

    if (rings.length === 0) continue;
    const label = largest && largest.size >= LABEL_AREA
        ? centroid(largest.points).map(v => Math.round(v * 10) / 10)
        : null;
    countries.push({ name: item.properties.name, rings, label });
}

const body = `const WorldData = ${JSON.stringify({ precision: PRECISION, countries })};\n`;
writeFileSync(OUTPUT, body);
console.log(`${countries.length} countries, ${pointCount} points, ${body.length} bytes written to ${OUTPUT}`);
