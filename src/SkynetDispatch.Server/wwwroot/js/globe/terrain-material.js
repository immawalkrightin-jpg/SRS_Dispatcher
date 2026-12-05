// Material of the close-view terrain patch. Vertex colors carry only the broad biome tint from the Earth texture;
// all fine detail is procedural, in the shader, so it stays sharp at any distance. It is a MeshStandardMaterial with
// extra code, so lighting, distance fog and the logarithmic depth buffer work as for any other material.
//
// Geometry attributes: color (RGBA, tint and edge fade) and aSurface (x: land 0..1, y: generated relief 0..1).
// Each noise layer fades out once it gets smaller than a few pixels, which avoids shimmer.

import * as THREE from 'three';

const VERTEX_DECLARATIONS = `
attribute vec2 aSurface;
varying vec2 vSurface;
varying vec3 vPatchPos;
varying vec3 vPatchNormal;
`;

const VERTEX_BODY = `
    vSurface = aSurface;
    vPatchPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
    vPatchNormal = mat3(modelMatrix) * normal;
`;

const FRAGMENT_DECLARATIONS = `
uniform vec3 uSunDirection;
uniform sampler2D uCityMap;
varying vec2 vSurface;
varying vec3 vPatchPos;
varying vec3 vPatchNormal;
float gBump = 0.0;
vec3 gCityGlow = vec3(0.0);

float patchHash(ivec3 c) {
    uvec3 q = uvec3(c) * uvec3(1597334673u, 3812015801u, 2798796415u);
    uint n = (q.x ^ q.y ^ q.z) * 1597334673u;
    return float(n >> 8u) / 16777215.0;
}

float patchNoise(vec3 p) {
    ivec3 i = ivec3(floor(p));
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(mix(patchHash(i), patchHash(i + ivec3(1, 0, 0)), f.x),
            mix(patchHash(i + ivec3(0, 1, 0)), patchHash(i + ivec3(1, 1, 0)), f.x), f.y),
        mix(mix(patchHash(i + ivec3(0, 0, 1)), patchHash(i + ivec3(1, 0, 1)), f.x),
            mix(patchHash(i + ivec3(0, 1, 1)), patchHash(i + ivec3(1, 1, 1)), f.x), f.y),
        f.z);
}

// 1 while a feature of this size (scene units) is well resolved, 0 once it is about pixel sized.
float patchVisible(float size, float footprint) {
    return 1.0 - smoothstep(0.2, 0.5, footprint / size);
}

float patchLayer(float size, float footprint) {
    float k = patchVisible(size, footprint);
    return k > 0.0 ? mix(0.5, patchNoise(vPatchPos / size), k) : 0.5;
}
`;

