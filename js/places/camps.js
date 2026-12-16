// CAMP places: trailhead (dawn), camp (morning), crossroads (noon), campfire (night).
// Procedural props (tents, signposts, handcart, chairs, logs, ...) + Poly Haven models, batched per material.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import * as FX from '../world/fx.js';

const ASSETS = new URL('../../assets/', import.meta.url).href;
const { rng } = FX;
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const TAU = Math.PI * 2;
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// =====================================================================================================
// canvas / texture helpers
// =====================================================================================================
const imgCache = new Map();
function img(path) { if (!imgCache.has(path)) imgCache.set(path, new THREE.ImageLoader().loadAsync(ASSETS + path)); return imgCache.get(path); }
function cnv(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d', { willReadFrequently: true })]; }
function ctex(c, { srgb = true, wrap = THREE.RepeatWrapping, aniso = 4 } = {}) {
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = wrap; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; t.needsUpdate = true; return t;
}
/** periodic value noise: n(x, y, period) with lattice coords */
function noiseField(seed) {
  const r = rng(seed), N = 256, v = new Float32Array(N * N); for (let i = 0; i < v.length; i++) v[i] = r();
  const at = (x, y, p) => v[(((y % p) + p) % p) * N + (((x % p) + p) % p)];
  return (x, y, p = 256) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = at(xi, yi, p), b = at(xi + 1, yi, p), c = at(xi, yi + 1, p), d = at(xi + 1, yi + 1, p);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
}
/** tileable fbm on u,v ∈ [0,1): base cells across = f */
function fbm(n, u, v, f = 4, oct = 4) { let s = 0, a = 0.5, t = 0; for (let o = 0; o < oct; o++) { s += a * n(u * f, v * f, f); t += a; f *= 2; a *= 0.5; } return s / t; }
/** height (Float32Array w*h) → tangent-space normal map canvas (OpenGL convention) */
function heightToNormal(H, w, h, strength = 2) {
  const [c, g] = cnv(w, h); const id = g.createImageData(w, h); const d = id.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const xl = H[y * w + ((x - 1 + w) % w)], xr = H[y * w + ((x + 1) % w)], yu = H[((y - 1 + h) % h) * w + x], yd = H[((y + 1) % h) * w + x];
    let nx = -(xr - xl) * strength, ny = (yd - yu) * strength, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const i = (y * w + x) * 4; d[i] = (nx * 0.5 + 0.5) * 255; d[i + 1] = (ny * 0.5 + 0.5) * 255; d[i + 2] = (nz * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  g.putImageData(id, 0, 0); return c;
}
function lum(d, i) { return (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11) / 255; }
/** crop a region of an image into a canvas (optionally rotated 90° so the grain runs along u) */
function crop(im, x, y, w, h, ow, oh, rot = false) {
  const [c, g] = cnv(ow, oh);
  if (rot) { g.translate(ow, 0); g.rotate(Math.PI / 2); g.drawImage(im, x, y, w, h, 0, 0, oh, ow); }
  else g.drawImage(im, x, y, w, h, 0, 0, ow, oh);
  return c;
}
/** rotate a normal-map canvas region by 90° with the matching channel swap */
function cropNormal(im, x, y, w, h, ow, oh, rot = false) {
  const c = crop(im, x, y, w, h, ow, oh, rot);
  if (!rot) return c;
  const g = c.getContext('2d'); const id = g.getImageData(0, 0, ow, oh); const d = id.data;
  // image rotated clockwise: (nx, ny) -> (ny, -nx)  — canvas rotate(+90°) is clockwise
  for (let i = 0; i < d.length; i += 4) { const r = d[i], gg = d[i + 1]; d[i] = gg; d[i + 1] = 255 - r; }
  g.putImageData(id, 0, 0); return c;
}
function hexRgb(h) { const c = new THREE.Color(h); return [c.r * 255, c.g * 255, c.b * 255]; }

// =====================================================================================================
// procedural textures
// =====================================================================================================
function fabricCanvas(seed) {
  const S = 512, n = noiseField(seed), n2 = noiseField(seed + 7);
  const [c, g] = cnv(S, S); const id = g.createImageData(S, S); const d = id.data; const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = 1 - y / S;
    const weave = ((x % 4 < 2) !== (y % 4 < 2)) ? 1 : 0;
    const blot = fbm(n, u, v, 5, 4), wr = fbm(n2, u * 1, v * 1, 3, 3);
    const stain = sstep(0.62, 0.8, fbm(n2, u, v, 4, 4));
    const dirt = sstep(0.3, 0.0, v + (blot - 0.5) * 0.18);
    const seam = Math.max(0, 1 - Math.abs(((u * 2.0) % 1) - 0.5) * 120) * 0.6;
    let L = 0.84 + (blot - 0.5) * 0.22 - weave * 0.025 - seam * 0.12 - stain * 0.07;
    const i = (y * S + x) * 4;
    const dr = 0.55, dg = 0.47, db = 0.38;
    d[i] = 255 * Math.min(1, L * (1 - dirt * 0.45) + dirt * 0.04 * dr);
    d[i + 1] = 255 * Math.min(1, L * (1 - dirt * 0.5) + dirt * 0.03 * dg);
    d[i + 2] = 255 * Math.min(1, L * (1 - dirt * 0.58) + dirt * 0.02 * db);
    d[i + 3] = 255;
    H[y * S + x] = weave * 0.12 + Math.sin(u * TAU * 9 + wr * 9) * 0.25 * wr + seam * 0.4;
  }
  g.putImageData(id, 0, 0);
  return { map: c, normal: heightToNormal(H, S, S, 1.6) };
}

function litterCanvas(seed, { size = 512, soil = [58, 46, 34], ash = false, path = false } = {}) {
  const S = size, n = noiseField(seed), r = rng(seed + 3);
  const [c, g] = cnv(S, path ? S * 2 : S); const W = S, Hh = path ? S * 2 : S;
  const id = g.createImageData(W, Hh); const d = id.data;
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = y / Hh;
    const f = fbm(n, u, v * (path ? 2 : 1), 6, 5);
    let a;
    if (path) { const e = Math.abs(u - 0.5) * 2 + (fbm(n, u * 0.5 + 3.1, v * 2, 4, 4) - 0.5) * 0.55; a = sstep(1.0, 0.55, e); }
    else { const rr = Math.hypot(u - 0.5, v - 0.5) * 2 + (fbm(n, u + 1.7, v, 3, 4) - 0.5) * 0.7; a = sstep(1.0, 0.6, rr) * sstep(0.5, 0.4, Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5))); }
    const i = (y * W + x) * 4, k = 0.72 + f * 0.6;
    d[i] = soil[0] * k; d[i + 1] = soil[1] * k; d[i + 2] = soil[2] * k; d[i + 3] = 255 * a;
  }
  g.putImageData(id, 0, 0);
  g.globalCompositeOperation = 'source-atop';
  const leafCols = ash ? ['#5e5b56', '#77736c', '#45423e', '#8a867e', '#1e1c1a', '#2a2826'] : ['#5e4630', '#6e5034', '#7d6040', '#4f3c2a', '#8c7048', '#433426', '#6a5a3a', '#7a5c3a', '#9a8158'];
  const count = (path ? 700 : 1500) * (S / 512) * (S / 512);
  for (let i = 0; i < count; i++) {
    const x = r() * W, y = r() * Hh;
    if (path && Math.abs(x / W - 0.5) < 0.28 && r() < 0.8) continue; // trodden middle keeps few leaves
    g.save(); g.translate(x, y); g.rotate(r() * TAU);
    g.fillStyle = leafCols[(r() * leafCols.length) | 0]; g.globalAlpha = 0.35 + r() * 0.4;
    const L = (ash ? 1.5 + r() * 4 : 2.2 + r() * 4.5), wd = L * (0.3 + r() * 0.3);
    g.beginPath(); g.moveTo(-L, 0); g.quadraticCurveTo(-L * 0.1, -wd * 2, L, 0); g.quadraticCurveTo(-L * 0.1, wd * 2 * (0.6 + r() * 0.4), -L, 0); g.fill();
    if (!ash && L > 4) { g.strokeStyle = 'rgba(40,25,12,0.35)'; g.lineWidth = 0.5; g.beginPath(); g.moveTo(-L, 0); g.lineTo(L, 0); g.stroke(); }
    g.restore();
  }
  g.globalAlpha = 1;
  const nc = ash ? 0 : 900 * (S / 512) * (S / 512) * (path ? 0.5 : 1);
  for (let i = 0; i < nc; i++) { // spruce/pine needles
    const x = r() * W, y = r() * Hh, a = r() * TAU, L = (5 + r() * 9);
    g.strokeStyle = r() < 0.5 ? '#6d4524' : (r() < 0.5 ? '#8a5a30' : '#4e3520'); g.lineWidth = 0.9;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * L, y + Math.sin(a) * L); g.stroke();
  }
  for (let i = 0; i < (ash ? 60 : 26); i++) { // twigs / charcoal
    const x = r() * W, y = r() * Hh; let a = r() * TAU;
    g.strokeStyle = ash ? '#141210' : '#3a2a1c'; g.lineWidth = ash ? 2 + r() * 5 : 1 + r() * 2.2; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x, y); let px = x, py = y;
    for (let k = 0; k < 3; k++) { a += (r() - 0.5) * 0.8; const L = (ash ? 5 : 10) + r() * (ash ? 10 : 22); px += Math.cos(a) * L; py += Math.sin(a) * L; g.lineTo(px, py); }
    g.stroke();
  }
  if (!ash) for (let i = 0; i < 40; i++) { // moss bits & pebbles
    const x = r() * W, y = r() * Hh, s = 2 + r() * 6;
    g.fillStyle = r() < 0.6 ? `rgba(${70 + r() * 30},${95 + r() * 30},${35 + r() * 15},0.9)` : `rgba(${120 + r() * 40},${115 + r() * 35},${105 + r() * 30},0.9)`;
    g.beginPath(); g.ellipse(x, y, s, s * (0.6 + r() * 0.4), r() * 3, 0, TAU); g.fill();
  }
  g.globalCompositeOperation = 'source-over';
  return c;
}

function grassCanvas(seed) {
  const S = 256, r = rng(seed); const [c, g] = cnv(S, S);
  for (let i = 0; i < 95; i++) {
    const c = r(), x0 = S / 2 + (c - 0.5) * (S - 60) * (0.4 + 0.6 * r()), h = (50 + r() * 190) * (1 - Math.abs(x0 / S - 0.5) * 0.9), w = 1.2 + r() * 2.2, bend = (x0 / S - 0.5) * 120 + (r() - 0.5) * 60;
    const dry = r() < 0.3, t = r();
    g.fillStyle = dry ? `rgb(${135 + t * 50},${122 + t * 40},${78 + t * 30})` : `rgb(${58 + t * 50},${82 + t * 45},${30 + t * 22})`;
    g.beginPath(); g.moveTo(x0 - w, S);
    g.quadraticCurveTo(x0 - w * 0.6 + bend * 0.3, S - h * 0.55, x0 + bend, S - h);
    g.quadraticCurveTo(x0 + w * 0.6 + bend * 0.3, S - h * 0.55, x0 + w, S);
    g.closePath(); g.fill();
  }
  return c;
}

function fernCanvas(seed) {
  const W = 128, H = 512, r = rng(seed); const [c, g] = cnv(W, H);
  const cx = W / 2;
  // pinnae: pairs along the rachis, longest around 35 %, tapering to the tip
  for (let k = 0; k < 26; k++) {
    const t = 0.1 + (k / 26) * 0.88; const y = H - t * H;
    const L = (W * 0.47) * Math.pow(Math.sin(Math.PI * Math.min(1, (t - 0.05) / 0.98)), 0.75) * (t < 0.2 ? 0.6 + t * 2 : 1);
    for (const s of [-1, 1]) {
      const ang = (0.42 + t * 0.25) * s; // tilt up toward tip
      const tone = 0.85 + r() * 0.3;
      g.fillStyle = `rgb(${(62 + t * 40) * tone | 0},${(104 + t * 40) * tone | 0},${(34 + t * 10) * tone | 0})`;
      const n = Math.max(3, (L / 5) | 0);
      for (let j = 0; j < n; j++) {
        const q = j / n, px = cx + s * (3 + q * L), py = y - q * L * Math.tan(ang * s) * 0.55;
        const lw = (1 - q * 0.75) * 4.2;
        g.beginPath(); g.ellipse(px, py, lw * 0.9, lw * 1.7, s * 0.6, 0, TAU); g.fill();
      }
    }
  }
  g.strokeStyle = '#4c6a24'; g.lineWidth = 3; g.beginPath(); g.moveTo(cx, H); g.lineTo(cx, 4); g.stroke();
  return c;
}

function endGrainCanvas(seed) {
  const S = 256, n = noiseField(seed); const [c, g] = cnv(S, S); const id = g.createImageData(S, S); const d = id.data;
  const ox = 0.5 + 0.06, oy = 0.5 - 0.04;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, dx = u - ox, dy = v - oy, rr = Math.hypot(u - 0.5, v - 0.5) * 2, rc = Math.hypot(dx, dy);
    const a = Math.atan2(dy, dx), w = fbm(n, u, v, 6, 3);
    const ring = 0.5 + 0.5 * Math.sin(rc * 120 + w * 6);
    const crack = Math.pow(Math.max(0, 1 - Math.abs(Math.sin(a * 3.0 + w * 2)) * 30), 2) * sstep(0.1, 0.5, rc);
    let R = 156, G = 136, B = 106; let k = 0.78 + ring * 0.12 + (w - 0.5) * 0.25 - crack * 0.45;
    k *= 1 - sstep(0.55, 0.95, rr) * 0.25; // weathered grey rim
    const bark = sstep(0.86, 0.92, rr);
    const i = (y * S + x) * 4;
    d[i] = (R * k) * (1 - bark) + 52 * bark; d[i + 1] = (G * k) * (1 - bark) + 40 * bark; d[i + 2] = (B * k) * (1 - bark) + 30 * bark; d[i + 3] = 255;
  }
  g.putImageData(id, 0, 0); return c;
}

