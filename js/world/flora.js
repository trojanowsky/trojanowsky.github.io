// Procedural Central-European (Polish) forest: Norway spruce, Scots pine, silver birch, young spruces, beech
// saplings, dead snags + undergrowth (ferns, grass, blueberry, moss, wood-sorrel, needle litter, fallen branches,
// logs, stumps). Every texture is painted procedurally at start-up into two atlases (trees / undergrowth), so all
// tree species share ONE material and all undergrowth ONE material. Instancing per 40 m chunk and geometry,
// two LODs per tree species, wind + leaf translucency in the shader (uniforms only, no per-instance CPU work).
//
//   createForest(ctx, { area, heightAt, blocked, noCover?, spots?, density? }) -> { group, update(t, dt, env), stats }
//   makeTree(ctx, kind, seed) -> Object3D   kind: spruce | pine | birch | young | beech | snag
import * as THREE from 'three';

const TAU = Math.PI * 2;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash2(i, j, s) {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(s, 982451653)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y);
  let fx = x - xi, fy = y - yi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi, s), b = hash2(xi + 1, yi, s), c = hash2(xi, yi + 1, s), d = hash2(xi + 1, yi + 1, s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function fbm(x, y, oct, s) {
  let v = 0, a = 0.5, n = 0;
  for (let o = 0; o < oct; o++) { v += a * vnoise(x, y, s + o * 101); n += a; a *= 0.5; x *= 2.03; y *= 2.03; }
  return v / n;
}
// periodic value noise / fbm (x in [0,px), y in [0,py), integer periods) for tileable bark
function pvn(x, y, px, py, s) {
  const xf = Math.floor(x), yf = Math.floor(y);
  let fx = x - xf, fy = y - yf; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const x0 = ((xf % px) + px) % px, y0 = ((yf % py) + py) % py, x1 = (x0 + 1) % px, y1 = (y0 + 1) % py;
  const a = hash2(x0, y0, s), b = hash2(x1, y0, s), c = hash2(x0, y1, s), d = hash2(x1, y1, s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function pfbm(x, y, px, py, s, oct) {
  let v = 0, a = 0.5, n = 0;
  for (let o = 0; o < oct; o++) { v += a * pvn(x, y, px, py, s + o * 101); n += a; a *= 0.5; x *= 2; y *= 2; px *= 2; py *= 2; }
  return v / n;
}
const VO = { f1: 0, f2: 0, id: 0 };
function pvor(x, y, nx, ny, s) {
  const xi = Math.floor(x), yi = Math.floor(y);
  let f1 = 9, f2 = 9, id = 0;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = xi + i, cy = yi + j, wx = ((cx % nx) + nx) % nx, wy = ((cy % ny) + ny) % ny;
    const dx = cx + 0.1 + 0.8 * hash2(wx, wy, s) - x, dy = cy + 0.1 + 0.8 * hash2(wx, wy, s + 1) - y;
    const d = dx * dx + dy * dy;
    if (d < f1) { f2 = f1; f1 = d; id = hash2(wx, wy, s + 2); } else if (d < f2) f2 = d;
  }
  VO.f1 = Math.sqrt(f1); VO.f2 = Math.sqrt(f2); VO.id = id;
}

// ---------------------------------------------------------------- vectors
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const madd = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function rotAround(v, k, th) {
  const c = Math.cos(th), s = Math.sin(th), kv = cross(k, v), d = dot(k, v) * (1 - c);
  return [v[0] * c + kv[0] * s + k[0] * d, v[1] * c + kv[1] * s + k[1] * d, v[2] * c + kv[2] * s + k[2] * d];
}

// ---------------------------------------------------------------- atlas layout (base px, scaled on mobile)
const AW = 2048, AH = 1024, TW = 256, TH = 512;
const TILE = { spruce: 0, pineLow: 1, pineMid: 2, pineUp: 3, beech: 4, birchLow: 5, birchMid: 6, birchUp: 7 };
const REG = {
  spruce: [0, 512, 768, 256], pine: [768, 512, 768, 256], birch: [1536, 512, 512, 512],
  hang: [0, 768, 768, 256], beech: [768, 768, 512, 256], twig: [1280, 768, 256, 256],
};
const UW = 1024, UH = 1024;
const UREG = {
  fern: [0, 0, 256, 1024], grass: [256, 0, 256, 512], berry: [512, 0, 512, 512],
  moss: [256, 512, 256, 256], herb: [256, 768, 256, 256], litter: [512, 512, 512, 512],
};
const tileUV = (tile, u, v) => [(tile * TW + 2 + u * (TW - 4)) / AW, (2 + v * (TH - 4)) / AH];
const regUV = (r, s, t) => [(r[0] + 2 + s * (r[2] - 4)) / AW, (r[1] + 2 + t * (r[3] - 4)) / AH];
const uregUV = (r, s, t) => [(r[0] + 2 + s * (r[2] - 4)) / UW, (r[1] + 2 + t * (r[3] - 4)) / UH];

// ---------------------------------------------------------------- bark painters (u,v in [0,1), periodic)
const B = { r: 0, g: 0, b: 0, h: 0 };
function barkSpruce(u, v) {
  const wx = pfbm(u * 4, v * 8, 4, 8, 11, 3) - 0.5, wy = pfbm(u * 4, v * 8, 4, 8, 23, 3) - 0.5;
  pvor(u * 22 + wx * 3.0, v * 34 + wy * 4.0, 22, 34, 5);
  const e = VO.f2 - VO.f1, id = VO.id;
  const plate = smooth(0.0, 0.16, e) * 0.75 + 0.25 * smooth(0.3, 0.6, pfbm(u * 10, v * 20, 10, 20, 7, 2));
  const fine = pfbm(u * 32, v * 64, 32, 64, 3, 2);
  const big = pfbm(u * 2, v * 4, 2, 4, 9, 3);
  let r = 0.42 + id * 0.12 + (fine - 0.5) * 0.2, g = 0.32 + id * 0.08 + (fine - 0.5) * 0.15, b = 0.26 + id * 0.06 + (fine - 0.5) * 0.1;
  const gr = smooth(0.52, 0.68, big) * 0.55;
  r = lerp(r, 0.5, gr); g = lerp(g, 0.5, gr); b = lerp(b, 0.46, gr);
  const cr = 1 - plate, sh = 0.85 + 0.3 * (0.5 - VO.f1);
  r *= sh; g *= sh; b *= sh;
  r = lerp(r, 0.14, cr * 0.7); g = lerp(g, 0.1, cr * 0.7); b = lerp(b, 0.08, cr * 0.7);
  B.r = r; B.g = g; B.b = b; B.h = plate * (0.55 + 0.45 * (1 - VO.f1)) + fine * 0.3;
}
function barkPineLow(u, v) {
  const wx = pfbm(u * 3, v * 3, 3, 3, 31, 3) - 0.5, wy = pfbm(u * 3, v * 3, 3, 3, 37, 3) - 0.5;
  pvor(u * 7 + wx * 2.2, v * 4 + wy * 0.8, 7, 4, 41);
  const e = VO.f2 - VO.f1, id = VO.id;
  const n = pfbm(u * 16, v * 16, 16, 16, 43, 3);
  const fis = pfbm(u * 12 + wx, v * 3, 12, 3, 45, 3);
  const fur = Math.max(1 - smooth(0.02, 0.1 + n * 0.12, e), smooth(0.66, 0.74, fis) * 0.9);
  const layers = pvn(u * 10 + wx * 3, v * 60, 10, 60, 47);
  let r = 0.44 + id * 0.1 + (n - 0.5) * 0.16, g = 0.38 + id * 0.08 + (n - 0.5) * 0.12, b = 0.34 + id * 0.07 + (n - 0.5) * 0.1;
  r -= layers * 0.09; g -= layers * 0.08; b -= layers * 0.07;
  const wall = smooth(0.15, 0.6, fur), deep = smooth(0.7, 1.0, fur);
  r = lerp(r, 0.34, wall); g = lerp(g, 0.22, wall); b = lerp(b, 0.16, wall);
  r = lerp(r, 0.07, deep); g = lerp(g, 0.05, deep); b = lerp(b, 0.04, deep);
  B.r = r; B.g = g; B.b = b; B.h = (1 - fur) * (0.75 + 0.25 * n) - layers * 0.1;
}
function barkPineUp(u, v) {
  const wx = pfbm(u * 4, v * 6, 4, 6, 53, 3) - 0.5, wy = pfbm(u * 4, v * 6, 4, 6, 59, 3) - 0.5;
  pvor(u * 10 + wx * 3.0, v * 30 + wy * 4.0, 10, 30, 61);
  const e = VO.f2 - VO.f1, id = VO.id;
  const n = pfbm(u * 24, v * 48, 24, 48, 67, 2);
  const big = pfbm(u * 2, v * 3, 2, 3, 71, 3);
  const edge = (1 - smooth(0.0, 0.07, e)) * (0.55 + 0.45 * n);
  let r = 0.7 + (id - 0.5) * 0.18 + (n - 0.5) * 0.12, g = 0.46 + (id - 0.5) * 0.16 + (n - 0.5) * 0.1, b = 0.31 + (id - 0.5) * 0.12 + (n - 0.5) * 0.08;
  const pale = smooth(0.75, 0.95, id) * 0.6; r = lerp(r, 0.88, pale); g = lerp(g, 0.66, pale); b = lerp(b, 0.48, pale);
  const grey = smooth(0.6, 0.72, big) * 0.45; r = lerp(r, 0.55, grey); g = lerp(g, 0.45, grey); b = lerp(b, 0.38, grey);
  r = lerp(r, 0.36, edge * 0.85); g = lerp(g, 0.17, edge * 0.85); b = lerp(b, 0.09, edge * 0.85);
  B.r = r; B.g = g; B.b = b; B.h = (1 - edge) * (0.6 + 0.4 * VO.f1) + n * 0.15;
}
function barkBirchUp(u, v) {
  const n = pfbm(u * 4, v * 6, 4, 6, 81, 4), f = pfbm(u * 30, v * 60, 30, 60, 83, 2);
  let r = 0.9 + (n - 0.5) * 0.12 + (f - 0.5) * 0.06, g = 0.89 + (n - 0.5) * 0.12 + (f - 0.5) * 0.06, b = 0.85 + (n - 0.5) * 0.12 + (f - 0.5) * 0.06;
  const peel = smooth(0.6, 0.7, pfbm(u * 3, v * 10, 3, 10, 85, 3)) * 0.5;
  r = lerp(r, 0.93, peel); g = lerp(g, 0.83, peel); b = lerp(b, 0.75, peel);
  const ln = pvn(u * 7 + pvn(u * 2, v * 40, 2, 40, 87) * 0.8, v * 110, 7, 110, 89);
  const len = smooth(0.8, 0.86, ln);
  const scar = smooth(0.68, 0.71, pfbm(u * 3, v * 4, 3, 4, 91, 4));
  const dark = Math.max(len * 0.85, scar);
  r = lerp(r, 0.13, dark); g = lerp(g, 0.12, dark); b = lerp(b, 0.11, dark);
  B.r = r; B.g = g; B.b = b; B.h = 0.6 + (n - 0.5) * 0.3 - len * 0.35 - scar * 0.25 + peel * 0.1;
}
function barkBirchLow(u, v) {
  const wx = pfbm(u * 3, v * 2, 3, 2, 101, 3) - 0.5, wy = pfbm(u * 3, v * 2, 3, 2, 102, 3) - 0.5;
  pvor(u * 6 + wx * 1.5, v * 4 + wy * 1.2, 6, 4, 103);
  const e = VO.f2 - VO.f1, id = VO.id;
  const n = pfbm(u * 20, v * 30, 20, 30, 107, 3);
  const fur = 1 - smooth(0.02, 0.2, e);
  let r = 0.27 + (n - 0.5) * 0.16 + id * 0.06, g = 0.26 + (n - 0.5) * 0.15 + id * 0.05, b = 0.25 + (n - 0.5) * 0.14 + id * 0.05;
  const white = smooth(0.66, 0.74, pfbm(u * 6, v * 4, 6, 4, 109, 4)) * (1 - fur) * 0.55;
  r = lerp(r, 0.8, white); g = lerp(g, 0.78, white); b = lerp(b, 0.74, white);
  r = lerp(r, 0.05, fur); g = lerp(g, 0.045, fur); b = lerp(b, 0.04, fur);
  B.r = r; B.g = g; B.b = b; B.h = (1 - fur) * (0.7 + 0.3 * n);
}
function barkBeech(u, v) {
  const n = pfbm(u * 4, v * 8, 4, 8, 121, 4), f = pfbm(u * 24, v * 48, 24, 48, 123, 2);
  const ring = pvn(u * 3, v * 70, 3, 70, 125);
  let r = 0.56 + (n - 0.5) * 0.18 + (f - 0.5) * 0.06, g = 0.56 + (n - 0.5) * 0.18 + (f - 0.5) * 0.06, b = 0.52 + (n - 0.5) * 0.16 + (f - 0.5) * 0.06;
  const alg = smooth(0.55, 0.7, pfbm(u * 3, v * 5, 3, 5, 127, 3)) * 0.5;
  r = lerp(r, 0.42, alg); g = lerp(g, 0.5, alg); b = lerp(b, 0.36, alg);
  const lich = smooth(0.72, 0.76, pfbm(u * 8, v * 16, 8, 16, 129, 3)) * 0.7;
  r = lerp(r, 0.78, lich); g = lerp(g, 0.8, lich); b = lerp(b, 0.72, lich);
  const rl = smooth(0.8, 0.9, ring) * 0.22; r -= rl; g -= rl; b -= rl;
  B.r = r; B.g = g; B.b = b; B.h = 0.5 + (n - 0.5) * 0.4 - rl + lich * 0.1;
}
function blendTile(fa, fb, seed) {
  return (u, v) => {
    fa(u, v); const r = B.r, g = B.g, b = B.b, h = B.h;
    fb(u, v);
    const n = pfbm(u * 3, v * 2, 3, 2, seed, 3);
    const w = smooth(0.3, 0.7, v + (n - 0.5) * 1.1 * Math.sin(Math.PI * v));
    B.r = lerp(r, B.r, w); B.g = lerp(g, B.g, w); B.b = lerp(b, B.b, w); B.h = lerp(h, B.h, w);
  };
}

// ---------------------------------------------------------------- canvas painters for foliage / undergrowth
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
function pointAlong(pts, d) {
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1], l = Math.hypot(pts[i][0] - ax, pts[i][1] - ay);
    if (d <= l || i === pts.length - 1) { const f = Math.min(1, d / (l || 1)); return [ax + (pts[i][0] - ax) * f, ay + (pts[i][1] - ay) * f, (pts[i][0] - ax) / (l || 1), (pts[i][1] - ay) / (l || 1)]; }
    d -= l;
  }
  return [pts[0][0], pts[0][1], 1, 0];
}
function polyLen(pts) { let l = 0; for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return l; }
// needles along a polyline, sorted into colour buckets (Path2D) for fast stroking
function needles(P, pts, o, rnd) {
  const total = polyLen(pts) || 1;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1], bx = pts[i][0], by = pts[i][1];
    const sl = Math.hypot(bx - ax, by - ay); if (sl < 1e-3) continue;
    const dx = (bx - ax) / sl, dy = (by - ay) / sl;
    for (let d = 0; d < sl; d += o.step) {
      const px = ax + dx * d, py = ay + dy * d, s = (acc + d) / total;
      for (let side = -1; side <= 1; side += 2) {
        const a = side * o.ang * (0.75 + rnd() * 0.5), ca = Math.cos(a), sa = Math.sin(a);
        const nx = dx * ca - dy * sa, ny = dx * sa + dy * ca;
        const L = o.len * (0.7 + rnd() * 0.6) * (1 - 0.4 * s * s);
        const p = P[o.pick(s, s > 1 - o.tipFrac, rnd)];
        p.moveTo(px, py); p.lineTo(px + nx * L, py + ny * L);
      }
    }
    acc += sl;
  }
}
const SPRUCE_COLS = ['#0f220e', '#152d16', '#1b371c', '#234323', '#2c4f2a', '#4a6c33', '#5e7f3e'];
const sprucePick = (s, tip, r) => (tip ? 5 + (r() < 0.45 ? 1 : 0) : Math.min(4, Math.floor(r() * 3.2 + s * 1.6)));
function strokeBuckets(g, P, cols, w) { cols.forEach((c, i) => { g.strokeStyle = c; g.lineWidth = w; g.stroke(P[i]); }); }

