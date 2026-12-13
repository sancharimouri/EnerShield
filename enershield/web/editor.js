// Layout editor (editor.html): draw a factory as a plant layout (plant.json) over its floor plan.
// The contract check and saving live on the twin server (/layout/check, /layout/save); the geometry is in
// editor_logic.js (tested). Plant metres, y down. The SVG's viewBox is the camera: zoom/pan change it.
import { snap, zoneAt, clampTo, metresPerPixel, addTouching, renameZone, renameAsset, moveZone, resizeZone, moveItem,
         uniqueId, renameSensor } from "./editor_logic.js";

const $ = id => document.getElementById(id);
const NS = "http://www.w3.org/2000/svg";
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const KINDS = ["motor", "pump", "compressor", "fan", "blower", "conveyor", "boiler", "panel", "air_monitor", "press", "furnace", "tank"];
const WORK = ["rest", "light", "moderate", "heavy", "very_heavy"];
const STORE = "enershield.layout-editor";
const svg = $("edmap");
const copy = o => structuredClone(o);

let plant = { v: 1, plant: "New plant", zones: [] };
let plan = null;                         // {image, x, y, w, h, nw, nh}: the floor-plan image, in plant metres
let sel = null;                          // {kind: "zone" | "assets" | "cameras", zone, id}
let tool = "select";
let view = { x: -5, y: -5, w: 80, h: 50 };
let drag = null;
let picks = [];                          // set-scale clicks, plant metres
let sensorTypes = ["vibration", "current", "temperature", "pressure", "level", "flow", "run_state"];
const undoStack = [], redoStack = [];

// ---------------- state changes
function commit(next, before = plant) {
  undoStack.push(JSON.stringify(before));
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  plant = next;
  changed();
}
function changed() {
  if (sel && !selected()) sel = null;
  render(); form(); scheduleCheck(); autosave();
  $("undo").disabled = !undoStack.length; $("redo").disabled = !redoStack.length;
  $("plant").value = plant.plant ?? "";
}
function step(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(plant));
  plant = JSON.parse(from.pop());
  changed();
}
const zoneOf = id => plant.zones.find(z => z.id === id);
function selected() {
  if (!sel) return null;
  const z = zoneOf(sel.zone);
  if (!z) return null;
  return sel.kind === "zone" ? z : (z[sel.kind] ?? []).find(o => o.id === sel.id) ?? null;
}
const allIds = kind => plant.zones.flatMap(z => (kind === "zone" ? [z.id] : (z[kind] ?? []).map(o => o.id)));
let hintTimer = 0;   // a message clears itself after 6 s
const hint = text => { $("hint").textContent = text ?? ""; clearTimeout(hintTimer); if (text) hintTimer = setTimeout(() => { $("hint").textContent = ""; }, 6000); };

// ---------------- view
const pxPerM = () => svg.clientWidth / view.w;
function fitAspect() { view.h = view.w * (svg.clientHeight || 1) / (svg.clientWidth || 1); }
function fit() {
  const boxes = plant.zones.map(z => [z.x, z.y, z.x + z.w, z.y + z.h]);
  if (plan) boxes.push([plan.x, plan.y, plan.x + plan.w, plan.y + plan.h]);
  if (!boxes.length) boxes.push([0, 0, 40, 25]);
  const x0 = Math.min(...boxes.map(b => b[0])), y0 = Math.min(...boxes.map(b => b[1]));
  const x1 = Math.max(...boxes.map(b => b[2])), y1 = Math.max(...boxes.map(b => b[3]));
  const aspect = (svg.clientHeight || 1) / (svg.clientWidth || 1), m = 0.08;
  view.w = Math.max(x1 - x0, (y1 - y0) / aspect) * (1 + 2 * m);
  fitAspect();
  view.x = (x0 + x1) / 2 - view.w / 2; view.y = (y0 + y1) / 2 - view.h / 2;
  render();
}
function toPlant(e) {
  const r = svg.getBoundingClientRect(), s = pxPerM();
  return [view.x + (e.clientX - r.left) / s, view.y + (e.clientY - r.top) / s];
}