function rockCanvas(seed) {
  const S = 256, n = noiseField(seed), n2 = noiseField(seed + 1); const [c, g] = cnv(S, S); const id = g.createImageData(S, S); const d = id.data; const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, f = fbm(n, u, v, 4, 5), sp = n2(x * 0.7, y * 0.7, 179) > 0.86 ? 1 : 0;
    const lich = sstep(0.6, 0.7, fbm(n2, u, v, 3, 4));
    let k = 0.42 + f * 0.42 - sp * 0.12;
    const i = (y * S + x) * 4;
    d[i] = (118 * k) * (1 - lich * 0.5) + lich * 0.5 * 150; d[i + 1] = (112 * k) * (1 - lich * 0.5) + lich * 0.5 * 156; d[i + 2] = (104 * k) * (1 - lich * 0.5) + lich * 0.5 * 120; d[i + 3] = 255;
    H[y * S + x] = f + sp * 0.05;
  }
  g.putImageData(id, 0, 0); return { map: c, normal: heightToNormal(H, S, S, 5) };
}

function mapCanvas(seed) {
  const W = 512, H = 384, r = rng(seed), n = noiseField(seed); const [c, g] = cnv(W, H);
  g.fillStyle = '#ece4cf'; g.fillRect(0, 0, W, H);
  // land use
  g.fillStyle = '#c7d9ad';
  for (let i = 0; i < 5; i++) { g.beginPath(); const x = r() * W, y = r() * H; g.ellipse(x, y, 30 + r() * 50, 20 + r() * 40, r() * 3, 0, TAU); g.fill(); }
  // street grid (two rotated districts)
  for (const [ang, ox, oy, sp] of [[0.12, 0, 0, 26], [-0.5, W * 0.55, H * 0.1, 22]]) {
    g.save(); g.translate(ox, oy); g.rotate(ang); g.strokeStyle = '#ffffff'; g.lineWidth = 3;
    for (let k = -20; k < 30; k++) { g.beginPath(); g.moveTo(k * sp, -400); g.lineTo(k * sp, 800); g.stroke(); g.beginPath(); g.moveTo(-400, k * sp); g.lineTo(900, k * sp); g.stroke(); }
    g.restore();
  }
  // river
  g.strokeStyle = '#8fb6d3'; g.lineWidth = 16; g.lineCap = 'round'; g.beginPath(); g.moveTo(-10, H * 0.72);
  g.bezierCurveTo(W * 0.3, H * 0.55, W * 0.45, H * 0.95, W + 10, H * 0.62); g.stroke();
  // main roads
  g.strokeStyle = '#e8b867'; g.lineWidth = 6;
  g.beginPath(); g.moveTo(0, H * 0.3); g.bezierCurveTo(W * 0.4, H * 0.2, W * 0.6, H * 0.5, W, H * 0.4); g.stroke();
  g.beginPath(); g.moveTo(W * 0.35, 0); g.lineTo(W * 0.48, H); g.stroke();
  // dashed route between pins
  const pins = [[0.22, 0.34], [0.47, 0.46], [0.66, 0.28], [0.78, 0.66], [0.32, 0.7], [0.58, 0.8]];
  g.setLineDash([8, 6]); g.strokeStyle = '#d9542c'; g.lineWidth = 3; g.beginPath();
  pins.slice(0, 4).forEach(([x, y], i) => (i ? g.lineTo(x * W, y * H) : g.moveTo(x * W, y * H))); g.stroke(); g.setLineDash([]);
  const pc = ['#e2553a', '#7a4fd6', '#e2553a', '#f0a020', '#2e9bd6', '#e2553a'];
  pins.forEach(([x, y], i) => {
    const px = x * W, py = y * H;
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.beginPath(); g.ellipse(px + 3, py + 2, 7, 3, 0, 0, TAU); g.fill();
    g.fillStyle = pc[i]; g.beginPath(); g.moveTo(px, py); g.bezierCurveTo(px - 13, py - 16, px - 11, py - 30, px, py - 30); g.bezierCurveTo(px + 11, py - 30, px + 13, py - 16, px, py); g.fill();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(px, py - 20, 4.5, 0, TAU); g.fill();
  });
  // paper: fade, creases, grime
  const id = g.getImageData(0, 0, W, H), d = id.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H, f = fbm(n, u, v, 4, 4);
    const crease = Math.max(0, 1 - Math.abs(u - 0.5) * 140) * 0.12 + Math.max(0, 1 - Math.abs(v - 0.5) * 140) * 0.1;
    const edge = sstep(0.42, 0.5, Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)));
    const k = 0.9 + f * 0.12 - crease - edge * 0.12; const i = (y * W + x) * 4;
    d[i] = Math.min(255, d[i] * k * 0.98 + 6); d[i + 1] = Math.min(255, d[i + 1] * k * 0.96 + 5); d[i + 2] = d[i + 2] * k * 0.88;
  }
  g.putImageData(id, 0, 0);
  return c;
}

function burlapCanvas(seed) {
  const S = 256, n = noiseField(seed); const [c, g] = cnv(S, S); const id = g.createImageData(S, S); const d = id.data; const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const wx = Math.sin(x * TAU / 6) * 0.5 + 0.5, wy = Math.sin(y * TAU / 6) * 0.5 + 0.5;
    const over = ((Math.floor(x / 6) + Math.floor(y / 6)) % 2) ? wx : wy;
    const f = fbm(n, x / S, y / S, 8, 3);
    const k = 0.55 + over * 0.35 + (f - 0.5) * 0.3; const i = (y * S + x) * 4;
    const kk = 0.75 + (k - 0.75) * 0.45; d[i] = 172 * kk; d[i + 1] = 142 * kk; d[i + 2] = 100 * kk; d[i + 3] = 255; H[y * S + x] = over;
  }
  g.putImageData(id, 0, 0); return { map: c, normal: heightToNormal(H, S, S, 1.5) };
}

function wickerCanvas(seed) {
  const S = 256, n = noiseField(seed); const [c, g] = cnv(S, S); const id = g.createImageData(S, S); const d = id.data; const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const row = Math.floor(y / 10), cell = Math.floor((x + (row % 2) * 8) / 16);
    const vy = Math.sin(((y % 10) / 10) * Math.PI), over = (cell + row) % 2 ? 1 : 0.65;
    const post = Math.max(0, 1 - Math.abs(((x + (row % 2) * 8) % 16) - 8) / 2.2) * 0.4;
    const f = fbm(n, x / S, y / S, 8, 3);
    const k = (0.45 + vy * 0.55 * over) * (0.85 + f * 0.3) - post * 0.15; const i = (y * S + x) * 4;
    d[i] = 186 * k; d[i + 1] = 142 * k; d[i + 2] = 86 * k; d[i + 3] = 255; H[y * S + x] = vy * over;
  }
  g.putImageData(id, 0, 0); return { map: c, normal: heightToNormal(H, S, S, 2) };
}

function tartanCanvas() {
  const S = 256; const [c, g] = cnv(S, S);
  g.fillStyle = '#7a1f1c'; g.fillRect(0, 0, S, S);
  const band = (p, w, col, a) => { g.fillStyle = col; g.globalAlpha = a; g.fillRect(p, 0, w, S); g.fillRect(0, p, S, w); };
  band(20, 40, '#1f3a2a', 0.7); band(140, 40, '#1f3a2a', 0.7); band(96, 8, '#d9b24a', 0.6); band(220, 8, '#d9b24a', 0.6); band(64, 4, '#101010', 0.5); band(190, 4, '#101010', 0.5);
  g.globalAlpha = 0.12; for (let y = 0; y < S; y += 2) { g.fillStyle = y % 4 ? '#000' : '#fff'; g.fillRect(0, y, S, 1); }
  g.globalAlpha = 1; return c;
}

function enamelCanvas(base, speck, rim) {
  const W = 64, H = 256, r = rng(3); const [c, g] = cnv(W, H);
  g.fillStyle = base; g.fillRect(0, 0, W, H);
  if (speck) { g.fillStyle = speck; for (let i = 0; i < 260; i++) { g.globalAlpha = 0.5 + r() * 0.5; g.fillRect(r() * W, r() * H, 1 + r(), 1 + r()); } }
  g.globalAlpha = 1;
  // chips (dark iron showing through)
  g.fillStyle = '#1b1a1c'; for (let i = 0; i < 6; i++) { g.beginPath(); g.ellipse(r() * W, r() * H, 1 + r() * 2.5, 1 + r() * 2, 0, 0, TAU); g.fill(); }
  return c;
}

function markerCanvas(color) { // painted trail mark: white / colour / white
  const [c, g] = cnv(32, 64); const r = rng(9);
  g.fillStyle = '#e9e6dc'; g.fillRect(0, 0, 32, 64); g.fillStyle = color; g.fillRect(0, 21, 32, 22);
  for (let i = 0; i < 40; i++) { g.fillStyle = 'rgba(90,70,50,0.35)'; g.fillRect(r() * 32, r() * 64, 1 + r() * 2, 1 + r() * 2); }
  return c;
}

// --------------------------------------------------------------------------- sign atlas
// 512x1024, 8 rows of 512x128 board faces. rows: 0 '</>' carved, 1 '<mt/>' carved, 2 green mark, 3 blue mark,
// 4 yellow mark, 5 plain, 6 red mark, 7 plain.
const ROWS = 8;
function signAtlas(wood, woodB) {
  const W = 512, RH = 128, H = RH * ROWS; const [c, g] = cnv(W, H);
  for (let i = 0; i < ROWS; i++) g.drawImage(i % 2 ? woodB : wood, 0, 0, wood.width, wood.height, 0, i * RH, W, RH);
  const id0 = g.getImageData(0, 0, W, H); const base = id0.data;
  const Hh = new Float32Array(W * H); for (let i = 0; i < W * H; i++) Hh[i] = lum(base, i * 4) * 0.35;
  const carve = (row, text, size) => {
    const [mc, mg] = cnv(W, RH); mg.fillStyle = '#fff'; mg.font = `bold ${size}px "Courier New", Courier, monospace`; mg.textAlign = 'center'; mg.textBaseline = 'middle';
    mg.fillText(text, W * 0.53, RH * 0.54); const m = mg.getImageData(0, 0, W, RH).data;
    const M = (x, y) => (x < 0 || y < 0 || x >= W || y >= RH) ? 0 : m[(y * W + x) * 4 + 3] / 255;
    const id = g.getImageData(0, row * RH, W, RH), d = id.data;
    for (let y = 0; y < RH; y++) for (let x = 0; x < W; x++) {
      const a = M(x, y); if (a <= 0) continue;
      const top = a * (1 - M(x, y - 4)), bot = a * (1 - M(x, y + 4)), lft = a * (1 - M(x - 3, y));
      const i = (y * W + x) * 4; const k = 0.8 - top * 0.45 - lft * 0.15 + bot * 0.25;
      d[i] = d[i] * (1 - a) + 212 * k * a; d[i + 1] = d[i + 1] * (1 - a) + 186 * k * a; d[i + 2] = d[i + 2] * (1 - a) + 140 * k * a;
      Hh[(row * RH + y) * W + x] -= a * 0.9;
    }
    g.putImageData(id, 0, row * RH);
  };
  const mark = (row, col) => {
    const y0 = row * RH; const x0 = W * 0.06;
    g.fillStyle = '#e6e2d6'; g.fillRect(x0, y0 + RH * 0.16, 64, RH * 0.68);
    g.fillStyle = col; g.fillRect(x0 + 22, y0 + RH * 0.16, 20, RH * 0.68);
    const r = rng(row); for (let i = 0; i < 90; i++) { g.fillStyle = 'rgba(80,60,40,0.45)'; g.fillRect(x0 + r() * 64, y0 + RH * 0.16 + r() * RH * 0.68, 1 + r() * 3, 1 + r() * 2); }
  };
  carve(0, '</>', 92); carve(1, '<mt/>', 74);
  mark(2, '#2f8a3c'); mark(3, '#2b5fb8'); mark(4, '#e2b822'); mark(6, '#c0322b');
  // lichen spots
  const r = rng(77); for (let i = 0; i < 160; i++) { g.fillStyle = `rgba(${150 + r() * 40},${165 + r() * 30},${120 + r() * 20},${0.25 + r() * 0.3})`; g.beginPath(); g.arc(r() * W, r() * H, 1 + r() * 4, 0, TAU); g.fill(); }
  return { map: c, normal: heightToNormal(Hh, W, H, 4) };
}

