// Small line-art 3D figures that float in the fusion grid's three tall tiles, in the guard renders' gold line style:
//   nodata: a sensor node whose signal blinks out over a hatched grey zone tile (no data is never safe)
//   calm:   an alarm beacon whose beam turns fast, then slows and dims (alarms that calm down)
//   why:    a magnifying glass reading a waveform with a fault spike passing under it (every alarm says why)
import { useEffect, useRef } from "react";
import * as THREE from "three";

const GOLD = 0xd6ad5c, AMBER = 0xffb12b, GREY = 0x9aa2a6;
const line = (geo, color = GOLD, opacity = 0.9, angle = 20) =>
  new THREE.LineSegments(new THREE.EdgesGeometry(geo, angle), new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
const segs = (pts, color, opacity) =>
  new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
const arc = (r, a0, a1, color = AMBER) =>
  new THREE.Line(new THREE.BufferGeometry().setFromPoints(new THREE.EllipseCurve(0, 0, r, r, a0, a1).getPoints(24).map(p => new THREE.Vector3(p.x, p.y, 0))),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));

function build(kind) {
  const root = new THREE.Group(), p = {};
  if (kind === "nodata") {
    const tile = new THREE.Group(), hatch = [], H = 1.1;
    tile.add(line(new THREE.BoxGeometry(2 * H, 0.06, 2 * H), GREY, 0.7));
    for (let c = -2 * H + 0.22; c < 2 * H; c += 0.22) {                 // diagonal hatch x - z = c, clipped to the tile
      const a = Math.max(-H, c - H), b = Math.min(H, c + H);
      hatch.push(new THREE.Vector3(a, 0.04, a - c), new THREE.Vector3(b, 0.04, b - c));
    }
    tile.add(segs(hatch, GREY, 0.3));
    tile.position.y = -0.75;
    const node = new THREE.Group();
    node.add(line(new THREE.BoxGeometry(0.9, 0.5, 0.6)));
    node.add(line(new THREE.BoxGeometry(0.5, 0.06, 0.3), GOLD, 0.5).translateY(0.28));
    const ant = line(new THREE.CylinderGeometry(0.025, 0.025, 0.55, 6)); ant.position.set(0.3, 0.52, 0); node.add(ant);
    p.arcs = [0.22, 0.38, 0.54].map(r => { const a = arc(r, Math.PI * 0.2, Math.PI * 0.8); a.position.set(0.3, 0.82, 0); node.add(a); return a; });
    node.position.y = 0.25;
    root.add(tile, node);
    p.tile = tile; p.node = node;
  } else if (kind === "calm") {
    root.add(line(new THREE.CylinderGeometry(0.75, 0.85, 0.32, 28)).translateY(-0.7));
    root.add(line(new THREE.CylinderGeometry(0.55, 0.62, 0.12, 28), GOLD, 0.6).translateY(-0.48));
    root.add(line(new THREE.SphereGeometry(0.55, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2), GOLD, 0.55, 1).translateY(-0.42));
    const beam = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    for (const s of [1, -1]) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.55, 2.2, 24, 1, true), mat);
      cone.rotation.z = s * Math.PI / 2; cone.position.x = s * 1.1; beam.add(cone);
    }
    beam.position.y = -0.2; root.add(beam);
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 8), new THREE.MeshBasicMaterial({ color: AMBER, transparent: true }));
    core.position.y = -0.2; root.add(core);
    p.beam = beam; p.mat = mat; p.core = core;
  } else {
    const glass = new THREE.Group();
    glass.add(line(new THREE.TorusGeometry(0.62, 0.06, 6, 48), GOLD, 0.9, 40));
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.58, 48), new THREE.MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0.06, depthWrite: false }));
    glass.add(lens);
    const handle = line(new THREE.CylinderGeometry(0.07, 0.09, 0.95, 8));
    handle.rotation.z = Math.PI / 4; handle.position.set(0.78, -0.78, 0); glass.add(handle);
    glass.position.set(0.1, 0.2, 0.5);
    const N = 140, pos = new Float32Array(N * 3);
    const wave = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xe4e9e9, transparent: true, opacity: 0.75 }));
    wave.geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    wave.position.z = -0.2;
    root.add(wave, glass);
    p.glass = glass; p.wave = wave; p.N = N;
  }
  return { root, p };
}

function animate(kind, root, p, t) {
  root.position.y = Math.sin(t * 1.1) * 0.1;                          // every figure floats
  if (kind === "nodata") {
    root.rotation.y = -0.6 + Math.sin(t * 0.35) * 0.5;
    const c = t % 6;                                                    // 4 s of signal, then it goes quiet
    p.arcs.forEach((a, i) => { a.material.opacity = c < 4 ? 0.25 + 0.7 * Math.max(0, Math.sin((t * 3 - i) )) : 0.06; });
    p.tile.children[1].material.opacity = c < 4 ? 0.15 : 0.45;          // the zone turns hatched grey while it is silent
  } else if (kind === "calm") {
    root.rotation.y = Math.sin(t * 0.3) * 0.3;
    const c = (t % 8) / 8, k = c < 0.1 ? c / 0.1 : Math.max(0, 1 - (c - 0.1) / 0.7);   // raised, then calming down to clear
    p.beam.rotation.y += 0.02 + 0.16 * k;
    p.mat.opacity = 0.04 + 0.22 * k; p.core.material.opacity = 0.3 + 0.7 * k;
  } else {
    root.rotation.y = Math.sin(t * 0.4) * 0.35;
    const a = p.wave.geometry.attributes.position, sp = ((t * 0.5) % 1) * 4.4 - 2.2;   // the spike travels left to right
    for (let i = 0; i < p.N; i++) {
      const x = -1.7 + 3.4 * i / (p.N - 1), d = x - sp;
      a.setXYZ(i, x, 0.2 + Math.sin(x * 7 + t * 4) * 0.08 + Math.exp(-d * d * 40) * 0.55 * Math.sin(d * 60), 0);
    }
    a.needsUpdate = true;
    p.glass.position.x = 0.1 + Math.sin(t * 0.5) * 0.35; p.glass.rotation.z = Math.sin(t * 0.7) * 0.12;
  }
}

export default function Floater({ kind }) {
  const ref = useRef(null);
  useEffect(() => {
    const host = ref.current, still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    host.appendChild(renderer.domElement);
    const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
    const { root, p } = build(kind);
    scene.add(root);
    const size = () => {
      const w = host.clientWidth || 1, h = host.clientHeight || 1, d = 9.6 * Math.max(1, 0.85 / (w / h));   // far enough that the figure sits small in its tile; narrow tile: step back
      renderer.setSize(w, h, false); cam.aspect = w / h; cam.position.set(0, d * 0.22, d); cam.lookAt(0, 0, 0); cam.updateProjectionMatrix();
    };
    let raf = 0, on = false, dead = false;
    const t0 = performance.now();
    const draw = () => { if (dead) return; animate(kind, root, p, (performance.now() - t0) / 1000 + 1); renderer.render(scene, cam); };
    const frame = () => { draw(); if (on && !still && !dead) raf = requestAnimationFrame(frame); };   // the one loop
    const ro = new ResizeObserver(() => { size(); draw(); });             // a resize redraws once; it never starts a second loop
    const io = new IntersectionObserver(([e]) => { on = e.isIntersecting; cancelAnimationFrame(raf); if (on) raf = requestAnimationFrame(frame); });
    ro.observe(host); io.observe(host);
    return () => {
      dead = true; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect();
      scene.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
      renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    };
  }, [kind]);
  return <div ref={ref} className="floater" aria-hidden="true" />;
}
