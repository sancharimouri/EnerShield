// Layout editor geometry (pure, no DOM). Plant metres, y down, as in plant.json.
// Every function returns new objects: the editor keeps snapshots for undo.
const EPS = 0.01;            // 1 cm: rectangles this close count as touching
const MIN = 0.5;             // smallest zone side, metres
const copy = o => structuredClone(o);

export const snap = (v, step) => (step > 0 ? Math.round(v / step) * step : v);

export function zoneAt(zones, x, y) {
  const hit = zones.filter(z => x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h);
  return hit.sort((a, b) => a.w * a.h - b.w * b.h)[0] ?? null;      // nested: the smallest (innermost) one
}

export const clampTo = (z, x, y) => [Math.min(Math.max(x, z.x), z.x + z.w), Math.min(Math.max(y, z.y), z.y + z.h)];

/** Scale of a floor-plan image: two clicked points (image pixels) and the real distance between them. */
export function metresPerPixel(p1, p2, metres) {
  const px = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  if (!(px > 0)) throw new Error("pick two different points");
  if (!(metres > 0) || !Number.isFinite(metres)) throw new Error("type the real distance in metres (> 0)");
  return metres / px;
}

const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);

/** Two zones share an edge of positive length (a corner, or a gap wider than 1 cm, is not touching). */
export function touching(a, b) {
  const ox = overlap(a.x, a.x + a.w, b.x, b.x + b.w), oy = overlap(a.y, a.y + a.h, b.y, b.y + b.h);
  return (ox > EPS && oy > -EPS) || (oy > EPS && ox > -EPS);
}

/** Add every zone touching `id` to its adjacency, both ways; existing entries (e.g. across a gap) stay. */
export function addTouching(plant, id) {
  const p = copy(plant), z = p.zones.find(q => q.id === id);
  for (const o of p.zones) {
    if (o === z || !touching(z, o)) continue;
    for (const [u, v] of [[z, o], [o, z]]) if (!(u.adjacent ??= []).includes(v.id)) u.adjacent.push(v.id);
  }
  return p;
}

export function renameZone(plant, from, to) {
  const p = copy(plant);
  for (const z of p.zones) {
    if (z.id === from) z.id = to;
    z.adjacent = (z.adjacent ?? []).map(n => (n === from ? to : n));
  }
  return p;
}

export function renameAsset(plant, zoneId, from, to) {
  const p = copy(plant), z = p.zones.find(q => q.id === zoneId);
  for (const a of z.assets ?? []) if (a.id === from) a.id = to;
  for (const c of z.cameras ?? []) if (c.also_watches) c.also_watches = c.also_watches.map(i => (i === from ? to : i));
  return p;
}

/** A sensor's new id; a run_state sensor's cameras (armed_by, same zone) follow it. */
export function renameSensor(plant, zoneId, assetId, index, to) {
  const p = copy(plant), z = p.zones.find(q => q.id === zoneId), s = z.assets.find(a => a.id === assetId).sensors[index];
  if (s.type === "run_state") for (const c of z.cameras ?? []) if (c.armed_by === s.id) c.armed_by = to;
  s.id = to;
  return p;
}

const items = z => [...(z.assets ?? []), ...(z.cameras ?? [])];
const placed = o => o.x != null && o.y != null;

export function moveZone(zone, dx, dy) {
  const z = copy(zone);
  z.x += dx; z.y += dy;
  for (const o of items(z)) if (placed(o)) { o.x += dx; o.y += dy; }
  return z;
}

export function resizeZone(zone, r) {
  const z = { ...copy(zone), x: r.x, y: r.y, w: Math.max(MIN, r.w), h: Math.max(MIN, r.h) };
  for (const o of items(z)) if (placed(o)) [o.x, o.y] = clampTo(z, o.x, o.y);
  return z;
}

/** Cameras and assets that reference each other inside one zone (armed_by, also_watches) must stay together. */
function tied(zone, kind, item) {
  if (kind === "cameras") return Boolean(item.armed_by || item.also_watches?.length);
  const runs = new Set((item.sensors ?? []).filter(s => s.type === "run_state").map(s => s.id));
  return (zone.cameras ?? []).some(c => runs.has(c.armed_by) || c.also_watches?.includes(item.id));
}

/** Drop an asset or camera at (x, y): into the zone under it, or back inside its own zone. */
export function moveItem(plant, kind, zoneId, id, x, y) {
  const p = copy(plant), from = p.zones.find(z => z.id === zoneId);
  const i = from[kind].findIndex(o => o.id === id), item = from[kind][i];
  const to = zoneAt(p.zones, x, y);
  if (to && to !== from && !tied(from, kind, item)) {
    from[kind].splice(i, 1);
    (to[kind] ??= []).push(Object.assign(item, { x, y }));
  } else {
    [item.x, item.y] = clampTo(from, x, y);
  }
  return p;
}

export function uniqueId(existing, prefix) {
  const have = new Set(existing);
  let n = 1;
  while (have.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}