// ---------------- drawing
const el = (name, attrs = {}, parent = null) => {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};
function autoPositions(z) {             // unpositioned machines/cameras: a row across the zone (the twin spreads them too)
  const loose = [...(z.assets ?? []).map(o => ["assets", o]), ...(z.cameras ?? []).map(o => ["cameras", o])]
    .filter(([, o]) => o.x == null || o.y == null);
  return new Map(loose.map(([k, o], i) => [k + o.id, [z.x + (i + 1) * z.w / (loose.length + 1), z.y + z.h / 2]]));
}
function render() {
  svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
  svg.replaceChildren();
  const s = pxPerM(), px = n => n / s;
  if (plan) el("image", { href: plan.image, x: plan.x, y: plan.y, width: plan.w, height: plan.h, preserveAspectRatio: "none",
                          opacity: $("plan-opacity").value, class: $("plan-invert").checked ? "inv" : "" }, svg);
  const g = el("g", {}, svg);
  for (const [stepM, cls] of [[1, "gridm"], [5, "gridM"]]) {
    if (stepM * s < 6) continue;                        // too dense to read: skip the 1 m lines when zoomed out
    for (let x = Math.ceil(view.x / stepM) * stepM; x < view.x + view.w; x += stepM)
      el("line", { x1: x, y1: view.y, x2: x, y2: view.y + view.h, class: cls, "vector-effect": "non-scaling-stroke" }, g);
    for (let y = Math.ceil(view.y / stepM) * stepM; y < view.y + view.h; y += stepM)
      el("line", { x1: view.x, y1: y, x2: view.x + view.w, y2: y, class: cls, "vector-effect": "non-scaling-stroke" }, g);
  }
  for (const z of plant.zones) {
    const isSel = sel?.kind === "zone" && sel.zone === z.id;
    const zg = el("g", { class: "zone" + (isSel ? " sel" : "") }, svg);
    el("rect", { x: z.x, y: z.y, width: z.w, height: z.h, "data-zone": z.id }, zg);
    const t = el("text", { x: z.x + px(8), y: z.y + px(18), "font-size": px(13) }, zg);
    t.textContent = z.name || z.id;
    const sv = el("text", { x: z.x + px(8), y: z.y + px(33), "font-size": px(10.5), class: "sev" }, zg);
    sv.textContent = `${z.id} · severity ${z.severity} · ${z.w.toFixed(1)} × ${z.h.toFixed(1)} m`;
  }
  for (const z of plant.zones) {
    const auto = autoPositions(z);
    for (const kind of ["assets", "cameras"]) for (const o of z[kind] ?? []) {
      const at = auto.get(kind + o.id) ?? [o.x, o.y];
      const isSel = sel?.kind === kind && sel.zone === z.id && sel.id === o.id;
      const ig = el("g", { class: "item" + (auto.has(kind + o.id) ? " auto" : "") + (isSel ? " sel" : ""),
                           "data-item": kind, "data-zone": z.id, "data-id": o.id }, svg);
      const r = px(7);
      if (kind === "assets") el("circle", { cx: at[0], cy: at[1], r, class: "dot" }, ig);
      else el("rect", { x: at[0] - r, y: at[1] - r, width: 2 * r, height: 2 * r, class: "dot",
                        transform: `rotate(45 ${at[0]} ${at[1]})` }, ig);
      const t = el("text", { x: at[0] + px(11), y: at[1] + px(4), "font-size": px(11) }, ig);
      const label = o.name || o.id;
      t.textContent = label.length > 24 ? label.slice(0, 23) + "…" : label;
      el("title", {}, ig).textContent = `${label} (${o.id})`;
    }
  }
  const z = sel?.kind === "zone" && zoneOf(sel.zone);
  if (z && tool === "select") {
    const h = px(9);
    for (const [c, x, y] of [["nw", z.x, z.y], ["ne", z.x + z.w, z.y], ["sw", z.x, z.y + z.h], ["se", z.x + z.w, z.y + z.h]])
      el("rect", { x: x - h / 2, y: y - h / 2, width: h, height: h, class: "handle " + c, "data-handle": c }, svg);
  }
  if (drag?.mode === "draw") {
    const [x0, y0, x1, y1] = drag.rect;
    el("rect", { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0), class: "draft" }, svg);
  }
  for (const p of picks) el("circle", { cx: p[0], cy: p[1], r: px(4), class: "pick" }, svg);
  if (picks.length === 2) el("line", { x1: picks[0][0], y1: picks[0][1], x2: picks[1][0], y2: picks[1][1], class: "pickline" }, svg);
  scaleBar(s);
}
function scaleBar(s) {
  const target = 120 / s, p = 10 ** Math.floor(Math.log10(target));
  const m = [5, 2, 1].map(k => k * p).find(v => v <= target) ?? p;
  $("bar").style.width = `${m * s}px`;
  $("bar-label").textContent = m >= 1 ? `${m} m` : `${Math.round(m * 100)} cm`;
}

