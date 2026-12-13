// 3D plant twin: an explorable model of the plant, lit by fusion's live alerts over MQTT.
// The twin never decides risk: colours come from fusion's Alert levels (Unknown when stale/offline).
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { PointerLockControls } from "three/addons/controls/PointerLockControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { buildPlant, applyLevels, studio, WALL_H } from "./world.js";
import { newLiveState, applyMessage, effectiveLevel, levelStyle, describeAlert, levelText, plantIndex, zoneNote, riskView,
         alertDetails, ui, soundFor, assetLevel, feedAdd, parseAlert } from "./logic.js";
import { liveConnection, operatorBox, alarmActions, idleSignOut, openDemo } from "./operator.js";
import { alarmSound } from "./sound.js";
import { demoMessages } from "./demo.js";
import { initExtras } from "./factory_extras.js";
import { loadFaults, injectAndTell, faultText } from "./inject.js";

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = id => document.getElementById(id);
const state = { ...newLiveState(), plant: null, demo: false, demoStart: 0, selected: null, hovered: null,
                view: "orbit", log: [], bootAt: performance.now(), announced: {} };
let conn = null;
const sound = alarmSound();
const now = () => performance.now();                       // monotonic: a clock change never makes old data fresh

// ---------------- text helpers (text only, never HTML)
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const k of kids) n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return n;
}
const sentence = label => label.charAt(0) + label.slice(1).toLowerCase();
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const t = (key, vars) => ui(state.i18n, key, state.lang, vars);
const human = s => s.replaceAll("_", " ");

// ---------------- live level per zone (same rule as the 2D map)
const fusionOnline = () => state.status.fusion === "online";
let override = null, extras = null;                       // override: the incident replay's levels (recorded, not live)
function levelOf(zid) {
  if (override) return override.level(zid);
  const a = state.alerts[zid];
  return effectiveLevel(a?.alert ?? null, a?.receivedAt ?? 0, now(), fusionOnline(), state.connected || state.demo);
}
const alertOf = zid => (override ? override.alert(zid) : state.alerts[zid]?.alert ?? null);
const machineLevel = (zid, aid) => assetLevel(aid, levelOf(zid), alertOf(zid), state.risks[`${zid}/${aid}`], now());

// ---------------- renderer, scene, camera
const stage = $("stage");
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
stage.append(renderer.domElement);

const labels = new CSS2DRenderer();
labels.setSize(innerWidth, innerHeight);
labels.domElement.className = "label-layer";
Object.assign(labels.domElement.style, { position: "fixed", inset: "0" });
stage.append(labels.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.1, 800);


const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.6, 0.55, 0.96);
composer.addPass(bloom);
composer.addPass(new OutputPass());

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = 1.42;
controls.minDistance = 3;
controls.maxDistance = 160;
controls.screenSpacePanning = false;

const walker = new PointerLockControls(camera, document.body);

function frameViewport() {
  const shift = innerWidth > 900 ? 150 : 0;                 // centre the plant right of the 300 px side panel
  camera.setViewOffset(innerWidth, innerHeight, -shift, 0, innerWidth, innerHeight);
}
frameViewport();

