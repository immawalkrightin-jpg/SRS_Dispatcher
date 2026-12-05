// Stylised shading for the Earth mesh. The mesh and texture are unchanged. The material is a MeshStandardMaterial
// with extra shader code, so fog and the logarithmic depth buffer keep working:
//   relief:     steep high ground turns to rock, valleys sit a little darker, peaks lighter
//   day:        warm sunlight and a sun glint on water
//   terminator: a warm scattering rim
//   night:      deep blue fill and warm lights at populated places on low land
// Heights are measured from the mesh itself (distance from the centre minus sea level).

import * as THREE from 'three';

const VERTEX_DECLARATIONS = `
varying float vElev;
varying float vSlope;
varying vec3 vEarthPos;
`;

const VERTEX_BODY = `
    vElev = length(position) - SEA_LEVEL;
    vSlope = 1.0 - clamp(dot(normalize(normal), normalize(position)), 0.0, 1.0);
    vEarthPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;

const FRAGMENT_DECLARATIONS = `
uniform vec3 uSunDirection;
uniform sampler2D uCityMap;
varying float vElev;
varying float vSlope;
varying vec3 vEarthPos;
`;

const FRAGMENT_BODY = `
    float land = smoothstep(0.03, 0.2, vElev);
    float rock = smoothstep(0.012, 0.05, vSlope) * smoothstep(0.1, 0.55, vElev);
    vec3 rockTint = vec3(0.47, 0.43, 0.38);
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb, rockTint, 0.55), rock);
    float tone = 0.9 + 0.2 * smoothstep(0.0, 2.2, vElev);
    diffuseColor.rgb *= mix(1.0, tone, land);
`;

const LIGHT_BODY = `
    vec3 sphereUp = normalize(vEarthPos);
    vec3 toEye = normalize(cameraPosition - vEarthPos);
    float mu = dot(sphereUp, uSunDirection);
    float day = smoothstep(-0.12, 0.18, mu);
    // water: at sea level and bluer than it is red
    float water = (1.0 - smoothstep(0.002, 0.015, vElev)) * smoothstep(0.001, 0.008, diffuseColor.b - diffuseColor.r);

    vec3 lit = outgoingLight * vec3(1.05, 1.0, 0.93);
    float glint = max(dot(sphereUp, normalize(uSunDirection + toEye)), 0.0);
    lit += vec3(1.0, 0.9, 0.7) * (pow(glint, 220.0) * 1.1 + pow(glint, 28.0) * 0.1) * water * smoothstep(0.0, 0.15, mu);

    vec3 dark = diffuseColor.rgb * vec3(0.09, 0.15, 0.34) + vec3(0.002, 0.004, 0.012);
    #ifdef USE_MAP
    float lowland = 1.0 - smoothstep(0.45, 1.1, vElev);
    dark += vec3(1.0, 0.62, 0.27) * texture2D(uCityMap, vMapUv).r * lowland * (1.0 - water) * 1.1;
    #endif

    float band = mu / 0.1;
    float grazing = 1.0 - max(dot(sphereUp, toEye), 0.0);
    outgoingLight = mix(dark, lit, day) + vec3(0.5, 0.2, 0.05) * exp(-band * band) * (0.12 + 0.5 * grazing * grazing);
`;

/**
 * Adds the styling to a MeshStandardMaterial whose mesh has sea level at `seaLevel` units from the origin.
 * `uniforms` is { uSunDirection: { value: world unit vector }, uCityMap: { value: texture } }, shared with the caller.
 */
export function stylizeEarthMaterial(material, seaLevel, uniforms) {
    material.onBeforeCompile = shader => {
        shader.uniforms.uSunDirection = uniforms.uSunDirection;
        shader.uniforms.uCityMap = uniforms.uCityMap;
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>\n#define SEA_LEVEL ${seaLevel.toFixed(3)}\n${VERTEX_DECLARATIONS}`)
            .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BODY}`);
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\n${FRAGMENT_DECLARATIONS}`)
            .replace('#include <map_fragment>', `#include <map_fragment>\n${FRAGMENT_BODY}`)
            .replace('#include <opaque_fragment>', `${LIGHT_BODY}\n#include <opaque_fragment>`);
    };
    material.customProgramCacheKey = () => 'earth-style-2';
    material.needsUpdate = true;
    return material;
}

/** Keeps a lit model readable on the night side: a little self-illumination where the sun is below its horizon. */
export function addNightGlow(material, uniforms) {
    if (material.userData.nightGlow) return;
    material.userData.nightGlow = true;
    material.onBeforeCompile = shader => {
        shader.uniforms.uSunDirection = uniforms.uSunDirection;
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nuniform vec3 uSunDirection;\nvarying float vNight;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\n    vNight = 1.0 - smoothstep(-0.12, 0.18, dot(normalize(modelMatrix[3].xyz), uSunDirection));');
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nvarying float vNight;')
            .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n    totalEmissiveRadiance += diffuseColor.rgb * vNight * 0.3;');
    };
    material.customProgramCacheKey = () => 'night-glow-1';
    material.needsUpdate = true;
}

/** A single black texel, used until the city lights are ready. */
export function blankCityTexture() {
    const texture = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    texture.needsUpdate = true;
    return texture;
}

/** City light mask drawn from the populated places (PlaceIndex), laid out like the Earth texture (north at the top). */
export function createCityTexture(places) {
    const width = 2048;
    const height = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter'; // dense regions add up
    for (let i = 0; i < places.count; i++) {
        const x = ((places.coordinates[i * 2] + 180) / 360) * width;
        const y = ((90 - places.coordinates[i * 2 + 1]) / 180) * height;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
        ctx.fillRect(x - 3, y - 3, 6, 6);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.fillRect(x - 1, y - 1, 2, 2);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.flipY = false;
    texture.colorSpace = THREE.NoColorSpace;
    texture.anisotropy = 4;
    return texture;
}
