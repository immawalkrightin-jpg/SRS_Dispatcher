// Geographic helpers for the 3D globe. Pure math; no scene state.
//
// World frame used by the globe scene (right-handed, Y up):
//   +Y = north pole, +Z = (lat 0, lon 0), +X = (lat 0, lon 90E)
//   position(lat, lon) = ( cos(lat) sin(lon), sin(lat), cos(lat) cos(lon) ) * radius
//
// Earth model calibration (measured from models/earth.glb, see docs/FRONTEND_ASSESSMENT.md):
//   mesh-local axes: +X = (0N, 0E), +Y = (0N, 90E), +Z = north pole
//   texture: u = (lon + 180) / 360, v = (lat + 90) / 180, v = 0 at the TOP row of the image,
//   which holds the south pole. The mesh is stretched about 1.05% along its polar axis.

export const GLOBE_RADIUS = 100;                       // scene units
export const EARTH_RADIUS_KM = 6371.0088;
export const UNITS_PER_KM = GLOBE_RADIUS / EARTH_RADIUS_KM;

const DEG = Math.PI / 180;
const MAX_LAT = 89.9; // keep the east/north frame defined at the poles

// mesh-local (x: lon0, y: lon90E, z: north)  ->  world (x: lon90E, y: north, z: lon0)
export const EARTH_LOCAL_TO_WORLD = [
    0, 1, 0, 0,
    0, 0, 1, 0,
    1, 0, 0, 0,
    0, 0, 0, 1
]; // row-major, for Matrix4.set()

// Polar axis of the Earth mesh is longer than its equatorial radius by this factor.
export const EARTH_POLAR_STRETCH = 9.9757662 / 9.8723135;
export const EARTH_MESH_EQUATOR_RADIUS = 9.8723135;

export function clampLat(lat) {
    return Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
}

/** Writes the world position of (lat, lon) at `radius` into `out` (anything with set(x, y, z)). */
export function geoToVec(lat, lon, radius, out) {
    const phi = clampLat(lat) * DEG;
    const lam = lon * DEG;
    const c = Math.cos(phi);
    return out.set(c * Math.sin(lam) * radius, Math.sin(phi) * radius, c * Math.cos(lam) * radius);
}

/** Fills `up`, `east`, `north` (unit vectors, anything with set()) for the point (lat, lon). */
export function localFrame(lat, lon, up, east, north) {
    const phi = clampLat(lat) * DEG;
    const lam = lon * DEG;
    const cp = Math.cos(phi);
    const sp = Math.sin(phi);
    const cl = Math.cos(lam);
    const sl = Math.sin(lam);
    up.set(cp * sl, sp, cp * cl);
    east.set(cl, 0, -sl);                 // d(position)/d(lon), normalised
    north.set(-sp * sl, cp, -sp * cl);    // d(position)/d(lat), normalised
}

/** Direction vector for a compass bearing (degrees clockwise from north) in the tangent plane. */
export function bearingVector(bearingDeg, east, north, out) {
    const b = bearingDeg * DEG;
    return out.set(
        north.x * Math.cos(b) + east.x * Math.sin(b),
        north.y * Math.cos(b) + east.y * Math.sin(b),
        north.z * Math.cos(b) + east.z * Math.sin(b));
}

/** Initial great-circle bearing (degrees, 0-360) from point 1 to point 2. */
export function bearing(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * DEG;
    const p2 = lat2 * DEG;
    const dl = (lon2 - lon1) * DEG;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.atan2(y, x) / DEG + 360) % 360;
}

/**
 * Samples the great-circle path through the waypoints (spherical interpolation, so the rail
 * follows the same geometry the server uses). Returns plain {x, y, z} points at `radius`.
 * Each leg gets at most one sample per `stepDeg` degrees of arc; the total is capped.
 */
export function greatCirclePath(waypoints, radius, stepDeg = 1.2, maxPoints = 600) {
    const out = [];
    if (!waypoints || waypoints.length < 2) return out;
    const a = { x: 0, y: 0, z: 0 };
    const b = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < waypoints.length - 1; i++) {
        geoToVec(waypoints[i].lat, waypoints[i].lon, 1, setter(a));
        geoToVec(waypoints[i + 1].lat, waypoints[i + 1].lon, 1, setter(b));
        const dot = Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z));
        const omega = Math.acos(dot);
        const steps = Math.max(1, Math.ceil((omega / DEG) / stepDeg));
        const sinO = Math.sin(omega);
        for (let s = i === 0 ? 0 : 1; s <= steps; s++) {
            const t = s / steps;
            const k1 = sinO < 1e-9 ? 1 - t : Math.sin((1 - t) * omega) / sinO;
            const k2 = sinO < 1e-9 ? t : Math.sin(t * omega) / sinO;
            out.push({
                x: (a.x * k1 + b.x * k2) * radius,
                y: (a.y * k1 + b.y * k2) * radius,
                z: (a.z * k1 + b.z * k2) * radius
            });
        }
    }
    if (out.length <= maxPoints) return out;
    const stride = Math.ceil(out.length / maxPoints);
    const thin = out.filter((_, index) => index % stride === 0);
    if (thin[thin.length - 1] !== out[out.length - 1]) thin.push(out[out.length - 1]);
    return thin;
}

/** Small circle of `radiusKm` around (lat, lon), as plain {x, y, z} points at `radius`. */
export function circlePath(lat, lon, radiusKm, radius, segments = 48) {
    const up = vec();
    const east = vec();
    const north = vec();
    localFrame(lat, lon, up, east, north);
    const angle = Math.min(radiusKm / EARTH_RADIUS_KM, Math.PI / 2);
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const out = [];
    for (let i = 0; i < segments; i++) {
        const t = (i / segments) * Math.PI * 2;
        const ct = Math.cos(t);
        const st = Math.sin(t);
        out.push({
            x: (up.x * ca + (north.x * ct + east.x * st) * sa) * radius,
            y: (up.y * ca + (north.y * ct + east.y * st) * sa) * radius,
            z: (up.z * ca + (north.z * ct + east.z * st) * sa) * radius
        });
    }
    return out;
}

function vec() {
    return { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } };
}

function setter(target) {
    return { set(x, y, z) { target.x = x; target.y = y; target.z = z; return target; } };
}

/** Smallest signed difference a - b in degrees, in the range -180..180. */
export function angleDiff(a, b) {
    return ((a - b + 540) % 360) - 180;
}
