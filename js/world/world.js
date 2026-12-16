// The forest world: terrain + trail + places + forest, a scroll-driven camera flight and a day that passes.
import * as THREE from 'three';
import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js';
import { makeCtx } from './ctx.js';
import { createSky, TOD, mixTOD } from './sky.js';
import { createFar } from './far.js';

export const STATIONS = [
  { key: 'trailhead', mod: 'camps', tod: 'dawn' },
  { key: 'pond', mod: 'water', tod: 'morning' },
  { key: 'camp', mod: 'camps', tod: 'morning' },
  { key: 'crossroads', mod: 'camps', tod: 'noon' },
  { key: 'sawmill', mod: 'wild', tod: 'noon' },
  { key: 'lake', mod: 'water', tod: 'noon' },
  { key: 'waterfall', mod: 'water', tod: 'afternoon' },
  { key: 'bearden', mod: 'wild', tod: ['afternoon', 'golden', 0.45] },
  { key: 'stream', mod: 'water', tod: 'golden' },
  { key: 'lookout', mod: 'wild', tod: 'sunset' },
  { key: 'campfire', mod: 'camps', tod: 'night' },
];
const MODS = { camps: '../places/camps.js', water: '../places/water.js', wild: '../places/wild.js' };
const TURN = [0.32, -0.22, 0.42, -0.18, 0.3, -0.26, 0.38, -0.12, 0.3, -0.2];
const STAGE = { x: 5, z: -12 };
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const sstep = (x, a, b) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const idle = () => new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 120 }) : setTimeout(r, 16)));
const todOf = (s) => Array.isArray(s.tod) ? mixTOD(TOD[s.tod[0]], TOD[s.tod[1]], s.tod[2]) : TOD[s.tod];