// ---------------- plant
try { await Promise.race([document.fonts.load("600 64px 'Barlow Condensed'"), new Promise(r => setTimeout(r, 1500))]); } catch {}
function fatal(text) {
  const n = el("p", { class: "fatal", role: "alert" }, text);
  document.body.append(n);
}
state.plant = await fetch("plant.json").then(r => (r.ok ? r.json() : null)).catch(() => null);
state.i18n = await fetch("i18n.json").then(r => (r.ok ? r.json() : null)).catch(() => null);   // English still works without it
const config = await fetch("config.json").then(r => (r.ok ? r.json() : {})).catch(() => ({}));
const history = await fetch("incidents.json").then(r => (r.ok ? r.json() : [])).catch(() => []);
if (!state.plant?.zones?.length) {
  fatal(ui(state.i18n, "plant_failed", "en"));
  throw new Error("plant layout failed to load");
}
state.zones = plantIndex(state.plant);
try { state.lang = localStorage.getItem("enershield-lang") === "hi" ? "hi" : "en"; } catch { state.lang = "en"; }
const lvlText = lvl => state.lang === "hi" ? levelText(lvl, "hi", state.i18n) : lvl === "unknown" ? "No data" : sentence(levelStyle(lvl).label);
const langBtn = $("lang");
const setLang = lang => {
  state.lang = lang;
  try { localStorage.setItem("enershield-lang", lang); } catch {}
  langBtn.textContent = lang === "hi" ? "English" : "हिंदी";
  langBtn.setAttribute("lang", lang === "hi" ? "en" : "hi");
  panelKey = null;
  actionsKey = null;
  renderStatic();
  renderOperator();
  renderUI();
  renderLog();
};
/** Fixed controls in the page language (view buttons, links, hints). */
function renderStatic() {
  for (const b of document.querySelectorAll(".seg button")) setText(b, t(`view_${b.dataset.view}`));
  $("view-group").setAttribute("aria-label", t("view_group"));
  setText($("open-2d"), t("open_2d"));
  setText($("walk-hint"), t("walk_hint"));
  $("panel-close").setAttribute("aria-label", t("close_details"));
  const sb = $("sound");
  setText(sb, t(sound.blocked ? "sound_blocked" : sound.on ? "sound_on" : "sound_off"));
  sb.setAttribute("aria-pressed", String(sound.on));
  sb.title = t("sound_hint");
}
$("sound").addEventListener("click", () => { sound.toggle(); renderStatic(); renderUI(); });
langBtn.addEventListener("click", () => setLang(state.lang === "hi" ? "en" : "hi"));
langBtn.textContent = state.lang === "hi" ? "English" : "हिंदी";
langBtn.setAttribute("lang", state.lang === "hi" ? "en" : "hi");
langBtn.hidden = !state.i18n;                          // no wording table: English only, never raw keys
if (!state.i18n) state.lang = "en";
const hiAttr = () => (state.lang === "hi" ? { lang: "hi" } : {});   // only the Hindi text is marked Hindi
const isCamera = (zoneId, id) => !!state.plant.zones.find(z => z.id === zoneId)?.cameras?.some(c => c.id === id);
$("plant-name").textContent = state.plant.plant;
const clock = () => setText($("clock"), new Date().toLocaleTimeString([], { hour12: false }));
clock(); setInterval(clock, 1000);
document.title = `${state.plant.plant}: 3D plant twin`;
const world = buildPlant(state.plant, scene);
const B = world.bounds, SPAN = Math.max(B.w, B.d);
const centre = new THREE.Vector3(B.cx, 0, B.cz);

studio(scene, renderer, B);

// ---------------- labels
const zoneLabels = {};
for (const [id, o] of Object.entries(world.zones)) {
  const div = el("div", { class: "zlabel" }, el("b", {}, o.zone.name), el("span", {}, ""));
  const lab = new CSS2DObject(div);
  lab.position.copy(o.labelAnchor);
  scene.add(lab);
  zoneLabels[id] = div;
}
const hoverDiv = el("div", { class: "alabel" });
const hoverLabel = new CSS2DObject(hoverDiv);
hoverLabel.visible = false;
scene.add(hoverLabel);

// ---------------- camera moves
const home = () => {
  const az = -0.55, el_ = 0.66, d = SPAN * 1.78;
  return { pos: new THREE.Vector3(B.cx + Math.sin(az) * Math.cos(el_) * d, Math.sin(el_) * d, B.cz + Math.cos(az) * Math.cos(el_) * d),
           target: centre.clone() };
};
let flight = null;
function fly(pos, target, ms = 1100) {
  if (reduced) { camera.position.copy(pos); controls.target.copy(target); return; }
  flight = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos, t1: target, start: performance.now(), ms };
}
const ease = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

