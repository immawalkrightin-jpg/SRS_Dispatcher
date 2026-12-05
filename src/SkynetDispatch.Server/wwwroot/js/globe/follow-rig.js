import * as THREE from 'three';
import { FOLLOW_SCALE, CLOSE_AIRCRAFT_UNITS } from './model-scale.js';

const MIN_DISTANCE = 0.9 * FOLLOW_SCALE;      // distances are in aircraft lengths times the follow-view aircraft size
const MAX_DISTANCE = 40;
const DEFAULT_DISTANCE = 2.4 * FOLLOW_SCALE;
const DEFAULT_PITCH = 0.28;
const MIN_PITCH = -0.15;
const MAX_PITCH = 1.45;
const ENTER_SECONDS = 1.4;
const EXIT_SECONDS = 1.1;
const NEAR_MIN = 0.05 * FOLLOW_SCALE;
const NEAR_MAX = 2;
const MIN_HEIGHT = 0.3 * CLOSE_AIRCRAFT_UNITS; // above the ground, terrain patch and relief under the camera (CloseView.cameraFloor)
const LOOK_AHEAD = 0.1;
const LOOK_UP = 0.02;

const UPV = new THREE.Vector3();
const FWDV = new THREE.Vector3();
const SIDEV = new THREE.Vector3();
const OFFSET = new THREE.Vector3();
const FOCUS = new THREE.Vector3();
const ARC_A = new THREE.Vector3();
const ARC_B = new THREE.Vector3();

function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
}

function ease(t) {
    return t * t * (3 - 2 * t);
}

export function arcPosition(from, to, t, out) {
    const rf = from.length();
    const rt = to.length();
    const radius = rf + (rt - rf) * t;
    ARC_A.copy(from).divideScalar(rf || 1);
    ARC_B.copy(to).divideScalar(rt || 1);
    const omega = Math.acos(clamp(ARC_A.dot(ARC_B), -1, 1));
    const s = Math.sin(omega);
    if (s < 1e-4) return out.copy(t < 0.5 ? ARC_A : ARC_B).multiplyScalar(radius);
    const k1 = Math.sin((1 - t) * omega) / s;
    const k2 = Math.sin(t * omega) / s;
    return out.set(
        ARC_A.x * k1 + ARC_B.x * k2,
        ARC_A.y * k1 + ARC_B.y * k2,
        ARC_A.z * k1 + ARC_B.z * k2).multiplyScalar(radius);
}

export class FollowRig {
    constructor({ camera, canvas, controls, globeRadius, overviewDistance, onChange, groundHeight }) {
        this.groundHeight = groundHeight || null;   // (position) => Earth surface height under it
        this.camera = camera;
        this.canvas = canvas;
        this.controls = controls;
        this.globeRadius = globeRadius;
        this.overviewDistance = overviewDistance;
        this.exitDistance = overviewDistance;
        this.onChange = onChange || null;
        this.chase = new THREE.PerspectiveCamera();
        this.overview = new THREE.PerspectiveCamera();
        this.fromPosition = new THREE.Vector3();
        this.fromQuaternion = new THREE.Quaternion();
        this.exitDirection = new THREE.Vector3(0, 0, 1);
        this.active = false;
        this.leaving = false;
        this.transitioning = false;
        this.id = null;
        this.yaw = 0;
        this.pitch = DEFAULT_PITCH;
        this.distance = DEFAULT_DISTANCE;
        this.progress = 0;
        this.duration = ENTER_SECONDS;
        this.mix = 0;
        this.mixFrom = 0;
        this.pointers = new Map();
        this.pinch = 0;

        this.handlers = {
            wheel: event => {
                if (!this.engaged) return;
                event.preventDefault();
                const scale = event.deltaMode === 1 ? 16 : 1;
                this.setDistance(this.distance * Math.exp(event.deltaY * scale * 0.0012));
            },
            down: event => {
                if (!this.engaged) return;
                this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
                if (this.pointers.size === 2) this.pinch = this.pinchSpan();
                try {
                    this.canvas.setPointerCapture(event.pointerId);
                } catch {}
            },
            move: event => {
                if (!this.engaged) return;
                const last = this.pointers.get(event.pointerId);
                if (!last) return;
                const dx = event.clientX - last.x;
                const dy = event.clientY - last.y;
                last.x = event.clientX;
                last.y = event.clientY;
                if (this.pointers.size === 1) {
                    this.yaw += dx * 0.006;
                    this.pitch = clamp(this.pitch + dy * 0.005, MIN_PITCH, MAX_PITCH);
                } else if (this.pointers.size === 2) {
                    const span = this.pinchSpan();
                    if (this.pinch > 0 && span > 0) this.setDistance(this.distance * (this.pinch / span));
                    this.pinch = span;
                }
            },
            up: event => {
                this.pointers.delete(event.pointerId);
                this.pinch = this.pointers.size === 2 ? this.pinchSpan() : 0;
            }
        };
        canvas.addEventListener('wheel', this.handlers.wheel, { passive: false });
        canvas.addEventListener('pointerdown', this.handlers.down);
        canvas.addEventListener('pointermove', this.handlers.move);
        canvas.addEventListener('pointerup', this.handlers.up);
        canvas.addEventListener('pointercancel', this.handlers.up);
    }

    get engaged() {
        return this.active && !this.leaving;
    }

    emit(active) {
        if (this.onChange) this.onChange(active);
    }

