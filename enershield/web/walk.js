// Commissioning walk (walk.html): place machines and cameras at their surveyed floor positions, give their
// sensors the node (and parts) they are wired to, and save a new layout (the editor's /layout/check and
// /layout/save). Chrome on Android: WebXR immersive-ar + hit-test (ARCore). Anywhere else: tap the map instead.
// The math and the layout edits are in walk_logic.js (tested).
import * as THREE from "three";
import { similarity, apply, invert, residual, snapCorner, parseNode, placeItem, moveTo, reproject, needs, KITS } from "./walk_logic.js";

const $ = id => document.getElementById(id);
const NS = "http://www.w3.org/2000/svg";
const STORE = "enershield.walk";
const copy = o => structuredClone(o);

let plant = { v: 1, plant: "New plant", zones: [] }, plan = null;
let refs = { A: null, B: null, C: null };           // reference points on the plan (plant metres)
let taps = { A: null, B: null, C: null };           // the same points tapped on the AR floor ([x, y, z]) this session
let T = null, floorY = 0, epoch = 0, sessionNo = 0; // AR -> plant, AR floor height; bumped at every alignment / AR session
let placements = [];                                 // this walk: {kind, id, ar:[x,z]|null, session, epoch}
let mapPick = null, want = null, sel = null;         // map pick (A/B/C/place/move), AR tap wanted, selection
let source = null, checkOk = false;                  // "live" | "file": which Open button is lit; the last check passed
const undo = [];

// ---------------- messages and state
let hintTimer = 0;   // the map message clears itself after 6 s; the AR prompt stays (it is the instruction in AR)
const hint = t => { $("hint").textContent = t; $("ar-prompt").textContent = t; clearTimeout(hintTimer); if (t) hintTimer = setTimeout(() => { $("hint").textContent = ""; }, 6000); };
function save() {
  try { localStorage.setItem(STORE, JSON.stringify({ plant, plan, refs, placements, source })); } catch { /* storage full or off */ }
}
function remember() { undo.push(JSON.stringify({ plant, placements })); if (undo.length > 100) undo.shift(); }
function changed() { save(); render(); scheduleCheck(); }

