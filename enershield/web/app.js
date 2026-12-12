// Plant twin page: renders the floor plan and wires it to MQTT over websockets.
// The twin never decides risk: zone colour = fusion's Alert level (or Unknown when stale/offline).
import { loadFaults, injectAndTell, faultText } from "./inject.js";
import { levelStyle, fitLayout, effectiveLevel, applyMessage, newLiveState, plantIndex, zoneNote, riskView,
         alertDetails, describeAlert, levelText, ui, soundFor, assetLevel, feedAdd, placeMarkers, parseAlert,
         cameraView, fallLatched, sensorIndex, attentionList } from "./logic.js";
import { liveConnection, operatorBox, alarmActions, idleSignOut, openDemo } from "./operator.js";
import { alarmSound } from "./sound.js";

const SVG = "http://www.w3.org/2000/svg";
const state = { ...newLiveState(), plant: null, zones: null, feed: [], selected: null, tb: null, lang: "en",
                announced: {}, simChosen: false, sim: [], shot: null, cameraMsg: "" };
const sound = alarmSound();
let everConnected = false;                                     // "connection lost" tone only after a first connect
const now = () => performance.now();                       // monotonic: a clock change never makes old data fresh
let conn = null;

const $ = id => document.getElementById(id);
function el(tag, attrs = {}, text) {
  const n = ["svg", "rect", "text", "line", "g", "circle", "pattern", "path", "defs", "title"].includes(tag)
    ? document.createElementNS(SVG, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;          // text only, never HTML
  return n;
}
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };   // no needless churn
const t = (key, vars) => ui(state.tb, key, state.lang, vars);
const lvl = level => state.tb ? levelText(level, state.lang, state.tb) : levelStyle(level).label;
const hiAttr = () => (state.lang === "hi" ? { lang: "hi" } : {});
const zoneById = id => state.plant.zones.find(z => z.id === id);
const nameOf = (zid, aid) => {
  const z = zoneById(zid);
  return [...(z?.assets ?? []), ...(z?.cameras ?? [])].find(a => a.id === aid)?.name ?? aid;
};
const clockTime = ms => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// ---------------- guards, views and live history (all numbers come from the Guards' own RiskEvents)
const GUARDS = [
  { id: "electroguard", name: "ElectroGuard", what: "Wiring, panels, arcs, leakage", kinds: ["panel"],
    icon: '<path d="M13 2 5 13.5h6L10 22l9-12h-6.5z"/>' },
  { id: "machineguard", name: "MachineGuard", what: "Bearings, motors, pumps", kinds: ["motor", "pump"],
    icon: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>' },
  { id: "processguard", name: "ProcessGuard", what: "Boiler pressure, level, heat", kinds: ["boiler"],
    icon: '<path d="M4.5 16a7.5 7.5 0 1 1 15 0"/><path d="M12 16l4-5"/><path d="M3 19h18"/>' },
  { id: "airguard", name: "AirGuard", what: "Gas, smoke, oxygen, heat", kinds: ["air_monitor"],
    icon: '<path d="M3 8h11a3 3 0 1 0-3-3"/><path d="M3 12h15a3 3 0 1 1-3 3"/><path d="M3 16h7"/>' },
  { id: "visionguard", name: "VisionGuard", what: "PPE, danger zones, falls", kinds: [], cameras: true,
    icon: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>' },
];
const NAV = [{ id: "overview", name: "Overview", icon: '<rect x="3.5" y="3.5" width="7" height="7"/><rect x="13.5" y="3.5" width="7" height="7"/><rect x="3.5" y="13.5" width="7" height="7"/><rect x="13.5" y="13.5" width="7" height="7"/>' },
             ...GUARDS, { id: "sim", name: "Simulator", icon: '<rect x="3" y="4.5" width="18" height="15"/><path d="M7 10l3 2.5L7 15M12.5 15H17"/>' }];
const LEVEL_COLOR = { normal: "#9aa4ad", advisory: "#F2C94C", warning: "#F2994A", critical: "#E05252", unknown: "#5b6b79" };
const SERIES = ["#ffc35a", "#7fb8ff", "#e98bd8", "#6fe0b5", "#f2994a", "#b9a6ff"];
const HIST_MS = 10 * 60 * 1000;
const hist = {};            // "guard|zone/asset" -> [{t, s}]
const plantHist = [];       // [{t, s}] the highest fresh score in the plant, sampled each second
const arrivals = [];        // Date.now() of each RiskEvent, for events per minute
let lastEventAt = 0;
let view = "overview", autoPicked = false;

const guardOf = id => GUARDS.find(g => g.id === id);
function guardAssets(g) {   // the plant's assets this Guard watches: by kind, by camera, and whatever it has reported on
  const out = new Map();
  for (const z of state.plant.zones) {
    for (const a of z.assets ?? []) if (g.kinds.includes(a.kind)) out.set(`${z.id}/${a.id}`, { zone: z.id, asset: a.id, name: a.name });
    if (g.cameras) for (const c of z.cameras ?? []) out.set(`${z.id}/${c.id}`, { zone: z.id, asset: c.id, name: c.name.replace(/\s*\(.*\)$/, "") });
  }
  for (const key of Object.keys(hist)) {
    const [gid, za] = key.split("|");
    if (gid !== g.id || out.has(za)) continue;
    const [zone, asset] = za.split("/");
    out.set(za, { zone, asset, name: asset === "zone" ? `${zoneById(zone)?.name ?? zone} (whole zone)` : nameOf(zone, asset) });
  }
  return [...out.values()];
}
const fresh = r => r && now() - r.receivedAt < r.risk.ttl_s * 1000;
function freshRisk(zone, asset) { const r = state.risks[`${zone}/${asset}`]; return fresh(r) ? r.risk : null; }

let eventsBase = 0, eventsHere = 0, monitoringSince = Date.now(), rateShown = null;
const upText = ms => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return `${h ? `${h} h ` : ""}${String(m).padStart(h ? 2 : 1, "0")} m ${String(s % 60).padStart(2, "0")} s`; };
/** Start where the server's own recorder is (twin.py): the last 10 minutes of scores, the plant score
 *  and the event count, so a page opened now continues the charts instead of starting them empty. */
function loadHistory(h) {
  if (!h?.now) return;
  const shift = Date.now() - h.now;                         // the server's clock, moved onto ours
  for (const [key, pts] of Object.entries(h.series ?? {})) hist[key] = pts.map(([t, s]) => ({ t: t + shift, s }));
  plantHist.push(...(h.plant ?? []).map(([t, s]) => ({ t: t + shift, s })));
  arrivals.push(...(h.arrivals ?? []).map(t => t + shift));
  eventsBase = h.events_total ?? 0;
  monitoringSince = (h.started ?? h.now) + shift;
}

function recordRisk(r) {
  const key = `${r.guard}|${r.zone}/${r.asset}`, t = Date.now();
  (hist[key] ??= []).push({ t, s: r.score });
  while (hist[key].length && hist[key][0].t < t - HIST_MS) hist[key].shift();
  arrivals.push(t); lastEventAt = t; eventsHere++;
  while (arrivals.length && arrivals[0] < t - 60000) arrivals.shift();
}

// ---------------- drawing: an architectural floor plan in hairline gold, equipment drawn to scale
const W = 880, MARGIN = 26, PLAN_W = 650;
let H = 560;
const svgHTML = (parent, markup) => { parent.insertAdjacentHTML("beforeend", markup); return parent.lastElementChild; };

function equipment(kind, cx, cy, s, z) {
  const f = n => (n * s).toFixed(1), X = n => (cx + n * s).toFixed(1), Y = n => (cy + n * s).toFixed(1);
  switch (kind) {
    case "boiler": {                       // fire-tube boiler: shell with tube bank, burner, stack, feed line
      let tubes = "";
      for (let i = -1; i <= 1; i++) tubes += `<line class="thin" x1="${X(-3.4)}" y1="${Y(i * 0.55)}" x2="${X(3.4)}" y2="${Y(i * 0.55)}"/>`;
      return `<rect class="fill" x="${X(-4.6)}" y="${Y(-1.7)}" width="${f(9.2)}" height="${f(3.4)}" rx="${f(1.7)}"/>${tubes}
        <line x1="${X(-2.6)}" y1="${Y(-1.7)}" x2="${X(-2.6)}" y2="${Y(1.7)}" class="thin"/><line x1="${X(2.6)}" y1="${Y(-1.7)}" x2="${X(2.6)}" y2="${Y(1.7)}" class="thin"/>
        <rect x="${X(-6.2)}" y="${Y(-0.8)}" width="${f(1.6)}" height="${f(1.6)}"/><path class="thin" d="M${X(-5.4)} ${Y(-0.4)}l${f(0.4)} ${f(0.4)}-${f(0.4)} ${f(0.4)}"/>
        <circle cx="${X(3.2)}" cy="${Y(-2.9)}" r="${f(0.65)}"/><circle class="thin" cx="${X(3.2)}" cy="${Y(-2.9)}" r="${f(0.3)}"/>
        <circle class="pulse hot" cx="${X(3.2)}" cy="${Y(-2.9)}" r="${f(0.9)}" opacity=".6"/>
        <line class="thin" x1="${X(-4.6)}" y1="${Y(2.6)}" x2="${X(4.6)}" y2="${Y(2.6)}"/><line class="thin" x1="${X(-4.6)}" y1="${Y(2.4)}" x2="${X(-4.6)}" y2="${Y(2.8)}"/><line class="thin" x1="${X(4.6)}" y1="${Y(2.4)}" x2="${X(4.6)}" y2="${Y(2.8)}"/>
        <text x="${X(0)}" y="${Y(3.4)}" text-anchor="middle">9.2 m</text>`;
    }
    case "pump": {                         // centrifugal pump: volute, impeller, motor, base
      let blades = "";
      for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; blades += `<line x1="${X(0)}" y1="${Y(0)}" x2="${X(Math.cos(a) * 0.7)}" y2="${Y(Math.sin(a) * 0.7)}"/>`; }
      return `<rect class="thin" x="${X(-1.6)}" y="${Y(-1.6)}" width="${f(5.2)}" height="${f(3.2)}"/>
        <path class="fill" d="M${X(1.1)} ${Y(0)}A${f(1.1)} ${f(1.1)} 0 1 1 ${X(0)} ${Y(-1.1)}L${X(1.4)} ${Y(-1.1)}L${X(1.4)} ${Y(-0.3)}Z"/>
        <g class="spin">${blades}<circle cx="${X(0)}" cy="${Y(0)}" r="${f(0.85)}" class="thin"/></g>
        <rect x="${X(1.6)}" y="${Y(-0.75)}" width="${f(1.9)}" height="${f(1.5)}"/>
        ${[0, 1, 2, 3].map(i => `<line class="thin" x1="${X(1.8 + i * 0.45)}" y1="${Y(-0.75)}" x2="${X(1.8 + i * 0.45)}" y2="${Y(0.75)}"/>`).join("")}`;
    }
    case "motor": {                        // conveyor line driven by motor-1: belt, rollers, cartons, work stations
      const x0 = (z.px + 2.5 * s), x1 = (z.px + z.pw - 2.5 * s), by = cy - 4.2 * s, bh = 1.6 * s, pitch = 3 * s;
      let rollers = "", cartons = "", stations = "";
      for (let x = x0; x <= x1; x += 1.2 * s) rollers += `<line class="thin" x1="${x.toFixed(1)}" y1="${by.toFixed(1)}" x2="${x.toFixed(1)}" y2="${(by + bh).toFixed(1)}"/>`;
      for (let x = x0 + 0.4 * s; x < x1 - pitch; x += pitch) cartons += `<rect class="pkg" x="${x.toFixed(1)}" y="${(by + 0.25 * s).toFixed(1)}" width="${f(1.1)}" height="${f(1.1)}"/>`;
      for (let i = 0; i < 5; i++) {
        const sx = x0 + (i + 0.5) * (x1 - x0) / 5 - 1.2 * s;
        stations += `<rect class="thin" x="${sx.toFixed(1)}" y="${(by - 2.6 * s).toFixed(1)}" width="${f(2.4)}" height="${f(1.2)}"/><circle class="thin" cx="${(sx + 1.2 * s).toFixed(1)}" cy="${(by - 0.75 * s).toFixed(1)}" r="${f(0.35)}"/>`;
      }
      return `<rect class="fill" x="${x0.toFixed(1)}" y="${by.toFixed(1)}" width="${(x1 - x0).toFixed(1)}" height="${bh.toFixed(1)}"/>${rollers}
        <circle cx="${x0.toFixed(1)}" cy="${(by + bh / 2).toFixed(1)}" r="${f(0.8)}"/><circle cx="${x1.toFixed(1)}" cy="${(by + bh / 2).toFixed(1)}" r="${f(0.8)}"/>
        <g class="belt" style="--belt:${pitch.toFixed(1)}px">${cartons}</g>${stations}
        <path class="thin" d="M${X(0)} ${Y(-1)}V${(by + bh).toFixed(1)}"/>
        <rect class="fill" x="${X(-1.3)}" y="${Y(-1)}" width="${f(2.6)}" height="${f(2)}" rx="${f(0.3)}"/>
        ${[-0.9, -0.45, 0, 0.45, 0.9].map(d => `<line class="thin" x1="${X(d)}" y1="${Y(-1)}" x2="${X(d)}" y2="${Y(1)}"/>`).join("")}
        <circle class="spin hot" cx="${X(1.7)}" cy="${Y(0)}" r="${f(0.45)}" stroke-dasharray="${f(0.5)} ${f(0.3)}"/>
        <text x="${((x0 + x1) / 2).toFixed(1)}" y="${(by + bh + 1.3 * s).toFixed(1)}" text-anchor="middle">CONVEYOR · ${((x1 - x0) / s).toFixed(0)} m</text>`;
    }
    case "air_monitor": {                  // solvent store: drum racks, spill bund, gas node, extract fan
      let drums = "";
      for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) {
        const dx = -3.6 + j * 1.3, dy = -5.6 + i * 1.3;
        drums += `<circle class="fill" cx="${X(dx)}" cy="${Y(dy)}" r="${f(0.55)}"/><circle class="thin" cx="${X(dx)}" cy="${Y(dy)}" r="${f(0.18)}"/>`;
      }
      let fan = "";
      for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2; fan += `<path d="M${X(3)} ${Y(-5.5)}q${f(Math.cos(a) * 0.6)} ${f(Math.sin(a) * 0.6 - 0.3)} ${f(Math.cos(a) * 0.8)} ${f(Math.sin(a) * 0.8)}"/>`; }
      return `<rect class="thin" x="${X(-4.4)}" y="${Y(-6.4)}" width="${f(4.2)}" height="${f(5.4)}" stroke-dasharray="${f(0.4)} ${f(0.25)}"/>${drums}
        <text x="${X(-2.3)}" y="${Y(-0.4)}" text-anchor="middle">BUND</text>
        <rect class="thin" x="${X(-4.4)}" y="${Y(1.8)}" width="${f(3.2)}" height="${f(3.6)}"/>
        ${[2.6, 3.5, 4.4].map(d => `<line class="thin" x1="${X(-4.4)}" y1="${Y(d)}" x2="${X(-1.2)}" y2="${Y(d)}"/>`).join("")}
        <circle cx="${X(3)}" cy="${Y(-5.5)}" r="${f(1)}"/><g class="spin">${fan}</g>
        <circle class="pulse hot" cx="${X(0)}" cy="${Y(0)}" r="${f(1.4)}"/><circle class="pulse hot" cx="${X(0)}" cy="${Y(0)}" r="${f(2.6)}" style="animation-delay:1.2s"/>`;
    }
    case "panel": {                        // LT panel line-up, transformer, cable trench
      let cabs = "";
      for (let i = 0; i < 5; i++) {
        const x = -4 + i * 1.6;
        cabs += `<rect class="fill" x="${X(x)}" y="${Y(-6.4)}" width="${f(1.5)}" height="${f(1)}"/>
          <line class="thin" x1="${X(x + 0.25)}" y1="${Y(-6.1)}" x2="${X(x + 1.25)}" y2="${Y(-6.1)}"/><line class="thin" x1="${X(x + 0.25)}" y1="${Y(-5.8)}" x2="${X(x + 1.25)}" y2="${Y(-5.8)}"/>`;
      }
      return `${cabs}<text x="${X(0)}" y="${Y(-4.7)}" text-anchor="middle">LT PANEL · 5 FEEDERS</text>
        <rect x="${X(-1.6)}" y="${Y(3.6)}" width="${f(3.2)}" height="${f(2.6)}"/><circle class="thin" cx="${X(-0.6)}" cy="${Y(4.9)}" r="${f(0.6)}"/><circle class="thin" cx="${X(0.6)}" cy="${Y(4.9)}" r="${f(0.6)}"/>
        <text x="${X(0)}" y="${Y(6.9)}" text-anchor="middle">TRANSFORMER</text>
        <path class="thin" d="M${X(-4.4)} ${Y(-4.2)}H${X(3.6)}" stroke-dasharray="${f(0.5)} ${f(0.3)}"/>`;
    }
    default: return "";
  }
}

