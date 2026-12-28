// Water places for the forest trail: pond (morning), lake (noon), waterfall (afternoon), stream (golden).
// Everything procedural lives here: water shading (planar mirror on desktop, fake forest/sky reflection on
// mobile), flow advection, foam, spray/mist particles, canvas textures, reeds, lilies, ferns, logs, pier, boat.
import * as THREE from 'three';
import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TOD } from '../world/sky.js';

/* ------------------------------------------------------------------ math & noise */
function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PN = new ImprovedNoise();
const n2 = (x, z, s = 0) => PN.noise(x, z, s + 0.37);
function fbm2(x, z, oct = 4, s = 0) { let a = 0.5, f = 1, t = 0, n = 0; for (let i = 0; i < oct; i++) { t += a * PN.noise(x * f, z * f, s + i * 7.13); n += a; a *= 0.5; f *= 2.03; } return t / n; }
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const col = (hex) => new THREE.Color(hex);

// tileable value noise for textures (periods in lattice cells)
const TP = (() => { const r = rng(9157); const p = new Uint16Array(512), v = new Float32Array(256); for (let i = 0; i < 256; i++) { p[i] = i; v[i] = r(); } for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; } for (let i = 0; i < 256; i++) p[i + 256] = p[i]; return { p, v }; })();
function tv(ix, iy, px, py, salt) { ix = ((ix % px) + px) % px; iy = ((iy % py) + py) % py; return TP.v[TP.p[(TP.p[(ix + salt) & 255] + (iy & 255)) & 511] & 255]; }
function vn(x, y, px, py = px, salt = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = tv(xi, yi, px, py, salt), b = tv(xi + 1, yi, px, py, salt), c = tv(xi, yi + 1, px, py, salt), d = tv(xi + 1, yi + 1, px, py, salt);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
// u,v in [0,1): fbm with base period px,py cells
function tf(u, v, px, py = px, oct = 5, salt = 0, gain = 0.5) { let s = 0, a = 1, n = 0, f = 1; for (let i = 0; i < oct; i++) { s += a * vn(u * px * f, v * py * f, px * f, py * f, salt + i * 37); n += a; a *= gain; f *= 2; } return s / n; }

/* ------------------------------------------------------------------ canvas textures */
const TEXC = {};
const cached = (k, f) => TEXC[k] || (TEXC[k] = f());
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function pix(w, h, fn) {
  const c = canvas(w, h), g = c.getContext('2d'), im = g.createImageData(w, h), d = im.data, o = [0, 0, 0, 1];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { o[3] = 1; fn(x / w, y / h, o); const i = (y * w + x) * 4; d[i] = o[0] * 255; d[i + 1] = o[1] * 255; d[i + 2] = o[2] * 255; d[i + 3] = o[3] * 255; }
  g.putImageData(im, 0, 0); return c;
}
function normalFromHeight(H, w, h, k) {
  return pix(w, h, (u, v, o) => {
    const x = Math.round(u * w), y = Math.round(v * h);
    const at = (i, j) => H[((j + h) % h) * w + ((i + w) % w)];
    const dx = (at(x + 1, y) - at(x - 1, y)) * k, dy = (at(x, y + 1) - at(x, y - 1)) * k;
    const l = Math.hypot(dx, dy, 1); o[0] = (-dx / l) * 0.5 + 0.5; o[1] = (dy / l) * 0.5 + 0.5; o[2] = (1 / l) * 0.5 + 0.5;
  });
}
function heightField(w, h, fn) { const H = new Float32Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) H[y * w + x] = fn(x / w, y / h); return H; }
function tex(c, srgb, aniso = 4) { const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; return t; }

// rippled water normal map (tileable)
const waterNormalTex = () => cached('waterN', () => {
  const S = 256, r = rng(77), waves = [];
  for (let i = 0; i < 14; i++) { let kx = Math.round((r() * 2 - 1) * 7), ky = Math.round((r() * 2 - 1) * 7); if (!kx && !ky) kx = 3; waves.push([kx, ky, r() * 6.28, 1 / Math.hypot(kx, ky)]); }
  const H = heightField(S, S, (u, v) => {
    const warp = tf(u, v, 4, 4, 3, 5) * 3.0;
    let h = 0; for (const [kx, ky, ph, a] of waves) h += a * Math.sin(6.2832 * (kx * u + ky * v) + ph + warp);
    return h * 0.35 + tf(u, v, 16, 16, 4, 9) * 0.9;
  });
  const t = tex(normalFromHeight(H, S, S, 9), false); return t;
});
// foam / bubbles (r: foam, g: fine bubbles)
const foamTex = () => cached('foam', () => tex(pix(256, 256, (u, v, o) => {
  const f = tf(u, v, 6, 6, 5, 11), g = tf(u, v, 22, 22, 3, 17), b = vn(u * 64, v * 64, 64, 64, 3);
  o[0] = clamp((f - 0.4) * 3.2 + (g - 0.5) * 0.9); o[1] = clamp((b - 0.55) * 4 + (g - 0.5)); o[2] = f; o[3] = 1;
}), false));
// streaks for falling water (r,g variants), stretched along v
const streakTex = () => cached('streak', () => tex(pix(128, 256, (u, v, o) => {
  const a = vn(u * 20, v * 3, 20, 3, 1) * 0.55 + vn(u * 40, v * 5, 40, 5, 2) * 0.3 + vn(u * 80, v * 9, 80, 9, 3) * 0.15;
  const b = vn(u * 13, v * 2, 13, 2, 7) * 0.5 + vn(u * 52, v * 7, 52, 7, 8) * 0.35 + vn(u * 104, v * 16, 104, 16, 9) * 0.15;
  o[0] = a; o[1] = b; o[2] = vn(u * 8, v * 1, 8, 1, 4); o[3] = 1;
}), false));
// soft puff for spray / mist
const puffTex = () => cached('puff', () => { const t = tex(pix(64, 64, (u, v, o) => {
  const dx = u - 0.5, dy = v - 0.5, r = Math.hypot(dx, dy) * 2; const n = tf(u, v, 4, 4, 4, 21);
  const a = clamp(1 - r) ** 1.6 * (0.55 + 0.9 * n); o[0] = o[1] = o[2] = 1; o[3] = clamp(a);
}), false); t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t; });
// granite / gneiss rock (colour + normal), tileable
const rockTexP = () => cached('rock', () => {
  const S = 512;
  const H = heightField(S, S, (u, v) => {
    const b = tf(u, v, 5, 5, 6, 31); const c1 = Math.abs(tf(u, v, 3, 3, 4, 41) - 0.5), c2 = Math.abs(tf(u, v, 7, 4, 3, 43) - 0.5);
    return b * 0.8 + vn(u * 96, v * 96, 96, 96, 5) * 0.05 - (1 - sstep(0, 0.03, c1)) * 0.45 - (1 - sstep(0, 0.02, c2)) * 0.25;
  });
  const map = tex(pix(S, S, (u, v, o) => {
    const b = tf(u, v, 5, 5, 6, 31), sp = vn(u * 160, v * 160, 160, 160, 6), c1 = Math.abs(tf(u, v, 3, 3, 4, 41) - 0.5), c2 = Math.abs(tf(u, v, 7, 4, 3, 43) - 0.5);
    const tone = tf(u, v, 2, 2, 3, 51);
    let r = lerp(0.20, 0.47, b) + (sp - 0.5) * 0.10, g = r * 0.985, bl = r * 0.93;
    r += (tone - 0.5) * 0.16; g += (tone - 0.5) * 0.12; bl += (tone - 0.5) * 0.08;
    const lich = sstep(0.6, 0.72, tf(u, v, 6, 6, 4, 77)); r = lerp(r, 0.58, lich * 0.45); g = lerp(g, 0.6, lich * 0.45); bl = lerp(bl, 0.5, lich * 0.45);
    const cr = (1 - sstep(0, 0.02, c1)) * 0.35 + (1 - sstep(0, 0.014, c2)) * 0.2; r *= 1 - cr; g *= 1 - cr; bl *= 1 - cr;
    o[0] = r; o[1] = g; o[2] = bl;
  }), true, 8);
  return { map, normal: tex(normalFromHeight(H, S, S, 14), false, 8) };
});
// bark (u around, v along trunk)
const barkTex = () => cached('bark', () => {
  const W = 256, Hh = 512;
  const hf = (u, v) => { const w = tf(u, v, 4, 2, 3, 61) * 0.35; const p = vn((u + w * 0.2) * 14, v * 3 + w * 4, 14, 3, 62); const f = Math.abs(p - 0.5) * 2; return sstep(0.05, 0.45, f) * 0.8 + tf(u, v, 16, 8, 3, 63) * 0.3; };
  const H = heightField(W, Hh, hf);
  const map = tex(pix(W, Hh, (u, v, o) => { const h = hf(u, v); const t = tf(u, v, 3, 6, 3, 64); o[0] = lerp(0.13, 0.55 + t * 0.1, h); o[1] = lerp(0.1, 0.45 + t * 0.06, h); o[2] = lerp(0.08, 0.38, h); }), true);
  return { map, normal: tex(normalFromHeight(H, W, Hh, 10), false) };
});
// muddy pond bed / wet shore with leaf litter
const mudTex = () => cached('mud', () => {
  const S = 256;
  const H = heightField(S, S, (u, v) => tf(u, v, 8, 8, 5, 71) + sstep(0.62, 0.7, vn(u * 40, v * 40, 40, 40, 72)) * 0.4);
  const map = tex(pix(S, S, (u, v, o) => {
    const b = tf(u, v, 8, 8, 5, 71), leaf = sstep(0.6, 0.66, vn(u * 26, v * 26, 26, 26, 73)), peb = sstep(0.62, 0.7, vn(u * 40, v * 40, 40, 40, 72));
    let r = lerp(0.10, 0.24, b), g = lerp(0.08, 0.19, b), bl = lerp(0.05, 0.12, b);
    r = lerp(r, 0.34, leaf * 0.7); g = lerp(g, 0.21, leaf * 0.7); bl = lerp(bl, 0.09, leaf * 0.7);
    r = lerp(r, 0.3, peb * 0.25); g = lerp(g, 0.27, peb * 0.25); bl = lerp(bl, 0.22, peb * 0.25);
    o[0] = r; o[1] = g; o[2] = bl;
  }), true);
  return { map, normal: tex(normalFromHeight(H, S, S, 6), false) };
});
// weathered board atlas: 4 boards stacked in v (each 1/4), grain along u (tileable)
function boardH(u, v) {
  const b = Math.floor(v * 4), lv = v * 4 - b;
  const warp = tf(u, v, 3, 8, 3, 80 + b) * 2.5;
  const grain = Math.abs(Math.sin((lv * 9 + warp + b * 1.7) * Math.PI));
  const crack = 1 - sstep(0.0, 0.04, Math.abs(tf(u, v, 2, 16, 3, 90 + b) - 0.5)) * sstep(0.45, 0.7, vn(u * 4, v * 4, 4, 4, 95 + b));
  const edge = sstep(0, 0.07, lv) * sstep(1, 0.93, lv);
  return (0.55 + 0.25 * grain + 0.2 * tf(u, v, 12, 24, 3, 85)) * edge * crack;
}
const boardTexP = () => cached('boards', () => {
  const W = 512, Hh = 512, H = heightField(W, Hh, boardH);
  const map = tex(pix(W, Hh, (u, v, o) => {
    const b = Math.floor(v * 4), h = boardH(u, v), tone = tf(u, v, 2, 4, 3, 100 + b), moss = sstep(0.62, 0.75, tf(u, v, 6, 12, 4, 110));
    let r = lerp(0.16, 0.50, h) * (0.85 + tone * 0.3), g = r * 0.93, bl = r * 0.82;
    r = lerp(r, 0.24, moss * 0.5); g = lerp(g, 0.28, moss * 0.5); bl = lerp(bl, 0.12, moss * 0.5);
    o[0] = r; o[1] = g; o[2] = bl;
  }), true, 8);
  return { map, normal: tex(normalFromHeight(H, W, Hh, 5), false, 8) };
});
// Poly Haven textures from assets/tex (preferred when available): rock_04 for stone, weathered_planks for boards.
// weathered_planks has ~9 vertical boards; remap it to the 4-boards-in-v / grain-along-u layout used by boardTexP.
let REAL = null;
function initReal(ctx) {
  if (REAL || !ctx || !ctx.tex) return;
  const plank = (n, srgb) => { const t = ctx.tex(n, { repeat: 0.9991, srgb }); t.repeat.set(1, 4 / 9); t.rotation = Math.PI / 2; return t; };
  REAL = {
    rock: { map: ctx.tex('rock_04_diff', { repeat: 1, srgb: true }), normal: ctx.tex('rock_04_nor_gl', { repeat: 1 }), rough: ctx.tex('rock_04_arm', { repeat: 1 }) },
    boards: { map: plank('weathered_planks_diff', true), normal: plank('weathered_planks_nor_gl', false), rough: plank('weathered_planks_arm', false) },
  };
}
const rockTex = () => (REAL ? REAL.rock : rockTexP());
const boardTex = () => (REAL ? REAL.boards : boardTexP());
// painted, worn boat planks (same layout as boardTex)
const paintTex = () => cached('paint', () => tex(pix(256, 512, (u, v, o) => {
  const h = boardH(u, v), wear = tf(u, v, 6, 12, 5, 120), chip = sstep(0.58, 0.62, wear + (vn(u * 60, v * 60, 60, 60, 121) - 0.5) * 0.15);
  const pr = 0.16 + (tf(u, v, 3, 3, 3, 122) - 0.5) * 0.04, pg = 0.33, pb = 0.31;
  const wd = lerp(0.18, 0.46, h);
  const f = sstep(0.0, 0.25, h);
  o[0] = lerp(pr, wd, chip) * f; o[1] = lerp(pg, wd * 0.92, chip) * f; o[2] = lerp(pb, wd * 0.8, chip) * f;
}), true, 8));
// lily pad (top view)
const lilyTex = () => cached('lily', () => {
  const S = 256, c = canvas(S, S), g = c.getContext('2d');
  const gr = g.createRadialGradient(S / 2, S / 2, 4, S / 2, S / 2, S / 2);
  gr.addColorStop(0, '#5c7a2c'); gr.addColorStop(0.7, '#3d5f22'); gr.addColorStop(0.93, '#35531d'); gr.addColorStop(1, '#5b2e1f');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  const r = rng(5); g.lineCap = 'round';
  for (let i = 0; i < 26; i++) { const a = (i / 26) * Math.PI * 2 + r() * 0.05; g.strokeStyle = 'rgba(160,190,90,0.35)'; g.lineWidth = 1.4; g.beginPath(); g.moveTo(S / 2, S / 2); const bend = (r() - 0.5) * 0.15; g.quadraticCurveTo(S / 2 + Math.cos(a + bend) * S * 0.25, S / 2 + Math.sin(a + bend) * S * 0.25, S / 2 + Math.cos(a) * S * 0.49, S / 2 + Math.sin(a) * S * 0.49); g.stroke(); }
  for (let i = 0; i < 40; i++) { g.fillStyle = r() < 0.5 ? 'rgba(90,60,20,0.18)' : 'rgba(150,170,70,0.15)'; g.beginPath(); g.arc(r() * S, r() * S, 2 + r() * 9, 0, 7); g.fill(); }
  return tex(c, true);
});
// fern frond (RGBA, alpha cut-out), rachis along v (v=0 base -> v=1 tip)
const frondTex = () => cached('frond', () => {
  const W = 128, Hh = 512, c = canvas(W, Hh), g = c.getContext('2d'), r = rng(31);
  g.translate(0, Hh); g.scale(1, -1);
  const N = 26;
  for (let i = 0; i < N; i++) {
    const t = (i + 0.6) / N, y = 14 + t * (Hh - 30), len = (W * 0.47) * Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.95)) * (1 - t * 0.35);
    for (const s of [-1, 1]) {
      const shade = 0.75 + r() * 0.3; g.fillStyle = `rgb(${Math.round(70 * shade)},${Math.round(118 * shade)},${Math.round(38 * shade)})`;
      g.beginPath(); g.moveTo(W / 2, y);
      const tipx = W / 2 + s * len, tipy = y + len * 0.32;
      const lobes = 6;
      for (let k = 0; k <= lobes; k++) { const q = k / lobes; const x = lerp(W / 2, tipx, q), yy = lerp(y, tipy, q) + (1 - q) * 6 + (k % 2 ? 2.5 : 0); g.lineTo(x, yy + 5.5 * (1 - q * 0.8)); }
      for (let k = lobes; k >= 0; k--) { const q = k / lobes; const x = lerp(W / 2, tipx, q), yy = lerp(y, tipy, q); g.lineTo(x, yy - 4.5 * (1 - q * 0.8) - (k % 2 ? 2 : 0)); }
      g.closePath(); g.fill();
    }
  }
  g.strokeStyle = '#4f6a26'; g.lineWidth = 3; g.beginPath(); g.moveTo(W / 2, 0); g.lineTo(W / 2, Hh - 8); g.stroke();
  const t = tex(c, true); t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t;
});

