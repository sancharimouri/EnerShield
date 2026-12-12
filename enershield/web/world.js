// 3D plant built from the plant layout (plant.json): no hand-placed model.
// Plant metres map to world metres: plant x -> x, plant y -> z, up = y.
// Visual rule (ISA-101): the model is neutral grey; colour appears ONLY on zones/machines in alarm.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { alarmVisual, imageToFloor, plantBounds, wallSegments } from "./logic.js";

export const WALL_H = 3.2;          // cut-away height, like an architectural model
const ROOF_H = 6.8;
const C = {
  background: 0x1b2024, ground: 0x15191c, slab: 0x3a4045, wall: 0x5c6267, wallCap: 0x9aa1a5,
  steel: 0x4a5258, machine: 0x8b9195, machineDark: 0x4b5157, insulation: 0xb2b7ba, belt: 0x222629,
  carton: 0x8c867b, drum: 0x5a6167, line: 0xd3dada, person: 0x7f868b, helmet: 0xb9bfc1, noData: 0x6a7175,
};

const mats = {
  slab: null,
  wall: new THREE.MeshStandardMaterial({ color: C.wall, roughness: 0.9 }),
  wallCap: new THREE.MeshStandardMaterial({ color: C.wallCap, roughness: 0.7 }),
  steel: new THREE.MeshStandardMaterial({ color: C.steel, roughness: 0.55, metalness: 0.6 }),
  machine: new THREE.MeshStandardMaterial({ color: C.machine, roughness: 0.45, metalness: 0.35 }),
  machineDark: new THREE.MeshStandardMaterial({ color: C.machineDark, roughness: 0.5, metalness: 0.45 }),
  insulation: new THREE.MeshStandardMaterial({ color: C.insulation, roughness: 0.4, metalness: 0.25 }),
  belt: new THREE.MeshStandardMaterial({ color: C.belt, roughness: 0.95 }),
  carton: new THREE.MeshStandardMaterial({ color: C.carton, roughness: 0.85 }),
  drum: new THREE.MeshStandardMaterial({ color: C.drum, roughness: 0.4, metalness: 0.5 }),
  person: new THREE.MeshStandardMaterial({ color: C.person, roughness: 0.8 }),
  helmet: new THREE.MeshStandardMaterial({ color: C.helmet, roughness: 0.35 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x0d1114, roughness: 0.1, metalness: 0.2 }),
  hit: new THREE.MeshBasicMaterial({ visible: false }),
};
const lineMat = () => new THREE.LineBasicMaterial({ color: C.line, transparent: true, opacity: 0.2, depthWrite: false });

function mesh(geo, mat, x = 0, y = 0, z = 0, parent = null) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = true;
  if (parent) parent.add(m);
  return m;
}

/** Thin pale technical edge lines on a mesh (the "drawn model" look). */
function edges(m, lm, angle = 28) {
  m.add(new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, angle), lm));
  return m;
}

const box = (w, h, d, r = 0.04) => new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2, h / 2, d / 2));
const cyl = (r, h, seg = 32, r2 = r) => new THREE.CylinderGeometry(r2, r, h, seg);