function cameraDrawing(m, z, s) {          // camera body + field of view toward the zone's centre
  const zx = z.px + z.pw / 2, zy = z.py + z.ph / 2, a = Math.atan2(zy - m.cy, zx - m.cx), r = Math.min(z.pw, z.ph) * 0.3, half = 0.36;
  const p1 = [m.cx + Math.cos(a - half) * r, m.cy + Math.sin(a - half) * r], p2 = [m.cx + Math.cos(a + half) * r, m.cy + Math.sin(a + half) * r];
  return `<path class="fov" d="M${m.cx.toFixed(1)} ${m.cy.toFixed(1)}L${p1[0].toFixed(1)} ${p1[1].toFixed(1)}A${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}Z"/>`;
}

function drawPlan() {
  const svg = $("map");
  const zs = state.plant.zones;
  const spanW = Math.max(...zs.map(z => z.x + z.w)) - Math.min(...zs.map(z => z.x));
  const spanH = Math.max(...zs.map(z => z.y + z.h)) - Math.min(...zs.map(z => z.y));
  H = Math.round(Math.min(760, Math.max(320, (PLAN_W - 2 * MARGIN) * spanH / spanW + 2 * MARGIN)));
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.replaceChildren();
  const fitted = fitLayout(zs, PLAN_W, H, MARGIN);
  const s = fitted[0].pw / fitted[0].w;
  const bx0 = Math.min(...fitted.map(z => z.px)), by0 = Math.min(...fitted.map(z => z.py));
  const bx1 = Math.max(...fitted.map(z => z.px + z.pw)), by1 = Math.max(...fitted.map(z => z.py + z.ph));
  svgHTML(svg, `<defs><pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="7" height="7" fill="rgba(91,107,121,.12)"/><line x1="0" y1="0" x2="0" y2="7" stroke="rgba(139,154,168,.35)" stroke-width="1.2"/></pattern></defs>`);
  // blueprint grid: 1 m and 5 m
  let grid = "";
  for (let x = bx0 - 2 * s; x <= bx1 + 2 * s; x += s) grid += `<line class="${Math.round((x - bx0) / s) % 5 ? "grid-minor" : "grid-major"}" x1="${x.toFixed(1)}" y1="${(by0 - 2 * s).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(by1 + 2 * s).toFixed(1)}"/>`;
  for (let y = by0 - 2 * s; y <= by1 + 2 * s; y += s) grid += `<line class="${Math.round((y - by0) / s) % 5 ? "grid-minor" : "grid-major"}" x1="${(bx0 - 2 * s).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(bx1 + 2 * s).toFixed(1)}" y2="${y.toFixed(1)}"/>`;
  svgHTML(svg, `<g aria-hidden="true">${grid}</g>`);
  // building shell, overall dimensions, pipe and cable runs between zones
  const zp = Object.fromEntries(fitted.map(z => [z.id, z]));
  zoneRects = zp;
  const at = (zid, aid) => { const z = zp[zid], a = z && [...(z.assets ?? [])].find(x => x.id === aid); return a && [z.px + (a.x - z.x) * s, z.py + (a.y - z.y) * s]; };
  let runs = "";
  const boiler = at("boiler-house", "boiler-1"), pump = at("boiler-house", "pump-3"), panel = at("electrical-panel-room", "panel-2"), motor = at("assembly-line", "motor-1");
  if (boiler && pump) runs += `<g class="run" data-key="boiler-house/pump-3"><path class="pipe" d="M${(pump[0] - 1.6 * s).toFixed(1)} ${pump[1].toFixed(1)}H${(boiler[0] + 4.6 * s).toFixed(1)}"/><path class="flow" d="M${(pump[0] - 1.6 * s).toFixed(1)} ${pump[1].toFixed(1)}H${(boiler[0] + 4.6 * s).toFixed(1)}"/></g>`;
  if (panel && motor) {
    const d = `M${(panel[0] - 4 * s).toFixed(1)} ${(panel[1] - 4.2 * s).toFixed(1)}H${(zp["electrical-panel-room"].px + 0.6 * s).toFixed(1)}V${(motor[1] + 2.4 * s).toFixed(1)}H${motor[0].toFixed(1)}V${(motor[1] + 1 * s).toFixed(1)}`;
    runs += `<g class="run" data-key="electrical-panel-room/panel-2"><path class="cable" d="${d}"/><path class="flow" d="${d}"/></g>`;
  }
  svgHTML(svg, `<g aria-hidden="true">
    <rect x="${(bx0 - 0.6 * s).toFixed(1)}" y="${(by0 - 0.6 * s).toFixed(1)}" width="${(bx1 - bx0 + 1.2 * s).toFixed(1)}" height="${(by1 - by0 + 1.2 * s).toFixed(1)}" fill="none" stroke="rgba(214,173,92,.5)" stroke-width="2.2"/>
    <line class="dim" x1="${bx0}" y1="${(by1 + 1.6 * s).toFixed(1)}" x2="${bx1}" y2="${(by1 + 1.6 * s).toFixed(1)}"/>
    <line class="dim" x1="${bx0}" y1="${(by1 + 1.1 * s).toFixed(1)}" x2="${bx0}" y2="${(by1 + 2.1 * s).toFixed(1)}"/><line class="dim" x1="${bx1}" y1="${(by1 + 1.1 * s).toFixed(1)}" x2="${bx1}" y2="${(by1 + 2.1 * s).toFixed(1)}"/>
    <text class="dimtext" x="${((bx0 + bx1) / 2).toFixed(1)}" y="${(by1 + 1.4 * s).toFixed(1)}" text-anchor="middle">${spanW} m</text>
    <line class="dim" x1="${(bx0 - 1.6 * s).toFixed(1)}" y1="${by0}" x2="${(bx0 - 1.6 * s).toFixed(1)}" y2="${by1}"/>
    <text class="dimtext" transform="translate(${(bx0 - 1.9 * s).toFixed(1)} ${((by0 + by1) / 2).toFixed(1)}) rotate(-90)" text-anchor="middle">${spanH} m</text></g>`);
  for (const z of fitted) {
    const g = el("g", { class: "zone", tabindex: 0, role: "button", "aria-label": z.name, "data-zone": z.id });
    const door = Math.min(2.4 * s, z.pw * 0.2), dx = z.px + z.pw * 0.18, dy = z.py + z.ph;
    g.append(el("rect", { class: "floor", x: z.px, y: z.py, width: z.pw, height: z.ph }));
    svgHTML(g, `<g aria-hidden="true"><rect class="wall" x="${z.px}" y="${z.py}" width="${z.pw}" height="${z.ph}"/>
      <rect class="wall2" x="${z.px + 3}" y="${z.py + 3}" width="${z.pw - 6}" height="${z.ph - 6}"/>
      <line x1="${dx}" y1="${dy}" x2="${dx + door}" y2="${dy}" stroke="#0b1a29" stroke-width="5"/>
      <path class="wall2" d="M${dx} ${dy}V${dy - door}A${door} ${door} 0 0 1 ${dx + door} ${dy}"/></g>`);
    g.append(el("text", { class: "dimtext", x: z.px + z.pw - 8, y: z.py + z.ph - 8, "text-anchor": "end" }, `${z.w} m × ${z.h} m`));
    for (const m of placeMarkers(z)) {
      const a = (z.assets ?? []).find(x => x.id === m.id);
      const eq = el("g", { class: "eq", "data-key": `${z.id}/${m.id}`, "aria-hidden": "true" });
      eq.insertAdjacentHTML("beforeend", m.kind === "camera" ? cameraDrawing(m, z, s) : equipment(a?.kind, m.cx, m.cy, s, z));
      g.append(eq);
    }
    // the zone's name plate sits over its equipment drawings (never mixed up with them), under the markers
    const plate = el("rect", { class: "zplate", x: z.px + 5, y: z.py + 6, width: 80, height: 30 });
    const zname = el("text", { class: "zname", x: z.px + 10, y: z.py + 18 }, z.name);
    g.append(plate, zname, el("text", { class: "zlevel", x: z.px + 10, y: z.py + 31 }, ""));
    const f = state.faults?.[z.id];
    if (f) {                               // Inject: re-plays this zone's demo fault on the simulator (alerts follow live)
      const bx = z.px + 68, by = z.py + 22;  // inside the name plate, beside the level: never over equipment
      const ib = el("g", { class: "inject", tabindex: 0, role: "button", "data-inject": z.id, "aria-label": `Inject ${faultText(f)} in ${z.name} (simulated)` });
      svgHTML(ib, `<rect x="${bx}" y="${by}" width="52" height="12" rx="6"/><path d="M${bx + 9.5} ${by + 2}l-3.4 4.6h2.8l-1.4 3.6 4-5.2h-2.8l1.2-3z"/><text x="${bx + 15}" y="${by + 8.6}">INJECT</text>`);
      ib.append(el("title", {}, `Inject: ${faultText(f)} on ${nameOf(z.id, f.asset)} (simulated; clears itself in 2 minutes)`));
      g.append(ib);
    }
    for (const m of placeMarkers(z)) {     // markers on top: machines are circles, cameras squares; colour comes in render()
      const ag = el("g", { class: `asset ${m.kind}`, tabindex: 0, role: "button", "aria-label": m.name, "data-zone": z.id, "data-asset": m.id });
      ag.append(el("circle", { class: "halo", cx: m.cx, cy: m.cy, r: 9 }),
                m.kind === "camera" ? el("rect", { class: "mark", x: m.cx - 5, y: m.cy - 5, width: 10, height: 10 })
                                    : el("circle", { class: "mark", cx: m.cx, cy: m.cy, r: 5.5 }),
                el("text", { class: "aname", x: m.cx + 10, y: m.cy - 2 }, m.name.replace(/\s*\(.*\)$/, "").slice(0, 26)),
                el("text", { class: "ascore", x: m.cx + 10, y: m.cy + 10 }, ""), el("title", {}, m.name));
      g.append(ag);
    }
    svg.append(g);
    plate.setAttribute("width", Math.max(84, zname.getComputedTextLength() + 14, state.faults?.[z.id] ? 120 : 0).toFixed(1));
    if (state.faults?.[z.id]) plate.setAttribute("height", 32);
  }
  let cols = "";
  const pts = new Set();
  for (const z of fitted) for (let i = 0; i <= z.w; i += 5) for (const y of [z.py, z.py + z.ph]) pts.add(`${(z.px + i * s).toFixed(1)},${y.toFixed(1)}`);
  for (const z of fitted) for (let j = 0; j <= z.h; j += 5) for (const x of [z.px, z.px + z.pw]) pts.add(`${x.toFixed(1)},${(z.py + j * s).toFixed(1)}`);
  for (const p of pts) { const [x, y] = p.split(","); cols += `<rect x="${(x - 2.5).toFixed(1)}" y="${(y - 2.5).toFixed(1)}" width="5" height="5" fill="#0b1a29" stroke="#d6ad5c" stroke-width=".7"/>`; }
  svgHTML(svg, `<g aria-hidden="true">${runs}${cols}</g>`);
  // north arrow + scale bar
  const nx = bx1 - 1.2 * s, ny = by0 - 0.2 * s;
  svgHTML(svg, `<g aria-hidden="true" class="eq"><path d="M${nx} ${ny - 18}l5 12h-10z" class="fill"/><text x="${nx}" y="${ny - 21}" text-anchor="middle">N</text>
    <path d="M${bx0} ${(by1 + 3.2 * s).toFixed(1)}h${(10 * s).toFixed(1)}" stroke-width="2"/><path d="M${bx0} ${(by1 + 3.2 * s).toFixed(1)}h${(5 * s).toFixed(1)}" stroke="#07111b" stroke-width="1"/>
    <text x="${bx0}" y="${(by1 + 4.4 * s).toFixed(1)}">0</text><text x="${(bx0 + 10 * s).toFixed(1)}" y="${(by1 + 4.4 * s).toFixed(1)}" text-anchor="middle">10 m</text></g>`);
  // zone schedule (right of the plan): the drawing's own table, filled live in render()
  const tx = PLAN_W + 14;
  const sch = svgHTML(svg, `<g class="schedule" aria-hidden="true"><text class="zname" x="${tx}" y="${MARGIN + 4}">Zone schedule</text>
    <line class="dim" x1="${tx}" y1="${MARGIN + 12}" x2="${W - 10}" y2="${MARGIN + 12}"/></g>`);
  const rowH = Math.min(86, (H - MARGIN - 70) / zs.length);
  zs.forEach((z, i) => {
    const y = MARGIN + 34 + i * rowH;
    svgHTML(sch, `<g data-row="${i}"><text class="zname" x="${tx}" y="${y}" style="font-size:10px">${String(i + 1).padStart(2, "0")}</text>
      <text class="sch-name" x="${tx + 24}" y="${y}"></text><text class="dimtext" x="${tx + 24}" y="${y + 14}">${z.w}×${z.h} m · sev ${z.severity}/5</text>
      <text class="sch-level zlevel" x="${W - 10}" y="${y}" text-anchor="end"></text>
      <text class="sch-top dimtext" x="${tx + 24}" y="${y + 28}"></text>
      <rect x="${tx + 24}" y="${y + 36}" width="${W - tx - 34}" height="2" fill="rgba(214,173,92,.12)"/><rect class="sch-bar" x="${tx + 24}" y="${y + 36}" width="0" height="2" fill="#ffc35a"/>
      <line class="dim" x1="${tx}" y1="${y + rowH - 24}" x2="${W - 10}" y2="${y + rowH - 24}" opacity=".35"/></g>`);
    sch.lastElementChild.querySelector(".sch-name").textContent = z.name;     // names as text, never markup
  });
  svgHTML(svg, `<g aria-hidden="true" class="eq"><rect x="${tx}" y="${H - 44}" width="${W - tx - 10}" height="34" class="thin"/>
    <text x="${tx + 8}" y="${H - 30}">${spanW}×${spanH} m · ${zs.length} zones · ${zs.reduce((n, z) => n + (z.assets?.length ?? 0) + (z.cameras?.length ?? 0), 0)} assets</text>
    <text x="${tx + 8}" y="${H - 17}">FLOOR PLAN · LEVEL 0 · LIVE</text></g>`);
  svg.addEventListener("click", onSelect);
  svg.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(e); } });
  drawLegend();
}

