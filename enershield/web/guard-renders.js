// Line-art 3D renders of what each of the five Guards watches (test page, guard-renders.html).
// Look: a technical line drawing in neon gold. Silhouettes and creases come from a screen-space pass over a depth
// render (so curved parts get true outlines and hidden lines are removed); fine seams are explicit gold lines
// depth-tested against the same solids; moving parts glow; bloom gives the neon.
// Per frame: (1) solids -> depth (layer 1), (2) solids as depth-only occluders + lines + glow (layer 0),
// (3) composite: background gradient + faint fill + edges + (2), (4) bloom, (5) output.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const { PI, sin, cos } = Math;
const EMBED_Q = new URLSearchParams(location.search).has("embed");    // known before the renderer is made
const BG_TOP = new THREE.Color("#22292d"), BG_BOT = new THREE.Color("#181c20");   // bento surface over #15191c
const GOLD = new THREE.Color("#ffb636");                                           // linear after Color.set
const SOLID = 1;                                                                   // layer of the depth pass

// ---------------- materials and small builders
const occluder = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide,
                                               polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
const depthMat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
const lineMats = new Map();
const lineMat = (k = 0.85) => {
  if (!lineMats.has(k)) lineMats.set(k, new THREE.LineBasicMaterial({ color: GOLD.clone().multiplyScalar(k), toneMapped: false }));
  return lineMats.get(k);
};
const glowMat = (k = 1, opacity = 1) => new THREE.MeshBasicMaterial({
  color: GOLD.clone().multiplyScalar(k), transparent: true, opacity, blending: THREE.AdditiveBlending,
  depthWrite: false, toneMapped: false, side: THREE.DoubleSide });

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const rbox = (w, h, d, r = 0.03) => new RoundedBoxGeometry(w, h, d, 2, r);
const cyl = (r, h, seg = 32, r2 = r, open = false) => new THREE.CylinderGeometry(r2, r, h, seg, 1, open);
const X = [0, 0, PI / 2], Z = [PI / 2, 0, 0];         // rotations that lay a y-axis cylinder along x / along z

// A solid: invisible itself (depth only), outlined by the screen-space pass. `edges` adds crisp crease lines
// (EdgesGeometry) for seams the screen-space pass can't see, e.g. a door face flush with its frame.
function part(geo, parent, p = [0, 0, 0], r = [0, 0, 0], edges = 0) {
  const m = new THREE.Mesh(geo, occluder);
  m.position.set(...p); m.rotation.set(...r);
  m.layers.enable(SOLID); m.renderOrder = -1;           // occluders first, so lines behind them are hidden
  if (edges) m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), lineMat(edges)));
  parent.add(m);
  return m;
}
function glow(geo, parent, p = [0, 0, 0], r = [0, 0, 0], k = 1.4, opacity = 1) {
  const m = new THREE.Mesh(geo, glowMat(k, opacity));
  m.position.set(...p); m.rotation.set(...r);
  parent.add(m);
  return m;
}
function line(points, parent, k = 0.85, loop = false) {
  const g = new THREE.BufferGeometry().setFromPoints(points);
  const l = loop ? new THREE.LineLoop(g, lineMat(k)) : new THREE.Line(g, lineMat(k));
  parent.add(l);
  return l;
}
function segs(pairs, parent, k = 0.85) {           // [[a, b], ...] -> one LineSegments
  const g = new THREE.BufferGeometry().setFromPoints(pairs.flat());
  const l = new THREE.LineSegments(g, lineMat(k));
  parent.add(l);
  return l;
}
// circle points in the plane normal to `axis` ('x' | 'y' | 'z')
function circle(r, axis = "y", c = V(0, 0, 0), n = 48, a0 = 0, a1 = 2 * PI) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (a1 - a0) * i / n, u = r * cos(a), v = r * sin(a);
    pts.push(axis === "x" ? V(c.x, c.y + u, c.z + v) : axis === "z" ? V(c.x + u, c.y + v, c.z) : V(c.x + u, c.y, c.z + v));
  }
  return pts;
}
function boltCircle(parent, n, R, r, len, axis, c) {       // bolt heads around a flange
  for (let i = 0; i < n; i++) {
    const a = 2 * PI * i / n, u = R * cos(a), v = R * sin(a);
    const p = axis === "x" ? [c.x, c.y + u, c.z + v] : axis === "z" ? [c.x + u, c.y + v, c.z] : [c.x + u, c.y, c.z + v];
    part(cyl(r, len, 6), parent, p, axis === "x" ? X : axis === "z" ? Z : [0, 0, 0]);
  }
}
function tube(points, r, parent, seg = 64) {
  const curve = new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.2);
  part(new THREE.TubeGeometry(curve, seg, r, 12, false), parent);
  return curve;
}
// floor grid fading out from the centre (each 0.5 m cell edge its own segment, so the fade is per segment)
function floorGrid(parent, R = 5, step = 0.5, k = 0.16) {
  if (EMBED_Q) return;                                    // in a home page tile: just the machine, no floor
  const pos = [], col = [];
  const push = (a, b) => {
    for (const p of [a, b]) {
      const f = Math.max(0, 1 - Math.hypot(p.x, p.z) / R) ** 2 * k;
      pos.push(p.x, 0, p.z); col.push(GOLD.r * f, GOLD.g * f, GOLD.b * f);
    }
  };
  for (let i = -R; i < R; i += step) for (let j = -R; j <= R; j += step) {
    push(V(i, 0, j), V(i + step, 0, j)); push(V(j, 0, i), V(j, 0, i + step));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  parent.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false })));
}
// a round dial with ticks over `sweep` radians and a glowing needle (returned, rotate it about its local z)
function dial(parent, p, r, rot, sweep = 1.5 * PI) {
  const g = new THREE.Group(); g.position.set(...p); g.rotation.set(...rot); parent.add(g);
  part(cyl(r, 0.04, 40), g, [0, 0, -0.02], Z);
  line(circle(r * 1.02, "z", V(0, 0, 0.002), 48), g, 0.9);
  const ticks = [], a0 = PI / 2 + sweep / 2;
  for (let i = 0; i <= 10; i++) {
    const a = a0 - sweep * i / 10, l = i % 5 ? 0.82 : 0.7;
    ticks.push([V(r * 0.92 * cos(a), r * 0.92 * sin(a), 0.003), V(r * l * cos(a), r * l * sin(a), 0.003)]);
  }
  segs(ticks, g, 0.75);
  const needle = new THREE.Group(); needle.position.z = 0.006; g.add(needle);
  line([V(0, -r * 0.12, 0), V(0, r * 0.8, 0)], needle, 1.6);
  glow(new THREE.CircleGeometry(r * 0.07, 16), needle, [0, 0, 0.001], [0, 0, 0], 1.2);
  needle.userData = { a0, sweep };
  return needle;
}
const setNeedle = (n, f) => { n.rotation.z = (n.userData.a0 - PI / 2) - n.userData.sweep * f; };
function handwheel(parent, p, r, axis = "y") {
  const g = new THREE.Group(); g.position.set(...p); parent.add(g);
  const rot = axis === "y" ? [PI / 2, 0, 0] : axis === "x" ? [0, PI / 2, 0] : [0, 0, 0];
  part(new THREE.TorusGeometry(r, r * 0.09, 8, 40), g, [0, 0, 0], rot);
  const sp = [];
  for (let i = 0; i < 4; i++) {
    const a = i * PI / 2 + PI / 4, u = r * cos(a), v = r * sin(a);
    sp.push([V(0, 0, 0), axis === "y" ? V(u, 0, v) : axis === "x" ? V(0, u, v) : V(u, v, 0)]);
  }
  segs(sp, g, 0.8);
  return g;
}

// soft dot sprite for wisps
const dot = (() => {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const x = c.getContext("2d"), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.35, "rgba(255,255,255,.45)"); gr.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();
// rising wisps: `n` particles from `origin`, each living `life` s, rising `rise` m with sideways drift
function wisps(parent, origin, { n = 120, life = 6, rise = 2, drift = V(0.3, 0, 0), spread = 0.25, size = 0.16, k = 0.5 } = {}) {
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), seed = Array.from({ length: n }, () => Math.random());
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  const pts = new THREE.Points(g, new THREE.PointsMaterial({ size, map: dot, vertexColors: true, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, toneMapped: false }));
  pts.frustumCulled = false;
  parent.add(pts);
  return (t) => {
    for (let i = 0; i < n; i++) {
      const s = seed[i], u = ((t / life + s) % 1), w = 1 + u * 3;
      const wob = sin(t * 0.9 + s * 40) * spread * u, wob2 = cos(t * 0.7 + s * 23) * spread * u;
      pos[i * 3] = origin.x + drift.x * u * rise + wob + (s - 0.5) * 0.06;
      pos[i * 3 + 1] = origin.y + u * rise;
      pos[i * 3 + 2] = origin.z + drift.z * u * rise + wob2 + ((s * 7) % 1 - 0.5) * 0.06;
      const f = k * sin(PI * Math.min(1, u * 1.3)) / w;
      col[i * 3] = GOLD.r * f; col[i * 3 + 1] = GOLD.g * f; col[i * 3 + 2] = GOLD.b * f + 0.02 * f;
    }
    g.attributes.position.needsUpdate = true; g.attributes.color.needsUpdate = true;
  };
}
// glowing pulses running along a curve
function pulses(parent, curve, n = 3, r = 0.035, speed = 0.18, k = 2.2) {
  const ms = Array.from({ length: n }, () => glow(new THREE.SphereGeometry(r, 12, 8), parent, [0, 0, 0], [0, 0, 0], k));
  const off = Math.random();
  return (t) => { for (let i = 0; i < n; i++) curve.getPointAt((t * speed + off + i / n) % 1, ms[i].position); };
}