// =====================================================================================================
// kit: shared textures + materials (built once per ctx)
// =====================================================================================================
const ALL_MODELS = ['rock_moss_set_01', 'rock_moss_set_02', 'tree_stump_01', 'tree_stump_02', 'shrub_02', 'dry_branches_medium_01', 'wooden_crate_01', 'wooden_barrels_01', 'wine_barrel_01', 'wooden_table_02', 'handsaw_wood'];
/** load the shared kit and all models this place needs in parallel (one network round instead of many) */
async function prep(ctx, models) { const [K] = await Promise.all([kit(ctx), ...models.map((m) => ctx.loadModel(m))]); return K; }
async function kit(ctx) {
  if (ctx.__campKit) return ctx.__campKit;
  ctx.__campKit = (async () => {
    const [lad, ladN, br, brN] = await Promise.all([
      img('models/wooden_ladder/wooden_ladder_diff.jpg'), img('models/wooden_ladder/wooden_ladder_nor_gl.jpg'),
      img('models/dry_branches_medium_01/dry_branches_medium_01_diff.jpg'), img('models/dry_branches_medium_01/dry_branches_medium_01_nor_gl.jpg'),
    ]);
    const K = { ctx, mats: new Map() };
    const std = (o) => new THREE.MeshStandardMaterial(o);
    // weathered planks: crop of the ladder's plank (grain along v); 1 tile = 0.2 m x 1.2 m
    const woodC = crop(lad, 150, 40, 78, 460, 128, 512), woodN = cropNormal(ladN, 150, 40, 78, 460, 128, 512);
    const woodBC = crop(lad, 235, 60, 83, 440, 128, 512);
    K.wood = std({ map: ctex(woodC, { wrap: THREE.MirroredRepeatWrapping }), normalMap: ctex(woodN, { srgb: false, wrap: THREE.MirroredRepeatWrapping }), roughness: 0.92, color: '#d8d2c8' });
    K.woodWarm = std({ map: K.wood.map, normalMap: K.wood.normalMap, roughness: 0.85, color: '#e8c9a0' });
    // bark: crop of the dry-branch texture; 1 tile = 0.35 m around x 0.9 m along
    const barkC = crop(br, 292, 200, 104, 270, 128, 320), barkN = crop(brN, 292, 200, 104, 270, 128, 320);
    K.bark = std({ map: ctex(barkC, { wrap: THREE.MirroredRepeatWrapping }), normalMap: ctex(barkN, { srgb: false, wrap: THREE.MirroredRepeatWrapping }), roughness: 0.95, normalScale: new THREE.Vector2(1.4, 1.4) });
    K.char = std({ map: K.bark.map, normalMap: K.bark.normalMap, color: '#3a3430', roughness: 1 });
    K.endGrain = std({ map: ctex(endGrainCanvas(5)), roughness: 0.9 });
    // signs
    const atl = signAtlas(crop(lad, 150, 40, 78, 460, 512, 128, true), crop(lad, 235, 60, 83, 440, 512, 128, true));
    K.sign = std({ map: ctex(atl.map, { wrap: THREE.ClampToEdgeWrapping }), normalMap: ctex(atl.normal, { srgb: false, wrap: THREE.ClampToEdgeWrapping }), roughness: 0.9, color: '#ddd6ca' });
    // fabric (tinted per colour)
    const fab = fabricCanvas(11); K.fabMap = ctex(fab.map); K.fabNor = ctex(fab.normal, { srgb: false });
    K.fabric = (color, rough = 0.88) => { const k = 'fab' + color; if (!K.mats.has(k)) K.mats.set(k, std({ map: K.fabMap, normalMap: K.fabNor, normalScale: new THREE.Vector2(0.6, 0.6), color, roughness: rough, side: THREE.DoubleSide })); return K.mats.get(k); };
    K.metal = std({ color: '#3a3b3d', metalness: 0.7, roughness: 0.45 });
    K.iron = std({ color: '#2a2622', metalness: 0.6, roughness: 0.7 });
    K.rope = std({ color: '#b3a284', roughness: 1 });
    K.cord = std({ color: '#d8d2c0', roughness: 0.9 });
    const rock = rockCanvas(21);
    K.stone = std({ map: ctex(rock.map), normalMap: ctex(rock.normal, { srgb: false }), vertexColors: true, roughness: 0.9 });
    K.litter = std({ map: ctex(litterCanvas(4)), transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
    K.litter2 = std({ map: ctex(litterCanvas(8, { size: 1024, soil: [70, 58, 40] })), transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
    K.ash = std({ map: ctex(litterCanvas(6, { soil: [38, 35, 33], ash: true })), transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6 });
    K.pathMat = std({ map: ctex(litterCanvas(14, { soil: [96, 80, 60], path: true }), { wrap: THREE.MirroredRepeatWrapping }), transparent: true, depthWrite: false, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    K.grass = std({ map: ctex(grassCanvas(3)), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.9 });
    K.fern = std({ map: ctex(fernCanvas(5)), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.75 });
    K.map = std({ map: ctex(mapCanvas(3)), roughness: 0.8 });
    const bur = burlapCanvas(2); K.burlap = std({ map: ctex(bur.map), normalMap: ctex(bur.normal, { srgb: false }), roughness: 1 });
    const wic = wickerCanvas(2); K.wicker = std({ map: ctex(wic.map), normalMap: ctex(wic.normal, { srgb: false }), roughness: 0.9, side: THREE.DoubleSide });
    K.tartan = std({ map: ctex(tartanCanvas()), roughness: 1, side: THREE.DoubleSide, normalMap: K.fabNor });
    K.enamelBlue = std({ map: ctex(enamelCanvas('#2c4a7a', '#e8eef5')), roughness: 0.35, metalness: 0.1 });
    K.enamelWhite = std({ color: '#e9e6dd', roughness: 0.3 });
    K.enamelRim = std({ color: '#1f3e6e', roughness: 0.3 });
    K.markerGreen = std({ map: ctex(markerCanvas('#2f8a3c')), roughness: 0.8 });
    K.banana = std({ vertexColors: true, roughness: 0.55 });
    K.fruit = std({ vertexColors: true, roughness: 0.45 });
    K.foam = std({ color: '#3d6f8e', roughness: 0.9 });
    K.bulb = std({ color: '#fff2da', emissive: '#ffb45a', emissiveIntensity: 0.5, roughness: 0.25 });
    K.glass = std({ color: '#cfd8d6', roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.45 });
    K.dark = std({ color: '#141312', roughness: 1 });
    return K;
  })();
  return ctx.__campKit;
}

// =====================================================================================================
// geometry builders
// =====================================================================================================
function flipWinding(g) { const p = g.attributes.position; for (const k in g.attributes) { const a = g.attributes[k]; for (let i = 0; i < a.count; i += 3) for (let c = 0; c < a.itemSize; c++) { const t = a.array[(i + 1) * a.itemSize + c]; a.array[(i + 1) * a.itemSize + c] = a.array[(i + 2) * a.itemSize + c]; a.array[(i + 2) * a.itemSize + c] = t; } a.needsUpdate = true; } return g; }
function mesh(geo, mat, cast = true, recv = true) { const m = new THREE.Mesh(geo, mat); m.castShadow = cast; m.receiveShadow = recv; return m; }
function put(o, x, y, z, ry = 0, s = 1) { o.position.set(x, y, z); o.rotation.y = ry; if (s !== 1) o.scale.setScalar(s); return o; }
function scaleUV(geo, su, sv) { const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv); return geo; }

/** cylinder between two points */
function rod(a, b, r0, r1 = r0, seg = 6, mat) {
  const d = new THREE.Vector3().subVectors(b, a), L = d.length();
  const g = new THREE.CylinderGeometry(r1, r0, L, seg, 1, false); g.translate(0, L / 2, 0);
  const m = mesh(g, mat); m.position.copy(a); m.quaternion.setFromUnitVectors(V3(0, 1, 0), d.normalize()); return m;
}
/** thin rope/wire through points */
function ropeMesh(pts, r, mat, seg) {
  const c = new THREE.CatmullRomCurve3(pts); const g = new THREE.TubeGeometry(c, seg || Math.max(4, pts.length * 3), r, 4, false);
  return mesh(g, mat, false, true);
}
function catenary(a, b, sag, n = 10) { const p = []; for (let i = 0; i <= n; i++) { const t = i / n; const v = new THREE.Vector3().lerpVectors(a, b, t); v.y -= sag * 4 * t * (1 - t); p.push(v); } return p; }

/** irregular log along Y (centred), bark side + end-grain caps. returns Group */
function logMesh(K, len, r, seed = 1, { barkMat, capMat, seg = 14, lseg = 5, bend = 0.02 } = {}) {
  const R = rng(seed), n = noiseField(seed);
  const pos = [], uv = [], idx = [];
  const ring = [];
  for (let j = 0; j <= lseg; j++) {
    const v = j / lseg, y = (v - 0.5) * len, bx = Math.sin(v * Math.PI) * bend * len, row = [];
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * TAU; const k = 1 + (n((i % seg) / seg * 8, v * 3, 8) - 0.5) * 0.14 + (j === 0 || j === lseg ? -0.02 : 0);
      const x = Math.cos(a) * r * k + bx, z = Math.sin(a) * r * k;
      pos.push(x, y, z); uv.push((i / seg) * (TAU * r / 0.35), v * len / 0.9); row.push([x, y, z]);
    }
    ring.push(row);
  }
  for (let j = 0; j < lseg; j++) for (let i = 0; i < seg; i++) { const a = j * (seg + 1) + i, b = a + seg + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const side = new THREE.BufferGeometry(); side.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); side.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); side.setIndex(idx); side.computeVertexNormals();
  // caps
  const cp = [], cu = [], ci = [];
  for (const [j, s] of [[0, -1], [lseg, 1]]) {
    const base = cp.length / 3; const row = ring[j]; let cx = 0, cz = 0; row.slice(0, seg).forEach((p) => { cx += p[0]; cz += p[2]; }); cx /= seg; cz /= seg;
    cp.push(cx, row[0][1] + s * r * 0.03, cz); cu.push(0.5, 0.5);
    for (let i = 0; i <= seg; i++) { const p = row[i]; cp.push(p[0], p[1], p[2]); const a = (i / seg) * TAU; cu.push(0.5 + Math.cos(a) * 0.5 * s, 0.5 + Math.sin(a) * 0.5); }
    for (let i = 0; i < seg; i++) s > 0 ? ci.push(base, base + 2 + i, base + 1 + i) : ci.push(base, base + 1 + i, base + 2 + i);
  }
  const caps = new THREE.BufferGeometry(); caps.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3)); caps.setAttribute('uv', new THREE.Float32BufferAttribute(cu, 2)); caps.setIndex(ci); caps.computeVertexNormals();
  const g = new THREE.Group(); g.add(mesh(side, barkMat || K.bark), mesh(caps, capMat || K.endGrain));
  return g;
}
/** lying log: axis along X */
function lyingLog(K, len, r, seed, opts) { const g = logMesh(K, len, r, seed, opts); g.rotation.z = Math.PI / 2; const w = new THREE.Group(); w.add(g); return w; }

/** weathered plank box: w (x) h (y) d (z), grain along `axis` ('x'|'y'|'z') */
function plank(K, w, h, d, axis = 'x', mat, seed = 1) {
  const g = new THREE.BoxGeometry(w, h, d, axis === 'x' ? 3 : 1, axis === 'y' ? 3 : 1, axis === 'z' ? 3 : 1);
  const p = g.attributes.position, nrm = g.attributes.normal, uv = g.attributes.uv, R = rng(seed);
  const off = R() * 3, off2 = R() * 3;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i));
    const coords = ax > 0.5 ? [z, y] : ay > 0.5 ? [x, z] : [x, y];
    const names = ax > 0.5 ? ['z', 'y'] : ay > 0.5 ? ['x', 'z'] : ['x', 'y'];
    let U, Vv;
    if (names[0] === axis) { Vv = coords[0]; U = coords[1]; } else if (names[1] === axis) { Vv = coords[1]; U = coords[0]; } else { U = coords[0]; Vv = coords[1]; }
    uv.setXY(i, U / 0.2 + off, Vv / 1.2 + off2);
  }
  // subtle warp so nothing is perfectly straight
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i); const t = axis === 'x' ? x / w : axis === 'y' ? y / h : z / d; p.setY(i, y + Math.sin(t * Math.PI + 0.5) * 0.004 * (R() * 0.5 + 0.75)); }
  g.computeVertexNormals();
  return mesh(g, mat || K.wood);
}

/** arrow board from the sign atlas: length L, height h, thickness t, row (atlas), pointing +x */
function arrowBoard(K, L, h, t, row, { arrow = true, tail = true, backRow = 5, dir = 1 } = {}) {
  const s = new THREE.Shape(); const hx = L / 2, hy = h / 2, tip = arrow ? h * 0.55 : 0, notch = tail ? h * 0.22 : 0, d = dir < 0 ? -1 : 1;
  const P = [[-hx, -hy], [hx - tip, -hy], [hx, 0], [hx - tip, hy], [-hx, hy], [-hx + notch, 0]].map(([x, y]) => [x * d, y]);
  if (d < 0) P.reverse();
  s.moveTo(P[0][0], P[0][1]); for (let i = 1; i < P.length; i++) s.lineTo(P[i][0], P[i][1]); s.lineTo(P[0][0], P[0][1]);
  const g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.005, bevelSegments: 1, steps: 1 });
  g.translate(0, 0, -t / 2);
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv, RH = 1 / ROWS;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), nz = n.getZ(i);
    const u = (x + hx) / L, vv = (y + hy) / h;
    const r = nz > 0.7 ? row : nz < -0.7 ? backRow : backRow;
    const vy = nz > 0.7 || nz < -0.7 ? vv : 0.3 + 0.4 * ((p.getZ(i) + t / 2) / t);
    uv.setXY(i, nz < -0.7 ? 1 - u : u, 1 - (r + 1) * RH + vy * RH * 0.98 + RH * 0.01);
  }
  return mesh(g, K.sign);
}

/** superellipsoid blob (rounded box) */
function blob(w, h, d, p = 3, ws = 16, hs = 12, seed = 0, wob = 0) {
  const g = new THREE.SphereGeometry(1, ws, hs); const pos = g.attributes.position; const n = seed ? noiseField(seed) : null;
  const f = (v) => Math.sign(v) * Math.pow(Math.abs(v), 2 / p);
  for (let i = 0; i < pos.count; i++) {
    let x = f(pos.getX(i)), y = f(pos.getY(i)), z = f(pos.getZ(i));
    const k = n ? 1 + (n(x * 3 + 5, y * 3 + z * 2 + 5, 64) - 0.5) * wob : 1;
    pos.setXYZ(i, x * w / 2 * k, y * h / 2 * k, z * d / 2 * k);
  }
  g.computeVertexNormals(); return g;
}