function drawSpruceTop(g, rnd) {
  const P = SPRUCE_COLS.map(() => new Path2D());
  const cy = 128, ph = rnd() * 6;
  const ay = (x) => cy + Math.sin(x * 0.012 + ph) * 5;
  const axis = []; for (let i = 0; i <= 24; i++) { const x = 4 + (i / 24) * 744; axis.push([x, ay(x)]); }
  g.strokeStyle = '#3a2a1e';
  for (let i = 1; i < axis.length; i++) { g.lineWidth = 4.5 * (1 - i / axis.length) + 1; g.beginPath(); g.moveTo(axis[i - 1][0], axis[i - 1][1]); g.lineTo(axis[i][0], axis[i][1]); g.stroke(); }
  const shoots = [axis];
  let side = 1;
  for (let x = 20; x < 715; x += 13 + rnd() * 11) {
    side = -side; const s = x / 760;
    const L = Math.pow(1 - s, 0.6) * 150 + 22 + rnd() * 16;
    const pts = [[x, ay(x)]];
    const ang = side * (0.85 + rnd() * 0.3);
    let px = x, py = ay(x);
    for (let k = 1; k <= 4; k++) { const a = ang * (1 - 0.16 * k); px += (Math.cos(a) * L) / 4; py = clamp(py + (Math.sin(a) * L) / 4, 8, 248); pts.push([px, py]); }
    shoots.push(pts);
    let ts = 1;
    for (let d = 12; d < L * 0.82; d += 10 + rnd() * 7) {
      ts = -ts; const f = d / L, q = pointAlong(pts, d);
      const L2 = (1 - f) * L * 0.42 + 5, a2 = Math.atan2(q[3], q[2]) + ts * (0.75 + rnd() * 0.3);
      shoots.push([[q[0], q[1]], [q[0] + Math.cos(a2) * L2 * 0.5, q[1] + Math.sin(a2) * L2 * 0.5], [q[0] + Math.cos(a2 - ts * 0.15) * L2, q[1] + Math.sin(a2 - ts * 0.15) * L2]]);
    }
  }
  g.lineWidth = 1.1; g.strokeStyle = '#2e2418';
  for (let i = 1; i < shoots.length; i++) { const sh = shoots[i]; g.beginPath(); g.moveTo(sh[0][0], sh[0][1]); for (let k = 1; k < sh.length; k++) g.lineTo(sh[k][0], sh[k][1]); g.stroke(); }
  for (const sh of shoots) needles(P, sh, { step: 1.5, ang: 0.95, len: sh === axis ? 11 : 9, tipFrac: 0.2, pick: sprucePick }, rnd);
  strokeBuckets(g, P, SPRUCE_COLS, 1.35);
}
function drawSpruceHang(g, rnd) {
  const P = SPRUCE_COLS.map(() => new Path2D());
  g.strokeStyle = '#3a2a1e'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, 6); g.lineTo(768, 8); g.stroke();
  g.lineWidth = 1;
  for (let x = 26; x < 760; x += 6 + rnd() * 7) {
    const s = x / 768, bell = Math.pow(Math.sin(Math.PI * Math.min(1, s * 1.05 + 0.05)), 0.6);
    const L = (30 + 205 * bell) * (0.55 + 0.5 * rnd());
    let px = x, py = 6 + rnd() * 5, drift = (rnd() - 0.3) * 0.4;
    const pts = [[px, py]];
    for (let k = 1; k <= 6; k++) { drift += (rnd() - 0.5) * 0.15; px += (Math.sin(drift) * L) / 6; py += (Math.cos(drift) * L) / 6; pts.push([px, py]); }
    g.strokeStyle = '#2e2418'; g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (let k = 1; k < pts.length; k++) g.lineTo(pts[k][0], pts[k][1]); g.stroke();
    needles(P, pts, { step: 1.7, ang: 1.1, len: 7.5, tipFrac: 0.22, pick: sprucePick }, rnd);
  }
  strokeBuckets(g, P, SPRUCE_COLS, 1.3);
}
function drawPine(g, rnd) {
  const cols = ['#24382a', '#2e4633', '#38533c', '#425f44', '#4f6c4d', '#5e7a58', '#718c66'];
  const P = cols.map(() => new Path2D());
  const tufts = [];
  const twig = (x, y, a, L, w, d) => {
    const pts = [[x, y]]; let px = x, py = y, aa = a;
    for (let k = 0; k < 3; k++) { aa += (rnd() - 0.5) * 0.5; px += (Math.cos(aa) * L) / 3; py += (Math.sin(aa) * L) / 3; pts.push([px, py]); }
    g.strokeStyle = '#4a3326';
    for (let k = 1; k < pts.length; k++) { g.lineWidth = w * (1 - k / 4.5); g.beginPath(); g.moveTo(pts[k - 1][0], pts[k - 1][1]); g.lineTo(pts[k][0], pts[k][1]); g.stroke(); }
    tufts.push([px, py, aa, 1.2]);
    for (let k = 0; k < 4; k++) { const q = pointAlong(pts, polyLen(pts) * (0.35 + 0.6 * rnd())); tufts.push([q[0], q[1], aa + (rnd() - 0.5) * 1.8, 0.75 + rnd() * 0.35]); }
    if (d < 2) { const n = 2 + (rnd() < 0.5 ? 1 : 0); for (let i = 0; i < n; i++) { const q = pts[1 + Math.floor(rnd() * 2)]; twig(q[0], q[1], a + (i - (n - 1) / 2) * 0.5 + (rnd() - 0.5) * 0.3 - (y - 128) * 0.002, L * 0.66, w * 0.65, d + 1); } }
  };
  twig(0, 128, 0, 380, 7, 0);
  for (const [x, y, a, sz] of tufts) {
    for (let i = 0; i < 80; i++) {
      const na = a + (rnd() - 0.5) * 3.2, L = (34 + rnd() * 34) * sz, bend = (rnd() - 0.5) * 8;
      const ex = x + Math.cos(na) * L, ey = y + Math.sin(na) * L;
      const ci = Math.min(6, Math.floor(rnd() * 4 + (Math.sin(na) < 0 ? 2.5 : 0.5)));
      P[ci].moveTo(x, y); P[ci].quadraticCurveTo(x + Math.cos(na) * L * 0.5 - Math.sin(na) * bend, y + Math.sin(na) * L * 0.5 + Math.cos(na) * bend, ex, ey);
    }
  }
  strokeBuckets(g, P, cols, 1.5);
}
function leafPath(g, L, W, shape) {
  g.beginPath(); g.moveTo(0, 0);
  if (shape === 1) { g.bezierCurveTo(L * 0.05, -W * 0.8, L * 0.45, -W * 0.6, L, 0); g.bezierCurveTo(L * 0.45, W * 0.6, L * 0.05, W * 0.8, 0, 0); }
  else { g.bezierCurveTo(L * 0.25, -W * 0.66, L * 0.75, -W * 0.58, L, 0); g.bezierCurveTo(L * 0.75, W * 0.58, L * 0.25, W * 0.66, 0, 0); }
  g.closePath();
}
function drawLeaf(g, x, y, ang, L, W, col, light, dark, shape, veins) {
  g.save(); g.translate(x, y); g.rotate(ang);
  g.strokeStyle = dark; g.lineWidth = 0.9; g.beginPath(); g.moveTo(-4, 0); g.lineTo(0, 0); g.stroke();
  leafPath(g, L, W, shape); g.fillStyle = col; g.fill();
  g.save(); g.clip(); g.globalAlpha = 0.3; g.fillStyle = light; g.fillRect(0, -W, L, W); g.restore();
  g.globalAlpha = 0.55; g.strokeStyle = dark; g.lineWidth = 0.8; g.beginPath(); g.moveTo(0, 0); g.lineTo(L * 0.92, 0);
  if (veins) for (let k = 1; k <= 6; k++) { const vx = (L * k) / 7.5, h = W * 0.42 * Math.sin((Math.PI * k) / 7.5); g.moveTo(vx, 0); g.lineTo(vx + L * 0.09, -h); g.moveTo(vx, 0); g.lineTo(vx + L * 0.09, h); }
  g.stroke(); g.globalAlpha = 1;
  g.restore();
}
function drawBirch(g, rnd) {
  const cols = ['#4f6e26', '#5c7d2c', '#6a8c33', '#78993a', '#87a643', '#97ae4c', '#a3ad48'];
  g.strokeStyle = '#3b2e26'; g.lineWidth = 3.2; g.beginPath(); g.moveTo(16, 34); g.quadraticCurveTo(256, 12, 496, 22); g.stroke();
  const nT = 11;
  for (let i = 0; i < nT; i++) {
    const x0 = 30 + i * (450 / (nT - 1)) + (rnd() - 0.5) * 30, y0 = 30 - (x0 / 512) * 8;
    const len = 260 + rnd() * 220, sway = (rnd() - 0.5) * 150;
    const cx = x0 + sway * 0.15, cy = y0 + len * 0.5, ex = x0 + sway, ey = Math.min(505, y0 + len);
    g.strokeStyle = '#4a3a2e'; g.lineWidth = 1.3; g.beginPath(); g.moveTo(x0, y0); g.quadraticCurveTo(cx, cy, ex, ey); g.stroke();
    for (let d = 22; d < len; d += 6 + rnd() * 5) {
      const t = d / len, it = 1 - t;
      const x = it * it * x0 + 2 * it * t * cx + t * t * ex, y = it * it * y0 + 2 * it * t * cy + t * t * ey;
      const tx = 2 * it * (cx - x0) + 2 * t * (ex - cx), ty = 2 * it * (cy - y0) + 2 * t * (ey - cy);
      const side = rnd() < 0.5 ? -1 : 1, ang = Math.atan2(ty, tx) + side * (0.35 + rnd() * 0.75);
      const L = 17 + rnd() * 9, c = cols[Math.floor(rnd() * cols.length)];
      drawLeaf(g, x, y, ang, L, L * 0.7, c, '#c6d27a', '#36481c', 1, false);
    }
  }
}
function drawBeech(g, rnd) {
  const cols = ['#3c6620', '#477428', '#538230', '#5f8f36', '#6b9a3d'];
  const pts = []; for (let i = 0; i <= 9; i++) pts.push([i * 54 + (rnd() - 0.5) * 6, 128 + (i % 2 ? 6 : -6) - i * 1.2]);
  g.strokeStyle = '#4d4036'; g.lineWidth = 2.6; g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); pts.forEach((p) => g.lineTo(p[0], p[1])); g.stroke();
  const leaves = [];
  pts.forEach((p, i) => {
    if (i === 0) return;
    const side = i % 2 ? 1 : -1, L = 58 + rnd() * 18;
    leaves.push([p[0], p[1], side * (1.0 + rnd() * 0.35) - 0.1 * side, L]);
    if (i > 0 && i < 9) {
      const a = side * -1 * (0.7 + rnd() * 0.3), l2 = 80 + rnd() * 40;
      const ex = p[0] + Math.cos(a) * l2, ey = p[1] + Math.sin(a) * l2;
      g.lineWidth = 1.4; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(ex, ey); g.stroke();
      for (let k = 1; k <= 4; k++) { const f = k / 4, q = [p[0] + (ex - p[0]) * f, p[1] + (ey - p[1]) * f]; leaves.push([q[0], q[1], a + (k % 2 ? 0.9 : -0.9), 44 + rnd() * 16]); }
    }
  });
  leaves.push([pts[9][0] - 30, pts[9][1], -0.05, 50]);
  for (const [x, y, a, L] of leaves) drawLeaf(g, x, y, a, L, L * 0.6, cols[Math.floor(rnd() * cols.length)], '#b5d07a', '#2a4416', 0, true);
}
function drawTwig(g, rnd) {
  const cols = ['#5d544b', '#4a423a', '#6d6358', '#3f3832'];
  const rec = (x, y, a, L, w, d) => {
    let px = x, py = y; const pts = [[x, y]];
    for (let k = 0; k < 3; k++) { a += (rnd() - 0.5) * 0.5; px += (Math.cos(a) * L) / 3; py += (Math.sin(a) * L) / 3; pts.push([px, py]); }
    g.strokeStyle = cols[Math.floor(rnd() * cols.length)];
    for (let k = 1; k < 4; k++) { g.lineWidth = Math.max(0.7, w * (1 - k / 4)); g.beginPath(); g.moveTo(pts[k - 1][0], pts[k - 1][1]); g.lineTo(pts[k][0], pts[k][1]); g.stroke(); }
    if (d < 4) { const n = 2 + (rnd() < 0.4 ? 1 : 0); for (let i = 0; i < n; i++) { const q = pts[1 + Math.floor(rnd() * 3)]; rec(q[0], q[1], a + (rnd() < 0.5 ? -1 : 1) * (0.4 + rnd() * 0.6), L * 0.55, w * 0.62, d + 1); } }
    if (d > 1 && rnd() < 0.15) { g.fillStyle = '#6f7564'; g.beginPath(); g.arc(px, py, 1 + rnd(), 0, TAU); g.fill(); }
  };
  rec(0, 128, 0, 160, 5, 0);
}
// undergrowth
function drawFern(g, rnd) {
  const cols = ['#355e1d', '#3f6b24', '#4a782a', '#558531', '#619136'];
  const rx = (t) => 128 + Math.sin(t * 2.2) * 8, ry = (t) => 1016 - t * 1000;
  g.strokeStyle = '#56702e';
  for (let i = 1; i <= 40; i++) { const t0 = (i - 1) / 40, t1 = i / 40; g.lineWidth = 3.5 * (1 - t0) + 0.6; g.beginPath(); g.moveTo(rx(t0), ry(t0)); g.lineTo(rx(t1), ry(t1)); g.stroke(); }
  const P = cols.map(() => new Path2D()), M = new Path2D();
  for (let t = 0.06; t < 0.985; t += 0.031) {
    for (let side = -1; side <= 1; side += 2) {
      const tt = t + side * 0.008;
      const len = 116 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.12 + tt * 0.92)), 0.8) * (tt < 0.15 ? 0.55 + tt * 3 : 1);
      const ang = 0.38 + tt * 0.25, dx = side * Math.cos(ang), dy = -Math.sin(ang);
      const bx = rx(tt), by = ry(tt), path = P[Math.floor(rnd() * cols.length)];
      M.moveTo(bx, by); M.lineTo(bx + dx * len, by + dy * len);
      for (let d = 4; d < len; d += 5.5) {
        const f = d / len, w = 7 * (1 - f * 0.75) + 1, px = bx + dx * d, py = by + dy * d;
        for (let s2 = -1; s2 <= 1; s2 += 2) {
          const cx = px - dy * s2 * w * 0.55 + dx * w * 0.25, cy = py + dx * s2 * w * 0.55 + dy * w * 0.25;
          path.moveTo(cx + w * 0.8, cy); path.ellipse(cx, cy, w * 0.8, w * 0.5, Math.atan2(dy, dx) + s2 * 0.6, 0, TAU);
        }
      }
    }
  }
  cols.forEach((c, i) => { g.fillStyle = c; g.fill(P[i]); });
  g.strokeStyle = '#2e4f19'; g.lineWidth = 1; g.stroke(M);
}
function drawGrass(g, rnd) {
  const cols = ['#4c6a26', '#5b7a2e', '#6a8a36', '#7d9440', '#8f9c52', '#a39f66'];
  const blades = [];
  for (let i = 0; i < 80; i++) blades.push(150 + rnd() * 350);
  blades.sort((a, b) => a - b);
  for (const h of blades) {
    const bx = 128 + (rnd() - 0.5) * 70, by = 512, lean = (rnd() - 0.5) * 1.5 * (1 - h / 650);
    const tx = bx + lean * h * 0.8 + (rnd() - 0.5) * 40, ty = 512 - h, cx = bx + (tx - bx) * 0.2, cy = by - h * 0.6, w = 2 + rnd() * 1.8;
    g.fillStyle = cols[Math.min(5, Math.floor(rnd() * 4 + (h > 380 ? 2 : 0)))];
    g.beginPath(); g.moveTo(bx - w, by); g.quadraticCurveTo(cx - w * 0.6, cy, tx, ty); g.quadraticCurveTo(cx + w * 0.6, cy, bx + w, by); g.closePath(); g.fill();
  }
}
function drawBerry(g, rnd) {
  const cols = ['#21431a', '#2a4f1e', '#335b22', '#3d6727', '#47712c'];
  const leaves = [], berries = [];
  const stem = (x, y, a, L, w, d) => {
    let px = x, py = y; const pts = [[x, y]];
    for (let k = 0; k < 4; k++) { a += (k % 2 ? 0.28 : -0.28) + (rnd() - 0.5) * 0.2; px += (Math.cos(a) * L) / 4; py += (Math.sin(a) * L) / 4; pts.push([px, py]); }
    g.strokeStyle = '#4c7a2c'; g.lineWidth = w; g.beginPath(); g.moveTo(x, y); pts.forEach((p) => g.lineTo(p[0], p[1])); g.stroke();
    const tot = polyLen(pts);
    let side = 1;
    for (let d = tot * 0.2; d < tot; d += 11 + rnd() * 6) {
      side = -side; const q = pointAlong(pts, d);
      leaves.push([q[0], q[1], Math.atan2(q[3], q[2]) + side * (0.6 + rnd() * 0.6), 17 + rnd() * 7]);
      if (rnd() < 0.12) berries.push([q[0] + (rnd() - 0.5) * 6, q[1] + 6]);
    }
    if (d < 1) for (let i = 0; i < 2; i++) { const q = pointAlong(pts, tot * (0.4 + rnd() * 0.4)); stem(q[0], q[1], a + (rnd() < 0.5 ? -1 : 1) * (0.6 + rnd() * 0.4), L * 0.4, w * 0.7, d + 1); }
  };
  for (let i = 0; i < 13; i++) stem(256 + (rnd() - 0.5) * 320, 512, -Math.PI / 2 + (rnd() - 0.5) * 0.9, 260 + rnd() * 160, 2.4, 0);
  for (const [x, y, a, L] of leaves) drawLeaf(g, x, y, a, L, L * 0.62, rnd() < 0.03 ? '#8a4a2a' : cols[Math.floor(rnd() * cols.length)], '#88a860', '#18301a', 0, false);
  for (const [x, y] of berries) { g.fillStyle = '#232a48'; g.beginPath(); g.arc(x, y, 5.5, 0, TAU); g.fill(); g.fillStyle = 'rgba(140,155,200,0.55)'; g.beginPath(); g.arc(x - 1.6, y - 1.8, 2, 0, TAU); g.fill(); }
}
function blobR(rnd, R) { const ph = [rnd() * TAU, rnd() * TAU, rnd() * TAU]; return (a) => R * (0.8 + 0.1 * Math.sin(a * 3 + ph[0]) + 0.06 * Math.sin(a * 5 + ph[1]) + 0.04 * Math.sin(a * 9 + ph[2])); }
function drawMoss(g, rnd) {
  const cols = ['#2c4416', '#36521a', '#43611f', '#516f25', '#5f7d2c', '#6e8a34'];
  const R = blobR(rnd, 118);
  g.fillStyle = '#2a3f15'; g.beginPath();
  for (let i = 0; i <= 64; i++) { const a = (i / 64) * TAU, r = R(a) * 0.9; g.lineTo(128 + Math.cos(a) * r, 128 + Math.sin(a) * r); }
  g.fill();
  const P = cols.map(() => new Path2D());
  for (let i = 0; i < 9000; i++) {
    const a = rnd() * TAU, rr = Math.sqrt(rnd()) * R(a), x = 128 + Math.cos(a) * rr, y = 128 + Math.sin(a) * rr, p = P[Math.floor(rnd() * cols.length)];
    for (let k = 0; k < 3; k++) { const b = rnd() * TAU, l = 1.5 + rnd() * 2.5; p.moveTo(x, y); p.lineTo(x + Math.cos(b) * l, y + Math.sin(b) * l); }
  }
  strokeBuckets(g, P, cols, 1.1);
}
function drawHerb(g, rnd) {
  const cols = ['#5e8c32', '#6c9a3a', '#7aa845', '#87b24f'];
  for (let i = 0; i < 26; i++) {
    const a = rnd() * TAU, rr = Math.sqrt(rnd()) * 100, x = 128 + Math.cos(a) * rr, y = 128 + Math.sin(a) * rr, sz = 12 + rnd() * 8, a0 = rnd() * TAU;
    for (let k = 0; k < 3; k++) {
      const b = a0 + (k * TAU) / 3, c = cols[Math.floor(rnd() * cols.length)];
      g.save(); g.translate(x, y); g.rotate(b);
      g.fillStyle = c; g.beginPath(); g.moveTo(0, 0);
      g.bezierCurveTo(sz * 0.2, -sz * 0.7, sz * 1.1, -sz * 0.75, sz, 0); g.bezierCurveTo(sz * 1.1, sz * 0.75, sz * 0.2, sz * 0.7, 0, 0); g.fill();
      g.strokeStyle = 'rgba(40,70,20,0.6)'; g.lineWidth = 0.8; g.beginPath(); g.moveTo(0, 0); g.lineTo(sz * 0.95, 0); g.stroke();
      g.restore();
    }
  }
}
function drawLitter(g, rnd) {
  const R = blobR(rnd, 238);
  const ncols = ['#6b4a2c', '#7d5733', '#5a3d24', '#8e6a42', '#4a3220', '#9a7a52'];
  const P = ncols.map(() => new Path2D());
  for (let i = 0; i < 11000; i++) {
    const a = rnd() * TAU, rr = Math.sqrt(rnd()) * R(a);
    if (rr > R(a) * 0.75 && rnd() < (rr / R(a) - 0.75) * 4) continue;
    const x = 256 + Math.cos(a) * rr, y = 256 + Math.sin(a) * rr, b = rnd() * TAU, l = 7 + rnd() * 8;
    const p = P[Math.floor(rnd() * ncols.length)]; p.moveTo(x, y); p.lineTo(x + Math.cos(b) * l, y + Math.sin(b) * l);
  }
  strokeBuckets(g, P, ncols, 1.4);
  for (let i = 0; i < 22; i++) { // old leaves
    const a = rnd() * TAU, rr = Math.sqrt(rnd()) * 180;
    g.save(); g.translate(256 + Math.cos(a) * rr, 256 + Math.sin(a) * rr); g.rotate(rnd() * TAU);
    leafPath(g, 26 + rnd() * 12, 16, 0); g.fillStyle = ['#7a5a34', '#8d6b3e', '#6a4a2a'][i % 3]; g.fill(); g.restore();
  }
  for (let i = 0; i < 7; i++) { // twigs
    const a = rnd() * TAU, rr = Math.sqrt(rnd()) * 170, x = 256 + Math.cos(a) * rr, y = 256 + Math.sin(a) * rr, b = rnd() * TAU, l = 40 + rnd() * 70;
    g.strokeStyle = '#4a3f36'; g.lineWidth = 2 + rnd() * 1.5; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(b) * l, y + Math.sin(b) * l); g.stroke();
  }
  for (let i = 0; i < 6; i++) { // spruce cones
    const a = rnd() * TAU, rr = Math.sqrt(rnd()) * 170;
    g.save(); g.translate(256 + Math.cos(a) * rr, 256 + Math.sin(a) * rr); g.rotate(rnd() * TAU);
    g.fillStyle = '#5a3a22'; g.beginPath(); g.ellipse(0, 0, 26, 9, 0, 0, TAU); g.fill();
    g.strokeStyle = '#7a5232'; g.lineWidth = 1.2;
    for (let k = -22; k < 24; k += 5) { g.beginPath(); g.arc(k, 0, 6, -1.2, 1.2); g.stroke(); }
    g.restore();
  }
  for (let i = 0; i < 30; i++) { const a = rnd() * TAU, rr = Math.sqrt(rnd()) * 190; g.fillStyle = ['#4a6a22', '#5a7c2a'][i % 2]; g.beginPath(); g.arc(256 + Math.cos(a) * rr, 256 + Math.sin(a) * rr, 3 + rnd() * 6, 0, TAU); g.fill(); }
}

