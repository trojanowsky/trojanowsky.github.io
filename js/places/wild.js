// Wild places on the forest trail: a forester's timber yard (noon), a bear den (afternoon → golden),
// a hunter's lookout tower on a meadow (sunset). Everything procedural except the Poly Haven models.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';

const TAU = Math.PI * 2;
const WIND = { value: 0 };
// keep the mobile camera's line of sight (5, 3.5, 12) → stage free of world trees
const MOBILE_CLEAR = [{ x: 5.5, z: 1, r: 4.5 }, { x: 6, z: 7, r: 4.5 }, { x: 5.5, z: 12.5, r: 3.5 }];

// ---------------------------------------------------------------- small utils
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0; let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let _sn = null;
const SN = () => _sn || (_sn = new SimplexNoise({ random: rng(1234) }));
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const mix = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const n2 = (x, y) => SN().noise(x, y);
const n3 = (x, y, z) => SN().noise3d(x, y, z);
function fbm(x, y, oct = 4) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < oct; i++) { s += a * n2(x * f, y * f); f *= 2.03; a *= 0.5; } return s; }
// noise tileable in u and v (period 1), fu/fv = features per tile
function tn(u, v, fu, fv, o = 0) {
  const a = u * TAU, b = v * TAU, ru = fu / TAU, rv = fv / TAU;
  return SN().noise4d(Math.cos(a) * ru + o, Math.sin(a) * ru + o * 1.7, Math.cos(b) * rv - o * 0.6, Math.sin(b) * rv);
}

const TX = {};
const memo = (k, f) => TX[k] || (TX[k] = f());

function dtex(data, w, h, { srgb = true, rep = [1, 1] } = {}) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]);
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true; return t;
}
function normalFrom(hg, w, h, k) {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const yu = ((y + 1) % h) * w, yd = ((y - 1 + h) % h) * w;
    for (let x = 0; x < w; x++) {
      const xr = (x + 1) % w, xl = (x - 1 + w) % w;
      const dx = (hg[y * w + xr] - hg[y * w + xl]) * k, dy = (hg[yu + x] - hg[yd + x]) * k;
      const l = Math.sqrt(dx * dx + dy * dy + 1), j = (y * w + x) * 4;
      d[j] = (-dx / l * 0.5 + 0.5) * 255; d[j + 1] = (-dy / l * 0.5 + 0.5) * 255; d[j + 2] = (0.5 / l + 0.5) * 255; d[j + 3] = 255;
    }
  }
  return dtex(d, w, h, { srgb: false });
}
// fn(u, v, o): o = [r, g, b, height(0..1), alpha]
function genTex(w, h, fn, { nk = 0, srgb = true } = {}) {
  const c = new Uint8ClampedArray(w * h * 4), hg = new Float32Array(w * h), o = [0, 0, 0, 0, 255];
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      o[3] = 0.5; o[4] = 255; fn((x + 0.5) / w, v, o);
      const i = y * w + x, j = i * 4;
      c[j] = o[0]; c[j + 1] = o[1]; c[j + 2] = o[2]; c[j + 3] = o[4]; hg[i] = o[3];
    }
  }
  return { map: dtex(new Uint8Array(c.buffer), w, h, { srgb }), nor: nk ? normalFrom(hg, w, h, nk) : null };
}
// canvas → DataTexture, flipping rows and bleeding colour into transparent pixels (clean alpha-tested mips)
function canvasTex(cv, bleed = [90, 110, 50], { srgb = true } = {}) {
  const w = cv.width, h = cv.height, src = cv.getContext('2d').getImageData(0, 0, w, h).data, d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = ((h - 1 - y) * w + x) * 4, j = (y * w + x) * 4;
    if (src[s + 3] < 8) { d[j] = bleed[0]; d[j + 1] = bleed[1]; d[j + 2] = bleed[2]; d[j + 3] = 0; }
    else { d[j] = src[s]; d[j + 1] = src[s + 1]; d[j + 2] = src[s + 2]; d[j + 3] = src[s + 3]; }
  }
  const t = dtex(d, w, h, { srgb }); t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; return t;
}
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
const rgb = (c, k = 1, a = 1) => `rgba(${Math.round(clamp(c[0] * k, 0, 255))},${Math.round(clamp(c[1] * k, 0, 255))},${Math.round(clamp(c[2] * k, 0, 255))},${a})`;

// ---------------------------------------------------------------- shared textures
function barkTex() {
  return memo('bark', () => genTex(512, 512, (u, v, o) => {
    const f = tn(u, v, 9, 2.2);
    const ridge = Math.pow(1 - Math.abs(f), 1.7);
    const plates = tn(u, v, 26, 9, 3.1), fine = tn(u, v, 80, 36, 7.7);
    let h = ridge * 0.62 + plates * 0.2 + fine * 0.1;
    const cr = Math.abs(tn(u, v, 6, 16, 11.3));
    if (cr < 0.06) h -= (0.06 - cr) * 5 * ridge;
    const t = clamp(h * 1.05 + 0.18);
    let r = mix(34, 118, t), g = mix(27, 100, t), b = mix(22, 86, t);
    const warm = tn(u, v, 5, 2, 5.5) * 0.5 + 0.5;
    r += warm * 14; g += warm * 4 - 2; b -= warm * 6;
    const li = tn(u, v, 8, 3, 9.9) + fine * 0.5;
    if (li > 0.34) { const k = sstep(0.34, 0.5, li) * 0.65 * t; r = mix(r, 132, k); g = mix(g, 140, k); b = mix(b, 116, k); h += k * 0.08; }
    o[0] = r; o[1] = g; o[2] = b; o[3] = h;
  }, { nk: 9 }));
}
// cut log ends: 2x2 atlas of different trees (pith offset, ring count, cracks, stain, paint)
function ringTex() {
  return memo('rings', () => {
    const tiles = [0, 1, 2, 3].map((k) => {
      const R = rng(100 + k * 7);
      return {
        px: 0.5 + (R() - 0.5) * 0.14, py: 0.5 + (R() - 0.5) * 0.14, N: 24 + R() * 30,
        cracks: Array.from({ length: 1 + Math.floor(R() * 3) }, () => ({ a: R() * TAU, l: 0.45 + R() * 0.55, w: 0.6 + R() })),
        heart: k % 2 === 0, stain: k === 1 || k === 2, gray: 0.16 + R() * 0.24, ox: R() * 50, paint: k === 3 ? [206, 70, 30] : null,
        pp: [0.3 + R() * 0.4, 0.3 + R() * 0.4], saw: R() * TAU,
      };
    });
    return genTex(1024, 1024, (u, v, o) => {
      const tx = u < 0.5 ? 0 : 1, ty = v < 0.5 ? 0 : 1, T = tiles[ty * 2 + tx];
      const lu = (u - tx * 0.5) * 2, lv = (v - ty * 0.5) * 2;
      const cx = lu - 0.5, cy = lv - 0.5, rr = Math.hypot(cx, cy);
      const dx = lu - T.px, dy = lv - T.py, dp = Math.hypot(dx, dy) + 1e-6, ux = dx / dp, uy = dy / dp;
      const qx = T.px - 0.5, qy = T.py - 0.5, qd = qx * ux + qy * uy;
      const tmax = -qd + Math.sqrt(Math.max(1e-6, qd * qd - (qx * qx + qy * qy) + 0.465 * 0.465));
      const ang = Math.atan2(dy, dx);
      let s = dp / tmax;
      s += 0.018 * n2(Math.cos(ang) * 1.5 + T.ox, Math.sin(ang) * 1.5 + s * 2.5) + 0.006 * n2(Math.cos(ang) * 6 + T.ox, Math.sin(ang) * 6);
      const p = T.N * Math.pow(clamp(s), 0.82), fr = p - Math.floor(p);
      const late = sstep(0.62, 0.9, fr) * (1 - sstep(0.94, 1.0, fr));
      const hw = T.heart && s < 0.58 ? sstep(0.58, 0.5, s) : 0;
      let r = mix(218, 192, hw), g = mix(186, 144, hw), b = mix(134, 98, hw);
      r *= 1 - late * 0.38; g *= 1 - late * 0.44; b *= 1 - late * 0.5;
      // weathering: greyer and darker towards the rim, dirt specks
      const wn = n2(lu * 5 + T.ox, lv * 5) * 0.5 + 0.5;
      const gk = clamp(T.gray + wn * 0.22 + sstep(0.7, 1, s) * 0.3);
      r = mix(r, 156, gk); g = mix(g, 136, gk); b = mix(b, 108, gk);
      const dirt = sstep(0.2, 0.7, n2(lu * 11 + T.ox, lv * 11)) * 0.25 + sstep(0.85, 1, s) * 0.2; r *= 1 - dirt; g *= 1 - dirt * 1.05; b *= 1 - dirt * 1.1;
      if (T.stain && s > 0.5) { const st = sstep(0.15, 0.55, n2(Math.cos(ang) * 2.2 + 9, Math.sin(ang) * 2.2 + s)) * sstep(0.5, 0.7, s); r = mix(r, 96, st * 0.7); g = mix(g, 102, st * 0.7); b = mix(b, 108, st * 0.7); }
      let h = 0.5 + late * 0.05;
      // chainsaw arcs
      const sw = Math.sin((lu * Math.cos(T.saw) + lv * Math.sin(T.saw)) * 150 + n2(lu * 3, lv * 3) * 4);
      h += sw * 0.02; r *= 1 + sw * 0.025; g *= 1 + sw * 0.025; b *= 1 + sw * 0.025;
      // radial cracks
      for (const c of T.cracks) {
        let da = Math.abs(((ang - c.a + Math.PI) % TAU + TAU) % TAU - Math.PI);
        const d = da * dp + n2(dp * 30, c.a) * 0.004;
        const wdt = 0.0015 + 0.007 * s * c.w;
        if (s > 0.12 && s < c.l + 0.4 && d < wdt) { const k = (1 - d / wdt) * sstep(0.12, 0.3, s) * (1 - sstep(c.l, c.l + 0.4, s)); r = mix(r, 52, k); g = mix(g, 40, k); b = mix(b, 30, k); h -= 0.35 * k; }
      }
      if (dp < 0.012) { r *= 0.7; g *= 0.62; b *= 0.55; }
      // paint mark (forester's spray)
      if (T.paint) {
        const pd = Math.hypot(lu - T.pp[0], (lv - T.pp[1]) * 1.4) + n2(lu * 14, lv * 14) * 0.03;
        const pk = (1 - sstep(0.07, 0.095, pd)) * (0.75 + 0.25 * n2(lu * 60, lv * 60));
        r = mix(r, T.paint[0], pk); g = mix(g, T.paint[1], pk); b = mix(b, T.paint[2], pk);
      }
      // bark rim + light inner bark
      if (rr > 0.452) { const bn = n2(Math.atan2(cy, cx) * 8, rr * 40) * 0.5 + 0.5; const k = sstep(0.452, 0.462, rr); r = mix(r, mix(62, 92, bn), k); g = mix(g, mix(46, 70, bn), k); b = mix(b, mix(34, 52, bn), k); h += 0.25 * k + bn * 0.1 * k; }
      else if (rr > 0.44) { r = mix(r, 176, 0.6); g = mix(g, 128, 0.6); b = mix(b, 82, 0.6); }
      o[0] = r; o[1] = g; o[2] = b; o[3] = h;
    }, { nk: 6 });
  });
}
// vertical weathered boards, texture spans 1.6 m (u) × 2.4 m (v); grime at the bottom
function plankTex() {
  return memo('plank', () => {
    const R = rng(55), edges = [0]; while (edges[edges.length - 1] < 1) edges.push(edges[edges.length - 1] + 0.085 + R() * 0.04);
    const sc = 1 / edges[edges.length - 1]; for (let i = 0; i < edges.length; i++) edges[i] *= sc;
    const boards = edges.slice(0, -1).map(() => ({ tone: R(), off: R() * 10, knots: Array.from({ length: Math.floor(R() * 3) }, () => [R(), 0.006 + R() * 0.01]) }));
    return genTex(512, 512, (u, v, o) => {
      let bi = 0; while (bi < boards.length - 1 && u > edges[bi + 1]) bi++;
      const B = boards[bi], e0 = edges[bi], e1 = edges[bi + 1], bu = (u - e0) / (e1 - e0), ed = Math.min(u - e0, e1 - u);
      const grain = tn(u, v, 90, 2.5, B.off) * 0.6 + tn(u, v, 240, 6, B.off + 3) * 0.4;
      let r = mix(118, 142, B.tone), g = mix(106, 116, B.tone), b = mix(92, 88, B.tone);
      const wk = tn(u, v, 6, 3, 2.2) * 0.5 + 0.5;
      r = mix(r, 150, wk * 0.35); g = mix(g, 144, wk * 0.35); b = mix(b, 134, wk * 0.35);
      r *= 1 + grain * 0.16; g *= 1 + grain * 0.16; b *= 1 + grain * 0.14;
      let h = 0.6 + grain * 0.08 - sstep(0.012, 0, ed) * 0.3;
      for (const [kv, ks] of B.knots) { const kd = Math.hypot((bu - 0.5) * (e1 - e0), (v - kv) * 0.6); if (kd < ks) { const k = 1 - kd / ks; r *= 1 - k * 0.55; g *= 1 - k * 0.6; b *= 1 - k * 0.6; h -= k * 0.1; } }
      // nails with rust streaks
      for (const nv of [0.12, 0.55, 0.93]) { const nd = Math.hypot((bu - 0.5) * (e1 - e0) * 1.6, v - nv); if (nd < 0.006) { r = 70; g = 50; b = 40; h += 0.15; } else if (Math.abs((bu - 0.5) * (e1 - e0) * 1.6) < 0.004 && v < nv && v > nv - 0.05) { const k = (1 - (nv - v) / 0.05) * 0.35; r = mix(r, 110, k); g = mix(g, 66, k); b = mix(b, 40, k); } }
      // damp grime at the bottom, sun-bleached top
      const bot = sstep(0.14, 0.0, v + n2(u * 30, 1.3) * 0.03);
      r = mix(r, 66, bot * 0.6); g = mix(g, 64, bot * 0.6); b = mix(b, 46, bot * 0.6);
      if (ed < 0.004) { r = 22; g = 18; b = 15; h = 0.2; }
      o[0] = r; o[1] = g; o[2] = b; o[3] = h;
    }, { nk: 4 });
  });
}
// timber for beams, posts, poles: grain along v, tileable
function woodTex() {
  return memo('wood', () => genTex(256, 512, (u, v, o) => {
    const g1 = tn(u, v, 30, 2, 1.1), g2 = tn(u, v, 110, 5, 4.4), w = tn(u, v, 3, 1, 8.8) * 0.5 + 0.5;
    let r = mix(112, 146, w), g = mix(98, 122, w), b = mix(82, 96, w);
    const k = g1 * 0.6 + g2 * 0.4;
    r *= 1 + k * 0.2; g *= 1 + k * 0.2; b *= 1 + k * 0.18;
    const cr = Math.abs(tn(u, v, 8, 1, 6.6));
    let h = 0.5 + k * 0.1; if (cr < 0.02) { r *= 0.5; g *= 0.5; b *= 0.5; h -= 0.25; }
    o[0] = r; o[1] = g; o[2] = b; o[3] = h;
  }, { nk: 5 }));
}
// tar-paper roof, spans 2 m × 2 m: horizontal laps, battens down the slope, dust, needles, moss
function roofTex() {
  return memo('roof', () => genTex(512, 512, (u, v, o) => {
    const wr = tn(u, v, 14, 10, 2.2) * 0.5 + tn(u, v, 50, 40, 5.1) * 0.25;
    let r = 50, g = 50, b = 52;
    const dust = sstep(-0.1, 0.6, tn(u, v, 4, 3, 7.3) + wr * 0.4);
    r = mix(r, 96, dust * 0.5); g = mix(g, 92, dust * 0.5); b = mix(b, 84, dust * 0.5);
    let h = 0.5 + wr * 0.15;
    const lap = (v * 2) % 1; if (lap < 0.025) { h -= 0.3 * (1 - lap / 0.025); r *= 0.6; g *= 0.6; b *= 0.6; } else if (lap < 0.06) { h += 0.15; }
    const bu = (u * 4) % 1; if (bu < 0.05) { h += 0.5; const k = 0.9; r = mix(r, 70, k); g = mix(g, 66, k); b = mix(b, 60, k); } else if (bu < 0.07) { r *= 0.55; g *= 0.55; b *= 0.55; }
    const nd = tn(u, v, 120, 120, 9.4); if (nd > 0.55) { r = mix(r, 120, 0.8); g = mix(g, 74, 0.8); b = mix(b, 40, 0.8); h += 0.1; }
    const ms = tn(u, v, 7, 5, 3.3) + wr * 0.6; if (ms > 0.5) { const k = sstep(0.5, 0.75, ms) * 0.55; r = mix(r, 64, k); g = mix(g, 74, k); b = mix(b, 36, k); h += k * 0.2; }
    o[0] = r; o[1] = g; o[2] = b; o[3] = h;
  }, { nk: 5 }));
}
// soil with pebbles and fibres (root plate, den)
function soilTex() {
  return memo('soil', () => genTex(512, 512, (u, v, o) => {
    const a = tn(u, v, 6, 6, 1.5), b2 = tn(u, v, 26, 26, 3.3), c = tn(u, v, 90, 90, 6.1);
    let r = 104 + a * 22 + c * 10, g = 82 + a * 17 + c * 8, b = 60 + a * 12 + c * 6;
    let h = 0.5 + a * 0.2 + b2 * 0.15 + c * 0.05;
    const peb = tn(u, v, 38, 38, 8.8); if (peb > 0.5) { const k = sstep(0.5, 0.6, peb); r = mix(r, 122, k); g = mix(g, 116, k); b = mix(b, 104, k); h += k * 0.4; }
    const fib = Math.abs(tn(u, v, 20, 4, 4.4)); if (fib < 0.03) { r = mix(r, 118, 0.6); g = mix(g, 92, 0.6); b = mix(b, 66, 0.6); h += 0.1; }
    o[0] = r; o[1] = g; o[2] = b; o[3] = h;
  }, { nk: 6 }));
}
function rotTex() {
  return memo('rot', () => genTex(256, 256, (u, v, o) => {
    const f = tn(u, v, 40, 3, 2.2), c = tn(u, v, 8, 8, 5.5), cub = Math.abs(tn(u, v, 18, 14, 1.2));
    let r = 120 + f * 22 + c * 20, g = 70 + f * 14 + c * 10, b = 42 + f * 8 + c * 6;
    let h = 0.5 + f * 0.15 + c * 0.15; if (cub < 0.05) { r *= 0.45; g *= 0.4; b *= 0.4; h -= 0.3; }
    o[0] = r; o[1] = g; o[2] = b; o[3] = h;
  }, { nk: 6 }));
}

