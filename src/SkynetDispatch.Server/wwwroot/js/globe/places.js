// Populated places (Natural Earth 10m) as broad cues for where towns and cities are.
//
// models/Trial to program earth surface/ne_10m_populated_places/ne_10m_populated_places.shp holds one point per
// place (about 7,300) and is small enough to fetch. The population attribute lives in the matching .dbf, which is
// about 46 MB, so it is deliberately not loaded; how many places lie close together is used as the cue for how
// built-up an area is instead. Nothing here is exact: it only says "there is a settlement around here".

const CELL_DEG = 1;
const COLS = 360 / CELL_DEG;

function cellOf(lat, lon) {
    const row = Math.min(179, Math.max(0, Math.floor(lat + 90)));
    const col = (((Math.floor(lon + 180) % COLS) + COLS) % COLS);
    return row * COLS + col;
}

export class PlaceIndex {
    /** @param {Float32Array} coordinates  lon, lat pairs */
    constructor(coordinates) {
        this.coordinates = coordinates;
        this.count = coordinates.length / 2;
        this.cells = new Map();
        for (let i = 0; i < this.count; i++) {
            const key = cellOf(coordinates[i * 2 + 1], coordinates[i * 2]);
            let list = this.cells.get(key);
            if (!list) this.cells.set(key, list = []);
            list.push(i);
        }
    }

    /** Reads the points of an ESRI shapefile (shape type 1). Throws when the buffer is not one. */
    static parse(buffer) {
        const view = new DataView(buffer);
        if (buffer.byteLength < 100 || view.getInt32(0, false) !== 9994) throw new Error('Not a shapefile');
        if (view.getInt32(32, true) !== 1) throw new Error('Shapefile does not hold points');
        const found = [];
        let offset = 100;
        while (offset + 28 <= buffer.byteLength) {
            const words = view.getInt32(offset + 4, false);
            if (view.getInt32(offset + 8, true) === 1) {
                found.push(view.getFloat64(offset + 12, true), view.getFloat64(offset + 20, true));
            }
            offset += 8 + words * 2;
        }
        return new PlaceIndex(Float32Array.from(found));
    }

    /** Calls fn(lat, lon, index) for every place within `radiusDeg` degrees of latitude (longitude scaled by cos) of a point. */
    forEachNear(lat, lon, radiusDeg, fn) {
        const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
        const lonRadius = radiusDeg / cosLat;
        const rowFrom = Math.max(0, Math.floor(lat - radiusDeg + 90));
        const rowTo = Math.min(179, Math.floor(lat + radiusDeg + 90));
        const colFrom = Math.floor(lon - lonRadius + 180);
        const colTo = Math.floor(lon + lonRadius + 180);
        for (let row = rowFrom; row <= rowTo; row++) {
            for (let col = colFrom; col <= colTo; col++) {
                const list = this.cells.get(row * COLS + (((col % COLS) + COLS) % COLS));
                if (!list) continue;
                for (const index of list) {
                    const pLat = this.coordinates[index * 2 + 1];
                    const pLon = this.coordinates[index * 2];
                    if (Math.abs(pLat - lat) <= radiusDeg && Math.abs(((pLon - lon + 540) % 360) - 180) <= lonRadius) fn(pLat, pLon, index);
                }
            }
        }
    }

    /** Number of places in the 3 x 3 degree block around a point: a rough measure of how built-up the area is. */
    density(lat, lon) {
        let count = 0;
        const row = Math.floor(lat + 90);
        const col = Math.floor(lon + 180);
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                const r = row + dr;
                if (r < 0 || r > 179) continue;
                const list = this.cells.get(r * COLS + ((((col + dc) % COLS) + COLS) % COLS));
                if (list) count += list.length;
            }
        }
        return count;
    }
}