// paint a canvas region into the atlas buffers; transparent texels get a nearby average colour (no dark halos in mips)
function paintRegion(col, hgt, W, R, S, fn, seed) {
  const w = Math.round(R[2] * S), h = Math.round(R[3] * S), x0 = Math.round(R[0] * S), y0 = Math.round(R[1] * S);
  const cv = makeCanvas(w, h), g = cv.getContext('2d');
  g.scale(S, S); g.lineCap = 'round'; g.lineJoin = 'round';
  fn(g, mulberry32(seed));
  const d = g.getImageData(0, 0, w, h).data;
  const BS = 8, bw = Math.ceil(w / BS), bh = Math.ceil(h / BS), acc = new Float32Array(bw * bh * 4);
  let tr = 0, tg = 0, tb = 0, tn = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (d[i + 3] > 128) { const k = (((y / BS) | 0) * bw + ((x / BS) | 0)) * 4; acc[k] += d[i]; acc[k + 1] += d[i + 1]; acc[k + 2] += d[i + 2]; acc[k + 3]++; tr += d[i]; tg += d[i + 1]; tb += d[i + 2]; tn++; }
  }
  tn = tn || 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, a = d[i + 3];
    let r = d[i], gg = d[i + 1], b = d[i + 2];
    if (a < 24) {
      const bx = (x / BS) | 0, by = (y / BS) | 0; let sr = 0, sg = 0, sb = 0, sn = 0;
      for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        const X = bx + k, Y = by + j; if (X < 0 || Y < 0 || X >= bw || Y >= bh) continue;
        const q = (Y * bw + X) * 4; sr += acc[q]; sg += acc[q + 1]; sb += acc[q + 2]; sn += acc[q + 3];
      }
      if (sn > 0) { r = sr / sn; gg = sg / sn; b = sb / sn; } else { r = tr / tn; gg = tg / tn; b = tb / tn; }
    }
    const o = (y0 + y) * W + x0 + x;
    col[o * 4] = r; col[o * 4 + 1] = gg; col[o * 4 + 2] = b; col[o * 4 + 3] = a;
    hgt[o] = (a / 255) * (0.35 + (0.65 * (0.3 * r + 0.59 * gg + 0.11 * b)) / 255);
  }
}
function normalsRegion(nor, hgt, W, x0, y0, w, h, k, wrap) {
  const at = (x, y) => {
    if (wrap) { x = ((x % w) + w) % w; y = ((y % h) + h) % h; } else { x = clamp(x, 0, w - 1); y = clamp(y, 0, h - 1); }
    return hgt[(y0 + y) * W + x0 + x];
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const nx = (at(x - 1, y) - at(x + 1, y)) * k, ny = (at(x, y - 1) - at(x, y + 1)) * k, l = Math.hypot(nx, ny, 1);
    const o = ((y0 + y) * W + x0 + x) * 4;
    nor[o] = (nx / l * 0.5 + 0.5) * 255; nor[o + 1] = (ny / l * 0.5 + 0.5) * 255; nor[o + 2] = (1 / l * 0.5 + 0.5) * 255; nor[o + 3] = 255;
  }
}
function dataTex(arr, W, H, srgb, aniso) {
  const t = new THREE.DataTexture(arr, W, H, THREE.RGBAFormat);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.anisotropy = aniso || 1; t.flipY = false; t.needsUpdate = true;
  return t;
}
function paintTreeAtlas(S, aniso) {
  const W = AW * S, H = AH * S, col = new Uint8Array(W * H * 4), hgt = new Float32Array(W * H), nor = new Uint8Array(W * H * 4);
  const tiles = [barkSpruce, barkPineLow, blendTile(barkPineLow, barkPineUp, 77), barkPineUp, barkBeech, barkBirchLow, blendTile(barkBirchLow, barkBirchUp, 79), barkBirchUp];
  const tw = TW * S, th = TH * S;
  tiles.forEach((fn, k) => {
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      fn((x + 0.5) / tw, (y + 0.5) / th);
      const i = y * W + k * tw + x;
      col[i * 4] = clamp(B.r, 0, 1) * 255; col[i * 4 + 1] = clamp(B.g, 0, 1) * 255; col[i * 4 + 2] = clamp(B.b, 0, 1) * 255; col[i * 4 + 3] = 255;
      hgt[i] = B.h;
    }
    normalsRegion(nor, hgt, W, k * tw, 0, tw, th, 3.2 * S, true);
  });
  const fol = [[REG.spruce, drawSpruceTop, 1], [REG.hang, drawSpruceHang, 2], [REG.pine, drawPine, 3], [REG.beech, drawBeech, 4], [REG.twig, drawTwig, 5], [REG.birch, drawBirch, 6]];
  for (const [R, fn, seed] of fol) { paintRegion(col, hgt, W, R, S, fn, seed); normalsRegion(nor, hgt, W, R[0] * S, R[1] * S, R[2] * S, R[3] * S, 1.4 * S, false); }
  return { map: dataTex(col, W, H, true, aniso), nor: dataTex(nor, W, H, false, aniso) };
}
function paintUnderAtlas(S, aniso) {
  const W = UW * S, H = UH * S, col = new Uint8Array(W * H * 4), hgt = new Float32Array(W * H), nor = new Uint8Array(W * H * 4);
  const regs = [[UREG.fern, drawFern, 11], [UREG.grass, drawGrass, 12], [UREG.berry, drawBerry, 13], [UREG.moss, drawMoss, 14], [UREG.herb, drawHerb, 15], [UREG.litter, drawLitter, 16]];
  for (const [R, fn, seed] of regs) { paintRegion(col, hgt, W, R, S, fn, seed); normalsRegion(nor, hgt, W, R[0] * S, R[1] * S, R[2] * S, R[3] * S, 1.6 * S, false); }
  return { map: dataTex(col, W, H, true, aniso), nor: dataTex(nor, W, H, false, aniso) };
}