    setDistance(value) {
        this.distance = clamp(value, MIN_DISTANCE, MAX_DISTANCE);
    }

    pinchSpan() {
        const [a, b] = [...this.pointers.values()];
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    }

    start(id) {
        const retarget = this.engaged && this.id !== id; // ease across to the new aircraft
        this.id = id;
        if (this.engaged && !retarget) return;
        const resuming = this.active;
        this.active = true;
        this.leaving = false;
        this.controls.enabled = false;
        if (!resuming) {
            this.yaw = 0;
            this.pitch = DEFAULT_PITCH;
            this.distance = DEFAULT_DISTANCE;
            this.mix = 0;
        }
        this.fromPosition.copy(this.camera.position);
        this.fromQuaternion.copy(this.camera.quaternion);
        this.mixFrom = this.mix;
        this.progress = 0;
        this.duration = ENTER_SECONDS;
        this.transitioning = true;
        this.emit(true);
    }

    stop(direction, immediate, distance) {
        if (!this.active) return;
        this.exitDistance = distance || this.overviewDistance;
        if (direction && direction.lengthSq() > 0) this.exitDirection.copy(direction).normalize();
        else this.exitDirection.copy(this.camera.position).normalize();
        if (immediate) {
            const wasEngaged = this.engaged;
            this.camera.position.copy(this.exitDirection).multiplyScalar(this.exitDistance);
            this.finish();
            if (wasEngaged) this.emit(false);
            return;
        }
        if (this.leaving) return;
        this.leaving = true;
        this.mixFrom = this.mix;
        this.progress = 0;
        this.duration = EXIT_SECONDS;
        this.transitioning = true;
        this.emit(false);
    }

    pose(entry, out) {
        const group = entry.group;
        UPV.set(0, 1, 0).applyQuaternion(group.quaternion);
        FWDV.set(0, 0, 1).applyQuaternion(group.quaternion);
        SIDEV.crossVectors(UPV, FWDV);
        const cosPitch = Math.cos(this.pitch);
        const sinPitch = Math.sin(this.pitch);
        OFFSET.copy(FWDV).multiplyScalar(-Math.cos(this.yaw)).addScaledVector(SIDEV, Math.sin(this.yaw));
        OFFSET.multiplyScalar(cosPitch).addScaledVector(UPV, sinPitch).multiplyScalar(this.distance);
        out.position.copy(group.position).add(OFFSET);
        const floor = this.globeRadius + MIN_HEIGHT + (this.groundHeight ? this.groundHeight(out.position) : 0);
        if (out.position.length() < floor) out.position.setLength(floor);
        out.up.copy(UPV);
        FOCUS.copy(group.position)
            .addScaledVector(FWDV, this.distance * LOOK_AHEAD)
            .addScaledVector(UPV, this.distance * LOOK_UP);
        out.lookAt(FOCUS);
    }

    update(dt, entry) {
        if (!this.active) return 0;
        this.pose(entry, this.chase);
        if (this.leaving) {
            this.progress = Math.min(1, this.progress + dt / this.duration);
            const e = ease(this.progress);
            this.overview.position.copy(this.exitDirection).multiplyScalar(this.exitDistance);
            this.overview.up.set(0, 1, 0);
            this.overview.lookAt(0, 0, 0);
            arcPosition(this.chase.position, this.overview.position, e, this.camera.position);
            this.camera.quaternion.slerpQuaternions(this.chase.quaternion, this.overview.quaternion, e);
            this.mix = this.mixFrom * (1 - e);
            if (this.progress >= 1) {
                this.finish();
                return 0;
            }
        } else if (this.transitioning) {
            this.progress = Math.min(1, this.progress + dt / this.duration);
            const e = ease(this.progress);
            arcPosition(this.fromPosition, this.chase.position, e, this.camera.position);
            this.camera.quaternion.slerpQuaternions(this.fromQuaternion, this.chase.quaternion, e);
            this.mix = this.mixFrom + (1 - this.mixFrom) * e;
            if (this.progress >= 1) this.transitioning = false;
        } else {
            this.camera.position.copy(this.chase.position);
            this.camera.quaternion.copy(this.chase.quaternion);
            this.mix = 1;
        }
        const near = clamp(this.camera.position.distanceTo(entry.group.position) * 0.02, NEAR_MIN, NEAR_MAX);
        if (Math.abs(near - this.camera.near) > 1e-4) {
            this.camera.near = near;
            this.camera.updateProjectionMatrix();
        }
        return this.mix;
    }

    finish() {
        this.active = false;
        this.leaving = false;
        this.transitioning = false;
        this.id = null;
        this.mix = 0;
        this.pointers.clear();
        this.pinch = 0;
        this.camera.up.set(0, 1, 0);
        this.camera.near = NEAR_MAX;
        this.camera.updateProjectionMatrix();
        this.controls.target.set(0, 0, 0);
        this.camera.lookAt(0, 0, 0);
        this.controls.enabled = true;
    }

    dispose() {
        const canvas = this.canvas;
        canvas.removeEventListener('wheel', this.handlers.wheel);
        canvas.removeEventListener('pointerdown', this.handlers.down);
        canvas.removeEventListener('pointermove', this.handlers.move);
        canvas.removeEventListener('pointerup', this.handlers.up);
        canvas.removeEventListener('pointercancel', this.handlers.up);
    }
}
