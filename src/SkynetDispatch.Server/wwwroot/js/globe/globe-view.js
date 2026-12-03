// 3D Earth view for the dispatcher console (Milestone 14).
//
// Loads models/earth.glb and the 787 from the local /models route, places aircraft from
// FlightTick data, draws the selected flight's planned route as directional rails, and shows
// planned direction, nose heading and ground track as three arrows at the selected aircraft.
// The 2D canvas map stays available as a fallback (see dispatcher.js).
//
// Scene units: the globe radius is 100 units (1 unit ~ 63.7 km). Aircraft are drawn far
// larger than real scale and their altitude is exaggerated so they are legible; positions
// (lat/lon) and directions (heading, track, planned heading) are not exaggerated.
// Follow view and its close-up scenery live in close-view.js; closeMix (0 overview, 1 follow)
// blends aircraft size and height, rails and markers between the two.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
    GLOBE_RADIUS as R, UNITS_PER_KM, EARTH_LOCAL_TO_WORLD, EARTH_POLAR_STRETCH,
    EARTH_MESH_EQUATOR_RADIUS, geoToVec, localFrame, bearingVector, greatCirclePath, circlePath, angleDiff
} from './geo.js';
import { CloseView } from './close-view.js';
import { TERRAIN_LIFT } from './terrain-patch.js';
import { RUNWAY_SURFACE } from './airport-props.js';
import { smoothstep } from './noise.js';

const EARTH_URL = '/models/earth.glb';
const AIRCRAFT_URL = '/models/boeing_787_dreamliner.glb';

// The 787 file carries a tilted root transform. These rows (right, up, forward) rotate the
// loaded model so the nose points along +Z and the top along +Y; measured from the mesh
// (fuselage axis, wing-plane normal, tail fin side). Pivot and length come from the same fit.
const AIRCRAFT_BASIS = [
    [0.94575, 0.31739, -0.06941],
    [-0.32469, 0.93076, -0.16812],
    [0.01125, 0.18154, 0.98332]
];
const AIRCRAFT_PIVOT = [0, 0.75, -0.02];
const AIRCRAFT_MODEL_LENGTH = 32.76;

const AIRCRAFT_CLEARANCE = 0.8;      // units above the globe surface at zero altitude
const ALTITUDE_EXAGGERATION = 6;     // visual only
const RAIL_LIFT = 1.2;
const SIZE_PER_DISTANCE = 0.016;     // aircraft length as a fraction of camera distance
const SIZE_MIN = 0.7;
const SIZE_MAX = 4;
const DETAIL_DISTANCE = 90;          // show the 787 mesh inside this camera distance
const PICK_RADIUS_PX = 18;
const AIRPORT_LABEL_DISTANCE = R * 3.4;
const RESET_DISTANCE = R * 2.55;

// Follow view values, blended in by closeMix.
// Aircraft centre above the surface it is resting on (belly and gear of the 0.35 unit 787).
const GROUND_CLEARANCE = 0.034;
const CLOSE_CLEARANCE = RUNWAY_SURFACE + GROUND_CLEARANCE;  // units above the globe at zero altitude: wheels on the runway
// Altitudes below this (scene units, after exaggeration; about 0.6 is 21,000 ft) are drawn lower than
// linear in follow view, so the aircraft is already close to the ground over the airport and short
// routes stay low. Cruise height above it is drawn as is.
const APPROACH_REF = 0.6;
const APPROACH_POWER = 1.8;
// Terrain clearance in follow view: relief is sampled at the aircraft and four points around it.
const TERRAIN_NEAR = 60;                // only aircraft this close to the camera are checked
const TERRAIN_PROBE_SPREAD = 0.2;
const TERRAIN_SLOPE_MARGIN = 0.05;      // extra clearance over slopes, where the mesh is coarser than the function
// A followed aircraft that leaves the tick list is held at its airport; see holdFollowed().
const LANDING_SNAP_UNITS = 1.0;
const LANDED_ALTITUDE_FT = 1500;
const REST_SECONDS = 1.2;
const CLOSE_SIZE = 0.35;                      // aircraft length in units
const CLOSE_DETAIL_DISTANCE = 30;
const CLOSE_ROUTE_LIFT = 0.2;

export const COLORS = {
    planned: '#4aa8ff',
    heading: '#3fd0a0',
    track: '#ff8a3d',
    Airborne: '#3fd0a0',
    Holding: '#f0b429',
    Scheduled: '#7d8fa1',
    nonCompliant: '#ef5b5b'
};

const HAZARD_COLORS = { Tornado: '#ef5b5b', AirPocket: '#b28cff', BirdMigration: '#f0b429', Storm: '#4aa8ff' };

// Scratch objects reused every tick/frame so the hot paths do not allocate.
const UP = new THREE.Vector3();
const EAST = new THREE.Vector3();
const NORTH = new THREE.Vector3();
const FWD = new THREE.Vector3();
const SIDE = new THREE.Vector3();
const DIR = new THREE.Vector3();
const PROJ = new THREE.Vector3();
const TMP = new THREE.Vector3();
const BASIS = new THREE.Matrix4();

function disposeMaterial(material) {
    for (const value of Object.values(material)) {
        if (value && value.isTexture) value.dispose();
    }
    material.dispose();
}

function disposeObject(root) {
    root.traverse(node => {
        if (node.geometry) node.geometry.dispose();
        if (node.material) {
            (Array.isArray(node.material) ? node.material : [node.material]).forEach(disposeMaterial);
        }
    });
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
        alphaTest: material.alphaTest
    });
    material.dispose(); // textures are now owned by the replacement
    return simple;
}

