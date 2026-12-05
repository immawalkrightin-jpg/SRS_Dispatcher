import * as THREE from 'three';
import { daylight, twilight } from './sun.js';

const CLEAR_TINT = new THREE.Color(0.3, 0.55, 1.0);     // high altitude
const HAZE_TINT = new THREE.Color(0.55, 0.72, 0.95);    // low altitude, paler
const SPACE = [5 / 255, 8 / 255, 12 / 255];             // the renderer's clear color (GlobeView)
const NIGHT_TINT = new THREE.Color(0.06, 0.11, 0.24);
const DUSK_TINT = new THREE.Color(1.0, 0.52, 0.22);

const VERTEX = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vNormal;
varying vec3 vView;
void main() {
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-view.xyz);
    gl_Position = projectionMatrix * view;
    #include <logdepthbuf_vertex>
}`;

const FRAGMENT = `
#include <logdepthbuf_pars_fragment>
uniform vec3 tint;
uniform float strength;
varying vec3 vNormal;
varying vec3 vView;
void main() {
    #include <logdepthbuf_fragment>
    float facing = abs(dot(normalize(vNormal), normalize(vView)));
    float glow = pow(clamp(facing / 0.25, 0.0, 1.0), 2.0) * strength;
    gl_FragColor = vec4(tint, glow);
}`;

export class Atmosphere {
    constructor(radius) {
        this.geometry = new THREE.SphereGeometry(radius, 96, 64);
        this.material = new THREE.ShaderMaterial({
            uniforms: {
                tint: { value: CLEAR_TINT.clone() },
                strength: { value: 0.45 }
            },
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            side: THREE.BackSide,
            blending: THREE.AdditiveBlending,
            transparent: true,
            depthWrite: false
        });
        this.mesh = new THREE.Mesh(this.geometry, this.material);
        this.mesh.renderOrder = 3;
        this.mesh.frustumCulled = false;
    }

    /**
     * Sets the sky tint (`haze` 0 clear .. 1 low-altitude haze, `elevation` the sine of the sun's height there) and
     * writes into `out` the color the sky then shows at `strength`, so distance fog can match it.
     */
    setHaze(haze, strength, out, elevation) {
        const tint = this.material.uniforms.tint.value.copy(CLEAR_TINT).lerp(HAZE_TINT, haze)
            .lerp(NIGHT_TINT, 1 - daylight(elevation))
            .lerp(DUSK_TINT, 0.5 * twilight(elevation));
        return out.setRGB(
            Math.min(1, SPACE[0] + tint.r * strength),
            Math.min(1, SPACE[1] + tint.g * strength),
            Math.min(1, SPACE[2] + tint.b * strength),
            THREE.SRGBColorSpace);
    }

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}
