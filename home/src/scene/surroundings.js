// The site around the plant (home page only; the live twin's world.js is untouched): a concrete yard with kerb and
// fence, containers, low sheds, light poles and a road past the gate, so the building stands in a place.
import * as THREE from "three";

// Everything round the plant is colourless (luminance only), so the colour stays on the plant itself.
const grey = c => { const k = new THREE.Color(c), l = k.r * 0.299 + k.g * 0.587 + k.b * 0.114; return new THREE.Color(l, l, l); };
const mat = (color, rough = 0.95, metal = 0) => new THREE.MeshStandardMaterial({ color: grey(color), roughness: rough, metalness: metal });
const box = (w, h, d, m, x, y, z, parent) => {
  const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  o.position.set(x, y, z);
  parent.add(o);
  return o;
};

export function surroundings(scene, b) {
  const g = new THREE.Group();
  scene.add(g);
  const span = Math.max(b.w, b.d), pad = span * 0.5;
  const W = b.w + pad * 2, D = b.d + pad * 2, x0 = b.cx - W / 2, x1 = b.cx + W / 2, z0 = b.cz - D / 2, z1 = b.cz + D / 2;

  // terrain beyond the yard (a cool dark earth, lighter than the old black ground) and the yard slab
  const terrain = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), mat(0x242d31, 1));
  terrain.rotation.x = -Math.PI / 2;
  terrain.position.set(b.cx, -0.2, b.cz);
  terrain.receiveShadow = true;
  g.add(terrain);
  box(W, 0.1, D, mat(0x3a4247, 0.92), b.cx, -0.1, b.cz, g).receiveShadow = true;

  // kerb round the yard + two rails of fence on posts just inside it
  const kerb = mat(0x7b858a, 0.8);
  box(W, 0.3, 0.4, kerb, b.cx, 0.05, z0, g); box(W, 0.3, 0.4, kerb, b.cx, 0.05, z1, g);
  box(0.4, 0.3, D, kerb, x0, 0.05, b.cz, g); box(0.4, 0.3, D, kerb, x1, 0.05, b.cz, g);
  const rail = mat(0x9aa3a8, 0.5, 0.6), inset = 1.4, gate = [b.cx - 5, b.cx + 5];
  const posts = [];
  for (let x = x0 + inset; x <= x1 - inset; x += 6) { posts.push([x, z0 + inset]); if (x < gate[0] || x > gate[1]) posts.push([x, z1 - inset]); }
  for (let z = z0 + inset; z <= z1 - inset; z += 6) { posts.push([x0 + inset, z]); posts.push([x1 - inset, z]); }
  const pm = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 1.8, 0.14), rail, posts.length);
  posts.forEach(([x, z], i) => pm.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.9, z)));
  g.add(pm);
  for (const y of [0.7, 1.5]) {
    box(W - inset * 2, 0.05, 0.05, rail, b.cx, y, z0 + inset, g);
    box(0.05, 0.05, D - inset * 2, rail, x0 + inset, y, b.cz, g); box(0.05, 0.05, D - inset * 2, rail, x1 - inset, y, b.cz, g);
    box(gate[0] - (x0 + inset), 0.05, 0.05, rail, (gate[0] + x0 + inset) / 2, y, z1 - inset, g);
    box(x1 - inset - gate[1], 0.05, 0.05, rail, (gate[1] + x1 - inset) / 2, y, z1 - inset, g);
  }

  const pole = mat(0x6a7479, 0.5, 0.6);
  // yard markings: a pale walkway ring round the building
  const paint = mat(0xcfc8a8, 0.9);
  const m = 2.2;
  box(b.w + m * 2, 0.02, 0.18, paint, b.cx, -0.045, b.cz - b.d / 2 - m, g); box(b.w + m * 2, 0.02, 0.18, paint, b.cx, -0.045, b.cz + b.d / 2 + m, g);
  box(0.18, 0.02, b.d + m * 2, paint, b.cx - b.w / 2 - m, -0.045, b.cz, g); box(0.18, 0.02, b.d + m * 2, paint, b.cx + b.w / 2 + m, -0.045, b.cz, g);

  // shipping containers (north-west corner) and two low sheds (north-east)
  const cols = [0x41606f, 0x6d4b3f, 0x4d6652, 0x7a6a45, 0x56606b];
  for (let i = 0; i < 6; i++) {
    const c = box(12, 2.6, 2.4, mat(cols[i % cols.length], 0.7, 0.3), x0 + 8 + (i % 2) * 12.6, 1.25, z0 + 5 + Math.floor(i / 2) * 3.2, g);
    c.castShadow = true;
  }
  const wall = mat(0x59636a, 0.85), roof = mat(0x7d878c, 0.7, 0.2);
  for (const [w, d, dx] of [[26, 14, -34], [18, 14, -10]]) {            // low flat-roofed sheds, north-east
    const x = x1 + dx - 6, z = z0 + 11;
    box(w, 5, d, wall, x, 2.5, z, g).castShadow = true;
    box(w + 0.6, 0.4, d + 0.6, roof, x, 5.2, z, g);
    box(5, 3.6, 0.2, mat(0x2a3136, 0.7), x, 1.8, z + d / 2 + 0.05, g);   // roller door
  }

  // ---- more factory: strips round the building, then a ring of blocks beyond the fence
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const hx0 = b.cx - b.w / 2 - m - 2.5, hx1 = b.cx + b.w / 2 + m + 2.5, hz0 = b.cz - b.d / 2 - m - 2.5, hz1 = b.cz + b.d / 2 + m + 2.5;   // the walkway ring
  const dark = mat(0x2a3136, 0.7), hvac = mat(0x8b959a, 0.55, 0.45), panel = mat(0x233646, 0.35, 0.6), pallet = mat(0x7a6446, 0.9), crate = mat(0x66707a, 0.8);
  const building = (x, z, w, d, h, parent = g) => {                 // flat-roofed block: parapet, roller doors on the south face, rooftop units
    box(w, h, d, wall, x, h / 2, z, parent).castShadow = true;
    box(w + 0.6, 0.4, d + 0.6, roof, x, h + 0.2, z, parent);
    for (let k = 0; k < Math.max(1, Math.floor(w / 9)); k++) box(4.6, 3.4, 0.2, dark, x - w / 2 + 5 + k * 9, 1.7, z + d / 2 + 0.05, parent);
    for (let k = 0; k < Math.max(1, Math.floor(w / 12)); k++) {
      box(2.6, 1.3, 2.6, hvac, x - w / 2 + 4 + k * 12, h + 1.05, z - d / 4, parent);
      box(1.6, 0.08, 1.6, dark, x - w / 2 + 4 + k * 12, h + 1.74, z - d / 4, parent);                // fan grille
    }
    return parent;
  };
  const solar = (x, z, w, d, h) => {                                  // tilted panels on a roof
    for (let i = 0; i < Math.floor(w / 3.4); i++) {
      const pn = box(3, 0.08, d * 0.5, panel, x - w / 2 + 2 + i * 3.4, h + 0.9, z + d * 0.1, g);
      pn.rotation.x = -0.35;
    }
  };
  const pipes = (xa, za, xb, zb) => {                                  // pipe rack: posts, a beam, three pipes
    const L = Math.hypot(xb - xa, zb - za), a = Math.atan2(zb - za, xb - xa), cx = (xa + xb) / 2, cz = (za + zb) / 2;
    const rk = new THREE.Group(); rk.position.set(cx, 0, cz); rk.rotation.y = -a; g.add(rk);
    for (let t = -L / 2; t <= L / 2 + 0.1; t += 6) { box(0.25, 4.2, 0.25, pole, t, 2.1, 0, rk); box(0.2, 0.2, 1.8, pole, t, 4.2, 0, rk); }
    [0xb8bfc2, 0x6f8f9c, 0x9a6f4a].forEach((c, i) => box(L, 0.28, 0.28, mat(c, 0.4, 0.6), 0, 4.45, -0.6 + i * 0.6, rk));
  };
  const trailer = (x, z, alongX) => {
    const t = new THREE.Group(); t.position.set(x, 0, z); if (!alongX) t.rotation.y = Math.PI / 2; g.add(t);
    box(13.5, 2.9, 2.5, mat([0xd9d9d4, 0x4b6f86, 0xa8553a][Math.floor(rnd() * 3)], 0.6, 0.2), 0, 2.0, 0, t).castShadow = true;
    box(13.5, 0.3, 2.3, dark, 0, 0.45, 0, t);
    box(2.4, 2.8, 2.4, mat(0x394a57, 0.5, 0.3), 8, 1.9, 0, t);                                            // cab
    for (const wx of [-4, -2.6, 6.2]) { box(0.9, 0.9, 0.3, dark, wx, 0.45, 1.25, t); box(0.9, 0.9, 0.3, dark, wx, 0.45, -1.25, t); }
  };
  const pallets = (x, z, nx, nz) => {
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const hgt = 1 + Math.floor(rnd() * 3) * 0.5;
      box(1.2, 0.14, 1.2, pallet, x + i * 1.6, 0.02, z + j * 1.6, g);
      box(1.1, hgt, 1.1, rnd() > 0.5 ? crate : pallet, x + i * 1.6, 0.1 + hgt / 2, z + j * 1.6, g).castShadow = true;
    }
  };

  // west strip: a long warehouse with solar roof and a loading apron
  const wW = Math.max(10, hx0 - (x0 + inset + 2));
  building(x0 + inset + 2 + wW / 2, b.cz + b.d * 0.12, wW, b.d * 0.7, 8);
  solar(x0 + inset + 2 + wW / 2, b.cz + b.d * 0.12, wW, b.d * 0.7, 8);
  // east strip: two rows of containers end-on to the building, and a pipe rack along the wall
  const eW = x1 - inset - 2 - hx1;
  for (let k = 0; k < Math.max(0, Math.floor((eW - 4) / 3)); k++)
    for (let j = 0; j < 3; j++) box(2.4, 2.6, 12, mat(cols[(k + j) % cols.length], 0.7, 0.3), hx1 + 3 + k * 3.1, 1.3 + (j === 2 ? 2.6 : 0), b.cz + b.d * 0.05 + (j === 2 ? 0 : j * 13) - 6, g).castShadow = true;
  pipes(hx1 - 1, hz0 + 4, hx1 - 1, hz1 - 4);
  // south strip: trailers either side of the gate, pallets, a transformer yard
  const sz = b.cz + b.d / 2 + m + 7;
  trailer(gate[0] - 12, sz + 1, true); trailer(gate[1] + 12, sz + 1, true);
  pallets(gate[1] + 22, sz - 2, 6, 3); pallets(x0 + 5, sz - 2, 5, 3);
  for (let i = 0; i < 3; i++) { box(3, 3.2, 2.2, mat(0x6d7b66, 0.6, 0.4), x1 - 12 + i * 4, 1.6, sz + 3, g).castShadow = true; box(0.5, 0.9, 0.5, hvac, x1 - 12 + i * 4, 3.6, sz + 3, g); }

  // ring beyond the fence: big blocks at the far edge of the yard, a second site on each side, joined by pipe racks
  
  building(x0 - 34, b.cz - b.d * 0.2, 36, 30, 10);  solar(x0 - 34, b.cz - b.d * 0.2, 36, 30, 10);
  building(x0 - 34, b.cz + b.d * 0.65, 28, 22, 8);
  building(x1 + 38, b.cz - b.d * 0.3, 40, 26, 9);   solar(x1 + 38, b.cz - b.d * 0.3, 40, 26, 9);
  building(x1 + 34, b.cz + b.d * 0.5, 30, 22, 7);
  building(b.cx - 40, z0 - 34, 44, 24, 9);
  building(b.cx + 28, z0 - 30, 36, 20, 8);
  pipes(x0 - 14, b.cz - b.d * 0.2, x0 + inset, b.cz - b.d * 0.2); pipes(x1 - inset, b.cz - b.d * 0.3, x1 + 18, b.cz - b.d * 0.3);
  for (const [px, pz] of [[x0 - 14, b.cz + b.d * 0.65], [x1 + 14, b.cz + b.d * 0.5]]) pallets(px - 4, pz + 14, 4, 2);

  // light poles at the corners, warm heads that bloom
  const lamp = new THREE.MeshBasicMaterial({ color: grey(0xeeeeee) });
  for (const [x, z] of [[x0 + 3, z0 + 3], [x1 - 3, z0 + 3], [x0 + 3, z1 - 3], [x1 - 3, z1 - 3]]) {
    box(0.25, 9, 0.25, pole, x, 4.5, z, g);
    box(1.4, 0.18, 0.5, lamp, x, 9.1, z, g);
  }

  // road past the gate: asphalt with a dashed centre line, plus a short drive from the gate to the yard
  const roadZ = z1 + 12;
  const road = new THREE.Mesh(new THREE.PlaneGeometry(700, 10), mat(0x1b2023, 0.98));
  road.rotation.x = -Math.PI / 2;
  road.position.set(b.cx, -0.18, roadZ);
  road.receiveShadow = true;
  g.add(road);
  const drive = new THREE.Mesh(new THREE.PlaneGeometry(10, 12), mat(0x1b2023, 0.98));
  drive.rotation.x = -Math.PI / 2;
  drive.position.set(b.cx, -0.175, z1 + 6);
  g.add(drive);
  const dashes = new THREE.InstancedMesh(new THREE.PlaneGeometry(3, 0.22), mat(0xd9d4bd, 0.9), 70);
  for (let i = 0; i < 70; i++) {
    const q = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    q.setPosition(b.cx - 350 + i * 10, -0.17, roadZ);
    dashes.setMatrixAt(i, q);
  }
  g.add(dashes);

  return g;
}
