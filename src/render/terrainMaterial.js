// ADR-0007: realistic terrain shading. A MeshStandardMaterial extended (onBeforeCompile) to
// blend procedural detail for grass, forest floor, sand, rock and snow. Inputs:
// - vertex colour: the biome colour from the worker (sRGB-encoded bytes, linearised here)
// - `weights` (rock, snow, sand, forest) per vertex from the worker
// - slope from the smooth normal (steep ground turns to rock, snow slides off cliffs)
// - large-scale "macro" noise, so neither colour nor detail repeats visibly
// Detail is sampled in tile-local coordinates. Tile centres are multiples of 256 m and every
// texture period divides 256 m, so the detail is seamless across tiles and float32-safe far
// from the origin. Macro noise uses world coordinates at a 2.4 km scale, where float32 is plenty.
import * as THREE from 'three';

const TEX = 512;

/** Tileable value noise on a `period`-cell lattice (wraps exactly). */
function makeNoise(seed) {
  const hash = (x, y, p) => {
    x = ((x % p) + p) % p; y = ((y % p) + p) % p;
    let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  return (x, y, p) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi, p), b = hash(xi + 1, yi, p), c = hash(xi, yi + 1, p), d = hash(xi + 1, yi + 1, p);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

function fbm(noise, x, y, basePeriod, octaves, gain = 0.5) {
  let sum = 0, amp = 1, norm = 0, p = basePeriod, f = basePeriod / TEX;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(x * f, y * f, p);
    norm += amp; amp *= gain; p *= 2; f *= 2;
  }
  return sum / norm;
}

/**
 * RGBA detail texture: R grass/clumps, G rock (cracks + strata), B sand ripples, A macro noise.
 * Each channel is roughly 0..1, centred near 0.5.
 */
function makeDetailTexture() {
  const nA = makeNoise(11), nB = makeNoise(23), nC = makeNoise(37), nD = makeNoise(53);
  const data = new Uint8Array(TEX * TEX * 4);
  for (let y = 0; y < TEX; y++) {
    for (let x = 0; x < TEX; x++) {
      const o = (y * TEX + x) * 4;
      const grass = fbm(nA, x, y, 32, 5, 0.55);
      const clumps = fbm(nB, x, y, 8, 3);
      const ridged = 1 - Math.abs(fbm(nC, x, y, 16, 5) * 2 - 1);
      const strata = 0.5 + 0.5 * Math.sin((y / TEX) * Math.PI * 2 * 12 + fbm(nB, x, y, 4, 3) * 6);
      const rock = 0.55 * fbm(nC, x, y, 24, 5, 0.6) + 0.3 * Math.pow(ridged, 3) + 0.15 * strata;
      const ripple = 0.5 + 0.5 * Math.sin(((x + y * 0.35) / TEX) * Math.PI * 2 * 40 + fbm(nD, x, y, 8, 3) * 5);
      const sand = 0.6 * fbm(nD, x, y, 64, 4) + 0.4 * ripple;
      const macro = fbm(nD, x, y, 4, 5, 0.55);
      data[o] = Math.round(255 * Math.min(1, Math.max(0, grass * 0.7 + clumps * 0.3)));
      data[o + 1] = Math.round(255 * Math.min(1, Math.max(0, rock)));
      data[o + 2] = Math.round(255 * Math.min(1, Math.max(0, sand)));
      data[o + 3] = Math.round(255 * Math.min(1, Math.max(0, macro)));
    }
  }
  const tex = new THREE.DataTexture(data, TEX, TEX, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace; // data, not colour
  tex.needsUpdate = true;
  return tex;
}

export function createTerrainMaterial() {
  const detailMap = makeDetailTexture();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.detailMap = { value: detailMap };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 weights;
        varying vec4 vW;
        varying vec3 vLocal;
        varying vec2 vMacroUV;
        varying float vSlope;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vW = weights;
        vLocal = position;
        vSlope = 1.0 - normal.y;
        vMacroUV = (modelMatrix[3].xz + position.xz) / 2400.0;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D detailMap;
        varying vec4 vW;
        varying vec3 vLocal;
        varying vec2 vMacroUV;
        varying float vSlope;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          // Worker colours are sRGB-encoded. Clamp first: under MSAA, varyings are extrapolated past
          // triangle edges and can dip below 0, and pow() of a negative base is NaN.
          vec3 base = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(2.2));
          vec2 p = vLocal.xz;
          float g1 = texture2D(detailMap, p / 8.0).r;
          float g2 = texture2D(detailMap, p / 64.0).r;
          float rk1 = texture2D(detailMap, p / 16.0).g;
          float rk2 = texture2D(detailMap, p / 128.0).g;
          float sd = texture2D(detailMap, p / 4.0).b;
          float macro = texture2D(detailMap, vMacroUV).a;
          float macro2 = texture2D(detailMap, vMacroUV * 4.7 + 0.31).a;
          float rockW = max(vW.r, smoothstep(0.30, 0.52, vSlope));
          float snowW = vW.g * (1.0 - smoothstep(0.45, 0.7, vSlope));
          float sandW = vW.b * (1.0 - rockW);
          float forestW = vW.a * (1.0 - rockW);
          // Macro variation: lusher and drier patches, so large areas never look uniform.
          base *= mix(0.78, 1.18, macro);
          base = mix(base, base * vec3(1.2, 1.05, 0.7), smoothstep(0.52, 0.8, macro2) * (1.0 - forestW) * 0.55);
          vec3 grass = base * (0.62 + 0.75 * mix(g1, g2, 0.45));
          vec3 forest = base * (0.45 + 0.8 * g2) * vec3(0.85, 0.95, 0.85);
          vec3 sand = base * (0.84 + 0.3 * sd);
          vec3 rock = mix(vec3(0.075, 0.068, 0.062), vec3(0.24, 0.22, 0.2), rk1) * (0.7 + 0.6 * rk2);
          rock = mix(rock, rock * base / max(dot(base, vec3(0.333)), 0.02) * 0.5 + rock * 0.5, 0.35);
          vec3 snow = vec3(0.82, 0.86, 0.92) * (0.9 + 0.1 * g1);
          vec3 col = grass;
          col = mix(col, forest, forestW);
          col = mix(col, sand, sandW);
          col = mix(col, rock, rockW);
          col = mix(col, snow, snowW);
          // Far away, fade the fine detail toward its average to avoid shimmer.
          float far = smoothstep(3000.0, 12000.0, length(vViewPosition));
          vec3 avg = mix(base * mix(1.0, 0.75, forestW), mix(vec3(0.15, 0.14, 0.13), snow, snowW), max(rockW, snowW));
          diffuseColor.rgb = mix(col, avg, far * 0.7);
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.55, vW.g); // snow has a slight sheen`);
  };
  mat.customProgramCacheKey = () => 'aerie-terrain-v1';
  return { material: mat, detailMap };
}
