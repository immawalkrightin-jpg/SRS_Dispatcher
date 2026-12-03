// Land test for close-up scenery: country polygons from world-data.js, backed by the Earth image
// water estimate. world-data.js only covers BOX; outside it the image estimate is used alone.

const BOX = { west: -20, east: 72, south: 8, north: 64 };
const WATER_LIMIT = 0.5;
const DEG = Math.PI / 180;

function inRing(ring, lon, lat) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

function bounds(ring) {
    const box = { west: Infinity, east: -Infinity, south: Infinity, north: -Infinity };
    for (const [lon, lat] of ring) {
        box.west = Math.min(box.west, lon);
        box.east = Math.max(box.east, lon);
        box.south = Math.min(box.south, lat);
        box.north = Math.max(box.north, lat);
    }
    return box;
}

function union(boxes) {
    const box = { west: Infinity, east: -Infinity, south: Infinity, north: -Infinity };
    for (const b of boxes) {
        box.west = Math.min(box.west, b.west);
        box.east = Math.max(box.east, b.east);
        box.south = Math.min(box.south, b.south);
        box.north = Math.max(box.north, b.north);
    }
    return box;
}

export class LandMask {
    /**
     * @param {{rings: number[][][]}[]} countries  decoded rings of [lon, lat] pairs (MapRenderer.countries)
     * @param {{sample: Function, waterness: Function}|null} sampler  EarthSampler
     */
    constructor(countries, sampler) {
        this.countries = (countries || []).map(c => c.rings.map(ring => ({ ring, box: bounds(ring) })));
        // One box per country so most countries are skipped without looking at their rings.
        this.countryBoxes = this.countries.map(rings => union(rings.map(r => r.box)));
        this.sampler = sampler || null;
        this.pixel = { r: 0, g: 0, b: 0 };
    }

    inCountry(lat, lon) {
        for (let i = 0; i < this.countries.length; i++) {
            const outer = this.countryBoxes[i];
            if (lon < outer.west || lon > outer.east || lat < outer.south || lat > outer.north) continue;
            let inside = false; // even-odd across one country's rings, so holes stay holes
            for (const { ring, box } of this.countries[i]) {
                if (lon < box.west || lon > box.east || lat < box.south || lat > box.north) continue;
                if (inRing(ring, lon, lat)) inside = !inside;
            }
            if (inside) return true;
        }
        return false;
    }

    isWater(lat, lon) {
        const p = this.sampler.sample(lat, lon, this.pixel);
        return this.sampler.waterness(p.r, p.g, p.b) > WATER_LIMIT;
    }

    isLand(lat, lon) {
        const covered = this.countries.length > 0
            && lon >= BOX.west && lon <= BOX.east && lat >= BOX.south && lat <= BOX.north;
        if (covered && !this.inCountry(lat, lon)) return false;
        if (this.sampler) return !this.isWater(lat, lon);
        return covered;
    }

    /**
     * Land at the point and at four points `marginDeg` degrees north, south, east and west of it.
     * Keeps broad scenery off coasts and shallow water, where the Earth image and the country
     * outlines disagree by a few kilometres.
     */
    isLandBuffered(lat, lon, marginDeg) {
        if (!this.isLand(lat, lon)) return false;
        if (!marginDeg) return true;
        const dLon = marginDeg / Math.max(0.2, Math.cos(lat * DEG));
        return this.isLand(lat + marginDeg, lon) && this.isLand(lat - marginDeg, lon)
            && this.isLand(lat, lon + dLon) && this.isLand(lat, lon - dLon);
    }
}