/** procedural stone: displaced icosahedron, flattened bottom, vertex-colour soot option */
function stoneGeo(r, seed, { flat = 0.6, soot = null } = {}) {
  let g = new THREE.IcosahedronGeometry(1, 3); g.deleteAttribute('normal'); g.deleteAttribute('uv'); g = mergeVertices(g);
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  const p = g.attributes.position; const R = rng(seed);
  const ks = [0, 1, 2].map(() => V3(R() - 0.5, R() - 0.5, R() - 0.5).normalize()); const sx = 0.8 + R() * 0.5, sz = 0.8 + R() * 0.5;
  const cuts = [0, 1, 2, 3, 4].map(() => ({ n: V3(R() - 0.5, (R() - 0.3) * 0.8, R() - 0.5).normalize(), c: 0.62 + R() * 0.25 }));
  const cols = [];
  for (let i = 0; i < p.count; i++) {
    const v = V3(p.getX(i), p.getY(i), p.getZ(i));
    let k = 1 + 0.1 * Math.sin(v.dot(ks[0]) * 5 + seed) + 0.05 * Math.sin(v.dot(ks[1]) * 13) + 0.025 * Math.sin(v.dot(ks[2]) * 29 + seed);
    v.multiplyScalar(k);
    for (const c of cuts) { const d = v.dot(c.n); if (d > c.c) v.addScaledVector(c.n, -(d - c.c) * 0.92); }
    v.multiplyScalar(r); v.x *= sx; v.z *= sz; v.y *= flat; if (v.y < -r * 0.25) v.y = -r * 0.25 - (v.y + r * 0.25) * 0.1;
    p.setXYZ(i, v.x, v.y, v.z);
    let c = 0.85 + R() * 0.15; if (soot) { const s = Math.max(0, v.clone().normalize().dot(soot)) * 0.95 + (v.y < 0 ? 0.2 : 0); c *= 1 - Math.min(0.6, s * 0.65); }
    cols.push(c, c * 0.98, c * 0.95);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  // spherical uv
  const uv = g.attributes.uv; for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i); uv.setXY(i, Math.atan2(z, x) / TAU * 2 + 0.5, y / (r * 2) + 0.5); }
  g.computeVertexNormals(); return g;
}

function decal(mat, w, d, x, z, ry = 0, y = 0.012) { const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2); const m = mesh(g, mat, false, true); m.position.set(x, y, z); m.rotation.y = ry; m.renderOrder = -1; return m; }

// --------------------------------------------------------------------------- foliage (instanced, wind)
function windify(mat, uT, amp, key, noFlip = false) {
  const m = mat.clone();
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uWindT = uT;
    if (noFlip) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n  normal = normalize(vNormal);');
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uWindT;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        { vec2 ip = vec2(instanceMatrix[3].x, instanceMatrix[3].z); float hh = max(transformed.y, 0.0);
          float w = sin(uWindT * 1.3 + ip.x * 0.7 + ip.y * 0.5) + 0.5 * sin(uWindT * 2.9 + ip.x * 1.9 + transformed.x * 3.0);
          transformed.x += w * ${amp.toFixed(4)} * hh * hh; transformed.z += w * ${(amp * 0.5).toFixed(4)} * hh * hh; }
      #endif`);
  };
  m.customProgramCacheKey = () => 'wind' + key;
  return m;
}
function tuftGeo() {
  const parts = [];
  for (let i = 0; i < 3; i++) {
    const g = new THREE.PlaneGeometry(0.5, 0.4, 1, 2); g.translate(0, 0.2, 0);
    const p = g.attributes.position; for (let k = 0; k < p.count; k++) { const y = p.getY(k); p.setZ(k, p.getZ(k) + y * y * 0.6); }
    g.rotateY((i / 3) * Math.PI + 0.3);
    parts.push(g);
  }
  const g = mergeGeometries(parts);
  const n = g.attributes.normal; for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0); // soft, sky-lit look
  return g;
}
function fernGeo(seed, fronds = 8) {
  const R = rng(seed), parts = [];
  for (let f = 0; f < fronds; f++) {
    const L = 0.55 + R() * 0.35, W = 0.34 * L / 0.75, pitch = 0.55 + R() * 0.5, droop = 0.5 + R() * 0.35;
    const g = new THREE.PlaneGeometry(W, 1, 2, 8); const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), s = p.getY(i) + 0.5; // 0..1 along
      const a = pitch - droop * s * s * 1.6;
      // integrate a simple arc
      const y = Math.sin(pitch) * s * L - droop * s * s * L * 0.55;
      const z = Math.cos(pitch) * s * L + s * s * L * 0.25;
      p.setXYZ(i, x * (1 - s * 0.15), y + (Math.abs(x) < 0.01 ? 0.025 : -Math.abs(x) * 0.15) * Math.sin(s * Math.PI) + a * 0, z);
    }
    g.computeVertexNormals();
    g.rotateY((f / fronds) * TAU + R() * 0.5);
    parts.push(g);
  }
  return mergeGeometries(parts);
}
function instanced(geo, mat, items, { cast = false, colors = null } = {}) {
  const m = new THREE.InstancedMesh(geo, mat, items.length); const o = new THREE.Object3D(); const c = new THREE.Color();
  items.forEach((it, i) => { o.position.set(it.x, it.y || 0, it.z); o.rotation.set(it.rx || 0, it.ry || 0, it.rz || 0); o.scale.setScalar(it.s || 1); o.updateMatrix(); m.setMatrixAt(i, o.matrix); if (colors) m.setColorAt(i, c.set(colors[i % colors.length]).multiplyScalar(it.k || 1)); });
  m.castShadow = cast; m.receiveShadow = true; m.computeBoundingSphere(); return m;
}

// =====================================================================================================
// batching: merge all static meshes per material (draw-call budget)
// =====================================================================================================
function cleanGeo(g, mat) {
  let o = g.index ? g.toNonIndexed() : g.clone();
  const keep = ['position', 'normal', 'uv']; if (mat.vertexColors) keep.push('color');
  for (const k of Object.keys(o.attributes)) if (!keep.includes(k)) o.deleteAttribute(k);
  if (!o.attributes.normal) o.computeVertexNormals();
  if (!o.attributes.uv) o.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(o.attributes.position.count * 2), 2));
  if (mat.vertexColors && !o.attributes.color) o.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(o.attributes.position.count * 3).fill(1), 3));
  o.clearGroups(); o.morphAttributes = {};
  return o;
}
function flatten(root) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), m = new THREE.Matrix4();
  const buckets = new Map(), rm = [];
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.userData.fx || o.userData.keep || Array.isArray(o.material) || o.material.isShaderMaterial) return;
    const key = o.material.uuid + (o.castShadow ? 'c' : '') + (o.receiveShadow ? 'r' : '') + '|' + o.renderOrder;
    let b = buckets.get(key); if (!b) buckets.set(key, (b = { mat: o.material, cast: o.castShadow, recv: o.receiveShadow, ro: o.renderOrder, geos: [] }));
    const g = cleanGeo(o.geometry, o.material); m.multiplyMatrices(inv, o.matrixWorld); g.applyMatrix4(m); b.geos.push(g); rm.push(o);
  });
  rm.forEach((o) => o.parent.remove(o));
  for (const b of buckets.values()) {
    const g = mergeGeometries(b.geos); if (!g) continue;
    const me = new THREE.Mesh(g, b.mat); me.castShadow = b.cast; me.receiveShadow = b.recv; me.renderOrder = b.ro; root.add(me);
  }
  // prune empty groups
  const empty = []; root.traverse((o) => { if (o !== root && o.type === 'Group' && o.children.length === 0) empty.push(o); }); empty.forEach((o) => o.parent && o.parent.remove(o));
}

/** pick child meshes of a Poly Haven model by name and re-centre them at the origin (x/z), ground at y=0 */
async function part(ctx, model, name, { recentre = true } = {}) {
  const s = await ctx.loadModel(model); const o = name ? s.getObjectByName(name) : s;
  const g = new THREE.Group(); const c = o.clone(true); c.position.set(0, 0, 0); if (!name) c.rotation.set(0, 0, 0);
  c.updateMatrixWorld(true);
  if (recentre) { const bb = new THREE.Box3().setFromObject(c); c.position.x -= (bb.min.x + bb.max.x) / 2; c.position.z -= (bb.min.z + bb.max.z) / 2; c.position.y -= bb.min.y; }
  g.add(c); return g;
}

// stats hook for the bench: ?campstats=1 hides everything but the place so the overlay counts only us
function statsHook(group) {
  let done = false;
  return () => {
    if (done) return; done = true;
    if (typeof location === 'undefined' || !/campstats=1/.test(location.search) || !group.parent) return;
    group.parent.children.forEach((o) => { if (o !== group && !o.isLight) o.visible = false; });
    let tris = 0, calls = 0, casters = 0;
    group.traverse((o) => { if (!o.isMesh || !o.visible) return; const g = o.geometry; const n = (g.index ? g.index.count : g.attributes.position.count) / 3; const k = o.isInstancedMesh ? o.count : (g.isInstancedBufferGeometry ? g.instanceCount : 1); tris += n * k; calls++; if (o.castShadow) casters++; });
    document.body.dataset.camps = `main-pass tris ${Math.round(tris)} calls ${calls} (shadow casters ${casters})`;
  };
}

// =====================================================================================================
// prop builders
// =====================================================================================================
function ridgeTent(K, { L = 2.6, W = 2.1, H = 1.5, wall = 0.28, color = '#6f7350', seed = 1, open = true, inner = '#7a2a22' } = {}) {
  const g = new THREE.Group(), R = rng(seed), fab = K.fabric(color);
  const nu = 20, nv = 9;
  const panel = (fn, nu_, nv_) => {
    const pos = [], uv = [], idx = [];
    for (let j = 0; j <= nv_; j++) for (let i = 0; i <= nu_; i++) { const p = fn(i / nu_, j / nv_); pos.push(p.x, p.y, p.z); uv.push(p.tu, p.tv); }
    for (let j = 0; j < nv_; j++) for (let i = 0; i < nu_; i++) { const a = j * (nu_ + 1) + i, b = a + nu_ + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(idx); geo.computeVertexNormals();
    return mesh(geo, fab, true, true);
  };
  const ph = R() * 10;
  for (const s of [-1, 1]) {
    const nOut = V3(s * (H - wall), W / 2, 0).normalize();
    g.add(panel((u, v) => {
      const z = (u - 0.5) * L;
      const scal = 0.05 * Math.abs(Math.sin(u * TAU));
      const ry = H - 0.04 * Math.sin(Math.PI * u);
      const ex = s * W / 2, ey = wall + scal;
      const p = V3(ex * v, ry + (ey - ry) * v, z);
      const sag = 0.06 * Math.sin(Math.PI * v) * (0.45 + 0.55 * Math.abs(Math.sin(u * TAU)));
      const wr = 0.012 * Math.sin(u * 34 + v * 9 * s + ph) * Math.sin(Math.PI * v) * (0.4 + Math.abs(Math.cos(u * TAU)));
      p.addScaledVector(nOut, -sag + wr);
      p.tu = z / 1.2; p.tv = p.y / 1.6; return p;
    }, nu, nv));
    // side walls (eave -> ground)
    g.add(panel((u, v) => {
      const z = (u - 0.5) * L; const scal = 0.05 * Math.abs(Math.sin(u * TAU));
      const y = (wall + scal) * (1 - v) - 0.02 * v; const x = s * (W / 2 + 0.05 * v + 0.015 * Math.sin(Math.PI * v));
      const p = V3(x, y, z); p.tu = z / 1.2; p.tv = Math.max(0, y) / 1.6; return p;
    }, nu, 2));
  }
  // gables: back closed, front with one flap open
  const gable = (zs, x0, x1, bulge) => panel((u, v) => {
    const y = v * H; const half = y < wall ? W / 2 : (W / 2) * (H - y) / (H - wall);
    const xn = x0 + (x1 - x0) * u; const x = xn * half;
    const p = V3(x, y - 0.02, zs * (L / 2) + zs * bulge * Math.sin(Math.PI * v) * Math.sin(Math.PI * u));
    p.tu = x / 1.2; p.tv = Math.max(0, y) / 1.6; return p;
  }, 8, 8);
  g.add(gable(-1, -1, 1, 0.03));
  if (open) {
    g.add(gable(1, -1, 0.02, 0.04));
    // rolled-back flap: a fabric roll from the apex down to the right side of the door
    const a = V3(0.03, H - 0.06, L / 2 + 0.03), b = V3(W / 2 - 0.06, 0.22, L / 2 + 0.06);
    const roll = rod(a, b, 0.055, 0.075, 8, fab); g.add(roll);
    g.add(ropeMesh([V3(W / 2 - 0.1, 0.5, L / 2 + 0.11), V3(W / 2 - 0.04, 0.55, L / 2 + 0.05), V3(W / 2 + 0.01, 0.6, L / 2)], 0.006, K.cord));
    // interior: groundsheet, sleeping bag, dark back
    const floor = new THREE.PlaneGeometry(W - 0.1, L - 0.1); floor.rotateX(-Math.PI / 2); g.add(put(mesh(floor, K.dark, false, true), 0, 0.01, 0));
    const bag = mesh(blob(0.62, 0.16, 1.7, 2.6, 14, 8, seed + 3, 0.15), K.fabric(inner, 0.75)); put(bag, W * 0.18, 0.07, 0.15); bag.rotation.y = 0.08; g.add(bag);
    const bag2 = mesh(blob(0.58, 0.14, 1.6, 2.6, 14, 8, seed + 4, 0.15), K.fabric('#3d4f6a', 0.8)); put(bag2, -W * 0.2, 0.065, -0.05); g.add(bag2);
  } else g.add(gable(1, -1, 1, 0.03));
  // poles + ridge caps
  for (const zs of [-1, 1]) {
    g.add(rod(V3(0, 0, zs * (L / 2 + 0.015)), V3(0, H + 0.09, zs * (L / 2 + 0.015)), 0.013, 0.012, 6, K.metal));
    // guy from ridge end to a peg
    const peg = V3(0, 0, zs * (L / 2 + 1.15));
    g.add(ropeMesh(catenary(V3(0, H + 0.06, zs * (L / 2 + 0.02)), peg, 0.03, 6), 0.004, K.cord));
    g.add(rod(peg.clone().add(V3(0, -0.08, 0)), peg.clone().add(V3(0, 0.07, -zs * 0.03)), 0.006, 0.008, 4, K.metal));
  }
  for (const s of [-1, 1]) for (const u of [0, 0.5, 1]) {
    const z = (u - 0.5) * L * 0.98; const a = V3(s * W / 2, wall + 0.01, z); const peg = V3(s * (W / 2 + 0.75), 0, z * 1.12);
    g.add(ropeMesh(catenary(a, peg, 0.015, 5), 0.0035, K.cord));
    g.add(rod(peg.clone().add(V3(0, -0.06, 0)), peg.clone().add(V3(-s * 0.03, 0.06, 0)), 0.005, 0.007, 4, K.metal));
  }
  return g;
}

function campChair(K, { color = '#2c4436', seed = 1 } = {}) {
  const g = new THREE.Group(), fab = K.fabric(color, 0.8), M = K.metal;
  const sy = 0.44, fx = 0.26, fz = 0.23, bz = -0.22;
  const t = (a, b) => g.add(rod(a, b, 0.011, 0.011, 6, M));
  for (const s of [-1, 1]) { t(V3(s * fx, 0, fz), V3(s * fx, sy, bz)); t(V3(s * fx, 0, bz), V3(s * fx, sy, fz)); }
  t(V3(-fx, 0, fz), V3(fx, sy, fz)); t(V3(fx, 0, fz), V3(-fx, sy, fz));
  for (const s of [-1, 1]) { t(V3(s * fx, 0, bz), V3(s * (fx - 0.01), 0.95, bz - 0.17)); t(V3(s * fx, sy + 0.18, fz - 0.03), V3(s * fx, sy + 0.2, bz - 0.08)); t(V3(s * fx, sy, fz), V3(s * fx, sy + 0.18, fz - 0.03)); }
  // seat sling and back
  const sling = (fn) => { const pg = new THREE.PlaneGeometry(1, 1, 6, 6); const p = pg.attributes.position; for (let i = 0; i < p.count; i++) { const u = p.getX(i) + 0.5, v = p.getY(i) + 0.5; const q = fn(u, v); p.setXYZ(i, q.x, q.y, q.z); } pg.computeVertexNormals(); return mesh(pg, fab); };
  g.add(sling((u, v) => V3((u - 0.5) * 2 * fx, sy - 0.075 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v) - 0.02 * Math.sin(Math.PI * v), fz - v * (fz - bz))));
  g.add(sling((u, v) => V3((u - 0.5) * 2 * (fx - 0.005), sy + 0.06 + v * 0.42, bz - 0.04 - v * 0.12 - 0.035 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v))));
  for (const s of [-1, 1]) g.add(put(mesh(new THREE.BoxGeometry(0.05, 0.018, 0.3), fab), s * fx, sy + 0.2, (fz + bz) / 2 - 0.03));
  return g;
}