// ---------------- MachineGuard: motor + centrifugal pump set
function machineGuard() {
  const g = new THREE.Group(), tick = [];
  floorGrid(g);
  const cy = 0.78;                                                     // shaft centre height
  part(box(3.5, 0.12, 1.3), g, [0.1, 0.06, 0], [0, 0, 0], 0.5);        // grout plinth
  part(box(3.3, 0.12, 1.1), g, [0.1, 0.18, 0], [0, 0, 0], 0.7);        // baseplate
  for (const x of [-1.45, 0.05, 1.6]) for (const z of [-0.45, 0.45]) {
    part(cyl(0.05, 0.04, 6), g, [x, 0.26, z]); part(cyl(0.022, 0.1, 10), g, [x, 0.3, z]);
  }
  // TEFC motor
  const mx = -0.78;
  part(cyl(0.36, 1.0, 48), g, [mx, cy, 0], X);
  for (let i = 0; i < 20; i++) {                                       // axial cooling ribs, none between the feet
    const a = 2 * PI * i / 20;
    if (cos(a) < -0.55) continue;
    part(box(0.92, 0.055, 0.022), g, [mx, cy + 0.385 * cos(a), 0.385 * sin(a)], [a, 0, 0]);
  }
  for (const x of [mx - 0.3, mx + 0.3]) part(box(0.2, 0.2, 0.66), g, [x, 0.34, 0], [0, 0, 0], 0.6);   // feet
  part(cyl(0.35, 0.08, 48), g, [mx + 0.54, cy, 0], X);                 // drive-end shield
  part(cyl(0.13, 0.07, 32), g, [mx + 0.61, cy, 0], X);                 // bearing cap
  part(cyl(0.35, 0.07, 48), g, [mx - 0.535, cy, 0], X);                // non-drive-end shield
  part(cyl(0.405, 0.34, 48, 0.405, true), g, [mx - 0.74, cy, 0], X);   // fan cowl, open: the fan shows
  const cowlEnd = mx - 0.91, grille = [];
  for (const r of [0.1, 0.18, 0.26, 0.34]) line(circle(r, "x", V(cowlEnd, cy, 0), 48), g, 0.7);
  for (let i = 0; i < 16; i++) {
    const a = 2 * PI * i / 16;
    grille.push([V(cowlEnd, cy + 0.06 * cos(a), 0.06 * sin(a)), V(cowlEnd, cy + 0.4 * cos(a), 0.4 * sin(a))]);
  }
  segs(grille, g, 0.7);
  line(circle(0.405, "x", V(cowlEnd, cy, 0), 64), g, 1.0);
  const fan = new THREE.Group(); fan.position.set(mx - 0.66, cy, 0); g.add(fan);
  part(cyl(0.07, 0.1, 24), fan, [0, 0, 0], X);
  for (let i = 0; i < 9; i++) {
    const a = 2 * PI * i / 9, b = part(box(0.11, 0.27, 0.02), fan, [0, 0.21 * cos(a), 0.21 * sin(a)], [a, 0, 0]);
    b.rotateY(0.45);
  }
  // terminal box, lifting eye, nameplate, conduit
  part(box(0.3, 0.07, 0.34), g, [mx + 0.05, cy + 0.39, 0], [0, 0, 0], 0.6);
  part(box(0.34, 0.18, 0.36), g, [mx + 0.05, cy + 0.52, 0], [0, 0, 0], 0.9);
  part(box(0.37, 0.025, 0.39), g, [mx + 0.05, cy + 0.62, 0], [0, 0, 0], 0.9);
  part(cyl(0.035, 0.08, 16), g, [mx + 0.05, cy + 0.5, 0.21], Z);
  tube([V(mx + 0.05, cy + 0.5, 0.25), V(mx + 0.05, cy + 0.44, 0.36), V(mx + 0.05, 0.6, 0.58), V(mx + 0.05, 0.26, 0.6)], 0.024, g);
  part(new THREE.TorusGeometry(0.06, 0.015, 8, 24), g, [mx - 0.32, cy + 0.42, 0]);
  part(box(0.22, 0.12, 0.01), g, [mx - 0.15, cy, 0.392], [0, 0, 0], 0.8);
  // vibration sensor node (magnet base) on the drive-end bearing, LED pulsing
  part(cyl(0.035, 0.03, 16), g, [mx + 0.56, cy + 0.36, 0]);
  part(rbox(0.11, 0.07, 0.09, 0.012), g, [mx + 0.56, cy + 0.41, 0], [0, 0, 0], 0.9);
  const led = glow(new THREE.SphereGeometry(0.012, 10, 8), g, [mx + 0.56, cy + 0.42, 0.047], [0, 0, 0], 2.5);
  tube([V(mx + 0.5, cy + 0.42, 0), V(mx + 0.3, cy + 0.5, 0.05), V(mx + 0.12, cy + 0.53, 0.1)], 0.01, g, 24);
  // shaft + flexible coupling (rotating) under an open mesh guard
  const rot = new THREE.Group(); rot.position.set(0, cy, 0); g.add(rot);
  part(cyl(0.045, 0.62, 24), rot, [-0.08, 0, 0], X);
  for (const s of [-1, 1]) {
    part(cyl(0.13, 0.1, 32), rot, [s * 0.065, 0, 0], X);
    for (let i = 0; i < 6; i++) {
      const a = 2 * PI * i / 6;
      part(cyl(0.017, 0.035, 6), rot, [s * 0.13, 0.09 * cos(a), 0.09 * sin(a)], X);
    }
    part(box(0.012, 0.03, 0.02), rot, [s * 0.065, 0.135, 0]);         // keyway marker
  }
  const gd = [];
  for (const x of [-0.24, 0.24]) {
    const arc = circle(0.24, "x", V(x, cy, 0), 24, -PI / 2, PI / 2);  // upper half, z from -r to r
    for (let i = 0; i < arc.length - 1; i++) gd.push([arc[i], arc[i + 1]]);
  }
  for (let i = 0; i <= 12; i++) {
    const a = -PI / 2 + PI * i / 12;
    gd.push([V(-0.24, cy + 0.24 * sin(a + PI / 2), 0.24 * cos(a + PI / 2)), V(0.24, cy + 0.24 * sin(a + PI / 2), 0.24 * cos(a + PI / 2))]);
  }
  for (const z of [-0.24, 0.24]) gd.push([V(-0.24, cy, z), V(-0.24, 0.24, z)], [V(0.24, cy, z), V(0.24, 0.24, z)]);
  segs(gd, g, 0.55);
  // pump: bearing frame, volute, nozzles, flanges
  part(cyl(0.14, 0.5, 32), g, [0.5, cy, 0], X);
  part(cyl(0.18, 0.06, 32), g, [0.3, cy, 0], X);
  part(cyl(0.18, 0.06, 32), g, [0.72, cy, 0], X);
  part(box(0.34, 0.4, 0.4), g, [0.5, 0.44, 0], [0, 0, 0], 0.6);
  glow(new THREE.CircleGeometry(0.025, 16), g, [0.5, cy - 0.02, 0.141], [0, 0, 0], 0.7);   // oil sight glass
  const vx = 1.02;
  part(cyl(0.4, 0.07, 48), g, [vx - 0.17, cy, 0], X);                 // back cover
  part(cyl(0.45, 0.26, 48), g, [vx, cy, 0], X);                       // casing
  part(cyl(0.48, 0.04, 48), g, [vx - 0.11, cy, 0], X);
  boltCircle(g, 14, 0.46, 0.018, 0.05, "x", V(vx - 0.14, cy, 0));
  part(box(0.24, 0.14, 0.62), g, [vx, 0.31, 0], [0, 0, 0], 0.7);      // casing foot
  part(cyl(0.12, 0.56, 32), g, [vx, cy + 0.6, 0.25]);                 // tangential discharge
  part(cyl(0.2, 0.045, 40), g, [vx, cy + 0.9, 0.25]);
  boltCircle(g, 8, 0.165, 0.016, 0.06, "y", V(vx, cy + 0.93, 0.25));
  part(cyl(0.14, 0.3, 32), g, [vx + 0.28, cy, 0], X);                 // suction nozzle
  part(cyl(0.21, 0.045, 40), g, [vx + 0.45, cy, 0], X);
  boltCircle(g, 8, 0.17, 0.016, 0.06, "x", V(vx + 0.48, cy, 0));
  part(cyl(0.14, 0.7, 32), g, [vx + 0.84, cy, 0], X);                 // suction pipe
  part(box(0.12, cy - 0.24, 0.12), g, [vx + 1.0, (cy + 0.1) / 2 + 0.06, 0], [0, 0, 0], 0.5);
  // discharge: spool, elbow, gate valve with handwheel, pressure gauge
  part(cyl(0.12, 0.35, 32), g, [vx, cy + 1.1, 0.25]);
  const el = new THREE.CatmullRomCurve3([V(vx, cy + 1.27, 0.25), V(vx, cy + 1.45, 0.25), V(vx + 0.12, cy + 1.58, 0.25), V(vx + 0.35, cy + 1.6, 0.25)]);
  part(new THREE.TubeGeometry(el, 24, 0.12, 24, false), g);
  part(cyl(0.2, 0.045, 40), g, [vx + 0.38, cy + 1.6, 0.25], X);
  part(box(0.26, 0.3, 0.3), g, [vx + 0.55, cy + 1.6, 0.25], [0, 0, 0], 0.85);          // valve body
  part(cyl(0.2, 0.045, 40), g, [vx + 0.72, cy + 1.6, 0.25], X);
  part(cyl(0.07, 0.3, 24), g, [vx + 0.55, cy + 1.9, 0.25]);                             // bonnet
  part(cyl(0.015, 0.25, 8), g, [vx + 0.55, cy + 2.15, 0.25]);
  handwheel(g, [vx + 0.55, cy + 2.22, 0.25], 0.15, "y");
  part(cyl(0.12, 0.4, 32), g, [vx + 0.95, cy + 1.6, 0.25], X);
  part(cyl(0.2, 0.045, 40), g, [vx + 1.15, cy + 1.6, 0.25], X);
  boltCircle(g, 8, 0.165, 0.016, 0.06, "x", V(vx + 1.18, cy + 1.6, 0.25));
  const gauge = dial(g, [vx + 0.0, cy + 1.05, 0.45], 0.09, [0, 0, 0]);
  part(cyl(0.015, 0.1, 8), g, [vx, cy + 1.05, 0.39], Z);
  tick.push((t) => {
    const w = t * 14;
    rot.rotation.x = w; fan.rotation.x = w;
    led.material.opacity = 0.35 + 0.65 * (0.5 + 0.5 * sin(t * 4));
    setNeedle(gauge, 0.58 + 0.02 * sin(t * 3.1) + 0.01 * sin(t * 11));
  });
  return { group: g, tick, view: { target: V(0.25, 1.0, 0), dist: 7.2, az: 0.62 },
           name: "MachineGuard", text: "Motor and pump set: vibration, current and winding temperature. <b>Moving:</b> shaft, coupling and cooling fan turning; sensor LED." };
}