/* ------------------------------------------------------------------ lighting for custom shaders */
function lightRig(todName) {
  const U = { uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() }, uAmb: { value: new THREE.Color() } };
  let last = null;
  const set = (tod) => {
    if (!tod || tod === last) return; last = tod;
    U.uSunDir.value.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - tod.elev), THREE.MathUtils.degToRad(tod.az));
    U.uSunCol.value.set(tod.sun).multiplyScalar(tod.sunI * (tod.elev < -2 ? 0.25 : 1));
    U.uAmb.value.set(tod.sky).multiplyScalar(tod.hemiI);
  };
  set(TOD[todName]);
  return { U, set };
}

/* ------------------------------------------------------------------ water surface material */
let mirrorBusy = false;
function waterMaterial(o = {}) {
  const U = {
    uTime: { value: 0 }, uNorm: { value: waterNormalTex() }, uFoamT: { value: foamTex() },
    uScale: { value: o.scale ?? 0.25 }, uNStr: { value: o.normal ?? 0.25 }, uFlowStr: { value: o.flowNormal ?? 0.6 },
    uShallow: { value: col(o.shallow ?? '#4a4a2a') }, uDeep: { value: col(o.deep ?? '#0c1610') }, uMurk: { value: o.murk ?? 2.2 }, uOpacity: { value: o.opacity ?? 0.96 },
    uEdge: { value: o.edge ?? 0.06 }, uMirror: { value: null }, uMirrorM: { value: new THREE.Matrix4() }, uUseMirror: { value: 0 }, uDistort: { value: o.distort ?? 0.05 },
    uForest: { value: col(o.forest ?? '#18231a') }, uTreeLine: { value: o.treeLine ?? 0.22 }, uSkyK: { value: o.skyK ?? 1.4 },
    uGlitter: { value: o.glitter ?? 0 }, uGlitLobe: { value: o.glitLobe ?? 18 }, uImpact: { value: new THREE.Vector4(0, 0, 0, 1) }, uFoamCol: { value: col(o.foamCol ?? '#d8dcd6') },
  };
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: o.rough ?? 0.05, metalness: 0, transparent: true, depthWrite: true });
  m.defines = {};
  if (o.flow) m.defines.FLOW = '';
  if (o.drops) m.defines.DROPS = '';
  if (o.impact) m.defines.IMPACT = '';
  if (o.glitter) m.defines.GLITTER = '';
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aDepth; attribute vec2 aFlow; attribute float aFoam;
varying float vDepth; varying vec2 vFlow; varying float vFoam; varying vec3 vLPos; varying vec4 vMirror; varying vec3 vTX; varying vec3 vTZ;
uniform mat4 uMirrorM;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
vDepth = aDepth; vFlow = aFlow; vFoam = aFoam; vLPos = transformed;
vMirror = uMirrorM * (modelMatrix * vec4(transformed, 1.0));
vTX = normalize((modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz); vTZ = normalize((modelViewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vDepth; varying vec2 vFlow; varying float vFoam; varying vec3 vLPos; varying vec4 vMirror; varying vec3 vTX; varying vec3 vTZ;
uniform float uTime, uScale, uNStr, uFlowStr, uMurk, uOpacity, uEdge, uUseMirror, uDistort, uTreeLine, uSkyK, uGlitter, uGlitLobe;
uniform sampler2D uNorm, uFoamT, uMirror; uniform vec3 uShallow, uDeep, uForest, uFoamCol; uniform vec4 uImpact;
float wHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec2 wHash2(vec2 p) { return vec2(wHash(p), wHash(p + 17.31)); }`)
      .replace('#include <color_fragment>', `
vec2 P = vLPos.xz;
float dep = max(vDepth, 0.0);
float wBody = 1.0 - exp(-dep * uMurk);
vec2 wN = vec2(0.0);
float wFoam = 0.0;
{
  vec2 t2 = vec2(uTime);
  vec2 a1 = texture2D(uNorm, P * uScale + t2 * vec2(0.021, 0.013)).xy * 2.0 - 1.0;
  vec2 a2 = texture2D(uNorm, P * uScale * 2.37 + t2 * vec2(-0.017, 0.026)).xy * 2.0 - 1.0;
  wN = (a1 + a2 * 0.6) * uNStr;
  #ifdef FLOW
    float ph0 = fract(uTime * 0.45), ph1 = fract(uTime * 0.45 + 0.5);
    float fw = abs(1.0 - 2.0 * ph0);
    vec2 fl = vFlow * 2.2;
    vec2 uA = P * uScale * 1.6 - fl * ph0 * uScale * 1.6, uB = P * uScale * 1.6 - fl * ph1 * uScale * 1.6 + 0.43;
    vec2 nA = texture2D(uNorm, uA).xy * 2.0 - 1.0, nB = texture2D(uNorm, uB).xy * 2.0 - 1.0;
    float spd = clamp(length(vFlow), 0.0, 2.0);
    wN += mix(nA, nB, fw) * uFlowStr * (0.25 + spd);
    vec2 fA = texture2D(uFoamT, uA * 0.8).rg, fB = texture2D(uFoamT, uB * 0.8).rg;
    vec2 fT = mix(fA, fB, fw);
    float fo = clamp(vFoam, 0.0, 1.0);
    wFoam = clamp((fT.r + fT.g * 0.35 - (1.0 - fo) * 1.05) * 2.6, 0.0, 1.0) * sqrt(fo);
  #endif
  #ifdef IMPACT
    vec2 dI = P - uImpact.xy; float dl = length(dI) + 1e-3;
    float rp = sin(dl * 6.0 - uTime * 8.0) * exp(-dl * 0.45) + 0.6 * sin(dl * 11.0 - uTime * 13.0 + 1.7) * exp(-dl * 0.7);
    wN += (dI / dl) * rp * uImpact.z;
    wFoam = max(wFoam, clamp(1.0 - dl / uImpact.w, 0.0, 1.0) * 0.9);
  #endif
  #ifdef DROPS
    for (int i = 0; i < 3; i++) {
      vec2 cell = floor(P / 3.2 + float(i) * 0.37);
      vec2 h = wHash2(cell + float(i) * 7.0);
      float tt = fract(uTime * 0.07 + h.x);
      vec2 c = (cell + 0.2 + 0.6 * h) * 3.2 - float(i) * 0.37 * 3.2;
      vec2 dd = P - c; float d = length(dd) + 1e-3;
      float ring = sin((d - tt * 1.2) * 30.0) * exp(-((d - tt * 1.2) * 6.0) * ((d - tt * 1.2) * 6.0)) * (1.0 - tt) * (1.0 - tt) * step(0.8, h.y);
      wN += dd / d * ring * 0.22;
    }
  #endif
}
diffuseColor.rgb = mix(uShallow, uDeep, wBody);
diffuseColor.rgb = mix(diffuseColor.rgb, uFoamCol, wFoam);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.55, wFoam);`)
      .replace('#include <normal_fragment_maps>', `
normal = normalize(normal + vTX * wN.x + vTZ * wN.y);`)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
{
  vec3 rW = inverseTransformDirection(reflect(-geometryViewDir, normal), viewMatrix);
  if (uUseMirror > 0.5) {
    vec2 muv = vMirror.xy / vMirror.w + wN * uDistort;
    radiance = texture2D(uMirror, muv).rgb;
  } else {
    float az = atan(rW.z, rW.x);
    float tl = uTreeLine * (0.7 + 0.35 * sin(az * 7.0 + 1.3) + 0.2 * sin(az * 19.0));
    radiance = mix(uForest, radiance * uSkyK, smoothstep(tl - 0.05, tl + 0.12, rW.y));
  }
}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
#if defined(GLITTER) && NUM_DIR_LIGHTS > 0
{
  vec3 Ld = directionalLights[0].direction;
  vec3 Rv = reflect(-geometryViewDir, normal);
  float lobe = pow(max(dot(Rv, Ld), 0.0), uGlitLobe);
  vec2 gp = P * 9.0; vec2 gc = floor(gp); vec2 gh = wHash2(gc);
  float tw = 0.5 + 0.5 * sin(uTime * (3.0 + gh.x * 6.0) + gh.y * 6.28);
  float dotS = smoothstep(0.32, 0.0, length(fract(gp) - 0.25 - 0.5 * gh));
  float g = step(0.86, gh.x) * dotS * tw * tw * tw;
  reflectedLight.directSpecular += directionalLights[0].color * lobe * g * uGlitter * (1.0 - wFoam);
}
#endif`)
      .replace('#include <opaque_fragment>', `
vec3 specL = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
vec3 diffL = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
float NdV = clamp(dot(normal, geometryViewDir), 0.0, 1.0);
float Fr = 0.02 + 0.98 * pow(clamp(1.0 - NdV, 0.0, 1.0), 5.0);
float edgeA = smoothstep(0.0, uEdge, vDepth);
float aBody = clamp(wBody * uOpacity + wFoam, 0.0, 1.0);
float aOut = (1.0 - (1.0 - Fr) * (1.0 - aBody)) * edgeA;
vec3 rgbP = (specL + diffL * aBody * (1.0 - Fr)) * edgeA;
gl_FragColor = vec4(rgbP / max(aOut, 1e-4), aOut);`);
  };
  m.customProgramCacheKey = () => 'water3:' + Object.keys(m.defines).join(',');
  m.userData.U = U;
  return m;
}

// planar reflection for a flat water mesh (horizontal, at local y = level)
function attachMirror(mesh, mat, level, scale = 0.5, perf = null) {
  const U = mat.userData.U;
  const rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });
  rt.texture.generateMipmaps = false;
  const cam = new THREE.PerspectiveCamera(), size = new THREE.Vector2();
  const nrm = new THREE.Vector3(), mp = new THREE.Vector3(), cp = new THREE.Vector3(), rot = new THREE.Matrix4(), look = new THREE.Vector3(), view = new THREE.Vector3(), target = new THREE.Vector3();
  const plane = new THREE.Plane(), clip = new THREE.Vector4(), q = new THREE.Vector4(), tm = U.uMirrorM.value;
  U.uMirror.value = rt.texture;
  // the mirror is a second render of the whole scene: at rest it is refreshed only when the camera has moved a bit or every 250 ms
  const lastPos = new THREE.Vector3(1e9, 0, 0), lastDir = new THREE.Vector3(), dir = new THREE.Vector3(); let lastT = 0;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    if (mirrorBusy) return;
    if (perf && !perf.mirror) { U.uUseMirror.value = 0; return; }
    const now = performance.now();
    camera.getWorldDirection(dir);
    if (perf && perf.still && U.uUseMirror.value === 1 && now - lastT < 250 && lastPos.distanceToSquared(camera.position) < 0.0004 && lastDir.dot(dir) > 0.99995) return;
    lastT = now; lastPos.copy(camera.position); lastDir.copy(dir);
    const sc = perf ? perf.mirrorScale : scale;
    renderer.getDrawingBufferSize(size);
    const w = Math.max(64, Math.round(size.x * sc)), h = Math.max(64, Math.round(size.y * sc));
    if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
    mp.set(0, level, 0).applyMatrix4(mesh.matrixWorld);
    rot.extractRotation(mesh.matrixWorld); nrm.set(0, 1, 0).applyMatrix4(rot).normalize();
    cp.setFromMatrixPosition(camera.matrixWorld);
    view.subVectors(mp, cp);
    if (view.dot(nrm) > 0) { U.uUseMirror.value = 0; return; }
    view.reflect(nrm).negate().add(mp);
    rot.extractRotation(camera.matrixWorld);
    look.set(0, 0, -1).applyMatrix4(rot).add(cp);
    target.subVectors(mp, look).reflect(nrm).negate().add(mp);
    cam.position.copy(view); cam.up.set(0, 1, 0).applyMatrix4(rot).reflect(nrm); cam.lookAt(target);
    cam.far = camera.far; cam.near = camera.near; cam.layers.mask = camera.layers.mask;
    cam.updateMatrixWorld(); cam.projectionMatrix.copy(camera.projectionMatrix);
    tm.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1); tm.multiply(cam.projectionMatrix); tm.multiply(cam.matrixWorldInverse);
    plane.setFromNormalAndCoplanarPoint(nrm, mp); plane.applyMatrix4(cam.matrixWorldInverse);
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const pm = cam.projectionMatrix.elements;
    q.x = (Math.sign(clip.x) + pm[8]) / pm[0]; q.y = (Math.sign(clip.y) + pm[9]) / pm[5]; q.z = -1; q.w = (1 + pm[10]) / pm[14];
    clip.multiplyScalar(2 / clip.dot(q));
    pm[2] = clip.x; pm[6] = clip.y; pm[10] = clip.z + 1 - 0.003; pm[14] = clip.w;
    const info = renderer.info.render, c0 = info.calls, t0 = info.triangles, p0 = info.points, l0 = info.lines;
    const prevRT = renderer.getRenderTarget(), prevXR = renderer.xr.enabled, prevSh = renderer.shadowMap.autoUpdate;
    mirrorBusy = true; mesh.visible = false; renderer.xr.enabled = false; renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(rt); renderer.state.buffers.depth.setMask(true);
    if (renderer.autoClear === false) renderer.clear();
    renderer.render(scene, cam);
    mesh.visible = true; mirrorBusy = false; renderer.xr.enabled = prevXR; renderer.shadowMap.autoUpdate = prevSh;
    renderer.setRenderTarget(prevRT);
    if (camera.viewport !== undefined) renderer.state.viewport(camera.viewport);
    info.calls += c0; info.triangles += t0; info.points += p0; info.lines += l0;
    U.uUseMirror.value = 1;
  };
  return rt;
}

// flat water grid with depth/flow/foam attributes; keeps only cells that touch water
function waterGrid({ x0, x1, z0, z1, step, level, terrain, flow, foam, y }) {
  const nx = Math.ceil((x1 - x0) / step), nz = Math.ceil((z1 - z0) / step);
  const pos = [], dep = [], fl = [], fo = [], idx = [];
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = x0 + (i / nx) * (x1 - x0), z = z0 + (j / nz) * (z1 - z0);
    const yy = y ? y(x, z) : level;
    pos.push(x, yy, z); dep.push(yy - terrain(x, z));
    const f = flow ? flow(x, z) : [0, 0]; fl.push(f[0], f[1]); fo.push(foam ? foam(x, z) : 0);
  }
  const W = nx + 1;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * W + i, b = a + 1, c = a + W, d = c + 1;
    if (Math.max(dep[a], dep[b], dep[c], dep[d]) > -0.02) idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('aDepth', new THREE.Float32BufferAttribute(dep, 1));
  g.setAttribute('aFlow', new THREE.Float32BufferAttribute(fl, 2));
  g.setAttribute('aFoam', new THREE.Float32BufferAttribute(fo, 1));
  g.setIndex(idx); return compact(g);
}
// drop unused vertices of an indexed geometry
function compact(g) {
  const idx = g.index.array, map = new Int32Array(g.attributes.position.count).fill(-1); let n = 0;
  for (let i = 0; i < idx.length; i++) if (map[idx[i]] < 0) map[idx[i]] = n++;
  const out = new THREE.BufferGeometry();
  for (const k in g.attributes) {
    const a = g.attributes[k], s = a.itemSize, arr = new Float32Array(n * s);
    for (let v = 0; v < map.length; v++) if (map[v] >= 0) for (let c = 0; c < s; c++) arr[map[v] * s + c] = a.array[v * s + c];
    out.setAttribute(k, new THREE.BufferAttribute(arr, s));
  }
  const ni = new Uint32Array(idx.length); for (let i = 0; i < idx.length; i++) ni[i] = map[idx[i]];
  out.setIndex(new THREE.BufferAttribute(ni, 1)); return out;
}