// ---------------------------------------------------------------- materials: wind, translucency, alpha-mip fix
const U = {
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector3(0.8, 0.6, 1) },
  uSunView: { value: new THREE.Vector3(0, 1, 0) },
  uSunCol: { value: new THREE.Color(0, 0, 0) },
};
const VERT_PARS = /* glsl */ `
attribute vec3 aWind;
uniform float uTime;
uniform vec3 uWind;
varying float vTrans;
`;
const VERT_WIND = /* glsl */ `
vec3 transformed = vec3( position );
{
  vec3 ip = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 ldir = vec3(uWind.x, 0.0, uWind.y);
  #ifdef USE_INSTANCING
    ip += instanceMatrix[3].xyz;
    ldir = normalize((vec4(ldir, 0.0) * instanceMatrix).xyz);
  #endif
  float ph = ip.x * 0.093 + ip.z * 0.071;
  float gust = 0.6 + 0.4 * sin(uTime * 0.31 + ph * 0.7) * sin(uTime * 0.17 + ph * 0.4 + 1.3);
  float sw = (sin(uTime * 0.83 + ph) * 0.65 + sin(uTime * 1.61 + ph * 1.7) * 0.35 + 0.35) * gust * uWind.z;
  transformed += ldir * (aWind.x * sw);
  float fl = aWind.y * uWind.z * gust;
  transformed += vec3(sin(uTime * 4.3 + position.y * 2.1 + ph * 5.0), sin(uTime * 3.1 + position.x * 2.7 + ph * 3.0) * 0.6, cos(uTime * 3.7 + position.z * 2.3 + ph * 4.0)) * fl;
  vTrans = aWind.z;
}
`;
const FRAG_PARS = /* glsl */ `
uniform vec3 uSunView;
uniform vec3 uSunCol;
varying float vTrans;
`;
const MIPFIX = /* glsl */ `
#ifdef USE_MAP
{
  vec2 tsz = vec2(textureSize(map, 0));
  vec2 ddx = dFdx(vMapUv * tsz), ddy = dFdy(vMapUv * tsz);
  float mip = max(0.0, 0.5 * log2(max(dot(ddx, ddx), dot(ddy, ddy))));
  diffuseColor.a *= 1.0 + mip * 0.3;
}
#endif
`;
const TRANS = /* glsl */ `
{
  vec3 Vd = normalize(vViewPosition);
  float back = pow(clamp(dot(-Vd, uSunView), 0.0, 1.0), 4.0);
  totalEmissiveRadiance += diffuseColor.rgb * uSunCol * vTrans * (0.15 + 1.1 * back);
}
`;
const patchV = (vs) => vs.replace('#include <common>', '#include <common>\n' + VERT_PARS).replace('#include <begin_vertex>', VERT_WIND);
function patchF(fs) {
  return fs.replace('#include <common>', '#include <common>\n' + FRAG_PARS)
    .replace('#include <map_fragment>', '#include <map_fragment>\n' + MIPFIX)
    .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''))
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + TRANS);
}
function makeMat(tex, key) {
  const m = new THREE.MeshStandardMaterial({
    map: tex.map, normalMap: tex.nor, normalScale: new THREE.Vector2(1, 1), roughness: 0.88, metalness: 0,
    vertexColors: true, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true,
  });
  m.onBeforeCompile = (sh) => { Object.assign(sh.uniforms, U); sh.vertexShader = patchV(sh.vertexShader); sh.fragmentShader = patchF(sh.fragmentShader); };
  m.customProgramCacheKey = () => 'flora-' + key;
  return m;
}
function makeDepth() {
  const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  d.onBeforeCompile = (sh) => { sh.uniforms.uTime = U.uTime; sh.uniforms.uWind = U.uWind; sh.vertexShader = patchV(sh.vertexShader); };
  d.customProgramCacheKey = () => 'flora-depth';
  return d;
}

// ---------------------------------------------------------------- geometry builder
class GB {
  constructor() { this.P = []; this.N = []; this.UV = []; this.C = []; this.W = []; this.I = []; this.n = 0; }
  v(p, n, uv, c, w) {
    this.P.push(p[0], p[1], p[2]); this.N.push(n[0], n[1], n[2]); this.UV.push(uv[0], uv[1]);
    this.C.push(c[0], c[1], c[2]); this.W.push(w[0], w[1], w[2]); return this.n++;
  }
  q(a, b, c, d) { this.I.push(a, b, c, a, c, d); }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.UV, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.W, 3));
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.I, 1) : new THREE.Uint16BufferAttribute(this.I, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}
function polyPath(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]));
  const L = cum[cum.length - 1];
  const at = (s) => {
    s = clamp(s, 0, L); let i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
    const f = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
    return [lerp(pts[i - 1][0], pts[i][0], f), lerp(pts[i - 1][1], pts[i][1], f), lerp(pts[i - 1][2], pts[i][2], f)];
  };
  return { L, at, pts };
}
// generic textured tube (trunks, limbs, logs). Strips never cross a tile repeat, so the atlas needs no wrapping.
function tube(gb, o) {
  const { L, path, rad, n, K = 1, tile, tileLen, color, wind } = o;
  const step = o.step || L / 4;
  const dir = norm(sub(path(L), path(0)));
  const ref = o.ref || (Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  const ds = Math.max(0.02, L / 80), ss = [0], vs = [0];
  for (let s = 0; s < L - 1e-6;) { const s2 = Math.min(L, s + ds); vs.push(vs[vs.length - 1] + (s2 - s) / tileLen(0.5 * (s + s2))); ss.push(s2); s = s2; }
  const vAt = (q) => {
    if (q <= 0) return 0; if (q >= L) return vs[vs.length - 1];
    const i = Math.min(ss.length - 2, Math.floor(q / ds)); const f = (q - ss[i]) / (ss[i + 1] - ss[i] || 1);
    return vs[i] + (vs[i + 1] - vs[i]) * f;
  };
  const S = [];
  for (let q = 0; q < L - 1e-4; q += step) S.push(q);
  if (o.extra) for (const e of o.extra) if (e > 0 && e < L) S.push(e);
  const vEnd = vs[vs.length - 1];
  for (let k = 1; k < vEnd; k++) {
    let i = 1; while (i < vs.length - 1 && vs[i] < k) i++;
    const f = (k - vs[i - 1]) / (vs[i] - vs[i - 1] || 1); S.push(ss[i - 1] + (ss[i] - ss[i - 1]) * f);
  }
  S.sort((a, b) => a - b);
  const Us = []; for (const q of S) if (!Us.length || q - Us[Us.length - 1] > 0.01) Us.push(q);
  if (L - Us[Us.length - 1] > 0.01) Us.push(L); else Us[Us.length - 1] = L;
  const m = n / K;
  const frame = (s) => {
    const e = Math.min(0.05, L * 0.01), T = norm(sub(path(Math.min(L, s + e)), path(Math.max(0, s - e))));
    const X = norm(cross(ref, T)), Y = cross(T, X); return [T, X, Y];
  };
  const ring = (s, vl, tid) => {
    const c = path(s), [T, X, Y] = frame(s), idx = [];
    for (let k = 0; k < K; k++) for (let i = 0; i <= m; i++) {
      const a = ((k * m + i) / n) * TAU, ca = Math.cos(a), sa = Math.sin(a);
      const d = [X[0] * ca + Y[0] * sa, X[1] * ca + Y[1] * sa, X[2] * ca + Y[2] * sa];
      const r = rad(s, a);
      let p = madd(c, d, r);
      if (o.jag && s >= L - 1e-6) p = madd(p, T, o.jag(a));
      idx.push(gb.v(p, d, tileUV(tid, i / m, vl), color(s, a, d, p), wind(s, p)));
    }
    return idx;
  };
  for (let j = 0; j < Us.length - 1; j++) {
    const sa = Us[j], sb = Us[j + 1], rep = Math.floor(vAt((sa + sb) / 2)), tid = tile(rep, vAt);
    const A = ring(sa, clamp(vAt(sa) - rep, 0, 1), tid), Bq = ring(sb, clamp(vAt(sb) - rep, 0, 1), tid);
    for (let k = 0; k < K; k++) for (let i = 0; i < m; i++) { const a0 = k * (m + 1) + i; gb.q(A[a0], A[a0 + 1], Bq[a0 + 1], Bq[a0]); }
  }
  const cap = (s, sign, cc) => {
    const c = path(s), [T, X, Y] = frame(s), nrm = [T[0] * sign, T[1] * sign, T[2] * sign];
    const ctr = gb.v(madd(c, T, sign * 0.01), nrm, tileUV(TILE.beech, 0.5, 0.25), cc(0), wind(s, c)), rim = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * TAU, ca = Math.cos(a), sa = Math.sin(a);
      const d = [X[0] * ca + Y[0] * sa, X[1] * ca + Y[1] * sa, X[2] * ca + Y[2] * sa];
      let p = madd(c, d, rad(s, a)); if (o.jag && s >= L - 1e-6) p = madd(p, T, o.jag(a));
      rim.push(gb.v(p, nrm, tileUV(TILE.beech, 0.5 + ca * 0.45, 0.25 + sa * 0.2), cc(1), wind(s, p)));
    }
    for (let i = 0; i < n; i++) gb.I.push(ctr, rim[i], rim[i + 1]);
  };
  if (o.capStart) cap(0, -1, o.capStart);
  if (o.capEnd) cap(L, 1, o.capEnd);
  return { vAt };
}
// a card along a list of points; hw = half-width vector, dv = edge drop (roof shape) or null for a flat 2-column card
function card(gb, R, pts, hw, dv, nrmFn, colFn, wndFn, uvFn = regUV, sRange = [0, 1]) {
  const rows = [];
  for (let k = 0; k < pts.length; k++) {
    const f = k / (pts.length - 1), s = lerp(sRange[0], sRange[1], f), p = pts[k];
    const l = dv ? [p[0] - hw[0] + dv[0], p[1] - hw[1] + dv[1], p[2] - hw[2] + dv[2]] : sub(p, hw);
    const r = dv ? [p[0] + hw[0] + dv[0], p[1] + hw[1] + dv[1], p[2] + hw[2] + dv[2]] : madd(p, hw, 1);
    const c = colFn(f), w = wndFn(p, f);
    const row = [gb.v(l, nrmFn(l), uvFn(R, s, 0), c, w)];
    if (dv) row.push(gb.v(p, nrmFn(p), uvFn(R, s, 0.5), c, w));
    row.push(gb.v(r, nrmFn(r), uvFn(R, s, 1), c, w));
    rows.push(row);
  }
  for (let k = 0; k < rows.length - 1; k++) {
    const a = rows[k], b = rows[k + 1];
    for (let i = 0; i < a.length - 1; i++) gb.q(a[i], b[i], b[i + 1], a[i + 1]);
  }
}
function makeCrook(rnd, amp, lean) {
  const p = [rnd() * TAU, rnd() * TAU, rnd() * TAU, rnd() * TAU], la = rnd() * TAU, lx = Math.cos(la) * lean, lz = Math.sin(la) * lean;
  return (y) => {
    const k = clamp(y / 3, 0, 1);
    return [(Math.sin(y * 0.37 + p[0]) * 0.6 + Math.sin(y * 1.13 + p[1]) * 0.25) * amp * k + lx * Math.max(0, y), (Math.sin(y * 0.31 + p[2]) * 0.6 + Math.sin(y * 0.97 + p[3]) * 0.25) * amp * k + lz * Math.max(0, y)];
  };
}
function crownN(T, upw = 0.6) {
  return (p) => { const c = T.center(p[1]); const h = norm([p[0] - c[0], 0, p[2] - c[2]]); return norm([h[0] * 0.8, upw, h[2] * 0.8]); };
}
function makeTrunk(gb, o) {
  const { H, y0 = -0.9, r0, trR, center, lod } = o;
  const big = r0 > 0.12, K0 = big ? 2 : 1;
  const n = lod ? (big ? 5 : 4) : big ? 8 : 6, K = lod ? 1 : K0;
  const tl0 = ((TAU * r0) / K0) * 2;
  return tube(gb, {
    L: o.top - y0, n, K, step: lod ? 5 : big ? 1.7 : 0.7, extra: lod ? [0.5 - y0] : [0.3, 0.7, 1.3, 2.2].map((h) => h - y0),
    path: (s) => center(y0 + s),
    rad: (s, a) => {
      const y = y0 + s, yb = Math.max(0, y); let r = trR(yb);
      r *= 1 + o.flare * Math.exp(-yb / 0.6);
      if (o.lobe) r *= 1 + o.lobe * Math.exp(-yb / 0.35) * Math.pow(Math.max(0, Math.cos(a * 5 + o.lp)), 3);
      return r;
    },
    tile: o.tile, tileLen: (s) => tl0 * Math.sqrt(trR(Math.max(0, y0 + s)) / r0),
    color: (s, a) => {
      const y = y0 + s, ao = 0.5 + 0.5 * smooth(-0.3, 7, y) * (o.aoTop ?? 1) + (1 - (o.aoTop ?? 1)) * 0.25;
      const mz = (1 - smooth(0, o.mossH ?? 1.2, y)) * Math.pow(Math.max(0, Math.cos(a - o.mossA)), 1.5) * 0.85;
      return [ao * lerp(1, 0.6, mz), ao * lerp(1, 0.86, mz), ao * lerp(1, 0.42, mz)];
    },
    wind: (s, p) => [o.bendY(p[1]), 0, 0],
    jag: o.jag, capEnd: o.capEnd,
  });
}
function deadTwig(gb, T, y, az, L, rnd, bendY) {
  const c = T.center(y), r = T.rad(y) * 0.9, dx = Math.cos(az), dz = Math.sin(az);
  const el = -0.3 + rnd() * 0.4, ax = norm([dx * Math.cos(el), Math.sin(el), dz * Math.cos(el)]);
  const p0 = [c[0] + dx * r, y, c[2] + dz * r];
  const sd = rotAround([-dz, 0, dx], ax, rnd() * Math.PI);
  const ao = 0.7 + rnd() * 0.25, nr = norm([dx, 0.6, dz]);
  card(gb, REG.twig, [p0, madd(p0, ax, L)], [sd[0] * L * 0.42, sd[1] * L * 0.42, sd[2] * L * 0.42], null, () => nr, () => [ao, ao, ao], (p, f) => [bendY(y) + 0.02 * f, 0.004 * f, 0]);
}

