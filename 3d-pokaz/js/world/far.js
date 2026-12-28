// The far forest: a low-detail ground sheet and thousands of cheap instanced trees out to the fog,
// so every view ends in forest instead of the edge of the world.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

function mulberry(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const sstep = (x, a, b) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function paint(g, fn) {
  const p = g.attributes.position, c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { const v = fn(p.getX(i), p.getY(i), p.getZ(i)); c[i * 3] = v[0]; c[i * 3 + 1] = v[1]; c[i * 3 + 2] = v[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
const rgb = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

// spruce ~18 m: thin trunk and drooping tiers with ragged rims, darker inside and lighter at the tips
function spruceGeo(seed, tiers, seg) {
  const r = mulberry(seed), parts = [];
  const trunk = new THREE.CylinderGeometry(0.12, 0.32, 4, 5, 1, true); trunk.translate(0, 2, 0);
  parts.push(paint(trunk, () => rgb('#3b2c22')));
  const H = 18, base = 2.2;
  for (let t = 0; t < tiers; t++) {
    const f = t / tiers, y0 = base + (H - base) * f * 0.92, h = (H - base) * (1.35 / tiers) * (1 - f * 0.25), rad = 3.1 * (1 - f * 0.82) + 0.25;
    const g = new THREE.ConeGeometry(rad, h, seg, 1, true);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) < 0) {
      const k = 0.82 + r() * 0.3; p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); p.setY(i, p.getY(i) - r() * 0.5 * rad * 0.3);
    }
    g.translate(0, y0 + h / 2, 0); g.computeVertexNormals();
    const dark = rgb('#0f1e0e'), lite = rgb(t === tiers - 1 ? '#3b5a2c' : '#2c4a25');
    parts.push(paint(g, (x, y) => { const q = sstep(y, y0, y0 + h * 0.8); return [dark[0] + (lite[0] - dark[0]) * (0.35 + 0.65 * (1 - q)), dark[1] + (lite[1] - dark[1]) * (0.35 + 0.65 * (1 - q)), dark[2] + (lite[2] - dark[2]) * (0.35 + 0.65 * (1 - q))]; }));
  }
  return mergeGeometries(parts.map((g) => g.toNonIndexed ? (g.index ? g.toNonIndexed() : g) : g));
}

// pine ~17 m: bare orange-brown trunk, a few flattened crown clumps on top
function pineGeo(seed, seg) {
  const r = mulberry(seed), parts = [];
  const trunk = new THREE.CylinderGeometry(0.14, 0.3, 15, 5, 1, true); trunk.translate(0, 7.5, 0);
  const tc = rgb('#7a5236'), tb = rgb('#3a2a20');
  parts.push(paint(trunk, (x, y) => { const q = sstep(y, 1, 9); return [tb[0] + (tc[0] - tb[0]) * q, tb[1] + (tc[1] - tb[1]) * q, tb[2] + (tc[2] - tb[2]) * q]; }));
  const blobs = [[0, 15.6, 0, 2.8], [1.4, 14.4, 0.8, 2.0], [-1.2, 13.8, -0.9, 2.1], [0.3, 17.2, -0.4, 1.6]];
  for (const [x, y, z, s] of blobs) {
    const g = new THREE.SphereGeometry(1, seg, Math.max(4, seg - 3)); g.scale(s * (0.9 + r() * 0.3), s * 0.55, s * (0.9 + r() * 0.3)); g.translate(x, y, z);
    const lo = rgb('#132412'), hi = rgb('#33512a');
    parts.push(paint(g, (px, py) => { const q = sstep(py, y - s * 0.5, y + s * 0.5); return [lo[0] + (hi[0] - lo[0]) * q, lo[1] + (hi[1] - lo[1]) * q, lo[2] + (hi[2] - lo[2]) * q]; }));
  }
  return mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)));
}

/**
 * opt: { box (THREE.Box2 of the trail), trailDist, heightAt, baseH, stages ([{x,z}] world), high, groundTex }
 * returns { group, update(camera) }
 */