function drawLegend() {
  $("legend").replaceChildren(...["normal", "advisory", "warning", "critical", "unknown"].map(l => {
    const span = el("span", hiAttr()), sw = el("i");
    sw.style.background = l === "unknown" ? "repeating-linear-gradient(45deg,transparent 0 2px,#8b9aa8 2px 3px)" : LEVEL_COLOR[l];
    const text = lvl(l);
    span.append(sw, document.createTextNode(state.lang === "en" ? text.charAt(0) + text.slice(1).toLowerCase() : text));
    return span;
  }));
}

function onSelect(e) {
  if (dragged) { dragged = false; return; }                 // the end of a pan is not a click
  const ib = e.target.closest?.("[data-inject]");
  if (ib) { const z = ib.dataset.inject, f = state.faults[z]; injectAndTell(conn, f, zoneById(z).name, nameOf(z, f.asset)); return; }
  const target = e.target.closest("[data-zone]");
  if (!target) return;
  state.selected = { zone: target.dataset.zone, asset: target.dataset.asset ?? null };
  render();
}

// ---------------- sidebar and views
function drawNav() {
  $("nav").replaceChildren(...NAV.flatMap((n, i) => {
    const li = el("li"), b = el("button", { type: "button", "data-view": n.id });
    b.insertAdjacentHTML("beforeend", `<svg viewBox="0 0 24 24" aria-hidden="true">${n.icon}</svg>`);
    b.append(el("span", {}, n.name), el("span", { class: "nv" }, ""));
    b.addEventListener("click", () => setView(n.id));
    li.append(b);
    return i === 0 || i === GUARDS.length ? [li, el("li", { class: "sep", "aria-hidden": "true" })] : [li];
  }));
}