// ---------------- textures (procedural, no image files)
function concreteTexture(metres) {
  const px = 1024, c = document.createElement("canvas");
  c.width = c.height = px;
  const g = c.getContext("2d");
  g.fillStyle = "#808589";
  g.fillRect(0, 0, px, px);
  const rnd = mulberry(7);
  for (let i = 0; i < 26000; i++) {                       // aggregate speckle
    const v = 110 + rnd() * 50;
    g.fillStyle = `rgba(${v},${v + 3},${v + 5},${0.05 + rnd() * 0.08})`;
    g.fillRect(rnd() * px, rnd() * px, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  for (let i = 0; i < 18; i++) {                          // soft trowel patches
    const x = rnd() * px, y = rnd() * px, r = 60 + rnd() * 180;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(255,255,255,${0.03 + rnd() * 0.04})`);
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  g.strokeStyle = "rgba(30,34,38,.55)";                   // saw-cut joints every 5 m
  g.lineWidth = 2;
  const step = px / (metres / 5);
  for (let p = 0; p <= px; p += step) {
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, px); g.stroke();
    g.beginPath(); g.moveTo(0, p); g.lineTo(px, p); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function hatchTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  g.strokeStyle = "rgba(255,255,255,1)";
  g.lineWidth = 6;
  for (let k = -64; k <= 128; k += 32) { g.beginPath(); g.moveTo(k, 64); g.lineTo(k + 64, 0); g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function floorText(text, widthM) {
  const c = document.createElement("canvas");
  c.width = 2048; c.height = 320;
  const g = c.getContext("2d");
  g.font = "600 230px 'Barlow Condensed', 'Arial Narrow', sans-serif";
  g.fillStyle = "rgba(232,236,236,1)";
  g.textBaseline = "middle";
  g.fillText(text, 12, 170);
  const used = Math.min(c.width, g.measureText(text).width + 24);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(widthM, widthM * c.height / c.width),
    new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: 0.22, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  m.userData.usedFraction = used / c.width;
  return m;
}

function mulberry(seed) {                                 // tiny deterministic RNG (stable textures)
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------- alarm light curtain: additive glow rising from a zone's edges, fading upward
const curtainMaterial = () => new THREE.ShaderMaterial({
  uniforms: { uColor: { value: new THREE.Color(0xffffff) }, uGlow: { value: 0 } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }",
  fragmentShader: `uniform vec3 uColor; uniform float uGlow; varying vec2 vUv;
    void main(){ float a = uGlow * pow(1. - vUv.y, 1.8) * 0.9; gl_FragColor = vec4(uColor * a * 2.2, a); }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});

// floor glow: strongest along the zone's walls, fading toward the middle (light spilling in from the edges)
const floorGlowMaterial = (w, h) => new THREE.ShaderMaterial({
  uniforms: { uColor: { value: new THREE.Color(0xffffff) }, uGlow: { value: 0 }, uFlat: { value: 0 },
              uSize: { value: new THREE.Vector2(w, h) } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }",
  fragmentShader: `uniform vec3 uColor; uniform float uGlow; uniform float uFlat; uniform vec2 uSize; varying vec2 vUv;
    void main(){
      vec2 d = min(vUv, 1. - vUv) * uSize;            // metres to the nearest wall, per axis
      float edge = exp(-min(d.x, d.y) / 2.2);
      float a = uGlow * (0.10 + 0.42 * edge) + uFlat;
      gl_FragColor = vec4(uColor, a);
    }`,
  transparent: true, depthWrite: false,
});

// ---------------- machines, by asset kind
const BUILDERS = {
  boiler(g, area, lm) {
    const len = Math.min(7, area.w * 0.8), r = 1.3;
    const shell = edges(mesh(cyl(r, len, 48), mats.insulation, 0, r + 0.55, 0, g), lm);
    shell.rotation.z = Math.PI / 2;
    for (const s of [-1, 1]) {                            // dished ends
      const end = edges(mesh(new THREE.SphereGeometry(r, 40, 16, 0, Math.PI * 2, 0, Math.PI / 2), mats.insulation,
                             s * len / 2, r + 0.55, 0, g), lm, 40);
      end.scale.set(1, 0.32, 1);
      end.rotation.z = -s * Math.PI / 2;
      edges(mesh(box(0.5, 0.55, 2.1), mats.steel, s * len * 0.3, 0.27, 0, g), lm);   // saddles
    }
    for (let i = -2; i <= 2; i++) {                       // cladding bands
      const band = mesh(new THREE.TorusGeometry(r + 0.01, 0.025, 6, 48), mats.machineDark, i * len / 5.5, r + 0.55, 0, g);
      band.rotation.y = Math.PI / 2;
    }
    edges(mesh(cyl(0.38, 9.2, 24), mats.machine, -len / 2 + 0.7, r + 0.55 + 4.6, 0, g), lm);   // flue stack
    edges(mesh(cyl(0.46, 0.25, 24), mats.machineDark, -len / 2 + 0.7, r + 0.55 + 9.1, 0, g), lm);
    const header = edges(mesh(cyl(0.13, len * 0.7, 16), mats.machine, 0, 2 * r + 0.85, 0, g), lm);
    header.rotation.z = Math.PI / 2;
    for (const x of [-len * 0.25, len * 0.2]) edges(mesh(cyl(0.13, 0.36, 16), mats.machine, x, 2 * r + 0.67, 0, g), lm);
    edges(mesh(cyl(0.22, 0.12, 24), mats.machineDark, len * 0.32, 2 * r + 1.05, 0, g), lm);     // safety valve
    const gauge = edges(mesh(cyl(0.2, 0.06, 32), mats.glass, len / 2 + 0.43, r + 1.1, 0.5, g), lm);
    gauge.rotation.z = Math.PI / 2;
    return { radius: len * 0.62, anchorY: 2 * r + 1.2 };
  },

  pump(g, area, lm) {
    edges(mesh(box(2.6, 0.18, 1.0), mats.steel, 0, 0.09, 0, g), lm);                           // baseplate
    const motor = edges(mesh(cyl(0.36, 1.1, 32), mats.machine, -0.55, 0.62, 0, g), lm);
    motor.rotation.z = Math.PI / 2;
    for (let i = 0; i < 9; i++) {                                                               // cooling fins
      const fin = mesh(new THREE.TorusGeometry(0.375, 0.018, 4, 32), mats.machineDark, -1.0 + i * 0.11, 0.62, 0, g);
      fin.rotation.y = Math.PI / 2;
    }
    edges(mesh(box(0.42, 0.5, 0.5), mats.machineDark, 0.2, 0.55, 0, g), lm);                    // coupling guard
    const volute = edges(mesh(cyl(0.42, 0.34, 32), mats.machine, 0.75, 0.62, 0, g), lm);
    volute.rotation.x = Math.PI / 2;
    edges(mesh(cyl(0.12, 0.9, 16), mats.machine, 0.75, 1.3, 0, g), lm);                         // discharge
    const suction = edges(mesh(cyl(0.14, 0.7, 16), mats.machine, 1.25, 0.62, 0, g), lm);
    suction.rotation.z = Math.PI / 2;
    return { radius: 1.8, anchorY: 1.6 };
  },

  air_monitor(g, area, lm) {
    edges(mesh(cyl(0.05, 2.1, 12), mats.steel, 0, 1.05, 0, g), lm);
    edges(mesh(box(0.34, 0.42, 0.16, 0.03), mats.machine, 0, 1.75, 0.1, g), lm);
    edges(mesh(cyl(0.07, 0.16, 16, 0.05), mats.machineDark, 0, 1.47, 0.1, g), lm);
    mesh(box(0.22, 0.1, 0.02, 0.01), mats.glass, 0, 1.82, 0.19, g);
    // the store it watches: drum racks on pallets
    const rack = new THREE.Group();
    for (let rx = 0; rx < 2; rx++) for (let k = 0; k < 4; k++) {
      const px = -2.6 + rx * 5.2, pz = -2.6 + k * 1.3;
      edges(mesh(box(1.2, 0.14, 1.0, 0.01), mats.carton, px, 0.07, pz, rack), lm);
      for (const [dx, dz] of [[-0.3, -0.24], [0.3, -0.24], [-0.3, 0.24], [0.3, 0.24]])
        edges(mesh(cyl(0.28, 0.88, 24), mats.drum, px + dx, 0.58, pz + dz, rack), lm, 50);
    }
    g.add(rack);
    return { radius: 4.2, anchorY: 2.3 };
  },

  motor(g, area, lm, ctx) {
    // a conveyor line driven by this motor, along the area's long side
    const L = Math.min(area.w * 0.86, 24), W = 1.1, H = 0.9;
    const line = new THREE.Group();
    edges(mesh(box(L, 0.08, W, 0.02), mats.belt, 0, H, 0, line), lm);
    for (const s of [-1, 1]) edges(mesh(box(L, 0.22, 0.06, 0.01), mats.machine, 0, H + 0.08, s * (W / 2 + 0.03), line), lm);
    for (let x = -L / 2 + 0.6; x <= L / 2 - 0.5; x += 2.2)
      for (const s of [-1, 1]) edges(mesh(box(0.08, H, 0.08, 0.01), mats.steel, x, H / 2, s * (W / 2 - 0.04), line), lm);
    g.add(line);
    // drive motor + gearbox at the head end
    const mx = L / 2 + 0.9;
    edges(mesh(box(1.1, 0.12, 0.9), mats.steel, mx, 0.06, 0, g), lm);
    const body = edges(mesh(cyl(0.3, 0.85, 32), mats.machine, mx + 0.15, 0.48, 0, g), lm);
    body.rotation.z = Math.PI / 2;
    for (let i = 0; i < 7; i++) {
      const fin = mesh(new THREE.TorusGeometry(0.315, 0.015, 4, 32), mats.machineDark, mx - 0.2 + i * 0.11, 0.48, 0, g);
      fin.rotation.y = Math.PI / 2;
    }
    edges(mesh(box(0.45, 0.55, 0.5), mats.machineDark, mx - 0.45, 0.6, 0, g), lm);
    // cartons riding the belt
    const cartons = [];
    for (let i = 0; i < 9; i++) {
      const c = edges(mesh(box(0.55, 0.38, 0.5, 0.02), mats.carton, 0, H + 0.23, 0, g), lm);
      cartons.push({ m: c, s: i / 9 });
    }
    // workstations and people along the line
    for (let k = 0; k < 3; k++) {
      const x = -L / 2 + L * (k + 0.5) / 3;
      edges(mesh(box(1.6, 0.06, 0.8, 0.02), mats.machine, x, 0.86, -1.6, g), lm);
      for (const sx of [-0.7, 0.7]) mesh(box(0.05, 0.83, 0.7, 0.01), mats.steel, x + sx, 0.42, -1.6, g);
      g.add(person(x + 0.2, -2.35, Math.PI * 0.02 * (k - 1)));
    }
    ctx.animate.push((t) => {
      for (const c of cartons) {
        const u = (c.s + t * 0.018) % 1;
        c.m.position.x = -L / 2 + 0.4 + u * (L - 0.8);
      }
    });
    return { radius: 1.5, anchorY: 1.4, focus: [mx, 0] };
  },

  panel(g, area, lm) {
    const n = 6, cw = 0.8;
    for (let i = 0; i < n; i++) {
      const x = (i - (n - 1) / 2) * (cw + 0.02);
      edges(mesh(box(cw, 2.2, 0.6, 0.02), mats.machine, x, 1.1 + 0.1, 0, g), lm);
      edges(mesh(box(cw - 0.08, 2.05, 0.02, 0.01), mats.machineDark, x, 1.2, 0.31, g), lm);
      mesh(box(0.04, 0.22, 0.04, 0.01), mats.steel, x + cw / 2 - 0.12, 1.25, 0.34, g);             // handle
      mesh(box(0.3, 0.16, 0.015, 0.01), mats.glass, x, 1.75, 0.33, g);                               // meter window
    }
    edges(mesh(box(n * (cw + 0.02), 0.1, 0.62, 0.01), mats.steel, 0, 0.05, 0, g), lm);              // plinth
    edges(mesh(box(n * (cw + 0.02), 0.08, 0.5, 0.01), mats.steel, 0, 3.0, -0.05, g), lm);           // cable tray
    for (let i = 0; i < n; i++) mesh(cyl(0.03, 0.7, 8), mats.machineDark, (i - (n - 1) / 2) * (cw + 0.02), 2.65, -0.05, g);
    edges(mesh(box(1.6, 1.7, 1.2, 0.04), mats.machineDark, 0, 0.85, -2.6, g), lm);                  // transformer
    for (let i = 0; i < 5; i++) mesh(box(0.05, 1.3, 1.1, 0.01), mats.steel, -0.84, 0.8, -2.6 + (i - 2) * 0.22, g);
    return { radius: 3.6, anchorY: 2.8 };
  },
};

function generic(g, area, lm) {
  edges(mesh(box(1.2, 1.2, 1.2, 0.06), mats.machine, 0, 0.6, 0, g), lm);
  return { radius: 1.4, anchorY: 1.6 };
}

function person(x, z, rot) {
  const p = new THREE.Group();
  mesh(new THREE.CapsuleGeometry(0.19, 0.95, 4, 12), mats.person, 0, 0.85, 0, p);
  mesh(new THREE.SphereGeometry(0.13, 20, 12), mats.person, 0, 1.6, 0, p);
  const hat = mesh(new THREE.SphereGeometry(0.155, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), mats.helmet, 0, 1.64, 0, p);
  hat.scale.y = 0.8;
  p.position.set(x, 0, z);
  p.rotation.y = rot;
  return p;
}

/** Each asset's floor area inside its zone: assets share the zone's long axis. A surveyed position (x, y in the
 *  plant layout) moves the area's centre there. */
function assetAreas(zone) {
  const n = Math.max(1, zone.assets.length), long = zone.w >= zone.h;
  return zone.assets.map((a, i) => {
    const f = (i + 0.5) / n;
    const area = long ? { cx: zone.x + zone.w * f, cz: zone.y + zone.h * 0.55, w: zone.w / n, d: zone.h }
                      : { cx: zone.x + zone.w * 0.5, cz: zone.y + zone.h * f, w: zone.w, d: zone.h / n };
    if (a.x == null || a.y == null) return area;
    return { ...area, cx: a.x, cz: a.y };                // the contract keeps it inside the zone
  });
}

// ---------------- the plant
export function buildPlant(plant, scene) {
  const zones = plant.zones;
  const b = plantBounds(zones);
  const ctx = { animate: [] };
  const root = new THREE.Group();
  scene.add(root);

  // ground and site grid
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshStandardMaterial({ color: C.ground, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(b.cx, -0.21, b.cz);
  ground.receiveShadow = true;
  root.add(ground);
  const grid = new THREE.GridHelper(240, 48, 0x56616a, 0x2f373d);
  grid.material.transparent = true;
  grid.material.opacity = 0.28;
  grid.position.set(b.cx, -0.2, b.cz);
  root.add(grid);

  // floor slab with concrete + 5 m saw-cut joints
  const side = Math.max(b.w, b.d) + 2;
  const tex = concreteTexture(side);
  mats.slab = new THREE.MeshStandardMaterial({ color: C.slab, map: tex, roughness: 0.88 });
  tex.repeat.set((b.w + 2) / side, (b.d + 2) / side);
  const slab = mesh(new THREE.BoxGeometry(b.w + 2, 0.2, b.d + 2), mats.slab, b.cx, -0.1, b.cz, root);
  slab.castShadow = false;

  // walls: outer + interior partitions (door openings), with a pale cap line
  const walls = new THREE.Group();
  root.add(walls);
  const wallPieces = [];
  for (const w of wallSegments(zones)) {
    const len = Math.hypot(w.x2 - w.x1, w.z2 - w.z1), horiz = w.z1 === w.z2;
    const t = w.interior ? 0.16 : 0.26;
    const pieces = w.interior && len > 5 ? [[0, len / 2 - 1.4], [len / 2 + 1.4, len]] : [[0, len]];   // 2.8 m doorway
    for (const [a, c] of pieces) {
      const mid = (a + c) / 2, L = c - a;
      const px = horiz ? Math.min(w.x1, w.x2) + mid : w.x1, pz = horiz ? w.z1 : Math.min(w.z1, w.z2) + mid;
      const wall = mesh(new THREE.BoxGeometry(horiz ? L : t, WALL_H, horiz ? t : L), mats.wall, px, WALL_H / 2, pz, walls);
      mesh(new THREE.BoxGeometry(horiz ? L : t + 0.02, 0.05, horiz ? t + 0.02 : L), mats.wallCap, 0, WALL_H / 2 + 0.025, 0, wall);
      wallPieces.push(wall);
    }
  }

  // steel frame above the cut: columns, ring beam, roof beams (no roof, so the inside stays visible)
  const frame = new THREE.Group();
  root.add(frame);
  const x0 = b.cx - b.w / 2, x1 = b.cx + b.w / 2, z0 = b.cz - b.d / 2, z1 = b.cz + b.d / 2;
  const cols = [];
  for (let x = x0; x <= x1 + 1e-6; x += b.w / Math.round(b.w / 10)) cols.push([x, z0], [x, z1]);
  for (let z = z0 + b.d / Math.round(b.d / 10); z < z1 - 1e-6; z += b.d / Math.round(b.d / 10)) cols.push([x0, z], [x1, z]);
  for (const [x, z] of cols) mesh(new THREE.BoxGeometry(0.22, ROOF_H, 0.22), mats.steel, x, ROOF_H / 2, z, frame);
  for (const [ax, az, bx, bz] of [[x0, z0, x1, z0], [x0, z1, x1, z1], [x0, z0, x0, z1], [x1, z0, x1, z1]]) {
    const L = Math.hypot(bx - ax, bz - az);
    mesh(new THREE.BoxGeometry(ax === bx ? 0.16 : L, 0.26, ax === bx ? L : 0.16), mats.steel, (ax + bx) / 2, ROOF_H, (az + bz) / 2, frame);
  }
  for (let x = x0 + b.w / Math.round(b.w / 10); x < x1 - 1e-6; x += b.w / Math.round(b.w / 10))
    mesh(new THREE.BoxGeometry(0.1, 0.18, b.d), mats.steel, x, ROOF_H, b.cz, frame);

  // zones: floor graphics, alarm overlay, hatch (no data), light curtain, zone light
  const hatch = hatchTexture();
  const zoneObjs = {};
  for (const z of zones) {
    const zx = z.x + z.w / 2, zz = z.y + z.h / 2;
    const overlay = new THREE.Mesh(new THREE.PlaneGeometry(z.w - 0.3, z.h - 0.3), floorGlowMaterial(z.w, z.h));
    overlay.rotation.x = -Math.PI / 2;
    overlay.position.set(zx, 0.015, zz);
    overlay.userData = { pick: { zone: z.id } };
    root.add(overlay);
    const ht = hatch.clone();
    ht.repeat.set(z.w / 0.7, z.h / 0.7);
    ht.needsUpdate = true;
    const hatchMesh = new THREE.Mesh(new THREE.PlaneGeometry(z.w - 0.3, z.h - 0.3),
      new THREE.MeshBasicMaterial({ map: ht, color: 0xc9cfd2, transparent: true, opacity: 0.045, depthWrite: false }));
    hatchMesh.rotation.x = -Math.PI / 2;
    hatchMesh.position.set(zx, 0.02, zz);
    root.add(hatchMesh);

    const name = floorText(z.name, Math.min(z.w * 0.82, 15));
    const nw = name.geometry.parameters.width;
    name.position.set(z.x + 0.7 + nw / 2, 0.03, z.y + z.h - 0.7 - name.geometry.parameters.height / 2);
    name.renderOrder = 3;
    root.add(name);

    // floor tape along the zone's inside edge
    const tape = new THREE.Group();
    const tm = new THREE.MeshBasicMaterial({ color: 0xd8dddd, transparent: true, opacity: 0.32, depthWrite: false });
    for (const [w, d, x, zc] of [[z.w - 0.6, 0.08, zx, z.y + 0.3], [z.w - 0.6, 0.08, zx, z.y + z.h - 0.3],
                                  [0.08, z.h - 0.6, z.x + 0.3, zz], [0.08, z.h - 0.6, z.x + z.w - 0.3, zz]]) {
      const s = new THREE.Mesh(new THREE.PlaneGeometry(w, d), tm);
      s.rotation.x = -Math.PI / 2;
      s.position.set(x, 0.025, zc);
      tape.add(s);
    }
    root.add(tape);

    const curtain = curtainMaterial();
    const inset = 0.2;
    for (const [w, x, zc, ry] of [[z.w - 2 * inset, zx, z.y + inset, 0], [z.w - 2 * inset, zx, z.y + z.h - inset, 0],
                                   [z.h - 2 * inset, z.x + inset, zz, Math.PI / 2], [z.h - 2 * inset, z.x + z.w - inset, zz, Math.PI / 2]]) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(w, 3.4), curtain);
      p.position.set(x, 1.7, zc);
      p.rotation.y = ry;
      p.renderOrder = 2;
      root.add(p);
    }
    const light = new THREE.PointLight(0xffffff, 0, Math.max(z.w, z.h) * 1.1, 1.4);
    light.position.set(zx, 2.6, zz);
    root.add(light);

    zoneObjs[z.id] = { zone: z, overlay, hatch: hatchMesh, curtain, light, tape: tm, centre: new THREE.Vector3(zx, 0, zz),
                       labelAnchor: new THREE.Vector3(zx, WALL_H + 1.2, zz) };
  }

  // assets
  const assetObjs = {};
  for (const z of zones) {
    const areas = assetAreas(z);
    z.assets.forEach((a, i) => {
      const area = areas[i];
      const g = new THREE.Group();
      g.position.set(area.cx, 0, area.cz);
      const lm = lineMat();
      const info = (BUILDERS[a.kind] ?? generic)(g, area, lm, ctx);
      root.add(g);
      const bb = new THREE.Box3().setFromObject(g);
      const size = bb.getSize(new THREE.Vector3());
      const centre = info.focus ? new THREE.Vector3(area.cx + info.focus[0], size.y / 2, area.cz + info.focus[1])
                                : bb.getCenter(new THREE.Vector3());
      const hit = new THREE.Mesh(new THREE.BoxGeometry(size.x + 0.2, size.y + 0.2, size.z + 0.2), mats.hit);
      hit.position.copy(bb.getCenter(new THREE.Vector3()));
      hit.userData = { pick: { zone: z.id, asset: a.id } };
      root.add(hit);
      const ring = new THREE.Mesh(new THREE.RingGeometry(info.radius, info.radius + 0.12, 96),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(centre.x, 0.04, centre.z);
      root.add(ring);
      assetObjs[`${z.id}/${a.id}`] = { asset: a, zone: z, group: g, lines: lm, ring, hit, radius: info.radius,
                                        anchor: new THREE.Vector3(centre.x, info.anchorY + 0.4, centre.z) };
    });
  }

  // cameras: mounted on the zone's far wall, watching the middle of the floor; danger zones drawn on the floor
  for (const z of zones) for (const cam of z.cameras ?? []) {
    const watched = { x: z.x + z.w * 0.12, z: z.y + z.h * 0.22, w: z.w * 0.76, d: z.h * 0.66 };
    const mount = new THREE.Vector3(cam.x ?? z.x + z.w * 0.5, 4.6, z.y + z.h - 0.35);   // on the far wall, at its surveyed x
    const g = new THREE.Group();
    edges(mesh(box(0.5, 0.22, 0.24, 0.04), mats.machine, 0, 0, 0, g), lineMat());
    mesh(cyl(0.07, 0.08, 20), mats.glass, 0, 0, -0.16, g).rotation.x = Math.PI / 2;
    mesh(box(0.06, 0.5, 0.06, 0.01), mats.steel, 0, 0.3, 0.12, g);
    g.position.copy(mount);
    g.lookAt(watched.x + watched.w / 2, 0, watched.z + watched.d / 2);
    g.rotateY(Math.PI);
    root.add(g);
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => imageToFloor(u, v, watched));
    const fr = [];
    for (const c of corners) fr.push(mount.x, mount.y, mount.z, c.x, 0.03, c.z);
    for (let i = 0; i < 4; i++) { const p = corners[i], q = corners[(i + 1) % 4]; fr.push(p.x, 0.03, p.z, q.x, 0.03, q.z); }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute("position", new THREE.Float32BufferAttribute(fr, 3));
    const frustumMat = new THREE.LineBasicMaterial({ color: C.line, transparent: true, opacity: 0.1, depthWrite: false });
    root.add(new THREE.LineSegments(fg, frustumMat));
    const dangerMat = new THREE.MeshBasicMaterial({ color: 0xd8dddd, transparent: true, opacity: 0.07, depthWrite: false,
                                                    side: THREE.DoubleSide });
    const dangerEdge = new THREE.LineDashedMaterial({ color: 0xd8dddd, transparent: true, opacity: 0.5, dashSize: 0.5, gapSize: 0.3 });
    for (const poly of cam.danger_zones ?? []) {
      const pts = poly.map(([u, v]) => imageToFloor(u, v, watched));
      const shape = new THREE.Shape(pts.map(p => new THREE.Vector2(p.x, p.z)));
      const dm = new THREE.Mesh(new THREE.ShapeGeometry(shape), dangerMat);
      dm.rotation.x = Math.PI / 2;
      dm.position.y = 0.035;
      root.add(dm);
      const lg = new THREE.BufferGeometry().setFromPoints([...pts, pts[0]].map(p => new THREE.Vector3(p.x, 0.04, p.z)));
      const outline = new THREE.Line(lg, dangerEdge);
      outline.computeLineDistances();
      root.add(outline);
    }
    const bb = new THREE.Box3().setFromObject(g), centre = bb.getCenter(new THREE.Vector3());
    const hit = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 1.2), mats.hit);
    hit.position.copy(centre);
    hit.userData = { pick: { zone: z.id, asset: cam.id } };
    root.add(hit);
    assetObjs[`${z.id}/${cam.id}`] = { asset: { id: cam.id, name: cam.name, kind: "camera" }, zone: z, group: g,
      lines: frustumMat, danger: { fill: dangerMat, edge: dangerEdge }, hit, radius: 1.2,
      ring: null, anchor: centre.clone().add(new THREE.Vector3(0, 0.6, 0)) };
  }

  const pickables = [...Object.values(assetObjs).map(o => o.hit), ...Object.values(zoneObjs).map(o => o.overlay)];
  return { bounds: b, zones: zoneObjs, assets: assetObjs, pickables, walls: wallPieces, frame, root, ctx };
}