export function createFar(opt) {
  const { trailDist, heightAt, baseH, stages, high } = opt;
  const R = high ? 270 : 200;           // how far from the trail the forest goes
  const D0 = high ? 36 : 26;            // where the detailed forest hands over
  const box = opt.box.clone().expandByScalar(R + 20);
  const nearStage = (x, z, r) => stages.some((s) => (s.x - x) ** 2 + (s.z - z) ** 2 < r * r);
  const group = new THREE.Group(); group.name = 'far';

  /* ground sheet, slightly below the detailed terrain so it only shows past its edge */
  const CS = high ? 8 : 12;
  const nx = Math.ceil((box.max.x - box.min.x) / CS), nz = Math.ceil((box.max.y - box.min.y) / CS);
  const pos = new Float32Array((nx + 1) * (nz + 1) * 3), uv = new Float32Array((nx + 1) * (nz + 1) * 2), idx = [];
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = box.min.x + i * CS, z = box.min.y + j * CS, k = j * (nx + 1) + i;
    pos[k * 3] = x; pos[k * 3 + 1] = baseH(x, z) - 0.5; pos[k * 3 + 2] = z; uv[k * 2] = x / 3.2; uv[k * 2 + 1] = z / 3.2;
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
    const cx = box.min.x + (i + 0.5) * CS, cz = box.min.y + (j + 0.5) * CS;
    if (nearStage(cx, cz, 46)) continue; // places dig ponds and beds there: the detailed terrain owns it
    idx.push(a, c, b, b, c, d);
  }
  const gg = new THREE.BufferGeometry();
  gg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); gg.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); gg.setIndex(idx); gg.computeVertexNormals();
  const groundMat = new THREE.MeshLambertMaterial({ map: opt.groundTex || null, color: 0x8a8670 });
  const ground = new THREE.Mesh(gg, groundMat); ground.frustumCulled = false; ground.renderOrder = -1; group.add(ground);

  /* trees, in 200 m tiles so the off-screen ones are culled */
  const coneMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const kinds = [
    { geo: spruceGeo(3, high ? 5 : 4, high ? 9 : 7), mat: coneMat, w: 0.5 },
    { geo: spruceGeo(9, high ? 4 : 3, high ? 8 : 6), mat: coneMat, w: 0.27 },
    { geo: pineGeo(5, high ? 7 : 6), mat: coneMat, w: 0.23 },
  ];
  // nearer in: the detailed forest's own far-LOD trees (same textures), so the hand-over is not visible
  const C = opt.cards, CM = C ? (high ? 95 : 60) : 0, cardK = [];
  if (C) for (const [g, w] of [['spruceA', 0.3], ['spruceB', 0.22], ['pineA', 0.18], ['pineB', 0.15], ['birchA', 0.15]]) if (C.geos[g]) cardK.push({ geo: C.geos[g], mat: C.mat, w, card: true });
  const KS = kinds.concat(cardK), nCone = kinds.length;
  const SP = high ? 4.8 : 7.0, TILE = 200, tiles = new Map(), r = mulberry(4242);
  const clearing = (x, z) => 0.5 + 0.5 * Math.sin(x * 0.021 + Math.sin(z * 0.017) * 2.1) * Math.sin(z * 0.019 + 1.3 + Math.sin(x * 0.013) * 1.7);
  for (let z = box.min.y; z < box.max.y; z += SP) for (let x = box.min.x; x < box.max.x; x += SP) {
    const px = x + r() * SP * 0.9, pz = z + r() * SP * 0.9, d = trailDist(px, pz);
    if (d < D0 || d > R) { r(); r(); r(); continue; }
    const p = (0.55 + 0.45 * sstep(clearing(px, pz), 0.12, 0.45)) * (1 - 0.45 * sstep(d, 90, R)) * sstep(d, D0, D0 + 8);
    if (r() > p || nearStage(px, pz, 44)) { r(); r(); continue; }
    let kind, pick = r();
    if (d < CM && cardK.length) { kind = nCone; for (let k = 0; k < cardK.length; k++) { if (pick < cardK[k].w) { kind = nCone + k; break; } pick -= cardK[k].w; } }
    else kind = pick < kinds[0].w ? 0 : pick < kinds[0].w + kinds[1].w ? 1 : 2;
    const key = Math.floor(px / TILE) + ',' + Math.floor(pz / TILE);
    let t = tiles.get(key); if (!t) tiles.set(key, (t = KS.map(() => [])));
    const card = kind >= nCone, s = card ? 0.75 + r() * 0.4 : 0.72 + r() * 0.55, v = card ? 0.85 + r() * 0.25 : 0.78 + r() * 0.4;
    t[kind].push({ x: px, y: heightAt(px, pz) - (card ? 0.1 : 0.3), z: pz, s, ry: r() * 6.283, c: v });
  }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p3 = new THREE.Vector3(), s3 = new THREE.Vector3(), col = new THREE.Color();
  const meshes = [], all = [];
  let count = 0;
  for (const t of tiles.values()) t.forEach((list, k) => {
    if (!list.length) return;
    const K = KS[k], im = new THREE.InstancedMesh(K.geo, K.mat, list.length);
    list.forEach((o, i) => {
      e.set((r() - 0.5) * 0.04, o.ry, (r() - 0.5) * 0.04); q.setFromEuler(e); p3.set(o.x, o.y, o.z); s3.set(o.s * 0.95, o.s * (0.9 + r() * 0.2), o.s * 0.95);
      im.setMatrixAt(i, m4.compose(p3, q, s3)); im.setColorAt(i, col.setRGB(o.c, o.c * (0.97 + r() * 0.06), o.c * 0.95));
      all.push({ im, i, x: o.x, z: o.z, dy: K.card ? 0.1 : 0.3, q: q.clone(), s: s3.clone() });
    });
    im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); im.castShadow = false; im.receiveShadow = !!K.card;
    im.userData.maxD = K.card ? 190 : 330;
    group.add(im); meshes.push(im); count += list.length;
  });

  const cp = new THREE.Vector3();
  function update(camera) {
    cp.setFromMatrixPosition(camera.matrixWorld);
    for (const im of meshes) { const bs = im.boundingSphere; im.visible = bs.center.distanceTo(cp) - bs.radius < im.userData.maxD; }
  }
  /** A place got built: drop trees where it has water, clearings or its stage, re-seat the rest and the ground on its terrain. */
  function refresh(c, radius, keepOut, hAt) {
    const r2 = radius * radius, touched = new Set();
    for (const o of all) {
      if ((o.x - c.x) ** 2 + (o.z - c.z) ** 2 > r2) continue;
      if (keepOut(o.x, o.z)) s3.set(0, 0, 0); else s3.copy(o.s);
      p3.set(o.x, hAt(o.x, o.z) - o.dy, o.z);
      o.im.setMatrixAt(o.i, m4.compose(p3, o.q, s3)); touched.add(o.im);
    }
    touched.forEach((im) => { im.instanceMatrix.needsUpdate = true; });
    const gp = gg.attributes.position;
    for (let k = 0; k < gp.count; k++) {
      const x = gp.getX(k), z = gp.getZ(k);
      if ((x - c.x) ** 2 + (z - c.z) ** 2 > r2) continue;
      gp.setY(k, Math.min(gp.getY(k), hAt(x, z) - (keepOut(x, z) ? 1.6 : 0.6)));
    }
    gp.needsUpdate = true;
  }
  return { group, update, refresh, stats: { trees: count, tiles: meshes.length } };
}