function setView(id) {
  view = id;
  const g = guardOf(id);
  if (!g && !state.selected) {             // overview: open the most urgent zone
    const rank = { critical: 4, warning: 3, advisory: 2, normal: 1, unknown: 0 };
    const z = [...state.plant.zones].sort((a, b) => rank[zoneLevel(b.id)] - rank[zoneLevel(a.id)])[0];
    if (z && zoneLevel(z.id) !== "unknown") state.selected = { zone: z.id, asset: null };
  }
  if (g) {                                 // open the Guard's first asset in the detail panel
    const all = guardAssets(g), first = all.find(a => freshRisk(a.zone, a.asset)?.guard === g.id) ?? all.find(a => a.asset !== "zone") ?? all[0];
    if (first) state.selected = { zone: first.zone, asset: first.asset === "zone" ? null : first.asset };
  }
  for (const b of document.querySelectorAll("#nav button"))
    if (b.dataset.view === id) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  setText($("view-title"), g ? `${g.name} · ${g.what}` : id === "sim" ? "Floor plan · simulator" : "Floor plan");
  const map = $("map"), keys = g ? new Set(guardAssets(g).map(a => `${a.zone}/${a.asset}`)) : null;
  map.classList.toggle("focus", !!g);
  const zones = g ? guardZones(g) : null;
  for (const n of map.querySelectorAll(".zone")) n.classList.toggle("out", !!zones && !zones.has(n.dataset.zone));
  map.querySelector(".schedule")?.classList.toggle("out", !!g);
  focusZone = g ? (state.selected?.zone && zones.has(state.selected.zone) ? state.selected.zone : [...zones][0]) : null;
  drawZoneTabs(g);
  zoomTo(focusZone ? new Set([focusZone]) : null);
  renderFeed();
  for (const n of map.querySelectorAll(".asset, .eq[data-key]")) n.classList.toggle("in-view", !!keys?.has(n.dataset.key ?? `${n.dataset.zone}/${n.dataset.asset}`));
  document.querySelector(".sim").hidden = id !== "sim";
  document.querySelector(".side__foot").hidden = id !== "overview";     // other tabs: the alert log takes the room
  $("strip").hidden = id === "sim";
  stripKey = "";
  render(); renderStrip();
}

// ---------------- per-Guard view: the map zooms to the Guard's zones, the log keeps the Guard's alerts
let zoneRects = {}, vb = null, vbAnim = 0, chartSpan = 10 * 60000, focusZone = null;
const CARD_MS = 2 * 60000;                 // the overview cards show the last 4 minutes: close enough to read
const guardZones = g => new Set(guardAssets(g).map(a => a.zone));
function zoomTo(zones, box) {              // tween the drawing's viewBox to these zones (all of it when null), or to box
  const svg = $("map"), full = [0, 0, W, H];
  let to = box ?? full;
  const rs = zones ? [...zones].map(z => zoneRects[z]).filter(Boolean) : [];
  if (!box && rs.length) {
    const pad = 34, x0 = Math.min(...rs.map(r => r.px)) - pad, y0 = Math.min(...rs.map(r => r.py)) - pad;
    to = [x0, y0, Math.max(...rs.map(r => r.px + r.pw)) + pad - x0, Math.max(...rs.map(r => r.py + r.ph)) + pad - y0];
  }
  const from = vb ?? full, t0 = performance.now(), dur = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 450;
  cancelAnimationFrame(vbAnim);
  const step = now => {
    const k = dur ? Math.min(1, (now - t0) / dur) : 1, e = 1 - Math.pow(1 - k, 3);
    vb = from.map((v, i) => v + (to[i] - v) * e);
    svg.setAttribute("viewBox", vb.map(v => v.toFixed(1)).join(" "));
    if (k < 1) vbAnim = requestAnimationFrame(step);
  };
  vbAnim = requestAnimationFrame(step);
}
/** Is this log entry about Guard g? Its alarms name the Guards behind them; a zone's calm/no-data news counts
 *  for every Guard that watches that zone. */
function aboutGuard(e, g, zones) {
  const a = e.alert;
  if (a.contributing?.some(c => c.guard === g.id)) return true;
  return !a.contributing?.length && zones.has(a.zone) && (a.level === "normal" || a.level === "unknown");
}

function zoomBy(f, cx, cy) {               // zoom about a drawing point (the centre when none)
  const v = vb ?? [0, 0, W, H], w = Math.min(W * 1.2, Math.max(W / 8, v[2] * f)), h = v[3] * (w / v[2]);
  cx ??= v[0] + v[2] / 2; cy ??= v[1] + v[3] / 2;
  zoomTo(null, [cx - (cx - v[0]) * (w / v[2]), cy - (cy - v[1]) * (h / v[3]), w, h]);
}
let dragged = false;
function setupMapZoom() {
  const svg = $("map");
  const toSvg = (x, y) => { const r = svg.getBoundingClientRect(), v = vb ?? [0, 0, W, H], k = Math.max(v[2] / r.width, v[3] / r.height);
    return [v[0] + v[2] / 2 + (x - r.left - r.width / 2) * k, v[1] + v[3] / 2 + (y - r.top - r.height / 2) * k, k]; };
  svg.addEventListener("wheel", e => { e.preventDefault(); const [x, y] = toSvg(e.clientX, e.clientY); zoomBy(e.deltaY > 0 ? 1.2 : 1 / 1.2, x, y); }, { passive: false });
  let start = null;
  svg.addEventListener("pointerdown", e => { if (e.button === 0) { start = { x: e.clientX, y: e.clientY, v: [...(vb ?? [0, 0, W, H])], k: toSvg(0, 0)[2] }; dragged = false; } });
  addEventListener("pointermove", e => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!dragged && Math.hypot(dx, dy) < 4) return;
    dragged = true; svg.classList.add("panning");
    cancelAnimationFrame(vbAnim);
    vb = [start.v[0] - dx * start.k, start.v[1] - dy * start.k, start.v[2], start.v[3]];
    svg.setAttribute("viewBox", vb.map(n => n.toFixed(1)).join(" "));
  });
  addEventListener("pointerup", () => { start = null; svg.classList.remove("panning"); });
  $("zoom-in").addEventListener("click", () => zoomBy(1 / 1.3));
  $("zoom-out").addEventListener("click", () => zoomBy(1.3));
  $("zoom-fit").addEventListener("click", () => { const g = guardOf(view); zoomTo(g && focusZone ? new Set([focusZone]) : null); });
}
function drawZoneTabs(g) {                 // a Guard watching several zones: one tab per zone, the map shows one at a time
  const zones = g ? [...guardZones(g)] : [];
  $("zone-tabs").replaceChildren(...(zones.length > 1 ? zones.map(z => {
    const b = el("button", { type: "button", "aria-pressed": String(z === focusZone) }, zoneById(z).name);
    b.addEventListener("click", () => { focusZone = z; drawZoneTabs(g); zoomTo(new Set([z])); });
    return b;
  }) : []));
}

// ---------------- charts
function sparkPath(points, w, h, t0, t1, y0 = 0, y1 = 1) {
  points = points.filter(p => p.t >= t0);
  if (points.length < 2) return "";
  t0 = Math.max(t0, Math.min(points[0].t, t1 - 60000));     // fill the width from the first sample (at least a minute)
  const k = 1 / Math.max(1e-6, y1 - y0);
  return points.map((p, i) => `${i ? "L" : "M"}${(((p.t - t0) / (t1 - t0)) * w).toFixed(1)} ${(h - Math.min(1, Math.max(0, (p.s - y0) * k)) * (h - 3) - 1.5).toFixed(1)}`).join("");
}
function guardSeries(g) { return guardAssets(g).map(a => ({ ...a, pts: hist[`${g.id}|${a.zone}/${a.asset}`] ?? [] })); }
function guardMax(g) {                    // the Guard's highest fresh score now, and the level of that asset
  let best = null;
  for (const a of guardAssets(g)) {
    const r = state.risks[`${a.zone}/${a.asset}`];
    if (!fresh(r) || r.risk.guard !== g.id) continue;
    if (!best || r.risk.score > best.score) best = { score: r.risk.score, a };
  }
  return best;
}
function assetLvl(zid, aid) { return assetLevel(aid, zoneLevel(zid), state.alerts[zid]?.alert ?? null, state.risks[`${zid}/${aid}`], now()); }