function focusOn(sel) {
  if (!sel || state.view === "walk") return;
  const keep = camera.position.clone().sub(controls.target).setY(0).normalize();
  if (keep.lengthSq() < 0.01) keep.set(-0.5, 0, 0.85).normalize();
  if (sel.asset) {
    const a = world.assets[`${sel.zone}/${sel.asset}`];
    const d = Math.max(7, a.radius * 3.2);
    fly(a.anchor.clone().add(keep.multiplyScalar(d * 0.82)).setY(a.anchor.y + d * 0.55), a.anchor.clone().setY(a.anchor.y * 0.5));
  } else {
    const z = world.zones[sel.zone], d = Math.max(z.zone.w, z.zone.h) * 1.25;
    fly(z.centre.clone().add(keep.multiplyScalar(d * 0.7)).setY(d * 0.72), z.centre.clone());
  }
}

// ---------------- intro: walls rise from the slab while the camera settles (once)
const intro = { start: performance.now(), done: reduced };
const h = home();
if (reduced) { camera.position.copy(h.pos); controls.target.copy(h.target); }
else {
  camera.position.copy(h.pos.clone().sub(centre).multiplyScalar(1.45).add(centre).setY(h.pos.y * 1.7));
  controls.target.copy(centre);
  fly(h.pos, h.target, 2600);
  for (const w of world.walls) w.userData.delay = 150 + w.position.distanceTo(centre) * 22;
}
function runIntro(now) {
  const t = now - intro.start;
  let all = true;
  for (const w of world.walls) {
    const k = Math.min(1, Math.max(0, (t - w.userData.delay) / 650));
    const e = 1 - Math.pow(1 - k, 3);
    w.scale.y = Math.max(0.001, e);
    w.position.y = (WALL_H / 2) * e;
    if (k < 1) all = false;
  }
  world.frame.position.y = -2 * (1 - Math.min(1, Math.max(0, (t - 900) / 1100)) ** 0.5);
  if (all && t > 2100) { intro.done = true; world.frame.position.y = 0; }
}