// under-water bed (opaque) + wet shore band (transparent decal) following the terrain
function shoreMeshes({ x0, x1, z0, z1, step, level, terrain, wetTop = 0.45, lift = 0.05, tint = '#ffffff', bandTint = '#6a5a48', maxDepth = 99 }) {
  const nx = Math.ceil((x1 - x0) / step), nz = Math.ceil((z1 - z0) / step), W = nx + 1;
  const pos = [], uv = [], dep = [], colA = [], colB = [], bi = [], wi = [];
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = x0 + (i / nx) * (x1 - x0), z = z0 + (j / nz) * (z1 - z0), t = terrain(x, z), d = level - t;
    pos.push(x, t + (d > 0 ? Math.min(lift + 0.1, 0.03 + d * 0.5) : lift), z); uv.push(x * 0.45, z * 0.45); dep.push(d);
    const nn = 0.6 + 0.4 * n2(x * 0.7, z * 0.7, 3);
    colA.push(1, 1, 1, clamp(Math.pow(sstep(-wetTop * nn, -0.02, d), 1.6) * 0.62));
    colB.push(1, 1, 1, sstep(0.0, 0.12, d));
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * W + i, b = a + 1, c = a + W, d = c + 1, mx = Math.max(dep[a], dep[b], dep[c], dep[d]), mn = Math.min(dep[a], dep[b], dep[c], dep[d]);
    if (mx > 0.0 && mn < maxDepth) bi.push(a, c, b, b, c, d);
    if (mx > -wetTop - 0.05 && mn < 0.12) wi.push(a, c, b, b, c, d);
  }
  const mk = (ix, cols) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); if (cols) g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 4)); g.setIndex(ix); const c = compact(g); c.computeVertexNormals(); return c; };
  const mud = mudTex();
  const bedMat = new THREE.MeshStandardMaterial({ map: mud.map, normalMap: mud.normal, color: col(tint), roughness: 0.85, vertexColors: true, transparent: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const bandMat = new THREE.MeshStandardMaterial({ map: mud.map, normalMap: mud.normal, normalScale: new THREE.Vector2(0.6, 0.6), color: col(bandTint), roughness: 0.78, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  const bed = new THREE.Mesh(mk(bi, colB), bedMat); bed.receiveShadow = true; bed.renderOrder = 1;
  const band = new THREE.Mesh(mk(wi, colA), bandMat); band.receiveShadow = true; band.renderOrder = 3;
  return { bed, band };
}

/* ------------------------------------------------------------------ shapes */
// irregular blob: returns normalised radial distance (1 = outline)
function blob(cx, cz, rx, rz, rot, seed) {
  const c = Math.cos(rot), s = Math.sin(rot);
  return (x, z) => {
    const dx = x - cx, dz = z - cz, u = (dx * c + dz * s) / rx, v = (-dx * s + dz * c) / rz;
    const a = Math.atan2(v, u);
    const wob = 1 + 0.11 * Math.sin(2 * a + seed) + 0.07 * Math.sin(3 * a + seed * 2.3) + 0.045 * Math.sin(5 * a + seed * 1.7) + 0.02 * Math.sin(9 * a + seed);
    return Math.hypot(u, v) / wob;
  };
}

/* ------------------------------------------------------------------ vegetation & props geometry */
// a clump of reed / cattail leaves (+ optional cattail spikes), vertex coloured, base at origin
function reedClump(r, { leaves = 12, h = 1.5, spikes = 2, dry = 0.2 } = {}) {
  const pos = [], colr = [], idx = [];
  const cBase = col('#8a8f5a'), cMid = col('#4f6a2c'), cTip = col('#a59a5c'), cDry = col('#9a8456'), tmp = new THREE.Color();
  const addRibbon = (pts, widths, colorAt) => {
    const base = pos.length / 3;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k], nxt = pts[Math.min(k + 1, pts.length - 1)], prv = pts[Math.max(k - 1, 0)];
      const tx = nxt[0] - prv[0], tz = nxt[2] - prv[2];
      let sx = -tz, sz = tx; const sl = Math.hypot(sx, sz) || 1; sx /= sl; sz /= sl;
      if (Math.hypot(tx, tz) < 1e-4) { sx = p[3]; sz = p[4]; }
      const w = widths[k];
      pos.push(p[0] - sx * w, p[1], p[2] - sz * w, p[0] + sx * w, p[1], p[2] + sz * w);
      const c = colorAt(k / (pts.length - 1)); colr.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    for (let k = 0; k < pts.length - 1; k++) { const a = base + k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  };
  for (let i = 0; i < leaves; i++) {
    const ang = r() * Math.PI * 2, lean = 0.15 + r() * 0.5, hh = h * (0.55 + r() * 0.5), w0 = 0.014 + r() * 0.012;
    const ox = Math.cos(ang) * r() * 0.12, oz = Math.sin(ang) * r() * 0.12, dx = Math.cos(ang), dz = Math.sin(ang), isDry = r() < dry;
    const pts = [], ws = [], N = 6;
    for (let k = 0; k <= N; k++) { const t = k / N; pts.push([ox + dx * lean * hh * t * t * 0.8, hh * t * (1 - 0.18 * lean * t * t), oz + dz * lean * hh * t * t * 0.8, -dz, dx]); ws.push(w0 * (1 - Math.pow(t, 1.4) * 0.92)); }
    addRibbon(pts, ws, (t) => { tmp.copy(cBase).lerp(cMid, sstep(0, 0.35, t)).lerp(isDry ? cDry : cTip, sstep(0.55, 1, t) * (isDry ? 1 : 0.6)); if (isDry) tmp.lerp(cDry, 0.5); return tmp; });
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3)); g.setIndex(idx); g.computeVertexNormals();
  const parts = [g];
  for (let s = 0; s < spikes; s++) {
    const hh = h * (0.85 + r() * 0.35), ox = (r() - 0.5) * 0.16, oz = (r() - 0.5) * 0.16, lx = (r() - 0.5) * 0.08, lz = (r() - 0.5) * 0.08;
    const stem = new THREE.CylinderGeometry(0.004, 0.006, hh, 4, 1, true); stem.translate(0, hh / 2, 0);
    const head = new THREE.CapsuleGeometry(0.019, 0.15 + r() * 0.06, 2, 7); head.translate(0, hh - 0.16, 0);
    const tip = new THREE.CylinderGeometry(0.0015, 0.003, 0.12, 3, 1, true); tip.translate(0, hh + 0.02, 0);
    for (const [geo, hex] of [[stem, '#6c7a3a'], [head, '#4a2e1a'], [tip, '#8a7a50']]) {
      const p = geo.attributes.position; for (let v = 0; v < p.count; v++) { const yy = p.getY(v); p.setX(v, p.getX(v) + ox + lx * yy); p.setZ(v, p.getZ(v) + oz + lz * yy); }
      const c = col(hex), arr = []; for (let v = 0; v < p.count; v++) arr.push(c.r, c.g, c.b); geo.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3)); geo.deleteAttribute('uv'); geo.computeVertexNormals();
      parts.push(geo.index ? geo : geo);
    }
  }
  return mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)).map((p) => { p.deleteAttribute('uv'); return p; }), false);
}
// grass tuft
function grassTuft(r, { blades = 14, h = 0.4, colA = '#5f7a30', colB = '#9a9a55' } = {}) {
  const pos = [], colr = [], idx = [], c0 = col('#3a4a20'), cA = col(colA), cB = col(colB), tmp = new THREE.Color();
  for (let i = 0; i < blades; i++) {
    const ang = r() * Math.PI * 2, lean = 0.2 + r() * 0.6, hh = h * (0.5 + r() * 0.6), w0 = 0.008 + r() * 0.006, ox = Math.cos(ang) * r() * 0.08, oz = Math.sin(ang) * r() * 0.08;
    const dx = Math.cos(ang), dz = Math.sin(ang), base = pos.length / 3, tipC = r() < 0.3 ? cB : cA;
    for (let k = 0; k <= 3; k++) { const t = k / 3, w = w0 * (1 - t * 0.9); const x = ox + dx * lean * hh * t * t, y = hh * t * (1 - 0.25 * lean * t), z = oz + dz * lean * hh * t * t; pos.push(x + dz * w, y, z - dx * w, x - dz * w, y, z + dx * w); tmp.copy(c0).lerp(tipC, sstep(0, 0.6, t)); colr.push(tmp.r, tmp.g, tmp.b, tmp.r, tmp.g, tmp.b); }
    for (let k = 0; k < 3; k++) { const a = base + k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
// fern plant: arching fronds using the frond alpha texture
function fernPlant(r, { fronds = 9, len = 0.8 } = {}) {
  const parts = [];
  for (let i = 0; i < fronds; i++) {
    const L = len * (0.65 + r() * 0.45), N = 7, W = L * 0.32, ang = (i / fronds) * Math.PI * 2 + r() * 0.5, rise = 0.9 + r() * 0.5;
    const pos = [], uv = [], idx = [];
    for (let k = 0; k <= N; k++) {
      const t = k / N; const a = rise * (1 - t) - 0.9 * t * t; // arching: up then drooping
      const d = L * t, x = Math.cos(a) * 0 + d * 0.92, y = Math.sin(rise) * d * (1 - t * 0.85) * 0.9 - t * t * L * 0.25;
      const twist = t * 0.4;
      pos.push(x, y + W * 0.5 * Math.sin(twist) * 0.3, -W * 0.5, x, y - W * 0.5 * Math.sin(twist) * 0.3, W * 0.5);
      uv.push(0, t, 1, t);
    }
    for (let k = 0; k < N; k++) { const a = k * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    g.rotateZ(0); g.rotateY(ang); g.computeVertexNormals();
    // bias normals upward for soft foliage lighting
    const nrm = g.attributes.normal; for (let v = 0; v < nrm.count; v++) { const ny = Math.abs(nrm.getY(v)) * 0.5 + 0.5; nrm.setXYZ(v, nrm.getX(v) * 0.5, ny, nrm.getZ(v) * 0.5); }
    parts.push(g);
  }
  return mergeGeometries(parts);
}
function fernMaterial() {
  return new THREE.MeshStandardMaterial({ map: frondTex(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.75, color: col('#c8d8b0') });
}
// wind sway for instanced foliage (height-weighted)
function swayMaterial(mat, U, amp = 0.05) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = U.uTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
{ float ph = 0.0;
  #ifdef USE_INSTANCING
  ph = instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 0.43;
  #endif
  float k = transformed.y * transformed.y * ${amp.toFixed(3)};
  transformed.x += (sin(uTime * 1.3 + ph) + 0.4 * sin(uTime * 2.9 + ph * 1.7)) * k;
  transformed.z += (cos(uTime * 1.1 + ph * 1.3)) * k * 0.6; }`);
  };
  mat.customProgramCacheKey = () => 'sway' + amp;
  return mat;
}
// lily pad: notched disc
function lilyPadGeo() {
  const pos = [0, 0.004, 0], uv = [0.5, 0.5], idx = [], segs = 26, rings = 3, notch = 0.16;
  for (let k = 1; k <= rings; k++) for (let s = 0; s <= segs; s++) {
    const a = notch + (s / segs) * (Math.PI * 2 - 2 * notch), rr = k / rings;
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr, y = (k === rings ? 0.03 : 0.0) + 0.012 * Math.sin(a * 5) * rr;
    pos.push(x, y, z); uv.push(0.5 + x * 0.5, 0.5 + z * 0.5);
  }
  const S = segs + 1;
  for (let s = 0; s < segs; s++) idx.push(0, 1 + s + 1, 1 + s);
  for (let k = 0; k < rings - 1; k++) for (let s = 0; s < segs; s++) { const a = 1 + k * S + s, b = a + 1, c = a + S, d = c + 1; idx.push(a, b, c, b, d, c); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
// white water lily (Nymphaea alba); open in [0..1] (0 = bud)
function lilyFlower(r, open = 1) {
  const parts = [];
  const petal = (len, wid, elev, az, cA, cB, cup = 0.35) => {
    const NL = 5, NW = 4, pos = [], colr = [], idx = [], A = col(cA), B = col(cB), tmp = new THREE.Color();
    for (let i = 0; i <= NL; i++) for (let j = 0; j <= NW; j++) {
      const s = i / NL, w = (j / NW) * 2 - 1, width = wid * Math.pow(Math.sin(Math.PI * Math.min(0.97, 0.12 + s * 0.88)), 0.7) * (1 - 0.25 * s);
      const x = w * width, y = s * len, z = -cup * width * (1 - w * w) * 0.6 + s * s * len * 0.12;
      pos.push(x, y, z); tmp.copy(A).lerp(B, s * 0.9 + Math.abs(w) * 0.1); colr.push(tmp.r, tmp.g, tmp.b);
    }
    for (let i = 0; i < NL; i++) for (let j = 0; j < NW; j++) { const a = i * (NW + 1) + j, b = a + 1, c = a + NW + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3)); g.setIndex(idx);
    g.rotateX(-(Math.PI / 2 - elev)); g.translate(0, 0, 0); g.rotateY(az); g.computeVertexNormals(); return g;
  };
  const e = (a, b) => lerp(b, a, open);
  for (let i = 0; i < 4; i++) parts.push(petal(0.075, 0.03, e(0.12, 1.25), (i / 4) * 6.283 + 0.3, '#4e6a2c', '#6c8a3a', 0.25));
  const whorls = [[9, 0.072, e(0.28, 1.32), 0.026], [8, 0.064, e(0.62, 1.38), 0.023], [7, 0.05, e(0.98, 1.45), 0.019]];
  whorls.forEach(([n, len, el, wd], k) => { for (let i = 0; i < n; i++) parts.push(petal(len * (0.9 + r() * 0.2), wd, el + (r() - 0.5) * 0.12, (i / n) * 6.283 + k * 0.35 + r() * 0.1, k === 0 && open < 0.5 ? '#c9b8a8' : '#f2efe6', '#fffdf6', 0.45)); });
  if (open > 0.3) {
    const st = new THREE.CylinderGeometry(0.022, 0.016, 0.022, 10, 1); st.translate(0, 0.012, 0); const c = col('#e0b030'), arr = []; for (let v = 0; v < st.attributes.position.count; v++) arr.push(c.r, c.g, c.b); st.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3)); st.deleteAttribute('uv');
    parts.push(st.toNonIndexed());
    for (let i = 0; i < 16; i++) parts.push(petal(0.02, 0.003, 1.2 + r() * 0.2, (i / 16) * 6.283, '#e8b828', '#f5d040', 0).translate(Math.cos(i / 16 * 6.283) * 0.012, 0.01, Math.sin(i / 16 * 6.283) * 0.012));
  }
  return mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
}
// tapered, slightly bent log with bark (u around, v along); moss on top via vertex colours
function logGeo(path, r0, r1, seed, { seg = 14, rings = 30, moss = 0.6, wetBelow = null } = {}) {
  const curve = new THREE.CatmullRomCurve3(path), frames = curve.computeFrenetFrames(rings, false);
  const pos = [], uv = [], colr = [], idx = [], L = curve.getLength(), tmp = new THREE.Vector3(), bark = col('#b0a69c'), mossC = col('#7f9c40'), wet = col('#4a4038'), c = new THREE.Color();
  for (let i = 0; i <= rings; i++) {
    const t = i / rings, p = curve.getPointAt(t), N = frames.normals[i], B = frames.binormals[i];
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2, rr = lerp(r0, r1, t) * (1 + 0.08 * n2(t * 9, j * 0.6, seed) + 0.04 * Math.sin(a * 3 + t * 5));
      tmp.copy(N).multiplyScalar(Math.cos(a) * rr).addScaledVector(B, Math.sin(a) * rr);
      const x = p.x + tmp.x, y = p.y + tmp.y, z = p.z + tmp.z; pos.push(x, y, z); uv.push(j / seg * 2, t * L * 0.9);
      const up = tmp.y / rr, m = sstep(0.25, 0.75, up + 0.3 * n2(t * 14, j * 0.8, seed + 3)) * moss;
      c.copy(bark).lerp(mossC, m); if (wetBelow !== null && y < wetBelow + 0.06) c.lerp(wet, sstep(wetBelow + 0.06, wetBelow - 0.05, y) * 0.8); colr.push(c.r, c.g, c.b);
    }
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < seg; j++) { const a = i * (seg + 1) + j, b = a + 1, cc = a + seg + 1, d = cc + 1; idx.push(a, b, cc, b, d, cc); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
function barkMaterial(tint = '#ffffff') { const b = barkTex(); return new THREE.MeshStandardMaterial({ map: b.map, normalMap: b.normal, normalScale: new THREE.Vector2(1.2, 1.2), vertexColors: true, roughness: 0.92, color: col(tint) }); }
// pebble / stone: deformed icosphere
function stoneGeo(seed, detail = 1, flat = 0.6, rough = 0.18) {
  const g = new THREE.IcosahedronGeometry(1, detail); const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const k = 1 + rough * n2(v.x * 1.3 + seed, v.y * 1.3, v.z * 1.3 + seed) + rough * 0.5 * n2(v.x * 3, v.y * 3 + seed, v.z * 3); v.multiplyScalar(k); v.y *= flat; if (v.y < -0.2 * flat) v.y = -0.2 * flat + (v.y + 0.2 * flat) * 0.4; p.setXYZ(i, v.x, v.y, v.z); }
  g.deleteAttribute('normal'); const m = mergeVerts(g); m.computeVertexNormals(); return m;
}
function mergeVerts(g) { const ng = g.index ? g : g; const out = new THREE.BufferGeometry(); out.setAttribute('position', ng.attributes.position); if (ng.attributes.uv) out.setAttribute('uv', ng.attributes.uv); if (ng.index) out.setIndex(ng.index); return out; }
function stoneMaterial(tint = '#ffffff', repeat = 0.5) { const t = rockTex(); return new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normal, color: col(tint), roughness: 0.82 }); }

// world-space triplanar-ish UVs for blobs (so pebbles show rock grain at a sane scale)
function boxUV(g, s = 0.5) { const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i)); let u, v; if (ay >= ax && ay >= az) { u = p.getX(i); v = p.getZ(i); } else if (ax >= az) { u = p.getZ(i); v = p.getY(i); } else { u = p.getX(i); v = p.getY(i); } uv[i * 2] = u * s; uv[i * 2 + 1] = v * s; } g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); return g; }

function instanced(geo, mat, list, { cast = true, receive = true } = {}) {
  const m = new THREE.InstancedMesh(geo, mat, list.length), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), S = new THREE.Vector3(), P = new THREE.Vector3();
  list.forEach((it, i) => { E.set(it.rx || 0, it.ry || 0, it.rz || 0); Q.setFromEuler(E); const s = it.s ?? 1; S.set(it.sx ?? s, it.sy ?? s, it.sz ?? s); P.set(it.x, it.y, it.z); M.compose(P, Q, S); m.setMatrixAt(i, M); if (it.c) m.setColorAt(i, it.c); });
  m.castShadow = cast; m.receiveShadow = receive; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
  m.computeBoundingSphere(); return m;
}

/* ------------------------------------------------------------------ particles (instanced billboards) */
// mode: SPRAY (white water at a fall base), MIST (rising spray cloud), HAZE (low morning mist over still water)
function particles({ count, mode, light, origin = [0, 0, 0], area = [1, 1], floor = -10, size = 1, opacity = 1, life = 4, wind = [0.2, 0], tint = '#ffffff', dir = [0, 1] }) {
  const base = new THREE.PlaneGeometry(1, 1), g = new THREE.InstancedBufferGeometry();
  g.index = base.index; g.setAttribute('position', base.attributes.position); g.setAttribute('uv', base.attributes.uv);
  const r = rng(count * 13 + mode.length), seeds = new Float32Array(count * 4); for (let i = 0; i < seeds.length; i++) seeds[i] = r();
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4)); g.instanceCount = count;
  const U = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
    uTime: { value: 0 }, uTex: { value: puffTex() }, uOrigin: { value: new THREE.Vector3().fromArray(origin) }, uArea: { value: new THREE.Vector2().fromArray(area) },
    uFloor: { value: floor }, uSize: { value: size }, uOpacity: { value: opacity }, uLife: { value: life }, uWind: { value: new THREE.Vector2().fromArray(wind) }, uTint: { value: col(tint) }, uDir: { value: new THREE.Vector2().fromArray(dir) },
  }]);
  U.uSunDir = light.U.uSunDir; U.uSunCol = light.U.uSunCol; U.uAmb = light.U.uAmb;
  const mat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, fog: true, defines: { [mode]: '' },
    vertexShader: /* glsl */`
      attribute vec4 aSeed; uniform float uTime, uSize, uLife, uFloor; uniform vec3 uOrigin; uniform vec2 uArea, uWind, uDir;
      varying vec2 vUv; varying float vA; varying vec3 vW; varying float vY;
      #include <fog_pars_vertex>
      void main() {
        vUv = uv; float L = uLife * (0.7 + 0.6 * aSeed.y); float age = fract(uTime / L + aSeed.x); float tt = age * L;
        vec3 p = uOrigin; float sz = uSize; float a = 1.0;
        #ifdef SPRAY
          float ang = aSeed.z * 6.2832; vec2 hd = vec2(cos(ang), sin(ang));
          p += vec3((aSeed.w - 0.5) * uArea.x, 0.0, (fract(aSeed.w * 7.31) - 0.5) * uArea.y);
          vec3 v0 = vec3(hd.x * (0.4 + 1.6 * aSeed.y), 2.0 + 3.0 * fract(aSeed.z * 5.7), hd.y * (0.4 + 1.6 * aSeed.y));
          v0.xz += uDir * 1.2;
          p += v0 * tt + vec3(0.0, -4.9, 0.0) * tt * tt; p.y = max(p.y, uFloor);
          sz *= 0.35 + age * 1.1; a = sin(3.1416 * age) * (1.0 - age * 0.5);
        #endif
        #ifdef MIST
          p += vec3((aSeed.w - 0.5) * uArea.x, 0.0, (fract(aSeed.w * 7.31) - 0.5) * uArea.y);
          p.xz += uDir * tt * 0.9 * (0.5 + aSeed.z);
          p += vec3(uWind.x, 0.0, uWind.y) * tt + vec3(0.0, (0.35 + 0.6 * aSeed.z) * tt, 0.0);
          p.x += sin(tt * 0.7 + aSeed.y * 6.0) * 0.4;
          sz *= 0.6 + age * 2.2; a = smoothstep(0.0, 0.15, age) * (1.0 - smoothstep(0.45, 1.0, age));
        #endif
        #ifdef HAZE
          vec2 q = vec2(fract(aSeed.w + uTime * uWind.x * 0.004 * (0.6 + aSeed.z)), fract(aSeed.z * 3.7 + uTime * uWind.y * 0.004)) - 0.5;
          p += vec3(q.x * uArea.x, 0.12 + aSeed.y * 0.5, q.y * uArea.y);
          a = smoothstep(0.5, 0.3, abs(q.x)) * smoothstep(0.5, 0.3, abs(q.y)) * (0.6 + 0.4 * sin(uTime * 0.2 + aSeed.x * 6.28));
          sz *= 0.7 + aSeed.z * 0.6;
        #endif
        vec4 wp = modelMatrix * vec4(p, 1.0); vW = wp.xyz; vY = p.y; vA = a;
        vec4 mvPosition = viewMatrix * wp;
        vec2 corner = position.xy;
        #ifdef HAZE
          corner.y *= 0.32;
        #endif
        float rot = aSeed.x * 6.28 + uTime * 0.1 * (aSeed.y - 0.5);
        corner = mat2(cos(rot), -sin(rot), sin(rot), cos(rot)) * corner;
        #ifdef HAZE
          corner = position.xy * vec2(1.0, 0.32);
        #endif
        mvPosition.xy += corner * sz;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uTex; uniform vec3 uSunDir, uSunCol, uAmb, uTint; uniform float uOpacity, uFloor;
      varying vec2 vUv; varying float vA; varying vec3 vW; varying float vY;
      #include <fog_pars_fragment>
      void main() {
        float t = texture2D(uTex, vUv).a;
        vec3 V = normalize(vW - cameraPosition);
        float fwd = pow(max(dot(V, uSunDir), 0.0), 5.0);
        vec3 c = uTint * (uAmb * 0.42 + uSunCol * (0.16 + 0.75 * fwd));
        float a = t * vA * uOpacity * smoothstep(uFloor, uFloor + 0.35, vY);
        gl_FragColor = vec4(c, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false; mesh.renderOrder = 5;
  return { mesh, U };
}

/* ------------------------------------------------------------------ model helpers */
async function picker(ctx, set) {
  const root = await ctx.loadModel(set);
  return (name) => { const o = root.getObjectByName(name); const c = o.clone(); c.position.set(0, 0, 0); c.rotation.set(0, 0, 0); c.scale.set(1, 1, 1); return c; };
}
function place(o, x, y, z, s = 1, ry = 0, rx = 0, rz = 0) { o.position.set(x, y, z); o.scale.setScalar(s); o.rotation.set(rx, ry, rz); return o; }
function wetten(o, k = 0.62, rough = 0.55) { o.traverse((m) => { if (m.isMesh) { m.material = m.material.clone(); m.material.color.multiplyScalar(k); m.material.roughness = rough; } }); return o; }


/* ================================================================== POND (morning) */
async function pond(ctx) {
  initReal(ctx);
  const group = new THREE.Group(), r = rng(101), hi = ctx.high, light = lightRig('morning');
  const HOL = 1.0, LV = -1.25, P = { cx: 6.9, cz: -11.8, rx: 8.0, rz: 5.0, rot: 0.06, D: 1.3 };
  const S = blob(P.cx, P.cz, P.rx, P.rz, P.rot, 1.3);
  const terrain = (x, z) => {
    const s = S(x, z); if (s > 2.1) return 0;
    let h = -HOL * sstep(2.1, 1.0, s) - 0.52 * sstep(1.02, 0.8, s) - (P.D - 0.52) * sstep(0.84, 0.18, s);
    h += 0.07 * n2(x * 0.9, z * 0.9, 1) * sstep(2.1, 1.4, s) * sstep(0.85, 1.0, s);
    return h;
  };
  const box = { x0: P.cx - P.rx * 1.35, x1: P.cx + P.rx * 1.35, z0: P.cz - P.rz * 1.45, z1: P.cz + P.rz * 1.45 };

  // water
  const wm = waterMaterial({ shallow: '#2e2e1a', deep: '#0a110c', murk: 4.2, normal: 0.07, scale: 0.22, drops: true, forest: '#17221a', treeLine: 0.3, distort: 0.025, edge: 0.05 });
  const water = new THREE.Mesh(waterGrid({ ...box, step: 0.2, level: LV, terrain }), wm); water.renderOrder = 2; water.receiveShadow = true;
  if (hi) attachMirror(water, wm, LV, 0.5, ctx.perf);
  group.add(water);
  const { bed, band } = shoreMeshes({ ...box, step: 0.22, level: LV, terrain, wetTop: 0.42, tint: '#8a8272', bandTint: '#8a7658' });
  group.add(bed, band);

  // lily pads + flowers
  const pads = [], flowers = [];
  const clusters = [[8.4, -10.4, 1.1, 16], [5.0, -12.6, 1.3, 18], [10.8, -13.4, 0.8, 9], [2.4, -10.6, 0.9, 8], [7.4, -14.6, 0.8, 7]];
  for (const [cx, cz, sp, n] of clusters) {
    let tries = 0; let k = 0;
    while (k < (hi ? n : Math.ceil(n * 0.6)) && tries++ < 200) {
      const x = cx + (r() + r() + r() - 1.5) * sp, z = cz + (r() + r() + r() - 1.5) * sp * 0.7, rad = 0.13 + r() * 0.09;
      if (LV - terrain(x, z) < 0.25) continue;
      if (pads.some((p) => Math.hypot(p.x - x, p.z - z) < (p.s + rad) * 0.92)) continue;
      const tint = new THREE.Color().setHSL(0.24 + r() * 0.06, 0.45 + r() * 0.2, 0.42 + r() * 0.12);
      if (r() < 0.12) tint.setHSL(0.11, 0.5, 0.45);
      pads.push({ x, y: LV + 0.004, z, s: rad, ry: r() * 6.28, rx: (r() - 0.5) * 0.04, rz: (r() - 0.5) * 0.04, c: tint }); k++;
    }
  }
  const padMat = new THREE.MeshStandardMaterial({ map: lilyTex(), roughness: 0.38, side: THREE.DoubleSide });
  group.add(instanced(lilyPadGeo(), padMat, pads, { cast: false }));
  const flowerSpots = [[8.1, -10.2, 1, 1.0], [5.3, -12.3, 1, 1.1], [8.95, -10.75, 0.7, 0.85], [10.6, -13.2, 0.15, 0.9], [4.7, -13.1, 0.9, 0.8]];
  const flMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, side: THREE.DoubleSide, emissive: col('#2a2a26') });
  const fgs = flowerSpots.slice(0, hi ? 5 : 3).map(([x, z, open, s], i) => lilyFlower(rng(300 + i), open).scale(s * 1.8, s * 1.8, s * 1.8).rotateY(r() * 6).translate(x, LV + 0.012, z));
  const fl = new THREE.Mesh(mergeGeometries(fgs), flMat); fl.castShadow = true; group.add(fl);
  // a pad under every flower
  // reeds & cattails along the back and right shore, in shallow water / on the waterline
  const reedU = { uTime: { value: 0 } };
  const reedMat = swayMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide }), reedU, 0.035);
  const reedGeos = [reedClump(rng(11), { leaves: 14, h: 1.7, spikes: 2 }), reedClump(rng(12), { leaves: 11, h: 1.35, spikes: 1, dry: 0.35 }), reedClump(rng(13), { leaves: 16, h: 1.9, spikes: 3 })];
  const reeds = [[], [], []];
  const reedArcs = [[-2.3, -0.4, 24], [-0.15, 0.4, 9], [2.75, 3.5, 10]]; // angle ranges around the pond (radians in blob frame)
  for (const [a0, a1, n] of reedArcs) for (let i = 0; i < (hi ? n : Math.ceil(n * 0.55)); i++) {
    const a = lerp(a0, a1, r()); let x = 0, z = 0, ok = false;
    for (let s = 0.84; s < 1.02; s += 0.01) { x = P.cx + Math.cos(a) * P.rx * s; z = P.cz + Math.sin(a) * P.rz * s; const d = LV - terrain(x, z); if (d < 0.18 + r() * 0.12) { ok = true; break; } }
    if (!ok) continue;
    x += (r() - 0.5) * 0.6; z += (r() - 0.5) * 0.5;
    reeds[i % 3].push({ x, y: terrain(x, z) - 0.05, z, s: 0.75 + r() * 0.5, ry: r() * 6.28 });
  }
  reeds.forEach((list, i) => { if (list.length) group.add(instanced(reedGeos[i], reedMat, list)); });
  // grass tufts all around the shore
  const tufts = [];
  for (let i = 0; i < (hi ? 110 : 55); i++) {
    const a = r() * 6.283, s = 0.97 + r() * 0.3, x = P.cx + Math.cos(a) * P.rx * s * (1 + 0.1 * Math.sin(2 * a + 1.3)), z = P.cz + Math.sin(a) * P.rz * s;
    if (LV - terrain(x, z) > -0.05) continue;
    tufts.push({ x, y: terrain(x, z) - 0.02, z, s: 0.7 + r() * 0.8, ry: r() * 6.28 });
  }
  const tuftMat = swayMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }), reedU, 0.12);
  group.add(instanced(grassTuft(rng(21), { blades: 16, h: 0.45 }), tuftMat, tufts, { cast: false }));

  // fallen log from the right bank into the water
  const G = (x, z, dy = 0) => new THREE.Vector3(x, terrain(x, z) + dy, z);
  const logPath = [G(16.4, -8.2, -0.05), G(14.2, -9.6, 0.12), new THREE.Vector3(11.8, LV + 0.06, -11.3), new THREE.Vector3(9.6, LV - 0.18, -12.9)];
  const logCurve = new THREE.CatmullRomCurve3(logPath);
  const logG = logGeo(logPath, 0.31, 0.22, 7, { wetBelow: LV, moss: 0.85 });
  const branch = (t, dir, len, rad) => { const p = logCurve.getPointAt(t).add(new THREE.Vector3(0, 0.12, 0)), end = p.clone().addScaledVector(dir.normalize(), len); return logGeo([p, p.clone().lerp(end, 0.5).add(new THREE.Vector3(0, 0.05, 0)), end], rad, rad * 0.35, 3, { seg: 6, rings: 6, moss: 0.3, wetBelow: LV }); };
  const stubs = [branch(0.42, new THREE.Vector3(-0.2, 1, 0.3), 0.9, 0.06), branch(0.78, new THREE.Vector3(0.3, 0.8, -0.6), 1.5, 0.07), branch(0.6, new THREE.Vector3(0.6, 0.15, 0.7), 0.35, 0.05), branch(0.9, new THREE.Vector3(-0.5, 0.5, 0.4), 0.8, 0.045)];
  const log = new THREE.Mesh(mergeGeometries([logG, ...stubs]), barkMaterial('#d8d0c8')); log.castShadow = log.receiveShadow = true; group.add(log);

  // mossy rocks on the shore
  const pk1 = await picker(ctx, 'rock_moss_set_01'), pk2 = await picker(ctx, 'rock_moss_set_02');
  const onG = (o, x, z, sink, sc, ry) => place(o, x, terrain(x, z) - sink, z, sc, ry);
  group.add(onG(pk1('rock_moss_set_01_rock03'), 0.0, -9.6, 0.2, 0.8, 0.6));
  group.add(onG(pk2('rock_moss_set_02_rock12'), 15.6, -9.6, 0.12, 0.9, 2.1));
  group.add(onG(pk2('rock_moss_set_02_rock08'), 0.4, -15.6, 0.15, 1.0, 1.0));
  group.add(wetten(place(pk2('rock_moss_set_02_rock09'), 12.4, LV - 0.2, -14.6, 0.55, 0.4)));
  if (hi) group.add(onG(pk1('rock_moss_set_01_rock06'), 12.6, -17.4, 0.3, 0.75, 2.6));

  // bench on the near-right bank, looking over the pond
  const bench = await makeBench(ctx); onG(bench, 12.4, -6.2, 0.03, 1, -2.3); group.add(bench);

  // low morning haze hovering over the water
  const haze = particles({ count: hi ? 22 : 10, mode: 'HAZE', light, origin: [P.cx, LV, P.cz], area: [P.rx * 1.25, P.rz * 1.0], size: 7, opacity: 0.22, floor: LV, wind: [0.6, 0.15], tint: '#f4f2ea' });
  group.add(haze.mesh);

  const allU = [wm.userData.U, reedU, haze.U];
  return {
    group,
    update(t, dt, env) {
      for (const u of allU) u.uTime.value = t;
      if (env && env.tod) light.set(env.tod);
    },
    terrain,
    clear: [{ x: P.cx, z: P.cz, r: 9 }, { x: 6.4, z: 1, r: 3.5 }],
    view: { desktop: { pos: [0, 1.8, 0], look: [1.6, 0.4, -12] }, mobile: { pos: [6.4, 3.4, 1.0], look: [6.9, -1.1, -11.5] } },
    trees: [{ x: 14.6, z: -19.2, kind: 'birch', s: 1.1 }, { x: 17, z: -13.2, kind: 'spruce', s: 1.25 }, { x: -1.6, z: -18.8, kind: 'spruce', s: 1.15 }, { x: 3.6, z: -21.2, kind: 'birch', s: 0.95 }, { x: 9.5, z: -21.6, kind: 'spruce', s: 1.3 }],
  };
}