// grass card atlas: 'meadow' has tall stems with seed heads, 'short' is a green forest tuft
function grassTex(kind) {
  return memo('grass_' + kind, () => {
    const W = 512, H = 512, cv = canvas(W, H), g = cv.getContext('2d'), R = rng(kind === 'meadow' ? 11 : 12);
    const pal = kind === 'meadow'
      ? [[104, 122, 56], [126, 134, 62], [150, 146, 76], [176, 158, 96], [196, 176, 116], [86, 108, 48], [140, 120, 80]]
      : [[66, 100, 38], [84, 118, 46], [100, 130, 54], [118, 138, 62], [140, 146, 78], [74, 96, 40]];
    const blade = (x0, hgt, lean, w0, c, stem) => {
      const tipX = x0 + lean, tipY = H - hgt, cxp = x0 + lean * (stem ? 0.35 : 0.1), cyp = H - hgt * 0.55;
      const pts = [];
      for (let i = 0; i <= 12; i++) {
        const t = i / 12, it = 1 - t;
        const x = it * it * x0 + 2 * it * t * cxp + t * t * tipX, y = it * it * H + 2 * it * t * cyp + t * t * tipY;
        pts.push([x, y, w0 * Math.pow(1 - t, stem ? 0.2 : 0.75) * 0.5 + 0.4]);
      }
      const grd = g.createLinearGradient(0, H, 0, tipY); grd.addColorStop(0, rgb(c, 0.6)); grd.addColorStop(0.45, rgb(c, 0.9)); grd.addColorStop(1, rgb(c, 1.08));
      g.fillStyle = grd; g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(p[0] - p[2], p[1]) : g.moveTo(p[0] - p[2], p[1])));
      for (let i = pts.length - 1; i >= 0; i--) g.lineTo(pts[i][0] + pts[i][2], pts[i][1]);
      g.closePath(); g.fill();
      return [tipX, tipY, (tipX - pts[10][0]), (tipY - pts[10][1])];
    };
    const n = kind === 'meadow' ? 46 : 80;
    for (let i = 0; i < n; i++) {
      const x0 = W * (0.12 + R() * 0.76), hgt = H * (kind === 'meadow' ? 0.3 + R() * 0.45 : 0.35 + R() * 0.6), lean = (R() - 0.5) * W * 0.35;
      blade(x0, hgt, lean, 5 + R() * 6, pal[Math.floor(R() * pal.length)], false);
    }
    if (kind === 'meadow') {
      for (let i = 0; i < 22; i++) {
        const x0 = W * (0.2 + R() * 0.6), hgt = H * (0.7 + R() * 0.28), lean = (R() - 0.5) * W * 0.22;
        const straw = R() < 0.6 ? [200, 182, 128] : [170, 150, 112];
        const [tx, ty, ddx, ddy] = blade(x0, hgt, lean, 3, R() < 0.5 ? [150, 150, 84] : straw, true);
        const l = Math.hypot(ddx, ddy) || 1, ux = ddx / l, uy = ddy / l, type = R();
        if (type < 0.45) { // timothy spike
          const L = 26 + R() * 22; g.fillStyle = rgb(R() < 0.5 ? [182, 168, 120] : [150, 138, 110]);
          g.save(); g.translate(tx - ux * L * 0.3, ty - uy * L * 0.3); g.rotate(Math.atan2(uy, ux)); g.beginPath(); g.ellipse(L * 0.4, 0, L * 0.55, 3.2, 0, 0, TAU); g.fill();
          g.fillStyle = 'rgba(90,80,60,0.5)'; for (let k = 0; k < 18; k++) g.fillRect(R() * L - 4, (R() - 0.5) * 5, 2, 2); g.restore();
        } else { // panicle (oat-like, nodding)
          g.strokeStyle = rgb(straw, 0.9); g.fillStyle = rgb(straw, 1.05); g.lineWidth = 1.2;
          for (let k = 0; k < 9; k++) {
            const t = k / 9, bx = tx - ux * t * 40, by = ty - uy * t * 40, side = k % 2 ? 1 : -1, ex = bx + side * (8 + R() * 14), ey = by + 6 + R() * 12;
            g.beginPath(); g.moveTo(bx, by); g.quadraticCurveTo(bx + side * 6, by - 2, ex, ey); g.stroke();
            g.beginPath(); g.ellipse(ex, ey + 3, 2.2, 4.5, side * 0.3, 0, TAU); g.fill();
          }
        }
      }
    }
    return canvasTex(cv, kind === 'meadow' ? [140, 136, 74] : [86, 114, 46]);
  });
}
function flowerTex() {
  return memo('flowers', () => {
    const W = 256, H = 256, cv = canvas(W, H), g = cv.getContext('2d'), R = rng(21);
    for (let i = 0; i < 14; i++) {
      const x0 = 30 + R() * 196, top = 30 + R() * 120, lean = (R() - 0.5) * 40;
      g.strokeStyle = rgb([84, 104, 46]); g.lineWidth = 2; g.beginPath(); g.moveTo(x0, H); g.quadraticCurveTo(x0 + lean * 0.3, (H + top) / 2, x0 + lean, top); g.stroke();
      const yel = R() < 0.55;
      if (yel) { // tansy-like button clusters
        for (let k = 0; k < 7; k++) { g.fillStyle = rgb(R() < 0.5 ? [232, 182, 40] : [214, 160, 30]); g.beginPath(); g.arc(x0 + lean + (R() - 0.5) * 18, top + (R() - 0.5) * 8, 3 + R() * 2, 0, TAU); g.fill(); }
      } else { // yarrow-like white umbels
        for (let k = 0; k < 14; k++) { g.fillStyle = rgb(R() < 0.6 ? [236, 232, 220] : [214, 200, 206]); g.beginPath(); g.arc(x0 + lean + (R() - 0.5) * 22, top + (R() - 0.5) * 7, 2 + R() * 1.5, 0, TAU); g.fill(); }
      }
    }
    return canvasTex(cv, [110, 110, 60]);
  });
}
function fernTex() {
  return memo('fern', () => {
    const W = 128, H = 512, cv = canvas(W, H), g = cv.getContext('2d'), R = rng(31);
    g.strokeStyle = rgb([70, 92, 38]); g.lineWidth = 2.5; g.beginPath(); g.moveTo(W / 2, H); g.lineTo(W / 2, 4); g.stroke();
    for (let i = 0; i < 26; i++) {
      const t = 0.08 + i / 27 * 0.9, y = H * (1 - t), L = W * 0.47 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.05)), 0.6) * (1 - t * 0.35);
      for (const s of [-1, 1]) {
        const c = [62 + R() * 30, 100 + R() * 34, 34 + R() * 14];
        const ang = -0.5 + (R() - 0.5) * 0.15;
        g.save(); g.translate(W / 2, y + s * 0); g.rotate(s > 0 ? ang : Math.PI - ang); g.scale(1, s);
        for (let k = 0; k < 7; k++) { const kk = k / 7, x = kk * L, r = (1 - kk * 0.75) * L * 0.16 + 1.2; g.fillStyle = rgb(c, 0.85 + kk * 0.3); g.beginPath(); g.ellipse(x + r * 0.6, 0, r * 1.15, r, 0.3, 0, TAU); g.fill(); }
        g.restore();
      }
    }
    return canvasTex(cv, [70, 100, 40]);
  });
}
function berryTex() {
  return memo('berry', () => {
    const W = 256, H = 256, cv = canvas(W, H), g = cv.getContext('2d'), R = rng(41);
    for (let i = 0; i < 16; i++) {
      const x0 = 30 + R() * 196, top = 40 + R() * 140, lean = (R() - 0.5) * 60;
      g.strokeStyle = rgb([72, 96, 40]); g.lineWidth = 1.6; g.beginPath(); g.moveTo(x0, H); g.quadraticCurveTo(x0, (H + top) / 2, x0 + lean, top); g.stroke();
      for (let k = 0; k < 9; k++) {
        const t = 0.25 + k / 9 * 0.75, x = x0 + lean * t * t, y = H - (H - top) * t, s = k % 2 ? 1 : -1;
        g.fillStyle = rgb([70 + R() * 40, 118 + R() * 40, 40 + R() * 16]); g.save(); g.translate(x, y); g.rotate(s * (0.6 + R() * 0.4)); g.beginPath(); g.ellipse(s * 7, 0, 7.5, 4, 0, 0, TAU); g.fill(); g.restore();
        if (R() < 0.18) { g.fillStyle = rgb([38, 42, 78]); g.beginPath(); g.arc(x + s * 3, y + 6, 4.2, 0, TAU); g.fill(); g.fillStyle = 'rgba(160,170,210,0.5)'; g.beginPath(); g.arc(x + s * 3 - 1.3, y + 4.6, 1.4, 0, TAU); g.fill(); }
      }
    }
    return canvasTex(cv, [80, 110, 46]);
  });
}
function tagTex() {
  return memo('tag', () => {
    const cv = canvas(256, 128), g = cv.getContext('2d'), R = rng(77);
    g.fillStyle = '#e8e4d8'; g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(110,90,60,${R() * 0.1})`; g.fillRect(R() * 128, R() * 128, 2 + R() * 4, 2 + R() * 4); }
    const bars = (x0, y0, w, h) => { let x = x0; g.fillStyle = '#17150f'; while (x < x0 + w) { const bw = 1 + Math.floor(R() * 4); if (R() > 0.4) g.fillRect(x, y0, bw, h); x += bw + 1 + Math.floor(R() * 2); } };
    bars(16, 28, 96, 58); g.fillStyle = '#17150f'; g.fillRect(16, 96, 60, 4); g.fillRect(16, 104, 38, 4);
    g.fillStyle = '#e2b11e'; g.fillRect(128, 0, 128, 128); g.fillStyle = 'rgba(90,70,20,0.25)'; g.fillRect(128, 110, 128, 18);
    bars(142, 30, 100, 60);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  });
}

// ---------------------------------------------------------------- materials & shader patches
const GLSL_NOISE = `
float wh21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float wvn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wh21(i), wh21(i + vec2(1.0, 0.0)), f.x), mix(wh21(i + vec2(0.0, 1.0)), wh21(i + vec2(1.0, 1.0)), f.x), f.y) * 2.0 - 1.0; }`;

/** Instanced UV transform (attribute aUV = scale.xy, offset.zw), optional moss on up-facing world surfaces and a spray-paint stripe. */
function patchMat(m, { inst = false, moss = 0, paint = null, key = '' } = {}) {
  m.onBeforeCompile = (sh) => {
    if (paint) { const [a, b, c, d] = paint.line, l = Math.hypot(c, d); sh.uniforms.uPaint = { value: new THREE.Vector4(a, b, c / l, d / l) }; sh.uniforms.uPaintCol = { value: new THREE.Color(paint.color) }; sh.uniforms.uPaintZ = { value: paint.z }; }
    let vs = sh.vertexShader.replace('#include <common>', `#include <common>