let stripKey = "";
function renderStrip() {
  if (view === "sim") return;
  const g = guardOf(view), t1 = Date.now(), t0 = t1 - HIST_MS;
  const key = `${view}|${state.lang}`;
  if (key !== stripKey) {                  // build the skeleton once per view, then only update values
    stripKey = key;
    if (!g) {
      $("strip").replaceChildren(el("div", { class: "cards" }));
      for (const gg of GUARDS) {
        const c = el("button", { type: "button", class: "card", "data-guard": gg.id });
        c.insertAdjacentHTML("beforeend", `<span class="card__h"><b></b><i></i></span><span class="card__v"></span>
          <svg viewBox="0 0 200 50" preserveAspectRatio="none"><defs><linearGradient id="cardfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffc35a" stop-opacity=".28"/><stop offset="1" stop-color="#ffc35a" stop-opacity="0"/></linearGradient></defs><path class="gl" d="M0 12.5H200M0 25H200M0 37.5H200" vector-effect="non-scaling-stroke"/><path class="sa"/><path class="sp" fill="none" stroke="#ffc35a" stroke-width="1.2" vector-effect="non-scaling-stroke"/></svg><p></p>`);
        c.querySelector("b").textContent = gg.name;
        c.addEventListener("click", () => setView(gg.id));
        $("strip").firstChild.append(c);
      }
    } else {
      const v = el("div", { class: "gview" });
      v.insertAdjacentHTML("beforeend", `<div class="gview__chart"><div class="gview__keys"></div><svg viewBox="0 0 600 160" preserveAspectRatio="none"></svg></div>
        <div class="gview__side"><table class="ev"><thead><tr><th>Asset</th><th>Signal</th><th>Value</th><th>Baseline</th><th></th></tr></thead><tbody></tbody></table></div>`);
      $("strip").replaceChildren(v);
      v.querySelector("svg").addEventListener("wheel", e => {           // zoom the time axis: 1 to 10 minutes
        e.preventDefault();
        chartSpan = Math.min(HIST_MS, Math.max(60000, chartSpan * (e.deltaY > 0 ? 1.25 : 0.8)));
        renderStrip();
      }, { passive: false });
      v.querySelector("svg").addEventListener("dblclick", () => { chartSpan = HIST_MS; renderStrip(); });
    }
  }
  if (!g) {
    for (const c of document.querySelectorAll(".card")) {
      const gg = guardOf(c.dataset.guard), best = guardMax(gg), on = state.status[gg.id] === "online";
      const i = c.querySelector("i"); setText(i, on ? "online" : state.status[gg.id] ? "offline" : "silent"); i.classList.toggle("on", on);
      const v = c.querySelector(".card__v"), lv = best ? assetLvl(best.a.zone, best.a.asset) : "unknown";
      v.dataset.level = lv;
      v.replaceChildren(document.createTextNode(best ? best.score.toFixed(2) : "–"), el("small", {}, best ? "top score" : "no fresh data"));
      // one machine per card (the Guard's top one): mixing machines zig-zags between them; the y range hugs its data
      const series = guardSeries(gg), top = best ? series.find(x => x.zone === best.a.zone && x.asset === best.a.asset) : series.find(x => x.pts.length);
      const pts = (top?.pts ?? []).filter(p => p.t >= t1 - CARD_MS), vals = pts.map(p => p.s);
      const lo = vals.length ? Math.max(0, Math.min(...vals) - 0.08) : 0, hi = vals.length ? Math.min(1, Math.max(...vals) + 0.08) : 1;
      const d = sparkPath(pts, 200, 50, t1 - CARD_MS, t1, lo, Math.max(hi, lo + 0.2)), x0 = d.match(/^M\s*([\d.]+)/)?.[1];
      c.querySelector(".sp").setAttribute("d", d);
      c.querySelector(".sa").setAttribute("d", x0 ? `${d} V50 H${x0} Z` : "");
      setText(c.querySelector("p"), best ? `${best.a.name} · ${guardAssets(gg).length} watched` : `${guardAssets(gg).length} watched · ${gg.what}`);
    }
    return;
  }
  const series = guardSeries(g), svg = document.querySelector(".gview svg"), c0 = t1 - chartSpan;
  let body = "";
  for (const y of [0, 0.25, 0.5, 0.75, 1]) body += `<line class="gl" x1="0" x2="600" y1="${(156 - y * 150).toFixed(1)}" y2="${(156 - y * 150).toFixed(1)}" vector-effect="non-scaling-stroke"/>`;
  series.forEach((s, i) => { const d = sparkPath(s.pts, 600, 160, c0, t1); if (d) body += `<path d="${d}" fill="none" stroke="${SERIES[i % SERIES.length]}" stroke-width="1.4" vector-effect="non-scaling-stroke"/>`; });
  svg.innerHTML = body;
  const keys = document.querySelector(".gview__keys");
  keys.replaceChildren(...series.map((s, i) => { const sp = el("span"), sw = el("i"); sw.style.background = SERIES[i % SERIES.length];
    const r = state.risks[`${s.zone}/${s.asset}`]; sp.append(sw, document.createTextNode(`${s.name}  ${fresh(r) && r.risk.guard === g.id ? r.risk.score.toFixed(2) : "–"}`)); return sp; }),
    el("span", {}, `score 0–1 · last ${Math.round(chartSpan / 60000)} min · scroll to zoom`));
  const rows = [];
  for (const s of series) {
    const r = state.risks[`${s.zone}/${s.asset}`];
    if (!r || r.risk.guard !== g.id) continue;
    for (const e of (r.risk.evidence ?? []).slice(0, 4)) {
      const tr = el("tr", fresh(r) ? {} : { style: "opacity:.45" }), ratio = e.baseline ? Math.min(1, Math.abs(e.value) / (Math.abs(e.baseline) * 4)) : 0.5;
      const bar = el("td", { class: "bar" }), b = el("i"); b.style.width = `${(ratio * 100).toFixed(0)}%`; bar.append(b);
      tr.append(el("td", {}, s.name), el("td", {}, e.signal), el("td", { class: "n" }, fmt(e.value)), el("td", { class: "n" }, e.baseline == null ? "–" : fmt(e.baseline)), bar);
      rows.push(tr);
    }
  }
  document.querySelector(".ev tbody").replaceChildren(...(rows.length ? rows : [el("tr", {}, "")]));
  if (!rows.length) document.querySelector(".ev tbody tr").append(el("td", { colspan: 5, class: "hint" }, "No evidence yet: this Guard has not reported."));
}
const fmt = v => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(3));

// ---------------- rendering
const fusionOnline = () => state.status.fusion === "online";

function zoneLevel(zid) {
  const a = state.alerts[zid];
  return effectiveLevel(a?.alert ?? null, a?.receivedAt ?? 0, now(), fusionOnline(), conn?.connected ?? false);
}

function render() {
  for (const g of document.querySelectorAll("#map .zone")) {
    const zid = g.dataset.zone, level = zoneLevel(zid);
    const c = LEVEL_COLOR[level];
    g.querySelector("rect.floor").setAttribute("fill", level === "unknown" ? "url(#hatch)" : `${c}${level === "normal" ? "0d" : "26"}`);
    g.dataset.level = level;
    setText(g.querySelector(".zlevel"), lvl(level));
    const label = `${zoneById(zid).name}: ${lvl(level)}`;    // the level is part of the name screen readers say
    if (g.getAttribute("aria-label") !== label) g.setAttribute("aria-label", label);
    g.classList.toggle("selected", state.selected?.zone === zid);
    announceLevel(zid, level);
  }
  for (const m of document.querySelectorAll("#map .asset")) {
    const zid = m.dataset.zone, aid = m.dataset.asset;
    const level = assetLvl(zid, aid);
    m.querySelector(".mark").setAttribute("fill", level === "normal" ? "#d6ad5c" : level === "unknown" ? "#5b6b79" : LEVEL_COLOR[level]);
    m.querySelector(".halo").setAttribute("stroke", LEVEL_COLOR[level]);
    m.dataset.level = level;
    const r = freshRisk(zid, aid);
    setText(m.querySelector(".ascore"), r ? `${r.hazard.replaceAll("_", " ")} · ${r.score.toFixed(2)}` : level === "unknown" ? "no data" : "");
    const label = `${nameOf(zid, aid)}: ${lvl(level)}`;
    if (m.getAttribute("aria-label") !== label) m.setAttribute("aria-label", label);
  }
  for (const e of document.querySelectorAll("#map .eq[data-key], #map .run")) {   // drawn machines move only while their data is fresh
    const [zid, aid] = e.dataset.key.split("/");
    e.classList.toggle("live", !!freshRisk(zid, aid));
  }
  renderSchedule();
  renderKpis();
  if (conn?.connected) everConnected = true;
  const lost = everConnected && !conn?.connected;                     // blind: say so by sound too
  sound.update(lost ? "lost" : soundFor(state.plant.zones.map(z => ({ level: zoneLevel(z.id), alert: state.alerts[z.id]?.alert ?? null }))));
  renderSound();
  const connected = conn?.connected ?? false;
  setText($("conn"), connected ? t("broker_connected") : t("broker_retrying"));
  $("conn").classList.toggle("bad", !connected);
  setText($("fusion"), fusionOnline() ? t("fusion_online") : t("fusion_offline"));
  $("fusion").classList.toggle("bad", !fusionOnline());
  const guards = Object.entries(state.status).filter(([s]) => !s.startsWith("sim-") && s !== "fusion");
  const down = guards.filter(([, v]) => v !== "online").map(([s]) => s);
  setText($("guards"), !guards.length ? t("guards_none") : down.length ? t("guards_offline", { list: down.join(", ") })
                                                                      : t("guards_online", { list: guards.map(([s]) => s).join(", ") }));
  $("guards").classList.toggle("bad", down.length > 0);
  for (const b of document.querySelectorAll("#nav button")) {
    const gg = guardOf(b.dataset.view), nv = b.querySelector(".nv");
    if (!gg) { if (b.dataset.view === "overview") { const n = state.plant.zones.filter(z => ["advisory", "warning", "critical"].includes(zoneLevel(z.id))).length; setText(nv, n ? String(n) : ""); nv.dataset.level = n ? "warning" : ""; } continue; }
    const best = guardMax(gg);
    setText(nv, best ? best.score.toFixed(2) : state.status[gg.id] === "online" ? "0.00" : "–");
    nv.dataset.level = best ? assetLvl(best.a.zone, best.a.asset) : "";
  }
  renderDetail();
  renderActions();
  renderCamera();
  renderHealth();
}