// ---------------------------------------------------------------- species
const SPRUCE = { H: 26, r0: 0.27, flare: 0.32, lobe: 0.3, cb: 0.36, Lmax: 3.0, whorl: 0.5, per: 5, dead: true, crook: 0.15 };
const SPRUCE_EDGE = { ...SPRUCE, cb: 0.1, Lmax: 3.5 };
const YOUNG = { H: 4.5, r0: 0.055, flare: 0.15, lobe: 0, cb: 0.03, Lmax: 1.5, whorl: 0.2, per: 6, dead: false, crook: 0.03, young: true };

function spruceBranch(gb, T, y, az, L, t, lod, rnd, bendY, P) {
  const c = T.center(y), rr = T.rad(y) * 0.85, dx = Math.cos(az), dz = Math.sin(az);
  const base = [c[0] + dx * rr, y, c[2] + dz * rr];
  const e0 = lerp(-0.42, 0.5, Math.pow(t, 1.3)) + (rnd() - 0.5) * (P.young ? 0.4 : 0.18) - (P.young ? 0.12 : 0), cu = lerp(0.42, -0.05, t) * (0.8 + rnd() * 0.4);
  const NP = lod ? 2 : 3, pts = [];
  for (let k = 0; k < NP; k++) { const s = k / (NP - 1); pts.push([base[0] + dx * L * s, base[1] + L * (e0 * s + cu * s * s - 0.12 * s), base[2] + dz * L * s]); }
  const W = L * lerp(0.38, 0.6, t) * (lod ? 1.45 : 1) * (0.9 + rnd() * 0.2) * (P.young ? 1.15 : 1);
  const droop = 0.28 + rnd() * 0.25, cw = (Math.cos(droop) * W) / 2, sw = (Math.sin(droop) * W) / 2;
  const ao0 = lerp(0.58, 0.95, t) * (0.9 + rnd() * 0.15), nf = crownN(T);
  const wnd = (p, f) => [bendY(p[1]) + 0.05 * L * f * f, 0.03 * f, 0.55 * ao0];
  card(gb, REG.spruce, pts, [-dz * cw, 0, dx * cw], lod ? null : [0, -sw, 0], nf, (f) => { const a = ao0 * lerp(0.6, 1.08, f); return [a, a, a]; }, wnd);
  if ((!lod && t < 0.75) || (lod && t < 0.55)) {
    const Hc = Math.min(0.95, L * 0.33) * (0.75 + rnd() * 0.5) * (1 - t * 0.6) * (lod ? 1.4 : 1);
    const NC = 2, s0 = 0.16, top = [];
    for (let k = 0; k < NC; k++) { const s = s0 + ((1 - s0) * k) / (NC - 1); top.push(pointPts(pts, s)); }
    const nrm = norm([dx * 0.85, 0.25, dz * 0.85]);
    const rows = top.map((p, k) => {
      const s = s0 + ((1 - s0) * k) / (NC - 1), a = ao0 * lerp(0.5, 0.92, s), w = [bendY(p[1]) + 0.05 * L * s * s, 0.03, 0.5 * a];
      const pb = [p[0] + dx * Hc * 0.15, p[1] - Hc, p[2] + dz * Hc * 0.15];
      return [gb.v([p[0], p[1] - 0.03, p[2]], nrm, regUV(REG.hang, s, 0), [a, a, a], w), gb.v(pb, nrm, regUV(REG.hang, s, 1), [a * 0.85, a * 0.85, a * 0.85], [w[0], 0.05, w[2]])];
    });
    for (let k = 0; k < NC - 1; k++) gb.q(rows[k][0], rows[k + 1][0], rows[k + 1][1], rows[k][1]);
  }
}
function pointPts(pts, s) {
  const f = s * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f)), t = f - i;
  return [lerp(pts[i][0], pts[i + 1][0], t), lerp(pts[i][1], pts[i + 1][1], t), lerp(pts[i][2], pts[i + 1][2], t)];
}
function genSpruce(seed, lod, P) {
  const rnd = mulberry32(seed), gb = new GB(), { H, r0 } = P;
  const crook = makeCrook(rnd, P.crook, rnd() * 0.008);
  const trR = (y) => Math.max(0.01, r0 * Math.pow(Math.max(0, 1 - y / H), 0.92));
  const center = (y) => { const c = crook(y); return [c[0], y, c[1]]; };
  const amp = 0.018 * H, bendY = (y) => amp * Math.pow(Math.max(0, y) / H, 2);
  const T = { center, rad: trR };
  makeTrunk(gb, { H, top: H, y0: P.young ? -0.3 : -0.9, r0, trR, center, lod, flare: P.flare, lobe: P.lobe, lp: rnd() * TAU, mossA: rnd() * TAU, tile: () => TILE.spruce, bendY, aoTop: P.young ? 0.4 : 1 });
  const yc = H * P.cb, crownH = H - yc;
  if (P.dead) {
    const step = lod ? 1.1 : 0.36;
    for (let y = 1.0 + rnd() * 0.4; y < yc; y += step * (0.7 + rnd() * 0.6)) {
      const nb = lod ? 1 : 2 + (rnd() < 0.4 ? 1 : 0);
      for (let b = 0; b < nb; b++) deadTwig(gb, T, y, rnd() * TAU, (0.35 + (0.9 * y) / yc + rnd() * 0.5) * (H / 26), rnd, bendY);
    }
  }
  const step = lod ? P.whorl * 2.2 : P.whorl * 1.15;
  for (let y = yc; y < H - 0.35 * (H / 26) - 0.1; y += step * (0.8 + rnd() * 0.4)) {
    const t = (y - yc) / crownH;
    const Lb = (P.Lmax * Math.pow(1 - t, 0.9) * (0.85 + rnd() * 0.3) + 0.06 * H / 4.5 * (P.young ? 1 : 0.4)) * (t < 0.08 && !P.young ? 0.7 + t * 3.7 : 1);
    const nb = (lod ? P.per - 1 : P.per) + (rnd() < 0.4 ? 1 : 0), a0 = rnd() * TAU;
    for (let b = 0; b < nb; b++) spruceBranch(gb, T, y + (rnd() - 0.5) * step * 0.3, a0 + ((b + (rnd() - 0.5) * 0.5) / nb) * TAU, Lb, t, lod, rnd, bendY, P);
  }
  // crown core: crossed vertical 'hanging shoot' cards around the stem, sized to the crown cone
  const segH = lod ? 3.2 : 2.4, nCore = 3;
  for (let y = yc + segH * 0.3; y < H - 0.8; y += segH) {
    const t = (y - yc) / crownH, rW = (P.Lmax * Math.pow(1 - t, 0.9) + 0.1) * 0.95, top = Math.min(H - 0.3, y + segH * 1.6), c = center(y);
    const a0 = rnd() * Math.PI, ao = lerp(0.5, 0.8, t);
    for (let i = 0; i < nCore; i++) {
      const a = a0 + (i * Math.PI) / nCore, hw = [Math.cos(a) * rW / 2, 0, Math.sin(a) * rW / 2];
      const pts = [[c[0], y - segH * 0.25, c[2]], [c[0], top, c[2]]];
      card(gb, REG.spruce, pts, hw, null, crownN(T, 0.4), () => [ao, ao, ao], (p) => [bendY(p[1]), 0.01, 0.3 * ao]);
    }
  }
  // leader: two crossed vertical cards
  const lh = (P.young ? 0.55 : 1.5), lw = lh * 0.36, p0 = center(H - lh * 0.85);
  for (let i = 0; i < 2; i++) {
    const a = rnd() * 0.3 + (i * Math.PI) / 2;
    card(gb, REG.spruce, [p0, [p0[0], p0[1] + lh, p0[2]]], [Math.cos(a) * lw / 2, 0, Math.sin(a) * lw / 2], null, () => [0, 1, 0], () => [1, 1, 1], (p) => [bendY(p[1]), 0.02, 0.5]);
  }
  return gb.geo();
}