function backpack(K, { color = '#7a3626', seed = 1, mat = true } = {}) {
  const g = new THREE.Group(), fab = K.fabric(color, 0.75), dark = K.fabric('#2a2a2c', 0.8);
  g.add(put(mesh(blob(0.36, 0.6, 0.26, 3.2, 16, 12, seed, 0.1), fab), 0, 0.3, 0));
  g.add(put(mesh(blob(0.34, 0.13, 0.28, 2.8, 12, 8, seed + 1, 0.1), fab), 0, 0.62, 0.01));
  g.add(put(mesh(blob(0.26, 0.26, 0.09, 3, 12, 8, seed + 2, 0.08), fab), 0, 0.24, 0.15));
  for (const x of [-0.19, 0.19]) g.add(put(mesh(blob(0.07, 0.2, 0.12, 2.5, 8, 6), dark), x, 0.2, 0.02));
  for (const y of [0.18, 0.4]) g.add(put(mesh(new THREE.BoxGeometry(0.38, 0.025, 0.3), dark), 0, y, -0.002));
  for (const x of [-0.08, 0.08]) g.add(put(mesh(new THREE.BoxGeometry(0.06, 0.5, 0.02), dark), x, 0.35, -0.135));
  if (mat) { const roll = mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.56, 14), K.foam); roll.rotation.z = Math.PI / 2; put(roll, 0, 0.74, 0.0); g.add(roll); }
  return g;
}

function stringLights(K, pts, sagEach = 0.35, spacing = 0.45) {
  const g = new THREE.Group(); const sphere = new THREE.SphereGeometry(0.03, 8, 6); sphere.scale(1, 1.3, 1);
  for (let k = 0; k < pts.length - 1; k++) {
    const c = catenary(pts[k], pts[k + 1], sagEach, 14); g.add(ropeMesh(c, 0.004, K.iron, 40));
    const curve = new THREE.CatmullRomCurve3(c); const n = Math.floor(curve.getLength() / spacing);
    for (let i = 1; i < n; i++) {
      const p = curve.getPointAt(i / n);
      g.add(put(mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.04, 6), K.iron, false), p.x, p.y - 0.03, p.z));
      g.add(put(mesh(sphere, K.bulb, false, false), p.x, p.y - 0.08, p.z));
    }
  }
  return g;
}

function fireRing(K, r = 0.7, seed = 1, n = 11) {
  const g = new THREE.Group(), R = rng(seed);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + R() * 0.2, rr = r * (0.95 + R() * 0.12), s = 0.13 + R() * 0.07;
    const out = V3(Math.cos(a), 0, Math.sin(a));
    const geo = stoneGeo(s, seed * 31 + i, { flat: 0.55 + R() * 0.2, soot: out.clone().multiplyScalar(-1).add(V3(0, 0.3, 0)).normalize() });
    const m = mesh(geo, K.stone); m.position.set(out.x * rr, s * 0.3, out.z * rr); m.rotation.y = R() * TAU; g.add(m);
  }
  g.add(decal(K.ash, r * 2.3, r * 2.3, 0, 0, R() * 3, 0.018));
  return g;
}

function woodPile(K, seed = 1) {
  const g = new THREE.Group(), R = rng(seed); let k = 0;
  const rows = [[0, 4], [1, 3], [2, 2]];
  for (const [row, n] of rows) for (let i = 0; i < n; i++) {
    const r = 0.055 + R() * 0.02, x = (i - (n - 1) / 2) * 0.14, y = 0.06 + row * 0.115;
    const l = lyingLog(K, 0.5 + R() * 0.1, r, seed * 13 + k++);
    l.rotation.y = Math.PI / 2 + (R() - 0.5) * 0.12; l.position.set(x, y, (R() - 0.5) * 0.06); g.add(l);
  }
  return g;
}

function mug(K) {
  const pts = [V3(0, 0), V3(0.038, 0), V3(0.042, 0.004), V3(0.042, 0.088), V3(0.045, 0.092), V3(0.04, 0.094), V3(0.038, 0.09), V3(0.038, 0.008), V3(0, 0.008)].map((p) => new THREE.Vector2(p.x, p.y));
  const g = new THREE.Group(); g.add(mesh(new THREE.LatheGeometry(pts, 18), K.enamelWhite));
  const rim = new THREE.TorusGeometry(0.0425, 0.004, 4, 18); rim.rotateX(Math.PI / 2); g.add(put(mesh(rim, K.enamelRim), 0, 0.092, 0));
  const h = new THREE.TorusGeometry(0.025, 0.005, 5, 10, Math.PI); h.rotateZ(-Math.PI / 2); g.add(put(mesh(h, K.enamelWhite), 0.042, 0.048, 0));
  return g;
}

function kettle(K) {
  const prof = [[0, 0], [0.09, 0], [0.11, 0.01], [0.12, 0.05], [0.115, 0.1], [0.09, 0.14], [0.05, 0.155], [0.045, 0.165], [0.05, 0.17], [0, 0.18]].map(([x, y]) => new THREE.Vector2(x, y));
  const g = new THREE.Group(); g.add(mesh(new THREE.LatheGeometry(prof, 22), K.enamelBlue));
  g.add(put(mesh(new THREE.SphereGeometry(0.014, 8, 6), K.iron), 0, 0.185, 0));
  const sp = new THREE.CatmullRomCurve3([V3(0.1, 0.05, 0), V3(0.15, 0.09, 0), V3(0.19, 0.15, 0)]);
  g.add(mesh(new THREE.TubeGeometry(sp, 8, 0.014, 8), K.enamelBlue));
  const h = new THREE.TorusGeometry(0.085, 0.006, 5, 16, Math.PI); h.rotateY(Math.PI / 2); g.add(put(mesh(h, K.iron), 0, 0.16, 0));
  return g;
}

function sack(K, seed = 1, { h = 0.62, r = 0.24, lean = 0 } = {}) {
  const R = rng(seed);
  const prof = [[0, 0], [r * 0.9, 0.0], [r * 1.12, 0.07], [r * 1.15, h * 0.3], [r * 1.05, h * 0.6], [r * 0.75, h * 0.8], [r * 0.3, h * 0.9], [r * 0.16, h * 0.93], [r * 0.24, h * 1.0], [r * 0.34, h * 1.06], [0, h * 1.02]].map(([x, y]) => new THREE.Vector2(x, y));
  const geo = new THREE.LatheGeometry(prof, 24); const p = geo.attributes.position; const n = noiseField(seed);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i); const a = Math.atan2(z, x), yn = y / h;
    const k = 1 + (n(a * 3 + 8, y * 14, 64) - 0.5) * 0.4 * Math.sin(Math.PI * Math.min(1, yn * 1.1)) + (yn < 0.25 ? 0.08 * (1 - yn * 4) : 0);
    const slump = Math.sin(yn * Math.PI) * 0.06; // contents settle to one side
    p.setXYZ(i, x * k * (1 + 0.12 * Math.cos(a)) + slump, y * (1 - 0.08 * Math.cos(a) * yn), z * k * 0.78);
  }
  geo.computeVertexNormals(); scaleUV(geo, 1.6, 1.1);
  const g = new THREE.Group(); const m = mesh(geo, K.burlap); m.rotation.z = lean; g.add(m);
  const tie = new THREE.TorusGeometry(r * 0.2, 0.012, 5, 12); tie.rotateX(Math.PI / 2); const t = put(mesh(tie, K.rope), 0, h * 0.97, 0); m.add(t);
  return g;
}

function basket(K, { r = 0.24, h = 0.22 } = {}) {
  const prof = [[0, 0.005], [r * 0.78, 0.005], [r * 0.85, 0.02], [r, h], [r + 0.012, h + 0.01], [r - 0.012, h + 0.012], [r * 0.83, 0.025], [0, 0.025]].map(([x, y]) => new THREE.Vector2(x, y));
  const geo = new THREE.LatheGeometry(prof, 24); scaleUV(geo, 6, 1.5);
  const g = new THREE.Group(); g.add(mesh(geo, K.wicker));
  const hnd = new THREE.TorusGeometry(r * 0.95, 0.012, 5, 18, Math.PI); g.add(put(mesh(hnd, K.wicker), 0, h, 0));
  return g;
}

function fruitGeo(seed, count, area, color) { // apples etc (vertex colours)
  const R = rng(seed), parts = [];
  for (let i = 0; i < count; i++) {
    const s = new THREE.SphereGeometry(0.04, 10, 8); s.scale(1, 0.9, 1);
    const c = new THREE.Color(color).offsetHSL((R() - 0.5) * 0.05, 0, (R() - 0.5) * 0.12); const cols = [];
    const p = s.attributes.position; for (let k = 0; k < p.count; k++) { const y = p.getY(k); const t = (y / 0.036 + 1) / 2; cols.push(c.r * (0.7 + 0.3 * t), c.g * (0.75 + 0.35 * t), c.b); }
    s.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    const a = R() * TAU, d = Math.sqrt(R()) * area; s.translate(Math.cos(a) * d, 0.04 + (i > count * 0.6 ? 0.06 : 0) + R() * 0.02, Math.sin(a) * d);
    parts.push(s);
  }
  return mergeGeometries(parts);
}

function bananaBunch(seed = 1, n = 6) {
  const R = rng(seed), parts = [];
  const crown = new THREE.CylinderGeometry(0.018, 0.024, 0.07, 6); crown.rotateZ(0.9); crown.translate(-0.03, 0.05, 0);
  const cc = []; for (let i = 0; i < crown.attributes.position.count; i++) cc.push(0.33, 0.3, 0.14); crown.setAttribute('color', new THREE.Float32BufferAttribute(cc, 3)); parts.push(crown);
  for (let i = 0; i < n; i++) {
    const spread = (i - (n - 1) / 2) * 0.32 + (R() - 0.5) * 0.08;
    const L = 0.19 + R() * 0.03; const pts = [];
    for (let k = 0; k <= 8; k++) { const t = k / 8; const ang = t * 1.1; pts.push(V3(Math.sin(ang) * L * 0.75, 0.04 + (1 - Math.cos(ang)) * L * 0.65 * 0.6 - t * 0.02, 0)); }
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.TubeGeometry(curve, 12, 0.017, 5, false);
    const p = tube.attributes.position, cols = [];
    // taper: shrink towards stem & tip
    for (let k = 0; k < p.count; k++) {
      const seg = Math.floor(k / 6) / 12; const c = curve.getPointAt(Math.min(1, seg));
      const w = seg < 0.12 ? 0.45 + seg * 4 : seg > 0.9 ? 0.55 + (1 - seg) * 4 : 1;
      p.setXYZ(k, c.x + (p.getX(k) - c.x) * w, c.y + (p.getY(k) - c.y) * w, c.z + (p.getZ(k) - c.z) * w);
      const tip = seg > 0.95 || seg < 0.05; const sp = R() < 0.04 ? 0.6 : 1;
      if (tip) cols.push(0.12, 0.1, 0.06); else if (seg < 0.15) cols.push(0.55, 0.6, 0.2); else cols.push(0.95 * sp, 0.78 * sp, 0.18 * sp);
    }
    tube.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    tube.computeVertexNormals();
    tube.rotateY(spread); tube.rotateX((R() - 0.5) * 0.2);
    parts.push(tube);
  }
  return mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)).map((g) => { ['uv'].forEach((k) => g.deleteAttribute && g.attributes[k] && g.deleteAttribute(k)); return g; }));
}