function renderSchedule() {
  state.plant.zones.forEach((z, i) => {
    const row = document.querySelector(`#map .schedule [data-row="${i}"]`);
    if (!row) return;
    const level = zoneLevel(z.id), a = state.alerts[z.id]?.alert;
    const lv = row.querySelector(".sch-level");
    setText(lv, lvl(level)); lv.setAttribute("fill", LEVEL_COLOR[level]);
    let top = null;
    for (const id of state.zones[z.id]) { const r = freshRisk(z.id, id); if (r && (!top || r.score > top.score)) top = r; }
    setText(row.querySelector(".sch-top"), top ? `${top.hazard.replaceAll("_", " ").slice(0, 20)} · ${top.score.toFixed(2)}${a && level !== "unknown" && a.risk != null ? ` · ${a.risk}/25` : ""}`
                                                : level === "unknown" ? "no data" : "within limits");
    const bar = row.querySelector(".sch-bar");
    bar.setAttribute("width", ((W - PLAN_W - 48) * (top?.score ?? 0)).toFixed(1));
    bar.setAttribute("fill", LEVEL_COLOR[level === "unknown" ? "normal" : level]);
  });
}

function renderKpis() {
  let risk = null, riskZone = null, alerts = 0;
  for (const z of state.plant.zones) {
    const level = zoneLevel(z.id), a = state.alerts[z.id]?.alert;
    if (["advisory", "warning", "critical"].includes(level)) alerts++;
    if (a && level !== "unknown" && a.risk != null && (risk === null || a.risk > risk)) { risk = a.risk; riskZone = z; }
  }
  const kr = $("k-risk");
  setText(kr, risk === null ? "–" : String(risk));
  kr.dataset.level = riskZone ? zoneLevel(riskZone.id) : "";
  setText($("k-risk-sub"), riskZone ? `of 25 · ${riskZone.name}` : "of 25");
  setText($("k-alerts"), String(alerts));
  $("k-alerts").dataset.level = alerts ? "warning" : "";
  const on = GUARDS.filter(g => state.status[g.id] === "online").length;
  setText($("k-guards"), `${on}/${GUARDS.length}`);
  setText($("k-guards-sub"), GUARDS.filter(g => state.status[g.id] !== "online").map(g => g.name.replace("Guard", "")).join(", ") || "all reporting");
  let top = null;
  for (const [k, r] of Object.entries(state.risks)) if (fresh(r) && (!top || r.risk.score > top.r.risk.score)) top = { k, r };
  setText($("k-top"), top ? top.r.risk.score.toFixed(2) : "–");
  $("k-top").dataset.level = top ? assetLvl(top.r.risk.zone, top.r.risk.asset) : "";
  setText($("k-top-sub"), top ? `${top.r.risk.asset === "zone" ? zoneById(top.r.risk.zone)?.name : nameOf(top.r.risk.zone, top.r.risk.asset)} · ${top.r.risk.hazard.replaceAll("_", " ")}` : "no fresh data");
  const rate = arrivals.filter(t => t > Date.now() - 60000).length;
  rateShown = rateShown == null ? rate : rateShown + (rate - rateShown) * 0.15;          // eased: no jumping digits
  setText($("k-rate"), String(Math.round(rateShown)));
  setText($("k-total"), (eventsBase + eventsHere).toLocaleString("en-IN"));
  setText($("k-up"), upText(Date.now() - monitoringSince));
  setText($("k-assets"), String(Object.values(state.zones).reduce((n, s) => n + s.size - 1, 0)));
}

function tick() {                          // once a second: sample the plant score, redraw charts and the clock
  const t = Date.now();
  let top = 0, any = false;
  for (const r of Object.values(state.risks)) if (fresh(r)) { any = true; top = Math.max(top, r.risk.score); }
  if (any) plantHist.push({ t, s: top });
  while (plantHist.length && plantHist[0].t < t - HIST_MS) plantHist.shift();
  $("k-spark").innerHTML = `<path d="M0 20H200" class="gl" vector-effect="non-scaling-stroke"/><path d="${sparkPath(plantHist, 200, 40, t - HIST_MS, t)}" fill="none" stroke="#ffc35a" stroke-width="1.3" vector-effect="non-scaling-stroke"/>`;
  setText($("clock"), new Date(t).toLocaleTimeString([], { hour12: false }));
  if (!state.selected && !autoPicked && view === "overview") {   // first data in: open the most urgent zone once
    const rank = { critical: 4, warning: 3, advisory: 2, normal: 1, unknown: 0 };
    const z = [...state.plant.zones].sort((a, b) => rank[zoneLevel(b.id)] - rank[zoneLevel(a.id)])[0];
    if (z && zoneLevel(z.id) !== "unknown") { state.selected = { zone: z.id, asset: null }; autoPicked = true; }
  }
  renderStrip();
  render();
}

/** Speak only real changes: a zone's level, never the clock or the same text again. */
function announceLevel(zid, level) {
  const before = state.announced[zid];
  state.announced[zid] = level;
  if (before !== undefined && before !== level)
    $("announce").textContent = t("zone_now", { zone: zoneById(zid).name, level: lvl(level) });
}

let detailKey = "";
function renderDetail() {
  const sel = state.selected;
  if (!sel) return;
  const zone = zoneById(sel.zone), entry = state.alerts[sel.zone], level = zoneLevel(sel.zone);
  const r = sel.asset ? state.risks[`${sel.zone}/${sel.asset}`] : null;
  const rv = r ? riskView(r, now(), state.lang, state.tb) : null;
  const a = entry?.alert;
  const note = zoneNote(entry, level, { now: now(), fusionOnline: fusionOnline(), connected: conn?.connected ?? false,
                                        lang: state.lang, tb: state.tb, zoneName: zone.name,
                                        assetName: a?.asset ? nameOf(zone.id, a.asset) : undefined,
                                        camera: !!zone.cameras?.some(c => c.id === a?.asset) });
  const key = JSON.stringify([sel, level, note, a?.risk, a?.acknowledged, a?.shelved, a?.contributing?.map(c => [c.asset, c.score]),
                              a?.evidence, rv?.rows, rv?.note, state.lang]);
  if (key === detailKey) return;                         // unchanged: keep the reader's place
  detailKey = key;
  const rows = [[t("status"), lvl(level)], [t("severity"), t("of_5", { n: zone.severity })]];
  if (a && level !== "unknown" && a.likelihood != null)
    rows.push([t("risk"), t("risk_value", { risk: a.risk, l: a.likelihood, s: a.severity })]);
  const dl = el("dl");
  for (const [k, v] of rows) dl.append(el("dt", {}, k), el("dd", {}, v));
  const nodes = [dl, el("p", hiAttr(), note)];
  if (a && level !== "unknown") {
    const shortName = (z, id) => nameOf(z, id).replace(/\s*\(.*\)$/, "");
    const d = alertDetails(a, state.lang, state.tb, shortName, clockTime);
    if (d.ack) nodes.push(el("p", { class: a.acknowledged ? "acked" : "unacked" }, d.ack));
    if (d.escalation && !note.includes(d.escalation.slice(-40))) nodes.push(el("p", {}, d.escalation));
    if (!sel.asset) list(nodes, t("why"), d.why);           // a selected machine shows its own reasons below
    if (!sel.asset) list(nodes, t("contributors"), d.contributors);   // a selected machine has its own block below
    list(nodes, t("no_data_from"), d.silent);
    list(nodes, t("shelved_heading"), d.shelved);
  }
  if (sel.asset) {
    nodes.push(el("h2", {}, nameOf(sel.zone, sel.asset).replace(/\s*\(.*\)$/, "")));
    if (!rv) nodes.push(el("p", { class: "hint" }, t("no_guard_view")));
    else {
      const d = el("dl", rv.expired ? { class: "expired" } : {});
      for (const [k, v] of rv.rows) d.append(el("dt", {}, k), el("dd", {}, v));
      nodes.push(d);
      if (rv.note) nodes.push(el("p", { class: "expired-note" }, rv.note));
      list(nodes, t("why"), rv.why);
    }
  }
  if (!zone.cameras?.some(c => c.id === sel.asset) && zone.cameras?.length) {   // open a camera's view: one compact row
    const row = el("div", { class: "camrow" });
    row.append(el("span", {}, `${t("camera_view")}:`));
    for (const c of zone.cameras) {
      const b = el("button", { type: "button", class: "ghost", title: `${t("camera_view")}: ${c.name}` }, c.name.replace(/\s*\(.*\)$/, "").replace(/ camera$/i, ""));
      b.addEventListener("click", () => { state.selected = { zone: zone.id, asset: c.id }; render(); });
      row.append(b);
    }
    nodes.push(row);
  }
  setText($("detail-title"), zone.name);
  $("detail-body").replaceChildren(...nodes);
}

// ---------------- camera view: the selected camera's latest labelled picture (operators only)
let cameraKey = "", watching = null;
function selectedCamera() {
  const sel = state.selected;
  const cam = sel?.asset ? zoneById(sel.zone).cameras?.find(c => c.id === sel.asset) : null;
  return cam ? { zone: sel.zone, cam } : null;
}

function watchCamera(topic) {
  if (topic === watching) return;
  if (watching) conn?.unwatch(watching);
  if (state.shot) URL.revokeObjectURL(state.shot.url);
  state.shot = null;
  state.cameraMsg = "";
  watching = topic;
  if (topic) conn?.watch(topic);
}

function onSnapshot(topic, payload) {
  if (topic !== watching) return;
  if (state.shot) URL.revokeObjectURL(state.shot.url);
  state.shot = { url: URL.createObjectURL(new Blob([payload], { type: "image/jpeg" })), receivedAt: now() };
  renderCamera();
}