function pineClump(gb, pA, pB, W, T, ao, wnd, lod, rnd) {
  const d = norm(sub(pB, pA));
  let side = cross([0, 1, 0], d); if (Math.hypot(side[0], side[1], side[2]) < 0.1) side = [1, 0, 0]; side = norm(side);
  const up = norm(cross(d, side)), nf = (p) => { const c = T.center(p[1]); const h = norm([p[0] - c[0], 0, p[2] - c[2]]); return norm([h[0] * 0.75, 0.7, h[2] * 0.75]); };
  const mid = [(pA[0] + pB[0]) / 2, (pA[1] + pB[1]) / 2, (pA[2] + pB[2]) / 2], pts = [pA, mid, pB];
  const col = (f) => { const a = ao * lerp(0.7, 1.05, f); return [a, a, a]; };
  card(gb, REG.pine, lod ? [pA, pB] : pts, [side[0] * W / 2 * 0.95, side[1] * W / 2 * 0.95, side[2] * W / 2 * 0.95], lod ? null : [0, -W * 0.12, 0], nf, col, wnd);
  card(gb, REG.pine, lod ? [pA, pB] : pts, [up[0] * W / 2, up[1] * W / 2, up[2] * W / 2], null, nf, col, wnd);
  if (!lod && W > 0.9) { const s2 = rotAround(side, d, 1.05 + rnd() * 0.3); card(gb, REG.pine, [pA, pB], [s2[0] * W * 0.42, s2[1] * W * 0.42, s2[2] * W * 0.42], null, nf, col, wnd); }
}
function pineBranch(gb, T, y, az, L, t, lod, rnd, bendY) {
  const c = T.center(y), rr = T.rad(y) * 0.8;
  let e = lerp(0.1, 0.8, t) + (rnd() - 0.5) * 0.3, a = az;
  const pts = [[c[0] + Math.cos(az) * rr, y, c[2] + Math.sin(az) * rr]];
  for (let k = 0; k < 4; k++) {
    e += 0.1 + (rnd() - 0.5) * 0.35; a += (rnd() - 0.5) * 0.45;
    const l = L / 4, p = pts[pts.length - 1];
    pts.push([p[0] + Math.cos(a) * Math.cos(e) * l, p[1] + Math.sin(e) * l, p[2] + Math.sin(a) * Math.cos(e) * l]);
  }
  const pp = polyPath(pts), rb = 0.026 + 0.013 * L;
  if (!lod || L > 2.2) tube(gb, { L: pp.L, path: pp.at, n: lod ? 3 : 4, step: pp.L / (lod ? 2 : 3), rad: (s) => lerp(rb, 0.012, s / pp.L), tile: () => TILE.pineUp, tileLen: () => 2.5, color: () => [0.8, 0.8, 0.8], wind: (s, p) => [bendY(p[1]) + 0.04 * L * (s / pp.L) ** 2, 0, 0] });
  const ao = lerp(0.7, 1.0, t) * (0.9 + rnd() * 0.15);
  const wnd = (p, f) => [bendY(p[1]) + 0.04 * L * (0.5 + 0.5 * f), 0.025 * f, 0.6 * ao];
  const dT = norm(sub(pts[4], pts[2]));
  const pA = pp.at(pp.L * 0.32), pB = madd(pts[4], dT, 0.4);
  const Lc = Math.hypot(...sub(pB, pA));
  pineClump(gb, pA, pB, Lc * 0.62 * (lod ? 1.35 : 1), T, ao, wnd, lod, rnd);
  if (!lod && L > 1.6) {
    const q = pp.at(pp.L * 0.55), sa = a + (rnd() < 0.5 ? -1 : 1) * (0.7 + rnd() * 0.4), l2 = L * 0.5;
    const q2 = [q[0] + Math.cos(sa) * l2, q[1] + l2 * 0.35, q[2] + Math.sin(sa) * l2];
    pineClump(gb, q, q2, l2 * 0.75, T, ao * 0.95, wnd, lod, rnd);
  }
}
function genPine(seed, lod) {
  const rnd = mulberry32(seed), gb = new GB(), H = 24 * (0.95 + rnd() * 0.1), r0 = 0.23, y0 = -0.9;
  const crook = makeCrook(rnd, 0.22, rnd() * 0.012);
  const trR = (y) => Math.max(0.012, r0 * Math.pow(Math.max(0, 1 - y / H), 0.75));
  const center = (y) => { const c = crook(y); return [c[0], y, c[1]]; };
  const amp = 0.02 * H, bendY = (y) => amp * Math.pow(Math.max(0, y) / H, 2), T = { center, rad: trR };
  const yT = H * (0.28 + rnd() * 0.1);
  makeTrunk(gb, {
    H, top: H - 0.6, y0, r0, trR, center, lod, flare: 0.22, lobe: 0.12, lp: rnd() * TAU, mossA: rnd() * TAU, mossH: 0.6, bendY,
    tile: (rep, vAt) => { const rt = Math.floor(vAt(yT - y0)); return rep < rt ? TILE.pineLow : rep === rt ? TILE.pineMid : TILE.pineUp; },
  });
  const yc = H * (0.6 + rnd() * 0.08);
  if (!lod) for (let y = 2.5; y < yc; y += 0.8 + rnd() * 1.2) if (rnd() < 0.6) deadTwig(gb, T, y, rnd() * TAU, 0.3 + rnd() * 0.6, rnd, bendY);
  const step = lod ? 1.7 : 0.8;
  for (let y = yc; y < H - 1.2; y += step * (0.8 + rnd() * 0.4)) {
    const t = (y - yc) / (H - yc);
    const Lb = (0.9 + 3.0 * Math.sin(Math.PI * clamp(0.22 + t * 0.85, 0, 1))) * (0.75 + rnd() * 0.45);
    const nb = lod ? 2 : 2 + (rnd() < 0.6 ? 1 : 0) + (rnd() < 0.25 ? 1 : 0), a0 = rnd() * TAU;
    for (let b = 0; b < nb; b++) pineBranch(gb, T, y, a0 + (b / nb) * TAU + (rnd() - 0.5) * 0.8, Lb, t, lod, rnd, bendY);
  }
  for (let i = 0; i < (lod ? 2 : 4); i++) pineBranch(gb, T, H - 1.6 + rnd() * 0.8, rnd() * TAU, 0.9 + rnd() * 0.7, 0.95, lod, rnd, bendY);
  const top = center(H - 1.0);
  pineClump(gb, top, [top[0], top[1] + 1.3, top[2]], 0.9, T, 1, (p, f) => [bendY(p[1]), 0.02 * f, 0.6], lod, rnd);
  return gb.geo();
}

function hangSpray(gb, p, rad, size, yaw, out, ao, wnd) {
  const sd = [Math.cos(yaw) * size / 2, 0, Math.sin(yaw) * size / 2];
  const pts = [0, 0.5, 1].map((f) => [p[0] + rad[0] * out * size * f * f, p[1] - size * f * (1 - out * 0.4), p[2] + rad[2] * out * size * f * f]);
  const nrm = norm([rad[0] * 0.7, 0.45, rad[2] * 0.7]);
  card(gb, REG.birch, pts, sd, null, () => nrm, (f) => { const a = ao * lerp(1.0, 0.8, f); return [a, a, a]; }, wnd, (R, s, t) => regUV(R, t, s), [0, 1]);
}
function genBirch(seed, lod) {
  const rnd = mulberry32(seed), gb = new GB(), H = 19 * (0.95 + rnd() * 0.1), r0 = 0.15 + rnd() * 0.03, y0 = -0.9;
  const crook = makeCrook(rnd, 0.3, 0.015 + rnd() * 0.035);
  const trR = (y) => Math.max(0.01, r0 * Math.pow(Math.max(0, 1 - y / H), 0.85));
  const center = (y) => { const c = crook(y); return [c[0], y, c[1]]; };
  const amp = 0.025 * H, bendY = (y) => amp * Math.pow(Math.max(0, y) / H, 2), T = { center, rad: trR };
  const lowR = rnd() < 0.5 ? 0 : 1;
  makeTrunk(gb, {
    H, top: H - 0.8, y0, r0, trR, center, lod, flare: 0.16, lobe: 0.1, lp: rnd() * TAU, mossA: rnd() * TAU, mossH: 0.8, bendY,
    tile: (rep) => (rep <= lowR ? TILE.birchLow : rep === lowR + 1 ? TILE.birchMid : TILE.birchUp),
  });
  const yc = H * (0.36 + rnd() * 0.1);
  if (!lod) for (let y = 2.2; y < yc; y += 0.9 + rnd() * 1.4) if (rnd() < 0.5) deadTwig(gb, T, y, rnd() * TAU, 0.3 + rnd() * 0.5, rnd, bendY);
  const step = lod ? 1.3 : 0.55;
  let az = rnd() * TAU;
  for (let y = yc; y < H - 0.7; y += step * (0.8 + rnd() * 0.4)) {
    const t = (y - yc) / (H - yc), nb = rnd() < 0.5 ? 2 : 1;
    for (let b = 0; b < nb; b++) {
      az += 2.4 + (rnd() - 0.5) * 0.6;
      const L = (1.0 + 3.0 * Math.sin(Math.PI * clamp(0.15 + t * 0.85, 0, 1))) * (0.75 + rnd() * 0.45);
      const c = center(y), rr = trR(y) * 0.8;
      let e = lerp(0.85, 1.15, t) + (rnd() - 0.5) * 0.25, a = az;
      const pts = [[c[0] + Math.cos(az) * rr, y, c[2] + Math.sin(az) * rr]];
      for (let k = 0; k < 4; k++) { const l = L / 4, p = pts[pts.length - 1]; pts.push([p[0] + Math.cos(a) * Math.cos(e) * l, p[1] + Math.sin(e) * l, p[2] + Math.sin(a) * Math.cos(e) * l]); e -= 0.22 + rnd() * 0.12; a += (rnd() - 0.5) * 0.3; }
      const pp = polyPath(pts), rb = 0.02 + 0.011 * L;
      tube(gb, { L: pp.L, path: pp.at, n: lod ? 3 : 4, step: pp.L / (lod ? 2 : 3), rad: (s) => lerp(rb, 0.008, s / pp.L), tile: () => TILE.birchUp, tileLen: () => 2.5, color: () => [0.85, 0.85, 0.85], wind: (s, p) => [bendY(p[1]) + 0.05 * L * (s / pp.L) ** 2, 0, 0] });
      const ao = lerp(0.72, 1.0, t) * (0.9 + rnd() * 0.15);
      const rad = norm([Math.cos(az), 0, Math.sin(az)]);
      for (const f of lod ? [0.55, 0.95] : [0.3, 0.48, 0.66, 0.82, 0.98]) {
        const p = pp.at(pp.L * f), size = (0.9 + rnd() * 0.6) * (lod ? 1.4 : 1);
        hangSpray(gb, p, rad, size, rnd() * TAU, 0.1 + rnd() * 0.7, ao, (q, g) => [bendY(q[1]) + 0.06 * L * f + 0.05 * g, 0.03 + 0.04 * g, 0.65 * ao]);
      }
    }
  }
  for (let i = 0; i < (lod ? 2 : 4); i++) { const p = center(H - 0.9 - rnd() * 1.2); hangSpray(gb, [p[0], p[1] + 1.1, p[2]], norm([rnd() - 0.5, 0, rnd() - 0.5]), 1.1, rnd() * TAU, 0.2, 1, (q, g) => [bendY(q[1]), 0.04, 0.6]); }
  return gb.geo();
}
function genBeech(seed) {
  const rnd = mulberry32(seed), gb = new GB(), H = 4, r0 = 0.045, y0 = -0.25;
  const crook = makeCrook(rnd, 0.08, 0.02 + rnd() * 0.03);
  const trR = (y) => Math.max(0.006, r0 * Math.pow(Math.max(0, 1 - y / H), 0.8));
  const center = (y) => { const c = crook(y); return [c[0], y, c[1]]; };
  const bendY = (y) => 0.12 * Math.pow(Math.max(0, y) / H, 2), T = { center, rad: trR };
  makeTrunk(gb, { H, top: H - 0.1, y0, r0, trR, center, lod: 0, flare: 0.2, lobe: 0, lp: 0, mossA: rnd() * TAU, mossH: 0.3, bendY, tile: () => TILE.beech });
  let az = rnd() * TAU;
  const spray = (p, d, L, ao) => {
    const side = norm(cross([0, 1, 0], d)), tilt = (rnd() - 0.5) * 0.3;
    const pB = madd(p, d, L), hw = L * 0.25;
    card(gb, REG.beech, [p, [(p[0] + pB[0]) / 2, (p[1] + pB[1]) / 2 + 0.03, (p[2] + pB[2]) / 2], pB], [side[0] * hw, tilt * hw, side[2] * hw], [0, -hw * 0.25, 0], () => norm([d[0] * 0.3, 1, d[2] * 0.3]), () => [ao, ao, ao], (q, f) => [bendY(q[1]) + 0.04 * f, 0.025 * f, 0.6 * ao]);
  };
  for (let y = 0.7 + rnd() * 0.3; y < H - 0.4; y += 0.3 + rnd() * 0.12) {
    az += 2.4 + (rnd() - 0.5) * 0.5;
    const t = y / H, L = (0.55 + 1.0 * (1 - t)) * (0.7 + rnd() * 0.5), e = 0.12 + rnd() * 0.3;
    const c = center(y), d = norm([Math.cos(az) * Math.cos(e), Math.sin(e), Math.sin(az) * Math.cos(e)]);
    const p0 = [c[0], y, c[2]], p1 = madd(p0, d, L);
    tube(gb, { L, path: (s) => madd(p0, d, s), n: 3, step: L / 2, rad: (s) => lerp(0.014, 0.004, s / L), tile: () => TILE.beech, tileLen: () => 2, color: () => [0.8, 0.8, 0.8], wind: (s, p) => [bendY(p[1]) + 0.03 * s, 0, 0] });
    const ao = lerp(0.72, 1.0, t);
    spray(madd(p0, d, L * 0.35), norm([d[0], 0.05, d[2]]), L * 0.75, ao);
    spray(p1, norm([d[0] + (rnd() - 0.5) * 0.6, 0.1, d[2] + (rnd() - 0.5) * 0.6]), 0.7 + rnd() * 0.4, ao);
  }
  for (let i = 0; i < 3; i++) { const a = rnd() * TAU, p = center(H - 0.3); spray([p[0], p[1], p[2]], norm([Math.cos(a), 0.6, Math.sin(a)]), 0.7, 1); }
  return gb.geo();
}
function genSnag(seed, lod) {
  const rnd = mulberry32(seed), gb = new GB(), H = 14, r0 = 0.24, y0 = -0.9;
  const crook = makeCrook(rnd, 0.15, rnd() * 0.02);
  const trR = (y) => Math.max(0.05, r0 * Math.pow(Math.max(0, 1 - y / (H * 1.8)), 0.9));
  const center = (y) => { const c = crook(y); return [c[0], y, c[1]]; };
  const bendY = (y) => 0.1 * Math.pow(Math.max(0, y) / H, 2), T = { center, rad: trR };
  const jp = [rnd() * TAU, rnd() * TAU];
  makeTrunk(gb, {
    H: H * 1.8, top: H, y0, r0, trR, center, lod, flare: 0.3, lobe: 0.3, lp: rnd() * TAU, mossA: rnd() * TAU, mossH: 2.0, bendY, tile: () => TILE.spruce,
    jag: (a) => Math.max(-0.6, Math.sin(a * 2 + jp[0]) * 0.55 + Math.sin(a * 5 + jp[1]) * 0.3),
    capEnd: (k) => (k ? [0.75, 0.62, 0.5] : [0.55, 0.45, 0.36]),
  });
  if (!lod) for (let y = 1.4; y < H - 0.6; y += 0.35 + rnd() * 0.4) {
    const az = rnd() * TAU, c = center(y), d = norm([Math.cos(az), -0.25 + rnd() * 0.4, Math.sin(az)]), L = 0.2 + rnd() * (y > 4 ? 0.9 : 0.4);
    const p0 = [c[0] + Math.cos(az) * trR(y) * 0.7, y, c[2] + Math.sin(az) * trR(y) * 0.7];
    tube(gb, { L, path: (s) => madd(p0, d, s), n: 3, step: L, rad: (s) => lerp(0.03, 0.012, s / L), tile: () => TILE.spruce, tileLen: () => 0.5, color: () => [0.7, 0.7, 0.7], wind: () => [0, 0, 0] });
    if (rnd() < 0.3) deadTwig(gb, T, y, az, L * 1.6, rnd, bendY);
  }
  return gb.geo();
}