// ---------------- pointer
const snapStep = e => ($("snap").checked && !e.altKey ? 0.5 : 0);
const sp = (e, [x, y]) => [snap(x, snapStep(e)), snap(y, snapStep(e))];

svg.addEventListener("pointerdown", e => {
  const p = toPlant(e), t = e.target;
  svg.setPointerCapture(e.pointerId);
  if (e.button === 1 || (tool === "select" && !t.closest("[data-zone],[data-handle],[data-item]"))) {
    drag = { mode: "pan", sx: e.clientX, sy: e.clientY, view: { ...view } };
    svg.classList.add("panning");
    if (e.button !== 1) { sel = null; render(); form(); }
    return;
  }
  if (tool === "zone") { const q = sp(e, p); drag = { mode: "draw", rect: [...q, ...q] }; return; }
  if (tool === "asset" || tool === "camera") return addItem(tool === "asset" ? "assets" : "cameras", sp(e, p));
  if (tool === "scale") return pickScale(p);
  const handle = t.closest("[data-handle]"), item = t.closest("[data-item]"), zone = t.closest("[data-zone]");
  if (handle) {
    drag = { mode: "resize", corner: handle.dataset.handle, before: plant, zone: sel.zone };
  } else if (item) {
    sel = { kind: item.dataset.item, zone: item.dataset.zone, id: item.dataset.id };
    drag = { mode: "item", before: plant, ...sel };
  } else if (zone) {
    sel = { kind: "zone", zone: zone.dataset.zone };
    drag = { mode: "zone", before: plant, start: p, zone: sel.zone };
  }
  render(); form();
});
svg.addEventListener("pointermove", e => {
  if (!drag) return;
  const p = toPlant(e);
  if (drag.mode === "pan") {
    const s = pxPerM();
    view.x = drag.view.x - (e.clientX - drag.sx) / s; view.y = drag.view.y - (e.clientY - drag.sy) / s;
  } else if (drag.mode === "draw") {
    drag.rect.splice(2, 2, ...sp(e, p));
  } else if (drag.mode === "zone") {
    const z0 = drag.before.zones.find(z => z.id === drag.zone);
    const nx = snap(z0.x + p[0] - drag.start[0], snapStep(e)), ny = snap(z0.y + p[1] - drag.start[1], snapStep(e));
    plant = { ...drag.before, zones: drag.before.zones.map(z => (z === z0 ? moveZone(z0, nx - z0.x, ny - z0.y) : z)) };
  } else if (drag.mode === "resize") {
    const z0 = drag.before.zones.find(z => z.id === drag.zone), [x, y] = sp(e, p);
    let x0 = z0.x, y0 = z0.y, x1 = z0.x + z0.w, y1 = z0.y + z0.h;
    if (drag.corner.includes("w")) x0 = Math.min(x, x1 - 0.5); else x1 = Math.max(x, x0 + 0.5);
    if (drag.corner.includes("n")) y0 = Math.min(y, y1 - 0.5); else y1 = Math.max(y, y0 + 0.5);
    plant = { ...drag.before, zones: drag.before.zones.map(z => (z === z0 ? resizeZone(z0, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }) : z)) };
  } else if (drag.mode === "item") {
    const q = sp(e, p);
    plant = copy(drag.before);
    Object.assign(zoneOf(drag.zone)[drag.kind].find(o => o.id === drag.id), { x: q[0], y: q[1] });
    drag.to = q;
  }
  render();
});
svg.addEventListener("pointerup", e => {
  const d = drag;
  drag = null;
  svg.classList.remove("panning");
  if (!d) return;
  if (d.mode === "draw") {
    const [x0, y0, x1, y1] = d.rect, w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
    if (w < 0.5 || h < 0.5) return render(), hint("Drag a larger rectangle (at least 0.5 m a side).");
    const id = uniqueId(allIds("zone"), "zone");
    const z = { id, name: `Zone ${plant.zones.length + 1}`, severity: 3, work_rate: "moderate", adjacent: [], assets: [],
                cameras: [], x: Math.min(x0, x1), y: Math.min(y0, y1), w, h };
    sel = { kind: "zone", zone: id };
    return commit({ ...plant, zones: [...plant.zones, z] });
  }
  if (d.mode === "item") {
    if (!d.to) return render();
    const next = moveItem(d.before, d.kind, d.zone, d.id, ...d.to);
    const home = next.zones.find(z => (z[d.kind] ?? []).some(o => o.id === d.id));
    if (home.id !== d.zone) hint(`Moved to ${home.name || home.id}.`);
    else if (zoneAt(next.zones, ...d.to) !== home && zoneAt(d.before.zones, ...d.to)) hint("Tied to its zone (a camera arms on it, or it is armed by a machine here).");
    sel = { kind: d.kind, zone: home.id, id: d.id };
    return commit(next, d.before);
  }
  if ((d.mode === "zone" || d.mode === "resize") && JSON.stringify(plant) !== JSON.stringify(d.before)) return commit(plant, d.before);
  render();
});
svg.addEventListener("wheel", e => {
  e.preventDefault();
  const [mx, my] = toPlant(e), k = Math.exp(e.deltaY * 0.0015);
  const w = Math.min(4000, Math.max(2, view.w * k)), f = w / view.w;
  view.x = mx - (mx - view.x) * f; view.y = my - (my - view.y) * f; view.w = w; fitAspect();
  render();
}, { passive: false });
let sized = false;                       // the first real size: fit the plant to it (start-up may run before layout)
new ResizeObserver(() => { if (!sized && svg.clientWidth) { sized = true; return fit(); } fitAspect(); render(); }).observe(svg);