function renderCamera() {
  const box = $("camera"), sc = selectedCamera(), user = conn?.user ?? null;
  watchCamera(sc && user && sc.cam.snapshot ? `snapshot/${sc.zone}/${sc.cam.id}` : null);
  box.hidden = !sc;
  if (!sc) { cameraKey = ""; box.replaceChildren(); return; }
  const latched = !!user && fallLatched(state.risks[`${sc.zone}/${sc.cam.id}`], now());
  const v = cameraView({ cam: sc.cam, signedIn: !!user, shot: state.shot, now: now(), lang: state.lang, tb: state.tb });
  const key = JSON.stringify([sc.zone, sc.cam.id, user, state.lang, latched, v.image]);
  if (key !== cameraKey) {                               // rebuilt only on change: a half-typed reason survives
    cameraKey = key;
    const short = sc.cam.name.replace(/\s*\(.*\)$/, ""), tag = sc.cam.name.match(/\((.*)\)$/)?.[1] ?? "demo footage";
    const nodes = [el("h2", { id: "camera-title" }, `${t("camera_view")}: ${short}`)];
    // the camera's demo clip, looped (media/cams/, stock or synthetic footage, never a live feed), with VisionGuard's
    // latest labelled frame inset; boxes explained on hover
    const wrap = el("div", { class: "camview" });
    const vid = el("video", { src: `media/cams/${sc.cam.id}.mp4`, muted: "", loop: "", autoplay: "", playsinline: "", "aria-hidden": "true" });
    vid.muted = true;
    vid.addEventListener("error", () => vid.remove());
    wrap.append(vid, el("span", { class: "camtag" }, `${tag} · looped`));
    if (v.image) wrap.append(el("img", { id: "camera-img", alt: t("camera_alt", { camera: sc.cam.name }), title: t("camera_legend") }));
    nodes.push(wrap);
    nodes.push(el("p", { id: "camera-age" }));           // ticks every second: not a live region
    if (latched) nodes.push(clearLatchBox(sc));
    nodes.push(el("p", { id: "camera-msg", class: "hint", role: "status" }, state.cameraMsg));   // outlives the button
    box.replaceChildren(...nodes);
  }
  const img = $("camera-img");
  if (img && state.shot && img.getAttribute("src") !== state.shot.url) img.setAttribute("src", state.shot.url);
  img?.classList.toggle("stale", v.stale);
  setText($("camera-age"), v.text);
  $("camera-age").classList.toggle("bad", v.stale);
}

/** "Clear fall latch": a confirm step with a reason, sent to VisionGuard (who and why are logged there). */
function clearLatchBox(sc) {
  const say = text => { state.cameraMsg = text; setText($("camera-msg"), text); };
  const open = el("button", { type: "button", id: "clear-latch" }, t("clear_latch"));
  const reason = el("input", { name: "reason", required: "", maxlength: 200 });
  const yes = el("button", { type: "submit" }, t("clear_latch_confirm"));
  const no = el("button", { type: "button", class: "ghost" }, t("cancel"));
  const label = el("label", {}, t("reason")), buttons = el("div", { class: "buttons" }), form = el("form", { class: "shelve" });
  label.append(reason);
  buttons.append(yes, no);
  form.append(el("p", { class: "unacked" }, t("clear_latch_warn")), label, buttons);
  form.hidden = true;
  const box = el("div", { class: "actions" });
  box.append(open, form);
  open.addEventListener("click", () => { form.hidden = false; open.hidden = true; reason.focus(); });
  no.addEventListener("click", () => { form.hidden = true; open.hidden = false; open.focus(); });
  form.addEventListener("submit", async e => {
    e.preventDefault();
    yes.disabled = true;
    say(t("sending"));
    const r = await conn.command("clear", { zone: sc.zone, camera: sc.cam.id, reason: reason.value.trim() }, false, "visionguard");
    say(!r ? t("no_reply_vision") : r.ok ? t("done") : t("refused", { reason: r.reason }));
    yes.disabled = false;
  });
  return box;
}

function list(nodes, heading, items) {
  if (!items.length) return;
  const ul = el("ul");
  for (const i of items.slice(0, 3)) ul.append(el("li", hiAttr(), i));     // three lines: the panel fits without scrolling
  nodes.push(el("h3", {}, heading), ul);
}

let actionsKey = "";
function renderActions() {
  const sel = state.selected, a = sel ? state.alerts[sel.zone]?.alert : null, level = sel ? zoneLevel(sel.zone) : null;
  const key = JSON.stringify([sel?.zone, level, a?.alert_id, a?.acknowledged, a?.shelved, a?.asset, a?.hazard, a?.escalation?.rule,
                              conn?.user, state.lang]);
  if (key !== actionsKey) {                               // rebuilt only on change: a half-typed reason survives
    actionsKey = key;
    const box = a && conn?.user && (level !== "unknown" || a.no_data_from?.length) ? alarmActions(a, conn, t) : null;
    const f = sel && state.faults?.[sel.zone], demo = [];
    if (f) {                               // every zone: re-play its demo fault, or clear it (simulator only)
      const zn = zoneById(sel.zone).name, an = nameOf(sel.zone, f.asset);
      const go = el("button", { type: "button", class: "inject-btn" }, `Inject: ${faultText(f)}`);
      const clr = el("button", { type: "button", class: "ghost" }, "Clear");
      go.addEventListener("click", () => injectAndTell(conn, f, zn, an));
      clr.addEventListener("click", () => injectAndTell(conn, f, zn, an, true));
      const row = el("div", { class: "demo-row" });
      row.append(go, clr);
      demo.push(el("h3", {}, "Simulation"), row);
    }
    $("detail-actions").replaceChildren(...(box ? [box] : []), ...demo);
  }
}

function renderOperator(status) {
  $("operator").replaceChildren(operatorBox(conn, t, status));
  setText($("op-label"), conn?.user ?? "Operator");
  $("op-toggle").classList.toggle("is-in", !!conn?.user);
  actionsKey = "";
  renderFeed();                                                       // report links follow sign-in
  render();
}

/** When it happened (the alert's own time): a time today, a date and time before today. */
function whenText(ms) {
  const d = new Date(ms), today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour12: false }) : d.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

const openLog = new Set();
// maintenance information from the trust service (never an alarm: no colour on the map, no sound)
let healthKey = "";
function renderHealth() {
  const list = attentionList(state, now(), state.lang, state.tb);
  const key = state.lang + JSON.stringify(list);
  if (key === healthKey) return;                           // redrawn only when it changes (render() runs every second)
  healthKey = key;
  document.querySelector(".side-health").hidden = !list.length;
  setText($("health-title"), t("attention_title"));
  $("health").replaceChildren(...list.map(e => {
    const li = el("li", { class: e.status, title: e.why });
    li.append(el("span", { class: "st" }, e.label), el("span", hiAttr(), `${nameOf(e.zone, e.asset)} · ${e.sensor}: ${e.why}`));
    return li;
  }));
}

function renderFeed() {
  const g = guardOf(view), zones = g && guardZones(g);
  const feed = g ? state.feed.filter(e => aboutGuard(e, g, zones)) : state.feed;
  $("feed-empty").hidden = feed.length > 0;
  setText($("feed-empty"), g ? `No alerts from ${g.name} yet.` : t("no_alerts"));
  setText($("log-title"), g ? `${t("alert_log")} · ${g.name}` : t("alert_log"));
  $("feed").replaceChildren(...feed.map(e => {
    const a = e.alert, id = `${e.kind}|${a.zone}|${e.at}`, li = el("li", { class: `${e.kind === "ack" ? "ack" : ""} ${openLog.has(id) ? "open" : ""}`.trim(), title: "Click to read the whole alert" }), s = levelStyle(a.level);
    li.addEventListener("click", () => { if (!openLog.delete(id)) openLog.add(id); li.classList.toggle("open"); });
    const badge = el("span", { class: "lvl" }, lvl(a.level));
    badge.style.background = s.pattern ? "#fff" : s.fill;
    const zone = zoneById(a.zone), zname = zone?.name ?? a.zone;
    const text = e.kind === "ack" ? t("acked_entry", { zone: zname, by: e.by })
      : state.lang === "en" ? `${zname}: ${a.message}`
      : describeAlert(a, "hi", state.tb, zone?.name, a.asset ? nameOf(a.zone, a.asset) : undefined, !!zone?.cameras?.some(c => c.id === a.asset));
    li.append(el("span", {}, whenText(e.at)), badge, el("span", hiAttr(), text.replace(/^([^:]+): [A-Z]+: /, "$1: ")));
    if (state.reports && conn?.user && e.kind !== "ack" && (a.level === "warning" || a.level === "critical")) {
      const r = el("a", { class: "report", href: `report/${encodeURIComponent(a.alert_id)}.html`, target: "_blank", rel: "noopener" }, t("report_draft"));
      r.addEventListener("click", ev => ev.stopPropagation());       // opening the report doesn't fold the row
      li.append(" ", r);
    }
    return li;
  }));
}

// ---------------- language
function setLang(lang) {
  state.lang = lang;
  try { localStorage.setItem("enershield-lang", lang); } catch { /* private mode: this page only */ }
  document.documentElement.lang = lang;
  const b = $("lang");
  b.textContent = t("language");
  b.setAttribute("lang", lang === "hi" ? "en" : "hi");
  setText($("detail-title"), state.selected ? zoneById(state.selected.zone).name : t("select_title"));
  if (!state.selected) $("detail-body").replaceChildren(el("p", { class: "hint" }, t("select_hint")));
  $("map").setAttribute("aria-label", t("map_label"));
  detailKey = "";
  drawLegend();
  renderFeed();
  renderSimText();
  renderSound();
  renderOperator();
}

function renderSound() {
  const b = $("sound");
  setText(b, t(sound.blocked ? "sound_blocked" : sound.on ? "sound_on" : "sound_off"));
  b.classList.toggle("bad", sound.blocked);
  b.setAttribute("aria-pressed", String(sound.on));
  b.title = t("sound_hint");
}