// undergrowth
function genFern(seed) {
  const rnd = mulberry32(seed), gb = new GB(), R = UREG.fern, nf = 9 + Math.floor(rnd() * 3);
  for (let i = 0; i < nf; i++) {
    const az = (i / nf) * TAU + (rnd() - 0.5) * 0.5, Lf = 0.6 + rnd() * 0.45, W = Lf * 0.27;
    let th = 1.15 + (rnd() - 0.5) * 0.3;
    const dth = -(th + 0.2 + rnd() * 0.35) / 4, dx = Math.cos(az), dz = Math.sin(az), roll = (rnd() - 0.5) * 0.5;
    const hw = [-dz * Math.cos(roll) * W / 2, Math.sin(roll) * W / 2, dx * Math.cos(roll) * W / 2];
    const pts = []; let p = [dx * 0.04, 0, dz * 0.04];
    for (let k = 0; k <= 4; k++) { pts.push(p); p = [p[0] + (dx * Math.cos(th) * Lf) / 4, p[1] + (Math.sin(th) * Lf) / 4, p[2] + (dz * Math.cos(th) * Lf) / 4]; th += dth; }
    const nrm = norm([dx * 0.35, 1, dz * 0.35]);
    card(gb, R, pts, hw, null, () => nrm, (f) => { const a = lerp(0.5, 1.05, f); return [a, a, a]; }, (q, f) => [0.03 * f * f * Lf, 0.025 * f, 0.6], (r, s, t) => uregUV(r, t, 1 - s));
  }
  return gb.geo();
}
function genTuft(seed, R, nc, wd, h0, h1, flutter, np = 3) {
  const rnd = mulberry32(seed), gb = new GB();
  for (let i = 0; i < nc; i++) {
    const az = (i / nc) * Math.PI + (rnd() - 0.5) * 0.4, h = h0 + rnd() * (h1 - h0), lean = (rnd() - 0.5) * 0.35 * h;
    const sd = [Math.cos(az), 0, Math.sin(az)], nv = [-sd[2], 0, sd[0]];
    const off = [(rnd() - 0.5) * wd * 0.3, 0, (rnd() - 0.5) * wd * 0.3];
    const pts = (np === 3 ? [0, 0.5, 1] : [0, 1]).map((f) => [off[0] + nv[0] * lean * f * f, h * f - 0.02, off[2] + nv[2] * lean * f * f]);
    card(gb, R, pts, [sd[0] * wd / 2, 0, sd[2] * wd / 2], null, () => norm([nv[0] * 0.3, 1, nv[2] * 0.3]), (f) => { const a = lerp(0.55, 1.05, f); return [a, a, a]; }, (q, f) => [0.03 * f * f, flutter * f, 0.5], (r, s, t) => uregUV(r, t, 1 - s));
  }
  return gb.geo();
}

// ---------------------------------------------------------------- assets (cached per quality)
const CACHE = new Map();
function getAssets(ctx) {
  const hi = ctx.high !== false, key = hi ? 'hi' : 'lo';
  if (CACHE.has(key)) return CACHE.get(key);
  const S = hi ? 1 : 0.5;
  const tt = paintTreeAtlas(S, ctx.aniso), ut = paintUnderAtlas(S, ctx.aniso);
  const A = { treeMat: makeMat(tt, 'tree'), underMat: makeMat(ut, 'under'), depth: makeDepth(), G: {} };
  A.underMat.normalScale.set(0.6, 0.6);
  const G = A.G;
  G.spruceA = genSpruce(11, 0, SPRUCE); G.spruceA_1 = genSpruce(11, 1, SPRUCE);
  G.spruceB = genSpruce(23, 0, SPRUCE_EDGE); G.spruceB_1 = genSpruce(23, 1, SPRUCE_EDGE);
  G.pineA = genPine(31, 0); G.pineA_1 = genPine(31, 1);
  G.pineB = genPine(47, 0); G.pineB_1 = genPine(47, 1);
  G.birchA = genBirch(53, 0); G.birchA_1 = genBirch(53, 1);
  G.birchB = genBirch(67, 0); G.birchB_1 = genBirch(67, 1);
  G.young = genSpruce(71, 0, YOUNG); G.beech = genBeech(83); G.snag = genSnag(97, 0); G.snag_1 = genSnag(97, 1);
  G.fernA = genFern(101); G.fernB = genFern(103);
  G.grass = genTuft(107, UREG.grass, 4, 0.42, 0.4, 0.6, 0.06, 3);
  G.berry = genTuft(109, UREG.berry, 5, 0.5, 0.28, 0.4, 0.02, 2);
  CACHE.set(key, A);
  return A;
}
const KIND = { spruce: 'spruce', pine: 'pine', birch: 'birch', young: 'young', sapling: 'beech', beech: 'beech', snag: 'snag', dead: 'snag', oak: 'beech' };

/** A single unique tree for close-up hero placement (shares the forest material, so wind runs via the forest's update). */
export function makeTree(ctx, kind, seed = 1) {
  const A = getAssets(ctx), k = KIND[kind] || 'spruce';
  const geo = k === 'spruce' ? genSpruce(seed, 0, SPRUCE_EDGE) : k === 'pine' ? genPine(seed, 0) : k === 'birch' ? genBirch(seed, 0)
    : k === 'young' ? genSpruce(seed, 0, YOUNG) : k === 'beech' ? genBeech(seed) : genSnag(seed, 0);
  const m = new THREE.Mesh(geo, A.treeMat);
  m.castShadow = ctx.high !== false; m.receiveShadow = true; m.customDepthMaterial = A.depth;
  const g = new THREE.Group(); g.add(m); g.userData.kind = k;
  return g;
}

// ---------------------------------------------------------------- forest
function chamfer(m, w, h, res) {
  const d = new Float32Array(w * h), D1 = res, D2 = res * Math.SQRT2;
  for (let k = 0; k < w * h; k++) d[k] = m[k] ? 0 : 1e6;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const k = j * w + i; let v = d[k]; if (!v) continue;
    if (i > 0) v = Math.min(v, d[k - 1] + D1);
    if (j > 0) { v = Math.min(v, d[k - w] + D1); if (i > 0) v = Math.min(v, d[k - w - 1] + D2); if (i < w - 1) v = Math.min(v, d[k - w + 1] + D2); }
    d[k] = v;
  }
  for (let j = h - 1; j >= 0; j--) for (let i = w - 1; i >= 0; i--) {
    const k = j * w + i; let v = d[k]; if (!v) continue;
    if (i < w - 1) v = Math.min(v, d[k + 1] + D1);
    if (j < h - 1) { v = Math.min(v, d[k + w] + D1); if (i < w - 1) v = Math.min(v, d[k + w + 1] + D2); if (i > 0) v = Math.min(v, d[k + w - 1] + D2); }
    d[k] = v;
  }
  return d;
}
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
function makeIM(geo, mat, list, cast, recv, depth) {
  const im = new THREE.InstancedMesh(geo, mat, list.length);
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    _e.set(t.tx || 0, t.ry, t.tz || 0); _q.setFromEuler(_e); _p.set(t.x, t.y, t.z); _s.set(t.s, t.sy ?? t.s, t.s);
    _m.compose(_p, _q, _s); im.setMatrixAt(i, _m); _c.setRGB(t.c[0], t.c[1], t.c[2]); im.setColorAt(i, _c);
  }
  im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.castShadow = cast; im.receiveShadow = recv; if (depth) im.customDepthMaterial = depth;
  im.computeBoundingSphere(); im.boundingSphere.radius += 2;
  return im;
}

