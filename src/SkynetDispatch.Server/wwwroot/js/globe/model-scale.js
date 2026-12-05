// One place that fixes how big the aircraft is relative to the Earth and to the follow-view scenery.
//
// Real sizes in scene units (geo.js: the globe radius is 100 units, so 1 unit is about 63.7 km):
//   a 787-8 is about 57 m long = 0.0009 units. At true scale it would be invisible from any useful camera distance,
//   so it is exaggerated, but by a factor that shrinks as the camera comes in and never exceeds what the scenery
//   around it is exaggerated by:
//     - follow view: the runway (1 unit long) is a 3 km runway drawn about 21x too long and the terrain relief is
//       exaggerated more than that, so the aircraft is drawn CLOSE_EXAGGERATION (95x) true size, 0.085 units. It was
//       0.35 units (390x), which made it a third of a runway and larger than the airport buildings.
//     - regional view: grows with camera distance to stay a few pixels long (MODEL_SIZE_PER_DISTANCE), at most
//       MODEL_SIZE_MAX, so it is never a "country sized" plane beside a globe 100 units in radius.
// Positions, headings and altitudes are not touched: only the size of the drawn model.

import { UNITS_PER_KM } from './geo.js';

export const AIRCRAFT_LENGTH_KM = 0.0567;
export const AIRCRAFT_TRUE_UNITS = AIRCRAFT_LENGTH_KM * UNITS_PER_KM;     // about 0.0009

export const CLOSE_EXAGGERATION = 4;
export const CLOSE_AIRCRAFT_UNITS = AIRCRAFT_TRUE_UNITS * CLOSE_EXAGGERATION;   // about 0.0036

/** The follow-view aircraft was this long before; constants tuned against it are multiplied by FOLLOW_SCALE. */
export const LEGACY_CLOSE_SIZE = 0.35;
export const FOLLOW_SCALE = CLOSE_AIRCRAFT_UNITS / LEGACY_CLOSE_SIZE;           // about 0.010

/** Airport buildings and city blocks are drawn this much larger than before so they keep their size relative to the aircraft. */
export const BUILDING_SCALE = 2.2;

export const MODEL_SIZE_PER_DISTANCE = 0.011;   // model length as a fraction of camera distance (about 0.6 degrees)
export const MODEL_SIZE_MAX = 1.5;
export const MARKER_SIZE_PER_DISTANCE = 0.016;  // the symbol shown instead of the model is a little larger
export const MARKER_SIZE_MAX = 4;

// Belly and gear below the model's centre, as a fraction of its length (0.034 for the old 0.35 unit aircraft).
export const GROUND_CLEARANCE_RATIO = 0.034 / LEGACY_CLOSE_SIZE;
export const GROUND_CLEARANCE = GROUND_CLEARANCE_RATIO * CLOSE_AIRCRAFT_UNITS;

function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
}

/** Drawn length of the 787 model for a camera `distance` units away. */
export function modelLength(distance) {
    return clamp(distance * MODEL_SIZE_PER_DISTANCE, CLOSE_AIRCRAFT_UNITS, MODEL_SIZE_MAX);
}

/** Drawn length of the marker symbol, never smaller than the model it stands in for. */
export function markerLength(distance, model) {
    return clamp(distance * MARKER_SIZE_PER_DISTANCE, model, MARKER_SIZE_MAX);
}