function addItem(kind, [x, y]) {
  const z = zoneAt(plant.zones, x, y);
  if (!z) return hint("Click inside a zone: every machine and camera belongs to one.");
  const id = uniqueId(allIds(kind), kind === "assets" ? "machine" : "cam");
  const item = kind === "assets" ? { id, name: `Machine ${allIds("assets").length + 1}`, kind: "motor", sensors: [], x, y }
                                 : { id, name: `Camera ${allIds("cameras").length + 1}`, source: "", x, y };
  const next = copy(plant);
  (next.zones.find(q => q.id === z.id)[kind] ??= []).push(item);
  sel = { kind, zone: z.id, id };
  hint(kind === "cameras" ? "Set the camera's source (RTSP URL or secret:<id>) in the panel." : "");
  commit(next);
}

// ---------------- floor plan
$("plan-file").addEventListener("change", async e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  const image = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
  const img = await loadImage(image);
  plan = { image, x: 0, y: 0, nw: img.naturalWidth, nh: img.naturalHeight, w: img.naturalWidth * 0.05, h: img.naturalHeight * 0.05 };
  hint("Plan loaded at a guessed scale. Use Set scale: click two points whose distance you know.");
  autosave(); fit();
});
const loadImage = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("not an image")); i.src = src; });
function pickScale(p) {
  if (!plan) return hint("Load a floor-plan image first.");
  picks = picks.length >= 2 ? [p] : [...picks, p];
  $("scale-form").hidden = picks.length < 2;
  $("scale-msg").textContent = picks.length < 2 ? "Now click the second point." : "Type the real distance between the two points.";
  if (picks.length === 2) setTimeout(() => $("scale-m").focus(), 0);   // after the click's own focus change
  render();
}
$("scale-apply").addEventListener("click", () => {
  const toPx = ([x, y]) => [(x - plan.x) / plan.w * plan.nw, (y - plan.y) / plan.h * plan.nh];
  try {
    const mpp = metresPerPixel(toPx(picks[0]), toPx(picks[1]), parseFloat($("scale-m").value));
    plan = { ...plan, w: plan.nw * mpp, h: plan.nh * mpp };
    $("scale-msg").textContent = `Scale set: ${(1 / mpp).toFixed(1)} px per metre; the plan is ${plan.w.toFixed(1)} × ${plan.h.toFixed(1)} m.`;
    picks = []; $("scale-form").hidden = true; setTool("select"); autosave(); fit();
  } catch (err) { $("scale-msg").textContent = err.message; }
});
$("plan-opacity").addEventListener("input", render);
$("plan-invert").addEventListener("change", render);
$("plan-remove").addEventListener("click", () => { plan = null; autosave(); render(); });

