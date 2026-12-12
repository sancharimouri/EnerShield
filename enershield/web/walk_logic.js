// AR commissioning walk (walk.html): the math and the layout edits, pure (no DOM).
// AR floor points are (x, z) in the WebXR local space; plant points are (x, y) metres as in plant.json.
// Seen from above both are right-handed with the second axis pointing down the map, so AR -> plant is a
// similarity (rotation, uniform scale, shift) with no mirror.
import { zoneAt, moveItem, uniqueId } from "./editor_logic.js";

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;          // a plant id
const MIN_BASE = 2;                               // metres between the two reference points (10+ is better)
const SNAP_R = 1.5;                               // a reference pick this close to a zone corner snaps to it
const copy = o => structuredClone(o);

/** AR -> plant from two reference points: p = c * a + t in complex numbers. */
export function similarity([a1, a2], [p1, p2]) {
  const ax = a2[0] - a1[0], az = a2[1] - a1[1], px = p2[0] - p1[0], py = p2[1] - p1[1];
  if (Math.hypot(ax, az) < MIN_BASE || Math.hypot(px, py) < MIN_BASE)
    throw new Error(`the two reference points must be at least ${MIN_BASE} m apart (10 m or more is better)`);
  const d = ax * ax + az * az, cr = (px * ax + py * az) / d, ci = (py * ax - px * az) / d;
  return { cr, ci, tx: p1[0] - (cr * a1[0] - ci * a1[1]), ty: p1[1] - (ci * a1[0] + cr * a1[1]),
           scale: Math.hypot(cr, ci), angle: Math.atan2(ci, cr) };
}

export const apply = (T, [x, z]) => [T.cr * x - T.ci * z + T.tx, T.ci * x + T.cr * z + T.ty];

/** plant -> AR (to draw the layout on the AR floor). */
export function invert(T, [x, y]) {
  const u = x - T.tx, v = y - T.ty, d = T.cr * T.cr + T.ci * T.ci;
  return [(T.cr * u + T.ci * v) / d, (T.cr * v - T.ci * u) / d];
}

/** A check point: how far (plant metres) its AR tap lands from where the plan says it is. */
export const residual = (T, ar, p) => { const q = apply(T, ar); return Math.hypot(q[0] - p[0], q[1] - p[1]); };

/** Reference picks snap to the nearest zone corner within 1.5 m: corners are what an installer can find. */
export function snapCorner(zones, [x, y]) {
  let best = null, bd = SNAP_R;
  for (const z of zones) for (const c of [[z.x, z.y], [z.x + z.w, z.y], [z.x, z.y + z.h], [z.x + z.w, z.y + z.h]]) {
    const d = Math.hypot(c[0] - x, c[1] - y);
    if (d <= bd) { best = c; bd = d; }
  }
  return best ?? [x, y];
}

// What each node variant carries, by Guard (models: twin.py MODELS; the cheap
// accelerometer, SCT-013 + metering chip, 4-20 mA boiler transmitters). A winding probe has no model: a DS18B20
// stops at +125 degC, below the winding limits.
export const KITS = {
  machine: { guard: "MachineGuard", kind: "motor", kinds: ["motor", "pump", "compressor", "fan", "blower"], sensors: [
    { id: "vib-1", type: "vibration", model: "adxl345" }, { id: "current-1", type: "current", model: "sct013" },
    { id: "temp-1", type: "temperature" }, { id: "run-1", type: "run_state" }] },
  panel: { guard: "ElectroGuard", kind: "panel", sensors: [
    { id: "voltage-1", type: "voltage_waveform", model: "zmpt101b" }, { id: "current-1", type: "current_waveform", model: "sct013" },
    { id: "temp-1", type: "temperature", model: "ds18b20" }] },
  boiler: { guard: "ProcessGuard", kind: "boiler", sensors: [
    { id: "pressure-1", type: "pressure", model: "loop-4-20", role: "controlled" },
    { id: "level-1", type: "level", model: "loop-4-20", role: "controlled" },
    { id: "temp-1", type: "temperature", model: "loop-4-20", role: "measured", location: "steam_space" }] },
  air: { guard: "AirGuard", kind: "air_monitor", sensors: [
    { id: "flammable-1", type: "flammable", model: "loop-4-20" }, { id: "co-1", type: "co", model: "ec-co" },
    { id: "h2s-1", type: "h2s", model: "ec-h2s" }, { id: "oxygen-1", type: "oxygen", model: "ec-o2" },
    { id: "gas-raw-1", type: "gas_raw", model: "mq2" }, { id: "temp-1", type: "temperature", model: "ds18b20" }] },
  camera: { guard: "VisionGuard", camera: true },
};