/** Per frame: zone colours from fusion levels; the alert's culprit machine gets a ring and coloured lines. */
export function applyLevels(world, levelOf, alertOf, tMs, hovered, selected, assetLevelOf = null) {
  const col = new THREE.Color();
  for (const [id, o] of Object.entries(world.zones)) {
    const level = levelOf(id), v = alarmVisual(level, tMs);
    col.set(v.color);
    const u = o.overlay.material.uniforms;
    u.uColor.value.copy(v.glow ? col : col.set(0xffffff));
    u.uGlow.value = v.glow;
    u.uFlat.value = (hovered?.zone === id && !hovered.asset ? 0.04 : 0) + (selected?.zone === id && !selected.asset ? 0.035 : 0);
    col.set(v.color);
    o.hatch.visible = v.hatched;
    o.curtain.uniforms.uColor.value.copy(col);
    o.curtain.uniforms.uGlow.value = v.glow;
    o.light.color.copy(col);
    o.light.intensity = v.glow * 60;
    o.tape.color.set(v.glow ? v.color : 0xd8dddd);
    o.tape.opacity = v.glow ? 0.85 : 0.32;
  }
  for (const [key, o] of Object.entries(world.assets)) {
    const zid = o.zone.id, alert = alertOf(zid);
    // the machine's own level (logic.js assetLevel, as on the 2D map); without it, the old lead-asset rule
    const level = assetLevelOf ? assetLevelOf(zid, o.asset.id)
      : (alert && levelOf(zid) !== "normal" && levelOf(zid) !== "unknown" && alert.asset === o.asset.id ? levelOf(zid) : "normal");
    const culprit = level !== "normal" && level !== "unknown", noData = level === "unknown";
    const v = alarmVisual(level, tMs);
    const lit = hovered?.asset === o.asset.id && hovered.zone === zid;
    const sel = selected?.asset === o.asset.id && selected.zone === zid;
    o.lines.color.set(culprit ? v.color : noData ? C.noData : C.line);   // no data: faded grey, never "normal"
    o.lines.opacity = culprit ? 0.55 + 0.4 * v.glow : noData ? (lit || sel ? 0.3 : 0.08) : (o.danger ? 0.1 : lit || sel ? 0.55 : 0.2);
    if (o.ring) {
      o.ring.material.color.set(culprit ? v.color : 0xffffff);
      o.ring.material.opacity = culprit ? 0.35 + 0.6 * v.glow : sel ? 0.5 : lit ? 0.25 : 0;
    }
    if (o.danger) {
      const intrusion = culprit && alert.hazard === "zone_intrusion";
      o.danger.fill.color.set(intrusion ? v.color : 0xd8dddd);
      o.danger.fill.opacity = intrusion ? 0.25 + 0.3 * v.glow : 0.07;
      o.danger.edge.color.set(intrusion ? v.color : 0xd8dddd);
    }
  }
}