// ---------------- the map
const svg = $("wmap");
const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent?.append(e); return e; };
const items = () => plant.zones.flatMap(z => [...(z.assets ?? []).map(o => ["assets", o]), ...(z.cameras ?? []).map(o => ["cameras", o])]);
function render() {
  svg.replaceChildren();
  const boxes = plant.zones.map(z => [z.x, z.y, z.x + z.w, z.y + z.h]);
  if (plan) boxes.push([plan.x, plan.y, plan.x + plan.w, plan.y + plan.h]);
  const b = boxes.length ? boxes.reduce((a, c) => [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[2], c[2]), Math.max(a[3], c[3])]) : [0, 0, 40, 30];
  const pad = 2, w = b[2] - b[0] + 2 * pad, h = b[3] - b[1] + 2 * pad, r = Math.max(w, h) / 90;
  svg.setAttribute("viewBox", `${b[0] - pad} ${b[1] - pad} ${w} ${h}`);
  if (plan) el("image", { href: plan.image, x: plan.x, y: plan.y, width: plan.w, height: plan.h, preserveAspectRatio: "none", opacity: 0.4, class: "inv" }, svg);
  // every label stays inside its zone: a zone name shrinks to fit; a machine label flips left, then shrinks
  const shrink = (t, room) => { const w = t.getBBox().width; if (w > room) t.setAttribute("font-size", parseFloat(t.getAttribute("font-size")) * room / w); };
  for (const z of plant.zones) {
    el("rect", { x: z.x, y: z.y, width: z.w, height: z.h, class: "zone" }, svg);
    const t = el("text", { x: z.x + r, y: z.y + 2.4 * r, "font-size": 1.9 * r, class: "zlabel" }, svg);
    t.textContent = z.name; shrink(t, z.w - 2 * r);
  }
  for (const z of plant.zones) for (const [kind, o] of [...(z.assets ?? []).map(o => ["assets", o]), ...(z.cameras ?? []).map(o => ["cameras", o])]) {
    if (o.x == null) continue;
    const isSel = sel?.id === o.id, isNew = placements.some(p => p.id === o.id);
    const g = el("g", { class: `item ${isSel ? "sel" : ""} ${isNew ? "new" : ""}` }, svg);
    if (kind === "cameras") el("rect", { x: o.x - r * 0.8, y: o.y - r * 0.8, width: 1.6 * r, height: 1.6 * r, class: "dot" }, g);
    else el("circle", { cx: o.x, cy: o.y, r: r * 0.9, class: "dot" }, g);
    const t = el("text", { x: o.x + 1.3 * r, y: o.y + 0.6 * r, "font-size": 1.6 * r }, g);
    t.textContent = o.id;
    const right = z.x + z.w - 0.5 * r - (o.x + 1.3 * r), left = o.x - 1.3 * r - (z.x + 0.5 * r);
    if (t.getBBox().width > right && left > right) { t.setAttribute("x", o.x - 1.3 * r); t.setAttribute("text-anchor", "end"); shrink(t, left); }
    else shrink(t, right);
  }
  for (const k of ["A", "B", "C"]) if (refs[k]) {
    const [x, y] = refs[k];
    el("path", { d: `M${x - r} ${y}h${2 * r}M${x} ${y - r}v${2 * r}`, class: "ref" }, svg);
    el("text", { x: x + r, y: y - r, "font-size": 2 * r, class: "reflabel" }, svg).textContent = k;
  }
  list();
  $("move").disabled = !sel;
  $("align-state").textContent = T ? `aligned · scale ${T.scale.toFixed(3)} · ${(T.angle * 180 / Math.PI).toFixed(0)}°` : (session ? "tap A and B on the floor" : "not aligned");
  $("align-state").className = `state ${T && Math.abs(T.scale - 1) > 0.05 ? "bad" : T ? "ok" : ""}`;
  for (const b of document.querySelectorAll("[data-pick]")) b.setAttribute("aria-pressed", String(mapPick === b.dataset.pick));
  for (const b of [$("place"), $("move")]) b.setAttribute("aria-pressed", String(mapPick === b.id));
  if (session) drawFloor();
  $("open-live").classList.toggle("on", source === "live");
  $("open-file").parentElement.classList.toggle("on", source === "file");
  guide();
}
// the judge's guide: each step ticks itself off as it is done
function guide() {
  const done = { refs: refs.A && refs.B, ar: Boolean(T), node: Boolean($("node").value.trim()) || placements.length > 0,
                 place: placements.length > 0, check: checkOk && placements.length > 0 };
  for (const li of document.querySelectorAll("[data-g]")) li.classList.toggle("ok", Boolean(done[li.dataset.g]));
  $("guide-n").textContent = `${Object.values(done).filter(Boolean).length}/5`;
}
$("demo-node").addEventListener("click", () => {
  const used = new Set(items().flatMap(([, o]) => (o.sensors ?? []).map(s => s.node)));
  let n = 1; while (used.has(`demo-node-${n}`)) n++;
  takeNode(`demo-node-${n}`); guide();
});
function toPlant(e) {
  const p = svg.createSVGPoint();
  p.x = e.clientX; p.y = e.clientY;
  const q = p.matrixTransform(svg.getScreenCTM().inverse());
  return [Math.round(q.x * 100) / 100, Math.round(q.y * 100) / 100];
}
svg.addEventListener("click", e => {
  const p = toPlant(e);
  if (["A", "B", "C"].includes(mapPick)) {
    refs = { ...refs, [mapPick]: snapCorner(plant.zones, p) };
    hint(`${mapPick} set at (${refs[mapPick].map(v => v.toFixed(1)).join(", ")}) m.`);
    if (mapPick !== "C" && session) T = null;                 // a moved reference needs new floor taps
    mapPick = null; return changed();
  }
  if (mapPick === "place" || mapPick === "move") { act(mapPick, p, null); mapPick = null; return render(); }
  const near = items().filter(([, o]) => o.x != null).map(([k, o]) => [Math.hypot(o.x - p[0], o.y - p[1]), k, o]).sort((a, b) => a[0] - b[0])[0];
  sel = near && near[0] < 1.5 ? { kind: near[1], id: near[2].id } : null;
  render();
});
for (const b of document.querySelectorAll("[data-pick]")) b.addEventListener("click", () => {
  mapPick = mapPick === b.dataset.pick ? null : b.dataset.pick;
  hint(mapPick ? `Tap reference ${mapPick} on the map (it snaps to a zone corner within 1.5 m).` : ""); render();
});