// ---------------- ElectroGuard: MCC panel row + distribution transformer
function electroGuard() {
  const g = new THREE.Group(), tick = [];
  floorGrid(g, 6);
  const n = 5, cw = 0.8, step = 0.82, x0 = -1.2;
  part(box(n * step + 0.04, 0.1, 0.64), g, [x0 + 2 * step, 0.05, 0], [0, 0, 0], 0.6);    // plinth
  const needles = [];
  for (let i = 0; i < n; i++) {
    const x = x0 + i * step;
    part(box(cw, 2.1, 0.6), g, [x, 1.15, 0], [0, 0, 0], 0.55);                          // cabinet
    part(box(cw - 0.06, 0.6, 0.02), g, [x, 1.86, 0.31], [0, 0, 0], 0.9);                // instrument door
    part(box(cw - 0.06, 1.38, 0.02), g, [x, 0.84, 0.31], [0, 0, 0], 0.9);               // feeder door
    for (const y of [1.65, 2.05, 0.4, 0.84, 1.28]) part(cyl(0.012, 0.06, 8), g, [x - cw / 2 + 0.02, y, 0.32]);   // hinges
    part(box(0.03, 0.2, 0.03), g, [x + cw / 2 - 0.08, 1.05, 0.335], [0, 0, 0], 0.8);      // door handle
    for (const [dx, f] of [[-0.14, 0.4 + 0.12 * i], [0.14, 0.62]]) {                     // ammeter, voltmeter
      part(box(0.2, 0.2, 0.03), g, [x + dx, 1.92, 0.33], [0, 0, 0], 0.9);
      const nd = dial(g, [x + dx, 1.9, 0.35], 0.075, [0, 0, 0], PI / 2);
      needles.push([nd, f, i * 1.3 + dx * 5]);
    }
    for (let k = 0; k < 3; k++) {                                                        // R Y B lamps
      part(cyl(0.022, 0.03, 16), g, [x - 0.12 + k * 0.12, 1.68, 0.335], Z);
      glow(new THREE.CircleGeometry(0.018, 16), g, [x - 0.12 + k * 0.12, 1.68, 0.351], [0, 0, 0], 1.0 + 0.3 * k);
    }
    // feeder MCCB operating handle + rating label + louvres
    part(box(0.16, 0.24, 0.04), g, [x, 1.25, 0.335], [0, 0, 0], 0.9);
    part(box(0.03, 0.12, 0.05), g, [x, 1.28, 0.37], [0.3, 0, 0], 0.9);
    part(box(0.26, 0.07, 0.005), g, [x, 1.03, 0.322], [0, 0, 0], 0.6);
    for (let k = 0; k < 6; k++) part(box(cw - 0.22, 0.018, 0.035), g, [x, 0.3 + k * 0.06, 0.33], [-0.5, 0, 0], 0.7);
    part(box(cw - 0.1, 0.03, 0.5), g, [x, 2.215, 0], [0, 0, 0], 0.6);                   // gland plate
  }
  // ladder cable tray above the row, on drop rods
  const ty = 2.85, tx0 = x0 - 0.5, tx1 = 3.1, tL = tx1 - tx0, tc = (tx0 + tx1) / 2;
  for (const z of [-0.28, 0.28]) part(box(tL, 0.09, 0.02), g, [tc, ty, z], [0, 0, 0], 0.8);
  for (let x = tx0 + 0.15; x < tx1; x += 0.3) part(box(0.035, 0.02, 0.56), g, [x, ty - 0.035, 0], [0, 0, 0], 0.6);
  for (let x = tx0 + 0.3; x < tx1; x += 1.2) for (const z of [-0.3, 0.3]) part(cyl(0.008, 0.6, 6), g, [x, ty + 0.33, z]);
  // transformer
  const T = V(4.15, 0, -0.1);
  part(box(1.5, 0.16, 1.1), g, [T.x, 0.08, T.z], [0, 0, 0], 0.7);                       // skid
  part(box(1.2, 1.3, 0.85), g, [T.x, 0.81, T.z], [0, 0, 0], 0.6);                       // tank
  part(box(1.28, 0.06, 0.93), g, [T.x, 1.49, T.z], [0, 0, 0], 0.8);                     // cover
  for (const s of [-1, 1]) {                                                             // radiator banks
    for (let k = 0; k < 9; k++) part(box(0.05, 1.0, 0.32), g, [T.x - 0.48 + k * 0.12, 0.85, T.z + s * 0.6], [0, 0, 0], 0.55);
    for (const y of [0.32, 1.38]) part(cyl(0.035, 1.05, 12), g, [T.x, y, T.z + s * 0.6], X);
  }
  for (let k = 0; k < 3; k++) {                                                          // HV bushings
    const bx = T.x - 0.35 + k * 0.35, bz = T.z + 0.15;
    part(cyl(0.07, 0.08, 20), g, [bx, 1.56, bz]);
    for (let s = 0; s < 6; s++) part(cyl(s % 2 ? 0.05 : 0.085, 0.045, 24), g, [bx, 1.62 + s * 0.05, bz]);
    part(cyl(0.025, 0.12, 12), g, [bx, 1.98, bz]);
  }
  for (let k = 0; k < 4; k++) part(cyl(0.04, 0.22, 16), g, [T.x - 0.38 + k * 0.25, 1.62, T.z - 0.28]);   // LV bushings
  part(cyl(0.18, 0.95, 32), g, [T.x - 0.1, 1.98, T.z - 0.3], X);                          // conservator
  for (const s of [-1, 1]) part(box(0.05, 0.3, 0.05), g, [T.x - 0.1 + s * 0.35, 1.66, T.z - 0.3]);
  tube([V(T.x + 0.2, 1.98, T.z - 0.3), V(T.x + 0.3, 1.8, T.z - 0.25), V(T.x + 0.35, 1.53, T.z - 0.2)], 0.025, g, 16);
  part(box(0.3, 0.55, 0.62), g, [T.x - 0.76, 1.05, T.z], [0, 0, 0], 0.8);                 // LV cable box
  part(box(0.24, 0.32, 0.005), g, [T.x, 0.95, T.z + 0.428], [0, 0, 0], 0.8);              // danger plate
  line([V(T.x + 0.02, 1.07, T.z + 0.432), V(T.x - 0.04, 0.95, T.z + 0.432), V(T.x + 0.04, 0.96, T.z + 0.432), V(T.x - 0.02, 0.83, T.z + 0.432)], g, 1.4);
  // cables: from the LV box up to the tray, along it, down into each panel; current pulses run along them
  for (let i = 0; i < n; i++) {
    const x = x0 + i * step, z = -0.16 + i * 0.08;
    const pts = [V(T.x - 0.76, 1.33, T.z + z * 0.6), V(T.x - 0.8, 2.0, z), V(tx1 - 0.2, ty + 0.06, z), V(x + 0.3, ty + 0.06, z),
                 V(x + 0.04, ty - 0.1, z), V(x, 2.25, z)];
    const curve = tube(pts, 0.022, g, 160);
    tick.push(pulses(g, curve, 3, 0.03, 0.14 + 0.02 * i));
  }
  tick.push((t) => needles.forEach(([nd, f, ph]) => setNeedle(nd, f + 0.05 * sin(t * 1.7 + ph) + 0.02 * sin(t * 7 + ph))));
  return { group: g, tick, view: { target: V(1.4, 1.4, 0), dist: 10.6, az: 0.5 },
           name: "ElectroGuard", text: "Motor control panels and their transformer: voltage, current, power quality, panel temperature. <b>Moving:</b> meter needles and current pulses along the cables." };
}