// ---------------- selection form
const field = (label, input) => { const l = document.createElement("label"); l.append(label, input); return l; };
function input(value, onChange, attrs = {}) {
  const i = Object.assign(document.createElement(attrs.tag ?? "input"), { value: value ?? "" });
  for (const [k, v] of Object.entries(attrs)) if (k !== "tag") i.setAttribute(k, v);
  i.addEventListener("change", () => { i.classList.toggle("bad", onChange(i.value) === false); });
  return i;
}
function select(options, value, onChange) {
  const s = document.createElement("select");
  for (const o of options) s.append(new Option(String(o), String(o), false, String(o) === String(value)));
  s.addEventListener("change", () => onChange(s.value));
  return s;
}
// a dropdown in the page's style: closed, it shows the value; open, it lists every option and has a box to type
// another (Enter takes it). Typing is only possible while it is open.
function combo(options, value, onChange) {
  const wrap = Object.assign(document.createElement("div"), { className: "combo" });
  const head = Object.assign(document.createElement("button"), { type: "button", className: "combo__head" });
  head.innerHTML = `<span></span><i aria-hidden="true">▾</i>`; head.firstChild.textContent = value ?? "";
  head.setAttribute("aria-haspopup", "listbox"); head.setAttribute("aria-expanded", "false");
  const menu = Object.assign(document.createElement("div"), { className: "combo__menu", hidden: true });
  const type = Object.assign(document.createElement("input"), { placeholder: "Type a kind, or pick one", spellcheck: false });
  const list = Object.assign(document.createElement("div"), { className: "combo__list", role: "listbox" });
  menu.append(type, list); wrap.append(head, menu);
  menu.addEventListener("click", e => e.preventDefault());   // inside the field's <label>: a click in the menu must not re-press the head
  const pick = v => { v = v.trim(); if (v) { head.firstChild.textContent = v; onChange(v); } show(false); head.focus(); };
  const fill = () => list.replaceChildren(...options.filter(o => o.replace("_", " ").includes(type.value.trim().toLowerCase().replace("_", " "))).map(o => {
    const b = Object.assign(document.createElement("button"), { type: "button", role: "option", textContent: o.replace("_", " ") });
    b.dataset.v = o;
    b.toggleAttribute("aria-selected", o === head.firstChild.textContent); b.onclick = () => pick(o); return b; }));
  const away = e => { if (!wrap.contains(e.target)) show(false); };
  function show(on) {
    menu.hidden = !on; head.setAttribute("aria-expanded", String(on));
    if (on) { type.value = ""; fill(); type.focus(); addEventListener("pointerdown", away); } else removeEventListener("pointerdown", away);
  }
  head.onclick = () => show(menu.hidden);
  type.oninput = fill;
  type.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); pick(list.firstChild?.dataset.v ?? type.value); }   /* Enter: the first match, else what was typed (a new kind) */
                          if (e.key === "Escape") { show(false); head.focus(); } };
  return wrap;
}
const button = (text, onClick, cls = "") => Object.assign(document.createElement("button"), { type: "button", textContent: text, className: cls, onclick: onClick });
const num = v => (v === "" ? null : Number(v));
function edit(fn) {                      // apply fn to a copy of the selection; fn returns false to refuse
  const next = copy(plant), z = next.zones.find(q => q.id === sel.zone);
  const target = sel.kind === "zone" ? z : z[sel.kind].find(o => o.id === sel.id);
  if (fn(target, z, next) === false) return false;
  commit(next);
}
function form() {
  const box = $("form"), o = selected();
  box.replaceChildren();
  if (!o) return box.append(Object.assign(document.createElement("p"), { className: "hint", textContent: "Select a zone, machine or camera." }));
  const h = document.createElement("h2");
  h.textContent = { zone: "Zone", assets: "Machine", cameras: "Camera" }[sel.kind];
  box.append(h);
  const idInput = input(o.id, v => {
    if (!ID.test(v) || allIds(sel.kind).includes(v)) return false;
    const old = o.id;
    if (sel.kind === "zone") { sel = { ...sel, zone: v }; commit(renameZone(plant, old, v)); }
    else if (sel.kind === "assets") { const z = sel.zone; sel = { ...sel, id: v }; commit(renameAsset(plant, z, old, v)); }
    else {
      sel = { ...sel, id: v }; edit_(old, c => { c.id = v; });
      if (!("source" in o)) hint("Its hidden source was found by the old id: type the source again (or undo the rename).");
    }
  }, { pattern: ID.source, title: "lowercase letters, digits and '-'" });
  box.append(field("Id", idInput), field("Name", input(o.name, v => edit(t => { t.name = v; }))));
  if (sel.kind === "zone") zoneForm(box, o); else itemForm(box, o);
}
function edit_(oldId, fn) {                // edit an item addressed by its old id (after a rename)
  const next = copy(plant), z = next.zones.find(q => q.id === sel.zone);
  fn(z[sel.kind].find(c => c.id === oldId));
  commit(next);
}
function zoneForm(box, z) {
  const two = document.createElement("div"); two.className = "two";
  two.append(field("Severity (1–5)", select([1, 2, 3, 4, 5], z.severity, v => edit(t => { t.severity = Number(v); }))),
             field("Work rate", select(WORK, z.work_rate ?? "moderate", v => edit(t => { t.work_rate = v; }))));
  const geo = document.createElement("div"); geo.className = "two";
  const setRect = (k, v) => { const r = { x: z.x, y: z.y, w: z.w, h: z.h, [k]: v };
    if (!Number.isFinite(v) || r.w <= 0 || r.h <= 0) return false;
    const moved = moveZone(z, r.x - z.x, r.y - z.y), next = resizeZone(moved, r);
    commit({ ...plant, zones: plant.zones.map(q => (q.id === z.id ? next : q)) }); };
  for (const k of ["x", "y", "w", "h"]) geo.append(field(`${k} (m)`, input(z[k], v => setRect(k, num(v)), { type: "number", step: "0.1" })));
  const adj = document.createElement("div"); adj.className = "checks";
  for (const o of plant.zones.filter(q => q.id !== z.id)) {
    const c = Object.assign(document.createElement("input"), { type: "checkbox", checked: (z.adjacent ?? []).includes(o.id) });
    c.addEventListener("change", () => edit((t, _, next) => {          // adjacency must be two-sided (the contract)
      const other = next.zones.find(q => q.id === o.id);
      for (const [a, b] of [[t, other], [other, t]]) {
        a.adjacent = (a.adjacent ?? []).filter(i => i !== b.id);
        if (c.checked) a.adjacent.push(b.id);
      }
    }));
    const l = document.createElement("label"); l.append(c, o.name || o.id); adj.append(l);
  }
  const acts = document.createElement("div"); acts.className = "actions";
  acts.append(button("Add touching zones", () => commit(addTouching(plant, z.id))),
              button("Delete zone", () => remove(), "danger"));
  box.append(two, geo, field("Adjacent zones (gas, fire and heat can spread to them)", adj), acts,
             hintP(`${(z.assets ?? []).length} machines, ${(z.cameras ?? []).length} cameras. Deleting the zone deletes them too.`));
}
const hintP = t => Object.assign(document.createElement("p"), { className: "hint small", textContent: t });
function itemForm(box, o) {
  const KNOWN = sel.kind === "assets" ? ["id", "name", "kind", "x", "y", "sensors"] : ["id", "name", "source", "fps", "x", "y"];
  if (sel.kind === "assets") {
    // a dropdown of every kind (a datalist only suggested kinds matching the one already typed: "motor" showed only motor)
    box.append(field("Kind", combo(KINDS, o.kind, v => edit(t => { t.kind = v; }))));
  } else {
    box.append(field("Source (RTSP URL, file, or secret:<id>)", input(o.source, v => edit(t => { t.source = v; }))),
               field("Frames per second", input(o.fps ?? 2, v => { const f = num(v); if (!(f > 0 && f <= 30)) return false; edit(t => { t.fps = f; }); }, { type: "number", min: "0.1", max: "30", step: "0.5" })));
  }
  const pos = document.createElement("div"); pos.className = "two";
  for (const k of ["x", "y"]) pos.append(field(`${k} (m, blank = automatic)`, input(o[k], v => {
    const n = num(v);
    if (n !== null && !Number.isFinite(n)) return false;
    edit((t, z) => {
      if (n === null) { delete t.x; delete t.y; return; }
      const [x, y] = clampTo(z, k === "x" ? n : (t.x ?? n), k === "y" ? n : (t.y ?? n));
      Object.assign(t, { x, y });
    });
  }, { type: "number", step: "0.1" })));
  box.append(pos);
  if (sel.kind === "assets") box.append(sensorTable(o));
  const rest = Object.fromEntries(Object.entries(o).filter(([k]) => !KNOWN.includes(k)));
  const adv = input(JSON.stringify(rest, null, 1), v => {
    let extra;
    try { extra = JSON.parse(v || "{}"); } catch { return false; }
    if (!extra || typeof extra !== "object" || Array.isArray(extra) || KNOWN.some(k => k in extra)) return false;
    edit(t => { for (const k of Object.keys(t)) if (!KNOWN.includes(k)) delete t[k]; Object.assign(t, extra); });
  }, { tag: "textarea", spellcheck: "false" });
  box.append(field(sel.kind === "assets" ? "Advanced (JSON: boiler, bearing, ratings…)" : "Advanced (JSON: danger_zones, ppe, armed_by…)", adv));
  const acts = document.createElement("div"); acts.className = "actions";
  acts.append(button("Delete", () => remove(), "danger"));
  box.append(acts);
}
function sensorTable(a) {
  const wrap = document.createElement("div");
  const t = document.createElement("table"); t.className = "sensors";
  (a.sensors ?? []).forEach((s, i) => {
    const tr = t.insertRow();
    const set = (k, v) => edit(x => { if (v === "" || v == null) delete x.sensors[i][k]; else x.sensors[i][k] = v; });
    tr.insertCell().append(input(s.id, v => { if (!ID.test(v)) return false; commit(renameSensor(plant, sel.zone, sel.id, i, v)); }, { "aria-label": "sensor id", size: 9 }));
    tr.insertCell().append(select(sensorTypes, s.type, v => set("type", v)));
    tr.insertCell().append(select(["", "L1", "L2", "L3", "N"], s.phase ?? "", v => set("phase", v)));
    tr.insertCell().append(input(s.location, v => set("location", v), { "aria-label": "location", placeholder: "location", size: 7 }));
    tr.insertCell().append(button("×", () => edit(x => { x.sensors.splice(i, 1); })));
  });
  const add = button("Add sensor", () => edit(x => { (x.sensors ??= []).push({ id: uniqueId((x.sensors ?? []).map(s => s.id), "sensor"), type: "vibration" }); }));
  wrap.append(Object.assign(document.createElement("h3"), { textContent: "Sensors (type, phase, location)" }), t, add);
  return wrap;
}
function remove() {
  if (!sel) return;
  const next = copy(plant);
  if (sel.kind === "zone") {
    next.zones = next.zones.filter(z => z.id !== sel.zone);
    for (const z of next.zones) z.adjacent = (z.adjacent ?? []).filter(i => i !== sel.zone);
  } else {
    const z = next.zones.find(q => q.id === sel.zone);
    z[sel.kind] = z[sel.kind].filter(o => o.id !== sel.id);
  }
  sel = null;
  commit(next);
}