// rustic forest bench (weathered planks on round-timber legs); local +z = front
async function makeBench(ctx) {
  const g = new THREE.Group(), bt = boardTex();
  const plankMat = new THREE.MeshStandardMaterial({ map: bt.map, normalMap: bt.normal, roughness: 0.9 });
  const postMat = barkMaterial('#b8aa98');
  const board = (L, W, T, bi) => { const b = new THREE.BoxGeometry(L, T, W, 6, 1, 1); const uv = b.attributes.uv, p = b.attributes.position; for (let i = 0; i < uv.count; i++) { const u = (p.getX(i) / L + 0.5) * L * 0.5, v = (bi + 0.1 + 0.8 * (p.getZ(i) / W + 0.5)) / 4; uv.setXY(i, u, v); } for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + 0.004 * Math.sin(p.getX(i) * 3 + bi)); return b; };
  const parts = [];
  parts.push(board(1.7, 0.16, 0.045, 0).translate(0, 0.46, 0.09), board(1.72, 0.15, 0.045, 1).translate(0.01, 0.461, -0.08));
  const back = board(1.7, 0.14, 0.04, 2).rotateX(-1.57 + 0.2).translate(0, 0.74, -0.25); parts.push(back);
  const back2 = board(1.68, 0.12, 0.04, 3).rotateX(-1.57 + 0.2).translate(0, 0.92, -0.29); parts.push(back2);
  const seat = new THREE.Mesh(mergeGeometries(parts.map((p) => p.toNonIndexed())), plankMat); seat.castShadow = seat.receiveShadow = true; g.add(seat);
  const posts = [];
  for (const sx of [-0.62, 0.62]) {
    const front = logGeo([new THREE.Vector3(sx, -0.12, 0.12), new THREE.Vector3(sx, 0.43, 0.12)], 0.055, 0.05, 2, { seg: 8, rings: 2, moss: 0.2 });
    const rear = logGeo([new THREE.Vector3(sx, -0.12, -0.2), new THREE.Vector3(sx, 0.5, -0.23), new THREE.Vector3(sx, 1.0, -0.33)], 0.055, 0.05, 3, { seg: 8, rings: 4, moss: 0.2 });
    const cross = logGeo([new THREE.Vector3(sx, 0.41, 0.2), new THREE.Vector3(sx, 0.41, -0.26)], 0.045, 0.045, 4, { seg: 8, rings: 2, moss: 0 });
    posts.push(front, rear, cross);
  }
  const pm = new THREE.Mesh(mergeGeometries(posts), postMat); pm.castShadow = pm.receiveShadow = true; g.add(pm);
  return g;
}