export const BACKGROUND = C.background;

/** Shared look for every view of the plant: graded backdrop, soft studio key from the south-west with
 *  shadows, cool rim, faint environment reflections, distance fog. */
export function studio(scene, renderer, b) {
  const span = Math.max(b.w, b.d), c = document.createElement("canvas");
  c.width = 16; c.height = 512;
  const g = c.getContext("2d"), grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, "#252b30"); grad.addColorStop(0.55, "#1b2024"); grad.addColorStop(1, "#121518");
  g.fillStyle = grad; g.fillRect(0, 0, 16, 512);
  scene.background = new THREE.CanvasTexture(c);
  scene.background.colorSpace = THREE.SRGBColorSpace;
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.35;
  scene.add(new THREE.HemisphereLight(0xcfd8de, 0x1a1e21, 0.55));
  const key = new THREE.DirectionalLight(0xfff6ec, 1.9);
  key.position.set(b.cx - span * 0.6, span * 1.1, b.cz + span * 0.8);
  key.target.position.set(b.cx, 0, b.cz);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -span * 0.8, right: span * 0.8, top: span * 0.8, bottom: -span * 0.8, near: 1, far: span * 4 });
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  const rim = new THREE.DirectionalLight(0xb8c8d8, 0.6);
  rim.position.set(b.cx + span, span * 0.5, b.cz - span);
  scene.add(key, key.target, rim);
  scene.fog = new THREE.Fog(C.background, span * 2.4, span * 5.5);
  return { key, rim };
}