// ---------------- placing and moving (from an AR floor tap or a map tap)
function form() {
  const kit = $("kit").value;
  return { kit, kind: $("kind").value, name: $("name").value.trim(), node: $("node").value.trim(), source: $("source").value };
}
function act(what, p, ar) {
  try {
    if (what === "place") {
      const f = form();
      if (!KITS[f.kit].camera) {
        if (!f.node) throw new Error("Scan or type the node id first (printed under its QR).");
        f.node = parseNode(f.node).node;
      }
      const r = placeItem(plant, { ...f, x: p[0], y: p[1] });
      remember();
      plant = r.plant;
      const kind = KITS[f.kit].camera ? "cameras" : "assets";
      placements.push({ kind, id: r.id, ar, session: ar ? sessionNo : null, epoch: ar ? epoch : null });
      sel = { kind, id: r.id };
      $("name").value = ""; $("node").value = ""; $("ar-node").value = "";
      hint(`${r.id} placed in ${r.zone}${r.warn ? `. Note: ${r.warn}` : ""}.`);
    } else {
      if (!sel) return hint("Select a machine or camera first (tap it on the map or in the list).");
      const r = moveTo(plant, sel.kind, sel.id, p[0], p[1]);
      remember();
      plant = r.plant;
      placements = placements.filter(q => q.id !== sel.id).concat([{ kind: sel.kind, id: sel.id, ar, session: ar ? sessionNo : null, epoch: ar ? epoch : null }]);
      hint(r.warn ?? `${sel.id} moved to (${p[0].toFixed(1)}, ${p[1].toFixed(1)}) m.`);
    }
    changed();
  } catch (err) { hint(err.message); }
}
$("place").addEventListener("click", () => {
  if (session) { want = "place"; return hint("Aim at the machine's base on the floor and tap the screen."); }
  mapPick = mapPick === "place" ? null : "place"; hint(mapPick ? "Tap the machine's position on the map." : ""); render();
});
$("move").addEventListener("click", () => {
  if (session) { want = "move"; return hint(`Aim at ${sel?.id}'s new position and tap the screen.`); }
  mapPick = mapPick === "move" ? null : "move"; hint(mapPick ? `Tap ${sel.id}'s new position on the map.` : ""); render();
});
function doUndo() {
  if (!undo.length) return hint("Nothing to undo.");
  ({ plant, placements } = JSON.parse(undo.pop()));
  sel = null; hint("Undone."); changed();
}
$("undo").addEventListener("click", doUndo);

function list() {
  const ol = $("done");
  ol.replaceChildren(...placements.slice().reverse().map(p => {
    const z = plant.zones.find(q => (q[p.kind] ?? []).some(o => o.id === p.id));
    const o = z?.[p.kind]?.find(q => q.id === p.id);
    const li = document.createElement("li");
    const node = o?.sensors?.[0]?.node, todo = o && p.kind === "assets" && needs(o);
    li.textContent = `${p.id} · ${z?.id ?? "?"}${node ? ` · node ${node}` : ""}${p.ar ? " · AR" : " · map"}${todo ? ` · ${todo}` : ""}`;
    li.className = sel?.id === p.id ? "sel" : "";
    li.addEventListener("click", () => { sel = { kind: p.kind, id: p.id }; render(); });
    return li;
  }));
}

// ---------------- the form
for (const [k, K] of Object.entries(KITS)) $("kit").append(new Option(`${K.guard} · ${K.camera ? "camera" : K.kind.replace("_", " ")}`, k));
function kitChanged() {
  const K = KITS[$("kit").value];
  $("kind").replaceChildren(...(K.kinds ?? [K.kind ?? "camera"]).map(k => new Option(k, k)));
  $("kind-row").hidden = !K.kinds;
  $("source-row").hidden = !K.camera;
}
$("kit").addEventListener("change", kitChanged);
kitChanged();
function takeNode(text) {
  try {
    const n = parseNode(text);
    $("node").value = n.node; $("ar-node").value = n.node;
    if (n.kit) { $("kit").value = n.kit; kitChanged(); }
    hint(`Node ${n.node}${n.kit ? ` (${KITS[n.kit].guard})` : ""}. Now tap its base.`);
  } catch (err) { hint(err.message); }
}
$("node").addEventListener("change", e => { takeNode(e.target.value); guide(); });
$("ar-node").addEventListener("change", e => takeNode(e.target.value));
$("ar-node").addEventListener("input", e => { $("node").value = e.target.value; });   // a floor tap doesn't blur it