// ---------------- contract check, autosave, files
let checkTimer = 0, checkSeq = 0;
function scheduleCheck() { clearTimeout(checkTimer); checkTimer = setTimeout(check, 500); }
async function check() {
  const seq = ++checkSeq, pill = $("check"), list = $("errors");
  try {
    const r = await fetch("layout/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ layout: plant }) });
    const res = await r.json();
    if (seq !== checkSeq) return;                         // a newer edit is being checked
    if (!r.ok) throw new Error(res.error ?? r.status);
    pill.textContent = res.ok ? "Valid layout" : `${res.errors.length} problem${res.errors.length === 1 ? "" : "s"}`;
    pill.classList.toggle("bad", !res.ok); pill.classList.toggle("ok", res.ok);
    list.replaceChildren(...(res.ok ? [Object.assign(document.createElement("li"), { className: "ok", textContent: "Passes the plant contract." })]
                                    : res.errors.map(t => Object.assign(document.createElement("li"), { textContent: t }))));
  } catch {
    if (seq !== checkSeq) return;
    pill.textContent = "Check unavailable"; pill.classList.add("bad");
    list.replaceChildren(Object.assign(document.createElement("li"), { textContent: "The contract check needs the twin server (python -m twin)." }));
  }
}
let warnedQuota = false;
function autosave() {
  try { localStorage.setItem(STORE, JSON.stringify({ plant, plan, source })); }
  catch {
    try { localStorage.setItem(STORE, JSON.stringify({ plant, plan: null, source })); } catch { /* storage off: nothing to do */ }
    if (plan && !warnedQuota) { warnedQuota = true; hint("The plan image is too big to keep in this browser: keep the file to load it again."); }
  }
}
function download(name, obj) {
  const a = Object.assign(document.createElement("a"), { download: name,
    href: URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" })) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const slug = s => (s || "plant").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "plant";
const sidecar = () => plan && { image: plan.image, x: plan.x, y: plan.y, w: plan.w, h: plan.h };
$("export").addEventListener("click", () => {
  download(`${slug(plant.plant)}.json`, plant);
  if (plan) download(`${slug(plant.plant)}.plan.json`, sidecar());
  const blind = plant.zones.flatMap(z => z.cameras ?? []).filter(c => !("source" in c)).length;
  hint(blind ? `${blind} camera(s) have no source (the server hides them): fill them in, or Save to server, which restores them.` : "Exported.");
});
let source = null;   // "live" | "file": the chosen source, lit gold and kept with the session
const lit = which => { source = which; $("open-live").classList.toggle("on", which === "live"); $("open-file").parentElement.classList.toggle("on", which === "file"); autosave(); };
async function openLive() {
  try {
    const r = await fetch("plant.json");
    if (!r.ok) throw new Error(r.status);
    sel = null; commit(await r.json()); lit("live");
    hint("Opened the running layout. Camera sources are hidden; saving on the server restores them.");
    fit();
  } catch { hint("No running layout here: start from an empty plant or open a file."); }
}
$("open-live").addEventListener("click", openLive);
$("open-file").addEventListener("change", async e => {
  const files = [...e.target.files];
  e.target.value = "";
  for (const f of files) {
    let obj;
    try { obj = JSON.parse(await f.text()); } catch { hint(`${f.name} is not JSON.`); continue; }
    if (Array.isArray(obj?.zones)) { sel = null; commit(obj); lit("file"); }
    else if (typeof obj?.image === "string") {
      const img = await loadImage(obj.image).catch(() => null);
      if (img) plan = { ...obj, nw: img.naturalWidth, nh: img.naturalHeight };
    } else hint(`${f.name} is neither a plant layout nor a plan sidecar.`);
  }
  autosave(); fit();
});
$("plant").addEventListener("change", e => { if (e.target.value.trim()) commit({ ...plant, plant: e.target.value.trim() }); });
$("undo").addEventListener("click", () => step(undoStack, redoStack));
$("redo").addEventListener("click", () => step(redoStack, undoStack));
$("save-toggle").addEventListener("click", () => {
  const pop = $("save-pop"), open = pop.hidden;
  pop.hidden = !open; $("save-toggle").setAttribute("aria-expanded", String(open));
  if (open) pop.elements.name.value ||= slug(plant.plant);
});
$("save-pop").addEventListener("submit", async e => {
  e.preventDefault();
  const f = e.target, msg = $("save-msg");
  const auth = btoa(String.fromCharCode(...new TextEncoder().encode(`${f.elements.user.value}:${f.elements.password.value}`)));
  msg.textContent = "Saving…";
  try {
    const r = await fetch("layout/save", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
                                           body: JSON.stringify({ name: f.elements.name.value, layout: plant, plan: sidecar() }) });
    const res = await r.json().catch(() => ({}));
    msg.textContent = r.status === 201 ? `Saved: ${res.path}` : `${res.error ?? `HTTP ${r.status}`}${res.errors ? ` (${res.errors.length} problems: see the list)` : ""}`;
    if (r.status === 201) f.elements.password.value = "";
  } catch { msg.textContent = "Saving needs the twin server (python -m twin)."; }
});

// ---------------- tools and keys
function setTool(t) {
  tool = t; picks = t === "scale" ? picks : [];
  for (const b of document.querySelectorAll("[data-tool]")) b.setAttribute("aria-pressed", String(b.dataset.tool === t));
  svg.className.baseVal = `tool-${t}`;
  if (t !== "scale") { $("scale-form").hidden = true; }
  hint({ zone: "Drag a rectangle for a zone.", asset: "Click inside a zone to add a machine.", camera: "Click inside a zone to add a camera.",
         scale: plan ? "Click two points on the plan whose real distance you know." : "Load a floor-plan image first." }[t] ?? "");
  render();
}
for (const b of document.querySelectorAll("[data-tool]")) b.addEventListener("click", () => setTool(b.dataset.tool));
document.addEventListener("keydown", e => {
  if (e.target.closest?.("input, textarea, select")) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === "z") { e.preventDefault(); step(...(e.shiftKey ? [redoStack, undoStack] : [undoStack, redoStack])); }
  else if ((e.ctrlKey || e.metaKey) && k === "y") { e.preventDefault(); step(redoStack, undoStack); }
  else if (k === "delete" || k === "backspace") remove();
  else if (k === "escape") { sel = null; picks = []; setTool("select"); form(); }
  else if (!e.ctrlKey && !e.metaKey && { v: 1, z: 1, a: 1, c: 1 }[k]) setTool({ v: "select", z: "zone", a: "asset", c: "camera" }[k]);
});

// ---------------- start: the last session in this browser, else the running layout
fetch("sensor_types.json").then(r => (r.ok ? r.json() : null)).then(t => { if (Array.isArray(t)) { sensorTypes = t; form(); } }).catch(() => {});
let saved = null;
try { saved = JSON.parse(localStorage.getItem(STORE)); } catch { /* none */ }
if (saved?.plant?.zones) {
  plant = saved.plant;
  if (saved.plan?.image) loadImage(saved.plan.image).then(i => { plan = { ...saved.plan, nw: i.naturalWidth, nh: i.naturalHeight }; fit(); }).catch(() => {});
  changed(); fit(); lit(saved.source ?? "live");   // a session saved before sources were kept began from the running layout
  hint("Restored your last session in this browser. “Open live” starts from the running layout.");
} else {
  changed(); fit(); openLive();
}