function handcart(K, seed = 1) {
  const g = new THREE.Group(), R = rng(seed);
  const bedY = 0.56, Lb = 1.4, Wb = 0.92;
  // floor planks along x
  for (let i = 0; i < 5; i++) { const z = (i - 2) * (Wb / 5); g.add(put(plank(K, Lb, 0.03, Wb / 5 - 0.012, 'x', K.wood, seed + i), 0, bedY + 0.015, z)); }
  // side boards
  for (const s of [-1, 1]) for (let k = 0; k < 2; k++) g.add(put(plank(K, Lb + 0.04, 0.1, 0.03, 'x', K.wood, seed + 10 + k + s), 0, bedY + 0.08 + k * 0.11, s * (Wb / 2 + 0.015)));
  for (const s of [-1, 1]) for (let k = 0; k < 2; k++) g.add(put(plank(K, 0.03, 0.1, Wb, 'z', K.wood, seed + 20 + k + s), s * (Lb / 2 + 0.015), bedY + 0.08 + k * 0.11, 0));
  // stakes
  for (const sx of [-1, 0, 1]) for (const s of [-1, 1]) g.add(put(plank(K, 0.05, 0.3, 0.04, 'y', K.wood, seed + 30), sx * (Lb / 2 - 0.03), bedY + 0.13, s * (Wb / 2 + 0.04)));
  // frame beams -> handles
  for (const s of [-1, 1]) {
    g.add(put(plank(K, Lb + 0.1, 0.07, 0.06, 'x', K.wood, seed + 40 + s), 0, bedY - 0.035, s * 0.33));
    g.add(rod(V3(Lb / 2, bedY - 0.03, s * 0.33), V3(Lb / 2 + 1.15, bedY + 0.2, s * 0.27), 0.032, 0.026, 8, K.wood));
  }
  g.add(rod(V3(Lb / 2 + 1.08, bedY + 0.185, -0.3), V3(Lb / 2 + 1.08, bedY + 0.185, 0.3), 0.022, 0.022, 8, K.wood));
  // front stand legs
  for (const s of [-1, 1]) g.add(rod(V3(Lb / 2 - 0.08, -0.03, s * 0.36), V3(Lb / 2 - 0.08, bedY - 0.06, s * 0.33), 0.028, 0.03, 6, K.wood));
  // axle + wheels
  const ax = -0.12, wr = 0.47;
  g.add(rod(V3(ax, wr, -0.62), V3(ax, wr, 0.62), 0.028, 0.028, 8, K.iron));
  for (const s of [-1, 1]) {
    const w = new THREE.Group();
    const prof = [[0.4, -0.03], [0.455, -0.03], [0.455, 0.03], [0.4, 0.03], [0.4, -0.03]].map(([x, y]) => new THREE.Vector2(x, y));
    const rim = new THREE.LatheGeometry(prof, 36); scaleUV(rim, 14, 0.3); w.add(mesh(rim, K.wood));
    const ty = [[0.455, -0.026], [0.468, -0.024], [0.468, 0.024], [0.455, 0.026]].map(([x, y]) => new THREE.Vector2(x, y));
    w.add(mesh(new THREE.LatheGeometry(ty, 36), K.iron));
    w.add(mesh(new THREE.CylinderGeometry(0.075, 0.085, 0.17, 12), K.wood));
    w.add(mesh(new THREE.CylinderGeometry(0.088, 0.088, 0.03, 12), K.iron));
    for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU + 0.1; w.add(rod(V3(Math.cos(a) * 0.07, 0, Math.sin(a) * 0.07), V3(Math.cos(a) * 0.405, 0, Math.sin(a) * 0.405), 0.02, 0.014, 6, K.wood)); }
    w.rotation.x = Math.PI / 2; w.position.set(ax, wr, s * 0.6); w.rotation.y = (R() - 0.5) * 0.04; g.add(w);
  }
  return g;
}

function signpost(K, { boards = [], h = 2.3, r = 0.075, roof = true, marker = true, seed = 3 } = {}) {
  const g = new THREE.Group();
  const post = logMesh(K, h + 0.5, r, seed, { barkMat: K.wood, seg: 10, lseg: 4, bend: 0.004 }); post.position.y = (h + 0.5) / 2 - 0.5; g.add(post);
  if (roof) {
    for (const s of [-1, 1]) { const p = plank(K, 0.06, 0.022, 0.3, 'z', K.wood, seed + s); p.position.set(s * 0.045, h + 0.06, 0); p.rotation.z = -s * 0.75; g.add(p); }
  }
  for (const b of boards) {
    const L = b.L || 0.72, dir = b.dir || 1;
    const a = arrowBoard(K, L, b.h || 0.17, 0.035, b.row, b);
    const piv = new THREE.Group(); piv.position.y = b.y; piv.rotation.y = b.ry || 0; a.position.set(dir * (L / 2 - 0.1), 0, r + 0.02); a.rotation.z = b.tilt || 0; piv.add(a); g.add(piv);
  }
  if (marker) { const mg = new THREE.CylinderGeometry(r + 0.003, r + 0.003, 0.15, 10, 1, true, -0.55, 1.1); const m = mesh(mg, K.markerGreen); m.position.y = 1.25; g.add(m); }
  return g;
}

function noticeBoard(K, seed = 5) {
  const g = new THREE.Group();
  for (const s of [-1, 1]) { const p = logMesh(K, 2.3, 0.06, seed + s, { barkMat: K.wood, seg: 8, lseg: 3, bend: 0.004 }); p.position.set(s * 0.52, 0.85, 0); g.add(p); }
  for (let i = 0; i < 3; i++) g.add(put(plank(K, 1.18, 0.2, 0.028, 'x', K.wood, seed + i), 0, 1.02 + i * 0.205, 0.07));
  for (const s of [-1, 1]) { const p = plank(K, 1.35, 0.02, 0.3, 'x', K.wood, seed + 9 + s); p.position.set(0, 1.86, 0.03 + s * 0.12); p.rotation.x = s * 0.55; g.add(p); }
  // map sheet (slightly wavy), pins
  const mg = new THREE.PlaneGeometry(0.66, 0.48, 8, 6); const p = mg.attributes.position; for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(p.getX(i) * 9 + p.getY(i) * 5) * 0.004 + Math.abs(p.getY(i)) * 0.01);
  mg.computeVertexNormals(); g.add(put(mesh(mg, K.map, false, true), -0.06, 1.33, 0.092));
  for (const [x, y] of [[-0.37, 1.55], [0.25, 1.55], [-0.37, 1.11], [0.25, 1.11]]) g.add(put(mesh(new THREE.SphereGeometry(0.011, 6, 5), K.enamelRim, false), x, y, 0.1));
  // small note (blank, weathered)
  const ng = new THREE.PlaneGeometry(0.16, 0.2); g.add(put(mesh(ng, K.enamelWhite, false, true), 0.4, 1.25, 0.088));
  return g;
}

// =====================================================================================================
// scatter helpers
// =====================================================================================================
function scatter(R, n, fn) { const out = []; for (let i = 0; i < n * 20 && out.length < n; i++) { const p = fn(R); if (p) out.push(p); } return out; }
const corridorFree = (x, z) => !(x > -4.5 && x < 3 && z > -3) && !(x < -2.8 && z < 0 && z > -45);

async function commonFoliage(K, group, uT, { seed = 1, grass = [], ferns = [], high = true } = {}) {
  const R = rng(seed);
  if (grass.length) {
    const gm = windify(K.grass, uT, 0.25, 'g', true);
    const items = grass.slice(0, high ? grass.length : grass.length >> 1).map((p) => ({ ...p, ry: R() * TAU, s: (p.s || 1) * (0.7 + R() * 0.6), k: 0.75 + R() * 0.4 }));
    group.add(instanced(tuftGeo(), gm, items, { colors: ['#d8e0b8', '#c8d0a0', '#e8e0b0', '#b8c890'] }));
  }
  if (ferns.length) {
    const fm = windify(K.fern, uT, 0.05, 'f');
    const fg = fernGeo(seed + 4, 9);
    const items = ferns.slice(0, high ? ferns.length : Math.ceil(ferns.length * 0.6)).map((p) => ({ ...p, ry: R() * TAU, s: (p.s || 1) * (0.75 + R() * 0.5), k: 0.8 + R() * 0.35 }));
    group.add(instanced(fg, fm, items, { cast: high, colors: ['#ffffff', '#e8f0c8', '#d8e8b0'] }));
  }
}

async function rockAt(ctx, group, model, name, x, z, ry, s, sink = 0.15) {
  const r = await part(ctx, model, name); put(r, x, -sink * s, z, ry, s); group.add(r); return r;
}

// =====================================================================================================
// PLACES
// =====================================================================================================
// Mobile override: the default mobile camera (5, 3.5, 12) sits ~20 m from these human-scale props, so they read
// tiny and the forest between camera and stage hides them. We stand ~8.5 m from the focal point instead and look a
// little down so the focal props sit in the upper half of the portrait screen. Desktop keeps the default view.
const MOBILE_CLEAR = { x: 5.2, z: 0.5, r: 4.2 };
function mobileView(fx, fz) { return { mobile: { pos: [fx + 0.5, 2.1, fz + 8.6], look: [fx + 0.25, 0.45, fz + 2.6] } }; }
async function shrubs(ctx, group, list) {
  for (const [nm, x, z, ry, s] of list) { const sh = await part(ctx, 'shrub_02', nm); put(sh, x, -0.03, z, ry, s); group.add(sh); }
}
function finish(group, uT, fx, extra) {
  const fxu = FX.fxGroup(fx), hook = statsHook(group);
  fx.forEach((f) => f.object && !f.object.parent && group.add(f.object));
  return { group, update(t, dt) { hook(); uT.value = t; fxu(t, dt); }, ...extra };
}