// ---------------- ProcessGuard: fire-tube shell boiler
function processGuard() {
  const g = new THREE.Group(), tick = [];
  floorGrid(g, 6.5);
  const R = 1.0, L = 4.0, cy = 1.5;
  for (const x of [-1.25, 1.25]) {                                                          // saddles
    part(box(0.36, 0.62, 1.7), g, [x, 0.31, 0], [0, 0, 0], 0.6);
    part(box(0.5, 0.05, 1.9), g, [x, 0.025, 0], [0, 0, 0], 0.6);
  }
  part(cyl(R, L, 128), g, [0, cy, 0], X);                                                    // shell
  for (let i = -2; i <= 2; i++) line(circle(R + 0.004, "x", V(i * 0.8, cy, 0), 96), g, 0.6, true);   // cladding bands
  for (const a of [0.55, 2.6]) line([V(-L / 2, cy + (R + 0.004) * cos(a), (R + 0.004) * sin(a)), V(L / 2, cy + (R + 0.004) * cos(a), (R + 0.004) * sin(a))], g, 0.35);   // lagging seams
  part(cyl(R + 0.03, 0.06, 64), g, [L / 2 + 0.03, cy, 0], X);                               // front plate
  part(cyl(R + 0.03, 0.06, 64), g, [-L / 2 - 0.03, cy, 0], X);                              // rear plate
  // front: furnace door with bolt ring + burner
  const fx = L / 2 + 0.06;
  const fy = cy - 0.3;                                                                      // furnace centre
  part(cyl(0.42, 0.08, 48), g, [fx + 0.04, fy, 0], X);
  boltCircle(g, 16, 0.37, 0.02, 0.05, "x", V(fx + 0.09, fy, 0));
  part(cyl(0.42, 0.06, 48), g, [fx + 0.03, cy + 0.55, 0], X);                               // smokebox door
  for (const z of [-0.3, 0.3]) part(box(0.08, 0.06, 0.12), g, [fx + 0.08, cy + 0.55, z], [0, 0, 0], 0.8);
  handwheel(g, [fx + 0.1, cy + 0.55, 0], 0.1, "x");
  part(box(0.5, 0.55, 0.5), g, [fx + 0.33, fy, 0], [0, 0, 0], 0.85);                 // burner housing
  part(cyl(0.15, 0.36, 32), g, [fx + 0.33, fy + 0.42, 0.05]);                                // blower motor
  part(cyl(0.17, 0.05, 32), g, [fx + 0.33, fy + 0.62, 0.05]);
  part(box(0.2, 0.14, 0.12), g, [fx + 0.33, fy, 0.31], [0, 0, 0], 0.8);              // flame window frame
  const flame = glow(new THREE.CircleGeometry(0.045, 20), g, [fx + 0.33, fy, 0.372], [0, 0, 0], 2.4);
  tube([V(fx + 0.33, fy - 0.28, -0.1), V(fx + 0.35, fy - 0.6, -0.1), V(fx + 0.6, 0.15, -0.1), V(fx + 1.0, 0.12, -0.1)], 0.03, g, 32);   // fuel line
  part(box(0.14, 0.12, 0.12), g, [fx + 0.36, fy - 0.55, -0.1], [0, 0, 0], 0.8);              // fuel valve
  // rear: reversal chamber box + stack with flanged joints and a rain cap
  part(box(0.55, 1.3, 1.25), g, [-L / 2 - 0.33, cy + 0.15, 0], [0, 0, 0], 0.65);
  const sx = -L / 2 - 0.33, top = 4.9;
  part(cyl(0.3, top - (cy + 0.8), 40), g, [sx, (top + cy + 0.8) / 2, 0]);
  for (let y = cy + 1.4; y < top; y += 1.1) part(cyl(0.34, 0.04, 40), g, [sx, y, 0]);
  part(new THREE.ConeGeometry(0.46, 0.3, 40, 1, true), g, [sx, top + 0.35, 0]);
  for (let k = 0; k < 3; k++) part(box(0.02, 0.2, 0.02), g, [sx + 0.28 * cos(k * 2.1), top + 0.1, 0.28 * sin(k * 2.1)]);
  tick.push(wisps(g, V(sx, top + 0.1, 0), { n: 140, life: 7, rise: 2.4, drift: V(0.5, 0, 0.12), spread: 0.35, size: 0.32, k: 0.4 }));
  // top fittings: steam stop valve + main steam pipe, two safety valves, manhole
  const tt = cy + R;
  part(cyl(0.16, 0.05, 32), g, [0.6, tt + 0.02, 0]);
  part(cyl(0.12, 0.3, 32), g, [0.6, tt + 0.2, 0]);
  part(cyl(0.16, 0.05, 32), g, [0.6, tt + 0.37, 0]);
  part(cyl(0.06, 0.3, 16), g, [0.6, tt + 0.55, 0]);
  handwheel(g, [0.6, tt + 0.74, 0], 0.18, "y");
  part(box(0.22, 0.2, 0.22), g, [0.6, tt + 0.28, -0.22], [0, 0, 0], 0.8);
  tube([V(0.6, tt + 0.28, -0.3), V(0.6, tt + 0.3, -0.7), V(0.6, tt + 0.62, -1.0), V(0.6, tt + 0.66, -1.9)], 0.09, g, 48);
  for (const x of [-0.45, -0.95]) {
    part(cyl(0.1, 0.18, 24), g, [x, tt + 0.1, 0]);
    part(cyl(0.07, 0.32, 24), g, [x, tt + 0.35, 0]);
    part(cyl(0.04, 0.14, 12), g, [x, tt + 0.58, 0]);
    line([V(x, tt + 0.62, 0), V(x + 0.28, tt + 0.5, 0)], g, 0.9);                          // lever
    part(cyl(0.05, 0.55, 16), g, [x, tt + 0.38, -0.2]);                                     // exhaust pipe
    part(cyl(0.12, 0.08, 24, 0.05), g, [x, tt + 0.7, -0.2]);
  }
  const mh = part(cyl(0.26, 0.06, 40), g, [1.45, tt + 0.02, 0]); mh.scale.z = 0.7;
  for (let k = 0; k < 10; k++) part(cyl(0.015, 0.05, 6), g, [1.45 + 0.22 * cos(k * PI / 5), tt + 0.06, 0.16 * sin(k * PI / 5)]);
  // water level gauge glass with protector rods; level bobs
  const gx = fx + 0.04, gz = 0.66;
  for (const y of [cy - 0.05, cy + 0.6]) {
    part(box(0.12, 0.08, 0.1), g, [gx, y, gz], [0, 0, 0], 0.85);
    part(cyl(0.012, 0.12, 8), g, [gx + 0.08, y, gz], X);
  }
  part(cyl(0.022, 0.58, 16, 0.022, true), g, [gx, cy + 0.275, gz]);
  segs([[V(gx + 0.04, cy, gz + 0.04), V(gx + 0.04, cy + 0.56, gz + 0.04)], [V(gx + 0.04, cy, gz - 0.04), V(gx + 0.04, cy + 0.56, gz - 0.04)]], g, 0.6);
  const water = glow(new THREE.CylinderGeometry(0.016, 0.016, 1, 12), g, [gx, cy, gz], [0, 0, 0], 1.6, 0.9);
  // pressure gauge on a pigtail siphon
  const pg = dial(g, [fx + 0.08, cy + 0.95, -0.55], 0.17, [0, PI / 2, 0]);
  part(new THREE.TorusGeometry(0.175, 0.018, 8, 48), g, [fx + 0.09, cy + 0.95, -0.55], [0, PI / 2, 0]);
  const helix = [];
  for (let i = 0; i <= 40; i++) { const a = i / 40 * 2 * PI * 1.5; helix.push(V(fx + 0.02 + 0.06 * cos(a), cy + 0.62 + i * 0.004, -0.55 + 0.06 * sin(a))); }
  part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(helix), 64, 0.012, 8), g);
  part(cyl(0.012, 0.18, 8), g, [fx + 0.06, cy + 0.82, -0.55]);
  // feed pump set + feed line with a check valve
  const P = V(1.3, 0, 1.8);
  part(box(1.3, 0.1, 0.5), g, [P.x, 0.05, P.z], [0, 0, 0], 0.7);
  part(cyl(0.18, 0.55, 32), g, [P.x - 0.25, 0.35, P.z], X);
  for (let i = 0; i < 12; i++) { const a = 2 * PI * i / 12; if (cos(a) > -0.5) part(box(0.5, 0.03, 0.012), g, [P.x - 0.25, 0.35 + 0.19 * cos(a), P.z + 0.19 * sin(a)], [a, 0, 0]); }
  part(cyl(0.2, 0.16, 32), g, [P.x + 0.3, 0.35, P.z], X);
  tube([V(P.x + 0.3, 0.55, P.z), V(P.x + 0.3, 0.9, P.z), V(P.x + 0.3, 1.0, P.z - 0.4), V(P.x + 0.3, 1.05, 0.95)], 0.045, g, 48);
  part(box(0.14, 0.14, 0.18), g, [P.x + 0.3, 0.98, P.z - 0.55], [0, 0, 0], 0.85);
  // ladder up the side
  for (const x of [-1.75, -1.35]) part(cyl(0.02, 2.6, 8), g, [x, 1.3, 1.15]);
  for (let y = 0.3; y < 2.6; y += 0.3) part(cyl(0.012, 0.4, 6), g, [-1.55, y, 1.15], X);
  // blowdown valve at the bottom rear
  tube([V(-1.6, cy - R + 0.02, 0.3), V(-1.6, 0.25, 0.5), V(-1.6, 0.2, 0.9)], 0.04, g, 24);
  part(box(0.14, 0.14, 0.14), g, [-1.6, 0.21, 0.75], [0, 0, 0], 0.85);
  tick.push((t) => {
    setNeedle(pg, 0.62 + 0.04 * sin(t * 0.6) + 0.008 * sin(t * 9));
    const lvl = 0.3 + 0.05 * sin(t * 0.8) + 0.012 * sin(t * 5.3);
    water.scale.y = lvl; water.position.y = cy + 0.01 + lvl / 2;
    flame.material.opacity = 0.55 + 0.35 * Math.abs(sin(t * 13) * sin(t * 7.7));
    flame.scale.setScalar(0.85 + 0.25 * Math.abs(sin(t * 9.1)));
  });
  return { group: g, tick, view: { target: V(0.3, 2.4, 0.3), dist: 15, az: 0.8 },
           name: "ProcessGuard", text: "Fire-tube steam boiler: pressure, drum level, steam temperature, feed flow. <b>Moving:</b> pressure needle, water level, burner flame, steam from the stack." };
}