/* ------------------------------------------------------------------ shoreline polygon (signed distance, + inside) */
function polyShore(pts, wob = 0.8, seed = 0) {
  const n = pts.length; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const [x, z] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const sd = (x, z) => {
    if (x < x0 - 12 || x > x1 + 12 || z < z0 - 12 || z > z1 + 12) return -12;
    let m = 1e9, inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [ax, az] = pts[j], [bx, bz] = pts[i];
      if ((bz > z) !== (az > z) && x < ((ax - bx) * (z - bz)) / (az - bz) + bx) inside = !inside;
      const ex = bx - ax, ez = bz - az, t = clamp(((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez));
      const dx = x - (ax + ex * t), dz = z - (az + ez * t); m = Math.min(m, dx * dx + dz * dz);
    }
    return (inside ? 1 : -1) * Math.sqrt(m) + wob * fbm2(x * 0.12, z * 0.12, 3, seed);
  };
  return { sd, box: { x0, x1, z0, z1 } };
}
// cover a shape with "no trees" circles
function clearCircles(sd, box, step = 3, min = 0.8) {
  const out = [];
  for (let x = box.x0; x <= box.x1; x += step) for (let z = box.z0; z <= box.z1; z += step) { const d = sd(x, z); if (d > min) out.push({ x, z, r: d + 0.6 }); }
  return out.filter((c, i) => !out.some((o, j) => j !== i && o.r > c.r && Math.hypot(o.x - c.x, o.z - c.z) + c.r < o.r));
}

/* ------------------------------------------------------------------ pier & boat */
function makePier(r, { start, dir, len, width = 1.7, deckY, terrain, LV }) {
  const g = new THREE.Group(), bt = boardTex();
  const yaw = Math.atan2(-dir[0], -dir[1]); g.position.set(start[0], 0, start[1]); g.rotation.y = yaw;
  const toW = (lx, lz) => [start[0] + lx * Math.cos(yaw) + lz * Math.sin(yaw), start[1] - lx * Math.sin(yaw) + lz * Math.cos(yaw)];
  const hAt = (lx, lz) => { const [x, z] = toW(lx, lz); return terrain(x, z); };
  const boards = [], posts = [];
  const board = (L, W, T, bi, u0) => { const b = new THREE.BoxGeometry(L, T, W, 4, 1, 1); const uv = b.attributes.uv, p = b.attributes.position; for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + (p.getX(i) / L + 0.5) * L * 0.45, (bi + 0.08 + 0.84 * (p.getZ(i) / W + 0.5)) / 4); return b.toNonIndexed(); };
  // deck planks across the pier
  const pw = 0.145, gap = 0.014;
  for (let s = 0.1; s < len; s += pw + gap) {
    if (s > 3 && r() < 0.025) continue;
    const b = board(width + (r() - 0.5) * 0.06, pw - r() * 0.01, 0.042, Math.floor(r() * 4), r() * 8);
    b.rotateY((r() - 0.5) * 0.03); b.translate((r() - 0.5) * 0.05, deckY + (r() - 0.5) * 0.012, -s); boards.push(b);
  }
  // stringers + cross beams
  for (const sx of [-0.6, 0.6]) boards.push(board(len, 0.09, 0.16, 1, r() * 4).rotateY(Math.PI / 2).translate(sx, deckY - 0.1, -len / 2));
  const stations = []; for (let s = 0.6; s <= len + 0.01; s += 2.1) stations.push(Math.min(s, len - 0.15));
  for (const s of stations) {
    boards.push(board(width + 0.2, 0.1, 0.12, 2, r() * 4).translate(0, deckY - 0.24, -s));
    for (const sx of [-(width / 2 + 0.06), width / 2 + 0.06]) {
      const bottom = hAt(sx, -s) - 0.4, tall = s > len - 0.5 || (s > len - 5 && sx < 0 && r() < 0.6);
      const top = tall ? deckY + 0.55 + r() * 0.15 : deckY - 0.04;
      const lean = (r() - 0.5) * 0.05;
      posts.push(logGeo([new THREE.Vector3(sx, bottom, -s), new THREE.Vector3(sx + lean, top, -s + lean)], 0.095, 0.085, s * 3 + sx, { seg: 9, rings: 6, moss: 0.15, wetBelow: LV + 0.08 }));
    }
  }
  const deck = new THREE.Mesh(mergeGeometries(boards), new THREE.MeshStandardMaterial({ map: bt.map, normalMap: bt.normal, roughness: 0.88, color: col('#e2dcd2') }));
  const pm = new THREE.Mesh(mergeGeometries(posts), barkMaterial('#8f857a'));
  deck.castShadow = deck.receiveShadow = pm.castShadow = pm.receiveShadow = true; g.add(deck, pm);
  return { group: g, toW, yaw };
}
function rowboat(r) {
  const g = new THREE.Group(), L = 3.5, B = 1.32, NI = 26, NK = 7;
  const bt = (t) => { const k = (t - 0.42) / (t < 0.42 ? 0.56 : 0.585); return (B / 2) * Math.sqrt(Math.max(0, 1 - k * k)); };
  const top = (t) => 0.52 + 0.2 * Math.pow(t, 3) + 0.06 * Math.pow(1 - t, 2), keel = (t) => 0.12 * Math.pow(t, 4);
  const pos = [], uv = [], idx = [], W = 2 * NK + 1;
  for (let i = 0; i <= NI; i++) {
    const t = i / NI, x = (t - 0.5) * L, b = bt(t), y0 = keel(t), y1 = top(t);
    for (let k = -NK; k <= NK; k++) { const s = Math.abs(k) / NK, sg = Math.sign(k); pos.push(x, y0 + (y1 - y0) * Math.pow(1 - Math.cos(s * Math.PI / 2), 0.85), sg * b * Math.pow(Math.sin(s * Math.PI / 2), 0.55)); uv.push(x * 0.4, (k + NK) * 0.25 + 0.02); }
  }
  for (let i = 0; i < NI; i++) for (let k = 0; k < W - 1; k++) { const a = i * W + k, b = a + 1, c = a + W, d = c + 1; idx.push(a, c, b, b, c, d); }
  // transom (fan at t=0)
  const ci = pos.length / 3; pos.push(-L / 2, (keel(0) + top(0)) * 0.55, 0); uv.push(0.5, 0.5);
  for (let k = 0; k < W - 1; k++) idx.push(ci, k + 1, k);
  idx.push(ci, 0, W - 1);
  let hull = new THREE.BufferGeometry(); hull.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); hull.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); hull.setIndex(idx); hull.computeVertexNormals();
  const probe = (NI / 2) * W + (W - 2); if (hull.attributes.normal.getZ(probe) < 0) { const a = hull.index.array; for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; } hull.computeVertexNormals(); }
  hull = hull.toNonIndexed(); hull.computeVertexNormals();
  const bt2 = boardTex();
  const outer = new THREE.Mesh(hull, new THREE.MeshStandardMaterial({ map: paintTex(), roughness: 0.7, side: THREE.FrontSide }));
  const inner = new THREE.Mesh(hull, new THREE.MeshStandardMaterial({ map: bt2.map, normalMap: bt2.normal, roughness: 0.9, side: THREE.BackSide, color: col('#cfc6b8') }));
  outer.castShadow = true; outer.receiveShadow = inner.receiveShadow = true;
  g.add(outer, inner);
  // rails, thwarts, floor boards, oars
  const wood = [], rails = [];
  for (const sg of [-1, 1]) { const pts = []; for (let i = 0; i <= NI; i += 2) { const t = i / NI; pts.push(new THREE.Vector3((t - 0.5) * L, top(t) + 0.01, sg * bt(t) * 0.99)); } rails.push(logGeo(pts, 0.03, 0.026, sg, { seg: 6, rings: 26, moss: 0 })); }
  const board = (Lx, T, Wz, bi) => { const b = new THREE.BoxGeometry(Lx, T, Wz); const uv2 = b.attributes.uv, p = b.attributes.position; for (let i = 0; i < uv2.count; i++) uv2.setXY(i, (p.getZ(i) / Wz + 0.5) * Wz * 0.45, (bi + 0.1 + 0.8 * (p.getX(i) / Lx + 0.5)) / 4); return b.toNonIndexed(); };
  for (const t of [0.28, 0.62]) { const w = bt(t) * 2 * 0.97; wood.push(board(0.24, 0.035, w, t > 0.5 ? 1 : 2).translate((t - 0.5) * L, top(t) - 0.16, 0)); }
  wood.push(board(0.2, 0.03, bt(0.05) * 1.9, 3).translate((0.05 - 0.5) * L, top(0.05) - 0.17, 0));
  for (let k = -1; k <= 1; k++) wood.push(board(2.4, 0.025, 0.13, (k + 4) % 4).rotateY(Math.PI / 2).rotateY(Math.PI / 2).translate(-0.15, 0.06, k * 0.15));
  for (const sg of [-1, 1]) {
    const shaft = new THREE.CylinderGeometry(0.02, 0.022, 2.3, 7, 1).rotateZ(Math.PI / 2); const blade = new THREE.BoxGeometry(0.55, 0.014, 0.13).translate(1.35, 0, 0);
    const oar = mergeGeometries([shaft.toNonIndexed(), blade.toNonIndexed()].map((q) => { q.deleteAttribute('uv'); q.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(q.attributes.position.count * 2).fill(0.3), 2)); return q; }));
    oar.rotateY(sg * 0.12).rotateX(sg * 0.08).translate(0.1, 0.42, sg * 0.32); wood.push(oar);
  }
  const wm = new THREE.Mesh(mergeGeometries(wood), new THREE.MeshStandardMaterial({ map: bt2.map, normalMap: bt2.normal, roughness: 0.85, color: col('#d8d0c4') }));
  const rm = new THREE.Mesh(mergeGeometries(rails), new THREE.MeshStandardMaterial({ map: paintTex(), roughness: 0.7, color: col('#a8a8a0') }));
  wm.castShadow = rm.castShadow = true; wm.receiveShadow = rm.receiveShadow = true; g.add(wm, rm);
  g.userData.bow = new THREE.Vector3(L / 2 - 0.08, top(1) - 0.02, 0);
  return g;
}

