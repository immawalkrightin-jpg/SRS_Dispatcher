import * as THREE from 'three';

const VERTEX = `
varying vec3 vNormal;
varying vec3 vView;
void main() {
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-view.xyz);
    gl_Position = projectionMatrix * view;
}`;

const FRAGMENT = `
uniform vec3 tint;
uniform float strength;
varying vec3 vNormal;
varying vec3 vView;
void main() {
    float facing = abs(dot(normalize(vNormal), normalize(vView)));
    float glow = pow(clamp(facing / 0.25, 0.0, 1.0), 2.0) * strength;
    gl_FragColor = vec4(tint, glow);
}`;

export class Atmosphere {
    constructor(radius) {
        this.geometry = new THREE.SphereGeometry(radius, 96, 64);
        this.material = new THREE.ShaderMaterial({
            uniforms: {
                tint: { value: new THREE.Color(0.3, 0.55, 1.0) },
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

    dispose() {
        this.geometry.dispose();
        this.material.dispose();
    }
}