// ---------------- AirGuard: solvent store with a gas detector
function airGuard() {
  const g = new THREE.Group(), tick = [];
  floorGrid(g, 6);
  part(box(6.4, 3.2, 0.2), g, [0.2, 1.6, -2.3], [0, 0, 0], 0.4);                             // back wall
  part(box(0.2, 3.2, 4.0), g, [-3.0, 1.6, -0.4], [0, 0, 0], 0.4);                            // side wall
  for (const x of [-1.2, 1.6]) part(box(0.3, 3.2, 0.12), g, [x, 1.6, -2.14], [0, 0, 0], 0.5); // pilasters
  // extraction fan in the back wall
  const F = V(0.25, 2.3, -2.12);
  for (const [w, h, dx, dy] of [[0.9, 0.08, 0, 0.41], [0.9, 0.08, 0, -0.41], [0.08, 0.9, 0.41, 0], [0.08, 0.9, -0.41, 0]])
    part(box(w, h, 0.22), g, [F.x + dx, F.y + dy, F.z], [0, 0, 0], 0.8);
  part(cyl(0.37, 0.2, 48, 0.37, true), g, [F.x, F.y, F.z - 0.02], Z);
  const fanW = new THREE.Group(); fanW.position.set(F.x, F.y, F.z - 0.04); g.add(fanW);
  part(cyl(0.07, 0.08, 24), fanW, [0, 0, 0], Z);
  for (let i = 0; i < 5; i++) { const a = 2 * PI * i / 5, b = part(box(0.11, 0.28, 0.015), fanW, [0.2 * cos(a + PI / 2), 0.2 * sin(a + PI / 2), 0], [0, 0, a]); b.rotateY(0.5); }
  for (const r of [0.12, 0.22, 0.32]) line(circle(r, "z", V(F.x, F.y, F.z + 0.12), 40), g, 0.6);
  const sp = []; for (let i = 0; i < 8; i++) { const a = i * PI / 4; sp.push([V(F.x, F.y, F.z + 0.12), V(F.x + 0.36 * cos(a), F.y + 0.36 * sin(a), F.z + 0.12)]); }
  segs(sp, g, 0.6);
  // louvred low-level vent in the side wall
  part(box(0.06, 0.5, 0.8), g, [-2.88, 0.45, -0.6], [0, 0, 0], 0.8);
  for (let k = 0; k < 6; k++) part(box(0.03, 0.015, 0.7), g, [-2.84, 0.27 + k * 0.07, -0.6], [0.5, 0, 0], 0.6);
  // drums on pallets
  function pallet(x, z) {
    for (let k = 0; k < 5; k++) part(box(1.2, 0.025, 0.15), g, [x, 0.13, z - 0.42 + k * 0.21], [0, 0, 0], 0.55);
    for (const s of [-0.5, 0, 0.5]) part(box(0.1, 0.1, 1.0), g, [x + s, 0.07, z], [0, 0, 0], 0.5);
    for (const s of [-0.4, 0, 0.4]) part(box(1.2, 0.02, 0.1), g, [x, 0.01, z + s], [0, 0, 0], 0.45);
  }
  const drums = [];
  function drum(x, z, open = false) {
    const y0 = 0.145;
    part(cyl(0.29, 0.88, 48), g, [x, y0 + 0.44, z]);
    for (const h of [0.29, 0.59, 0.86]) line(circle(0.293, "y", V(x, y0 + h, z), 64), g, 0.75, true);   // rolling hoops, chime
    part(cyl(0.035, 0.02, 16), g, [x + 0.16, y0 + 0.89, z]);
    if (!open) part(cyl(0.022, 0.02, 12), g, [x - 0.16, y0 + 0.89, z]);
    drums.push(V(x - 0.16, y0 + 0.9, z));
  }
  for (const [px, pz] of [[-1.85, -1.4], [-0.45, -1.4]]) {
    pallet(px, pz);
    for (const [dx, dz] of [[-0.3, -0.24], [0.3, -0.24], [-0.3, 0.24], [0.3, 0.24]]) drum(px + dx, pz + dz, px > -1 && dx > 0 && dz > 0);
  }
  // IBC tote: inner tank + tubular cage (lines, hidden behind the tank where it should be)
  const I = V(1.45, 0, -1.25);
  part(box(1.2, 0.15, 1.0), g, [I.x, 0.075, I.z], [0, 0, 0], 0.7);
  part(rbox(1.06, 0.94, 0.9, 0.07), g, [I.x, 0.64, I.z]);
  part(cyl(0.11, 0.06, 24), g, [I.x, 1.14, I.z]);
  part(cyl(0.05, 0.12, 16), g, [I.x, 0.3, I.z + 0.5], Z);
  part(box(0.12, 0.04, 0.04), g, [I.x, 0.36, I.z + 0.55], [0, 0, 0], 0.8);
  const cage = [], cw = 0.6, cd = 0.5, cyB = 0.16, cyT = 1.13;
  for (let k = 0; k <= 6; k++) {
    const x = I.x - cw + 2 * cw * k / 6;
    for (const z of [I.z - cd, I.z + cd]) cage.push([V(x, cyB, z), V(x, cyT, z)]);
  }
  for (let k = 0; k <= 5; k++) {
    const z = I.z - cd + 2 * cd * k / 5;
    for (const x of [I.x - cw, I.x + cw]) cage.push([V(x, cyB, z), V(x, cyT, z)]);
  }
  for (let k = 0; k <= 4; k++) {
    const y = cyB + (cyT - cyB) * k / 4;
    cage.push([V(I.x - cw, y, I.z - cd), V(I.x + cw, y, I.z - cd)], [V(I.x - cw, y, I.z + cd), V(I.x + cw, y, I.z + cd)],
              [V(I.x - cw, y, I.z - cd), V(I.x - cw, y, I.z + cd)], [V(I.x + cw, y, I.z - cd), V(I.x + cw, y, I.z + cd)]);
  }
  for (let k = 0; k <= 4; k++) cage.push([V(I.x - cw + 2 * cw * k / 4, cyT, I.z - cd), V(I.x - cw + 2 * cw * k / 4, cyT, I.z + cd)]);
  segs(cage, g, 0.7);
  // gas detector on a pole: base plate, pole, junction box, detector with sensor head and splash guard, LED
  const D = V(0.75, 0, 0.55);
  part(box(0.3, 0.02, 0.3), g, [D.x, 0.01, D.z], [0, 0, 0], 0.7);
  for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) part(cyl(0.015, 0.04, 6), g, [D.x + a * 0.11, 0.03, D.z + b * 0.11]);
  part(cyl(0.035, 2.1, 16), g, [D.x, 1.05, D.z]);
  part(box(0.16, 0.18, 0.1), g, [D.x, 1.0, D.z + 0.07], [0, 0, 0], 0.85);
  tube([V(D.x, 0.92, D.z + 0.1), V(D.x + 0.02, 0.5, D.z + 0.1), V(D.x + 0.05, 0.05, D.z + 0.12)], 0.015, g, 24);
  part(box(0.06, 0.06, 0.12), g, [D.x, 1.62, D.z + 0.06]);
  part(rbox(0.22, 0.28, 0.12, 0.02), g, [D.x, 1.62, D.z + 0.16], [0, 0, 0], 0.9);
  part(box(0.13, 0.08, 0.008), g, [D.x, 1.66, D.z + 0.222], [0, 0, 0], 1.0);              // display window
  part(cyl(0.04, 0.12, 24), g, [D.x, 1.42, D.z + 0.16]);                                   // sensor head
  part(cyl(0.05, 0.05, 24), g, [D.x, 1.34, D.z + 0.16]);                                   // splash guard
  for (let k = 0; k < 8; k++) { const a = k * PI / 4; line([V(D.x + 0.05 * cos(a), 1.32, D.z + 0.16 + 0.05 * sin(a)), V(D.x + 0.05 * cos(a), 1.36, D.z + 0.16 + 0.05 * sin(a))], g, 0.6); }
  const led = glow(new THREE.SphereGeometry(0.014, 10, 8), g, [D.x + 0.07, 1.55, D.z + 0.225], [0, 0, 0], 2.6);
  const halo = glow(new THREE.RingGeometry(0.02, 0.05, 32), g, [D.x + 0.07, 1.55, D.z + 0.227], [0, 0, 0], 1.0, 0.5);
  part(cyl(0.045, 0.1, 20), g, [D.x, 2.15, D.z]);                                          // beacon
  glow(new THREE.CylinderGeometry(0.038, 0.038, 0.06, 20), g, [D.x, 2.16, D.z], [0, 0, 0], 0.7, 0.6);
  // fire extinguisher on its wall bracket + FLAMMABLE sign
  part(box(0.12, 0.2, 0.04), g, [-2.89, 1.0, 0.6], [0, PI / 2, 0], 0.7);
  part(cyl(0.08, 0.5, 32), g, [-2.8, 0.75, 0.6]);
  part(new THREE.SphereGeometry(0.08, 24, 12, 0, 2 * PI, 0, PI / 2), g, [-2.8, 1.0, 0.6]);
  part(cyl(0.02, 0.08, 10), g, [-2.8, 1.1, 0.6]);
  tube([V(-2.8, 1.12, 0.62), V(-2.72, 1.05, 0.66), V(-2.71, 0.7, 0.68)], 0.01, g, 16);
  const S = V(-2.1, 1.9, -2.195);
  line([V(S.x, S.y + 0.28, S.z), V(S.x + 0.28, S.y, S.z), V(S.x, S.y - 0.28, S.z), V(S.x - 0.28, S.y, S.z)], g, 1.0, true);
  line([V(S.x, S.y - 0.14, S.z), V(S.x - 0.07, S.y - 0.02, S.z), V(S.x - 0.02, S.y + 0.02, S.z), V(S.x, S.y + 0.14, S.z),
        V(S.x + 0.03, S.y + 0.0, S.z), V(S.x + 0.07, S.y - 0.06, S.z), V(S.x, S.y - 0.14, S.z)], g, 1.2);
  // the leaking drum: wisps rise and drift toward the detector
  const leak = drums[drums.length - 1];
  tick.push(wisps(g, leak, { n: 150, life: 6.5, rise: 1.7, drift: V(0.55, 0, 0.75), spread: 0.3, size: 0.2, k: 0.45 }));
  tick.push((t) => {
    fanW.rotation.z = -t * 6;
    const p = 0.5 + 0.5 * sin(t * 3.2);
    led.material.opacity = 0.3 + 0.7 * p; halo.material.opacity = 0.15 + 0.45 * p; halo.scale.setScalar(0.8 + 0.6 * p);
  });
  return { group: g, tick, view: { target: V(-0.1, 1.0, -0.6), dist: 9.6, az: 0.2 },
           name: "AirGuard", text: "Solvent store: flammable gas, CO, H₂S, oxygen. <b>Moving:</b> vapour rising from an open drum, detector LED, extraction fan." };
}