${inst ? 'attribute vec4 aUV;' : ''}
varying vec3 vLP; varying vec3 vLN; varying vec3 vWN;`);
    if (inst) vs = vs.replace('#include <uv_vertex>', `#include <uv_vertex>
#ifdef USE_MAP
vMapUv = vMapUv * aUV.xy + aUV.zw;
#endif
#ifdef USE_NORMALMAP
vNormalMapUv = vNormalMapUv * aUV.xy + aUV.zw;
#endif`);
    vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>
{ vec4 lp = vec4(transformed, 1.0); vec3 ln = objectNormal;
#ifdef USE_INSTANCING
lp = instanceMatrix * lp; ln = mat3(instanceMatrix) * ln;
#endif
vLP = lp.xyz; vLN = normalize(ln); vWN = normalize(mat3(modelMatrix) * ln); }`);
    sh.vertexShader = vs;
    let fs = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vLP; varying vec3 vLN; varying vec3 vWN;
${paint ? 'uniform vec4 uPaint; uniform vec3 uPaintCol; uniform float uPaintZ;' : ''}
${GLSL_NOISE}`);
    let body = '';
    if (paint) body += `
{ float face = smoothstep(0.5, 0.8, vLN.z) * step(uPaintZ, vLP.z);
  float d = abs(dot(vLP.xy - uPaint.xy, uPaint.zw)) + wvn(vLP.xy * 9.0) * 0.035;
  float pm = face * (1.0 - smoothstep(0.03, 0.055, d)) * (0.72 + 0.28 * wvn(vLP.xy * 70.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, uPaintCol, clamp(pm, 0.0, 1.0)); }`;
    if (moss) body += `
{ float mn = wvn(vLP.xz * 2.3 + vLP.y) * 0.5 + wvn(vLP.xz * 9.0 + vLP.y * 3.0) * 0.3;
  float mm = smoothstep(0.1, 0.55, vWN.y + mn * 0.7) * ${moss.toFixed(2)};
  vec3 mc = mix(vec3(0.10, 0.15, 0.035), vec3(0.24, 0.30, 0.07), wvn(vLP.xz * 21.0 + vLP.y * 13.0) * 0.5 + 0.5);
  diffuseColor.rgb = mix(diffuseColor.rgb, mc, mm); }`;
    fs = fs.replace('#include <map_fragment>', '#include <map_fragment>' + body);
    sh.fragmentShader = fs;
  };
  m.customProgramCacheKey = () => `wild:${inst}:${moss}:${!!paint}:${key}`;
  return m;
}
/** Sway alpha-card foliage (uv.y = height along the card). */
function addWind(m, amp, key) {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = WIND;
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
{ vec3 ip = vec3(0.0);
#ifdef USE_INSTANCING
ip = instanceMatrix[3].xyz;
#endif
float bw = uv.y * uv.y; float ph = uTime * 1.25 + ip.x * 0.31 + ip.z * 0.23;
float sw = sin(ph) * 0.65 + sin(ph * 2.7 + 1.3) * 0.25 + sin(ph * 5.3 + ip.x) * 0.1;
transformed.x += sw * ${amp.toFixed(3)} * bw; transformed.z += cos(ph * 0.83) * ${(amp * 0.6).toFixed(3)} * bw; }`);
  };
  m.customProgramCacheKey = () => 'wind:' + key;
  return m;
}
const std = (o) => new THREE.MeshStandardMaterial(o);
function mesh(geo, m, cast = true, recv = true) { const o = new THREE.Mesh(geo, m); o.castShadow = cast; o.receiveShadow = recv; return o; }
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
function M4(x, y, z, rx = 0, ry = 0, rz = 0, s = 1, order = 'XYZ') {
  return new THREE.Matrix4().compose(V3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, order)), typeof s === 'number' ? V3(s, s, s) : s);
}
// box with UVs in metres / span (grainU: wood grain along the box's x)
function boxGeo(w, h, d, { su = 1, sv = su, grainX = false, ou = 0, ov = 0 } = {}) {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) {
    const i = f * 4 + k; let a = uv.getX(i) * dims[f][0], b = uv.getY(i) * dims[f][1];
    if (grainX && f >= 2) { const t = a; a = b; b = t; }
    uv.setXY(i, a / su + ou, b / sv + ov);
  }
  return g;
}
function poleGeo(a, b, r0, r1 = r0, seg = 8, su = 1, sv = 2) {
  const dir = b.clone().sub(a), L = dir.length();
  const g = new THREE.CylinderGeometry(r1, r0, L, seg, 1, false);
  const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (TAU * r0) / su * 3, uv.getY(i) * L / sv);
  g.applyMatrix4(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(V3(0, 1, 0), dir.normalize()), V3(1, 1, 1)));
  return g;
}
/** Collects geometries per material key and merges them into one mesh each. */
class Bag {
  constructor() { this.g = {}; }
  add(k, geo, m4) { if (m4) geo.applyMatrix4(m4); if (geo.index) geo = geo.toNonIndexed(); geo.deleteAttribute('uv1'); (this.g[k] = this.g[k] || []).push(geo); return geo; }
  build(parent, mats, noShadow = {}) {
    for (const k in this.g) { const m = mesh(mergeGeometries(this.g[k]), mats[k], !noShadow[k], true); m.name = k; parent.add(m); }
  }
}

// ---------------------------------------------------------------- logs (instanced: bark side + cut ends)
function logGeos(radial = 18, taper = 0.88) {
  const side = new THREE.CylinderGeometry(1, 1, 1, radial, 3, true);
  side.rotateZ(-Math.PI / 2); // axis → X, x ∈ [-0.5, 0.5]
  const c0 = new THREE.CircleGeometry(1, radial), c1 = new THREE.CircleGeometry(1, radial);
  c0.rotateY(-Math.PI / 2); c0.translate(-0.5, 0, 0);
  c1.rotateY(Math.PI / 2); c1.translate(0.5, 0, 0);
  // same lumpy, tapered, slightly skew-cut profile for side and caps (so they meet exactly)
  for (const g of [side, c0, c1]) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const X = p.getX(i), Y = p.getY(i), Z = p.getZ(i), a = Math.atan2(Z, Y);
      const k = mix(1, taper, X + 0.5) * (1 + 0.035 * Math.sin(a * 3 + X * 5) + 0.02 * Math.sin(a * 7));
      p.setXYZ(i, X + (Math.abs(X) > 0.49 ? 0.004 * Y : 0), Y * k, Z * k);
    }
  }
  const cap = mergeGeometries([c0, c1]);
  return { side, cap };
}
/**
 * list: [{ p:[x,y,z], yaw, pitch, roll, len, r, tile:0..3, tint }] — log axis = local X.
 * returns { group, sideMesh, capMesh }
 */
function makeLogs(list, { radial = 18, paint = null, moss = 0, key = 'l' } = {}) {
  const { side, cap } = logGeos(radial);
  const B = barkTex(), RG = ringTex();
  const barkM = patchMat(std({ map: B.map, normalMap: B.nor, normalScale: new THREE.Vector2(1.3, 1.3), roughness: 0.95 }), { inst: true, moss, key: key + 's' });
  const capM = patchMat(std({ map: RG.map, normalMap: RG.nor, roughness: 0.88 }), { inst: true, paint, key: key + 'c' });
  const n = list.length, uvS = new Float32Array(n * 4), uvC = new Float32Array(n * 4);
  const ms = new THREE.InstancedMesh(side, barkM, n), mc = new THREE.InstancedMesh(cap, capM, n);
  const q = new THREE.Quaternion(), e = new THREE.Euler(), m4 = new THREE.Matrix4(), col = new THREE.Color(), R = rng(n * 13 + 5);
  list.forEach((L, i) => {
    e.set(L.roll ?? R() * TAU, L.yaw || 0, L.pitch || 0, 'YZX'); q.setFromEuler(e);
    m4.compose(V3(...L.p), q, V3(L.len, L.r, L.r * (0.94 + R() * 0.1)));
    ms.setMatrixAt(i, m4); mc.setMatrixAt(i, m4);
    const k = L.tint ?? (0.82 + R() * 0.3);
    col.setRGB(k, k * (0.97 + R() * 0.05), k * (0.93 + R() * 0.07)); ms.setColorAt(i, col);
    const kc = 0.74 + R() * 0.3; col.setRGB(kc, kc, kc * (0.96 + R() * 0.06)); mc.setColorAt(i, col);
    uvS.set([Math.max(1, Math.round(TAU * L.r / 1.0)), L.len / 1.4, R(), R()], i * 4);
    const t = L.tile ?? Math.floor(R() * 4); uvC.set([0.5, 0.5, (t % 2) * 0.5, Math.floor(t / 2) * 0.5], i * 4);
  });
  side.setAttribute('aUV', new THREE.InstancedBufferAttribute(uvS, 4));
  cap.setAttribute('aUV', new THREE.InstancedBufferAttribute(uvC, 4));
  [ms, mc].forEach((m) => { m.castShadow = m.receiveShadow = true; m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); });
  const group = new THREE.Group(); group.add(ms, mc);
  return { group, ms, mc };
}

// ---------------------------------------------------------------- cards (grass, flowers, ferns, berries)
function cardGeo(planes = 2, rows = 3, lean = 0.12) {
  const gs = [];
  for (let k = 0; k < planes; k++) {
    const g = new THREE.PlaneGeometry(1, 1, 1, rows); g.translate(0, 0.5, 0);
    const p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) { const y = p.getY(i); p.setZ(i, p.getZ(i) + lean * y * y); n.setXYZ(i, 0, 0.92, 0.38); }
    g.rotateY(k * Math.PI / planes + 0.4);
    gs.push(g);
  }
  return mergeGeometries(gs);
}
function fernGeo(R, fronds = 8) {
  const gs = [];
  for (let f = 0; f < fronds; f++) {
    const seg = 7, g = new THREE.PlaneGeometry(0.36, 1, 2, seg), p = g.attributes.position, nn = g.attributes.normal;
    const L = 0.75 + R() * 0.45, rise = 0.85 + R() * 0.35, droop = 0.6 + R() * 0.4, tw = (R() - 0.5) * 0.6;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), t = p.getY(i) + 0.5;
      const z = t * L, y = (t * rise - t * t * droop) * L * 0.9;
      const cx = x * (1 - t * 0.2);
      p.setXYZ(i, cx * Math.cos(tw * t), y + cx * Math.sin(tw * t) * 0.6, z);
      nn.setXYZ(i, 0, 0.9, 0.3);
    }
    g.rotateY(f / fronds * TAU + R() * 0.5);
    gs.push(g);
  }
  return mergeGeometries(gs);
}
/** items: [{x,y,z, s:[sx,sy,sz] | number, ry, rx, rz, c:[r,g,b]}] */
function instanced(geo, m, items, { cast = false, recv = true } = {}) {
  const im = new THREE.InstancedMesh(geo, m, items.length), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), col = new THREE.Color();
  items.forEach((it, i) => {
    e.set(it.rx || 0, it.ry || 0, it.rz || 0, 'YXZ'); q.setFromEuler(e);
    m4.compose(V3(it.x, it.y, it.z), q, typeof it.s === 'number' ? V3(it.s, it.s, it.s) : V3(...it.s));
    im.setMatrixAt(i, m4); if (it.c) im.setColorAt(i, col.setRGB(...it.c));
  });
  im.castShadow = cast; im.receiveShadow = recv; im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere();
  return im;
}
const grassTint = (R) => { const k = 0.62 + R() * 0.45, y = R() * 0.25; return [k * (1 + y * 0.6), k * (1 + y * 0.15), k * (0.8 - y * 0.3)]; };
const cardMat = (map, amp, key, extra = {}) => addWind(std({ map, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.92, ...extra }), amp, key);

/** Scatter points over a rectangle with a density function → items for instanced(). */
function scatter(R, n, { x0, x1, z0, z1 }, dens, make) {
  const out = [];
  for (let i = 0, tries = 0; out.length < n && tries < n * 20; tries++) {
    const x = mix(x0, x1, R()), z = mix(z0, z1, R());
    if (R() < dens(x, z)) out.push(make(x, z, R));
  }
  return out;
}

// ---------------------------------------------------------------- ground decal (follows terrain)
function decal({ x, z, w, d, seg = 40, terrain, lift = 0.025, map, nor, rough = 0.95, normalScale = 1, order = 0 }) {
  const g = new THREE.PlaneGeometry(w, d, seg, seg); g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const wx = p.getX(i) + x, wz = p.getZ(i) + z; p.setXYZ(i, wx, terrain(wx, wz) + lift, wz); }
  g.computeVertexNormals();
  const m = std({ map, normalMap: nor, normalScale: new THREE.Vector2(normalScale, normalScale), roughness: rough, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 - order, polygonOffsetUnits: -2 - order });
  const o = mesh(g, m, false, true); o.renderOrder = 1 + order; return o;
}
/** Decal texture whose pixel function works in world xz. fn(wx, wz, o) */
function decalTex(res, { x, z, w, d }, fn, nk = 5) {
  return genTex(res, res, (u, v, o) => fn(x + (u - 0.5) * w, z + (0.5 - v) * d, o), { nk });
}

// ---------------------------------------------------------------- models
async function model(ctx, name, child) {
  const root = await ctx.loadModel(name);
  if (!child) return root;
  const c = root.getObjectByName(child); if (!c) return root;
  c.position.set(0, 0, 0); c.parent && c.parent.remove(c); const g = new THREE.Group(); g.add(c); return g;
}
/** Place an object on the terrain: rotate/scale, then set y so its bottom sinks `sink` metres into the ground. */
function plant(obj, x, z, terrain, { s = 1, ry = 0, rx = 0, rz = 0, sink = 0.05, y = null } = {}) {
  obj.scale.setScalar(s); obj.rotation.set(rx, ry, rz); obj.position.set(x, 0, z); obj.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(obj);
  obj.position.y = (y ?? terrain(x, z)) - b.min.y - sink; return obj;
}
// start all model downloads at once (they finish while textures are generated)
function preload(ctx, names) { return Promise.all(names.map((n) => ctx.loadModel(n))); }
function tris(o) {
  let t = 0, calls = 0;
  o.traverse((m) => { if (m.isMesh && m.geometry) { const g = m.geometry, c = g.index ? g.index.count : g.attributes.position.count; t += (c / 3) * (m.isInstancedMesh ? m.count : 1) * (Array.isArray(m.material) ? 1 : 1); calls += Array.isArray(m.material) ? m.material.length : 1; } });
  return { t: Math.round(t), calls };
}
function devStats(key, group) {
  if (typeof location === 'undefined' || !location.search.includes('wildstats')) return;
  const s = tris(group), d = document.createElement('div');
  d.style.cssText = 'position:fixed;left:8px;top:22px;font:12px monospace;color:#ff0;text-shadow:0 1px 2px #000';
  d.textContent = `${key}: place tris ${s.t} · meshes ${s.calls}`; document.body.appendChild(d);
}

// ================================================================ SAWMILL — forester's timber yard, noon
async function sawmill(ctx) {
  const group = new THREE.Group(), R = rng(2024), hi = ctx.high;
  const ready = preload(ctx, ['handsaw_wood', 'wooden_crate_01', 'wine_barrel_01', 'rock_moss_set_02', 'shrub_02', 'dry_branches_medium_01']);
  const terrain = (x, z) => {
    const back = sstep(-21.8, -29, z) * 1.8;
    const yard = Math.hypot((x - 6.5) / 10, (z + 12) / 9);
    return back + sstep(0.8, 1.4, yard) * 0.25 * fbm(x * 0.15, z * 0.15, 3);
  };

  // --- yard ground: packed soil, sawdust, chips, bark scraps, faded edges
  const yardArea = { x: 6.5, z: -12.5, w: 24, d: 22 };
  const dust = [[2.8, -5.9, 1.5], [2.0, -11.4, 1.3], [5.5, -8.8, 2.2], [9.9, -13.4, 1.3]];
  const yt = decalTex(hi ? 1024 : 512, yardArea, (wx, wz, o) => {
    const e = Math.hypot((wx - 6.5) / 10.5, (wz + 12.3) / 9.2) + fbm(wx * 0.35, wz * 0.35, 3) * 0.35;
    const lo = fbm(wx * 0.45, wz * 0.45, 3), n1 = fbm(wx * 1.6, wz * 1.6, 3), f1 = n2(wx * 14, wz * 14), f2 = n2(wx * 47, wz * 47);
    let r = 88 + lo * 22 + n1 * 12, g = 74 + lo * 18 + n1 * 9, b = 58 + lo * 12 + n1 * 6;
    let h = 0.5 + n1 * 0.2 + f1 * 0.05 + f2 * 0.03;
    // needle litter: warm, fine-grained
    const nd = sstep(-0.2, 0.6, f2 + n1 * 0.6); r = mix(r, 118, nd * 0.35); g = mix(g, 84, nd * 0.35); b = mix(b, 52, nd * 0.35);
    // damp, darker hollows
    const dmp = sstep(0.15, 0.45, lo); r *= 1 - dmp * 0.22; g *= 1 - dmp * 0.2; b *= 1 - dmp * 0.18;
    // ruts of the timber truck along the pile
    for (const rz of [-7.35, -5.6]) { const rd = Math.abs(wz - rz - Math.sin(wx * 0.3) * 0.15); if (rd < 0.3 && wx > 4.5) { const k = sstep(0.3, 0.08, rd) * sstep(4.5, 6.5, wx); r *= 1 - k * 0.2; g *= 1 - k * 0.2; b *= 1 - k * 0.18; h -= k * 0.2; } }
    // sawdust: soft pale patches
    let sd = 0; for (const [sx, sz, sr] of dust) sd = Math.max(sd, 1 - Math.hypot(wx - sx, (wz - sz) * 1.2) / sr);
    sd = clamp(sd * 1.3 + n1 * 0.35 + f1 * 0.1 - 0.05);
    if (sd > 0) { const k = sstep(0, 0.6, sd) * 0.92; r = mix(r, 196 + f2 * 10, k); g = mix(g, 164 + f2 * 9, k); b = mix(b, 114 + f2 * 7, k); h = mix(h, 0.52 + f2 * 0.03, k); }
    // sparse bark scraps
    const bk = n2(wx * 9 + 40, wz * 9); if (bk > 0.66) { const k = sstep(0.66, 0.72, bk); r = mix(r, 64, k); g = mix(g, 48, k); b = mix(b, 36, k); h += k * 0.12; }
    const a = 1 - sstep(0.7, 1.0, e);
    o[0] = r; o[1] = g; o[2] = b; o[3] = h; o[4] = a * 255;
  });
  group.add(decal({ ...yardArea, seg: 48, terrain, map: yt.map, nor: yt.nor, normalScale: 1.2 }));

  // --- logs
  const logs = [];
  // main pile: long spruce logs, ends facing the camera, on two skids
  const pileX = 5.5, pileZ = -9.3, pileLen = 5.6;
  logs.push({ p: [pileX, 0.09, pileZ - 0.9], yaw: 0.04, len: 4.2, r: 0.1, tile: 1 }, { p: [pileX, 0.09, pileZ - 4.6], yaw: -0.03, len: 4.2, r: 0.1, tile: 2 });
  const rows = [8, 7, 7, 6, 4, 2], Rn = 0.2; let frontEnds = [];
  rows.forEach((n, i) => {
    for (let j = 0; j < n; j++) {
      const r = Rn * (0.76 + R() * 0.32);
      const x = pileX + (j - (n - 1) / 2) * Rn * 2.02 + (R() - 0.5) * 0.05 + (i % 2 ? 0.03 : -0.02);
      const y = 0.18 + Rn + i * Rn * 1.74 - (Rn - r) * 0.8;
      const len = pileLen + (R() - 0.5) * 0.8, zf = pileZ + (R() - 0.5) * 0.36 + (R() < 0.12 ? 0.35 : 0);
      const flip = R() < 0.5; // thick end towards camera or not
      logs.push({ p: [x, y, zf - len / 2], yaw: flip ? -Math.PI / 2 : Math.PI / 2, len, r: flip ? r : r / 0.88, tile: Math.floor(R() * 4) });
      frontEnds.push([x, y, zf, r]);
    }
  });
  // metre billets ("metrówka") stacked between stakes
  const stX0 = 8.6, stX1 = 11.5, stZ = -14.0;
  for (let row = 0, y = 0.07; row < 8 && y < 1.05; row++) {
    let x = stX0 + 0.04, maxr = 0;
    while (x < stX1 - 0.1) {
      const r = 0.055 + R() * 0.06; x += r;
      logs.push({ p: [x, y + r, stZ - 0.5 + (R() - 0.5) * 0.08], yaw: R() < 0.5 ? Math.PI / 2 : -Math.PI / 2, len: 1.0 + (R() - 0.5) * 0.05, r, tile: Math.floor(R() * 4) });
      x += r + 0.005; maxr = Math.max(maxr, r);
    }
    y += maxr * 1.75;
  }
  // sawhorse log, cut rounds, loose firewood heap by the chopping block
  const shX = 2.7, shZ = -6.0, shYaw = 0.25;
  logs.push({ p: [shX - 0.1, 0.86, shZ], yaw: shYaw, len: 1.25, r: 0.14, tile: 0, roll: 0.3 });
  [[3.7, -6.9, 0.17], [1.6, -5.5, 0.14], [3.25, -7.6, 0.16]].forEach(([x, z, r], i) => logs.push({ p: [x, r * 0.55 * 0 + 0.17, z], yaw: R() * TAU, pitch: Math.PI / 2, len: 0.34, r, tile: i }));
  for (let i = 0; i < 26; i++) {
    const a = R() * TAU, d = 0.5 + Math.pow(R(), 0.7) * 0.9, r = 0.04 + R() * 0.04;
    const hgt = Math.max(0, 0.32 - d * 0.22) * R();
    logs.push({ p: [2.6 + Math.cos(a) * d * 0.9 - 0.8, r + hgt, -11.4 + Math.sin(a) * d * 0.7 + 0.5], yaw: R() * TAU, pitch: (R() - 0.5) * 0.4, len: 0.36 + R() * 0.06, r });
  }
  logs.push({ p: [1.95, 0.25, -10.95], yaw: 0.4, pitch: Math.PI / 2, len: 0.54, r: 0.29, tile: 0 });
  // a couple of spare logs dropped on the ground by the road
  logs.push({ p: [8.5, 0.19, -6.9], yaw: 0.08, len: 4.2, r: 0.19 }, { p: [9.0, 0.16, -7.6], yaw: -0.05, len: 3.4, r: 0.16 });
  const paint = { line: [pileX - 0.9, 0.2, 0.6, -0.8], color: '#d23b1f', z: pileZ - 0.25 };
  const L = makeLogs(logs, { paint, key: 'saw' });
  group.add(L.group);

  // --- tags on log ends: yellow plastic plates + one paper tag with barcode
  {
    const tg = [], m4 = new THREE.Matrix4();
    frontEnds.sort((a, b) => a[1] - b[1]);
    const pick = [1, 4, 6, 9, 12, 15, 17, 20];
    pick.forEach((pi, k) => {
      const f = frontEnds[pi % frontEnds.length]; if (!f) return;
      const g = new THREE.PlaneGeometry(0.075, 0.055); const uv = g.attributes.uv; for (let i = 0; i < 4; i++) uv.setX(i, 0.5 + uv.getX(i) * 0.5);
      g.applyMatrix4(M4(f[0] + (R() - 0.5) * f[3] * 0.8, f[1] + (R() - 0.5) * f[3] * 0.8, f[2] + 0.012 + 0.02 * 0, 0, 0, (R() - 0.5) * 0.4));
      tg.push(g);
    });
    // paper tag (A6-ish) on the front of the lowest-middle log, slightly curled
    const f = frontEnds[3]; const pg = new THREE.PlaneGeometry(0.15, 0.15, 3, 1), uv = pg.attributes.uv, pp = pg.attributes.position;
    for (let i = 0; i < uv.count; i++) { uv.setX(i, uv.getX(i) * 0.5); pp.setZ(i, Math.pow(pp.getX(i) / 0.075, 2) * 0.01); }
    pg.applyMatrix4(M4(f[0] + 0.02, f[1] + 0.01, f[2] + 0.02, 0.05, 0, 0.06)); tg.push(pg);
    const tm = std({ map: tagTex(), roughness: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 });
    group.add(mesh(mergeGeometries(tg), tm, false, true));
    m4.identity();
  }

  // --- shed (forester's hut): board walls, gable roof with tar paper, door ajar, small window
  const bag = new Bag();
  const S = { x: 3.5, z: -19.7, yaw: 0.14, W: 4.6, D: 3.2, H: 2.35, rise: 1.15, t: 0.05 };
  const SM = new THREE.Matrix4().compose(V3(S.x, terrain(S.x, S.z) - 0.02, S.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, S.yaw, 0)), V3(1, 1, 1));
  const at = (g, m) => { if (m) g.applyMatrix4(m); g.applyMatrix4(SM); return g; };
  const uvScale = (g, su, sv, ou = 0, ov = 0) => { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / su + ou, uv.getY(i) / sv + ov); return g; };
  {
    const { W, D, H, rise, t } = S, x0 = -W / 2;
    // front wall with door + window holes
    const fs = new THREE.Shape([V3(0, 0), V3(W, 0), V3(W, H), V3(0, H)].map((v) => new THREE.Vector2(v.x, v.y)));
    const door = { x: 1.05, w: 0.86, h: 1.92 }, win = { x: 2.85, y: 1.12, w: 0.62, h: 0.56 };
    fs.holes.push(new THREE.Path([new THREE.Vector2(door.x, 0), new THREE.Vector2(door.x + door.w, 0), new THREE.Vector2(door.x + door.w, door.h), new THREE.Vector2(door.x, door.h)].reverse()));
    fs.holes.push(new THREE.Path([new THREE.Vector2(win.x, win.y), new THREE.Vector2(win.x + win.w, win.y), new THREE.Vector2(win.x + win.w, win.y + win.h), new THREE.Vector2(win.x, win.y + win.h)].reverse()));
    const front = new THREE.ExtrudeGeometry(fs, { depth: t, bevelEnabled: false });
    bag.add('plank', at(uvScale(front, 1.6, 2.4), M4(x0, 0, D / 2 - t)));
    const back = new THREE.ExtrudeGeometry(new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(W, 0), new THREE.Vector2(W, H), new THREE.Vector2(0, H)]), { depth: t, bevelEnabled: false });
    bag.add('plank', at(uvScale(back, 1.6, 2.4, 0.3), M4(x0, 0, -D / 2)));
    // gable side walls (pentagon)
    const gs = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(D, 0), new THREE.Vector2(D, H), new THREE.Vector2(D / 2, H + rise), new THREE.Vector2(0, H)]);
    for (const s of [-1, 1]) {
      const g = new THREE.ExtrudeGeometry(gs, { depth: t, bevelEnabled: false }); uvScale(g, 1.6, 2.4, s > 0 ? 0.5 : 0.2);
      bag.add('plank', at(g, M4(s * (W / 2 - (s > 0 ? t : 0)), 0, D / 2, 0, Math.PI / 2, 0)));
    }
    // corner posts, sill, eave plates, window frame, door frame
    const wd = (w, h, d, m, gx = false) => bag.add('wood', at(boxGeo(w, h, d, { su: 0.25, sv: 1.2, grainX: gx, ou: R(), ov: R() }), m));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) wd(0.1, H, 0.1, M4(sx * (W / 2 - 0.02), H / 2, sz * (D / 2 - 0.02)));
    wd(W + 0.1, 0.14, 0.12, M4(0, 0.05, D / 2 - 0.02), true); wd(W + 0.1, 0.14, 0.12, M4(0, 0.05, -D / 2 + 0.02), true);
    wd(W + 0.1, 0.1, 0.1, M4(0, H - 0.03, D / 2), true);
    const fz = D / 2 + 0.015;
    wd(win.w + 0.14, 0.07, 0.07, M4(x0 + win.x + win.w / 2, win.y - 0.03, fz + 0.01), true);
    wd(win.w + 0.12, 0.06, 0.06, M4(x0 + win.x + win.w / 2, win.y + win.h + 0.03, fz), true);
    wd(0.06, win.h + 0.1, 0.06, M4(x0 + win.x - 0.03, win.y + win.h / 2, fz));
    wd(0.06, win.h + 0.1, 0.06, M4(x0 + win.x + win.w + 0.03, win.y + win.h / 2, fz));
    wd(0.035, win.h, 0.03, M4(x0 + win.x + win.w / 2, win.y + win.h / 2, D / 2 - 0.02));
    wd(win.w, 0.035, 0.03, M4(x0 + win.x + win.w / 2, win.y + win.h / 2, D / 2 - 0.02), true);
    wd(0.07, door.h + 0.05, 0.07, M4(x0 + door.x - 0.035, door.h / 2, fz)); wd(0.07, door.h + 0.05, 0.07, M4(x0 + door.x + door.w + 0.035, door.h / 2, fz));
    wd(door.w + 0.2, 0.08, 0.07, M4(x0 + door.x + door.w / 2, door.h + 0.04, fz), true);
    // door (boards + Z brace), ajar ~35°, hinged on its left
    const hinge = new THREE.Matrix4().compose(V3(x0 + door.x + 0.01, 0.03, D / 2 + 0.03), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -0.62, 0)), V3(1, 1, 1));
    const dm = (m) => new THREE.Matrix4().multiplyMatrices(hinge, m);
    bag.add('plank', at(boxGeo(door.w - 0.03, door.h - 0.05, 0.035, { su: 1.6, sv: 2.4, ou: 0.37 }), dm(M4(door.w / 2, door.h / 2, 0))));
    wd(door.w - 0.1, 0.11, 0.03, dm(M4(door.w / 2, 0.35, 0.03)), true); wd(door.w - 0.1, 0.11, 0.03, dm(M4(door.w / 2, door.h - 0.35, 0.03)), true);
    wd(door.w * 1.35, 0.1, 0.028, dm(M4(door.w / 2, door.h / 2, 0.03, 0, 0, Math.atan2(door.h - 0.7, door.w - 0.1))), true);
    // roof: two slabs with overhang, fascia boards, ridge
    const pitch = Math.atan2(rise, D / 2), ov = 0.42, slope = (D / 2 + ov) / Math.cos(pitch), RL = W + 0.7;
    for (const s of [-1, 1]) {
      const cz = s * (D / 2 + ov) / 2, cy = H + rise - Math.tan(pitch) * (D / 2 + ov) / 2 + 0.06;
      const rm = M4(0, cy, cz, s * pitch, 0, 0);
      bag.add('roof', at(boxGeo(RL, 0.045, slope, { su: 2, sv: 2, ou: s * 0.3 }), rm));
      bag.add('plank', at(boxGeo(RL, 0.02, slope, { su: 1.6, sv: 2.4 }), new THREE.Matrix4().multiplyMatrices(rm, M4(0, -0.035, 0))));
      for (const sx of [-1, 1]) wd(0.035, 0.16, slope + 0.02, new THREE.Matrix4().multiplyMatrices(rm, M4(sx * RL / 2, -0.04, 0)));
      wd(RL, 0.15, 0.035, new THREE.Matrix4().multiplyMatrices(rm, M4(0, -0.04, s * slope / 2)), true);
    }
    bag.add('roof', at(boxGeo(RL + 0.02, 0.05, 0.3, { su: 2, sv: 2 }), M4(0, H + rise + 0.075, 0)));
    // stovepipe
    bag.add('metal', at(new THREE.CylinderGeometry(0.07, 0.07, 1.1, 12), M4(W / 2 - 0.9, H + rise * 0.45 + 0.45, -D / 4)));
    bag.add('metal', at(new THREE.CylinderGeometry(0.13, 0.11, 0.06, 12), M4(W / 2 - 0.9, H + rise * 0.45 + 1.03, -D / 4)));
    // dark interior + glass + concrete footing blocks
    const inner = new THREE.BoxGeometry(W - 0.12, H - 0.05, D - 0.12);
    bag.add('inner', at(inner, M4(0, (H - 0.05) / 2, 0)));
    bag.add('glass', at(new THREE.PlaneGeometry(win.w, win.h), M4(x0 + win.x + win.w / 2, win.y + win.h / 2, D / 2 - 0.03)));
    for (const sx of [-1, 0, 1]) for (const sz of [-1, 1]) bag.add('stone', at(boxGeo(0.28, 0.2, 0.22, { su: 0.5 }), M4(sx * (W / 2 - 0.1), -0.04, sz * (D / 2 - 0.05), 0, R() * 0.2, 0)));
  }
  // leaning ladder against the front wall (left of the door)
  {
    const lad = new THREE.Matrix4().compose(V3(-1.55, 0, S.D / 2 + 0.78), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, 0.05, 0)), V3(1, 1, 1));
    const lm = (m) => new THREE.Matrix4().multiplyMatrices(lad, m);
    for (const sx of [-0.21, 0.21]) bag.add('wood', at(boxGeo(0.055, 2.75, 0.07, { su: 0.25, sv: 1.2, ou: R() }), lm(M4(sx, 1.37, 0))));
    for (let i = 0; i < 8; i++) bag.add('wood', at(new THREE.CylinderGeometry(0.018, 0.018, 0.46, 6), lm(M4(0, 0.25 + i * 0.32, 0, 0, 0, Math.PI / 2))));
  }
  const W = woodTex(), P = plankTex(), RF = roofTex();
  const mats = {
    plank: patchMat(std({ map: P.map, normalMap: P.nor, roughness: 0.92 }), { moss: 0.25, key: 'plank' }),
    wood: std({ map: W.map, normalMap: W.nor, roughness: 0.9, color: 0xd8d0c4 }),
    roof: patchMat(std({ map: RF.map, normalMap: RF.nor, roughness: 0.82 }), { moss: 0.0, key: 'roof' }),
    metal: std({ color: 0x2c2a28, roughness: 0.55, metalness: 0.7 }),
    inner: std({ color: 0x0e0b09, roughness: 1, side: THREE.BackSide }),
    glass: std({ color: 0x15191b, roughness: 0.06, metalness: 0.1, envMapIntensity: 1.6 }),
    stone: std({ color: 0x8a8780, roughness: 0.95, normalMap: RF.nor }),
  };

  await ready; // --- sawhorse (X-legs) with the handsaw in the kerf
  {
    const sh = new THREE.Matrix4().compose(V3(shX, 0, shZ), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, shYaw, 0)), V3(1, 1, 1));
    const sm = (m) => new THREE.Matrix4().multiplyMatrices(sh, m);
    for (const sx of [-0.42, 0.42]) for (const s of [-1, 1]) bag.add('wood', boxGeo(0.07, 1.1, 0.07, { su: 0.25, sv: 1.2, ou: R() }), sm(M4(sx + s * 0.04, 0.5, 0, s * 0.5, 0, 0)));
    bag.add('wood', boxGeo(0.95, 0.07, 0.06, { su: 0.25, sv: 1.2, grainX: true }), sm(M4(0, 0.36, 0)));
    bag.add('wood', boxGeo(0.7, 0.06, 0.04, { su: 0.25, sv: 1.2, grainX: true }), sm(M4(0, 0.2, 0.09, 0, 0, 0.5)));
    // kerf: dark slit half through the log
    bag.add('inner', new THREE.BoxGeometry(0.006, 0.16, 0.25), sm(M4(0.18, 0.92, 0)));
    const saw = await ctx.loadModel('handsaw_wood');
    saw.applyMatrix4(sm(M4(0.18, 1.1, 0.26, 0.62, Math.PI, 0, 1, 'YXZ')));
    group.add(saw);
  }
  // chopping block (thick round) with an axe
  {
    const top = 0.52;
    const ax = new THREE.Matrix4().compose(V3(1.95, top - 0.02, -10.95), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35, 0.7, -0.75, 'YXZ')), V3(1, 1, 1));
    const am = (m) => new THREE.Matrix4().multiplyMatrices(ax, m);
    bag.add('wood', new THREE.CylinderGeometry(0.017, 0.021, 0.74, 8), am(M4(0, 0.37, 0)));
    const hs = new THREE.Shape([new THREE.Vector2(-0.03, -0.02), new THREE.Vector2(0.03, -0.02), new THREE.Vector2(0.035, 0.02), new THREE.Vector2(0.12, 0.06), new THREE.Vector2(0.13, -0.07), new THREE.Vector2(0.05, -0.05), new THREE.Vector2(0.03, -0.035), new THREE.Vector2(-0.04, -0.03)]);
    const head = new THREE.ExtrudeGeometry(hs, { depth: 0.022, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.003, bevelSegments: 1 });
    bag.add('metal', head, am(M4(-0.0, 0.03, -0.011, 0, 0, 0)));
  }

  // --- props: crates, rain barrel, rocks, shrubs, slash
  const sp = (lx, lz) => V3(lx, 0, lz).applyMatrix4(SM);
  const p1 = sp(S.W / 2 - 0.35, S.D / 2 + 0.45), p2 = sp(-S.W / 2 - 0.25, S.D / 2 + 0.35);
  const c1 = await ctx.loadModel('wooden_crate_01'); plant(c1, p1.x, p1.z, terrain, { ry: S.yaw - 0.15, sink: 0.02 }); group.add(c1);
  const c2 = await ctx.loadModel('wooden_crate_01'); plant(c2, p1.x + 0.05, p1.z + 0.03, terrain, { ry: S.yaw + 0.2, sink: -0.31 }); group.add(c2);
  const barrel = await ctx.loadModel('wine_barrel_01'); plant(barrel, p2.x, p2.z, terrain, { s: 0.95, ry: 0.4, sink: 0.04 }); group.add(barrel);
  const rk1 = await model(ctx, 'rock_moss_set_02', 'rock_moss_set_02_rock10'); plant(rk1, 14.2, -7.8, terrain, { s: 1.1, ry: 0.6, sink: 0.12 }); group.add(rk1);
  const rk2 = await model(ctx, 'rock_moss_set_02', 'rock_moss_set_02_rock08'); plant(rk2, 0.4, -15.2, terrain, { s: 1.2, ry: 2, sink: 0.1 }); group.add(rk2);
  const sh1 = await model(ctx, 'shrub_02', 'shrub_02_a'); plant(sh1, 14.6, -13.2, terrain, { s: 1.3, ry: 0.5, sink: 0.05 }); group.add(sh1);
  const sh2 = await model(ctx, 'shrub_02', 'shrub_02_c'); plant(sh2, -1.2, -12.5, terrain, { s: 1.1, ry: 2.2, sink: 0.05 }); group.add(sh2);
  const br1 = await model(ctx, 'dry_branches_medium_01', 'dry_branches_medium_01_a'); plant(br1, 13.6, -17.2, terrain, { s: 2.4, ry: 0.9, sink: 0.05 }); group.add(br1);
  const br2 = await model(ctx, 'dry_branches_medium_01', 'dry_branches_medium_01_b'); plant(br2, 8.4, -17.0, terrain, { s: 2.0, ry: 2.6, sink: 0.04 }); group.add(br2);

  // stakes for the metre stack
  for (const sx of [stX0, stX1]) for (const sz of [stZ - 0.08, stZ - 0.92]) bag.add('wood', poleGeo(V3(sx, -0.1, sz), V3(sx + (R() - 0.5) * 0.06, 1.35 + R() * 0.15, sz), 0.045, 0.035, 7, 0.25, 1.2));
  bag.build(group, mats, { glass: true, inner: true });

  // --- chips and sawdust flakes
  {
    const items = [];
    const srcs = [[2.7, -6.0, 0.9, 170], [1.9, -10.9, 0.9, 200], [5.2, -8.7, 1.6, 70]];
    for (const [sx, sz, sr, n] of srcs) for (let i = 0; i < (hi ? n : n / 2); i++) {
      const a = R() * TAU, d = Math.pow(R(), 0.6) * sr, x = sx + Math.cos(a) * d, z = sz + Math.sin(a) * d;
      const k = 0.75 + R() * 0.35, bark = R() < 0.18;
      items.push({ x, y: terrain(x, z) + 0.006, z, s: [0.02 + R() * 0.05, 0.005 + R() * 0.006, 0.012 + R() * 0.035], ry: R() * TAU, rx: (R() - 0.5) * 0.5, rz: (R() - 0.5) * 0.5, c: bark ? [0.32, 0.24, 0.18] : [k, k * 0.86, k * 0.64] });
    }
    group.add(instanced(new THREE.BoxGeometry(1, 1, 1), std({ color: 0xf0dcb8, roughness: 0.9 }), items, { cast: false }));
  }

  // --- grass tufts and ferns at the yard's edge and around bases
  {
    const yardE = (x, z) => Math.hypot((x - 6.5) / 10.5, (z + 12.3) / 9.2) + fbm(x * 0.35, z * 0.35, 3) * 0.35;
    const g1 = scatter(R, hi ? 3000 : 1400, { x0: -3, x1: 17, z0: -24, z1: 8 }, (x, z) => {
      const e = yardE(x, z); let d = sstep(0.62, 0.95, e);
      if (Math.abs(x - S.x) < 2.6 && Math.abs(z - S.z) < 1.9) d = 0; // inside shed
      if (Math.abs(x - S.x) < 3.0 && Math.abs(z - S.z - 1.75) < 0.35) d = 0.9;
      if (x < 3.5 && z > -2.5) d = 0;
      if (z > -1.5) d *= 0.45;
      return d;
    }, (x, z, R) => { const s = 0.13 + R() * 0.2 + sstep(0.9, 1.2, yardE(x, z)) * 0.12; return { x, y: terrain(x, z) - 0.02, z, s: [s * 1.5, s * (0.8 + R() * 0.6), s * 1.5], ry: R() * TAU, c: grassTint(R) }; });
    group.add(instanced(cardGeo(2, 2, 0.1), cardMat(grassTex('short'), 0.05, 'short'), g1));
    const fr = scatter(R, hi ? 30 : 16, { x0: -3, x1: 17, z0: -25, z1: -6 }, (x, z) => sstep(0.95, 1.15, yardE(x, z)) * (x < 3 && z > -2.5 ? 0 : 1), (x, z, R) => ({ x, y: terrain(x, z), z, s: 0.55 + R() * 0.45, ry: R() * TAU, c: [0.85 + R() * 0.3, 0.9 + R() * 0.2, 0.8] }));
    group.add(instanced(fernGeo(rng(9)), cardMat(fernTex(), 0.04, 'fern'), fr));
  }

  devStats('sawmill', group);
  return {
    group,
    update: (t) => { WIND.value = t; },
    lights: [],
    terrain,
    clear: [{ x: 6.5, z: -13, r: 11.5 }, { x: 3.5, z: -20, r: 5.5 }, ...MOBILE_CLEAR],
    trees: [
      { x: 2.6, z: -25.8, kind: 'spruce', s: 1.15 }, { x: 8.4, z: -24.6, kind: 'spruce', s: 1.0 }, { x: 12.6, z: -21.5, kind: 'pine', s: 1.1 },
      { x: 15.6, z: -11.2, kind: 'birch', s: 0.95 }, { x: -1.8, z: -20.5, kind: 'spruce', s: 0.9 },
    ],
  };
}

// ================================================================ BEAR DEN — afternoon going golden
async function bearden(ctx) {
  const group = new THREE.Group(), R = rng(777), hi = ctx.high;
  const ready = preload(ctx, ['rock_moss_set_01', 'rock_moss_set_02', 'shrub_02', 'dry_branches_medium_01']);
  const MX = 7.2, MZ = -14.2; // den mouth
  const hillF = (x, z) => 4.6 * Math.exp(-((x - 8.5) ** 2 / 40 + (z + 20) ** 2 / 22)) + 1.3 * Math.exp(-((x - 7.2) ** 2 / 9 + (z + 16.2) ** 2 / 3));
  const terrain = (x, z) => {
    const m = 1 - sstep(0.62, 1.0, Math.hypot((x - MX) / 1.9, (z - MZ + 1.3) / 2.4));
    const deep = 1 - sstep(0.55, 1.0, Math.hypot((x - MX) / 1.25, (z - MZ + 2.0) / 1.45));
    const h = hillF(x, z) * (1 - m) + 0.05 * m - 1.4 * deep;
    const carve = 0;
    const mud = -0.08 * Math.exp(-((x - 6.65) ** 2 / 1.6 + (z + 10.9) ** 2 / 5));
    return h + carve + mud + 0.12 * fbm(x * 0.35, z * 0.35, 3);
  };
  const DX = 1.5; // the whole den sits 1.5 m left of its build coordinates (centres it on mobile)
  group.position.x = -DX;

  // --- trampled den floor: bare soil, needles, spruce cones; fades into the forest floor
  const floorA = { x: 6.8, z: -12.2, w: 16, d: 14 };
  const ft = decalTex(hi ? 1024 : 512, floorA, (wx, wz, o) => {
    const e = Math.hypot((wx - 6.8) / 6.2, (wz + 12.0) / 5.2) + fbm(wx * 0.4, wz * 0.4, 3) * 0.45;
    const lo = fbm(wx * 0.6, wz * 0.6, 3), f1 = n2(wx * 12, wz * 12), f2 = n2(wx * 40, wz * 40), nd = n2(wx * 70 + 3, wz * 70);
    let r = 70 + lo * 18 + f1 * 8, g = 56 + lo * 14 + f1 * 6, b = 42 + lo * 10 + f1 * 4;
    const ne = sstep(-0.1, 0.5, nd + lo * 0.5); r = mix(r, 122, ne * 0.45); g = mix(g, 84, ne * 0.45); b = mix(b, 50, ne * 0.45);
    const ms = sstep(0.25, 0.55, fbm(wx * 1.2 + 7, wz * 1.2, 3) + e * 0.25); r = mix(r, 70, ms * 0.7); g = mix(g, 86, ms * 0.7); b = mix(b, 34, ms * 0.7);
    const near = Math.max(Math.exp(-((wx - MX) ** 2 + (wz - MZ) ** 2) / 2) * 0.5, 0.92 * Math.exp(-((wx - MX) ** 2 / 2.2 + (wz - MZ + 1.3) ** 2 / 1.6))); r *= 1 - near; g *= 1 - near * 1.02; b *= 1 - near * 1.04;
    o[0] = r; o[1] = g; o[2] = b; o[3] = 0.5 + lo * 0.2 + f1 * 0.06 + f2 * 0.04; o[4] = (1 - sstep(0.75, 1.05, e)) * 255;
  });
  group.add(decal({ ...floorA, seg: 56, terrain, map: ft.map, nor: ft.nor, normalScale: 1.2 }));

  // --- mud with bear tracks leading into the den
  const mudA = { x: 6.7, z: -10.9, w: 3.6, d: 6.4 };
  const prints = [];
  for (let k = 0, t = 0.04; t < 0.98; k++, t += 0.088) {
    const px = mix(6.15, 7.15, t) + Math.sin(t * 5) * 0.12, pz = mix(-8.1, -13.6, t);
    const hx = 7.15 - 6.15, hz = -13.6 + 8.1, hl = Math.hypot(hx, hz), dx = hx / hl, dz = hz / hl, side = k % 2 ? 1 : -1;
    const ox = -dz * side * 0.17, oz = dx * side * 0.17;
    prints.push({ x: px + ox, z: pz + oz, dx, dz, front: true, sp: (R() - 0.5) * 0.2 });
    prints.push({ x: px + ox + dx * 0.11, z: pz + oz + dz * 0.11, dx, dz, front: false, sp: (R() - 0.5) * 0.2 });
  }
  const mt = decalTex(hi ? 1024 : 512, mudA, (wx, wz, o) => {
    const e = Math.hypot((wx - 6.7) / 1.5, (wz + 10.9) / 3.0) + fbm(wx * 1.1, wz * 1.1, 3) * 0.5;
    const lo = fbm(wx * 2.2, wz * 2.2, 3), f = n2(wx * 30, wz * 30);
    let r = 70 + lo * 14 + f * 5, g = 55 + lo * 11 + f * 4, b = 41 + lo * 8 + f * 3, h = 0.5 + lo * 0.15 + f * 0.03;
    const pud = sstep(0.2, 0.35, -lo - e * 0.15); r = mix(r, 46, pud); g = mix(g, 40, pud); b = mix(b, 34, pud);
    for (const P of prints) {
      const lx = wx - P.x, lz = wz - P.z; if (lx * lx + lz * lz > 0.06) continue;
      const a = P.dx * lx + P.dz * lz, c = -P.dz * lx + P.dx * lz; // a: along heading, c: across
      let d = 1e9;
      if (P.front) { d = Math.hypot(a / 0.06, c / 0.075); }
      else { d = Math.hypot((a + 0.05) / 0.12, c / (0.06 + a * 0.08)); }
      let dep = 1 - sstep(0.75, 1.05, d);
      for (let i = 0; i < 5; i++) {
        const ang = (i - 2) * 0.38 + P.sp, tx = Math.cos(ang) * (P.front ? 0.095 : 0.1), tc = Math.sin(ang) * (P.front ? 0.1 : 0.085);
        const td = Math.hypot(a - tx, c - tc); dep = Math.max(dep, 1 - sstep(0.016, 0.026, td));
        const cl = Math.hypot(a - tx * (P.front ? 1.55 : 1.4), c - tc * 1.3); dep = Math.max(dep, (1 - sstep(0.006, 0.012, cl)) * 0.8);
      }
      const rim = sstep(0.95, 1.1, d) * (1 - sstep(1.1, 1.35, d)) * 0.4;
      if (dep > 0) { r = mix(r, 34, dep * 0.75); g = mix(g, 29, dep * 0.75); b = mix(b, 25, dep * 0.75); h -= dep * 0.35; }
      h += rim * 0.12;
    }
    o[0] = r; o[1] = g; o[2] = b; o[3] = h; o[4] = (1 - sstep(0.7, 1.0, e)) * 255;
  }, 7);
  group.add(decal({ ...mudA, seg: 40, terrain, lift: 0.03, map: mt.map, nor: mt.nor, rough: 0.72, normalScale: 2.2, order: 1 }));

  const bag = new Bag(), B = barkTex(), W = woodTex(), SO = soilTex(), RT = rotTex();
  // --- the dark hollow under the rocks
  {
    const g = new THREE.SphereGeometry(1, 24, 16), p = g.attributes.position, col = [];
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      p.setXYZ(i, x * (1 + 0.08 * n3(x * 2, y * 2, z * 2)), y, z * (1 + 0.1 * n3(y * 2, z * 2, x)));
      const k = 0.012 + 0.06 * sstep(0.2, 1.0, z) * sstep(-0.6, 0.4, -y);
      col.push(k * 1.2, k * 0.95, k * 0.75);
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const hm = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
    hm.position.set(MX, terrain(MX, MZ) + 0.42, MZ - 1.0); hm.scale.set(1.9, 1.3, 2.0); hm.rotation.y = 0.18; group.add(hm);
  }
  // eye glints, deep in the dark
  const eyes = new THREE.Group();
  const eyeM = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.9, 0.62, 0.26), transparent: true, opacity: 0.85, depthWrite: false });
  for (const sx of [-0.068, 0.068]) { const e = new THREE.Mesh(new THREE.SphereGeometry(0.019, 8, 6), eyeM); e.position.x = sx; eyes.add(e); }
  eyes.position.set(MX - 0.2, terrain(MX, MZ) + 0.62, MZ - 1.9); group.add(eyes);

  // --- upturned root plate of a fallen spruce
  const plateC = V3(3.75, 1.5, -13.3), plateYaw = 0.55;
  const PM = new THREE.Matrix4().compose(plateC, new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.14, plateYaw, 0.06, 'YXZ')), V3(1, 1, 1));
  {
    const g = new THREE.IcosahedronGeometry(1, hi ? 4 : 3), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), d = 1 + 0.16 * n3(x * 1.6, y * 1.6, z * 1.6) + 0.07 * n3(x * 4, y * 4, z * 4);
      const e = 1 + 0.22 * n3(x * 1.1 + 4, y * 1.1, 2) ; p.setXYZ(i, x * 2.1 * d * e, y * 1.75 * d * e + (y < -0.6 ? (y + 0.6) * 0.4 : 0), z * (0.2 + 0.08 * n3(x * 3, y * 3, 5)) * d + (z > 0 ? 0.1 * Math.max(0, 1 - Math.hypot(x, y) * 1.4) : 0));
    }
    g.computeVertexNormals();
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) * 0.45, p.getY(i) * 0.45);
    bag.add('soil', g, PM.clone());
    // roots: thick ones radiating out and drooping, fine ones dangling from the face
    for (let i = 0; i < 44; i++) {
      const a = R() * TAU, r0 = 0.15 + R() * 0.85, L = 0.35 + R() * 1.1, th = 0.025 + R() * 0.06;
      const st = V3(Math.cos(a) * r0 * 1.9, Math.sin(a) * r0 * 1.6, 0.16 + R() * 0.1), dir = V3(Math.cos(a), Math.sin(a), 0.35 + R() * 0.4).normalize();
      const pts = [st, st.clone().addScaledVector(dir, L * 0.4).add(V3(0, -0.06 * L, 0.05)), st.clone().addScaledVector(dir, L * 0.8).add(V3((R() - 0.5) * 0.2, -0.3 * L, 0.1)), st.clone().addScaledVector(dir, L).add(V3((R() - 0.5) * 0.2, -0.55 * L, 0.1))];
      const tg = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 10, th, 5, false);
      const tp = tg.attributes.position, n = tp.count; // taper towards the tip
      const curve = new THREE.CatmullRomCurve3(pts);
      for (let j = 0; j < n; j++) { const seg = Math.floor(j / 6) / 10, c = curve.getPoint(seg), k = 1 - seg * 0.85; tp.setXYZ(j, c.x + (tp.getX(j) - c.x) * k, c.y + (tp.getY(j) - c.y) * k, c.z + (tp.getZ(j) - c.z) * k); }
      bag.add('root', tg, PM.clone());
    }
    for (let i = 0; i < (hi ? 50 : 25); i++) {
      const x = (R() - 0.5) * 3.4, y = (R() - 0.3) * 2.6, st = V3(x, y, 0.22 + R() * 0.08), L = 0.12 + R() * 0.3;
      const pts = [st, st.clone().add(V3((R() - 0.5) * 0.12, -L * 0.45, 0.06 + R() * 0.06)), st.clone().add(V3((R() - 0.5) * 0.2, -L, 0.04 + R() * 0.1))];
      bag.add('root', new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 5, 0.004 + R() * 0.008, 3, false), PM.clone());
    }
  }
  // fallen trunk lying back-left from the plate, with broken branch stubs
  {
    const a = V3(0, -0.05, -0.25).applyMatrix4(PM), dir = V3(-0.57, 0, -0.82).normalize(), L = 12.5;
    const b = a.clone().addScaledVector(dir, L); b.y = terrain(b.x, b.z) + 0.14;
    bag.add('trunk', poleGeo(a, b, 0.36, 0.13, 18, 3.2, 1.6));
    for (let i = 0; i < 46; i++) {
      const t = 0.12 + R() * 0.85, c = a.clone().lerp(b, t), r = mix(0.36, 0.13, t), ang = R() * TAU;
      const nrm = V3(-dir.z * Math.cos(ang), Math.sin(ang), dir.x * Math.cos(ang)).normalize();
      if (nrm.y < -0.4) continue;
      const len = (0.15 + R() * 0.7) * (1 - t * 0.4), s0 = c.clone().addScaledVector(nrm, r * 0.8), s1 = s0.clone().addScaledVector(nrm.clone().addScaledVector(dir, 0.35).normalize(), len);
      bag.add('stub', poleGeo(s0, s1, 0.025 + 0.02 * (1 - t), 0.006, 5, 0.3, 0.8));
    }
  }
  // claw-marked snag (dead pine) on the right
  const snag = V3(10.9, 0, -9.6);
  {
    const a = V3(snag.x, terrain(snag.x, snag.z) - 0.2, snag.z), b = V3(snag.x + 0.12, a.y + 5.6, snag.z - 0.06);
    const g = poleGeo(a, b, 0.25, 0.17, 16, 3, 1.6), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) > a.y + 5.5) p.setY(i, p.getY(i) - R() * 0.7);
    bag.add('trunk', g);
    for (let i = 0; i < 5; i++) { const s0 = V3(b.x + (R() - 0.5) * 0.2, b.y - 0.5, b.z + (R() - 0.5) * 0.2); bag.add('stub', poleGeo(s0, s0.clone().add(V3((R() - 0.5) * 0.1, 0.4 + R() * 0.5, (R() - 0.5) * 0.1)), 0.05, 0.005, 5)); }
    // claw marks: a cylindrical decal on the trunk facing the trail
    const cv = canvas(256, 256), cg = cv.getContext('2d'), RC = rng(5);
    for (const [ox, oy, k] of [[34, 30, 1], [118, 96, 0.85]]) for (let i = 0; i < 4; i++) {
      const x0 = ox + i * 24 + RC() * 5, y0 = oy, x1 = x0 + 34 + RC() * 10, y1 = oy + 120 + RC() * 14;
      cg.lineCap = 'round';
      cg.strokeStyle = `rgba(60,42,30,${0.95 * k})`; cg.lineWidth = 14; cg.beginPath(); cg.moveTo(x0, y0); cg.quadraticCurveTo(x0 + 2, (y0 + y1) / 2, x1, y1); cg.stroke();
      cg.strokeStyle = `rgba(226,196,148,${k})`; cg.lineWidth = 7.5; cg.beginPath(); cg.moveTo(x0, y0 + 3); cg.quadraticCurveTo(x0 + 2, (y0 + y1) / 2, x1, y1 - 4); cg.stroke();
      cg.strokeStyle = 'rgba(160,120,80,0.6)'; cg.lineWidth = 1.5; cg.beginPath(); cg.moveTo(x0 + 1, y0 + 8); cg.quadraticCurveTo(x0 + 3, (y0 + y1) / 2, x1 - 1, y1 - 8); cg.stroke();
    }
    const ct = canvasTex(cv, [180, 150, 110]);
    const cg2 = new THREE.CylinderGeometry(0.236, 0.24, 1.1, 16, 1, true, -1.25, 1.5);
    const claw = mesh(cg2, std({ map: ct, alphaTest: 0.35, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -2 }), false, true);
    claw.position.set(snag.x + 0.035, terrain(snag.x, snag.z) + 1.75, snag.z - 0.02); group.add(claw);
  }
  // rotten log torn open (berries around), chunks of punky wood
  const RL = { x: 2.7, z: -8.6, yaw: 0.32 };
  {
    const LM = new THREE.Matrix4().compose(V3(RL.x, terrain(RL.x, RL.z) + 0.17, RL.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, RL.yaw, 0.03)), V3(1, 1, 1));
    const shell = (r, side) => { const g = new THREE.CylinderGeometry(r * 0.92, r, 2.6, 18, 3, true, 5.66, 4.38); g.rotateZ(-Math.PI / 2); const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2, uv.getY(i) * 1.8); return g; };
    const out = shell(0.27); const p = out.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + 0.02 * n2(p.getX(i) * 3, p.getZ(i) * 9));
    bag.add('trunk', out, LM.clone());
    bag.add('rot', shell(0.205), LM.clone());
    for (const th of [3.76, 5.66]) { const g = new THREE.PlaneGeometry(2.6, 0.07, 6, 1), phi = Math.atan2(Math.cos(th), -Math.sin(th)); g.rotateX(phi); g.translate(0, -Math.sin(th) * 0.238, Math.cos(th) * 0.238); bag.add('rot', g, LM.clone()); }
    for (const sx of [-1, 1]) { const g = new THREE.RingGeometry(0.2, 0.265, 18); g.rotateY(sx * Math.PI / 2); g.translate(sx * 1.3, 0, 0); bag.add('rot', g, LM.clone()); }
    for (let i = 0; i < 16; i++) {
      const x = RL.x + (R() - 0.5) * 2.6, z = RL.z + 0.35 + R() * 0.7, s = 0.04 + R() * 0.1;
      bag.add(R() < 0.6 ? 'rot' : 'trunk', boxGeo(s * 1.6, s * 0.5, s, { su: 0.4 }), M4(x, terrain(x, z) + s * 0.2, z, (R() - 0.5) * 0.6, R() * TAU, (R() - 0.5) * 0.6));
    }
  }
  // bones by the entrance (a deer leg, ribs)
  {
    const prof = [[0, 0], [0.028, 0.004], [0.036, 0.03], [0.022, 0.065], [0.014, 0.11], [0.013, 0.27], [0.016, 0.31], [0.03, 0.34], [0.027, 0.37], [0, 0.38]].map(([r, y]) => new THREE.Vector2(r, y));
    const femur = () => new THREE.LatheGeometry(prof, 8);
    bag.add('bone', femur(), M4(6.55, terrain(6.55, -12.7) + 0.02, -12.7, Math.PI / 2, 0.8, 0, 1));
    bag.add('bone', femur(), M4(8.0, terrain(8.0, -13.0) + 0.02, -13.0, Math.PI / 2 - 0.1, 2.2, 0, 0.8));
    for (let i = 0; i < 4; i++) {
      const pts = []; for (let k = 0; k <= 6; k++) { const a = k / 6 * 2.0; pts.push(V3(Math.sin(a) * 0.2, 0.012, (1 - Math.cos(a)) * 0.2 * 0.7)); }
      const x = 7.75 + i * 0.09 + R() * 0.05, z = -12.6 + (R() - 0.5) * 0.25;
      bag.add('bone', new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 8, 0.007, 4), M4(x, terrain(x, z) + 0.005, z, 0, 2.6 + R() * 0.5, (R() - 0.5) * 0.3));
    }
  }
  const mats = {
    soil: std({ map: SO.map, normalMap: SO.nor, normalScale: new THREE.Vector2(1.6, 1.6), roughness: 1, color: 0xe0c8ae }),
    root: std({ map: B.map, normalMap: B.nor, roughness: 0.9, color: 0xc4a488 }),
    trunk: patchMat(std({ map: B.map, normalMap: B.nor, normalScale: new THREE.Vector2(1.3, 1.3), roughness: 0.95, color: 0xd0c4b8 }), { moss: 0.85, key: 'trunk' }),
    stub: std({ map: W.map, normalMap: W.nor, roughness: 0.9, color: 0x9a948c }),
    rot: std({ map: RT.map, normalMap: RT.nor, roughness: 0.95, side: THREE.DoubleSide }),
    bone: std({ color: 0xc9c0aa, roughness: 0.7 }),
  };
  bag.build(group, mats);

  await ready;
  // --- rocks forming the outcrop
  const rock = async (set, name, x, z, o) => { const m = plant(await model(ctx, set, name), x, z, terrain, o); group.add(m); return m; };
  await rock('rock_moss_set_01', 'rock_moss_set_01_rock01', 7.3, -16.2, { s: 1.85, ry: Math.PI / 2 + 0.1, sink: 0, y: terrain(MX, MZ) + 1.38 });
  await rock('rock_moss_set_01', 'rock_moss_set_01_rock02', 10.3, -14.9, { s: 1.5, ry: 0.35, sink: 0.45 });
  await rock('rock_moss_set_01', 'rock_moss_set_01_rock04', 5.1, -15.3, { s: 1.5, ry: 0.4, sink: 0.45 });
  await rock('rock_moss_set_02', 'rock_moss_set_02_rock11', 10.9, -18.4, { s: 1.6, ry: 1.1, sink: 0.35 });
  await rock('rock_moss_set_02', 'rock_moss_set_02_rock10', 9.4, -12.4, { s: 0.85, ry: 0.3, sink: 0.12 });
  await rock('rock_moss_set_02', 'rock_moss_set_02_rock09', 4.8, -11.4, { s: 0.7, ry: 2.2, sink: 0.08 });
  await rock('rock_moss_set_02', 'rock_moss_set_02_rock12', 12.4, -13.4, { s: 0.7, ry: 0.9, sink: 0.08 });
  const sh1 = plant(await model(ctx, 'shrub_02', 'shrub_02_b'), 13.4, -12.2, terrain, { s: 1.4, ry: 0.4 }); group.add(sh1);
  const sh2 = plant(await model(ctx, 'shrub_02', 'shrub_02_d'), 1.2, -14.2, terrain, { s: 1.3, ry: 2.4 }); group.add(sh2);
  const br = plant(await model(ctx, 'dry_branches_medium_01', 'dry_branches_medium_01_a'), 10.3, -11.4, terrain, { s: 2.2, ry: 0.3 }); group.add(br);

  // --- ferns (some trampled along the bear's path), bilberries, grass
  {
    const onPath = (x, z) => { const t = clamp((z + 8.1) / (-13.6 + 8.1)), px = mix(6.15, 7.15, t); return Math.abs(x - px) < 0.55 && z < -7.6 && z > -14; };
    const free = (x, z) => !(Math.hypot((x - MX) / 1.4, (z - MZ) / 1.1) < 1) && !(Math.hypot((x - 6.7) / 1.3, (z + 10.9) / 2.8) < 1) && !(x - DX < 3.5 && z > -2.5) && !(Math.abs(x - 7.3) < 3.2 && Math.abs(z + 16.2) < 2.0);
    const ferns = scatter(R, hi ? 80 : 40, { x0: -2.5, x1: 15, z0: -21, z1: -4 }, (x, z) => (free(x, z) && !onPath(x, z) ? 0.5 + 0.5 * sstep(-0.1, 0.4, fbm(x * 0.3, z * 0.3, 2)) : 0),
      (x, z, R) => ({ x, y: terrain(x, z) - 0.02, z, s: 0.6 + R() * 0.55, ry: R() * TAU, c: [0.75 + R() * 0.35, 0.8 + R() * 0.3, 0.6 + R() * 0.2] }));
    const tramp = [];
    for (let i = 0; i < 12; i++) { const t = R(), x = mix(6.15, 7.15, t) + (R() - 0.5) * 1.8, z = mix(-8.0, -13.2, t); if (Math.hypot((x - 6.7) / 1.3, (z + 10.9) / 2.8) < 0.9) continue; tramp.push({ x, y: terrain(x, z) + 0.02, z, s: [0.8 + R() * 0.3, 0.22, 0.8 + R() * 0.3], ry: R() * TAU, rx: (R() - 0.5) * 0.2, c: [0.85, 0.72, 0.45] }); }
    group.add(instanced(fernGeo(rng(9)), cardMat(fernTex(), 0.035, 'fern'), ferns.concat(tramp)));
    const berries = scatter(R, hi ? 110 : 55, { x0: 0, x1: 13, z0: -18, z1: -6 }, (x, z) => (free(x, z) && !onPath(x, z) ? Math.max(Math.exp(-((x - RL.x) ** 2 / 2.5 + (z - RL.z) ** 2 / 0.8)), 0.12) : 0),
      (x, z, R) => { const s = 0.22 + R() * 0.16; return { x, y: terrain(x, z) - 0.01, z, s: [s * 1.3, s, s * 1.3], ry: R() * TAU, c: [0.85 + R() * 0.25, 0.85 + R() * 0.2, 0.8] }; });
    group.add(instanced(cardGeo(3, 2, 0.05), cardMat(berryTex(), 0.02, 'berry'), berries));
    const grass = scatter(R, hi ? 1200 : 600, { x0: -2.5, x1: 15.5, z0: -20, z1: 8 }, (x, z) => (free(x, z) && !onPath(x, z) ? sstep(0.55, 1.0, Math.hypot((x - 6.8) / 6.2, (z + 12.0) / 5.2) + fbm(x * 0.4, z * 0.4, 3) * 0.45) * 0.8 : 0),
      (x, z, R) => { const s = 0.14 + R() * 0.2; return { x, y: terrain(x, z) - 0.02, z, s: [s * 1.5, s * (0.8 + R() * 0.6), s * 1.5], ry: R() * TAU, c: grassTint(R) }; });
    group.add(instanced(cardGeo(2, 2, 0.1), cardMat(grassTex('short'), 0.05, 'short'), grass));
    // spruce cones on the floor
    const cones = scatter(R, 40, { x0: 2, x1: 13, z0: -17, z1: -7 }, (x, z) => (free(x, z) ? 1 : 0), (x, z, R) => ({ x, y: terrain(x, z) + 0.02, z, s: [0.022, 0.022, 0.06 + R() * 0.03], ry: R() * TAU, c: [0.42, 0.3, 0.2] }));
    const cone = instanced(new THREE.IcosahedronGeometry(1, 1), std({ roughness: 0.9, map: B.map }), cones, { cast: true }); group.add(cone);
  }

  devStats('bearden', group);
  const out = new THREE.Group(); out.add(group);
  const shift = (a) => a.map((o) => ({ ...o, x: o.x - DX }));
  return {
    group: out,
    update: (t) => {
      WIND.value = t;
      const c = t % 6.3, blink = c > 5.95 ? Math.abs(Math.cos((c - 5.95) / 0.35 * Math.PI)) : 1;
      eyes.scale.set(1, Math.max(0.05, blink), 1);
      eyes.position.x = MX - 0.15 + Math.sin(t * 0.21) * 0.06;
      eyeM.opacity = 0.55 + 0.3 * (0.5 + 0.5 * Math.sin(t * 0.37));
    },
    lights: [],
    terrain: (x, z) => terrain(x + DX, z),
    clear: shift([{ x: 7, z: -13, r: 9.5 }, { x: 0.5, z: -19.5, r: 4.5 }]).concat(MOBILE_CLEAR),
    trees: shift([
      { x: 12.9, z: -15.4, kind: 'spruce', s: 1.15 }, { x: 10.4, z: -22.6, kind: 'spruce', s: 1.2 }, { x: 6.0, z: -23.2, kind: 'spruce', s: 1.0 },
      { x: 15.2, z: -19.5, kind: 'spruce', s: 1.05 }, { x: -0.3, z: -18.5, kind: 'birch', s: 0.85 },
    ]),
  };
}

// ================================================================ LOOKOUT — hunter's tower on a meadow, sunset
async function lookout(ctx) {
  const group = new THREE.Group(), R = rng(31337), hi = ctx.high;
  const ready = preload(ctx, ['rock_moss_set_02', 'shrub_02']);
  const TX = 6.7, TZ = -16.8, TYAW = -0.3; // tower
  const terrain = (x, z) => {
    const rise = 1.35 * Math.exp(-((x - TX) ** 2 + (z - TZ) ** 2) / 40);
    const fall = -sstep(-24, -62, z) * 5.5;
    return rise + fall + 0.25 * fbm(x * 0.07, z * 0.07, 3);
  };
  // the footpath through the grass to the ladder
  const TM = new THREE.Matrix4().compose(V3(TX, terrain(TX, TZ), TZ), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, TYAW, 0)), V3(1, 1, 1));
  const toW = (x, y, z) => V3(x, y, z).applyMatrix4(TM);
  const foot = toW(-0.5, 0, 3.4), foot2 = toW(-0.4, 0, 4.6);
  const pathC = new THREE.CatmullRomCurve3([V3(4.2, 0, 9), V3(3.6, 0, 3.0), V3(3.4, 0, -2.0), V3(3.9, 0, -6.4), V3(foot2.x - 0.5, 0, foot2.z + 2.6), V3(foot2.x, 0, foot2.z), V3(foot.x, 0, foot.z)]);
  const pathPts = pathC.getSpacedPoints(90);
  const pathD = (x, z) => { let d = 1e9; for (const p of pathPts) { const q = (p.x - x) ** 2 + (p.z - z) ** 2; if (q < d) d = q; } return Math.sqrt(d); };

  // --- path ribbon
  {
    const pt = genTex(128, 512, (u, v, o) => {
      const c = Math.abs(u - 0.5) * 2, n = tn(u, v, 6, 20, 1.3), f = tn(u, v, 40, 160, 2.2), st = tn(u, v, 30, 6, 4.4);
      let r = 104 + n * 14 + f * 8, g = 88 + n * 12 + f * 6, b = 64 + n * 8 + f * 5;
      const grass = sstep(0.35, 0.85, c + n * 0.25); r = mix(r, 128 + st * 20, grass); g = mix(g, 122 + st * 16, grass); b = mix(b, 70 + st * 8, grass);
      o[0] = r; o[1] = g; o[2] = b; o[3] = 0.5 + n * 0.2 + f * 0.08 + grass * st * 0.15; o[4] = (1 - sstep(0.7, 1.0, c + n * 0.2)) * 255;
    }, { nk: 5 });
    const N = 120, pos = [], uv = [], idx = [];
    let acc = 0, prev = null;
    for (let i = 0; i <= N; i++) {
      const t = i / N, p = pathC.getPointAt(t), tg = pathC.getTangentAt(t), nx = -tg.z, nz = tg.x, w = mix(0.4, 0.62, t);
      if (prev) acc += p.distanceTo(prev); prev = p;
      for (const sd of [-1, 1]) { const x = p.x + nx * w * sd, z = p.z + nz * w * sd; pos.push(x, terrain(x, z) + 0.03, z); uv.push(sd < 0 ? 0 : 1, acc / 2.2); }
      if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const m = mesh(g, std({ map: pt.map, normalMap: pt.nor, roughness: 0.95, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), false, true);
    m.renderOrder = 1; group.add(m);
  }

  // --- the hunting tower ("ambona")
  const bag = new Bag();
  const FL = 3.35, CH = 1.72, top = FL + CH;
  const half = (y) => mix(1.32, 0.84, (y + 0.3) / (top + 0.3));
  const legP = (sx, sz, y) => V3(sx * half(y), y, sz * half(y));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) bag.add('pole', poleGeo(legP(sx, sz, -0.35).add(V3(R() * 0.04, 0, 0)), legP(sx, sz, top + 0.05), 0.09, 0.075, 9, 1.2, 2), TM.clone());
  // braces
  for (const y of [1.0, 2.25]) for (const [ax, az, bx, bz] of [[-1, 1, 1, 1], [-1, -1, 1, -1], [-1, -1, -1, 1], [1, -1, 1, 1]]) {
    const a = legP(ax, az, y), b = legP(bx, bz, y + (R() - 0.5) * 0.06), o = V3(ax === bx ? ax * 0.09 : 0, 0, az === bz ? az * 0.09 : 0);
    bag.add('pole', poleGeo(a.add(o), b.add(o), 0.05, 0.045, 7, 1.2, 2), TM.clone());
  }
  for (const [ax, az, bx, bz] of [[-1, -1, -1, 1], [1, -1, 1, 1], [-1, -1, 1, -1]]) for (const flip of [0, 1]) {
    const y0 = 0.15, y1 = FL - 0.1;
    const a = legP(ax, az, flip ? y0 : y1), b = legP(bx, bz, flip ? y1 : y0), o = V3(ax === bx ? ax * 0.1 : 0, 0, az === bz ? az * 0.1 : 0);
    bag.add('pole', poleGeo(a.add(o), b.add(o), 0.045, 0.04, 7, 1.2, 2), TM.clone());
  }
  // platform, joists, cabin walls with an open shooting slot, door, roof
  const hw = half(FL) + 0.06, wl = 2 * hw;
  bag.add('plank', boxGeo(wl + 0.25, 0.06, wl + 0.25, { su: 1.6, sv: 2.4 }), new THREE.Matrix4().multiplyMatrices(TM, M4(0, FL, 0)));
  for (const sz of [-1, 1]) bag.add('wood', boxGeo(wl + 0.45, 0.12, 0.1, { su: 0.25, sv: 1.2, grainX: true }), new THREE.Matrix4().multiplyMatrices(TM, M4(0, FL - 0.09, sz * (hw - 0.05))));
  const wallH = 1.0, slot = 0.42, band = CH - wallH - slot - 0.05;
  const wall = (cx, cz, ry, w, y0, h) => bag.add('plank', boxGeo(w, h, 0.03, { su: 1.6, sv: 2.4, ou: R(), ov: y0 / 2.4 }), new THREE.Matrix4().multiplyMatrices(TM, M4(cx, FL + y0 + h / 2, cz, 0, ry, 0)));
  const dw = 0.56, dx = -hw + 0.12 + dw / 2;
  for (const [cx, cz, ry] of [[0, -hw, 0], [-hw, 0, Math.PI / 2], [hw, 0, Math.PI / 2]]) { wall(cx, cz, ry, wl, 0.03, wallH); wall(cx, cz, ry, wl, wallH + slot, band); }
  { // front: door gap on the left
    const x0 = dx + dw / 2, w1 = hw - x0; wall(x0 + w1 / 2, hw, 0, w1, 0.03, wallH);
    const w0 = (dx - dw / 2) + hw; wall(-hw + w0 / 2, hw, 0, w0, 0.03, wallH);
    wall(0, hw, 0, wl, wallH + slot, band);
  }
  // slot sills
  for (const [cx, cz, ry] of [[0, -hw, 0], [-hw, 0, Math.PI / 2], [hw, 0, Math.PI / 2], [0.12, hw, 0]]) bag.add('wood', boxGeo(cz === hw ? wl - 0.25 : wl, 0.045, 0.14, { su: 0.25, sv: 1.2, grainX: true }), new THREE.Matrix4().multiplyMatrices(TM, M4(cx, FL + wallH + 0.03, cz, 0, ry, 0)));
  // roof: mono-pitch falling to the back
  const RM = new THREE.Matrix4().multiplyMatrices(TM, M4(0, top + 0.1, 0.05, -0.17, 0, 0));
  bag.add('roof', boxGeo(wl + 0.7, 0.05, wl + 0.75, { su: 2, sv: 2 }), RM.clone());
  bag.add('plank', boxGeo(wl + 0.66, 0.02, wl + 0.72, { su: 1.6, sv: 2.4 }), new THREE.Matrix4().multiplyMatrices(RM, M4(0, -0.035, 0)));
  for (const sx of [-1, 1]) bag.add('wood', boxGeo(0.035, 0.14, wl + 0.77, { su: 0.25, sv: 1.2 }), new THREE.Matrix4().multiplyMatrices(RM, M4(sx * (wl + 0.7) / 2, -0.03, 0)));
  bag.add('wood', boxGeo(wl + 0.72, 0.14, 0.035, { su: 0.25, sv: 1.2, grainX: true }), new THREE.Matrix4().multiplyMatrices(RM, M4(0, -0.03, (wl + 0.75) / 2)));
  // dark interior
  bag.add('inner', new THREE.BoxGeometry(wl - 0.08, CH - 0.05, wl - 0.08), new THREE.Matrix4().multiplyMatrices(TM, M4(0, FL + CH / 2, 0)));
  // ladder of round poles to the door
  {
    const b0 = hw + 2.0, b1 = hw + 0.05;
    for (const sx of [-0.3, 0.3]) bag.add('pole', poleGeo(V3(dx + sx, -0.25, b0 + 0.08), V3(dx + sx * 0.95, FL + 0.95, b1), 0.05, 0.045, 7, 1.2, 2), TM.clone());
    for (let i = 0; i < 13; i++) {
      const t = (0.25 + i * 0.32) / (FL + 1.2), y = mix(-0.25, FL + 0.95, t), z = mix(b0 + 0.08, b1, t);
      bag.add('pole', poleGeo(V3(dx - 0.33, y, z), V3(dx + 0.33, y + (R() - 0.5) * 0.03, z), 0.024, 0.024, 6, 0.6, 1), TM.clone());
    }
  }
  // lantern inside (warm glow through the slot)
  const lanternP = toW(0.35, FL + wallH + 0.18, -0.35);
  {
    const lm = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.16, 10), std({ color: 0x302418, emissive: 0xffa040, emissiveIntensity: 2.2, roughness: 0.6 }));
    lm.position.copy(lanternP); group.add(lm);
  }
  const P = plankTex(), W = woodTex(), RF = roofTex();
  bag.build(group, {
    pole: std({ map: W.map, normalMap: W.nor, roughness: 0.88, color: 0xc4b8aa }),
    wood: std({ map: W.map, normalMap: W.nor, roughness: 0.9, color: 0xb8ac9e }),
    plank: patchMat(std({ map: P.map, normalMap: P.nor, roughness: 0.92 }), { moss: 0.2, key: 'plank' }),
    roof: std({ map: RF.map, normalMap: RF.nor, roughness: 0.8 }),
    inner: std({ color: 0x120d09, roughness: 1, side: THREE.BackSide }),
  }, { inner: true });

  // --- meadow: tall seed-head grass, short grass, flowers
  {
    const okAt = (x, z, pw = 0.62) => {
      if (x < -3 || (x < 3.2 && z > -2.5)) return 0;
      const near = z > -5 ? 0.6 : 1;
      const pd = pathD(x, z); if (pd < pw) return 0;
      const lx = x - TX, lz = z - TZ; if (lx * lx + lz * lz < 2.2) return 0.3;
      return (1 - 0.6 * sstep(pw + 0.6, pw, pd)) * near;
    };
    const tall = scatter(R, hi ? 5000 : 2100, { x0: -3, x1: 26, z0: -54, z1: 10 }, (x, z) => okAt(x, z) * (z < -26 ? 0.55 : 1) * (0.55 + 0.45 * sstep(-0.3, 0.3, fbm(x * 0.12, z * 0.12, 2))),
      (x, z, R) => { const far = sstep(-20, -50, z), s = (0.7 + R() * 0.45) * (1 + far * 0.6) * (z > -6 ? 0.75 : 1); return { x, y: terrain(x, z) - 0.03, z, s: [s * 0.95, s * (0.85 + R() * 0.4), s * 0.95], ry: R() * TAU, c: [0.8 + R() * 0.3, 0.8 + R() * 0.25, 0.7 + R() * 0.25] }; });
    const gt = grassTex('meadow');
    group.add(instanced(cardGeo(2, 3, 0.16), cardMat(gt, 0.11, 'meadow', { emissive: 0xff9a50, emissiveMap: gt, emissiveIntensity: 0.08 }), tall));
    const short = scatter(R, hi ? 2400 : 1000, { x0: -3, x1: 22, z0: -32, z1: 10 }, (x, z) => okAt(x, z, 0.45),
      (x, z, R) => { const s = 0.25 + R() * 0.25; return { x, y: terrain(x, z) - 0.02, z, s: [s * 1.5, s, s * 1.5], ry: R() * TAU, c: grassTint(R) }; });
    group.add(instanced(cardGeo(2, 2, 0.1), cardMat(grassTex('short'), 0.06, 'short'), short));
    const fl = scatter(R, hi ? 360 : 160, { x0: -2, x1: 22, z0: -34, z1: 2 }, (x, z) => okAt(x, z) * 0.7,
      (x, z, R) => { const s = 0.45 + R() * 0.35; return { x, y: terrain(x, z) - 0.02, z, s: [s, s * (0.9 + R() * 0.5), s], ry: R() * TAU, c: [1, 1, 1] }; });
    group.add(instanced(cardGeo(2, 2, 0.08), cardMat(flowerTex(), 0.09, 'flowers'), fl));
  }

  await ready;
  const put = async (set, name, x, z, o) => { const m = plant(await model(ctx, set, name), x, z, terrain, o); group.add(m); return m; };
  await put('rock_moss_set_02', 'rock_moss_set_02_rock08', 5.2, -8.6, { s: 0.8, ry: 0.4, sink: 0.12 });
  await put('rock_moss_set_02', 'rock_moss_set_02_rock12', 10.2, -13.6, { s: 0.75, ry: 2.1, sink: 0.15 });
  await put('shrub_02', 'shrub_02_a', 10.8, -19.4, { s: 1.5, ry: 0.3 });
  await put('shrub_02', 'shrub_02_c', 1.6, -21.5, { s: 1.4, ry: 1.9 });

  devStats('lookout', group);
  const LP = lanternP;
  return {
    group,
    update: (t) => { WIND.value = t; },
    lights: [{ pos: [LP.x, LP.y + 0.1, LP.z], color: '#ffa452', intensity: 7, distance: 7, decay: 2, flicker: true }],
    terrain,
    clear: [{ x: 7, z: -13, r: 12.5 }, { x: 8, z: -31, r: 13 }, { x: 9, z: -48, r: 14 }, { x: 21, z: -22, r: 8 }, { x: 0, z: -30, r: 6 }, ...MOBILE_CLEAR],
    trees: [
      { x: 13.4, z: -9.2, kind: 'birch', s: 1.0 }, { x: 14.6, z: -11.0, kind: 'birch', s: 0.8 }, { x: 19.5, z: -26.5, kind: 'pine', s: 1.25 },
      { x: -0.8, z: -31.5, kind: 'pine', s: 1.1 }, { x: 4.5, z: -40, kind: 'birch', s: 0.9 },
    ],
  };
}

export const PLACES = { sawmill, bearden, lookout };