export async function createForest(ctx, opt = {}) {
  const A = getAssets(ctx), G = A.G, high = ctx.high !== false;
  const heightAt = opt.heightAt || (() => 0), blocked = opt.blocked || (() => false), noCover = opt.noCover || null;
  const spots = opt.spots || [];
  // `density` is the main knob (site: 1 desktop, 0.4 mobile). Without it, phones default to ~35 %.
  const density = opt.density ?? (high ? 1 : 0.35);
  let area = opt.area;
  if (!area) {
    area = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const s of spots) { area.minX = Math.min(area.minX, s.x - 10); area.maxX = Math.max(area.maxX, s.x + 10); area.minZ = Math.min(area.minZ, s.z - 10); area.maxZ = Math.max(area.maxZ, s.z + 10); }
    if (!spots.length) area = { minX: -50, maxX: 50, minZ: -50, maxZ: 50 };
  }
  const rnd = mulberry32(opt.seed ?? 20240611);
  const dT = Math.min(1.2, density * (density < 0.7 ? 1.2 : 1)), dU = density; // trees thin less than undergrowth

  // raster masks (1 call per m²) + distance fields
  const RES = 1, gw = Math.max(2, Math.ceil((area.maxX - area.minX) / RES) + 1), gh = Math.max(2, Math.ceil((area.maxZ - area.minZ) / RES) + 1);
  const mB = new Uint8Array(gw * gh), mN = noCover ? new Uint8Array(gw * gh) : mB;
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const x = area.minX + i * RES, z = area.minZ + j * RES, k = j * gw + i;
    mB[k] = blocked(x, z) ? 1 : 0; if (noCover) mN[k] = noCover(x, z) ? 1 : 0;
  }
  const dB = chamfer(mB, gw, gh, RES), dN = noCover ? chamfer(mN, gw, gh, RES) : dB;
  const sampleD = (D, x, z) => {
    const fx = clamp((x - area.minX) / RES, 0, gw - 1.001), fz = clamp((z - area.minZ) / RES, 0, gh - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * gw + i;
    return lerp(lerp(D[k], D[k + 1], u), lerp(D[k + gw], D[k + gw + 1], u), v);
  };
  const exactNo = noCover || blocked;
  const edgeF = (x, z) => 1 - smooth(1.5, 10, sampleD(dB, x, z));
  const mixF = (x, z) => fbm(x / 120 + 5.3, z / 120 - 2.1, 3, 11);

  // spatial hash of trees
  const HC = 6, hash = new Map();
  const hk = (i, j) => i * 100003 + j;
  const addH = (x, z, r) => { const k = hk(Math.floor(x / HC), Math.floor(z / HC)); let a = hash.get(k); if (!a) hash.set(k, (a = [])); a.push(x, z, r); };
  const nearest = (x, z) => {
    let best = 99; const i0 = Math.floor(x / HC), j0 = Math.floor(z / HC);
    for (let j = j0 - 1; j <= j0 + 1; j++) for (let i = i0 - 1; i <= i0 + 1; i++) { const a = hash.get(hk(i, j)); if (a) for (let q = 0; q < a.length; q += 3) best = Math.min(best, Math.hypot(a[q] - x, a[q + 1] - z) - a[q + 2]); }
    return best;
  };
  const countNear = (x, z, R) => {
    let n = 0; const i0 = Math.floor(x / HC), j0 = Math.floor(z / HC);
    for (let j = j0 - 1; j <= j0 + 1; j++) for (let i = i0 - 1; i <= i0 + 1; i++) { const a = hash.get(hk(i, j)); if (a) for (let q = 0; q < a.length; q += 3) if (a[q + 2] > 0.5 && Math.hypot(a[q] - x, a[q + 1] - z) < R) n++; }
    return n;
  };

  const trees = [], under = [], stats = { trees: 0, understory: 0, undergrowth: 0, decals: 0, debris: 0 };
  const tint = (k) => {
    const v = 0.85 + rnd() * 0.28;
    if (k === 'birch') return [v * 1.02, v, v * 0.9];
    if (k === 'snag') return [0.8, 0.78, 0.78];
    if (k === 'pine') return [v, v * (0.97 + rnd() * 0.05), v * (0.95 + rnd() * 0.1)];
    return [v * (0.95 + rnd() * 0.08), v, v * (0.93 + rnd() * 0.12)];
  };
  const addTree = (kind, x, y, z, s, edge) => {
    const g = kind === 'spruce' ? (edge > 0.35 || rnd() < 0.12 ? 'spruceB' : 'spruceA') : kind === 'pine' ? (rnd() < 0.5 ? 'pineA' : 'pineB') : kind === 'birch' ? (rnd() < 0.5 ? 'birchA' : 'birchB') : kind;
    const lean = kind === 'spruce' ? 0.025 : kind === 'young' || kind === 'beech' ? 0.06 : 0.045;
    trees.push({ g, x, y, z, s, sy: s * (0.92 + rnd() * 0.16), ry: rnd() * TAU, tx: (rnd() - 0.5) * lean, tz: (rnd() - 0.5) * lean, c: tint(kind) });
    addH(x, z, kind === 'young' || kind === 'beech' ? 0.8 : 1.6);
  };
  const pickSpecies = (x, z, edge) => {
    if (rnd() < 0.035) return 'snag';
    const pB = 0.04 + 0.14 * edge + 0.12 * smooth(0.58, 0.72, fbm(x / 45, z / 45, 2, 21));
    if (rnd() < pB) return 'birch';
    return rnd() < smooth(0.36, 0.62, mixF(x, z)) * 0.9 + 0.05 ? 'spruce' : 'pine';
  };
  const scaleFor = (k) => k === 'spruce' ? (rnd() < 0.15 ? 0.42 + rnd() * 0.2 : 0.65 + rnd() * 0.47) : k === 'pine' ? 0.75 + rnd() * 0.35 : k === 'birch' ? 0.65 + rnd() * 0.4 : k === 'snag' ? 0.5 + rnd() * 0.7 : 0.4 + rnd() * 0.8;

  // 1. explicit spots
  for (const sp of spots) {
    const y = sp.y ?? heightAt(sp.x, sp.z), edge = edgeF(sp.x, sp.z);
    const k = sp.kind ? KIND[sp.kind] || 'spruce' : pickSpecies(sp.x, sp.z, edge);
    addTree(k, sp.x, y, sp.z, sp.kind ? sp.s ?? 1 : (sp.s ?? 1) * 0.85 * (k === 'snag' ? 0.8 : 1), edge);
  }
  // 2. scatter mature trees
  const cellT = 4.3 / Math.sqrt(dT);
  for (let z = area.minZ; z < area.maxZ; z += cellT) for (let x = area.minX; x < area.maxX; x += cellT) {
    const px = x + (0.1 + 0.8 * rnd()) * cellT, pz = z + (0.1 + 0.8 * rnd()) * cellT;
    const p = 0.35 + 0.9 * fbm(px / 60, pz / 60, 3, 5);
    if (rnd() > p) continue;
    if (sampleD(dB, px, pz) < 1.1 || nearest(px, pz) < 1.2 || blocked(px, pz)) continue;
    const edge = edgeF(px, pz), k = pickSpecies(px, pz, edge);
    addTree(k, px, heightAt(px, pz), pz, scaleFor(k), edge);
  }
  // 3. understory: young spruces and beech saplings, more at edges and in gaps
  const cellS = 3.4 / Math.sqrt(dT);
  for (let z = area.minZ; z < area.maxZ; z += cellS) for (let x = area.minX; x < area.maxX; x += cellS) {
    const px = x + rnd() * cellS, pz = z + rnd() * cellS;
    if (sampleD(dB, px, pz) < 0.9) continue;
    const e = edgeF(px, pz), nt = nearest(px, pz);
    if (nt < 0.6 || rnd() > 0.2 + 0.45 * e + (nt > 3 ? 0.25 : 0)) continue;
    if (blocked(px, pz)) continue;
    const k = rnd() < lerp(0.4, 0.8, smooth(0.35, 0.6, mixF(px, pz))) ? 'young' : 'beech';
    addTree(k, px, heightAt(px, pz), pz, k === 'young' ? 0.3 + rnd() * 0.85 : 0.45 + rnd() * 0.8, e);
    stats.understory++;
  }
  stats.trees = trees.length - stats.understory;

  // chunks
  const CH = opt.chunk || 40, chunks = new Map();
  const chunkAt = (x, z) => {
    const i = Math.floor((x - area.minX) / CH), j = Math.floor((z - area.minZ) / CH), key = i + ',' + j;
    let c = chunks.get(key);
    if (!c) chunks.set(key, (c = { minX: area.minX + i * CH, maxX: area.minX + (i + 1) * CH, minZ: area.minZ + j * CH, maxZ: area.minZ + (j + 1) * CH, trees: {}, under: {}, deb: new GB(), dec: new GB() }));
    return c;
  };
  for (const t of trees) { const c = chunkAt(t.x, t.z); (c.trees[t.g] = c.trees[t.g] || []).push(t); }

  // 4. undergrowth (instanced)
  const shadeAt = (x, z) => clamp(1.05 - 0.06 * countNear(x, z, 5), 0.62, 1.05);
  const okCover = (x, z, r) => sampleD(dN, x, z) >= r && !exactNo(x, z);
  const addU = (key, x, z, s, c, sy) => { const y = heightAt(x, z) - 0.02; (chunkAt(x, z).under[key] = chunkAt(x, z).under[key] || []).push({ x, y, z, s, sy: sy ?? s, ry: rnd() * TAU, tx: (rnd() - 0.5) * 0.15, tz: (rnd() - 0.5) * 0.15, c }); stats.undergrowth++; };
  const scatter = (cell, fn) => {
    const c = cell / Math.sqrt(dU);
    for (let z = area.minZ; z < area.maxZ; z += c) for (let x = area.minX; x < area.maxX; x += c) fn(x + rnd() * c, z + rnd() * c);
  };
  scatter(1.5, (x, z) => { // ferns: moist patches, edges
    const f = fbm(x / 16, z / 16, 3, 31), p = smooth(0.46, 0.62, f) * 0.85 + 0.06 + 0.25 * edgeF(x, z);
    if (rnd() > p || !okCover(x, z, 0.9)) return;
    const sh = shadeAt(x, z), v = (0.85 + rnd() * 0.3) * sh;
    addU(rnd() < 0.5 ? 'fernA' : 'fernB', x, z, 0.6 + rnd() * 0.6, [v * (0.95 + rnd() * 0.1), v, v * 0.9]);
  });
  scatter(0.75, (x, z) => { // blueberry carpets, mostly in pine stands
    const b = fbm(x / 22 + 7, z / 22, 3, 41), p = (smooth(0.42, 0.5, b) * 0.95 + 0.04) * (1 - 0.5 * smooth(0.5, 0.68, mixF(x, z)));
    if (rnd() > p || !okCover(x, z, 0.5)) return;
    const v = (0.85 + rnd() * 0.3) * shadeAt(x, z);
    addU('berry', x, z, 0.95 + rnd() * 0.7, [v, v * (0.95 + rnd() * 0.1), v]);
  });
  scatter(1.0, (x, z) => { // grass tufts: lighter places
    const gf = fbm(x / 12, z / 12, 2, 51), p = smooth(0.5, 0.64, gf) * 0.75 + 0.05 + 0.45 * edgeF(x, z) * smooth(0.4, 0.6, gf);
    if (rnd() > p || !okCover(x, z, 0.45)) return;
    const v = (0.85 + rnd() * 0.3) * shadeAt(x, z);
    addU('grass', x, z, 0.7 + rnd() * 0.7, [v * 1.02, v, v * 0.9]);
  });

  // 5. ground decals (merged per chunk, draped on the terrain): moss, wood-sorrel, needle litter
  const decal = (R, x, z, r, rot, dome, ao) => {
    const c = chunkAt(x, z), gb = c.dec, n = 10, ca = Math.cos(rot), sa = Math.sin(rot), up = [0, 1, 0];
    const vtx = (rr, a) => {
      const lx = Math.cos(a) * rr, lz = Math.sin(a) * rr, wx = x + lx * ca - lz * sa, wz = z + lx * sa + lz * ca;
      return gb.v([wx, heightAt(wx, wz) + 0.03 + dome * (1 - (rr / r) ** 2), wz], up, uregUV(R, 0.5 + (Math.cos(a) * rr) / r / 2, 0.5 + (Math.sin(a) * rr) / r / 2), [ao, ao, ao], [0, 0, 0]);
    };
    const ctr = vtx(0, 0), r1 = [], r2 = [];
    for (let i = 0; i <= n; i++) { const a = (i / n) * TAU; r1.push(vtx(r * 0.5, a)); r2.push(vtx(r, a)); }
    for (let i = 0; i < n; i++) { gb.I.push(ctr, r1[i], r1[i + 1]); gb.q(r1[i], r2[i], r2[i + 1], r1[i + 1]); }
    stats.decals++;
  };
  scatter(3.0, (x, z) => { if (rnd() < 0.7 && okCover(x, z, 1.2)) decal(UREG.litter, x, z, 1.5 + rnd() * 1.6, rnd() * TAU, 0.0, (0.8 + rnd() * 0.25) * shadeAt(x, z)); });
  scatter(3.0, (x, z) => { if (rnd() < 0.25 + 0.5 * smooth(0.45, 0.65, mixF(x, z)) && okCover(x, z, 0.8)) decal(UREG.moss, x, z, 0.5 + rnd() * 0.9, rnd() * TAU, 0.1, (0.7 + rnd() * 0.25) * shadeAt(x, z)); });
  scatter(4.0, (x, z) => { if (rnd() < smooth(0.5, 0.62, fbm(x / 14, z / 14, 2, 61)) && okCover(x, z, 0.8)) decal(UREG.herb, x, z, 0.5 + rnd() * 0.5, rnd() * TAU, 0.04, 0.9 + rnd() * 0.2); });
  for (const t of trees) if ((t.g.startsWith('spruce') || t.g === 'snag') && rnd() < 0.45 && okCover(t.x, t.z, 0.6)) decal(UREG.moss, t.x, t.z, 0.9 + rnd() * 0.8 * t.s, rnd() * TAU, 0.12, 0.7 + rnd() * 0.2);

  // 6. debris (merged per chunk, tree material): fallen logs, branches, stumps
  const logCol = (s, a, d) => { const m = smooth(0.1, 0.7, d[1]); return [lerp(0.8, 0.5, m), lerp(0.8, 0.72, m), lerp(0.8, 0.3, m)]; };
  scatter(16, (x, z) => {
    if (rnd() > 0.55) return;
    const L = 3.5 + rnd() * 6, r = 0.13 + rnd() * 0.17, a = rnd() * TAU, dx = Math.cos(a), dz = Math.sin(a);
    const x1 = x + dx * L, z1 = z + dz * L;
    for (const f of [0, 0.5, 1]) if (sampleD(dB, x + dx * L * f, z + dz * L * f) < 1 + r) return;
    if (blocked(x, z) || blocked(x1, z1)) return;
    const y0 = heightAt(x, z) + r * 0.5, y1 = heightAt(x1, z1) + r * 0.5, ph = rnd() * TAU;
    tube(chunkAt(x, z).deb, {
      L, n: 8, K: 1, step: L / 5, path: (s) => { const f = s / L; return [x + dx * s, lerp(y0, y1, f) + Math.sin(f * 3 + ph) * 0.03, z + dz * s]; },
      rad: (s, aa) => r * (1 - 0.25 * (s / L)) * (1 + 0.06 * Math.sin(aa * 3 + s)), tile: () => TILE.spruce, tileLen: () => 1.0, color: logCol, wind: () => [0, 0, 0],
      capStart: (k) => (k ? [1.2, 1.0, 0.75] : [0.75, 0.6, 0.45]), capEnd: (k) => (k ? [1.1, 0.95, 0.7] : [0.7, 0.55, 0.4]),
      jag: (aa) => Math.sin(aa * 3 + ph) * r * 0.8,
    });
    stats.debris++;
  });
  scatter(5, (x, z) => {
    if (rnd() > 0.5 || !okCover(x, z, 1.2)) return;
    const gb = chunkAt(x, z).deb, L = 1.2 + rnd() * 2, a = rnd() * TAU, dx = Math.cos(a), dz = Math.sin(a), r = 0.025 + rnd() * 0.03;
    const y0 = heightAt(x, z) + r, y1 = heightAt(x + dx * L, z + dz * L) + r;
    tube(gb, { L, n: 4, step: L / 2, path: (s) => [x + dx * s, lerp(y0, y1, s / L) + Math.sin((s / L) * 3.1) * 0.06, z + dz * s], rad: (s) => lerp(r, r * 0.4, s / L), tile: () => TILE.spruce, tileLen: () => 0.6, color: () => [0.75, 0.72, 0.7], wind: () => [0, 0, 0] });
    for (let i = 0; i < 2; i++) {
      const f = 0.3 + rnd() * 0.6, p0 = [x + dx * L * f, lerp(y0, y1, f) + 0.04, z + dz * L * f], b = a + (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd() * 0.5);
      const ax = norm([Math.cos(b), 0.12, Math.sin(b)]), l = 0.5 + rnd() * 0.6, sd = [-ax[2] * l * 0.4, 0.15 * l, ax[0] * l * 0.4];
      card(gb, REG.twig, [p0, madd(p0, ax, l)], sd, null, () => [0, 1, 0], () => [0.8, 0.8, 0.8], () => [0, 0, 0]);
    }
    stats.debris++;
  });
  scatter(13, (x, z) => {
    if (rnd() > 0.5 || sampleD(dB, x, z) < 1.5 || nearest(x, z) < 0.8) return;
    const gb = chunkAt(x, z).deb, r = 0.22 + rnd() * 0.18, h = 0.3 + rnd() * 0.45, y = heightAt(x, z), ma = rnd() * TAU, tilt = rnd() * 0.15;
    tube(gb, {
      L: h + 0.4, n: 9, step: 0.2, path: (s) => [x, y - 0.4 + s, z], rad: (s, a) => r * (1 + 0.35 * Math.exp(-Math.max(0, s - 0.4) / 0.2)), tile: () => TILE.spruce, tileLen: () => 1.2,
      color: (s, a) => { const m = Math.pow(Math.max(0, Math.cos(a - ma)), 2) * 0.7; return [lerp(0.85, 0.55, m), lerp(0.85, 0.75, m), lerp(0.85, 0.35, m)]; }, wind: () => [0, 0, 0],
      jag: (a) => Math.sin(a + ma) * r * tilt, capEnd: (k) => (k ? [1.0, 0.85, 0.65] : [0.7, 0.62, 0.5]),
    });
    stats.debris++;
  });

  // build meshes
  const group = new THREE.Group(); group.name = 'forest';
  const recvU = high;
  const list = [];
  for (const c of chunks.values()) {
    c.near = new THREE.Group(); c.far = new THREE.Group(); c.ug = new THREE.Group();
    for (const g in c.trees) {
      const L = c.trees[g];
      c.near.add(makeIM(G[g], A.treeMat, L, true, true, A.depth));
      if (G[g + '_1']) c.far.add(makeIM(G[g + '_1'], A.treeMat, L, high, true, A.depth));
    }
    for (const k in c.under) c.ug.add(makeIM(G[k], A.underMat, c.under[k], false, recvU, null));
    if (c.deb.n) { const m = new THREE.Mesh(c.deb.geo(), A.treeMat); m.castShadow = high; m.receiveShadow = true; m.customDepthMaterial = A.depth; c.ug.add(m); }
    if (c.dec.n) { const m = new THREE.Mesh(c.dec.geo(), A.underMat); m.receiveShadow = recvU; c.ug.add(m); }
    c.far.visible = false;
    group.add(c.near, c.far, c.ug);
    list.push(c);
    c.deb = c.dec = null;
  }
  stats.chunks = list.length;

  // performance knobs: opt.lodDistance (near/far tree LOD switch, m) and opt.coverDistance (undergrowth draw distance, m)
  const LODD = opt.lodDistance ?? (high ? 45 : 26), UGD = opt.coverDistance ?? (high ? 55 : 34);
  const sunW = new THREE.Vector3(0, 1, 0);
  let lastTod = null;
  function update(t, dt, env) {
    U.uTime.value = t;
    if (env && env.tod && env.tod !== lastTod) {
      lastTod = env.tod;
      const tod = env.tod;
      sunW.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - tod.elev), THREE.MathUtils.degToRad(tod.az));
      const day = smooth(-2, 6, tod.elev);
      U.uSunCol.value.set(tod.sun || '#ffffff').multiplyScalar((tod.sunI ?? 2.5) * 0.2 * day);
    }
    const cam = env && env.camera;
    if (cam) {
      cam.updateMatrixWorld();
      U.uSunView.value.copy(sunW).transformDirection(cam.matrixWorldInverse);
      const e = cam.matrixWorld.elements, cx = e[12], cz = e[14], cy = e[13];
      for (let i = 0; i < list.length; i++) {
        const c = list[i], dx = Math.max(c.minX - cx, 0, cx - c.maxX), dz = Math.max(c.minZ - cz, 0, cz - c.maxZ);
        const d = Math.hypot(dx, dz, Math.max(0, cy - 30) * 0.5), near = d < LODD;
        c.near.visible = near; c.far.visible = !near; c.ug.visible = d < UGD;
      }
    }
  }
  return { group, update, stats };
}

/** Optional: tweak wind (direction x/z, strength multiplier). */
export function setWind(dx, dz, strength = 1) { const l = Math.hypot(dx, dz) || 1; U.uWind.value.set(dx / l, dz / l, strength); }

/** Debug/inspection: the two procedural atlases ({ tree, under } textures). */
export function floraAtlases(ctx) { const A = getAssets(ctx); return { tree: A.treeMat.map, under: A.underMat.map }; }

/** Far-LOD tree geometries and the shared tree material, for the cheap forest past the detailed one. */
export function farTrees(ctx) { const A = getAssets(ctx), G = A.G; return { geos: { spruceA: G.spruceA_1, spruceB: G.spruceB_1, pineA: G.pineA_1, pineB: G.pineB_1, birchA: G.birchA_1 }, mat: A.treeMat, depth: A.depth }; }