// ---------------- VisionGuard: CCTV camera watching a worker at a conveyor
function person(parent) {
  const p = new THREE.Group(); parent.add(p);
  const legs = [];
  for (const s of [-1, 1]) {
    const leg = new THREE.Group(); leg.position.set(s * 0.1, 0.86, 0); p.add(leg);
    part(new THREE.CapsuleGeometry(0.075, 0.62, 4, 16), leg, [0, -0.4, 0]);
    part(box(0.12, 0.09, 0.26), leg, [0, -0.81, 0.04], [0, 0, 0], 0.7);                     // boot
    legs.push(leg);
  }
  part(box(0.36, 0.16, 0.22), p, [0, 0.92, 0], [0, 0, 0], 0.5);                              // hips
  part(new THREE.CapsuleGeometry(0.16, 0.34, 4, 20), p, [0, 1.25, 0]);                       // torso
  part(box(0.4, 0.46, 0.27), p, [0, 1.24, 0], [0, 0, 0], 0.9);                               // vest
  const stripes = new THREE.Group(); p.add(stripes);
  for (const y of [1.1, 1.3]) line([V(-0.205, y, 0.14), V(0.205, y, 0.14), V(0.205, y, -0.14), V(-0.205, y, -0.14)], stripes, 1.6, true);
  for (const s of [-1, 1]) {
    const arm = new THREE.Group(); arm.position.set(s * 0.26, 1.45, 0); p.add(arm);
    part(new THREE.CapsuleGeometry(0.055, 0.5, 4, 12), arm, [s * 0.03, -0.3, 0.02], [0.08, 0, s * 0.08]);
    legs.push(arm);
  }
  part(cyl(0.05, 0.08, 16), p, [0, 1.57, 0]);
  part(new THREE.SphereGeometry(0.105, 24, 16), p, [0, 1.7, 0]);                             // head
  part(new THREE.SphereGeometry(0.125, 32, 12, 0, 2 * PI, 0, PI / 2), p, [0, 1.74, 0]);      // helmet
  part(cyl(0.15, 0.012, 32), p, [0, 1.745, 0.02]);
  part(box(0.02, 0.04, 0.2), p, [0, 1.86, 0]);                                               // helmet ridge
  return { p, legs, stripes };
}
function visionGuard() {
  const g = new THREE.Group(), tick = [];
  floorGrid(g, 6.5);
  // conveyor: frame, legs, belt, end pulleys, drive, cartons
  const cz = -0.7, x0 = -3.0, x1 = 1.6, H = 0.85, L = x1 - x0, xc = (x0 + x1) / 2;
  part(box(L, 0.03, 0.62), g, [xc, H, cz], [0, 0, 0], 0.6);
  for (const s of [-1, 1]) part(box(L, 0.16, 0.05), g, [xc, H - 0.04, cz + s * 0.34], [0, 0, 0], 0.8);
  for (let x = x0 + 0.25; x <= x1 - 0.2; x += 1.1) {
    for (const s of [-1, 1]) part(box(0.06, H - 0.1, 0.06), g, [x, (H - 0.1) / 2, cz + s * 0.3], [0, 0, 0], 0.6);
    segs([[V(x, 0.15, cz - 0.3), V(x, H - 0.15, cz + 0.3)], [V(x, 0.2, cz - 0.3), V(x, 0.2, cz + 0.3)]], g, 0.5);
  }
  for (const x of [x0, x1]) part(cyl(0.09, 0.66, 24), g, [x, H - 0.06, cz], Z);
  part(box(0.4, 0.34, 0.36), g, [x0 - 0.3, H - 0.2, cz + 0.5], [0, 0, 0], 0.85);             // gearbox
  part(cyl(0.15, 0.4, 32), g, [x0 - 0.3, H - 0.2, cz + 0.88], Z);                             // motor
  for (let i = 0; i < 10; i++) { const a = 2 * PI * i / 10; part(box(0.012, 0.03, 0.36), g, [x0 - 0.3 + 0.16 * cos(a), H - 0.2 + 0.16 * sin(a), cz + 0.88], [0, 0, a]); }
  const cartons = [];
  for (let i = 0; i < 5; i++) cartons.push(part(box(0.42, 0.3, 0.38), g, [0, H + 0.165, cz], [0, 0, 0], 0.9));
  // danger zone at the head end: hatched floor rectangle
  const dz = [x0 - 0.6, x0 + 1.6, cz - 0.9, cz + 1.0], hatch = [];
  for (let u = 0; u < 4.2; u += 0.22) {
    const a = V(dz[0] + u, 0.005, dz[2]), b = V(dz[0] + u - 1.9, 0.005, dz[3]);
    const clip = (p, q) => {                                           // clip the hatch segment to the rectangle's x range
      const t0 = (dz[0] - p.x) / (q.x - p.x), t1 = (dz[1] - p.x) / (q.x - p.x);
      const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(1, Math.max(t0, t1));
      return hi > lo ? [p.clone().lerp(q, lo), p.clone().lerp(q, hi)] : null;
    };
    const c = clip(a, b); if (c) hatch.push(c);
  }
  segs(hatch, g, 0.28);
  line([V(dz[0], 0.006, dz[2]), V(dz[1], 0.006, dz[2]), V(dz[1], 0.006, dz[3]), V(dz[0], 0.006, dz[3])], g, 0.6, true);
  // pillar + bracket + pan/tilt bullet camera
  const P = V(2.4, 0, 1.0);
  part(box(0.36, 4.2, 0.36), g, [P.x, 2.1, P.z], [0, 0, 0], 0.5);
  part(box(0.04, 0.22, 0.16), g, [P.x - 0.2, 3.45, P.z], [0, 0, 0], 0.85);
  part(box(0.42, 0.05, 0.05), g, [P.x - 0.42, 3.45, P.z], [0, 0, 0], 0.85);
  part(cyl(0.045, 0.08, 20), g, [P.x - 0.62, 3.41, P.z]);
  const pan = new THREE.Group(); pan.position.set(P.x - 0.62, 3.36, P.z); g.add(pan);
  part(cyl(0.05, 0.05, 20), pan, [0, 0, 0]);
  const tilt = new THREE.Group(); tilt.position.y = -0.06; tilt.rotation.x = -0.75; pan.add(tilt);
  part(rbox(0.14, 0.14, 0.38, 0.02), tilt, [0, 0, -0.14], [0, 0, 0], 0.9);
  part(box(0.2, 0.012, 0.46), tilt, [0, 0.085, -0.17], [0, 0, 0], 0.9);
  part(cyl(0.048, 0.04, 24), tilt, [0, 0, -0.345], Z);
  glow(new THREE.RingGeometry(0.03, 0.045, 24), tilt, [0, 0, -0.367], [0, 0, 0], 1.1, 0.8);
  glow(new THREE.CircleGeometry(0.022, 20), tilt, [0, 0, -0.366], [0, 0, 0], 2.0, 0.9);
  tube([V(P.x - 0.6, 3.38, P.z + 0.02), V(P.x - 0.45, 3.5, P.z + 0.05), V(P.x - 0.21, 3.52, P.z + 0.06)], 0.01, g, 16);
  // view frustum: rays from the lens to where they hit the floor (rebuilt every frame as the camera pans)
  const HA = 0.4, VA = 0.26, corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => V(a * Math.tan(HA), b * Math.tan(VA), -1).normalize());
  const fg = new THREE.BufferGeometry(); fg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(18 * 3), 3));
  const fan = new THREE.Mesh(fg, glowMat(0.9, 0.04)); fan.frustumCulled = false; g.add(fan);
  const lg = new THREE.BufferGeometry(); lg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(16 * 3), 3));
  const rays = new THREE.LineSegments(lg, lineMat(1.3)); rays.frustumCulled = false; g.add(rays);
  const zoneMat = glowMat(1.0, 0.0), zone = new THREE.Mesh(new THREE.PlaneGeometry(dz[1] - dz[0], dz[3] - dz[2]), zoneMat);
  zone.rotation.x = -PI / 2; zone.position.set((dz[0] + dz[1]) / 2, 0.003, (dz[2] + dz[3]) / 2); g.add(zone);
  const w = person(g);
  const ringMat = glowMat(2.0, 0), ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.4, 48), ringMat);
  ring.rotation.x = -PI / 2; g.add(ring);
  const lens = V(), dir = V(), hits = [V(), V(), V(), V()], q = new THREE.Quaternion();
  const inside = (pt, poly) => {                                        // convex quad, either winding
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = poly[i], b = poly[(i + 1) % 4], c = (b.x - a.x) * (pt.z - a.z) - (b.z - a.z) * (pt.x - a.x);
      if (c !== 0) { if (sign && Math.sign(c) !== sign) return false; sign = Math.sign(c); }
    }
    return true;
  };
  tick.push((t) => {
    pan.rotation.y = 1.08 + 0.42 * sin(t * 0.45);
    cartons.forEach((c, i) => { c.position.x = x0 + 0.3 + ((t * 0.35 + i * L / 5) % (L - 0.6)); });
    // worker walks along the line, into and out of the danger zone
    const wx = -1.4 + 1.3 * sin(t * 0.32), vx = 1.3 * 0.32 * cos(t * 0.32);
    w.p.position.set(wx, 0, 0.15); w.p.rotation.y = vx > 0 ? PI / 2 - 0.25 : -PI / 2 + 0.25;
    const swing = 0.35 * sin(t * 4.2) * Math.min(1, Math.abs(vx) * 2.5);
    w.legs[0].rotation.x = swing; w.legs[1].rotation.x = -swing; w.legs[2].rotation.x = -swing * 0.8; w.legs[3].rotation.x = swing * 0.8;
    // frustum
    tilt.updateWorldMatrix(true, false);
    tilt.getWorldQuaternion(q); lens.set(0, 0, -0.37).applyMatrix4(tilt.matrixWorld);
    corners.forEach((c, i) => { dir.copy(c).applyQuaternion(q); const s = -lens.y / Math.min(dir.y, -0.05); hits[i].copy(lens).addScaledVector(dir, s); });
    const fp = fg.attributes.position.array; let k = 0;
    const put = (v) => { fp[k++] = v.x; fp[k++] = v.y + 0.004; fp[k++] = v.z; };
    for (let i = 0; i < 4; i++) { put(lens); put(hits[i]); put(hits[(i + 1) % 4]); }
    put(hits[0]); put(hits[1]); put(hits[2]); put(hits[0]); put(hits[2]); put(hits[3]);
    fg.attributes.position.needsUpdate = true;
    const lp = lg.attributes.position.array; k = 0;
    const lput = (v) => { lp[k++] = v.x; lp[k++] = v.y + 0.006; lp[k++] = v.z; };
    for (let i = 0; i < 4; i++) { lput(lens); lput(hits[i]); }
    for (let i = 0; i < 4; i++) { lput(hits[i]); lput(hits[(i + 1) % 4]); }
    lg.attributes.position.needsUpdate = true;
    // the worker is seen inside the danger zone: zone and ring light up, vest stripes flash
    const seen = inside(w.p.position, hits);
    const inZone = wx > dz[0] && wx < dz[1];
    const alarm = seen && inZone;
    const target = alarm ? 1 : 0;
    ringMat.userData.v = (ringMat.userData.v ?? 0) + (target - (ringMat.userData.v ?? 0)) * 0.08;
    const a = ringMat.userData.v;
    ringMat.opacity = a * (0.6 + 0.4 * sin(t * 10)); ring.position.set(wx, 0.006, 0.15);
    zoneMat.opacity = a * 0.07;
    w.stripes.children.forEach((l) => { l.material = lineMat(alarm && sin(t * 10) > 0 ? 2.4 : 1.6); });
    fan.material.opacity = 0.035 + 0.03 * (seen ? 1 : 0);
  });
  return { group: g, tick, view: { target: V(-0.6, 1.4, 0.2), dist: 10.2, az: 0.18 },
           name: "VisionGuard", text: "CCTV over a conveyor: PPE, falls, people inside a running machine's danger zone. <b>Moving:</b> camera panning with its view cone; worker walking into the zone." };
}