function ribbonGeometry(points, halfWidth) {
    const n = points.length;
    const positions = new Float32Array(n * 2 * 3);
    const indices = [];
    const tangent = new THREE.Vector3();
    const up = new THREE.Vector3();
    const side = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
        const a = points[Math.max(0, i - 1)];
        const b = points[Math.min(n - 1, i + 1)];
        tangent.set(b.x - a.x, b.y - a.y, b.z - a.z).normalize();
        up.set(points[i].x, points[i].y, points[i].z).normalize();
        side.crossVectors(up, tangent).normalize().multiplyScalar(halfWidth);
        const o = i * 6;
        positions[o] = points[i].x - side.x;
        positions[o + 1] = points[i].y - side.y;
        positions[o + 2] = points[i].z - side.z;
        positions[o + 3] = points[i].x + side.x;
        positions[o + 4] = points[i].y + side.y;
        positions[o + 5] = points[i].z + side.z;
        if (i < n - 1) {
            const a0 = i * 2;
            indices.push(a0, a0 + 1, a0 + 2, a0 + 1, a0 + 3, a0 + 2);
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    return geometry;
}

function edgeGeometry(ribbon, offset) {
    const source = ribbon.getAttribute('position').array;
    const n = source.length / 6;
    const positions = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
        positions[i * 3] = source[i * 6 + offset * 3];
        positions[i * 3 + 1] = source[i * 6 + offset * 3 + 1];
        positions[i * 3 + 2] = source[i * 6 + offset * 3 + 2];
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return geometry;
}

function lineGeometry(points) {
    const positions = new Float32Array(points.length * 3);
    points.forEach((p, i) => {
        positions[i * 3] = p.x;
        positions[i * 3 + 1] = p.y;
        positions[i * 3 + 2] = p.z;
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return geometry;
}

export class GlobeView {
    /**
     * Callbacks are passed here (not assigned later) because loading and the calibration check
     * report status before create() returns.
     * @param {{canvas: HTMLCanvasElement, labels: HTMLCanvasElement, fpsLabel?: HTMLElement,
     *          onSelect?: (id: number) => void, onStatus?: (text: string) => void,
     *          onFailure?: (reason: string) => void}} options
     */
    constructor({ canvas, labels, fpsLabel, countries, onSelect, onSelectAirport, onFollowChange, onStatus, onFailure }) {
        this.canvas = canvas;
        this.labelCanvas = labels;
        this.labelCtx = labels.getContext('2d');
        this.fpsLabel = fpsLabel || null;
        this.onSelect = onSelect || null;
        this.onSelectAirport = onSelectAirport || null;
        this.selectedAirportCode = null;
        this.airportOverlay = new Map();
        this.onStatus = onStatus || null;
        this.onFailure = onFailure || null;

        this.disposed = false;
        this.contextLost = false;
        this.active = false;
        this.raf = 0;
        this.frames = 0;
        this.lastFps = performance.now();
        this.lastTime = performance.now();
        this.width = 1;
        this.height = 1;

        this.aircraft = new Map();
        this.tickSeq = 0;
        this.selectedId = null;
        this.hoverId = null;
        this.airports = [];
        this.airportPositions = [];
        this.airportScreen = [];
        this.hazards = new Map();
        this.earthMap = null;
        this.template = null;
        this.focusAnim = null;
        this.suppressFocus = false;
        this.pointerDown = null;
        this.lastSize = -1;
        this.calibration = null;
        this.close = null;
        this.closeMix = 0;
        this.closeStyle = false;
        this.routePoints = null;
        this.previewPoints = null;
        this.held = null;           // followed aircraft kept in the scene after leaving the tick list

        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        this.renderer.setClearColor(0x05080c, 1);

        this.scene = new THREE.Scene();
        this.camera = new THREE.PerspectiveCamera(40, 1, 2, 1600);
        this.sun = new THREE.DirectionalLight(0xffffff, 2.2);
        this.scene.add(new THREE.AmbientLight(0xffffff, 0.55), this.sun);

        this.controls = new OrbitControls(this.camera, canvas);
        this.controls.enablePan = false;
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.08;
        this.controls.minDistance = R + 28;
        this.controls.maxDistance = R * 5.2;
        this.controls.addEventListener('start', () => { this.focusAnim = null; });

        this.resetView(true);
        this.close = new CloseView({
            scene: this.scene, camera: this.camera, canvas, controls: this.controls,
            countries, onFollowChange, onStatus
        });

        this.markerGeometry = new THREE.ConeGeometry(0.28, 1, 4).rotateX(Math.PI / 2);
        this.markerMaterials = new Map();
        for (const key of ['Airborne', 'Holding', 'Scheduled', 'nonCompliant']) {
            this.markerMaterials.set(key, new THREE.MeshBasicMaterial({ color: COLORS[key] }));
        }

        this.railGroup = new THREE.Group();
        this.scene.add(this.railGroup);
        this.chevronGeometry = new THREE.ConeGeometry(0.34, 0.8, 3, 1);
        this.waypointGeometry = new THREE.SphereGeometry(0.5, 10, 8);
        this.railFill = new THREE.MeshBasicMaterial({ color: COLORS.planned, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false });
        this.railEdge = new THREE.LineBasicMaterial({ color: COLORS.planned });
        this.chevronMaterial = new THREE.MeshBasicMaterial({ color: '#bfe0ff' });
        this.waypointMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff' });
        this.previewMaterial = new THREE.LineDashedMaterial({ color: '#f0b429', dashSize: 1.2, gapSize: 0.8 });
        this.preview = null;

        this.hazardMaterials = new Map();
        this.hazardGroup = new THREE.Group();
        this.scene.add(this.hazardGroup);

        this.airportGroup = new THREE.Group();
        this.scene.add(this.airportGroup);

        this.arrows = {
            planned: new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 1, COLORS.planned),
            heading: new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 1, COLORS.heading),
            track: new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 1, COLORS.track)
        };
        for (const arrow of Object.values(this.arrows)) {
            arrow.visible = false;
            arrow.line.material.depthTest = false;
            arrow.cone.material.depthTest = false;
            arrow.renderOrder = 10;
            this.scene.add(arrow);
        }

        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(canvas.parentElement);

        this.handlers = {
            down: event => { this.pointerDown = { x: event.clientX, y: event.clientY, t: performance.now() }; },
            up: event => {
                const start = this.pointerDown;
                this.pointerDown = null;
                if (!start) return;
                const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
                if (moved < 5 && performance.now() - start.t < 600) this.pick(event.clientX, event.clientY);
            },
            move: event => {
                if (event.buttons !== 0) return;
                this.hoverId = this.nearest(event.clientX, event.clientY, PICK_RADIUS_PX);
                canvas.style.cursor = this.hoverId === null ? 'grab' : 'pointer';
            },
            leave: () => { this.hoverId = null; },
            lost: event => {
                event.preventDefault();
                this.contextLost = true;
                if (this.onFailure) this.onFailure('WebGL context was lost');
            }
        };
        canvas.addEventListener('pointerdown', this.handlers.down);
        canvas.addEventListener('pointerup', this.handlers.up);
        canvas.addEventListener('pointermove', this.handlers.move);
        canvas.addEventListener('pointerleave', this.handlers.leave);
        canvas.addEventListener('webglcontextlost', this.handlers.lost);

        this.frame = time => this.render(time);
    }

    static async create(options) {
        const view = new GlobeView(options);
        try {
            await view.loadEarth();
            if (view.contextLost || view.disposed) throw new Error('WebGL context was lost or the globe was closed while loading');
        } catch (error) {
            view.dispose();
            throw error;
        }
        view.loadAircraft().catch(error => {
            console.warn('787 model failed to load; showing markers only.', error);
            view.status('787 model unavailable, showing markers');
        });
        return view;
    }

    status(text) {
        if (this.onStatus) this.onStatus(text);
    }

    // ----- assets ---------------------------------------------------------------------

    async loadEarth() {
        const loader = new GLTFLoader();
        const gltf = await loader.loadAsync(EARTH_URL, event => {
            if (event.total) this.status(`Loading Earth ${Math.round((event.loaded / event.total) * 100)}%`);
        });
        if (this.disposed) {
            disposeObject(gltf.scene);
            return;
        }

        let source = null;
        gltf.scene.traverse(node => {
            if (node.isMesh && node.name === 'Earth_Earth_0') source = node;
        });
        if (!source) throw new Error('earth.glb has no Earth_Earth_0 mesh');

        // Bake the calibrated frame into the geometry: mesh-local (x lon0, y lon90E, z north)
        // becomes world (z lon0, x lon90E, y north), the polar stretch is removed and the
        // equatorial radius becomes GLOBE_RADIUS. Node transforms and the model's rotation
        // animation are deliberately ignored.
        const k = R / EARTH_MESH_EQUATOR_RADIUS;
        const matrix = new THREE.Matrix4().set(...EARTH_LOCAL_TO_WORLD)
            .multiply(new THREE.Matrix4().makeScale(k, k, k / EARTH_POLAR_STRETCH));
        const geometry = source.geometry.clone();
        geometry.applyMatrix4(matrix);

        const sourceMaterial = source.material;
        this.earthMap = sourceMaterial.map;
        this.earthMap.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
        const material = new THREE.MeshStandardMaterial({ map: this.earthMap, roughness: 1, metalness: 0 });
        if (sourceMaterial.emissiveMap) sourceMaterial.emissiveMap.dispose(); // night lights: not used
        sourceMaterial.dispose();

        // Everything else in the file (cloud shell and its 4096x2048 texture, camera, sun
        // helpers) is dropped to keep memory and fill cost down.
        gltf.scene.traverse(node => {
            if (node === source) return;
            if (node.geometry) node.geometry.dispose();
            if (node.material) (Array.isArray(node.material) ? node.material : [node.material]).forEach(disposeMaterial);
        });
        source.geometry.dispose();

        this.earth = new THREE.Mesh(geometry, material);
        this.scene.add(this.earth);
        this.meshCheck = this.checkMesh(geometry);
        this.runCalibration();
    }

    async loadAircraft() {
        const gltf = await new GLTFLoader().loadAsync(AIRCRAFT_URL);
        if (this.disposed) {
            disposeObject(gltf.scene);
            return;
        }
        gltf.scene.traverse(node => {
            if (!node.isMesh) return;
            node.material = Array.isArray(node.material) ? node.material.map(simplifyMaterial) : simplifyMaterial(node.material);
            node.frustumCulled = true;
        });
        const [r, u, f] = AIRCRAFT_BASIS;
        const rotate = new THREE.Matrix4().set(r[0], r[1], r[2], 0, u[0], u[1], u[2], 0, f[0], f[1], f[2], 0, 0, 0, 0, 1);
        const unit = 1 / AIRCRAFT_MODEL_LENGTH;
        const normalise = new THREE.Matrix4().makeScale(unit, unit, unit)
            .multiply(new THREE.Matrix4().makeTranslation(-AIRCRAFT_PIVOT[0], -AIRCRAFT_PIVOT[1], -AIRCRAFT_PIVOT[2]))
            .multiply(rotate);
        const template = new THREE.Group();
        template.add(gltf.scene);
        template.matrixAutoUpdate = false;
        template.matrix.copy(normalise);
        template.updateMatrixWorld(true);
        this.template = template;

        for (const entry of this.aircraft.values()) this.attachModel(entry);
        this.status('787 model ready');
    }

    attachModel(entry) {
        if (entry.model || !this.template) return;
        entry.model = this.template.clone(true); // shares geometry and materials
        entry.model.visible = false;
        entry.group.add(entry.model);
    }

    // ----- calibration ----------------------------------------------------------------

    /** Compares baked mesh positions against the lat/lon implied by each vertex's UV. */
    checkMesh(geometry) {
        const position = geometry.getAttribute('position');
        const uv = geometry.getAttribute('uv');
        const point = new THREE.Vector3();
        const expected = new THREE.Vector3();
        let max = 0;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < position.count; i += 7) {
            const lat = (uv.getY(i) - 0.5) * 180;
            const lon = (uv.getX(i) - 0.5) * 360;
            if (Math.abs(lat) > 60) continue; // the model's latitude rows drift towards the poles
            point.fromBufferAttribute(position, i).normalize();
            geoToVec(lat, lon, 1, expected);
            const angle = Math.acos(Math.min(1, point.dot(expected))) * 180 / Math.PI;
            max = Math.max(max, angle);
            sum += angle;
            count++;
        }
        return { vertices: count, maxDeg: max, meanDeg: count ? sum / count : 0 };
    }

    /** Samples the Earth texture at each airport's lat/lon; every seeded airport is on land or a coast. */
    runCalibration() {
        if (!this.earthMap || !this.airports.length) return;
        const image = this.earthMap.image;
        const width = 1024;
        const height = 512;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0, width, height);
        const data = ctx.getImageData(0, 0, width, height).data;
        const rows = [];
        for (const airport of this.airports) {
            const cx = Math.floor(((airport.longitude + 180) / 360) * width);
            const cy = Math.floor(((airport.latitude + 90) / 180) * height); // image row 0 = south pole
            let land = 0;
            let total = 0;
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) {
                    const x = (cx + dx + width) % width;
                    const y = Math.min(height - 1, Math.max(0, cy + dy));
                    const o = (y * width + x) * 4;
                    const r = data[o];
                    const g = data[o + 1];
                    const b = data[o + 2];
                    total++;
                    if (!(b > r + 25 && b > g && r < 70)) land++;
                }
            }
            rows.push({ code: airport.code, lat: airport.latitude, lon: airport.longitude, landFraction: land / total });
        }
        const ok = rows.filter(row => row.landFraction >= 0.3).length;
        this.calibration = { checked: rows.length, onLand: ok, rows, mesh: this.meshCheck };
        const mesh = this.meshCheck;
        const text = `Earth check: ${ok}/${rows.length} airports on land or coast, mesh error max ${mesh.maxDeg.toFixed(2)} deg`;
        console.info(text);
        console.table(rows);
        this.status(ok === rows.length ? text : `${text} - ALIGNMENT SUSPECT`);
    }

    // ----- view control ---------------------------------------------------------------

    resetView(immediate) {
        geoToVec(32, 28, RESET_DISTANCE, TMP);
        if (this.close && this.close.active) {
            this.focusAnim = null;
            this.close.exit(TMP, immediate, RESET_DISTANCE);
            if (immediate) this.setCloseMix(0);
            return;
        }
        if (immediate) {
            this.camera.position.copy(TMP);
            this.controls.target.set(0, 0, 0);
            this.camera.lookAt(0, 0, 0);
            return;
        }
        this.startFocus(TMP.clone().normalize(), RESET_DISTANCE);
    }

    // ----- follow view ----------------------------------------------------------------

    /** Id of the aircraft being followed, or null (also null while the exit transition runs). */
    get followId() {
        return this.close ? this.close.followId : null;
    }

    /** Chases an aircraft that has a live position. Returns false when it has none. */
    follow(id) {
        const entry = this.aircraft.get(id);
        if (!entry || !this.earthMap || this.disposed) return false;
        this.releaseHeld(id);
        this.focusAnim = null;
        this.hoverId = null;
        this.close.follow(entry, this.earthMap.image);
        return true;
    }

    /** Leaves follow view for the globe overview above the aircraft; immediate skips the transition. */
    exitFollow(immediate) {
        if (!this.close) return;
        this.close.exit(null, immediate);
        if (immediate) this.setCloseMix(0);
    }

    setCloseMix(mix) {
        if (mix === this.closeMix) return;
        this.closeMix = mix;
        this.lastSize = -1;
        for (const entry of this.aircraft.values()) this.place(entry, entry.data);
        const style = mix > 0.5;
        if (style === this.closeStyle) return;
        this.closeStyle = style;
        this.airportGroup.visible = !style; // overview marker spheres would bury the runways
        this.setRoute(this.routePoints);
        this.setPreview(this.previewPoints);
    }

    startFocus(direction, distance) {
        this.focusAnim = {
            from: this.camera.position.clone().normalize(),
            to: direction.clone(),
            fromDistance: this.camera.position.length(),
            toDistance: distance,
            t: 0
        };
    }

    focusOn(lat, lon) {
        geoToVec(lat, lon, 1, TMP);
        const distance = Math.min(this.camera.position.length(), R * 2.4);
        this.startFocus(TMP.clone(), distance);
    }

    resize() {
        if (this.disposed) return;
        const rect = this.canvas.parentElement.getBoundingClientRect();
        const width = Math.max(200, Math.floor(rect.width));
        const height = Math.max(200, Math.floor(rect.height));
        if (width === this.width && height === this.height) return;
        this.width = width;
        this.height = height;
        this.renderer.setSize(width, height, false);
        this.canvas.style.width = `${width}px`;
        this.canvas.style.height = `${height}px`;
        this.labelCanvas.width = width;
        this.labelCanvas.height = height;
        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
    }

    setActive(active) {
        if (this.disposed || active === this.active) return;
        this.active = active;
        if (active) {
            this.width = 0;
            this.resize();
            this.lastTime = performance.now();
            if (!this.raf) this.raf = requestAnimationFrame(this.frame);
        } else if (this.raf) {
            cancelAnimationFrame(this.raf);
            this.raf = 0;
        }
    }

    // ----- data in --------------------------------------------------------------------

    setFlights(list) {
        this.tickSeq++;
        for (const flight of list) {
            let entry = this.aircraft.get(flight.id);
            if (!entry) {
                entry = this.createAircraft(flight);
                this.aircraft.set(flight.id, entry);
            }
            entry.seq = this.tickSeq;
            entry.data = flight;
            this.place(entry, flight);
        }
        if (this.aircraft.size > list.length) {
            for (const entry of [...this.aircraft.values()]) {
                if (entry.seq === this.tickSeq || entry === this.held) continue;
                if (this.holdFollowed(entry)) continue;
                this.removeAircraft(entry);
            }
        }
    }

    removeAircraft(entry) {
        this.scene.remove(entry.group); // geometry and materials are shared; nothing to dispose
        if (this.aircraft.get(entry.id) === entry) this.aircraft.delete(entry.id);
        if (this.selectedId === entry.id) this.hideArrows();
    }

    /**
     * The server drops a flight right after its final (Landed) tick. A flight that is being followed
     * stays in the scene instead: it settles on its airport's runway and the camera keeps tracking a
     * real object until the user exits or follows another flight (releaseHeld). A followed flight that
     * vanishes anywhere else ends the follow, but stays visible while the exit transition plays.
     */
    holdFollowed(entry) {
        const close = this.close;
        if (!close || !close.active || close.id !== entry.id) return false;
        this.releaseHeld(entry.id);
        this.held = entry;
        const data = entry.data;
        const airport = this.airportNear(data.lat, data.lon, LANDING_SNAP_UNITS);
        const landed = data.status === 'Landed' || (airport !== null && (data.altitudeFt || 0) < LANDED_ALTITUDE_FT);
        if (!landed) {
            this.exitFollow();
            return true;
        }
        let lat = data.lat;
        let lon = data.lon;
        let heading = data.heading || 0;
        if (airport) {
            lat = airport.latitude;
            lon = airport.longitude;
            const axis = close.runwayHeading(airport.code); // park along the runway, on whichever end is nearer
            if (axis !== null) heading = Math.abs(angleDiff(heading, axis)) <= 90 ? axis : (axis + 180) % 360;
        }
        entry.landed = true;
        entry.restFrom = { lat: data.lat, lon: data.lon, heading: data.heading || 0 };
        entry.restTo = { lat, lon, heading };
        entry.restT = 0;
        entry.pose = { ...data, altitudeFt: 0, status: 'Landed' };
        return true;
    }

    /** Drops the held aircraft unless it is the one that should stay (pass null to drop it for good). */
    releaseHeld(keepId) {
        const held = this.held;
        if (!held || held.id === keepId) return;
        this.held = null;
        this.removeAircraft(held);
    }

    /** Eases the held aircraft from its last reported pose to its parking pose on the runway. */
    stepRest(dt) {
        const entry = this.held;
        if (!entry || !entry.pose || entry.restT >= 1) return;
        entry.restT = Math.min(1, entry.restT + dt / REST_SECONDS);
        const e = smoothstep(0, 1, entry.restT);
        const from = entry.restFrom;
        const to = entry.restTo;
        entry.pose.lat = from.lat + (to.lat - from.lat) * e;
        entry.pose.lon = from.lon + (to.lon - from.lon) * e;
        entry.pose.heading = (from.heading + angleDiff(to.heading, from.heading) * e + 360) % 360;
        this.place(entry, entry.pose);
    }

    /** The airport within `maxUnits` of a point, or null. */
    airportNear(lat, lon, maxUnits) {
        geoToVec(lat, lon, 1, TMP);
        let best = null;
        let bestUnits = maxUnits;
        for (let i = 0; i < this.airports.length; i++) {
            DIR.copy(this.airportPositions[i]).normalize();
            const units = Math.acos(Math.min(1, Math.max(-1, TMP.dot(DIR)))) * R;
            if (units < bestUnits) {
                bestUnits = units;
                best = this.airports[i];
            }
        }
        return best;
    }

    /** True while the aircraft with this id is held after landing (the HUD shows Landed for it). */
    isLanded(id) {
        return this.held !== null && this.held.id === id && this.held.landed === true;
    }

    createAircraft(flight) {
        const group = new THREE.Group();
        const marker = new THREE.Mesh(this.markerGeometry, this.markerMaterials.get(flight.status) || this.markerMaterials.get('Scheduled'));
        group.add(marker);
        group.scale.setScalar(this.lastSize > 0 ? this.lastSize : SIZE_MAX);
        const entry = {
            id: flight.id, group, marker, model: null, data: flight, seq: 0,
            key: null, sx: 0, sy: 0, onScreen: false
        };
        this.attachModel(entry);
        this.scene.add(group);
        return entry;
    }

    place(entry, flight) {
        if (entry.pose) flight = entry.pose; // a landed aircraft rests at its airport, not at its last tick
        const altitudeKm = (flight.altitudeFt || 0) * 0.0003048;
        const raised = altitudeKm * UNITS_PER_KM * ALTITUDE_EXAGGERATION;
        const height = raised < APPROACH_REF
            ? raised + (APPROACH_REF * Math.pow(raised / APPROACH_REF, APPROACH_POWER) - raised) * this.closeMix
            : raised;
        const clearance = AIRCRAFT_CLEARANCE + (CLOSE_CLEARANCE - AIRCRAFT_CLEARANCE) * this.closeMix;
        let radius = R + clearance + height;
        geoToVec(flight.lat, flight.lon, radius, entry.group.position);
        if (this.closeMix > 0 && this.close && entry.group.position.distanceToSquared(this.camera.position) < TERRAIN_NEAR * TERRAIN_NEAR) {
            // Mountains rise well above the altitude of a short route, so lift the aircraft clear of the
            // terrain around it. Flat ground (airports) needs nothing beyond the wheel clearance.
            const relief = this.close.reliefNear(flight.lat, flight.lon, TERRAIN_PROBE_SPREAD);
            const floor = R + TERRAIN_LIFT + relief + GROUND_CLEARANCE + TERRAIN_SLOPE_MARGIN * smoothstep(0, 0.06, relief);
            if (floor > radius) {
                radius += (floor - radius) * this.closeMix;
                geoToVec(flight.lat, flight.lon, radius, entry.group.position);
            }
        }
        localFrame(flight.lat, flight.lon, UP, EAST, NORTH);
        bearingVector(flight.heading, EAST, NORTH, FWD);
        SIDE.crossVectors(UP, FWD);
        BASIS.makeBasis(SIDE, UP, FWD);
        entry.group.quaternion.setFromRotationMatrix(BASIS);

        const key = flight.nonCompliant ? 'nonCompliant' : flight.status;
        if (key !== entry.key) {
            entry.key = key;
            entry.marker.material = this.markerMaterials.get(key) || this.markerMaterials.get('Scheduled');
        }
    }

    setAirports(airports) {
        this.airports = airports || [];
        this.airportPositions = this.airports.map(a => geoToVec(a.latitude, a.longitude, R + 0.25, new THREE.Vector3()));
        this.airportScreen = this.airports.map(() => ({ sx: 0, sy: 0, onScreen: false }));
        for (const child of [...this.airportGroup.children]) {
            this.airportGroup.remove(child);
            if (child.isInstancedMesh) child.dispose();
            child.geometry.dispose();
            child.material.dispose();
        }
        if (this.airports.length) {
            const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.45, 10, 8), new THREE.MeshBasicMaterial(), this.airports.length);
            const matrix = new THREE.Matrix4();
            const color = new THREE.Color();
            this.airports.forEach((airport, i) => {
                matrix.makeTranslation(this.airportPositions[i].x, this.airportPositions[i].y, this.airportPositions[i].z);
                mesh.setMatrixAt(i, matrix);
                color.set(airport.status === 'Closed' ? '#ef5b5b' : airport.isAlternate ? '#f0b429' : '#3fd0a0');
                mesh.setColorAt(i, color);
            });
            this.airportGroup.add(mesh);
        }
        if (this.close) this.close.setAirports(this.airports);
        if (this.earthMap) this.runCalibration();
    }

    hazardMaterial(type) {
        let material = this.hazardMaterials.get(type);
        if (!material) {
            material = new THREE.LineBasicMaterial({ color: HAZARD_COLORS[type] || '#ffffff' });
            this.hazardMaterials.set(type, material);
        }
        return material;
    }

    setHazards(list) {
        for (const id of [...this.hazards.keys()]) this.removeHazard(id);
        for (const hazard of list) this.addHazard(hazard);
    }

    addHazard(hazard) {
        this.removeHazard(hazard.hazardId);
        const ring = new THREE.LineLoop(
            lineGeometry(circlePath(hazard.lat, hazard.lon, hazard.radiusKm, R + 0.35)),
            this.hazardMaterial(hazard.type));
        this.hazardGroup.add(ring);
        this.hazards.set(hazard.hazardId, ring);
    }

    removeHazard(id) {
        const ring = this.hazards.get(id);
        if (!ring) return;
        this.hazardGroup.remove(ring);
        ring.geometry.dispose(); // material is shared per hazard type
        this.hazards.delete(id);
    }

    setSelected(id) {
        this.selectedId = id;
        const entry = id == null ? null : this.aircraft.get(id);
        if (!entry) this.hideArrows();
        if (this.followId !== null) {
            // Follow view stays with the selection; a flight with no position ends it.
            if (entry) this.follow(id);
            else this.exitFollow();
        } else if (entry && !this.suppressFocus && !(this.close && this.close.active)) {
            this.focusOn(entry.data.lat, entry.data.lon);
        }
        this.suppressFocus = false;
    }

    hideArrows() {
        for (const arrow of Object.values(this.arrows)) arrow.visible = false;
    }

    // ----- planned route rails --------------------------------------------------------

    clearRoute() {
        for (const child of [...this.railGroup.children]) {
            this.railGroup.remove(child);
            if (child.isInstancedMesh) child.dispose();
            if (!child.userData.shared) child.geometry.dispose();
        }
    }

    /** Planned route from GET /api/flights/{id}: ordered {lat, lon} waypoints. Not an actual-position trail. */
    setRoute(waypoints) {
        this.clearRoute();
        this.routePoints = waypoints;
        if (!waypoints || waypoints.length < 2) return;
        const close = this.closeStyle;
        const path = greatCirclePath(waypoints, R + (close ? CLOSE_ROUTE_LIFT : RAIL_LIFT));
        if (path.length < 2) return;

        const ribbon = ribbonGeometry(path, close ? 0.035 : 0.38);
        this.railGroup.add(new THREE.Mesh(ribbon, this.railFill));
        this.railGroup.add(new THREE.Line(edgeGeometry(ribbon, 0), this.railEdge));
        this.railGroup.add(new THREE.Line(edgeGeometry(ribbon, 1), this.railEdge));
        if (close) return; // chevrons and waypoint dots are sized for the overview

        // Chevrons point in the direction of travel, one every ~200 km of arc.
        const spacing = 3.2;
        const marks = [];
        let carried = spacing * 0.5;
        for (let i = 1; i < path.length; i++) {
            const a = path[i - 1];
            const b = path[i];
            let segment = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
            let from = 0;
            while (carried <= segment - from) {
                from += carried;
                const t = from / segment;
                marks.push({ a, b, t });
                carried = spacing;
            }
            carried -= segment - from;
        }
        if (marks.length) {
            const chevrons = new THREE.InstancedMesh(this.chevronGeometry, this.chevronMaterial, marks.length);
            chevrons.userData.shared = true;
            const position = new THREE.Vector3();
            const tangent = new THREE.Vector3();
            const up = new THREE.Vector3();
            const side = new THREE.Vector3();
            const down = new THREE.Vector3();
            const basis = new THREE.Matrix4();
            const rotation = new THREE.Quaternion();
            const scale = new THREE.Vector3(1, 1, 0.3);
            const matrix = new THREE.Matrix4();
            marks.forEach((mark, i) => {
                position.set(
                    mark.a.x + (mark.b.x - mark.a.x) * mark.t,
                    mark.a.y + (mark.b.y - mark.a.y) * mark.t,
                    mark.a.z + (mark.b.z - mark.a.z) * mark.t);
                tangent.set(mark.b.x - mark.a.x, mark.b.y - mark.a.y, mark.b.z - mark.a.z).normalize();
                up.copy(position).normalize();
                side.crossVectors(up, tangent).normalize();
                down.copy(up).negate();
                basis.makeBasis(side, tangent, down); // cone tip (local +Y) follows the route direction
                rotation.setFromRotationMatrix(basis);
                position.addScaledVector(up, 0.15);
                matrix.compose(position, rotation, scale);
                chevrons.setMatrixAt(i, matrix);
            });
            this.railGroup.add(chevrons);
        }

        const dots = new THREE.InstancedMesh(this.waypointGeometry, this.waypointMaterial, waypoints.length);
        dots.userData.shared = true;
        const matrix = new THREE.Matrix4();
        waypoints.forEach((w, i) => {
            geoToVec(w.lat, w.lon, R + RAIL_LIFT + 0.1, TMP);
            matrix.makeTranslation(TMP.x, TMP.y, TMP.z);
            dots.setMatrixAt(i, matrix);
        });
        this.railGroup.add(dots);
    }

    /** Proposed (not yet approved) route, shown dashed. */
    setPreview(waypoints) {
        if (this.preview) {
            this.scene.remove(this.preview);
            this.preview.geometry.dispose();
            this.preview = null;
        }
        this.previewPoints = waypoints;
        if (!waypoints || waypoints.length < 2) return;
        const path = greatCirclePath(waypoints, R + (this.closeStyle ? CLOSE_ROUTE_LIFT + 0.04 : RAIL_LIFT + 0.3));
        if (path.length < 2) return;
        this.preview = new THREE.Line(lineGeometry(path), this.previewMaterial);
        this.preview.computeLineDistances();
        this.scene.add(this.preview);
    }

    // ----- picking --------------------------------------------------------------------

    nearest(clientX, clientY, radius) {
        const rect = this.canvas.getBoundingClientRect();
        const x = clientX - rect.left;
        const y = clientY - rect.top;
        let best = null;
        let bestDistance = radius;
        for (const entry of this.aircraft.values()) {
            if (!entry.onScreen || entry.landed) continue;
            const distance = Math.hypot(entry.sx - x, entry.sy - y);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = entry.id;
            }
        }
        return best;
    }

    pick(clientX, clientY) {
        const id = this.nearest(clientX, clientY, PICK_RADIUS_PX);
        if (id !== null) {
            if (!this.onSelect) return;
            this.suppressFocus = true; // the user already has the aircraft where they want it
            this.onSelect(id);
            this.suppressFocus = false;
            return;
        }
        const airport = this.nearestAirport(clientX, clientY, PICK_RADIUS_PX);
        if (airport && this.onSelectAirport) this.onSelectAirport(airport);
    }

    nearestAirport(clientX, clientY, radius) {
        if (this.camera.position.length() >= AIRPORT_LABEL_DISTANCE) return null;
        const rect = this.canvas.getBoundingClientRect();
        const x = clientX - rect.left;
        const y = clientY - rect.top;
        let best = null;
        let bestDistance = radius;
        for (let i = 0; i < this.airports.length; i++) {
            const screen = this.airportScreen[i];
            if (!screen.onScreen) continue;
            const distance = Math.hypot(screen.sx - x, screen.sy - y);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = this.airports[i];
            }
        }
        return best;
    }

    setSelectedAirport(code) {
        this.selectedAirportCode = code;
    }

    setAirportOverlay(overlay) {
        this.airportOverlay = overlay;
    }

    // ----- frame ----------------------------------------------------------------------

    project(point, out) {
        // Visible when the point faces the camera (it is on the near side of the globe).
        // Near the surface that test hides aircraft level with the camera, so follow view checks
        // whether the globe blocks the line of sight instead.
        const facing = this.closeMix > 0
            ? !this.behindGlobe(point)
            : point.dot(this.camera.position) > point.lengthSq();
        PROJ.copy(point).project(this.camera);
        out.sx = (PROJ.x * 0.5 + 0.5) * this.width;
        out.sy = (-PROJ.y * 0.5 + 0.5) * this.height;
        out.onScreen = facing && PROJ.z < 1 && out.sx > -20 && out.sx < this.width + 20 && out.sy > -20 && out.sy < this.height + 20;
    }

    behindGlobe(point) {
        const eye = this.camera.position;
        TMP.copy(point).sub(eye);
        const t = -eye.dot(TMP) / (TMP.lengthSq() || 1);
        if (t <= 0 || t >= 1) return false;
        return TMP.multiplyScalar(t).add(eye).length() < R - 0.05;
    }

    render(time) {
        if (this.disposed || !this.active) {
            this.raf = 0;
            return;
        }
        this.raf = requestAnimationFrame(this.frame);
        const dt = Math.min(0.1, (time - this.lastTime) / 1000);
        this.lastTime = time;

        if (this.close.active) {
            // The follow rig owns the camera, so OrbitControls is not updated.
            this.stepRest(dt);
            this.setCloseMix(this.close.update(dt, this.aircraft.get(this.close.id), this.sun, this.camera));
        } else {
            if (this.focusAnim) this.stepFocus(dt);
            this.controls.rotateSpeed = Math.min(0.7, Math.max(0.12, (this.camera.position.length() - R) / 220));
            this.controls.update();
            this.sun.position.copy(this.camera.position);
        }
        if (this.held && !this.close.active) this.releaseHeld(null); // follow ended: the landed aircraft goes
        const distance = this.camera.position.length();

        const overviewSize = Math.min(SIZE_MAX, Math.max(SIZE_MIN, distance * SIZE_PER_DISTANCE));
        const size = overviewSize + (CLOSE_SIZE - overviewSize) * this.closeMix;
        const resized = Math.abs(size - this.lastSize) > 0.005;
        const detailRange = this.closeStyle ? CLOSE_DETAIL_DISTANCE : DETAIL_DISTANCE;
        const detail = detailRange * detailRange;
        for (const entry of this.aircraft.values()) {
            if (resized) entry.group.scale.setScalar(size);
            const near = entry.model !== null && entry.group.position.distanceToSquared(this.camera.position) < detail;
            if (entry.model) entry.model.visible = near;
            entry.marker.visible = !near;
        }
        if (resized) this.lastSize = size;

        this.updateArrows(size);
        this.renderer.render(this.scene, this.camera);
        for (const entry of this.aircraft.values()) this.project(entry.group.position, entry);
        this.drawLabels(distance);

        this.frames++;
        if (time - this.lastFps >= 1000) {
            if (this.fpsLabel) this.fpsLabel.textContent = `${this.frames} FPS (3D)`;
            this.frames = 0;
            this.lastFps = time;
        }
    }

    stepFocus(dt) {
        const anim = this.focusAnim;
        anim.t = Math.min(1, anim.t + dt / 0.7);
        const eased = anim.t * anim.t * (3 - 2 * anim.t);
        TMP.copy(anim.from).lerp(anim.to, eased).normalize();
        const distance = anim.fromDistance + (anim.toDistance - anim.fromDistance) * eased;
        this.camera.position.copy(TMP).multiplyScalar(distance);
        if (anim.t >= 1) this.focusAnim = null;
    }

    updateArrows(size) {
        const entry = this.selectedId == null ? null : this.aircraft.get(this.selectedId);
        if (!entry || this.closeStyle) { // in follow view the HUD shows these directions
            this.hideArrows();
            return;
        }
        const flight = entry.data;
        localFrame(flight.lat, flight.lon, UP, EAST, NORTH);
        const length = size * 2.4;
        const set = (arrow, bearing) => {
            bearingVector(bearing, EAST, NORTH, DIR);
            arrow.position.copy(entry.group.position);
            arrow.setDirection(DIR);
            arrow.setLength(length, length * 0.26, length * 0.13);
            arrow.visible = true;
        };
        set(this.arrows.planned, flight.plannedHeading);
        set(this.arrows.heading, flight.heading);
        set(this.arrows.track, flight.track);
    }

    drawLabels(distance) {
        const ctx = this.labelCtx;
        ctx.clearRect(0, 0, this.width, this.height);
        ctx.font = '11px "Segoe UI", sans-serif';
        ctx.textBaseline = 'middle';

        if (distance < AIRPORT_LABEL_DISTANCE) {
            ctx.fillStyle = '#b4c6d8';
            for (let i = 0; i < this.airports.length; i++) {
                const screen = this.airportScreen[i];
                this.project(this.airportPositions[i], screen);
                if (!screen.onScreen) continue;
                const airport = this.airports[i];
                const option = this.airportOverlay.get(airport.code);
                ctx.fillStyle = option ? '#35e0ff' : airport.status === 'Closed' ? '#ef5b5b' : '#b4c6d8';
                ctx.fillText(airport.status === 'Closed' ? `${airport.code} (closed)` : option ? `${airport.code} +${option.delay} min` : airport.code, screen.sx + 7, screen.sy);
                if (option) {
                    ctx.strokeStyle = '#35e0ff';
                    ctx.lineWidth = 1.5;
                    ctx.beginPath();
                    ctx.arc(screen.sx, screen.sy, 13, 0, Math.PI * 2);
                    ctx.stroke();
                }
                if (this.airports[i].code === this.selectedAirportCode) {
                    ctx.strokeStyle = '#ffffff';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.arc(screen.sx, screen.sy, 9, 0, Math.PI * 2);
                    ctx.stroke();
                }
            }
        }

        for (const entry of this.aircraft.values()) {
            if (!entry.onScreen) continue;
            if (entry.data.nonCompliant) {
                ctx.strokeStyle = COLORS.nonCompliant;
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.arc(entry.sx, entry.sy, 13, 0, Math.PI * 2);
                ctx.stroke();
            }
            if (this.closeStyle && entry.id === this.followId) continue; // keep the chased aircraft clear
            const selected = entry.id === this.selectedId;
            if (selected) {
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.arc(entry.sx, entry.sy, 18, 0, Math.PI * 2);
                ctx.stroke();
            }
            if (selected || entry.id === this.hoverId) {
                const text = entry.data.callsign;
                const width = ctx.measureText(text).width;
                ctx.fillStyle = 'rgba(5, 8, 12, 0.85)';
                ctx.fillRect(entry.sx + 16, entry.sy - 22, width + 10, 16);
                ctx.fillStyle = '#ffffff';
                ctx.fillText(text, entry.sx + 21, entry.sy - 14);
            }
        }
    }

    // ----- teardown -------------------------------------------------------------------

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.active = false;
        if (this.raf) cancelAnimationFrame(this.raf);
        this.raf = 0;
        this.resizeObserver.disconnect();
        const canvas = this.canvas;
        canvas.removeEventListener('pointerdown', this.handlers.down);
        canvas.removeEventListener('pointerup', this.handlers.up);
        canvas.removeEventListener('pointermove', this.handlers.move);
        canvas.removeEventListener('pointerleave', this.handlers.leave);
        canvas.removeEventListener('webglcontextlost', this.handlers.lost);
        this.close.dispose();
        this.controls.dispose();

        this.clearRoute();
        this.setPreview(null);
        this.setAirports([]);
        for (const id of [...this.hazards.keys()]) this.removeHazard(id);
        for (const entry of this.aircraft.values()) this.scene.remove(entry.group);
        this.aircraft.clear();
        this.held = null;
        for (const arrow of Object.values(this.arrows)) {
            this.scene.remove(arrow);
            arrow.dispose();
        }

        if (this.template) disposeObject(this.template);
        if (this.earth) {
            this.scene.remove(this.earth);
            disposeObject(this.earth);
        }
        this.markerGeometry.dispose();
        this.markerMaterials.forEach(m => m.dispose());
        this.hazardMaterials.forEach(m => m.dispose());
        for (const item of [this.chevronGeometry, this.waypointGeometry, this.railFill, this.railEdge,
            this.chevronMaterial, this.waypointMaterial, this.previewMaterial]) item.dispose();

        this.renderer.dispose();
        this.renderer.forceContextLoss();
        this.labelCtx.clearRect(0, 0, this.width, this.height);
    }
}