// ---------------- QR: the phone camera outside AR (BarcodeDetector; not on every browser)
let detector = null;
(async () => {
  try {
    if ("BarcodeDetector" in window && (await BarcodeDetector.getSupportedFormats()).includes("qr_code")) detector = new BarcodeDetector({ formats: ["qr_code"] });
  } catch { /* no detector: typing only */ }
  $("scan").hidden = !detector;
})();
let stream = null;
async function scanCamera() {
  const dlg = $("scanner"), video = $("cam");
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); }
  catch { return hint("No camera (or permission refused): type the node id printed under the QR."); }
  video.srcObject = stream; await video.play(); dlg.showModal();
  while (dlg.open) {
    const codes = await detector.detect(video).catch(() => []);
    if (codes.length) { takeNode(codes[0].rawValue); break; }
    await new Promise(r => setTimeout(r, 250));
  }
  closeScanner();
}
function closeScanner() { stream?.getTracks().forEach(t => t.stop()); stream = null; if ($("scanner").open) $("scanner").close(); }
$("scan").addEventListener("click", scanCamera);
$("scan-close").addEventListener("click", closeScanner);

// ---------------- AR (WebXR immersive-ar + hit-test)
let session = null, renderer, scene, cam3, reticle, hitSource, lastHit = null, floor = null, binding = null, scanWanted = false;
async function arSupported() { try { return Boolean(await navigator.xr?.isSessionSupported("immersive-ar")); } catch { return false; } }
arSupported().then(ok => {
  $("ar-start").hidden = !ok;
  $("mode").textContent = ok ? "AR ready on this phone: pick Ref A and Ref B, then Start AR." : "";   // no AR: the phone box already says so
});
$("ar-start").addEventListener("click", () => startAR().catch(err => hint(`AR could not start: ${err.message}`)));
async function startAR() {
  if (!refs.A || !refs.B) return hint("First pick Ref A and Ref B on the map (two zone corners), then press Start AR.");
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType("local");
    scene = new THREE.Scene();
    cam3 = new THREE.PerspectiveCamera();
    reticle = new THREE.Mesh(new THREE.RingGeometry(0.08, 0.11, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffc35a }));
    reticle.matrixAutoUpdate = false; reticle.visible = false;
    scene.add(reticle);
  }
  try {
    session = await navigator.xr.requestSession("immersive-ar", { requiredFeatures: ["hit-test", "dom-overlay"],   // without the overlay: no buttons, no exit
      optionalFeatures: ["camera-access"], domOverlay: { root: $("ar-ui") } });
  } catch (err) { session = null; return hint(`AR could not start: ${err.message}`); }
  const s = session;
  s.addEventListener("end", () => {                  // first: the session can end during the awaits below
    renderer.setAnimationLoop(null); session = null; hitSource = null; binding = null; T = null; want = null; scanWanted = false;
    $("ar-ui").hidden = true; render(); hint("AR ended: a new AR session needs a new alignment.");
  });
  sessionNo++; epoch++; T = null; taps = { A: null, B: null, C: null };
  try {
    await renderer.xr.setSession(s);
    hitSource = await s.requestHitTestSource({ space: await s.requestReferenceSpace("viewer") });
  } catch (err) { s.end().catch(() => {}); return hint(`AR could not start: ${err.message}`); }
  if (session !== s) return;                         // ended while starting
  binding = s.enabledFeatures?.includes("camera-access") && "XRWebGLBinding" in window ? new XRWebGLBinding(s, renderer.getContext()) : null;
  $("ar-scan").hidden = !(binding && detector);
  s.addEventListener("select", onSelect);
  $("ar-ui").hidden = false;
  want = "A";
  hint("Point at the floor and move slowly until a gold ring appears. Put the ring on corner A, then press Mark A (or tap the screen).");
  renderer.setAnimationLoop(frame);
  render();
}
// taps on the overlay's controls are not floor taps; a tap anywhere else is (the overlay root covers the whole screen,
// so cancelling every beforexrselect on it swallowed all floor taps: "tapping A or B does nothing")
$("ar-ui").addEventListener("beforexrselect", e => { if (e.target.closest("button, input, label, select")) e.preventDefault(); });
for (const b of document.querySelectorAll("[data-ar]")) b.addEventListener("click", () => {
  want = b.dataset.ar;
  if ((want === "A" || want === "B") && taps.A && taps.B) taps = { A: null, B: null, C: taps.C };   // re-align: both references again
  if (lastHit) return onSelect();                                       // the gold ring is on the floor: mark that spot now
  hint({ A: "Aim at reference A on the floor and tap.", B: "Aim at reference B on the floor and tap.",
         C: refs.C ? "Aim at check point C and tap." : "Pick check point C on the map first (exit AR).",
         place: "Aim at the machine's base and tap.", move: sel ? `Aim at ${sel.id}'s new position and tap.` : "Select it first." }[want]);
});
$("ar-undo").addEventListener("click", doUndo);
$("ar-exit").addEventListener("click", () => session?.end());
$("ar-scan").addEventListener("click", () => { scanWanted = true; hint("Hold the QR in view…"); });