// ---------------- renderer and passes
const stage = document.getElementById("stage");
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: false, alpha: EMBED_Q, powerPreference: "high-performance" });
} catch (e) {
  stage.innerHTML = '<div class="fallback">WebGL is not available in this browser.</div>';
  throw e;
}
stage.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(36, 1, 0.2, 80);
const rtD = new THREE.WebGLRenderTarget(1, 1, { depthTexture: new THREE.DepthTexture(1, 1), samples: 0 });
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera, null, new THREE.Color(0, 0, 0), 0);
composer.addPass(renderPass);
const composite = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null }, tDepth: { value: null },
    texel: { value: new THREE.Vector2() }, px: { value: 1 }, near: { value: camera.near }, far: { value: camera.far },
    bgTop: { value: BG_TOP }, bgBot: { value: BG_BOT }, gold: { value: GOLD }, fadeFar: { value: 14 }, fill: { value: EMBED_Q ? 0 : 0.012 },
  },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `
    uniform sampler2D tDiffuse, tDepth; uniform vec2 texel; uniform float px, near, far, fadeFar;
    uniform vec3 bgTop, bgBot, gold; uniform float fill; varying vec2 vUv;
    float zr(vec2 uv) { return texture2D(tDepth, uv).x; }
    float lin(float z) { return near * far / (far - z * (far - near)); }
    void main() {
      vec2 ox = vec2(texel.x * px, 0.0), oy = vec2(0.0, texel.y * px);
      float zc = zr(vUv), zl = zr(vUv - ox), zR = zr(vUv + ox), zd = zr(vUv - oy), zu = zr(vUv + oy);
      float zmin = min(zc, min(min(zl, zR), min(zd, zu))), zmax = max(zc, max(max(zl, zR), max(zd, zu)));
      float dc = lin(zmin);                                            // nearest of the five: lines take the front depth
      // z/w is affine across a plane in screen space: its second difference is ~0 except at silhouettes and creases.
      // A pixel next to empty background is always an outline.
      float lap = abs(zl + zR - 2.0 * zc) + abs(zd + zu - 2.0 * zc);
      float lapLin = lap * (far - near) * dc * dc / (far * near);
      float edge = (zmax > 0.99999 && zmin < 0.99999) ? 1.0 : smoothstep(0.006, 0.03, lapLin / dc);
      float obj = step(zc, 0.99999);
      vec3 col = mix(bgBot, bgTop, vUv.y);
      col += obj * gold * fill;                                        // faint solid fill (none in a tile)
      float fade = mix(1.0, 0.42, smoothstep(3.0, fadeFar, dc));      // far lines dimmer: depth reads like a drawing
      col += mix(gold, vec3(1.0, 0.86, 0.62), 0.3 * edge) * edge * fade * 0.92;   // hot core, gold glow
      col += texture2D(tDiffuse, vUv).rgb;
      gl_FragColor = vec4(col, 1.0);
    }`,
});
composite.uniforms.tDepth.value = rtD.depthTexture;              // ShaderPass cloned the uniforms: link the real one
composer.addPass(composite);
const bloom = EMBED_Q ? new UnrealBloomPass(new THREE.Vector2(1, 1), 0.35, 0.08, 0.3)   // a tile: glow hugs the lines, no haze
                      : new UnrealBloomPass(new THREE.Vector2(1, 1), 0.7, 0.42, 0.16);