// ---------------- MQTT
function onMessage(topic, payload, packet) {
  if (topic.startsWith("snapshot/")) { onSnapshot(topic, payload); return; }   // JPEG bytes, not JSON
  try {                                                    // one bad message must never stop the feed
    const r = applyMessage(state, topic, payload.toString(), { now: now(), retained: packet?.retain,
                                                                 expiryS: packet?.properties?.messageExpiryInterval, zones: state.zones,
                                                                 sensors: state.sensors });
    if (!r) return;
    if (r.kind === "risk") recordRisk(r.risk);
    if (r.kind === "alert" && feedAdd(state.feed, r.alert)) renderFeed();
    if (r.kind === "status" && r.status.source.startsWith("sim-") && r.status.state === "online" && !state.simChosen)
      preferSimSensor(r.status.source);
    render();
  } catch (err) {
    console.error("ignored message that failed to process", topic, err);
  }
}

// ---------------- simulation console (what the simulator really accepts: /sim.json from sim/config.yaml)
const simEntry = () => state.sim[Number($("sim-target").value)];
const faultName = label => state.tb?.sim_faults?.[label]?.[state.lang] ?? label.replaceAll("_", " ");

function preferSimSensor(source) {
  const i = state.sim.findIndex(e => e.source === source);
  if (i >= 0) { $("sim-target").value = String(i); state.simChosen = true; renderSimFaults(); }
}

function renderSimFaults() {
  const e = simEntry(), sel = $("sim-fault"), keep = sel.value;
  sel.replaceChildren();
  if (!e) return;
  const group = (label, items, prefix) => {
    if (!items.length) return;
    const g = el("optgroup", { label });
    for (const f of items) g.append(el("option", { value: `${prefix}:${f}` }, faultName(f)));
    sel.append(g);
  };
  group(t("sim_group_machine"), e.machine, "m");
  group(t("sim_group_sensor"), e.sensor_faults, "s");
  if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
}

function renderSimText() {
  for (const [id, key] of [["sim-title", "sim_title"], ["sim-target-label", "sim_target"], ["sim-fault-label", "sim_fault"],
                           ["sim-duration-label", "sim_duration"], ["sim-inject", "sim_inject"], ["sim-clear", "sim_clear"]])
    setText($(id), t(key));
  setText($("sim-hint"), state.sim.length ? t("sim_hint") : t("sim_none"));
  $("sim-form").hidden = !state.sim.length;
  const sel = $("sim-target"), keep = sel.value;
  const twice = e => state.sim.filter(o => o.zone === e.zone && o.asset === e.asset).length > 1;   // e.g. a motor's vibration and temperature
  sel.replaceChildren(...state.sim.map((e, i) => el("option", { value: String(i) },
    `${zoneById(e.zone)?.name ?? e.zone} · ${nameOf(e.zone, e.asset)}${twice(e) ? ` (${e.sensor})` : ""}`)));
  if (keep) sel.value = keep;
  renderSimFaults();
}

function setupSim() {
  $("sim-target").addEventListener("change", () => { state.simChosen = true; renderSimFaults(); });
  const send = async (extra) => {
    const e = simEntry(), out = $("sim-result");
    if (!e) return;
    if (!conn.connected) { out.textContent = t("sim_not_connected"); return; }
    if (!conn.user) { out.textContent = t("sim_sign_in"); return; }
    if (state.status[e.source] !== "online") { out.textContent = t("sim_not_running"); return; }   // early hint; the broker's answer decides
    const cmd = { v: 1, ts: Date.now(), zone: e.zone, asset: e.asset, sensor: e.sensor, params: {}, ...extra };
    const r = await conn.publishConfirmed(`sim/cmd/${e.zone}/${e.asset}/${e.sensor}`, JSON.stringify(cmd));
    out.textContent = r === "ok" ? t("sim_sent", { asset: nameOf(e.zone, e.asset) }) : r === "nobody" ? t("sim_nobody")
                                 : t("sim_failed", { reason: r });
  };
  $("sim-form").addEventListener("submit", e => {
    e.preventDefault();
    const [kind, value] = $("sim-fault").value.split(/:(.*)/s);
    const d = Number($("sim-duration").value);
    const extra = kind === "m" ? { action: "machine_fault", label: value } : { action: "sensor_fault", kind: value };
    if (d > 0) extra.duration_s = d;
    send(extra);
  });
  $("sim-clear").addEventListener("click", () => send({ action: "clear" }));
}

// ---------------- start
function fatal(text) {
  $("fatal").textContent = text;
  $("fatal").hidden = false;
}

async function start() {
  const got = (path, fallback) => fetch(path).then(r => (r.ok ? r.json() : fallback)).catch(() => fallback);
  const [plant, tb, cfg, sim, history, recorded] = await Promise.all([
    got("plant.json", null), got("i18n.json", null), got("config.json", {}), got("sim.json", []), got("incidents.json", []),
    got("history.json", {}),
  ]);
  state.faults = await loadFaults();
  state.reports = !cfg?.demo_operator;                                 // the server hands out drafts only off-demo
  loadHistory(recorded);
  state.tb = tb;
  if (!plant?.zones?.length) { fatal(ui(tb, "plant_failed", "en")); return; }
  state.plant = plant;
  state.zones = plantIndex(plant);
  state.sensors = sensorIndex(plant);
  state.sim = Array.isArray(sim) ? sim.filter(e => state.zones[e.zone]?.has(e.asset)) : [];
  for (const line of Array.isArray(history) ? history : []) {          // the log survives a reload: fusion's own record
    const a = parseAlert(JSON.stringify(line));
    if (a && state.zones[a.zone]) feedAdd(state.feed, a);
  }
  let saved = "en";
  try { saved = localStorage.getItem("enershield-lang") === "hi" ? "hi" : "en"; } catch { /* default English */ }
  state.lang = tb ? saved : "en";
  $("lang").hidden = !tb;                                  // no wording table: English only, never raw keys
  $("lang").addEventListener("click", () => setLang(state.lang === "hi" ? "en" : "hi"));
  setText($("plant-name"), plant.plant);
  document.title = `${plant.plant} – plant twin`;
  drawPlan();
  drawNav();
  setupSim();
  const pop = $("op-pop"), tog = $("op-toggle");
  const openPop = on => { pop.hidden = !on; tog.setAttribute("aria-expanded", String(on)); };
  tog.addEventListener("click", e => { e.stopPropagation(); openPop(pop.hidden); });
  document.addEventListener("click", e => { if (!pop.hidden && !e.target.closest(".op")) openPop(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") openPop(false); });
  let wasConnected = null;
  conn = liveConnection(cfg.broker ?? `ws://${location.hostname}:9001`, "twin", {
    connect: () => { if (wasConnected === false) $("announce").textContent = t("broker_connected"); wasConnected = true; render(); },
    close: () => { if (wasConnected) $("announce").textContent = t("broker_retrying"); wasConnected = false; render(); },
    message: onMessage,
    auth: () => renderOperator(),
  });
  $("sound").addEventListener("click", () => { sound.toggle(); renderSound(); render(); });
  setLang(state.lang);
  if (openDemo(conn, cfg)) document.querySelector(".op").hidden = true;     // hackathon demo: everyone is an operator
  else {
    idleSignOut(conn, cfg.idle_minutes, () => renderOperator(t("signed_out_idle", { m: cfg.idle_minutes })));
    conn.open();
  }
  setupMapZoom();
  $("strip-toggle").addEventListener("click", () => {
    const min = document.querySelector("main").classList.toggle("strip-min");
    $("strip-toggle").setAttribute("aria-expanded", String(!min));
    $("strip-toggle").title = min ? "Show the graphs" : "Hide the graphs (bigger floor plan)";
  });
  setView("overview");
  tick();
  tour();
  setInterval(tick, 1000);                                 // staleness must show even with no messages
}

start();

// ---------------- first-visit tour (once per browser; "Take the tour" is not needed again)
const TOUR = [
  ["#nav", "Guards", "Overview shows the whole plant. Each Guard has its own tab: the floor plan zooms to its zones and the alert log keeps only its alerts."],
  ["#map", "Live floor plan", "Zones take fusion's colour: grey normal, yellow advisory, orange warning, red critical, hatched no data. Scroll to zoom, drag to pan, click a zone or machine."],
  [".detail", "Why it has that colour", "The selected zone or machine: its level, the evidence behind it, and Acknowledge or Shelve for the alarm."],
  [".side-log", "Alert log", "Every new alarm, change and acknowledgement. One line each: click a line to read it all."],
  [".strip", "Live graphs", "Each Guard's score over the last minutes. In a Guard tab, scroll the chart to zoom in time; Hide graphs gives the plan more room."],
  [".kpis", "Plant at a glance", "Plant risk, active alarms, Guards online and the highest score right now, with the plant's 10-minute trend."],
];
function tour() {
  if (navigator.webdriver) return;                         // automated tests: no tour in the way
  try { if (localStorage.getItem("enershield-soc-tour") === "done") return; } catch { return; }
  const hole = el("div", { class: "tour-hole" }), card = el("div", { class: "tour-card", role: "dialog", "aria-label": "Tour" });
  document.body.append(hole, card);
  let i = 0;
  const end = () => { hole.remove(); card.remove(); try { localStorage.setItem("enershield-soc-tour", "done"); } catch { /* fine */ } };
  const show = () => {
    const [sel, title, text] = TOUR[i], r = document.querySelector(sel)?.getBoundingClientRect();
    if (!r) { end(); return; }
    Object.assign(hole.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    const skip = el("button", { type: "button", class: "ghost" }, "Skip"), next = el("button", { type: "submit" }, i < TOUR.length - 1 ? "Next" : "Done");
    skip.addEventListener("click", end);
    next.addEventListener("click", () => { if (++i < TOUR.length) show(); else end(); });
    const foot = el("footer");
    foot.append(el("span", {}, `${i + 1} / ${TOUR.length}`), skip, next);
    card.replaceChildren(el("h4", {}, title), el("p", {}, text), foot);
    const cw = 300, ch = card.offsetHeight || 150;
    let x = r.right + 14, y = r.top;
    if (x + cw > innerWidth - 10) x = r.left - cw - 14;
    if (x < 10) { x = Math.min(innerWidth - cw - 10, Math.max(10, r.left)); y = r.bottom + 14; }
    if (y + ch > innerHeight - 10) y = Math.max(10, innerHeight - ch - 10);
    Object.assign(card.style, { left: `${x}px`, top: `${y}px` });
    next.focus();
  };
  addEventListener("keydown", e => { if (e.key === "Escape" && card.isConnected) end(); });
  show();
}