function frame(_t, xr) {
  const ref = renderer.xr.getReferenceSpace();
  const hit = hitSource && xr.getHitTestResults(hitSource)[0];
  const pose = hit?.getPose(ref);
  reticle.visible = Boolean(pose);
  if (pose) { reticle.matrix.fromArray(pose.transform.matrix); const p = pose.transform.position; lastHit = [p.x, p.y, p.z]; }
  else lastHit = null;
  if (scanWanted) scanArCamera(xr, ref);
  renderer.render(scene, cam3);
}
function onSelect() {
  if (!want) return;
  if (!lastHit) return hint("No floor found yet: point the phone at the floor and move it slowly until the gold ring appears.");
  const ar = [lastHit[0], lastHit[2]];
  if (want === "A" || want === "B") {
    taps = { ...taps, [want]: lastHit };
    if (taps.A && taps.B) align();
    else { want = want === "A" ? "B" : "A"; hint(`Marked. Now put the ring on corner ${want} and press Mark ${want}.`); }
    return render();
  }
  if (want === "C") {
    if (!T || !refs.C) return hint("Align first, and pick C on the map.");
    return hint(`Check point C is off by ${residual(T, ar, refs.C).toFixed(2)} m.`);
  }
  if (!T) return hint("Align first: tap A and B on the floor.");
  act(want, apply(T, ar), ar);
}
function align() {
  try {
    const next = similarity([[taps.A[0], taps.A[2]], [taps.B[0], taps.B[2]]], [refs.A, refs.B]);
    let msg = `Aligned: scale ${next.scale.toFixed(3)}${Math.abs(next.scale - 1) > 0.05 ? " (far from 1: a wrong tap or a mis-scaled plan?)" : ""}.`;
    const old = placements.filter(p => p.ar && p.session === sessionNo && p.epoch === epoch);
    if (T && old.length && $("reproject").checked) {
      remember();
      const r = reproject(plant, old, next);
      plant = r.plant;
      msg += ` Re-projected ${old.length - r.kept.length} position(s); the largest move was ${r.maxShift.toFixed(2)} m.`;
      if (r.kept.length) msg += ` Kept ${r.kept.join(", ")} where they were: the new alignment puts them outside every zone (check A and B).`;
    }
    T = next; floorY = (taps.A[1] + taps.B[1]) / 2; epoch++;
    want = "place";
    hint(msg + " Now place machines (Place), or tap C to measure the error.");
    changed();
  } catch (err) { taps = { ...taps, B: null }; want = "B"; hint(err.message); }
}
function drawFloor() {                               // the layout drawn on the AR floor: a visible alignment check
  if (floor) { scene.remove(floor); floor.geometry.dispose(); floor = null; }
  if (!T) return;
  const y = floorY, pts = [];
  const seg = (p, q) => { const a = invert(T, p), b = invert(T, q); pts.push(a[0], y, a[1], b[0], y, b[1]); };
  for (const z of plant.zones) {
    const c = [[z.x, z.y], [z.x + z.w, z.y], [z.x + z.w, z.y + z.h], [z.x, z.y + z.h]];
    c.forEach((p, i) => seg(p, c[(i + 1) % 4]));
  }
  for (const [, o] of items()) if (o.x != null) { seg([o.x - 0.3, o.y], [o.x + 0.3, o.y]); seg([o.x, o.y - 0.3], [o.x, o.y + 0.3]); }
  const g = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  floor = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xd6ad5c }));
  scene.add(floor);
}
function scanArCamera(xr, ref) {                     // WebXR camera-access: read the AR camera frame, find a QR
  scanWanted = false;
  const view = xr.getViewerPose(ref)?.views.find(v => v.camera);
  if (!view || !binding || !detector) return hint("This phone doesn't share the AR camera: type the node id.");
  const gl = renderer.getContext(), { width: w, height: h } = view.camera;
  const tex = binding.getCameraImage(view.camera), prev = gl.getParameter(gl.FRAMEBUFFER_BINDING), fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const px = new Uint8ClampedArray(w * h * 4), row = w * 4, flip = new Uint8ClampedArray(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
  gl.deleteFramebuffer(fb);
  for (let y = 0; y < h; y++) flip.set(px.subarray(y * row, (y + 1) * row), (h - 1 - y) * row);   // GL rows are bottom-up
  detector.detect(new ImageData(flip, w, h)).then(c => (c.length ? takeNode(c[0].rawValue) : hint("No QR found: hold it closer, or type the id.")))
    .catch(() => hint("QR scan failed: type the node id."));
}

// ---------------- open, check, save (the editor's routes)
async function openLive() {
  try {
    const r = await fetch("plant.json");
    if (!r.ok) throw new Error(r.status);
    remember(); plant = await r.json(); placements = []; sel = null; source = "live";
    hint("Opened the running layout (camera sources are hidden; saving restores them)."); changed();
  } catch { hint("No running layout here: open a file."); }
}
$("open-live").addEventListener("click", openLive);
$("open-file").addEventListener("change", async e => {
  for (const f of [...e.target.files]) {
    let obj;
    try { obj = JSON.parse(await f.text()); } catch { hint(`${f.name} is not JSON.`); continue; }
    if (Array.isArray(obj?.zones)) { remember(); plant = obj; placements = []; sel = null; source = "file"; }
    else if (typeof obj?.image === "string" && [obj.x, obj.y, obj.w, obj.h].every(Number.isFinite)) plan = obj;
    else hint(`${f.name} is neither a plant layout nor a plan sidecar.`);
  }
  e.target.value = ""; changed();
});
let checkTimer = null;
function scheduleCheck() { clearTimeout(checkTimer); checkTimer = setTimeout(check, 500); }
async function check() {
  const st = $("check"), ul = $("errors");
  try {
    const r = await fetch("layout/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ layout: plant }) });
    const res = await r.json();
    st.textContent = res.ok ? "passes the contract" : `${res.errors.length} problem(s)`;
    st.className = `state ${res.ok ? "ok" : "bad"}`;
    checkOk = res.ok; guide();
    ul.replaceChildren(...(res.errors ?? []).map(t => Object.assign(document.createElement("li"), { textContent: t })));
  } catch { st.textContent = "check needs the twin server"; st.className = "state"; checkOk = false; guide(); }
}
$("save-toggle").addEventListener("click", () => {
  const pop = $("save-pop"), open = pop.hidden;
  pop.hidden = !open; $("save-toggle").setAttribute("aria-expanded", String(open));
  if (open) pop.elements.name.value ||= `${(plant.plant || "plant").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "plant"}-walk`;
});
$("save-pop").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target, msg = $("save-msg");
  const auth = btoa(String.fromCharCode(...new TextEncoder().encode(`${f.elements.user.value}:${f.elements.password.value}`)));
  msg.textContent = "Saving…";
  try {
    const r = await fetch("layout/save", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
      body: JSON.stringify({ name: f.elements.name.value, layout: plant, plan: plan && { image: plan.image, x: plan.x, y: plan.y, w: plan.w, h: plan.h } }) });
    const res = await r.json().catch(() => ({}));
    msg.textContent = r.status === 201 ? `Saved: ${res.path}` : `${res.error ?? `HTTP ${r.status}`}${res.errors ? ` (${res.errors.length} problems: see the list)` : ""}`;
    if (r.status === 201) f.elements.password.value = "";
  } catch { msg.textContent = "Saving needs the twin server (python -m twin)."; }
});

// ---------------- start: the last walk in this browser, else the running layout
let saved = null;
try { saved = JSON.parse(localStorage.getItem(STORE)); } catch { /* none */ }
if (saved?.plant?.zones) {
  ({ plant, refs } = saved); plan = saved.plan ?? null; source = saved.source ?? "live";   // a walk saved before sources were kept began from the running layout
  placements = (saved.placements ?? []).map(p => ({ ...p, session: null }));   // AR sessions don't survive a reload
  hint("Restored your last walk in this browser. “Open live” starts again from the running layout.");
  render(); scheduleCheck();
} else { render(); openLive(); }