export async function startWorld({ canvas, sections, reduce = false, mobileHint = false, onStatus = () => {}, onFirstFrame = () => {}, onTooSlow = () => {} }) {
  const coarse = mobileHint || matchMedia('(pointer: coarse)').matches;
  const high = !coarse && (navigator.hardwareConcurrency || 4) >= 4;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
  renderer.shadowMap.enabled = high; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const ctx = makeCtx({ renderer, quality: high ? 'high' : 'low' });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1200);
  const sky = createSky(scene, renderer, { shadows: high, shadowSize: 2048 });

  /* ---------- layout of the trail ---------- */
  const noise = new ImprovedNoise();
  const baseH = (x, z) => noise.noise(x * 0.013, 0.37, z * 0.013) * 4.2 + noise.noise(x * 0.045, 1.7, z * 0.045) * 0.9;
  const N = STATIONS.length;
  const S = [];
  { let x = 0, z = 0, yaw = 0;
    for (let i = 0; i < N; i++) {
      S.push({ ...STATIONS[i], i, x, z, yaw, c: Math.cos(yaw), s: Math.sin(yaw), y: baseH(x, z), place: null, ready: false, todP: todOf(STATIONS[i]) });
      const lx = -14, lz = -62; // next origin in local coords
      x += lx * Math.cos(yaw) + lz * Math.sin(yaw); z += -lx * Math.sin(yaw) + lz * Math.cos(yaw);
      yaw += TURN[i] || 0;
    } }
  const toWorld = (st, lx, ly, lz, out = new THREE.Vector3()) => out.set(st.x + lx * st.c + lz * st.s, st.y + ly, st.z - lx * st.s + lz * st.c);
  const toLocal = (st, x, z) => { const dx = x - st.x, dz = z - st.z; return [dx * st.c - dz * st.s, dx * st.s + dz * st.c]; };

  // trail centre line (ground level)
  const trailPts = [];
  S.forEach((st, i) => {
    if (i === 0) trailPts.push(toWorld(st, 0, 0, 46));
    trailPts.push(toWorld(st, 0, 0, 20), toWorld(st, 0, 0, 0), toWorld(st, -7, 0, -24), toWorld(st, -13, 0, -42));
    if (i === N - 1) trailPts.push(toWorld(st, -20, 0, -70));
  });
  const trail = new THREE.CatmullRomCurve3(trailPts, false, 'centripetal');
  const TS = trail.getSpacedPoints(1600);
  // spatial hash for distance-to-trail
  const CELL = 8, hash = new Map();
  TS.forEach((p, k) => { const key = Math.floor(p.x / CELL) + ',' + Math.floor(p.z / CELL); (hash.get(key) || hash.set(key, []).get(key)).push(k); });
  // the hash search is exact only within ~16 m; past that a coarse distance field (4 m, chamfer) takes over
  const FR = 4, fb = new THREE.Box2(); TS.forEach((p) => fb.expandByPoint(new THREE.Vector2(p.x, p.z))); fb.expandByScalar(300);
  const fw = Math.ceil((fb.max.x - fb.min.x) / FR) + 1, fh = Math.ceil((fb.max.y - fb.min.y) / FR) + 1, DF = new Float32Array(fw * fh).fill(1e6);
  TS.forEach((p) => {
    const ci = Math.round((p.x - fb.min.x) / FR), cj = Math.round((p.z - fb.min.y) / FR);
    for (let j = cj - 2; j <= cj + 2; j++) for (let i = ci - 2; i <= ci + 2; i++) {
      if (i < 0 || j < 0 || i >= fw || j >= fh) continue;
      const d = Math.hypot(fb.min.x + i * FR - p.x, fb.min.y + j * FR - p.z), k = j * fw + i; if (d < DF[k]) DF[k] = d;
    }
  });
  { const D1 = FR, D2 = FR * Math.SQRT2;
    for (let j = 0; j < fh; j++) for (let i = 0; i < fw; i++) { const k = j * fw + i; let v = DF[k];
      if (i > 0) v = Math.min(v, DF[k - 1] + D1);
      if (j > 0) { v = Math.min(v, DF[k - fw] + D1); if (i > 0) v = Math.min(v, DF[k - fw - 1] + D2); if (i < fw - 1) v = Math.min(v, DF[k - fw + 1] + D2); }
      DF[k] = v; }
    for (let j = fh - 1; j >= 0; j--) for (let i = fw - 1; i >= 0; i--) { const k = j * fw + i; let v = DF[k];
      if (i < fw - 1) v = Math.min(v, DF[k + 1] + D1);
      if (j < fh - 1) { v = Math.min(v, DF[k + fw] + D1); if (i < fw - 1) v = Math.min(v, DF[k + fw + 1] + D2); if (i > 0) v = Math.min(v, DF[k + fw - 1] + D2); }
      DF[k] = v; } }
  function fieldDist(x, z) {
    const fx = (x - fb.min.x) / FR, fz = (z - fb.min.y) / FR;
    if (fx < 0 || fz < 0 || fx >= fw - 1 || fz >= fh - 1) return 1e6;
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * fw + i;
    return (DF[k] * (1 - u) + DF[k + 1] * u) * (1 - v) + (DF[k + fw] * (1 - u) + DF[k + fw + 1] * u) * v;
  }
  function trailDist(x, z) {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL); let best = 1e9;
    for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) { const l = hash.get((cx + a) + ',' + (cz + b)); if (l) for (const k of l) { const p = TS[k]; const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < best) best = d; } }
    return best < 256 ? Math.sqrt(best) : Math.min(Math.sqrt(best), fieldDist(x, z));
  }
  function nearestStation(x, z) {
    let bi = 0, bd = 1e18;
    for (const st of S) { const w = toWorld(st, STAGE.x, 0, STAGE.z, _v); const d = (w.x - x) ** 2 + (w.z - z) ** 2; if (d < bd) { bd = d; bi = st.i; } }
    return bi;
  }
  const _v = new THREE.Vector3();

  function placeInfluence(x, z) { // returns {h, water, dug} from the places that are ready
    // flatten toward each place (the nearest one dominates: weights cubed, so neighbours don't bleed in),
    // then carve dug ground (ponds, lakes, stream beds) in exactly, wherever it reaches
    let num = 0, den = 0, wb = 1, water = false, dug = 0;
    const digs = [], cores = [];
    for (const st of S) {
      const [lx, lz] = toLocal(st, x, z); const r = Math.hypot(lx - STAGE.x, lz - STAGE.z);
      if (r > Math.max(41, st.reach || 0)) continue;
      const w = 1 - sstep(r, 29, 40);
      const pt = st.ready && st.place && st.place.terrain ? st.place.terrain(lx, lz) : 0;
      if (w > 0) { const v = w * w * w; num += v * (st.y + pt); den += v; wb *= 1 - w; }
      cores.push(w);
      if (pt < 0 && st.mod === 'water') digs.push(st.y + pt, pt, cores.length - 1); else digs.push(0, 0, -1);
      if (pt < -0.12 && st.mod === 'water') water = true;
      if (pt < dug && st.mod === 'water') dug = pt;
    }
    let h = baseH(x, z);
    if (den > 0) h = (h * wb + num) / (wb + den);
    // a basin never cuts into another place's own ground (its flattened core)
    for (let k = 0; k < digs.length; k += 3) {
      const own = digs[k + 2]; if (own < 0) continue;
      let other = 0; for (let j = 0; j < cores.length; j++) if (j !== own && cores[j] > other) other = cores[j];
      const f = sstep(-digs[k + 1], 0, 0.35) * (1 - other); h = h * (1 - f) + digs[k] * f;
    }
    return { h, water, dug };
  }
  const heightAt = (x, z) => placeInfluence(x, z).h;

  /* ---------- terrain chunks (built per region once its place is ready) ---------- */
  const box = new THREE.Box2(); TS.forEach((p) => box.expandByPoint(new THREE.Vector2(p.x, p.z))); box.expandByScalar(90);
  const CH = 40, SEG = high ? 28 : 18;
  const regions = S.map(() => ({ group: new THREE.Group(), terrain: new THREE.Group(), chunks: [], built: false }));
  regions.forEach((r) => { scene.add(r.group); scene.add(r.terrain); });
  const stageW = S.map((st) => toWorld(st, STAGE.x, 0, STAGE.z));
  for (let cx = box.min.x; cx < box.max.x; cx += CH) for (let cz = box.min.y; cz < box.max.y; cz += CH) {
    const mx = cx + CH / 2, mz = cz + CH / 2;
    if (trailDist(mx, mz) > 95) continue;
    regions[nearestStation(mx, mz)].chunks.push({ cx, cz });
  }
  const grassD = ctx.tex('leafy_grass_diff', { srgb: true }), grassN = ctx.tex('leafy_grass_nor_gl');
  const dirtD = ctx.tex('aerial_ground_rock_diff', { srgb: true });
  const terrMat = new THREE.MeshStandardMaterial({ map: grassD, normalMap: grassN, roughness: 0.96, metalness: 0 });
  terrMat.normalScale.set(0.9, 0.9);
  terrMat.onBeforeCompile = (sh) => {
    sh.uniforms.pathMap = { value: dirtD };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aPath; varying float vPath;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvPath = aPath;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D pathMap; varying float vPath;')
      .replace('#include <map_fragment>', `
        vec4 gC = texture2D( map, vMapUv );
        vec4 dC = texture2D( pathMap, vMapUv * 0.7 );
        float pm = smoothstep( 0.35, 0.8, vPath + ( gC.g - 0.45 ) * 0.5 );
        diffuseColor *= mix( gC, dC * vec4( 0.92, 0.86, 0.78, 1.0 ), pm );`);
  };
  function buildChunk({ cx, cz }) {
    // around a place the ground has beds and banks: 3x finer there; border vertices follow the coarse edge so neighbours meet
    const fine = stageW.some((w, k) => Math.hypot(Math.max(cx - w.x, 0, w.x - cx - CH), Math.max(cz - w.z, 0, w.z - cz - CH)) < Math.max(42, S[k].reach || 0));
    const sg = fine ? SEG * 3 : SEG;
    const g = new THREE.PlaneGeometry(CH, CH, sg, sg); g.rotateX(-Math.PI / 2); g.translate(cx + CH / 2, 0, cz + CH / 2);
    const p = g.attributes.position, uv = g.attributes.uv, path = new Float32Array(p.count);
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), z = p.getZ(k), d = trailDist(x, z);
      const pi = placeInfluence(x, z); let h = pi.h;
      h -= 0.14 * sstep(-pi.dug, 0.02, 0.25); // under beds and shores the place's own finer meshes must win
      const tw = 1 - sstep(d, 0.8, 2.6); h -= tw * 0.12;
      p.setY(k, h); uv.setXY(k, x / 3.2, z / 3.2); path[k] = 1 - sstep(d, 0.9, 2.1);
    }
    if (fine) {
      const n = sg + 1, Y = (i, j) => p.getY(j * n + i);
      for (let e = 0; e <= sg; e++) {
        if (e % 3 === 0) continue;
        const a = e - (e % 3), b = a + 3, t = (e % 3) / 3;
        for (const [i, j, ia, ja, ib, jb] of [[e, 0, a, 0, b, 0], [e, sg, a, sg, b, sg], [0, e, 0, a, 0, b], [sg, e, sg, a, sg, b]])
          p.setY(j * n + i, Y(ia, ja) * (1 - t) + Y(ib, jb) * t);
      }
    }
    g.setAttribute('aPath', new THREE.BufferAttribute(path, 1));
    g.computeVertexNormals(); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, terrMat); m.receiveShadow = true; return m;
  }

  /* ---------- forest + places, region by region ---------- */
  let flora = null;
  try { flora = await import('./flora.js'); } catch (e) { console.warn('[forest] flora.js missing', e); }
  const modCache = {};
  const loadMod = (m) => modCache[m] || (modCache[m] = import(MODS[m]).catch((e) => { console.warn('[forest] places', m, e); return { PLACES: {} }; }));

  function inStageBox(st, x, z, pad = 1) { const [lx, lz] = toLocal(st, x, z); return lx > -3 - pad && lx < 15 + pad && lz > -26 - pad && lz < -2 + pad; }
  function inApproach(st, x, z) { const [lx, lz] = toLocal(st, x, z); return lx > -5 && lx < 3.5 && lz > -3 && lz < 24; }
  // keep the lines of sight (desktop and phone camera → stage) free of trees
  function segD2(px, pz, ax, az, bx, bz) { const dx = bx - ax, dz = bz - az; const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1))); return (px - ax - dx * t) ** 2 + (pz - az - dz * t) ** 2; }
  function inSight(st, x, z) {
    const [lx, lz] = toLocal(st, x, z);
    for (const m of ['desktop', 'mobile']) {
      const v = (st.place && st.place.view && st.place.view[m]) || { desktop: { pos: [0, 1.8, 0] }, mobile: { pos: [5, 3.5, 12] } }[m];
      if (segD2(lx, lz, v.pos[0], v.pos[2], STAGE.x, STAGE.z + 6) < 2.6 * 2.6) return true;
    }
    return false;
  }
  function inClear(st, x, z) { if (!st.place || !st.place.clear) return false; const [lx, lz] = toLocal(st, x, z); return st.place.clear.some((c) => (lx - c.x) ** 2 + (lz - c.z) ** 2 < c.r * c.r); }

  let busy = 0, lastBusy = 0;
  async function buildRegion(i) {
    const st = S[i], R = regions[i];
    if (R.built || R.building) return R.building;
    R.building = (async () => {
      busy++;
      try {
        const mod = await loadMod(st.mod);
        const fn = mod.PLACES && mod.PLACES[st.key];
        const Tp = performance.now();
        if (fn) { st.place = await fn(ctx); st.ready = true; }
        // how far out the place shapes the ground (sampled), so terrain detail and the far forest can follow it
        if (st.place && st.place.terrain && st.mod === 'water') { // only water places reach past their circle (lakes, streams)
          let reach = 0;
          for (let rr = 30; rr <= 80; rr += 2) for (let a = 0; a < 48; a++) {
            const lx = STAGE.x + Math.cos((a / 48) * Math.PI * 2) * rr, lz = STAGE.z + Math.sin((a / 48) * Math.PI * 2) * rr;
            if (Math.abs(st.place.terrain(lx, lz)) > 0.03) reach = rr;
          }
          st.reach = reach ? reach + 6 : 0;
        }
        st.buildMs = Math.round(performance.now() - Tp);
      } catch (e) { console.warn('[forest] place', st.key, e); }
      const holder = new THREE.Group(); holder.position.set(st.x, st.y, st.z); holder.rotation.y = st.yaw;
      if (st.place && st.place.group) holder.add(st.place.group);
      R.group.add(holder); R.holder = holder;
      // anchors for pooled lights
      R.lights = (st.place && st.place.lights || []).slice(0, 1).map((L) => ({ L, pos: toWorld(st, L.pos[0], L.pos[1], L.pos[2]) }));
      const T0 = performance.now();
      // ground already built by earlier regions inside this place's reach was made before the place existed: redo it
      const reachR = Math.max(41, st.reach || 0) + 2, sw = stageW[i];
      const touches = (c) => Math.hypot(Math.max(c.cx - sw.x, 0, sw.x - c.cx - CH), Math.max(c.cz - sw.z, 0, sw.z - c.cz - CH)) < reachR;
      let redo = 0;
      for (const Rj of regions) {
        if (Rj === R) continue;
        for (const c of Rj.chunks) if (c.mesh && touches(c)) { Rj.terrain.remove(c.mesh); c.mesh.geometry.dispose(); c.mesh = buildChunk(c); Rj.terrain.add(c.mesh); if (++redo % 4 === 0) await idle(); }
      }
      for (let k = 0; k < R.chunks.length; k++) { const c = R.chunks[k]; c.mesh = buildChunk(c); R.terrain.add(c.mesh); if (k % 4 === 3) await idle(); }
      const T1 = performance.now(); await idle();
      if (flora && flora.createForest) {
        const own = (x, z) => nearestStation(x, z) === i;
        const near = [S[i - 1], st, S[i + 1]].filter(Boolean);
        const blocked = (x, z) => !own(x, z) || trailDist(x, z) < 4.6 || trailDist(x, z) > (high ? 40 : 28) || near.some((s) => inStageBox(s, x, z) || inApproach(s, x, z) || inClear(s, x, z) || inSight(s, x, z));
        const noCover = (x, z) => !own(x, z) || trailDist(x, z) < 1.5 || trailDist(x, z) > (high ? 26 : 18) || placeInfluence(x, z).dug < -0.9 || near.some((s) => inApproach(s, x, z) && Math.abs(toLocal(s, x, z)[0]) < 1.4);
        const spots = (st.place && st.place.trees || []).map((t) => { const w = toWorld(st, t.x, 0, t.z); return { x: w.x, z: w.z, y: heightAt(w.x, w.z), s: t.s || 1, kind: t.kind }; });
        let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
        R.chunks.forEach((c) => { if (trailDist(c.cx + CH / 2, c.cz + CH / 2) > 70) return; minX = Math.min(minX, c.cx); maxX = Math.max(maxX, c.cx + CH); minZ = Math.min(minZ, c.cz); maxZ = Math.max(maxZ, c.cz + CH); });
        try {
          const f = await flora.createForest(ctx, { area: { minX, maxX, minZ, maxZ }, heightAt, blocked, noCover, spots, density: high ? 0.8 : 0.35, lodDistance: high ? 40 : 24, coverDistance: high ? 46 : 30 });
          R.group.add(f.group); R.flora = f;
        } catch (e) { console.warn('[forest] flora', e); }
      }
      R.built = true; refreshFar(i);
      (window.__forestT = window.__forestT || []).push({ i, place: st.key, placeMs: st.buildMs, terrain: Math.round(T1 - T0), flora: Math.round(performance.now() - T1) });
      needs = true; busy--; lastBusy = performance.now();
    })();
    return R.building;
  }

  // far trees and ground follow a place once it exists (lakes, clearings, stage)
  function refreshFar(i) {
    if (!far || !regions[i].built) return;
    const st = S[i], near = [S[i - 1], st, S[i + 1]].filter(Boolean);
    far.refresh(stageW[i], Math.max(48, st.reach || 0) + 8, (x, z) => placeInfluence(x, z).dug < -0.9 || near.some((s) => inStageBox(s, x, z, 3) || inClear(s, x, z)), heightAt);
  }

  /* ---------- camera paths ---------- */
  const VIEW = {
    desktop: { pos: [0, 1.8, 0], look: [1, 1.6, -12] },
    mobile: { pos: [5, 3.5, 12], look: [5, 1.2, -12] },
  };
  let mode = 'desktop', segs = [];
  function viewOf(st) { const v = (st.place && st.place.view && st.place.view[mode]) || VIEW[mode]; return { pos: toWorld(st, ...v.pos), look: toWorld(st, ...v.look) }; }
  function buildPaths() {
    segs = [];
    for (let i = 0; i < N - 1; i++) {
      const a = S[i], b = S[i + 1], va = viewOf(a), vb = viewOf(b);
      const pts = [va.pos, toWorld(a, -4, 2.6, -14), toWorld(a, -8.5, 3.6, -27), toWorld(a, -13, 4.4, -42), toWorld(b, 0, 3.2, 22), toWorld(b, 0, 2.4, 9), vb.pos];
      pts.forEach((p, k) => { if (k > 0 && k < pts.length - 1) p.y = Math.max(p.y, heightAt(p.x, p.z) + 2.2); });
      segs.push({ pos: new THREE.CatmullRomCurve3(pts, false, 'centripetal'), la: va.look, lb: vb.look });
    }
  }

  /* ---------- lights pooled from places ---------- */
  const pool = [new THREE.PointLight(0xffa050, 0, 14, 2)];
  if (high) pool.push(new THREE.PointLight(0xffa050, 0, 14, 2));
  pool.forEach((l) => { l.castShadow = false; scene.add(l); });

  /* ---------- post (desktop) ---------- */
  let composer = null, bloom = null;
  if (high) {
    try {
      const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }, { ShaderPass }] = await Promise.all([
        import('three/addons/postprocessing/EffectComposer.js'), import('three/addons/postprocessing/RenderPass.js'),
        import('three/addons/postprocessing/UnrealBloomPass.js'), import('three/addons/postprocessing/OutputPass.js'),
        import('three/addons/postprocessing/ShaderPass.js')]);
      composer = new EffectComposer(renderer);
      composer.addPass(new RenderPass(scene, camera));
      // a single NaN/Inf pixel (a highlight overflowing half-float, a driver's pow) would be smeared by bloom into flickering black squares
      composer.addPass(new ShaderPass({
        uniforms: { tDiffuse: { value: null } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ vec4 c = texture2D(tDiffuse, vUv); if (any(isnan(c)) || any(isinf(c))) c = vec4(0.0, 0.0, 0.0, 1.0); gl_FragColor = vec4(min(c.rgb, vec3(48.0)), c.a); }',
      }));
      bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.55, 0.88); composer.addPass(bloom);
      composer.addPass(new OutputPass());
    } catch (e) { console.warn('[forest] bloom off', e); composer = null; }
  }

  /* ---------- scroll → u ---------- */
  let tops = [], vh = 1, W = 1, H = 1;
  function measure() { vh = innerHeight; tops = sections.map((s) => s.getBoundingClientRect().top + scrollY); }
  function progress() {
    const y = scrollY + vh * 0.5; let u = 0;
    const a = mode === 'mobile' ? 0.85 : 0.75, b = mode === 'mobile' ? 0.05 : 0.15;
    for (let k = 1; k < N && k < tops.length; k++) {
      if (reduce) u += y >= tops[k] - vh * 0.3 ? 1 : 0;
      else { const x = clamp01((y - (tops[k] - vh * a)) / (vh * (a + b))); u += x * x * (3 - 2 * x); }
    }
    return Math.min(N - 1, u);
  }
  function resize() {
    W = canvas.clientWidth || innerWidth; H = canvas.clientHeight || innerHeight;
    const m = W / H < 0.85 || W < 720 ? 'mobile' : 'desktop';
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, high ? (dprCap) : 1.25));
    renderer.setSize(W, H, false);
    if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(W, H); }
    camera.aspect = W / H; camera.fov = m === 'mobile' ? 65 : 50; camera.updateProjectionMatrix();
    if (m !== mode || !segs.length) { mode = m; buildPaths(); }
    measure(); needs = true;
  }
  let dprCap = 1.6;

  /* ---------- per frame ---------- */
  const cam = new THREE.Vector3(), look = new THREE.Vector3(), tPos = new THREE.Vector3(), tLook = new THREE.Vector3(), tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
  let want = 1;
  let curU = 0, first = true, mx = 0, my = 0, smx = 0, smy = 0, lastEnv = 0;
  const env = { camera, tod: null, night: false };
  function frame(t, dt) {
    const u = progress(); curU = u;
    const i = Math.min(N - 2, Math.floor(u)), f = u - i;
    // make sure what we are near is being built; build forward in order
    want = Math.max(want, Math.min(N - 1, Math.ceil(u) + 1));
    if (u >= N - 1) { const v = viewOf(S[N - 1]); tPos.copy(v.pos); tLook.copy(v.look); }
    else {
      const sg = segs[i];
      sg.pos.getPoint(f, tPos);
      // look: station target near the ends, ahead along the path in the middle
      sg.pos.getPoint(Math.min(1, f + 0.08), tmp); tmp.y -= 0.4;
      const wA = 1 - sstep(f, 0.0, 0.35), wB = sstep(f, 0.62, 1.0);
      tmp2.copy(tmp).lerp(sg.la, wA).lerp(sg.lb, wB); tLook.copy(tmp2);
    }
    if (!reduce && mode === 'desktop') { smx += (mx - smx) * Math.min(1, dt * 2.5); smy += (my - smy) * Math.min(1, dt * 2.5); tPos.x += smx * 0.25; tPos.y -= smy * 0.12; tLook.x += smx * 0.4; }
    if (!reduce) tPos.y += Math.sin(t * 0.6) * 0.03;
    if (first || reduce) { cam.copy(tPos); look.copy(tLook); first = false; }
    else { const k = 1 - Math.exp(-dt * 4.5); cam.lerp(tPos, k); look.lerp(tLook, k); }
    camera.position.copy(cam); camera.lookAt(look);

    // time of day
    const p = u >= N - 1 ? S[N - 1].todP : mixTOD(S[i].todP, S[i + 1].todP, sstep(f, 0.15, 0.85));
    const envDue = reduce || lastEnv === 0 || t - lastEnv > 0.25; if (envDue) lastEnv = t || 1e-6;
    sky.apply(p, { env: envDue });
    sky.follow(look, p.elev);
    env.tod = p; env.night = p.elev < -2;
    if (bloom) bloom.strength = env.night ? 0.55 : 0.28;
    if (far) far.update(camera);

    // regions: visibility, animation, lights
    const cand = [];
    regions.forEach((R, k) => {
      const story = Math.abs(u - k) < 1.35 && R.built;
      const vis = R.built && (story || stageW[k].distanceTo(cam) < (high ? 200 : 140));
      R.group.visible = vis;
      if (R.holder) R.holder.visible = story; // places (lights, mirrors) only around where the story is
      if (!vis) return;
      const st = S[k];
      if (!reduce || needs) { story && st.place && st.place.update && st.place.update(t, dt, env); R.flora && R.flora.update && R.flora.update(t, dt, env); }
      if (!story) return;
      (R.lights || []).forEach((a) => cand.push({ a, d: a.pos.distanceToSquared(cam) }));
    });
    cand.sort((x, y) => x.d - y.d);
    pool.forEach((l, k) => {
      const c = cand[k];
      if (!c) { l.intensity = 0; return; }
      const L = c.a.L; l.position.copy(c.a.pos); l.color.set(L.color || '#ffa050'); l.distance = L.distance ?? 14; l.decay = L.decay ?? 2;
      const fade = 1 - sstep(Math.sqrt(c.d), 30, 55);
      const fl = L.flicker && !reduce ? 0.86 + 0.14 * Math.sin(t * 13.1) * Math.sin(t * 7.3 + 1) + 0.08 * Math.sin(t * 23.7) : 1;
      l.intensity = (L.intensity ?? 20) * fade * fl;
    });
  }

  /* ---------- loop with adaptive quality ---------- */
  let enabled = true, needs = true, raf = 0, last = performance.now(), t = 0, fpsAcc = 0, fpsN = 0, checked = 0;
  function loop(now) {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (!enabled || document.hidden) return;
    if (reduce && !needs) return;
    t += dt;
    frame(t, dt);
    needs = false;
    if (composer) composer.render(); else renderer.render(scene, camera);
    if (onFirstFrame) { const cb = onFirstFrame; onFirstFrame = null; cb(); }
    // adapt once or twice: if the frame rate is poor, drop resolution, then bloom and shadows
    if (!reduce && checked < 3) {
      if (busy > 0 || now - lastBusy < 1500) { fpsAcc = 0; fpsN = 0; } // don't judge the GPU while places are being built
      fpsAcc += dt; fpsN++;
      if (fpsAcc > 3) {
        const fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; checked++;
        if (checked === 3 && fps < 20) { enabled = false; onTooSlow(); return; }
        if (fps < 40) {
          if (dprCap > 1) { dprCap = 1; resize(); }
          else { if (composer) { composer = null; } renderer.shadowMap.enabled = false; sky.sun.castShadow = false; scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; }); }
        }
      }
    }
  }

  let lastScroll = 0, far = null;
  const onScroll = () => { needs = true; lastScroll = performance.now(); };
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); enabled = false; onTooSlow(); });
  const onMove = (e) => { mx = (e.clientX / W - 0.5) * 2; my = (e.clientY / H - 0.5) * 2; };
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', resize);
  if (!reduce) addEventListener('pointermove', onMove, { passive: true });
  const ro = 'ResizeObserver' in window ? new ResizeObserver(() => { measure(); needs = true; }) : null;
  if (ro) ro.observe(document.body);

  // first region before the first frame, the next ones in order in the background
  resize();
  onStatus('loading');
  await buildRegion(0);
  buildPaths();
  try {
    far = createFar({ box: new THREE.Box2().setFromPoints(TS.map((p) => new THREE.Vector2(p.x, p.z))), trailDist, heightAt, baseH, stages: stageW, high, groundTex: grassD, cards: flora && flora.farTrees ? flora.farTrees(ctx) : null });
    scene.add(far.group);
    S.forEach((st, k) => refreshFar(k));
  } catch (e) { console.warn('[forest] far', e); }
  raf = requestAnimationFrame(loop);
  // build forward in order, only as far as needed (current place + 2), yielding to the browser in between
  (async () => {
    for (let k = 1; k < N; k++) {
      // everything gets built in order; regions near the camera first come naturally, the rest follow with pauses
      await new Promise((r) => setTimeout(r, k === 1 ? 1200 : 60));
      // regions far ahead are built only while the visitor isn't scrolling (building blocks the page briefly)
      while (!enabled || (k > want + 1 && performance.now() - lastScroll < 900)) await new Promise((r) => setTimeout(r, 250));
      onStatus(k > want ? 'ready' : 'loading'); await idle(); await buildRegion(k); buildPaths();
    }
    onStatus('ready');
  })();

  return {
    setEnabled(v) { enabled = !!v; if (enabled) { last = performance.now(); measure(); needs = true; } },
    get u() { return curU; },
    dispose() { cancelAnimationFrame(raf); removeEventListener('scroll', onScroll); removeEventListener('resize', resize); removeEventListener('pointermove', onMove); ro && ro.disconnect(); renderer.dispose(); },
  };
}