/* ================================================================== LAKE (noon) */
async function lake(ctx) {
  initReal(ctx);
  const group = new THREE.Group(), r = rng(202), hi = ctx.high, light = lightRig('noon');
  const HOL = 1.35, LV = -0.25 - HOL, D = 3.2;
  const shore = polyShore([[1.6, -27], [1.8, -19], [2.9, -13.2], [4.6, -9.6], [7.6, -7.4], [11.8, -6.1], [17, -4.8], [24, -3.2], [34, -2.4], [50, -5], [63, -20], [62, -42], [46, -57], [24, -55], [9, -48], [3, -37]], 0.9, 4);
  const terrain = (x, z) => {
    const d = shore.sd(x, z), ro = Math.hypot(x - 0.5, z + 1); if (d < -12 || ro < 3) return 0;
    let h = -HOL * sstep(-11, -0.4, d) * sstep(3, 9, ro) - (0.55 * sstep(-0.9, 1.9, d) + (D - 0.55) * sstep(1.2, 16, d));
    h += 0.06 * n2(x * 0.8, z * 0.8, 2) * sstep(-4, -1, d) * sstep(2.5, 0.5, d);
    return h;
  };
  const B = { x0: shore.box.x0 - 2, x1: shore.box.x1 + 2, z0: shore.box.z0 - 2, z1: shore.box.z1 + 2 };
  const wm = waterMaterial({ shallow: '#3e4a34', deep: '#0d1c1c', murk: 1.6, normal: 0.17, scale: 0.13, glitter: 7, glitLobe: 9, forest: '#1d2a20', treeLine: 0.12, distort: 0.06, edge: 0.07 });
  const water = new THREE.Mesh(waterGrid({ ...B, step: hi ? 0.45 : 0.8, level: LV, terrain }), wm); water.renderOrder = 2; water.receiveShadow = true;
  if (hi) attachMirror(water, wm, LV, 0.5, ctx.perf);
  group.add(water);
  const { bed, band } = shoreMeshes({ ...B, step: hi ? 0.45 : 0.7, level: LV, terrain, wetTop: 0.32, maxDepth: 1.6, tint: '#a89a80', bandTint: '#8e7c60' });
  group.add(bed, band);

  // pier into the lake + moored rowboat
  const deckY = LV + 0.62, dir = new THREE.Vector2(0.27, -0.96).normalize();
  const pier = makePier(r, { start: [4.0, -7.6], dir: [dir.x, dir.y], len: 13, deckY, terrain, LV });
  group.add(pier.group);
  const boat = rowboat(r);
  const [bx, bz] = pier.toW(-1.62, -9.8);
  boat.position.set(bx, LV - 0.17, bz); boat.rotation.y = pier.yaw + Math.PI / 2 + 0.09; group.add(boat);
  boat.updateMatrixWorld(true); pier.group.updateMatrixWorld(true);
  const bow = boat.userData.bow.clone().applyMatrix4(boat.matrixWorld);
  const [px, pz] = pier.toW(-0.92, -8.0 + 0.0);
  const postTop = new THREE.Vector3(px, deckY + 0.5, pz);
  const sag = bow.clone().lerp(postTop, 0.5); sag.y = Math.min(bow.y, postTop.y) - 0.18;
  const rope = new THREE.Mesh(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(bow, sag, postTop), 16, 0.013, 5), new THREE.MeshStandardMaterial({ color: col('#8a7a5a'), roughness: 0.95 }));
  rope.castShadow = true; group.add(rope);

  // reeds: near-left shore, around the pier root, and a reed belt on the far shore
  const reedU = { uTime: { value: 0 } };
  const reedMat = swayMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide }), reedU, 0.035);
  const rg = [reedClump(rng(31), { leaves: 14, h: 1.8, spikes: 1 }), reedClump(rng(32), { leaves: 18, h: 2.1, spikes: 0, dry: 0.3 })];
  const rl = [[], []];
  const alongShore = (x0, z0, x1, z1, n, sMin, sMax, scale) => {
    for (let i = 0; i < n; i++) {
      const t = r(); let x = lerp(x0, x1, t), z = lerp(z0, z1, t);
      // walk to a shallow-water depth
      for (let k = 0; k < 30; k++) { const d = LV - terrain(x, z); if (d > sMin && d < sMax) break; const dd = shore.sd(x, z); const e = 0.4; const gx = shore.sd(x + e, z) - dd, gz = shore.sd(x, z + e) - dd; const gl = Math.hypot(gx, gz) || 1; const sgn = d < sMin ? 1 : -1; x += (gx / gl) * 0.25 * sgn; z += (gz / gl) * 0.25 * sgn; }
      rl[i % 2].push({ x: x + (r() - 0.5) * 0.4, y: terrain(x, z) - 0.05, z: z + (r() - 0.5) * 0.4, s: scale * (0.75 + r() * 0.5), ry: r() * 6.28 });
    }
  };
  alongShore(1.8, -27, 2.1, -19, hi ? 12 : 7, 0.02, 0.35, 1);
  alongShore(5.2, -9.0, 6.6, -8.0, hi ? 6 : 3, 0.0, 0.3, 0.9);
  alongShore(8.5, -6.9, 14, -5.7, hi ? 10 : 5, 0.0, 0.3, 0.9);
  alongShore(10, -45.5, 36, -43, hi ? 30 : 14, 0.0, 0.4, 1.4);
  alongShore(38, -41, 47, -27, hi ? 14 : 6, 0.0, 0.4, 1.4);
  rl.forEach((list, i) => list.length && group.add(instanced(rg[i], reedMat, list)));
  // pebbles on the little beach by the pier root
  const peb = [], pg = boxUV(stoneGeo(3, 1, 0.55, 0.22), 1.2);
  for (let i = 0; i < (hi ? 70 : 35); i++) {
    const x = 3.4 + r() * 5.5, z = -6.5 - r() * 4.5, d = LV - terrain(x, z);
    if (d > 0.25 || d < -0.4) continue;
    const s = 0.05 + Math.pow(r(), 2.5) * 0.25; const tint = new THREE.Color().setHSL(0.08 + r() * 0.05, 0.08 + r() * 0.1, 0.35 + r() * 0.3);
    peb.push({ x, y: terrain(x, z) + 0.02, z, s, sy: s * (0.6 + r() * 0.4), ry: r() * 6, c: tint });
  }
  group.add(instanced(pg, stoneMaterial('#ffffff'), peb));
  // lily pads in the calm bay on the left
  const pads = [];
  for (let i = 0; i < (hi ? 26 : 14); i++) { const x = 3.4 + r() * 3.2, z = -15 - r() * 7; const d = LV - terrain(x, z); if (d < 0.3 || d > 1.6 || pads.some((p) => Math.hypot(p.x - x, p.z - z) < 0.4)) continue; pads.push({ x, y: LV + 0.004, z, s: 0.14 + r() * 0.08, ry: r() * 6.28, c: new THREE.Color().setHSL(0.24 + r() * 0.05, 0.5, 0.45) }); }
  group.add(instanced(lilyPadGeo(), new THREE.MeshStandardMaterial({ map: lilyTex(), roughness: 0.38, side: THREE.DoubleSide }), pads, { cast: false }));
  // shore rocks + grass
  const pk1 = await picker(ctx, 'rock_moss_set_01'), pk2 = await picker(ctx, 'rock_moss_set_02');
  group.add(place(pk2('rock_moss_set_02_rock10'), 2.4, terrain(2.4, -11.2) - 0.25, -11.2, 0.8, 0.8));
  group.add(wetten(place(pk2('rock_moss_set_02_rock09'), 9.0, LV - 0.15, -8.6, 0.6, 2.2), 0.7, 0.5));
  if (hi) group.add(place(pk1('rock_moss_set_01_rock03'), 15.5, terrain(15.5, -3.6) - 0.3, -3.6, 0.7, 2.0));
  const tufts = [];
  for (let i = 0; i < (hi ? 90 : 45); i++) { const x = r() * 22 - 2, z = -2 - r() * 26; const d = shore.sd(x, z); if (d > -0.4 || d < -3.5) continue; tufts.push({ x, y: terrain(x, z) - 0.02, z, s: 0.7 + r() * 0.9, ry: r() * 6.28 }); }
  const tuftMat = swayMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }), reedU, 0.12);
  group.add(instanced(grassTuft(rng(22), { blades: 16, h: 0.5 }), tuftMat, tufts, { cast: false }));

  const allU = [wm.userData.U, reedU];
  const b0 = boat.position.y, r0 = boat.rotation.clone();
  return {
    group,
    update(t, dt, env) {
      for (const u of allU) u.uTime.value = t;
      if (env && env.tod) light.set(env.tod);
      boat.position.y = b0 + Math.sin(t * 1.1) * 0.025 + Math.sin(t * 0.47) * 0.015;
      boat.rotation.x = r0.x + Math.sin(t * 0.9 + 0.5) * 0.022; boat.rotation.z = r0.z + Math.sin(t * 0.73) * 0.012; boat.rotation.y = r0.y + Math.sin(t * 0.21) * 0.03;
    },
    terrain,
    clear: clearCircles(shore.sd, shore.box, 3.5, 0.6).concat([{ x: 5.5, z: 1.5, r: 3.5 }, { x: 5, z: 7, r: 4 }]),
    trees: [{ x: -1.2, z: -21, kind: 'spruce', s: 1.15 }, { x: 15.5, z: -2.2, kind: 'birch', s: 1.0 }],
    view: { desktop: { pos: [0, 1.8, 0], look: [2.2, 0.3, -12] }, mobile: { pos: [5.2, 3.0, 1.5], look: [6.6, -1.3, -16] } },
  };
}