/** A node code: `ES1;node=<id>[;kit=<kit>]` (unknown keys ignored), or a bare id as typed from the label. */
export function parseNode(text) {
  const t = String(text).trim();
  if (ID.test(t)) return { node: t };
  const [head, ...parts] = t.split(";");
  if (head !== "ES1") throw new Error("not an EnerShield node code (ES1;node=…) or a node id");
  const kv = Object.fromEntries(parts.map(p => { const i = p.indexOf("="); return [p.slice(0, i).trim(), p.slice(i + 1).trim()]; }));
  if (!ID.test(kv.node ?? "")) throw new Error("the code has no valid node id");
  return KITS[kv.kit] ? { node: kv.node, kit: kv.kit } : { node: kv.node };
}

/** What a Guard still needs before it watches this asset (site values the walk can't know), else null. */
export function needs(a) {
  if (a.kind === "panel" && !(a.nominal_voltage_v && a.line_hz && a.rated_current_a))
    return "ElectroGuard ignores it until nominal_voltage_v, line_hz and rated_current_a are set (editor, Advanced)";
  if (a.kind === "boiler" && !a.boiler)
    return "ProcessGuard ignores it until its boiler limits (IBR certificate) are set (editor, Advanced)";
  return null;
}

const assetsOf = p => p.zones.flatMap(z => z.assets ?? []);
const camerasOf = p => p.zones.flatMap(z => z.cameras ?? []);

function zoneFor(p, x, y) {
  const z = zoneAt(p.zones, x, y);
  if (!z) throw new Error(`(${x.toFixed(1)}, ${y.toFixed(1)}) m is outside every zone: draw the zone in the editor first`);
  return z;
}

/** Add a machine (kit + node) or a camera at a surveyed floor point. Returns {plant, id, zone, warn?}. */
export function placeItem(plant, { kit, kind, name, node, source, x, y }) {
  const K = KITS[kit];
  if (!K) throw new Error(`unknown kit ${kit}`);
  const p = copy(plant), z = zoneFor(p, x, y);
  if (K.camera) {
    const id = uniqueId(camerasOf(p).map(c => c.id), "cam");
    (z.cameras ??= []).push({ id, name: name || id, source: source?.trim() || `secret:${id}`, x, y });
    return { plant: p, id, zone: z.id };
  }
  if (!ID.test(node ?? "")) throw new Error("scan or type the node id first");
  kind = K.kinds?.includes(kind) ? kind : K.kind;
  const id = uniqueId(assetsOf(p).map(a => a.id), kind.replace(/_/g, "-"));   // ids allow no "_" (air_monitor)
  const runs = (z.assets ?? []).flatMap(a => a.sensors.filter(s => s.type === "run_state").map(s => s.id));
  const sensors = K.sensors.map(s => ({ ...s, id: s.type === "run_state" ? uniqueId(runs, "run") : s.id, node }));
  const shared = assetsOf(p).filter(a => a.sensors.some(s => s.node === node)).map(a => a.id);
  const a = { id, name: name || id, kind, sensors, x, y };
  (z.assets ??= []).push(a);
  const warn = [shared.length && `node ${node} is also on ${shared.join(", ")}`, needs(a)].filter(Boolean).join("; ");
  return { plant: p, id, zone: z.id, ...(warn ? { warn } : {}) };
}

/** Move an existing machine or camera to a surveyed point. Returns {plant, warn?}. */
export function moveTo(plant, kind, id, x, y) {
  const from = plant.zones.find(z => (z[kind] ?? []).some(o => o.id === id));
  if (!from) throw new Error(`no ${kind} "${id}"`);
  zoneFor(plant, x, y);
  const p = moveItem(plant, kind, from.id, id, x, y);
  const o = p.zones.flatMap(z => z[kind] ?? []).find(q => q.id === id);
  return o.x === x && o.y === y ? { plant: p }
    : { plant: p, warn: `${id} was kept inside its zone ${from.id}: a camera there arms with it (edit that in the editor)` };
}

/** Re-place items surveyed under an old alignment with a new one; reports the largest shift (metres) and the ids
 *  kept where they were (the new alignment puts them outside every zone: a bad tap, not a reason to lose them). */
export function reproject(plant, placements, T) {
  let p = plant, maxShift = 0;
  const kept = [];
  for (const { kind, id, ar } of placements) {
    const o = p.zones.flatMap(z => z[kind] ?? []).find(q => q.id === id);
    if (!o) continue;                                    // removed since (undo)
    const [x, y] = apply(T, ar);
    if (!zoneAt(p.zones, x, y)) { kept.push(id); continue; }
    maxShift = Math.max(maxShift, Math.hypot(x - o.x, y - o.y));
    p = moveTo(p, kind, id, x, y).plant;
  }
  return { plant: p, maxShift, kept };
}