// ---------------- picking
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function pickAt(x, y) {
  ndc.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hits = ray.intersectObjects(world.pickables, false);
  return (hits.find(h => h.object.userData.pick.asset) ?? hits[0])?.object.userData.pick ?? null;
}
const nameOf = sel => {
  const z = state.plant.zones.find(z => z.id === sel.zone);
  if (!sel.asset) return z.name;
  return world.assets[`${sel.zone}/${sel.asset}`]?.asset.name ?? sel.asset;
};
let downAt = null;
renderer.domElement.addEventListener("pointerdown", e => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener("pointermove", e => {
  if (state.view === "walk") return;
  const p = pickAt(e.clientX, e.clientY);
  state.hovered = p;
  renderer.domElement.style.cursor = p ? "pointer" : "";
  hoverLabel.visible = !!p?.asset;
  if (p?.asset) {
    hoverDiv.textContent = nameOf(p);
    hoverLabel.position.copy(world.assets[`${p.zone}/${p.asset}`].anchor);
  }
});
renderer.domElement.addEventListener("pointerleave", () => { state.hovered = null; hoverLabel.visible = false; });
renderer.domElement.addEventListener("pointerup", e => {
  if (!downAt || state.view === "walk" || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  const p = pickAt(e.clientX, e.clientY);
  if (p) select(p);
});

function select(sel, fly_ = true) {
  state.selected = sel;
  if (fly_) focusOn(sel);
  panelKey = "";
  renderUI();
}
$("panel-close").addEventListener("click", () => {
  state.selected = null;
  $("panel").hidden = true;
  renderUI();
  if (state.view === "orbit") { const h = home(); fly(h.pos, h.target); }
});

// ---------------- views
function setView(v) {
  if (v === "walk" && !walker.isLocked) {
    camera.position.set(B.cx, 1.7, B.cz + B.d / 2 - 2.5);
    camera.lookAt(B.cx, 1.7, B.cz);
    flight = null;
    walker.lock();
  }
  state.view = v;
  for (const b of document.querySelectorAll(".seg button")) b.setAttribute("aria-pressed", String(b.dataset.view === v));
  controls.enabled = v !== "walk";
  controls.enableRotate = v === "orbit";
  $("walk-hint").hidden = v !== "walk";
  if (v === "plan") fly(new THREE.Vector3(B.cx, SPAN * 1.35, B.cz + 0.01), centre.clone());
  if (v === "orbit") { const h = home(); fly(h.pos, h.target); }
}
for (const b of document.querySelectorAll(".seg button")) b.addEventListener("click", () => setView(b.dataset.view));
walker.addEventListener("unlock", () => { if (state.view === "walk") setView("orbit"); });
const keys = new Set();
addEventListener("keydown", e => { if (state.view === "walk") keys.add(e.code); });
addEventListener("keyup", e => keys.delete(e.code));
const fwd = new THREE.Vector3(), side = new THREE.Vector3();
function walk(dt) {
  const speed = (keys.has("ShiftLeft") || keys.has("ShiftRight") ? 6 : 2.8) * dt;
  camera.getWorldDirection(fwd).setY(0).normalize();
  side.crossVectors(fwd, camera.up).normalize();
  const mv = new THREE.Vector3();
  if (keys.has("KeyW") || keys.has("ArrowUp")) mv.add(fwd);
  if (keys.has("KeyS") || keys.has("ArrowDown")) mv.sub(fwd);
  if (keys.has("KeyD") || keys.has("ArrowRight")) mv.add(side);
  if (keys.has("KeyA") || keys.has("ArrowLeft")) mv.sub(side);
  if (mv.lengthSq()) camera.position.addScaledVector(mv.normalize(), speed);
  // ponytail: kept inside the building, walls are not solid (add wall collision if walking matters)
  camera.position.x = Math.min(B.cx + B.w / 2 - 0.6, Math.max(B.cx - B.w / 2 + 0.6, camera.position.x));
  camera.position.z = Math.min(B.cz + B.d / 2 - 0.6, Math.max(B.cz - B.d / 2 + 0.6, camera.position.z));
  camera.position.y = 1.7;
}

const RANK = { critical: 3, warning: 2, advisory: 1 };
let alarmCursor = -1;
$("next-alarm").addEventListener("click", () => {
  const alarms = state.plant.zones.map(z => z.id).filter(id => RANK[levelOf(id)])
    .sort((a, b) => RANK[levelOf(b)] - RANK[levelOf(a)]);
  if (!alarms.length) return;
  alarmCursor = (alarmCursor + 1) % alarms.length;
  const zid = alarms[alarmCursor], culprit = alertOf(zid)?.asset;
  if (state.view !== "orbit") setView("orbit");
  select(culprit && world.assets[`${zid}/${culprit}`] ? { zone: zid, asset: culprit } : { zone: zid });
});

// ---------------- UI
function renderZoneList() {
  const ul = $("zone-list");
  if (!ul.children.length) {
    for (const z of state.plant.zones) {
      const b = el("button", { class: "zone-btn", "data-zone": z.id },
        el("i", { class: "zone-btn__sw" }), el("span", { class: "zone-btn__name" }, z.name), el("span", { class: "zone-btn__lvl" }, ""));
      b.addEventListener("click", () => { if (state.view === "walk") walker.unlock(); select({ zone: z.id }); });
      ul.append(el("li", {}, b));
    }
  }
  for (const li of ul.children) {             // Inject: re-plays the zone's demo fault on the simulator (alerts follow live)
    const zid = li.querySelector(".zone-btn").dataset.zone, f = state.faults?.[zid];
    if (!f || li.querySelector(".zinject")) continue;
    const z = state.plant.zones.find(q => q.id === zid);
    const ib = el("button", { type: "button", class: "zinject", title: `Inject: ${faultText(f)} on ${nameOf({ zone: zid, asset: f.asset })} (simulated; clears itself in 2 minutes)`,
                              "aria-label": `Inject ${faultText(f)} in ${z.name} (simulated)` }, "Inject");
    ib.addEventListener("click", async () => { if (await injectAndTell(conn, f, z.name, nameOf({ zone: zid, asset: f.asset }))) select({ zone: zid, asset: f.asset }); });
    li.append(ib);
  }
  for (const b of ul.querySelectorAll(".zone-btn")) {
    const lvl = levelOf(b.dataset.zone), s = levelStyle(lvl);
    b.querySelector(".zone-btn__sw").dataset.level = lvl;
    const t = b.querySelector(".zone-btn__lvl");
    t.textContent = lvlText(lvl);
    t.lang = state.lang;
    t.dataset.level = lvl;
    b.setAttribute("aria-current", String(state.selected?.zone === b.dataset.zone && !state.selected.asset));
    const label = `${b.querySelector(".zone-btn__name").textContent}: ${t.textContent}`;
    if (b.getAttribute("aria-label") !== label) b.setAttribute("aria-label", label);
  }
}

function renderLabels() {
  for (const [id, div] of Object.entries(zoneLabels)) {
    const lvl = levelOf(id);
    const before = state.announced[id];
    state.announced[id] = lvl;
    if (before !== undefined && before !== lvl)        // speak real changes only, never the clock
      $("announce").textContent = t("zone_now", { zone: world.zones[id].zone.name, level: lvlText(lvl) });
    div.dataset.level = lvl;
    div.querySelector("span").textContent = lvlText(lvl);
    div.querySelector("span").lang = state.lang;
  }
}

function renderHealth() {
  const set = (id, ok, text) => {
    const n = $(id);
    n.classList.toggle("is-ok", ok);
    n.classList.toggle("is-bad", !ok);
    setText(n.querySelector("span"), text);
  };
  set("conn", state.connected, state.connected ? t("broker_connected") : t("broker_retrying"));
  set("fusion", fusionOnline(), fusionOnline() ? t("fusion_online") : t("fusion_offline"));
  const guards = Object.entries(state.status).filter(([s]) => !s.startsWith("sim-") && s !== "fusion");
  const down = guards.filter(([, v]) => v !== "online").map(([s]) => s);
  set("guards", guards.length > 0 && !down.length,
      !guards.length ? t("guards_none") : down.length ? t("guards_offline", { list: down.join(", ") })
                                                     : t("guards_online", { list: guards.map(([s]) => s).join(", ") }));
  const alarms = state.plant.zones.filter(z => RANK[levelOf(z.id)]).length;
  $("next-alarm").disabled = !alarms;
  $("next-alarm").textContent = alarms > 1 ? t("next_alarm_n", { n: alarms }) : t("next_alarm");
}

function renderNotice() {
  const n = $("notice"), waited = performance.now() - state.bootAt > 2500;
  $("demo-btn").textContent = t(state.demo ? "demo_stop" : "demo_start");   // the top-bar button is always there
  if (state.demo) {
    n.hidden = false;
    n.classList.add("is-demo");
    $("notice-text").textContent = t("demo_notice");
    $("demo-btn").textContent = t("demo_stop");
  } else if ((!state.connected || !fusionOnline()) && waited) {
    n.hidden = false;
    n.classList.remove("is-demo");
    $("notice-text").textContent = !state.connected
      ? t("notice_no_broker", { host: (config.broker ?? `${location.hostname}:9001`).replace(/^wss?:\/\//, "") })
      : t("notice_no_fusion");
    $("demo-btn").textContent = t("demo_start");
  } else n.hidden = true;
}

let panelKey = "", actionsKey = "";
const clockTime = ms => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const assetName = (zid, aid) => nameOf({ zone: zid, asset: aid });

function renderPanel() {
  const sel = state.selected, panel = $("panel");
  if (!sel) { panel.hidden = true; return; }
  const zone = state.plant.zones.find(z => z.id === sel.zone);
  const lvl = levelOf(sel.zone), entry = state.alerts[sel.zone], alert = entry?.alert;
  const r = sel.asset ? state.risks[`${sel.zone}/${sel.asset}`] : null;
  const rv = r ? riskView(r, now(), state.lang, state.i18n) : null;
  const note = zoneNote(entry, lvl, { now: now(), fusionOnline: fusionOnline(), connected: state.connected || state.demo,
                                      lang: state.lang, tb: state.i18n, zoneName: zone.name,
                                      assetName: alert?.asset ? assetName(zone.id, alert.asset) : undefined,
                                      camera: isCamera(zone.id, alert?.asset) });
  const key = JSON.stringify([sel, lvl, note, alert?.risk, alert?.acknowledged, alert?.shelved, alert?.escalation,
                              alert?.contributing?.map(c => [c.asset, c.score]), alert?.evidence, rv?.rows, rv?.note, state.lang]);
  renderActions(sel, lvl, alert);
  if (key === panelKey) return;                         // unchanged: don't rebuild (keeps keyboard focus)
  panelKey = key;
  const nodes = [];
  const stateBox = el("div", { class: "state", "data-level": lvl },
    el("b", hiAttr(), lvlText(lvl)),
    el("span", hiAttr(), lvl !== "unknown" && alert ? `${t("risk")} ${t("risk_value", { risk: alert.risk, l: alert.likelihood ?? "–", s: alert.severity })}`
                                                    : !fusionOnline() ? t("fusion_offline") : ""));
  const lists = d => {
    if (d.ack) nodes.push(el("p", { class: alert.acknowledged ? "acked" : "unacked", ...hiAttr() }, d.ack));
    if (d.escalation) nodes.push(el("p", hiAttr(), d.escalation));
    for (const [h, items] of [[t("why"), d.why], [t("contributors"), d.contributors], [t("no_data_from"), d.silent],
                              [t("shelved_heading"), d.shelved]])
      if (items.length) nodes.push(el("h3", hiAttr(), h), el("ul", {}, ...items.map(i => el("li", hiAttr(), i))));
  };
  if (!sel.asset) {
    nodes.push(el("h2", {}, zone.name), el("p", { class: "sub" }, `${t("severity")} ${t("of_5", { n: zone.severity })}, ${zone.w} m × ${zone.h} m`), stateBox);
    nodes.push(el("p", hiAttr(), note));
    if (alert && lvl !== "unknown") lists(alertDetails(alert, state.lang, state.i18n, assetName, clockTime));
    const items = [...(zone.assets ?? []), ...(zone.cameras ?? []).map(c => ({ ...c, kind: "camera" }))];
    if (items.length) {
      const ul = el("ul", { class: "assets" });
      for (const a of items) {
        const b = el("button", {}, el("span", {}, a.name ?? a.id), el("span", {}, human(a.kind ?? "")));
        b.addEventListener("click", () => select({ zone: zone.id, asset: a.id }));
        ul.append(el("li", {}, b));
      }
      nodes.push(el("h3", hiAttr(), t("machines_cameras")), ul);
    }
  } else {
    const kind = world.assets[`${sel.zone}/${sel.asset}`]?.asset.kind ?? "";
    nodes.push(el("h2", {}, nameOf(sel)), el("p", { class: "sub" }, `${human(kind)} in ${zone.name}`), stateBox);
    if (!rv) nodes.push(el("p", hiAttr(), t("no_guard_view")));
    else {
      nodes.push(el("dl", rv.expired ? { class: "expired" } : {}, ...rv.rows.flatMap(([k, v]) => [el("dt", hiAttr(), k), el("dd", hiAttr(), v)])));
      if (rv.note) nodes.push(el("p", { class: "expired-note", ...hiAttr() }, rv.note));
      if (rv.why.length) nodes.push(el("h3", hiAttr(), t("why")), el("ul", {}, ...rv.why.map(w => el("li", hiAttr(), w))));
    }
    const back = el("button", { class: "ghost", ...hiAttr() }, t("back_to", { zone: zone.name }));
    back.addEventListener("click", () => select({ zone: zone.id }));
    nodes.push(el("p", {}, ""), back);
  }
  $("panel-body").replaceChildren(...nodes);
  panel.hidden = false;
}

/** Operator actions live outside the panel body: rebuilt only when the alarm or the sign-in changes. */
function renderActions(sel, lvl, alert) {
  const key = JSON.stringify([sel.zone, sel.asset, lvl, alert?.alert_id, alert?.acknowledged, alert?.shelved, alert?.asset,
                              alert?.hazard, alert?.escalation?.rule, conn?.user, state.demo, state.lang]);
  if (key === actionsKey) return;
  actionsKey = key;
  const box = !sel.asset && alert && conn?.user && !state.demo && lvl !== "unknown" ? alarmActions(alert, conn, t) : null;
  $("panel-actions").replaceChildren(...(box ? [box] : []));
}

function renderOperator() {
  $("panel-operator").replaceChildren(...(state.demo || !conn || config.demo_operator ? [] : [operatorBox(conn, t)]));
  actionsKey = null;
}

const zoneName = zid => state.plant.zones.find(z => z.id === zid)?.name ?? zid;
function renderLog() {
  $("log").replaceChildren(...state.log.slice(0, 14).map(e => {
    const a = e.alert, d = new Date(e.at);
    const time = new Date().toDateString() === d.toDateString()
      ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
      : d.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const li = el("li", { class: e.kind === "ack" ? "ack" : "", title: "Click to read the whole alert" }, el("time", {}, time), el("i", { "data-level": a.level }),
      el("span", hiAttr(), e.kind === "ack" ? t("acked_entry", { zone: zoneName(a.zone), by: e.by })
        : state.lang === "hi"
        ? describeAlert(a, "hi", state.i18n, zoneName(a.zone), a.asset ? nameOf({ zone: a.zone, asset: a.asset }) : undefined,
                        isCamera(a.zone, a.asset))
        : `${zoneName(a.zone)}: ${a.message.replace(/^[A-Za-z]+: /, "")}`));
    const rp = el("button", { type: "button", class: "ghost replay-from" }, "Replay from here");
    rp.addEventListener("click", ev => { ev.stopPropagation(); extras?.replayFrom(e.at); });
    li.append(rp);
    li.addEventListener("click", () => li.classList.toggle("open"));    // one line; the whole alert on click
    return li;
  }));
}

function renderUI() {
  const lost = state.everConnected && !state.connected;              // blind: say so by sound too
  sound.update(state.demo || override ? null : lost ? "lost" : soundFor(state.plant.zones.map(z => ({ level: levelOf(z.id), alert: alertOf(z.id) }))));
  renderStatic();
  renderZoneList();
  renderLabels();
  renderHealth();
  renderNotice();
  renderPanel();
}

// ---------------- data: live MQTT, or a labelled demo replay
/** The log starts from fusion's incident log (it survives a reload); live news is added by feedAdd(). */
function liveHistory() {
  const log = [];
  for (const line of Array.isArray(history) ? history : []) {
    const a = parseAlert(JSON.stringify(line));
    if (a && state.zones[a.zone]) feedAdd(log, a, 20);
  }
  return log;
}
function ingest(topic, text, opts) {
  const r = applyMessage(state, topic, text, { ...opts, zones: state.zones });
  if (r?.kind === "risk") extras?.onRisk(r.risk);
  if (r?.kind === "alert") extras?.onAlert(r.alert);
  if (r?.kind === "alert" && feedAdd(state.log, r.alert, 20)) renderLog();
}

function connect() {
  conn = liveConnection(config.broker ?? `ws://${location.hostname}:9001`, "twin3d", {
    connect: () => { if (state.connected === false && state.everConnected) $("announce").textContent = t("broker_connected");
                     state.connected = state.everConnected = true; renderUI(); },
    close: () => { if (state.connected) $("announce").textContent = t("broker_retrying"); state.connected = false; renderUI(); },
    auth: () => { renderOperator(); renderUI(); },
    message: onLiveMessage,
  });
  renderOperator();
  if (openDemo(conn, config)) return;                       // hackathon demo: everyone is an operator, no sign-in
  idleSignOut(conn, config.idle_minutes, () => {
    $("panel-operator").replaceChildren(operatorBox(conn, t, t("signed_out_idle", { m: config.idle_minutes })));
  });
  conn.open();
}

function onLiveMessage(topic, payload, packet) {
    if (topic.startsWith("snapshot/")) { extras?.onSnapshot(topic, payload); return; }   // camera pictures: JPEG bytes
    try {
      const text = payload.toString();
      if (state.demo) {                                   // live fusion data always wins over the replay
        const live = (topic === "status/fusion" && text.includes('"online"') && !packet?.retain) || (topic.startsWith("alert/") && !packet?.retain);
        if (!live) return;
        stopDemo();
      }
      ingest(topic, text, { now: now(), retained: packet?.retain, expiryS: packet?.properties?.messageExpiryInterval });
    } catch (err) { console.error("ignored message that failed to process", topic, err); }
}

let demoTimer = null;
function demoTick() {
  const t = (Date.now() - state.demoStart) / 1000;
  for (const [topic, msg] of demoMessages(t)) ingest(topic, JSON.stringify(msg), { now: now() });
  renderUI();
}
function startDemo() {
  Object.assign(state, newLiveState(), { connected: state.connected, demo: true, demoStart: Date.now(), log: [] });
  renderOperator();
  renderLog();
  demoTick();
  demoTimer = setInterval(demoTick, 1000);
}
function stopDemo() {
  clearInterval(demoTimer);
  Object.assign(state, newLiveState(), { connected: state.connected, demo: false, log: liveHistory() });
  conn?.open();                                            // fetch the retained live state again (fusion's status too)
  renderOperator();
  renderLog();
  renderUI();
}
$("demo-btn").addEventListener("click", () => (state.demo ? stopDemo() : startDemo()));

// ---------------- loop
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  frameViewport();
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  labels.setSize(innerWidth, innerHeight);
  bloom.resolution.set(innerWidth, innerHeight);
});

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!intro.done) runIntro(now);
  if (flight) {
    const k = Math.min(1, (now - flight.start) / flight.ms), e = ease(k);
    camera.position.lerpVectors(flight.p0, flight.p1, e);
    controls.target.lerpVectors(flight.t0, flight.t1, e);
    if (k === 1) flight = null;
  }
  if (state.view === "walk") walk(dt); else controls.update();
  if (!reduced) for (const f of world.ctx.animate) f(now / 1000);
  extras?.frame(now);
  applyLevels(world, levelOf, alertOf, reduced ? 250 : Date.now(), state.hovered, state.selected, machineLevel);
  composer.render();
  labels.render(scene, camera);
  requestAnimationFrame(frame);
}

extras = initExtras({
  THREE, CSS2DObject, scene, world, state, el, $, parseAlert, incidents: Array.isArray(history) ? history : [],
  levelOf, alertOf, lvlText, home, fly, select, nameOf, getConn: () => conn,
  clearSelection: () => { state.selected = null; $("panel").hidden = true; renderUI(); },
  setOverride: o => { override = o; panelKey = ""; renderUI(); },
});
state.log = liveHistory();
loadFaults().then(f => { state.faults = f; renderZoneList(); });
renderStatic();
renderLog();
renderUI();
setInterval(renderUI, 1000);                              // staleness must show even with no messages
requestAnimationFrame(frame);
connect();
if (new URLSearchParams(location.search).has("demo")) startDemo();