/* ------------------------------------------------------------------ falling water sheet */
function fallMaterial(light, { speed = 1.0, repX = 2, repY = 3, opacity = 1, tint = '#eef3f2', seed = 0 } = {}) {
  const U = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 }, uStreak: { value: streakTex() }, uSpeed: { value: speed }, uRepX: { value: repX }, uRepY: { value: repY }, uOpacity: { value: opacity }, uTint: { value: col(tint) }, uSeed: { value: seed } }]);
  U.uSunDir = light.U.uSunDir; U.uSunCol = light.U.uSunCol; U.uAmb = light.U.uAmb;
  const m = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true,
    vertexShader: /* glsl */`
      attribute float aA; varying vec2 vUv; varying float vA; varying vec3 vW; varying vec3 vN;
      #include <fog_pars_vertex>
      void main() { vUv = uv; vA = aA; vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; vN = normalize(mat3(modelMatrix) * normal);
        vec4 mvPosition = viewMatrix * wp; gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uStreak; uniform float uTime, uSpeed, uRepX, uRepY, uOpacity, uSeed; uniform vec3 uSunDir, uSunCol, uAmb, uTint;
      varying vec2 vUv; varying float vA; varying vec3 vW; varying vec3 vN;
      #include <fog_pars_fragment>
      void main() {
        float v = vUv.y * uRepY - uTime * uSpeed + uSeed;
        vec4 s1 = texture2D(uStreak, vec2(vUv.x * uRepX + uSeed, v));
        vec4 s2 = texture2D(uStreak, vec2(vUv.x * uRepX * 0.53 + 0.31, v * 0.55 - uTime * uSpeed * 0.2));
        float dens = s1.r * 0.62 + s2.g * 0.55 + vUv.y * 0.25;
        float ex = min(vUv.x, 1.0 - vUv.x);
        float edge = smoothstep(0.0, 0.16, ex + (s2.r - 0.5) * 0.14 - vUv.y * 0.03);
        float a = smoothstep(0.32, 0.72, dens) * edge * vA * uOpacity;
        vec3 N = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0); vec3 V = normalize(cameraPosition - vW);
        float wrap = clamp(dot(N, uSunDir) * 0.5 + 0.5, 0.0, 1.0);
        float fwd = pow(max(dot(-V, uSunDir), 0.0), 4.0);
        vec3 c = uTint * (uAmb * 0.62 + uSunCol * (0.2 * wrap + 0.7 * fwd)) * mix(0.8, 1.12, s1.g);
        gl_FragColor = vec4(c, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  m.userData.U = U; return m;
}
// ballistic ribbon: lip (Vector3), out (unit horizontal Vector3), returns geometry with uv (u across, v = time/T)
function fallGeo({ lip, out, v0 = 1.3, bottom, w0 = 2, w1 = 3, segX = 14, segY = 40, seed = 0, push = 0 }) {
  const side = new THREE.Vector3(-out.z, 0, out.x), T = Math.sqrt((2 * (lip.y - bottom)) / 9.8);
  const pos = [], uv = [], al = [], idx = [];
  for (let j = 0; j <= segY; j++) {
    const q = j / segY, t = q * T, w = lerp(w0, w1, Math.pow(q, 0.8));
    for (let i = 0; i <= segX; i++) {
      const u = i / segX, a = (u - 0.5) * w, bulge = 0.12 * n2(u * 3 + seed, q * 2, seed) + push - 0.08 * (2 * u - 1) ** 2;
      const p = lip.clone().addScaledVector(out, v0 * t + bulge).addScaledVector(side, a + 0.15 * n2(q * 3, seed, 4) * q); p.y -= 4.9 * t * t;
      pos.push(p.x, p.y, p.z); uv.push(u, q); al.push(sstep(0, 0.04, q) * sstep(1, 0.9, q));
    }
  }
  for (let j = 0; j < segY; j++) for (let i = 0; i < segX; i++) { const a = j * (segX + 1) + i, b = a + 1, c = a + segX + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('aA', new THREE.Float32BufferAttribute(al, 1)); g.setIndex(idx); g.computeVertexNormals();
  g.userData.T = T; g.userData.impact = lip.clone().addScaledVector(out, v0 * T).setY(bottom); return g;
}

/* ================================================================== WATERFALL (afternoon) */
async function waterfall(ctx) {
  initReal(ctx);
  const group = new THREE.Group(), r = rng(303), hi = ctx.high, light = lightRig('afternoon');
  const HOL = 1.3, LV = -0.25 - HOL;
  const O = new THREE.Vector3(7, 0, -17.5), N = new THREE.Vector3(-0.95, 0, 0.33).normalize(), Tg = new THREE.Vector3(N.z, 0, -N.x); // N: out of the cliff, Tg: along the face (to front-right)
  const AB = (x, z) => { const dx = x - O.x, dz = z - O.z; return [dx * Tg.x + dz * Tg.z, dx * N.x + dz * N.z]; };
  const XZ = (a, b) => [O.x + Tg.x * a + N.x * b, O.z + Tg.z * a + N.z * b];
  const bFace = (a) => 0.009 * a * a + 0.6 * n2(a * 0.13, 0.5, 11);
  const notch = (a) => Math.exp(-((a / 1.9) ** 2));
  const H = (a) => 10.2 * sstep(-19, -8, a) * sstep(19, 12, a) + 1.2 * n2(a * 0.11, 3.3, 12) * sstep(-19, -10, a) - 0.9 * notch(a);
  const pool = blob(...XZ(0.4, 4.0), 6.2, 4.5, Math.atan2(Tg.z, Tg.x), 2.2);
  const terrain = (x, z) => {
    const [a, b] = AB(x, z), bb = b - bFace(a);
    let h = 0;
    if (bb < -0.9) h = Math.max(0, H(a)) * sstep(-0.9, -3.2, bb);
    const s = pool(x, z), ro = Math.hypot(x - 0.5, z + 1);
    h -= HOL * sstep(2.9, 1.15, s) * sstep(-2.6, -0.6, bb) * sstep(3, 8, ro);
    if (s < 1.4) h += -0.5 * sstep(1.02, 0.78, s) - 1.4 * sstep(0.85, 0.2, s) + 0.08 * n2(x, z, 5) * sstep(1.4, 1.0, s);
    return h;
  };
  // rock displacement out of the face (metres along N)
  const disp = (a, y, H0) => {
    const ledge = 0.45 * sstep(0.7, 0.95, ((y / 1.55 + 0.35 * n2(a * 0.18, 0, 21)) % 1 + 1) % 1);
    const joint = -0.55 * (1 - sstep(0, 0.09, Math.abs((((a / 2.6 + 0.25 * n2(0, y * 0.25, 22)) % 1) + 1) % 1 - 0.5)));
    let d = 1.15 * fbm2(a * 0.16, y * 0.2, 4, 23) + 0.3 * Math.abs(n2(a * 0.6, y * 0.6, 24)) + ledge + joint + 0.35 * sstep(1.2, -1, y);
    d -= 1.05 * Math.exp(-((a / 2.0) ** 2)) * sstep(H0 + 0.3, H0 - 0.6, y);
    return d;
  };
  // cliff mesh: columns along the face, rows follow face -> rounded lip -> top cap
  const cols = hi ? 130 : 80, a0 = -20, a1 = 18, pos = [], uv = [], cl = [], idx = [];
  const prof = [];
  let rows = 0;
  for (let i = 0; i <= cols; i++) {
    const a = lerp(a0, a1, i / cols), Ha = Math.max(0.2, H(a)), bf = bFace(a);
    const path = [[0, -3.6], [0, Ha - 0.5], [-0.3, Ha + 0.08], [-1.0, Ha + 0.22], [-2.2, Ha + 0.2], [-4.2, Ha + 0.06]];
    const lens = [0]; for (let k = 1; k < path.length; k++) lens.push(lens[k - 1] + Math.hypot(path[k][0] - path[k - 1][0], path[k][1] - path[k - 1][1]));
    const R = hi ? 60 : 38; rows = R;
    for (let j = 0; j <= R; j++) {
      const L = (j / R) * lens[lens.length - 1]; let k = 1; while (k < path.length - 1 && lens[k] < L) k++;
      const f = (L - lens[k - 1]) / (lens[k] - lens[k - 1]); const pb = lerp(path[k - 1][0], path[k][0], f); let py = lerp(path[k - 1][1], path[k][1], f);
      const vert = 1 - sstep(Ha - 0.6, Ha + 0.2, py) * (k > 1 ? 1 : 0);
      let b = bf + pb + disp(a, py, H(0)) * (k <= 2 ? 1 : 0.35);
      if (k > 2) py += 0.15 * n2(a * 0.5, pb * 0.5, 25);
      const [x, z] = XZ(a, b); pos.push(x, py, z); uv.push(a * 0.22, L * 0.22); prof.push(k <= 2 ? b - bf : 0.3);
    }
  }
  const RW = rows + 1;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) { const a = i * RW + j, b = a + 1, c = a + RW, d = c + 1; idx.push(a, c, b, b, c, d); }
  const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); cg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); cg.setIndex(idx); cg.computeVertexNormals();
  if (cg.attributes.normal.getX(Math.floor(cols / 2) * RW + 10) * N.x + cg.attributes.normal.getZ(Math.floor(cols / 2) * RW + 10) * N.z < 0) { const ar = cg.index.array; for (let i = 0; i < ar.length; i += 3) { const t = ar[i + 1]; ar[i + 1] = ar[i + 2]; ar[i + 2] = t; } cg.computeVertexNormals(); }
  { // colours: rock, moss on ledges/top, dark wet spray zone + seep streaks
    const p = cg.attributes.position, nn = cg.attributes.normal, rock = col('#d2cabe'), moss = col('#7a9a38'), moss2 = col('#a2b252'), wet = col('#545450'), c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), [a] = AB(x, z), ny = nn.getY(i);
      const spray = Math.exp(-((a / 4.5) ** 2)) * sstep(7, 0, y);
      const seep = sstep(0.35, 0.6, n2(a * 1.3, y * 0.08, 26)) * sstep(10, 4, y) * 0.7;
      const m = clamp(sstep(0.35, 0.75, ny + 0.25 * n2(x * 0.8, y * 0.8 + z * 0.8, 27)) + spray * 0.35 * sstep(0, 0.5, n2(x * 1.2, y * 1.2, 28) + 0.2) + 0.55 * sstep(0.12, 0.5, n2(x * 0.45, y * 0.5 + z * 0.45, 30)) * sstep(9.5, 6, y));
      c.copy(rock).multiplyScalar((0.85 + 0.3 * n2(x * 0.3, y * 0.3, 29)) * (0.5 + 0.7 * sstep(-0.9, 0.9, prof[i]))); c.lerp(wet, clamp(spray * 0.85 + seep)); c.lerp(ny > 0.85 ? moss2 : moss, m * 0.9);
      cl.push(c.r, c.g, c.b);
    }
    cg.setAttribute('color', new THREE.Float32BufferAttribute(cl, 3));
  }
  const rt = rockTex();
  const cliff = new THREE.Mesh(cg, new THREE.MeshStandardMaterial({ map: rt.map, normalMap: rt.normal, normalScale: new THREE.Vector2(1.4, 1.4), vertexColors: true, roughness: 0.82 }));
  cliff.castShadow = cliff.receiveShadow = true; group.add(cliff);

  // the fall
  const H0 = H(0), lipB = bFace(0) + 0.35;
  const [lx, lz] = XZ(0, lipB); const lip = new THREE.Vector3(lx, H0 + 0.06, lz);
  const fallU = [];
  const mkFall = (opt, mo) => { const g = fallGeo({ lip: opt.lip || lip, out: N, bottom: LV, ...opt }); const m = fallMaterial(light, mo); fallU.push(m.userData.U); const mesh = new THREE.Mesh(g, m); mesh.renderOrder = 4; group.add(mesh); return g; };
  const T = Math.sqrt((2 * (lip.y - LV)) / 9.8);
  const main = mkFall({ v0: 1.35, w0: 2.5, w1: 3.6, seed: 1, segY: hi ? 44 : 28 }, { speed: 3 / T * 0.5, repX: 2.2, repY: 3, opacity: 1.0, seed: 0.0 });
  mkFall({ v0: 1.15, w0: 2.2, w1: 3.2, seed: 2, push: -0.12, segY: hi ? 40 : 24 }, { speed: 3 / T * 0.42, repX: 1.6, repY: 2.4, opacity: 0.75, seed: 0.37, tint: '#c8d4d2' });
  if (hi) mkFall({ v0: 1.55, w0: 1.4, w1: 2.8, seed: 3, push: 0.1, segY: 40 }, { speed: 3 / T * 0.6, repX: 3.1, repY: 3.6, opacity: 0.55, seed: 0.71 });
  // a thin side cascade from a crack
  const [sx, sz] = XZ(-3.4, bFace(-3.4) + 0.25 + disp(-3.4, 6.5, H0) + 0.25);
  mkFall({ lip: new THREE.Vector3(sx, 6.6, sz), v0: 0.35, w0: 0.35, w1: 0.8, seed: 5, segX: 4, segY: 24 }, { speed: 1.6, repX: 0.8, repY: 2, opacity: 0.6, seed: 0.2 });
  const impact = main.userData.impact;
  // stream on top running to the lip
  {
    const pts = [], idx2 = [], dep = [], fl = [], fo = [];
    for (let j = 0; j <= 10; j++) for (let i = 0; i <= 4; i++) { const bb = lipB - j * 0.4, aa = (i / 4 - 0.5) * (1.9 + j * 0.05); const [x, z] = XZ(aa, bb); pts.push(x, H0 + 0.07 + j * 0.015, z); dep.push(0.4); fl.push(N.x * 1.2, N.z * 1.2); fo.push(0.25 + 0.4 * (1 - j / 10)); }
    for (let j = 0; j < 10; j++) for (let i = 0; i < 4; i++) { const a = j * 5 + i, b = a + 1, c = a + 5, d = c + 1; idx2.push(a, b, c, b, d, c); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pts.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3)); g.setAttribute('aDepth', new THREE.Float32BufferAttribute(dep, 1)); g.setAttribute('aFlow', new THREE.Float32BufferAttribute(fl, 2)); g.setAttribute('aFoam', new THREE.Float32BufferAttribute(fo, 1)); g.setIndex(idx2);
    const tm = waterMaterial({ flow: true, shallow: '#56604a', deep: '#22302a', murk: 3, normal: 0.2, flowNormal: 0.6, scale: 0.5, edge: 0.001 });
    const top = new THREE.Mesh(g, tm); top.renderOrder = 2; group.add(top); fallU.push(tm.userData.U);
  }
  // plunge pool: radial outflow with foam
  const flowF = (x, z) => { const dx = x - impact.x, dz = z - impact.z, d = Math.hypot(dx, dz) + 0.01, k = 1.3 * Math.exp(-d / 2.6); return [(dx / d) * k, (dz / d) * k]; };
  const foamF = (x, z) => clamp(1.25 - Math.hypot(x - impact.x, z - impact.z) / 3.4);
  const pc = XZ(0.4, 4.0);
  const wm = waterMaterial({ flow: true, impact: true, shallow: '#4a5a42', deep: '#0e2420', murk: 1.9, normal: 0.12, flowNormal: 0.5, scale: 0.35, forest: '#26302a', treeLine: 0.35, distort: 0.06, edge: 0.05 });
  wm.userData.U.uImpact.value.set(impact.x, impact.z, 0.28, 1.6);
  const pbox = { x0: pc[0] - 8, x1: pc[0] + 8, z0: pc[1] - 8, z1: pc[1] + 8 };
  const water = new THREE.Mesh(waterGrid({ ...pbox, step: 0.2, level: LV, terrain, flow: flowF, foam: foamF }), wm); water.renderOrder = 2; water.receiveShadow = true;
  if (hi) attachMirror(water, wm, LV, 0.5, ctx.perf);
  group.add(water);
  const { bed, band } = shoreMeshes({ ...pbox, step: 0.25, level: LV, terrain, wetTop: 0.6, tint: '#8c8676', bandTint: '#746a5a' });
  group.add(bed, band);

  // spray + mist
  const spray = particles({ count: hi ? 110 : 45, mode: 'SPRAY', light, origin: [impact.x, LV, impact.z], area: [2.8, 2.8], size: 1.5, opacity: 0.6, life: 1.6, floor: LV, dir: [N.x * 0.5, N.z * 0.5] });
  const mist = particles({ count: hi ? 46 : 20, mode: 'MIST', light, origin: [impact.x, LV + 0.3, impact.z], area: [3.5, 3.5], size: 2.4, opacity: 0.2, life: 9, floor: LV, wind: [0.12, 0.08], dir: [N.x * 0.7, N.z * 0.7] });
  group.add(spray.mesh, mist.mesh);

  // boulders: wet ones in the pool, mossy talus at the cliff foot
  const pk1 = await picker(ctx, 'rock_moss_set_01'), pk2 = await picker(ctx, 'rock_moss_set_02');
  const at = (a, b, dy) => { const [x, z] = XZ(a, b); return [x, terrain(x, z) + dy, z]; };
  const putR = (o, [x, y, z], s, ry, wet) => { place(o, x, y, z, s, ry); group.add(wet ? wetten(o, 0.55, 0.38) : o); };
  putR(pk2('rock_moss_set_02_rock11'), at(2.1, 1.6, -0.35), 1.25, 0.4, true);
  putR(pk2('rock_moss_set_02_rock10'), at(-2.4, 2.2, -0.45), 1.1, 2.1, true);
  putR(pk1('rock_moss_set_01_rock04'), at(4.6, 4.4, -0.35), 1.0, 1.3, false);
  putR(pk1('rock_moss_set_01_rock02'), at(-6.2, 2.6, -0.4), 1.2, 0.2, false);
  putR(pk2('rock_moss_set_02_rock12'), at(-1.8, 6.9, -0.3), 0.9, 2.7, false);
  if (hi) { putR(pk1('rock_moss_set_01_rock05'), at(8.5, 2.2, -0.35), 1.3, 0.9, false); putR(pk2('rock_moss_set_02_rock07'), at(1.2, 5.2, LV - 0.05 - terrain(...XZ(1.2, 5.2))), 0.9, 1.7, true); }

  // ferns and grass at the cliff foot and around the pool
  const ferns = [], tufts = [];
  for (let i = 0; i < (hi ? 46 : 22); i++) {
    const a = lerp(-15, 13, r()), b = bFace(a) + 0.6 + r() * 3.5, [x, z] = XZ(a, b);
    if (pool(x, z) < 1.05) continue;
    ferns.push({ x, y: terrain(x, z) - 0.05, z, s: 0.8 + r() * 0.7, ry: r() * 6.28 });
  }
  for (let i = 0; i < (hi ? 70 : 35); i++) { const ang = r() * 6.28, s = 1.05 + r() * 0.5, [cx, cz] = pc; const x = cx + Math.cos(ang) * 6.2 * s, z = cz + Math.sin(ang) * 4.6 * s; if (pool(x, z) < 1.02 || AB(x, z)[1] - bFace(AB(x, z)[0]) < 0.3) continue; tufts.push({ x, y: terrain(x, z) - 0.02, z, s: 0.7 + r() * 0.8, ry: r() * 6.28 }); }
  const fU = { uTime: { value: 0 } };
  group.add(instanced(fernPlant(rng(41), { fronds: 9, len: 0.85 }), swayMaterial(fernMaterial(), fU, 0.05), ferns, { cast: true }));
  group.add(instanced(grassTuft(rng(23), { blades: 16, h: 0.45 }), swayMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }), fU, 0.12), tufts, { cast: false }));

  const allU = [...fallU, wm.userData.U, spray.U, mist.U, fU];
  const treeAt = (a, bo, kind, s) => { const [x, z] = XZ(a, bFace(a) - bo); return { x, z, kind, s }; };
  return {
    group,
    update(t, dt, env) {
      for (const u of allU) u.uTime.value = t;
      if (env && env.tod) light.set(env.tod);
    },
    terrain,
    clear: [{ x: pc[0], z: pc[1], r: 7 }, { x: 3, z: 3.5, r: 4 }, { x: 5, z: 9, r: 4 }],
    trees: [treeAt(-11, 3.2, 'spruce', 1.2), treeAt(-5.5, 3.5, 'pine', 1.15), treeAt(3.5, 3.2, 'spruce', 1.3), treeAt(8.5, 3.6, 'birch', 1.05), treeAt(-15, 4, 'spruce', 1.1)],
    view: { desktop: { pos: [0, 1.8, 0], look: [1.4, 3.2, -12] }, mobile: { pos: [2.6, 3.0, 3.5], look: [6.3, 3.4, -17] } },
  };
}

/* ------------------------------------------------------------------ path helper (polyline nearest point) */
function pathField(pts, n = 240) {
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');
  const P = curve.getSpacedPoints(n), L = curve.getLength(), X = new Float32Array(n + 1), Z = new Float32Array(n + 1);
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  P.forEach((p, i) => { X[i] = p.x; Z[i] = p.z; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); });
  const q = { d: 0, s: 0, tx: 0, tz: 0, side: 0 };
  const near = (x, z) => {
    let bi = 0, bd = 1e18;
    for (let i = 0; i <= n; i++) { const dx = x - X[i], dz = z - Z[i], d = dx * dx + dz * dz; if (d < bd) { bd = d; bi = i; } }
    let best = Math.sqrt(bd), bs = bi, btx = 0, btz = 0, side = 0;
    for (const j of [bi - 1, bi]) {
      if (j < 0 || j >= n) continue;
      const ex = X[j + 1] - X[j], ez = Z[j + 1] - Z[j], ll = ex * ex + ez * ez, t = clamp(((x - X[j]) * ex + (z - Z[j]) * ez) / ll);
      const px = X[j] + ex * t, pz = Z[j] + ez * t, d = Math.hypot(x - px, z - pz), sl = Math.sqrt(ll);
      if (d <= best + 1e-6) { best = d; bs = j + t; btx = ex / sl; btz = ez / sl; side = Math.sign(ex * (z - Z[j]) - ez * (x - X[j])); }
    }
    if (!btx && !btz) { const j = Math.min(bi, n - 1), ex = X[j + 1] - X[j], ez = Z[j + 1] - Z[j], sl = Math.hypot(ex, ez); btx = ex / sl; btz = ez / sl; }
    q.d = best; q.s = (bs / n) * L; q.tx = btx; q.tz = btz; q.side = side; return q;
  };
  const at = (s) => { const f = clamp(s / L) * n, i = Math.min(n - 1, Math.floor(f)), t = f - i; const ex = X[i + 1] - X[i], ez = Z[i + 1] - Z[i], sl = Math.hypot(ex, ez); return { x: X[i] + ex * t, z: Z[i] + ez * t, tx: ex / sl, tz: ez / sl }; };
  return { near, at, L, box: { x0, x1, z0, z1 } };
}

/* ================================================================== STREAM (golden) */
async function stream(ctx) {
  initReal(ctx);
  const group = new THREE.Group(), r = rng(404), hi = ctx.high, light = lightRig('golden');
  const F = pathField([[14, -38], [12.6, -29], [9.2, -21], [5.6, -15.6], [4.7, -10.6], [6.4, -6], [9.6, -2.4], [12.5, 3], [13.8, 10]]);
  const HOL = 0.75;
  const hw = (s) => 1.5 + 0.4 * Math.sin(s * 0.31 + 1.2) + 0.25 * n2(s * 0.15, 0, 31);
  const wl = (s) => -0.3 - HOL - 0.3 * (s / F.L);
  const { box } = F;
  const terrain = (x, z) => {
    if (x < box.x0 - 6 || x > box.x1 + 6 || z < box.z0 - 6 || z > box.z1 + 6) return 0;
    const q = F.near(x, z), w = hw(q.s), d = q.d, W = wl(q.s);
    if (d > w + 6) return 0;
    const G = -HOL * sstep(w + 6, w + 1.6, d) * sstep(3, 8, Math.hypot(x, z));
    if (d >= w) return lerp(G, W + 0.03, sstep(w + 2.6, w, d)) + 0.08 * n2(x * 0.7, z * 0.7, 32) * sstep(w + 2.6, w + 1.2, d) * sstep(w, w + 0.6, d);
    return W + 0.03 - 0.5 * sstep(w, w * 0.3, d) + 0.06 * n2(x * 1.3, z * 1.3, 33);
  };
  // crossing: stepping stones across the stream (the "stack")
  const sCross = F.near(6.15, -12.6).s, cP = F.at(sCross), nx = -cP.tz, nz = cP.tx;
  const stones = [];
  const wC = hw(sCross);
  for (let k = 0; k < 5; k++) { const off = lerp(-wC * 0.85, wC * 0.85, k / 4) + (r() - 0.5) * 0.12, along = (r() - 0.5) * 0.3; stones.push({ x: cP.x + nx * off + cP.tx * along, z: cP.z + nz * off + cP.tz * along, r: 0.32 + r() * 0.1 }); }
  const rapids = [...stones, { x: F.at(sCross - 9).x + 0.3, z: F.at(sCross - 9).z, r: 0.45 }, { x: F.at(sCross + 7).x - 0.4, z: F.at(sCross + 7).z + 0.2, r: 0.38 }, { x: F.at(sCross + 12).x + 0.5, z: F.at(sCross + 12).z, r: 0.5 }];
  const riffle = (s) => sstep(sCross + 2, sCross + 3.5, s) * sstep(sCross + 7, sCross + 5, s) + sstep(sCross - 14, sCross - 12, s) * sstep(sCross - 9, sCross - 11, s);
  // water ribbon
  const NX = hi ? 14 : 9, step = hi ? 0.3 : 0.45, rows = Math.ceil(F.L / step);
  const pos = [], dep = [], fl = [], fo = [], idx = [];
  for (let j = 0; j <= rows; j++) {
    const s = (j / rows) * F.L, c = F.at(s), w = hw(s) + 0.5, W = wl(s);
    for (let i = 0; i <= NX; i++) {
      const off = lerp(-w, w, i / NX), x = c.x - c.tz * off, z = c.z + c.tx * off;
      let foam = riffle(s) * 0.4 * (0.5 + 0.5 * n2(x * 1.5, z * 1.5, 34)), spd = 0.55 + riffle(s) * 0.6;
      for (const st of rapids) { const dd = Math.hypot(x - st.x, z - st.z); const along = (x - st.x) * c.tx + (z - st.z) * c.tz; foam = Math.max(foam, sstep(st.r + 0.55, st.r, dd) * 0.95, sstep(st.r + 0.4, 0, Math.abs((x - st.x) * -c.tz + (z - st.z) * c.tx)) * sstep(2.2, 0, along) * sstep(-0.1, 0.3, along) * 0.7); spd += sstep(st.r + 0.8, st.r, dd) * 0.5; }
      const edge = sstep(0.45, 0.0, w - Math.abs(off)); foam = Math.max(foam, edge * 0.08);
      const y = W + 0.025 * foam * Math.sin(x * 7 + z * 5);
      pos.push(x, y, z); dep.push(y - terrain(x, z)); fl.push(c.tx * spd, c.tz * spd); fo.push(foam);
    }
  }
  const RW = NX + 1;
  for (let j = 0; j < rows; j++) for (let i = 0; i < NX; i++) { const a = j * RW + i, b = a + 1, c = a + RW, d = c + 1; if (Math.max(dep[a], dep[b], dep[c], dep[d]) > -0.02) idx.push(a, b, c, b, d, c); }
  let wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); wg.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  wg.setAttribute('aDepth', new THREE.Float32BufferAttribute(dep, 1)); wg.setAttribute('aFlow', new THREE.Float32BufferAttribute(fl, 2)); wg.setAttribute('aFoam', new THREE.Float32BufferAttribute(fo, 1)); wg.setIndex(idx); wg = compact(wg);
  const wm = waterMaterial({ flow: true, glitter: 6, glitLobe: 7, shallow: '#5a5a3a', deep: '#16221a', murk: 1.3, opacity: 0.62, normal: 0.1, flowNormal: 0.32, scale: 0.42, forest: '#3a3826', treeLine: 0.42, skyK: 1.1, edge: 0.04 });
  const water = new THREE.Mesh(wg, wm); water.renderOrder = 2; water.receiveShadow = true; group.add(water);
  const B = { x0: box.x0 - 4, x1: box.x1 + 4, z0: box.z0 - 3, z1: box.z1 + 3 };
  const { bed, band } = shoreMeshes({ ...B, step: hi ? 0.3 : 0.45, level: 0, terrain: (x, z) => terrain(x, z) - wlAt(x, z), wetTop: 0.35, tint: '#d8c8aa', bandTint: '#86735a' });
  bed.material.normalScale.set(0.4, 0.4);
  function wlAt(x, z) { return wl(F.near(x, z).s); }
  // shoreMeshes worked in "relative to water level" space; lift back to real heights
  for (const m of [bed, band]) { const p = m.geometry.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + wlAt(p.getX(i), p.getZ(i))); p.needsUpdate = true; m.geometry.computeVertexNormals(); }
  group.add(bed, band);

  // stones: stepping stones (detail 2), cairn (balanced stack) and bed pebbles
  const rt = rockTex();
  const stoneMat = new THREE.MeshStandardMaterial({ map: rt.map, normalMap: rt.normal, roughness: 0.62 });
  const big = boxUV(stoneGeo(7, 2, 0.5, 0.16), 0.9);
  const stepList = stones.map((st, k) => ({ x: st.x, y: wl(sCross) + 0.06 + r() * 0.04, z: st.z, sx: st.r * 1.15, sy: 0.24, sz: st.r * 0.95, ry: r() * 6.28, c: new THREE.Color().setHSL(0.09, 0.08, 0.6 + r() * 0.15) }));
  // cairn on the near bank boulder
  const cb = { x: cP.x + nx * (wC + 1.05), z: cP.z + nz * (wC + 1.05) };
  const cy0 = terrain(cb.x, cb.z);
  const cairn = [{ x: cb.x, y: cy0 + 0.05, z: cb.z, sx: 0.55, sy: 0.3, sz: 0.48, ry: 0.4, c: new THREE.Color().setHSL(0.1, 0.06, 0.42) }];
  let cy = cy0 + 0.05 + 0.3 * 0.62;
  const sizes = [0.36, 0.29, 0.22, 0.16, 0.11];
  sizes.forEach((sz, k) => { const th = sz * 0.42; cy += th * 0.55; cairn.push({ x: cb.x + (r() - 0.5) * 0.04, y: cy, z: cb.z + (r() - 0.5) * 0.04, sx: sz, sy: th, sz: sz * 0.85, ry: r() * 6.28, rz: (r() - 0.5) * 0.08, c: new THREE.Color().setHSL(0.08 + r() * 0.04, 0.05, 0.55 + r() * 0.15) }); cy += th * 0.5; });
  const smooth = boxUV(stoneGeo(9, 2, 0.6, 0.06), 0.9);
  group.add(instanced(big, stoneMat, stepList.concat(rapids.slice(5).map((st) => { const P2 = F.near(st.x, st.z); return { x: st.x, y: wl(P2.s) - 0.1, z: st.z, sx: st.r * 1.1, sy: 0.4, sz: st.r, ry: r() * 6, c: new THREE.Color().setHSL(0.1, 0.1, 0.32) }; }))));
  group.add(instanced(smooth, stoneMat, cairn));
  const peb = [], pg = boxUV(stoneGeo(3, 1, 0.55, 0.22), 1.2);
  for (let i = 0; i < (hi ? 420 : 180); i++) {
    const s = r() * F.L, c = F.at(s), w = hw(s), off = i % 2 ? (r() < 0.5 ? -1 : 1) * (w + (r() - 0.4) * 0.7) : (r() * 2 - 1) * (w + 0.5), x = c.x - c.tz * off, z = c.z + c.tx * off;
    const sc = 0.04 + Math.pow(r(), 3) * 0.2, inW = Math.abs(off) < w;
    peb.push({ x, y: terrain(x, z) + sc * 0.15, z, s: sc, sy: sc * (0.5 + r() * 0.3), ry: r() * 6, c: new THREE.Color().setHSL(0.07 + r() * 0.06, 0.1 + r() * 0.12, inW ? 0.3 + r() * 0.25 : 0.4 + r() * 0.25) });
  }
  group.add(instanced(pg, stoneMaterial(), peb));
  // mossy boulders on the banks
  const pk1 = await picker(ctx, 'rock_moss_set_01'), pk2 = await picker(ctx, 'rock_moss_set_02');
  const bank = (s, side, extra) => { const c = F.at(s), off = side * (hw(s) + extra); return [c.x - c.tz * off, c.z + c.tx * off]; };
  const putB = (o, [x, z], sink, sc, ry) => group.add(place(o, x, terrain(x, z) - sink, z, sc, ry));
  putB(pk2('rock_moss_set_02_rock11'), [cb.x + nx * 0.3, cb.z + nz * 0.3], 0.55, 0.8, 1.2);
  putB(pk1('rock_moss_set_01_rock03'), bank(sCross - 6, -1, 0.5), 0.25, 0.8, 0.3);
  putB(pk2('rock_moss_set_02_rock10'), bank(sCross + 5, 1, 0.6), 0.3, 0.85, 2.3);
  if (hi) { putB(pk1('rock_moss_set_01_rock06'), bank(sCross - 15, 1, 0.8), 0.3, 0.9, 1.0); putB(pk2('rock_moss_set_02_rock08'), bank(sCross + 13, -1, 0.5), 0.2, 0.9, 0.5); }
  // fallen trunk across the stream upstream (a natural bridge)
  const sb = sCross - 8.5, bc = F.at(sb), bw = hw(sb) + 1.6;
  const bA = new THREE.Vector3(bc.x + bc.tz * bw + bc.tx * 0.6, 0, bc.z - bc.tx * bw + bc.tz * 0.6), bB = new THREE.Vector3(bc.x - bc.tz * bw - bc.tx * 0.5, 0, bc.z + bc.tx * bw - bc.tz * 0.5);
  bA.y = terrain(bA.x, bA.z) + 0.12; bB.y = terrain(bB.x, bB.z) + 0.16;
  const mid = bA.clone().lerp(bB, 0.5); mid.y = Math.max(bA.y, bB.y) + 0.02;
  const trunk = new THREE.Mesh(logGeo([bA, mid, bB], 0.27, 0.23, 5, { moss: 0.9, rings: 24 }), barkMaterial('#d0c8bc')); trunk.castShadow = trunk.receiveShadow = true; group.add(trunk);
  // vegetation: ferns, grass, a few reeds on the banks
  const fU = { uTime: { value: 0 } }, ferns = [], tufts = [];
  for (let i = 0; i < (hi ? 44 : 22); i++) { const s = r() * F.L, side = r() < 0.5 ? -1 : 1, [x, z] = bank(s, side, 0.5 + r() * 2.5); if (x > -4.5 && x < 3 && z > -2) continue; ferns.push({ x, y: terrain(x, z) - 0.05, z, s: 0.7 + r() * 0.7, ry: r() * 6.28 }); }
  for (let i = 0; i < (hi ? 140 : 70); i++) { const s = r() * F.L, side = r() < 0.5 ? -1 : 1, [x, z] = bank(s, side, 0.1 + r() * 1.6); tufts.push({ x, y: terrain(x, z) - 0.02, z, s: 0.6 + r() * 0.9, ry: r() * 6.28 }); }
  group.add(instanced(fernPlant(rng(42), { fronds: 9, len: 0.8 }), swayMaterial(fernMaterial(), fU, 0.05), ferns));
  group.add(instanced(grassTuft(rng(24), { blades: 16, h: 0.5, colA: '#6f8a34', colB: '#b0a060' }), swayMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }), fU, 0.12), tufts, { cast: false }));
  // drifting leaves
  const NL = hi ? 12 : 6, leafGeo = new THREE.CircleGeometry(0.045, 6); leafGeo.scale(1, 1.6, 1); leafGeo.rotateX(-Math.PI / 2);
  const leaves = new THREE.InstancedMesh(leafGeo, new THREE.MeshStandardMaterial({ roughness: 0.6, side: THREE.DoubleSide }), NL);
  const leafSeed = []; for (let i = 0; i < NL; i++) { leafSeed.push([r(), (r() - 0.5) * 1.4, r() * 6.28, 0.35 + r() * 0.25]); leaves.setColorAt(i, new THREE.Color().setHSL(0.06 + r() * 0.07, 0.75, 0.38 + r() * 0.15)); }
  leaves.frustumCulled = false; leaves.receiveShadow = true; group.add(leaves);
  const LM = new THREE.Matrix4(), LQ = new THREE.Quaternion(), LP = new THREE.Vector3(), LS = new THREE.Vector3(1, 1, 1), LE = new THREE.Euler();

  const allU = [wm.userData.U, fU];
  return {
    group,
    update(t, dt, env) {
      for (const u of allU) u.uTime.value = t;
      if (env && env.tod) light.set(env.tod);
      for (let i = 0; i < NL; i++) {
        const [ph, off, rot, sp] = leafSeed[i], s = ((ph * F.L + t * sp) % F.L), c = F.at(s), w = hw(s) * off * 0.8;
        LP.set(c.x - c.tz * w, wl(s) + 0.012, c.z + c.tx * w); LE.set(0, rot + t * 0.3 * (off > 0 ? 1 : -1), 0); LQ.setFromEuler(LE); LM.compose(LP, LQ, LS); leaves.setMatrixAt(i, LM);
      }
      leaves.instanceMatrix.needsUpdate = true;
    },
    terrain,
    clear: [{ x: 7, z: -13, r: 6 }, ...Array.from({ length: 14 }, (_, i) => { const c = F.at((i / 13) * F.L); return { x: c.x, z: c.z, r: 2.6 }; }), { x: 5, z: 6, r: 3.5 }, { x: 4.6, z: 0.5, r: 3.5 }],
    trees: [{ x: 2.4, z: -19.5, kind: 'birch', s: 1.0 }, { x: 15.5, z: -15, kind: 'pine', s: 1.25 }, { x: 4.5, z: -27, kind: 'spruce', s: 1.2 }, { x: 16.8, z: -6, kind: 'spruce', s: 1.15 }],
    view: { desktop: { pos: [0, 1.8, 0], look: [2.2, -0.1, -12] }, mobile: { pos: [5.0, 3.2, 2.5], look: [6.6, -1.1, -10.5] } },
  };
}

export const PLACES = { pond, lake, waterfall, stream };