async function trailhead(ctx) {
  const K = await prep(ctx, ['rock_moss_set_01', 'rock_moss_set_02', 'tree_stump_01', 'shrub_02', 'dry_branches_medium_01']), high = ctx.high, group = new THREE.Group(), R = rng(101);
  const uT = { value: 0 };
  const P = V3(3.55, 0, -6.0);
  // ---- signpost: '</>' arrow points to the trail (left), '<mt/>' back into the forest, green trail-mark arrow
  const sp = signpost(K, { h: 2.25, seed: 4, boards: [
    { row: 0, y: 1.97, ry: -0.3, dir: -1, L: 0.82, h: 0.2, tilt: 0.025 },
    { row: 1, y: 1.7, ry: -0.75, dir: 1, L: 0.72, h: 0.165, tilt: -0.03 },
    { row: 2, y: 1.46, ry: 0.1, dir: -1, L: 0.5, h: 0.13 },
  ] });
  put(sp, P.x, 0, P.z, -0.35); sp.rotation.z = 0.025; group.add(sp);
  group.add(decal(K.litter, 1.7, 1.7, P.x, P.z, 0.4));
  // ---- log bench
  const bench = new THREE.Group();
  const seat = logMesh(K, 1.9, 0.17, 12, { bend: 0.01 }); seat.rotation.z = Math.PI / 2; seat.scale.set(1, 1, 0.7); seat.position.y = 0.42; bench.add(seat);
  for (const s of [-1, 1]) { const l = logMesh(K, 0.34, 0.15, 20 + s); l.position.set(s * 0.62, 0.15, 0); bench.add(l); }
  put(bench, 6.3, 0, -8.6, 0.5); group.add(bench);
  group.add(decal(K.litter2, 2.8, 1.8, 6.3, -8.6, 0.5));
  // ---- rustic rail fence along the right edge of the trail entrance, leading to the post
  const fence = new THREE.Group();
  const fp = [V3(3.05, 0, -2.2), V3(3.15, 0, -3.65), V3(3.25, 0, -5.0)];
  fp.forEach((p, i) => { const l = logMesh(K, 1.25, 0.065, 40 + i, { barkMat: K.wood, seg: 9, lseg: 3 }); l.position.set(p.x, 0.45, p.z); l.rotation.z = (R() - 0.5) * 0.06; fence.add(l); });
  for (let i = 0; i < fp.length - 1; i++) for (const y of [0.42, 0.82]) {
    const a = fp[i].clone().setY(y + (R() - 0.5) * 0.05), b = fp[i + 1].clone().setY(y + (R() - 0.5) * 0.05);
    const mid = a.clone().add(b).multiplyScalar(0.5), len = a.distanceTo(b) + 0.25;
    const rail = logMesh(K, len, 0.045, 50 + i * 2 + y * 10, { seg: 8, lseg: 4, bend: 0.01 });
    rail.position.copy(mid); rail.quaternion.setFromUnitVectors(V3(0, 1, 0), b.clone().sub(a).normalize()); fence.add(rail);
  }
  group.add(fence);
  for (const p of fp) group.add(decal(K.litter2, 0.9, 0.9, p.x, p.z, R() * 3));
  // ---- rocks, stump, shrubs, branches (Poly Haven)
  await rockAt(ctx, group, 'rock_moss_set_01', 'rock_moss_set_01_rock02', 9.2, -12.6, 0.6, 0.95, 0.3);
  await rockAt(ctx, group, 'rock_moss_set_01', 'rock_moss_set_01_rock03', P.x + 0.75, P.z - 0.7, 2.1, 0.4, 0.3);
  await rockAt(ctx, group, 'rock_moss_set_02', 'rock_moss_set_02_rock10', 1.5, -10.8, 1.0, 0.6, 0.1);
  await rockAt(ctx, group, 'rock_moss_set_02', 'rock_moss_set_02_rock08', 5.6, -4.6, 0.3, 0.5, 0.1);
  const stump = await part(ctx, 'tree_stump_01'); put(stump, 10.4, -0.05, -8.6, 1.2, 1.0); group.add(stump);
  await shrubs(ctx, group, [['shrub_02_a', 12.2, -13.2, 0.4, 1.1], ['shrub_02_c', 7.6, -14.8, 2.2, 1.0], ['shrub_02_b', 0.6, -14.2, 1.2, 0.9], ['shrub_02_d', 12.8, -6.6, 0.5, 1.0]]);
  const br = await part(ctx, 'dry_branches_medium_01'); put(br, 5.2, 0.0, -10.4, 0.8, 1.3); group.add(br);
  // ---- foliage
  const grass = scatter(R, 170, (r) => { const x = -2 + r() * 17, z = -2.3 - r() * 22; if (!corridorFree(x, z)) return null; return { x, z, s: 0.7 + r() * 0.6 }; });
  for (let i = 0; i < 30; i++) { const a = R() * TAU, d = 0.2 + R() * 0.55; grass.push({ x: P.x + Math.cos(a) * d, z: P.z + Math.sin(a) * d, s: 0.8 + R() * 0.5 }); }
  for (const p of fp) for (let i = 0; i < 4; i++) grass.push({ x: p.x + (R() - 0.5) * 0.6, z: p.z + (R() - 0.5) * 0.6, s: 0.8 + R() * 0.4 });
  const ferns = scatter(R, 36, (r) => { const x = -1 + r() * 16, z = -3.5 - r() * 20; if (!corridorFree(x, z) || Math.hypot(x - P.x, z - P.z) < 0.9 || Math.hypot(x - 6.3, z + 8.6) < 1.3) return null; return { x, z, s: 0.8 + r() * 0.6 }; });
  ferns.push({ x: P.x + 1.1, z: P.z + 0.4, s: 1.1 }, { x: P.x - 0.6, z: P.z - 1.0, s: 0.9 }, { x: 8.0, z: -8.6, s: 1.2 }, { x: 4.6, z: -4.4, s: 1.0 });
  await commonFoliage(K, group, uT, { seed: 7, grass, ferns, high });
  flatten(group);
  // ---- effects: god rays, mist, dust motes, dew
  const shafts = [];
  for (let i = 0; i < 11; i++) { const lx = 2.5 + R() * 9, lz = -6.5 - R() * 11, y = 8 + R() * 3; shafts.push({ x: lx + y * 1.64, y, z: lz - y * 0.52, len: y * 2 + 0.6, w: 0.35 + R() * 1.1, i: 0.55 + R() * 0.8, taper: 1.5 + R() * 0.9 }); }
  const fx = [
    FX.createLightShafts({ shafts, dir: [-0.82, -0.5, 0.26], color: '#ffcf96', intensity: 1.0 }),
    FX.createMist({ banks: [
      { x: 6, z: -12, w: 14, h: 2.4, a: 0.8 }, { x: 2, z: -18, w: 16, h: 2.8 }, { x: 11, z: -17, w: 14, h: 2.6 }, { x: -6, z: -22, w: 18, h: 3.2 },
      { x: 8, z: -25, w: 22, h: 3.6 }, { x: -2, z: -31, w: 24, h: 4 }, { x: 14, z: -9, w: 10, h: 2.0, a: 0.7 }, { x: 4.5, z: -8.5, w: 8, h: 1.3, a: 0.4 },
    ], color: '#cfc8ba', sunColor: '#ffc690', sunDir: [0.98, 0.1, -0.17], opacity: high ? 0.55 : 0.45 }),
    FX.createDustMotes({ count: high ? 180 : 80, area: { x: 6, z: -9.5, w: 12, d: 9, y0: 0.4, y1: 4.5 }, sunDir: [0.82, 0.5, -0.26], intensity: 1.2 }),
  ];
  const dew = new Float32Array((high ? 240 : 120) * 3);
  for (let i = 0; i < dew.length / 3; i++) { const p = grass[(R() * grass.length) | 0]; dew.set([p.x + (R() - 0.5) * 0.3, 0.05 + R() * 0.25, p.z + (R() - 0.5) * 0.3], i * 3); }
  fx.push(FX.createGlints({ points: dew, size: 0.012, sunDir: [0.98, 0.1, -0.17], intensity: 1.2 }));
  return finish(group, uT, fx, {
    lights: [],
    clear: [{ x: 4, z: -8, r: 3 }, MOBILE_CLEAR],
    view: mobileView(3.9, -6.6),
    trees: [
      { x: 8.7, z: -9.6, kind: 'pine', s: 1.05 }, { x: 8.2, z: -15.0, kind: 'pine', s: 1.0 }, { x: 12.6, z: -12.0, kind: 'pine', s: 1.1 },
      { x: 2.2, z: -13.2, kind: 'birch', s: 0.95 }, { x: 5.4, z: -19.5, kind: 'spruce', s: 1.2 }, { x: 10.6, z: -20.5, kind: 'pine', s: 1.0 },
      { x: 13.6, z: -17.5, kind: 'birch', s: 1.0 }, { x: 0.2, z: -18.0, kind: 'pine', s: 1.0 }, { x: -1.6, z: -23, kind: 'spruce', s: 1.1 },
      { x: 6.0, z: -15.8, kind: 'birch', s: 0.85 }, { x: 12.5, z: -5.2, kind: 'spruce', s: 1.1 },
    ],
  });
}

async function camp(ctx) {
  const K = await prep(ctx, ['rock_moss_set_01', 'rock_moss_set_02', 'shrub_02', 'wooden_crate_01', 'wooden_table_02', 'handsaw_wood']), high = ctx.high, group = new THREE.Group(), R = rng(202);
  const uT = { value: 0 };
  const FR = V3(3.9, 0, -6.8); // cold fire ring
  // ---- tents
  const tA = ridgeTent(K, { L: 2.6, W: 2.2, H: 1.55, color: '#8a8a62', seed: 3, inner: '#5b3a2a' }); put(tA, 5.9, 0, -10.6, -0.2); group.add(tA);
  group.add(decal(K.litter2, 4.2, 4.2, 5.9, -10.6, 0.3));
  const tB = ridgeTent(K, { L: 2.2, W: 1.7, H: 1.25, wall: 0.22, color: '#a8553a', seed: 9, open: false }); put(tB, 9.8, 0, -14.2, -0.45); group.add(tB);
  group.add(decal(K.litter2, 3.4, 3.4, 9.8, -14.2, 1.3));
  const tC = ridgeTent(K, { L: 2.1, W: 1.6, H: 1.15, wall: 0.2, color: '#5d6b74', seed: 13, open: true, inner: '#2f4a3a' }); put(tC, 2.0, 0, -15.6, 0.7); group.add(tC);
  group.add(decal(K.litter2, 3.0, 3.0, 2.0, -15.6, 0.2));
  // ---- fire ring (cold) with charred logs
  const ring = fireRing(K, 0.62, 4); put(ring, FR.x, 0, FR.z); group.add(ring);
  for (let i = 0; i < 3; i++) { const l = lyingLog(K, 0.5, 0.045, 70 + i, { barkMat: K.char }); l.position.set(FR.x + (R() - 0.5) * 0.3, 0.05, FR.z + (R() - 0.5) * 0.3); l.rotation.y = R() * 3; group.add(l); }
  // ---- seats: log + two chairs facing the ring
  const lg = lyingLog(K, 1.8, 0.19, 81); put(lg, 3.6, 0.16, -4.9, 0.2); group.add(lg);
  const ch1 = campChair(K, { color: '#2f4a3a' }); put(ch1, 5.55, 0, -6.2, -1.9); group.add(ch1);
  const ch2 = campChair(K, { color: '#3d4f6a' }); put(ch2, 4.4, 0, -8.35, -0.3); group.add(ch2);
  // ---- backpacks
  const bp = backpack(K, { color: '#5b3a2a', seed: 2 }); put(bp, 7.35, 0, -9.5, -0.6); bp.rotation.x = -0.18; group.add(bp);
  const bp2 = backpack(K, { color: '#3e5246', seed: 5, mat: false }); put(bp2, 7.9, 0.16, -11.6, 0.8); bp2.rotation.z = 1.35; group.add(bp2);
  // ---- table with kettle and mugs
  const tbl = await part(ctx, 'wooden_table_02'); put(tbl, 8.7, -0.02, -11.0, -0.4); group.add(tbl);
  const k1 = kettle(K); put(k1, 8.5, 0.78, -10.95, 0.5); group.add(k1);
  const m1 = mug(K); put(m1, 8.85, 0.78, -10.75, 1); group.add(m1);
  const m2 = mug(K); put(m2, 9.0, 0.78, -11.1, 2.3); group.add(m2);
  // ---- notice board with the city map (Patus nod)
  const nb = noticeBoard(K); put(nb, 2.75, 0, -10.6, -0.12); group.add(nb);
  group.add(decal(K.litter, 1.8, 1.4, 2.75, -10.6, -0.1));
  // ---- string lights between trees (behind the tents)
  group.add(stringLights(K, [V3(2.0, 2.7, -12.9), V3(7.6, 2.95, -13.0), V3(11.2, 2.7, -9.4)], 0.45));
  // ---- firewood + saw + crate
  const wp = woodPile(K, 3); put(wp, 1.9, 0, -7.6, 1.2); group.add(wp);
  const saw = await part(ctx, 'handsaw_wood'); put(saw, 2.2, 0.02, -7.0, 0.3); saw.rotation.z = 0.05; group.add(saw);
  const cr = await part(ctx, 'wooden_crate_01'); put(cr, 6.75, 0, -7.9, 0.5); group.add(cr);
  // ---- rocks & shrubs around the clearing edge
  await rockAt(ctx, group, 'rock_moss_set_01', 'rock_moss_set_01_rock04', 12.4, -11.2, 0.3, 0.7, 0.4);
  await rockAt(ctx, group, 'rock_moss_set_02', 'rock_moss_set_02_rock09', 0.6, -12.4, 1.7, 0.6, 0.1);
  await shrubs(ctx, group, [['shrub_02_a', 12.8, -16.4, 0.4, 1.0], ['shrub_02_b', 0.0, -13.8, 1.2, 0.9], ['shrub_02_d', 12.6, -6.4, 0.5, 1.0]]);
  // ---- trampled ground + foliage
  group.add(decal(K.litter2, 5.5, 5.5, 4.4, -7.4, 0.2, 0.008));
  const grass = scatter(R, 170, (r) => { const x = -2 + r() * 17, z = -2.3 - r() * 22; if (!corridorFree(x, z) || Math.hypot(x - 4.5, z + 7.4) < 2.8 || Math.hypot(x - 5.9, z + 10.6) < 1.8) return null; return { x, z, s: 0.75 + r() * 0.5 }; });
  const ferns = scatter(R, 26, (r) => { const x = -1 + r() * 16, z = -3.5 - r() * 20; if (!corridorFree(x, z) || Math.hypot(x - 5.5, z + 9) < 4.6) return null; return { x, z }; });
  await commonFoliage(K, group, uT, { seed: 9, grass, ferns, high });
  flatten(group);
  const fx = [FX.createDustMotes({ count: high ? 90 : 40, area: { x: 5.5, z: -9.5, w: 10, d: 8, y0: 0.4, y1: 3.5 }, sunDir: [0.9, 0.3, -0.42], intensity: 0.8 })];
  return finish(group, uT, fx, {
    lights: [],
    clear: [{ x: 5.5, z: -10, r: 6 }, MOBILE_CLEAR],
    view: mobileView(5.0, -8.8),
    trees: [
      { x: 2.0, z: -12.9, kind: 'birch', s: 1.0 }, { x: 7.6, z: -13.0, kind: 'pine', s: 1.05 }, { x: 11.2, z: -9.4, kind: 'birch', s: 0.95 },
      { x: 13.8, z: -15.0, kind: 'spruce', s: 1.15 }, { x: 5.2, z: -20.0, kind: 'spruce', s: 1.2 }, { x: -0.8, z: -18.5, kind: 'pine', s: 1.05 },
      { x: 12.2, z: -3.8, kind: 'spruce', s: 1.1 }, { x: 9.2, z: -21.5, kind: 'pine', s: 1.0 },
    ],
  });
}

function stripGeo(curve, width, y, { taper = null, vScale = 3, v0 = 0, n = 60 } = {}) {
  const pp = [], pu = [], pi = [], L = curve.getLength();
  for (let i = 0; i <= n; i++) {
    const t = i / n, p = curve.getPointAt(t), tg = curve.getTangentAt(t), sd = V3(-tg.z, 0, tg.x).normalize();
    const w = width * (1 + 0.15 * Math.sin(t * 17)) * (taper ? taper(t) : 1);
    for (const s of [-1, 1]) { const q = p.clone().addScaledVector(sd, s * w / 2); pp.push(q.x, y, q.z); pu.push(s < 0 ? 0 : 1, v0 + t * L / vScale); }
  }
  for (let i = 0; i < n; i++) { const a = i * 2; pi.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(pu, 2)); g.setIndex(pi); g.computeVertexNormals();
  return g;
}