composer.addPass(bloom);
composer.addPass(new OutputPass());
// In a tile: every pixel leaves with alpha 0 and its light in rgb. The page composites premultiplied colour, so the lines
// add onto the tile's own surface and nothing else is drawn: the tile behind shows through unchanged.
if (EMBED_Q) composer.addPass(new ShaderPass({ uniforms: { tDiffuse: { value: null } },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: "uniform sampler2D tDiffuse; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb, 0.0); }" }));

function resize() {
  const w = stage.clientWidth, h = stage.clientHeight, pr = Math.min(Math.max(devicePixelRatio, 1.5), 2);
  renderer.setPixelRatio(pr); renderer.setSize(w, h, false);
  composer.setPixelRatio(pr); composer.setSize(w, h);
  rtD.setSize(Math.round(w * pr), Math.round(h * pr));
  composite.uniforms.texel.value.set(1 / (w * pr), 1 / (h * pr));
  composite.uniforms.px.value = Math.max(1, pr * 0.7);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
addEventListener("resize", resize);

// ---------------- guards, tabs, orbit limits
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.08; controls.enablePan = false;
controls.rotateSpeed = 0.6; controls.zoomSpeed = 0.7;
// ±90° left/right and ±45° up/down from the starting view. Every view starts 45° above the horizon, so the tilt runs
// from straight down (top) to level with the target (horizon) and never goes below the floor.
const LIMIT_AZ = PI / 2, LIMIT_POLAR = PI / 4, START_POLAR = PI / 4;

// ?embed (the home page's grid tiles): one Guard, at the view the team locked, no controls, still moving
const EMBED = new URLSearchParams(location.search).has("embed");
const VIEWS = {       // locked on this page with "Lock this view", 13 Dec 2026
  MachineGuard: { az: -0.9046, polar: 1.4746, dist: 7.2 }, ElectroGuard: { az: 0.5115, polar: 1.3812, dist: 10.6 },
  ProcessGuard: { az: 0.6657, polar: 1.354, dist: 15 }, AirGuard: { az: 0.3894, polar: 1.3619, dist: 9.6 },
  VisionGuard: { az: -0.7341, polar: 1.5708, dist: 10.2 },
};
const MAKERS = [machineGuard, electroGuard, processGuard, airGuard, visionGuard];
// in a tile the picture is drawn on black and screen-blended by the home page, so the tile's own surface shows through
if (EMBED) for (const k of ["bgTop", "bgBot"]) composite.uniforms[k].value = composite.uniforms[k].value.clone().multiplyScalar(0);
const guards = (EMBED ? [MAKERS.find((m) => "#" + m.name.toLowerCase() === location.hash) ?? MAKERS[0]] : MAKERS).map((m) => m());
for (const gd of guards) { gd.group.visible = false; scene.add(gd.group); }
let active = null;
function show(i) {
  if (active) active.group.visible = false;
  active = guards[i]; active.group.visible = true;
  const v = active.view;
  controls.target.copy(v.target);
  camera.position.setFromSpherical(new THREE.Spherical(v.dist, START_POLAR, v.az)).add(v.target);
  controls.minAzimuthAngle = v.az - LIMIT_AZ; controls.maxAzimuthAngle = v.az + LIMIT_AZ;
  controls.minPolarAngle = Math.max(0.02, START_POLAR - LIMIT_POLAR); controls.maxPolarAngle = START_POLAR + LIMIT_POLAR;
  controls.minDistance = v.dist * 0.55; controls.maxDistance = v.dist * 1.45;
  composite.uniforms.fadeFar.value = v.dist * 2.6;
  const lock = EMBED ? VIEWS[active.name] : locks()[active.name];                     // a locked view: start there, and don't let a drag move it
  if (lock) camera.position.setFromSpherical(new THREE.Spherical(lock.dist, lock.polar, lock.az)).add(v.target);
  controls.enabled = !lock;
  controls.update();
  showLock();
  document.getElementById("g-name").textContent = active.name;
  document.getElementById("g-text").innerHTML = active.text;
  tabs.forEach((b, k) => b.setAttribute("aria-pressed", String(k === i)));
  history.replaceState(null, "", "#" + active.name.toLowerCase());
}
const nav = document.getElementById("tabs");
const tabs = guards.map((gd, i) => {
  const b = document.createElement("button");
  b.innerHTML = `<kbd>${i + 1}</kbd>${gd.name}`;
  b.addEventListener("click", () => show(i));
  nav.appendChild(b);
  return b;
});
// ---------------- view lock: pick an orientation per Guard, lock it; saved in this browser, copied as JSON for the home page
const locks = () => JSON.parse(localStorage.getItem("guard-views") || "{}");
const deg = (r) => (r * 180 / PI).toFixed(1);
function current() {
  const sp = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  return { az: +sp.theta.toFixed(4), polar: +sp.phi.toFixed(4), dist: +sp.radius.toFixed(3) };
}
function showLock() {
  const lock = locks()[active.name], c = lock || current();
  document.getElementById("lock-btn").textContent = lock ? "Unlock view" : "Lock this view";
  document.getElementById("lock-btn").setAttribute("aria-pressed", String(!!lock));
  document.getElementById("lock-now").textContent =
    `${lock ? "LOCKED" : "free"} · turn ${deg(c.az)}° · tilt ${deg(c.polar)}° from top · distance ${c.dist}`;
  const all = locks();
  document.getElementById("lock-all").textContent =
    guards.map((gd) => `${all[gd.name] ? "■" : "□"} ${gd.name}`).join("   ");
}
document.getElementById("lock-btn").addEventListener("click", () => {
  const all = locks();
  if (all[active.name]) delete all[active.name]; else all[active.name] = current();
  localStorage.setItem("guard-views", JSON.stringify(all));
  controls.enabled = !all[active.name];
  showLock();
});
document.getElementById("lock-copy").addEventListener("click", async () => {
  const txt = JSON.stringify(locks(), null, 1);
  try { await navigator.clipboard.writeText(txt); document.getElementById("lock-copy").textContent = "Copied"; }
  catch { prompt("Copy the locked views:", txt); }
  setTimeout(() => { document.getElementById("lock-copy").textContent = "Copy all locked views"; }, 1500);
});
controls.addEventListener("change", () => { if (active && controls.enabled) showLock(); });
addEventListener("keydown", (e) => { const k = Number(e.key); if (k >= 1 && k <= guards.length) show(k - 1); });
resize();
const fromHash = () => Math.max(0, guards.findIndex((gd) => "#" + gd.name.toLowerCase() === location.hash));
addEventListener("hashchange", () => { const i = fromHash(); if (guards[i] !== active) show(i); });
show(fromHash());

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const t = clock.getElapsedTime();
  controls.update();
  for (const f of active.tick) f(t);
  // pass 1: solids -> depth
  camera.layers.set(SOLID); scene.overrideMaterial = depthMat;
  renderer.setRenderTarget(rtD); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, camera);
  // passes 2-5: occluders + lines + glow, composite, bloom, output
  scene.overrideMaterial = null; camera.layers.set(0); renderer.setRenderTarget(null);
  composer.render();
});