// Scene units: 1 is about 64 km.
const COLOR_BODY = `
    {
        vec3 tint = diffuseColor.rgb;
        vec3 up = normalize(vPatchPos);
        float footprint = length(fwidth(vPatchPos));
        float radius = length(vPatchPos);
        float radiusStep = fwidth(radius);

        float a = patchLayer(0.6, footprint);       // 38 km
        float b = patchLayer(0.11, footprint);      // 7 km
        float c = patchLayer(0.022, footprint);     // 1.4 km
        float d = patchLayer(0.0045, footprint);    // 290 m
        float e = patchLayer(0.0009, footprint);    // 57 m
        float mottle = (a - 0.5) * 0.5 + (b - 0.5) * 0.4 + (c - 0.5) * 0.35 + (d - 0.5) * 0.3 + (e - 0.5) * 0.2;

        // biome weights, judged on the display (sRGB-like) tint
        vec3 s = pow(max(tint, vec3(0.0)), vec3(1.0 / 2.2));
        float desert = smoothstep(0.03, 0.1, s.r - s.g) * smoothstep(0.35, 0.5, s.r);
        float grass = smoothstep(-0.01, 0.05, s.g - s.r);
        float forest = grass * (1.0 - smoothstep(0.22, 0.38, s.g));
        float polar = smoothstep(0.66, 0.8, min(s.r, min(s.g, s.b)));
        float dry = clamp(1.0 - max(desert, max(grass, polar)), 0.0, 1.0);
        float land = smoothstep(0.35, 0.65, vSurface.x + (b - 0.5) * 0.35);

        vec3 ground = tint * (1.0 + mottle * 0.55);
        ground = mix(ground, ground * mix(vec3(0.72, 0.95, 0.6), vec3(1.25, 1.12, 0.85), smoothstep(0.35, 0.65, c)), grass * 0.6);
        ground *= 1.0 + (e - 0.5) * 0.5 * grass;
        ground *= mix(1.0, mix(0.6, 1.15, smoothstep(0.4, 0.6, d)), forest);
        ground = mix(ground, vec3(0.16, 0.13, 0.09) * (1.0 + mottle), dry * smoothstep(0.52, 0.7, c) * 0.4);

        float ripple = sin((dot(vPatchPos, vec3(0.72, 0.31, 0.62)) / 0.006 + c * 3.0) * 6.2832) * patchVisible(0.006, footprint);
        ground *= 1.0 + ripple * 0.14 * desert;

        float slope = 1.0 - clamp(dot(normalize(vPatchNormal), up), 0.0, 1.0);
        float rocky = clamp(smoothstep(0.06, 0.28, slope + (c - 0.5) * 0.08) + smoothstep(0.35, 0.8, vSurface.y) * 0.55, 0.0, 1.0);
        float strata = sin((radius / 0.008 + b * 3.0) * 6.2832) * patchVisible(0.008, radiusStep);
        vec3 rock = mix(vec3(0.17, 0.15, 0.13), tint * 0.8 + vec3(0.06), 0.4) * (1.0 + strata * 0.22 + mottle * 0.6);
        ground = mix(ground, rock, rocky);

        float snow = smoothstep(0.72, 0.92, vSurface.y + (c - 0.5) * 0.2) * (1.0 - smoothstep(0.2, 0.45, slope));
        ground = mix(ground, vec3(0.82, 0.85, 0.9) * (1.0 + mottle * 0.12), snow);

        diffuseColor.rgb = max(mix(tint * (1.0 + (b - 0.5) * 0.08), ground, land), vec3(0.0));

        gBump = land * (((c - 0.5) * 0.0012 + (d - 0.5) * 0.0006 + (e - 0.5) * 0.00015) * (0.35 + rocky)
            + strata * 0.0004 * rocky + ripple * 0.00015 * desert);

        // city lights at night, broken into clusters up close
        vec2 uv = vec2(atan(up.x, up.z) / 6.2831853 + 0.5, 0.5 - asin(clamp(up.y, -1.0, 1.0)) / 3.14159265);
        float lights = textureLod(uCityMap, uv, 0.0).r;
        float cluster = 0.12 + 1.8 * smoothstep(0.6, 0.8, d) * smoothstep(0.4, 0.65, e);
        float night = 1.0 - smoothstep(-0.15, 0.02, dot(up, uSunDirection));
        gCityGlow = vec3(1.0, 0.62, 0.27) * lights * cluster * night * land * (1.0 - rocky) * (1.0 - snow);
    }
`;

// Tilts the normal by the slope of gBump, measured in screen space.
const NORMAL_BODY = `
    {
        vec3 sx = dFdx(-vViewPosition);
        vec3 sy = dFdy(-vViewPosition);
        vec3 r1 = cross(sy, normal);
        vec3 r2 = cross(normal, sx);
        float det = dot(sx, r1);
        vec3 gradient = sign(det) * (dFdx(gBump) * r1 + dFdy(gBump) * r2);
        vec3 bumped = abs(det) * normal - gradient;
        if (dot(bumped, bumped) > 0.0) normal = normalize(bumped);
    }
`;

/** `uniforms` is { uSunDirection, uCityMap }, shared with the globe. */
export function createTerrainMaterial(uniforms) {
    const material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        transparent: true,
        roughness: 0.95,
        metalness: 0,
        fog: true
    });
    material.onBeforeCompile = shader => {
        shader.uniforms.uSunDirection = uniforms.uSunDirection;
        shader.uniforms.uCityMap = uniforms.uCityMap;
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>\n${VERTEX_DECLARATIONS}`)
            .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BODY}`);
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\n${FRAGMENT_DECLARATIONS}`)
            .replace('#include <color_fragment>', `#include <color_fragment>\n${COLOR_BODY}`)
            .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${NORMAL_BODY}`)
            .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n    totalEmissiveRadiance += gCityGlow;');
    };
    material.customProgramCacheKey = () => 'terrain-detail-1';
    return material;
}