async function crossroads(ctx) {
  const K = await prep(ctx, ['rock_moss_set_01', 'rock_moss_set_02', 'shrub_02', 'wooden_crate_01', 'wooden_barrels_01', 'wine_barrel_01']), high = ctx.high, group = new THREE.Group(), R = rng(303);
  const uT = { value: 0 };
  // ---- branch path (forks right / back) + a stub of the main trail continuing left
  const curve = new THREE.CatmullRomCurve3([V3(0.3, 0, -2.8), V3(1.5, 0, -6.5), V3(3.5, 0, -11), V3(6.3, 0, -17), V3(7.6, 0, -26)]);
  const pm = mesh(stripGeo(curve, 1.45, 0.01, { taper: (t) => (t < 0.08 ? 0.6 + t * 5 : 1) }), K.pathMat, false, true); pm.renderOrder = -1; group.add(pm);
  const main = new THREE.CatmullRomCurve3([V3(-0.3, 0, -2.4), V3(-1.4, 0, -7), V3(-4.5, 0, -12)]);
  const m2 = mesh(stripGeo(main, 1.8, 0.011, { taper: (t) => (t > 0.85 ? (1 - t) * 6.6 : 1), v0: 5, n: 30 }), K.pathMat, false, true); m2.renderOrder = -1; group.add(m2);
  // ---- direction post at the fork: left (main trail), right-back (branch), back (where we came from)
  const P = V3(2.95, 0, -6.1);
  const sp = signpost(K, { h: 2.35, seed: 8, boards: [
    { row: 2, y: 2.02, ry: -0.25, dir: -1, L: 0.7, h: 0.15 },
    { row: 3, y: 1.8, ry: 0.85, dir: 1, L: 0.66, h: 0.15 },
    { row: 4, y: 1.58, ry: -0.6, dir: -1, L: 0.6, h: 0.14, tilt: -0.04 },
  ] });
  put(sp, P.x, 0, P.z, -0.3); sp.rotation.z = -0.02; group.add(sp);
  group.add(decal(K.litter, 1.5, 1.5, P.x, P.z, 0.3));
  // ---- handcart with cargo
  const cartG = new THREE.Group();
  cartG.add(handcart(K, 5));
  const crateA = await part(ctx, 'wooden_crate_01', 'wooden_crate_01'); put(crateA, -0.28, 0.575, -0.2, 0.04, 0.95); cartG.add(crateA);
  const latch = await part(ctx, 'wooden_crate_01', 'wooden_crate_01_latch', { recentre: false }); put(latch, -0.28, 0.585, -0.2, 0.04, 0.95); cartG.add(latch);
  const bananas = new THREE.Mesh(bananaBunch(3, 6), K.banana); bananas.castShadow = true; bananas.receiveShadow = true; put(bananas, -0.38, 0.8, -0.2, 0.4); bananas.rotation.z = 0.12; cartG.add(bananas);
  const bananas2 = new THREE.Mesh(bananaBunch(8, 5), K.banana); bananas2.castShadow = true; put(bananas2, -0.1, 0.81, -0.17, 2.6); bananas2.rotation.x = 0.1; cartG.add(bananas2);
  const barrel = await part(ctx, 'wine_barrel_01'); put(barrel, 0.34, 0.575, 0.17, 0.5, 0.78); cartG.add(barrel);
  const sk = sack(K, 4, { h: 0.5, r: 0.2 }); put(sk, -0.38, 0.575, 0.24, 0.3); sk.children[0].rotation.z = -0.25; cartG.add(sk);
  put(cartG, 6.1, 0, -9.0, 0.35); group.add(cartG);
  group.add(decal(K.litter2, 3.8, 2.8, 6.4, -9.2, 0.35));
  // ---- ground cargo: barrels, crates, sacks, basket with apples
  const b1 = await part(ctx, 'wooden_barrels_01', 'wooden_barrels_01_barrel01'); put(b1, 8.35, -0.01, -10.9, 0.3, 1); group.add(b1);
  const b2 = await part(ctx, 'wooden_barrels_01', 'wooden_barrels_01_barrel02'); put(b2, 9.05, -0.01, -10.0, 1.1, 0.92); group.add(b2);
  const pc = await part(ctx, 'wooden_barrels_01', 'wooden_barrels_01_piece01'); put(pc, 9.4, 0, -11.6, 0.5, 1); group.add(pc);
  const crB = await part(ctx, 'wooden_crate_01'); put(crB, 4.55, 0, -9.6, 0.9); group.add(crB);
  const crC = await part(ctx, 'wooden_crate_01'); put(crC, 4.6, 0.33, -9.65, 0.75, 0.97); group.add(crC);
  const s2 = sack(K, 7); put(s2, 5.45, 0, -8.15, 0.2); s2.children[0].rotation.z = 0.28; group.add(s2);
  const s3 = sack(K, 9, { h: 0.5 }); put(s3, 5.0, 0, -8.5, 1.4); s3.children[0].rotation.x = -0.15; group.add(s3);
  const bk = basket(K); put(bk, 4.45, 0, -7.3, 0.3); group.add(bk);
  const ap = new THREE.Mesh(fruitGeo(5, 9, 0.14, '#b8321f'), K.fruit); ap.castShadow = true; put(ap, 4.45, 0.03, -7.3); group.add(ap);
  const ap2 = new THREE.Mesh(fruitGeo(9, 2, 0.01, '#9aae2a'), K.fruit); put(ap2, 4.8, -0.02, -6.95); group.add(ap2);
  // ---- stump, rocks, shrubs, branches
  const lgx = lyingLog(K, 2.2, 0.2, 321); put(lgx, 10.0, 0.15, -8.2, 1.2); group.add(lgx);
  await rockAt(ctx, group, 'rock_moss_set_01', 'rock_moss_set_01_rock01', 11.6, -14.6, 0.8, 0.8, 0.35);
  await rockAt(ctx, group, 'rock_moss_set_02', 'rock_moss_set_02_rock12', 0.4, -10.6, 0.4, 0.55, 0.1);
  await shrubs(ctx, group, [['shrub_02_c', 10.2, -17.5, 0.4, 1.0], ['shrub_02_a', 1.6, -15.5, 1.2, 0.9], ['shrub_02_d', 12.8, -10.6, 0.5, 1.0]]);
  const onPath = (x, z) => { for (let i = 0; i <= 24; i++) { const p = curve.getPointAt(i / 24); if (Math.hypot(p.x - x, p.z - z) < 1.05) return true; } for (let i = 0; i <= 10; i++) { const p = main.getPointAt(i / 10); if (Math.hypot(p.x - x, p.z - z) < 1.2) return true; } return false; };
  const grass = scatter(R, 200, (r) => { const x = -2 + r() * 17, z = -2.3 - r() * 22; if (!corridorFree(x, z) || onPath(x, z) || Math.hypot(x - 6.3, z + 9.2) < 1.5) return null; return { x, z, s: 0.75 + r() * 0.6 }; });
  for (let i = 0; i < 24; i++) { const a = R() * TAU, d = 0.2 + R() * 0.45; grass.push({ x: P.x + Math.cos(a) * d, z: P.z + Math.sin(a) * d, s: 0.9 + R() * 0.4 }); }
  const ferns = scatter(R, 30, (r) => { const x = -1 + r() * 16, z = -3.5 - r() * 20; if (!corridorFree(x, z) || onPath(x, z) || Math.hypot(x - 6.5, z + 9) < 2.8) return null; return { x, z }; });
  await commonFoliage(K, group, uT, { seed: 11, grass, ferns, high });
  flatten(group);
  return finish(group, uT, [], {
    lights: [],
    clear: [{ x: 6, z: -11, r: 5 }, MOBILE_CLEAR],
    view: mobileView(5.3, -8.9),
    trees: [
      { x: 1.0, z: -13.0, kind: 'birch', s: 1.0 }, { x: 9.6, z: -6.2, kind: 'birch', s: 1.05 }, { x: 12.8, z: -13.2, kind: 'pine', s: 1.1 },
      { x: 3.6, z: -18.0, kind: 'spruce', s: 1.15 }, { x: 10.2, z: -20.5, kind: 'pine', s: 1.05 }, { x: 14.5, z: -21, kind: 'spruce', s: 1.1 },
      { x: -0.6, z: -19.5, kind: 'birch', s: 0.95 }, { x: 9.0, z: -24.5, kind: 'birch', s: 1.0 }, { x: 7.8, z: -14.2, kind: 'birch', s: 0.9 },
    ],
  });
}

async function campfire(ctx) {
  const K = await prep(ctx, ['rock_moss_set_01', 'rock_moss_set_02', 'shrub_02', 'handsaw_wood']), high = ctx.high, group = new THREE.Group(), R = rng(404);
  const uT = { value: 0 };
  const F = V3(4.3, 0, -7.6);
  // ---- fire ring + burning logs (teepee) with glowing-charcoal material
  const ring = fireRing(K, 0.72, 9, 12); put(ring, F.x, 0, F.z); group.add(ring);
  const ember = FX.createEmberMaterial(K.char, { center: F.clone(), radius: 0.6, strength: 3.2, height: 0.85 });
  const burn = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + 0.3, len = 0.75 + R() * 0.15;
    const l = logMesh(K, len, 0.05 + R() * 0.02, 90 + i, { barkMat: ember.material, capMat: ember.material, seg: 9, lseg: 3 });
    l.position.y = len / 2;
    const tilt = new THREE.Group(); tilt.add(l); tilt.rotation.z = 0.62;
    const pv = new THREE.Group(); pv.add(tilt); pv.position.set(Math.cos(a) * 0.38, -0.02, Math.sin(a) * 0.38); pv.rotation.y = -a; burn.add(pv);
  }
  for (let i = 0; i < 3; i++) { const l = lyingLog(K, 0.55, 0.06, 99 + i, { barkMat: ember.material, capMat: ember.material }); l.position.set((R() - 0.5) * 0.3, 0.06, (R() - 0.5) * 0.3); l.rotation.y = i * 1.1; burn.add(l); }
  burn.position.copy(F); group.add(burn);
  // ---- seats: big log behind the fire (facing camera), log on the right, a log round on the left
  const back = lyingLog(K, 2.4, 0.21, 111); put(back, F.x + 0.1, 0.17, F.z - 2.25, 0.06); group.add(back);
  const right = lyingLog(K, 1.9, 0.19, 112); put(right, F.x + 2.2, 0.15, F.z + 0.1, Math.PI / 2 - 0.35); group.add(right);
  const round = logMesh(K, 0.46, 0.24, 113); put(round, F.x - 2.0, 0.21, F.z - 1.0); group.add(round);
  // blanket draped over the back log
  const bg = new THREE.PlaneGeometry(0.9, 1.0, 10, 12); const bp = bg.attributes.position;
  for (let i = 0; i < bp.count; i++) { const x = bp.getX(i), v = bp.getY(i) + 0.5; const a = (v - 0.5) * 2.6; const rr = 0.235 + 0.01 * Math.sin(x * 20 + v * 9); let y = Math.cos(a) * rr, z = Math.sin(a) * rr; if (Math.abs(a) > Math.PI / 2) { y = -Math.abs(a) * 0.05; z = Math.sign(a) * (rr + (Math.abs(a) - Math.PI / 2) * 0.2); } bp.setXYZ(i, x + Math.sin(v * 7) * 0.015, y + 0.17 + 0.17, z + 0.015 * Math.sin(x * 12)); }
  bg.computeVertexNormals(); group.add(put(mesh(bg, K.tartan), F.x - 0.45, 0, F.z - 2.25, 0.06));
  // mugs on the log, kettle on a flat stone by the fire
  const m1 = mug(K); put(m1, F.x + 0.55, 0.37, F.z - 2.2, 0.4); group.add(m1);
  const m2 = mug(K); put(m2, F.x + 0.75, 0.37, F.z - 2.28, 2.2); m2.rotation.z = 0.04; group.add(m2);
  const flat = mesh(stoneGeo(0.17, 77, { flat: 0.35 }), K.stone); put(flat, F.x + 0.98, 0.03, F.z + 0.4); group.add(flat);
  const kt = kettle(K); kt.scale.setScalar(1.25); put(kt, F.x + 0.98, 0.07, F.z + 0.4, 2.4); group.add(kt);
  // firewood pile + saw, backpack leaning on the log round
  const wp = woodPile(K, 5); put(wp, F.x + 2.9, 0, F.z - 2.1, -0.4); group.add(wp);
  const saw = await part(ctx, 'handsaw_wood'); put(saw, F.x + 2.5, 0.25, F.z - 2.0, 2.8); saw.rotation.z = 0.5; group.add(saw);
  const bpk = backpack(K, { color: '#4a4a3a', seed: 7, mat: false }); put(bpk, F.x - 2.05, 0, F.z - 1.55, 0.5); bpk.rotation.x = -0.25; group.add(bpk);
  // rocks, shrubs
  await rockAt(ctx, group, 'rock_moss_set_01', 'rock_moss_set_01_rock05', 10.6, -12.6, 0.3, 0.8, 0.35);
  await rockAt(ctx, group, 'rock_moss_set_02', 'rock_moss_set_02_rock11', 0.6, -12.0, 2.0, 0.6, 0.2);
  await shrubs(ctx, group, [['shrub_02_a', 11.6, -8.2, 0.4, 1.0], ['shrub_02_b', 0.4, -14.8, 1.2, 0.95], ['shrub_02_c', 8.8, -15.8, 2.0, 1.0]]);
  group.add(decal(K.litter2, 6, 6, F.x, F.z - 0.4, 0.3, 0.008));
  const grass = scatter(R, 150, (r) => { const x = -2 + r() * 17, z = -2.3 - r() * 22; if (!corridorFree(x, z) || Math.hypot(x - F.x, z - F.z) < 3.0) return null; return { x, z, s: 0.75 + r() * 0.5 }; });
  const ferns = scatter(R, 26, (r) => { const x = -1 + r() * 16, z = -3.5 - r() * 20; if (!corridorFree(x, z) || Math.hypot(x - F.x, z - F.z) < 3.6) return null; return { x, z }; });
  await commonFoliage(K, group, uT, { seed: 13, grass, ferns, high });
  flatten(group);
  // ---- fire effects, fireflies
  const fire = FX.createCampfire({ high, flames: { height: 1.2, width: 0.7, radius: 0.27 }, smokeOpts: { opacity: 0.16, height: 6, wind: [0.4, -0.15] } });
  fire.object.position.copy(F).add(V3(0, 0.05, 0)); group.add(fire.object);
  const flies = FX.createFireflies({ count: high ? 46 : 22, area: { x: 5.5, z: -11, w: 16, d: 12, y0: 0.3, y1: 2.4 } });
  return finish(group, uT, [fire, flies, ember], {
    lights: [{ pos: [F.x, 0.85, F.z], color: '#ff9446', intensity: 26, distance: 18, decay: 1.6, flicker: true }],
    clear: [{ x: 5, z: -11, r: 10 }, MOBILE_CLEAR],
    view: mobileView(4.5, -8.4),
    trees: [
      { x: 9.6, z: -6.2, kind: 'pine', s: 1.05 }, { x: 1.2, z: -13.0, kind: 'birch', s: 1.0 }, { x: 8.8, z: -14.5, kind: 'spruce', s: 1.15 },
      { x: 11.8, z: -10.5, kind: 'birch', s: 0.95 }, { x: 2.8, z: -18.0, kind: 'pine', s: 1.05 }, { x: 14, z: -17.5, kind: 'spruce', s: 1.2 },
    ],
  });
}

export const PLACES = { trailhead, camp, crossroads, campfire };
