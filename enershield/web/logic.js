// Pure UI logic for the plant twin (no DOM, no MQTT): no DOM, so it can be unit-tested.
// ISA-101 high-performance HMI: grey = normal; colour only for abnormal states.
// Unknown (no data) is deliberately NOT grey, because grey means "normal".

export const STALE_MS = 15_000;      // fusion republishes every 5 s: 3 missed republishes = stale
const EXPIRY_S = 30;                  // fusion's MQTT message expiry on retained alerts

const LEVELS = ["normal", "advisory", "warning", "critical", "unknown"];
const STYLES = {
  normal:   { fill: "#D3D3D3", text: "#333333", pattern: null,    label: "NORMAL" },
  advisory: { fill: "#F2C94C", text: "#3A2E00", pattern: null,    label: "ADVISORY" },
  warning:  { fill: "#F2994A", text: "#3A1E00", pattern: null,    label: "WARNING" },
  critical: { fill: "#D64545", text: "#FFFFFF", pattern: null,    label: "CRITICAL" },
  unknown:  { fill: "#FFFFFF", text: "#5A5A5A", pattern: "hatch", label: "NO DATA" },
};

export function levelStyle(level) {
  return STYLES[level] ?? STYLES.unknown;
}

/** Scale plant metres to pixels: uniform scale (aspect kept), origin shifted to the margin. */
export function fitLayout(zones, width, height, margin = 10) {
  if (!zones.length) return [];
  const x0 = Math.min(...zones.map(z => z.x)), y0 = Math.min(...zones.map(z => z.y));
  const x1 = Math.max(...zones.map(z => z.x + z.w)), y1 = Math.max(...zones.map(z => z.y + z.h));
  const s = Math.min((width - 2 * margin) / (x1 - x0), (height - 2 * margin) / (y1 - y0));
  return zones.map(z => ({ ...z, px: margin + (z.x - x0) * s, py: margin + (z.y - y0) * s, pw: z.w * s, ph: z.h * s }));
}

function json(text) {
  try { return JSON.parse(text); } catch { return null; }
}
const isStr = v => typeof v === "string";
const isNum = v => typeof v === "number" && Number.isFinite(v);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const optStr = v => v == null || isStr(v);
const listOf = (v, ok) => v == null || (Array.isArray(v) && v.every(x => x && typeof x === "object" && ok(x)));
const STATES = ["raised", "updated", "cleared", "unknown"];

const validEvidence = e => e && isStr(e.signal) && isNum(e.value) && (e.baseline == null || isNum(e.baseline));
const validContribution = c => isStr(c.guard) && isStr(c.asset) && isStr(c.hazard) && isNum(c.score)
  && isNum(c.confidence) && optStr(c.zone);
const validSource = s => isStr(s.guard) && isStr(s.asset);
const validShelf = s => isStr(s.asset) && isStr(s.hazard) && isStr(s.level) && isNum(s.until_ts) && isStr(s.by) && isStr(s.reason);

/** Fusion's Alert, checked field by field: one bad message must not reach the screen.
 *  Lists added in later versions default to empty. */
export function parseAlert(text) {
  const a = json(text);
  if (!a || !isStr(a.zone) || !LEVELS.includes(a.level) || !isNum(a.ts) || !isStr(a.message) || !isStr(a.alert_id)
      || !a.alert_id || !STATES.includes(a.state) || !isInt(a.severity, 1, 5) || !isInt(a.risk, 0, 25)
      || !(a.likelihood == null || isInt(a.likelihood, 1, 5)) || !optStr(a.hazard) || !optStr(a.asset)
      || !Array.isArray(a.contributing) || !listOf(a.contributing, validContribution)
      || !listOf(a.evidence, validEvidence) || !listOf(a.no_data_from, validSource) || !listOf(a.shelved, validShelf)
      || !(a.escalation == null || (isStr(a.escalation.rule) && isStr(a.escalation.because)
                                    && (a.escalation.also == null || (Array.isArray(a.escalation.also) && a.escalation.also.every(isStr)))))
      || !(a.acknowledged == null || (isStr(a.acknowledged.by) && isNum(a.acknowledged.ts)))) return null;
  return { ...a, evidence: a.evidence ?? [], no_data_from: a.no_data_from ?? [], shelved: a.shelved ?? [],
           escalation: a.escalation ?? null, acknowledged: a.acknowledged ?? null };
}

export function parseRisk(text) {
  const r = json(text);
  if (!r || ![r.guard, r.zone, r.asset, r.hazard].every(isStr) || !isNum(r.score) || !isNum(r.ttl_s) || r.ttl_s <= 0
      || !isNum(r.confidence) || !isNum(r.ts) || !Array.isArray(r.evidence) || !r.evidence.every(validEvidence)
      || !(r.minutes_to_critical == null || isNum(r.minutes_to_critical))) return null;
  return r;
}

export function parseStatus(text) {
  const s = json(text);
  if (!s || !isStr(s.source) || !["online", "offline"].includes(s.state)) return null;
  return s;
}

/** Level to display. Freshness is judged on the browser's clock AT RECEIPT, never against alert.ts:
 *  sim time can run ahead of wall time, which would make a dead fusion look fresh forever. */
export function effectiveLevel(alert, receivedAtMs, nowMs, fusionOnline, connected = true) {
  if (!alert || !fusionOnline || !connected || nowMs - receivedAtMs > STALE_MS) return "unknown";
  return alert.level;
}

/** When was this message actually published? A retained message may be old: MQTT v5 tells us its
 *  remaining expiry, so its age = EXPIRY_S - remaining. Unknown age on a retained message = stale. */
export function receivedAtFor(nowMs, retained, remainingExpiryS) {
  if (!retained) return nowMs;
  if (!isNum(remainingExpiryS)) return nowMs - STALE_MS - 1;
  return nowMs - Math.max(0, EXPIRY_S - remainingExpiryS) * 1000;
}

// ---------------- evidence and UI text from i18n.json
/** A number as Python's num() writes it: integers without ".0". */
export const numStr = v => String(Number(v));
const humanSig = s => s.replaceAll("_", " ").replaceAll(":", " ");

function evPart(tb, head, part, lang) {
  if (head === "also") return tr(tb, "hazards", part, lang);
  const group = head === "sensor_health" ? tb?.health_reasons : tb?.evidence_parts?.[head];
  if (!group) return head === "over_limit" ? humanSig(part) : part;     // ids (sensor-1) stay as they are
  if (group[part]) return group[part][lang];
  for (const [key, entry] of Object.entries(group))                    // "band_*" -> band_3
    if (key.endsWith("*") && part.startsWith(key.slice(0, -1))) return entry[lang].replace("{n}", part.slice(key.length - 1));
  return humanSig(part);
}
const howKey = z => (z >= 10 ? "far_above" : z >= 3 ? "above" : z <= -3 ? "below" : "near");

/** One evidence item in operator language (shown as text, never HTML). Never a raw signal name. */
export function explainEvidence(e, lang = "en", tb = null) {
  const ev = tb?.evidence ?? {};
  let entry = ev[e.signal], part = "", head = null;
  if (!entry && e.signal.includes(":")) {
    const i = e.signal.indexOf(":");
    head = e.signal.slice(0, i);
    entry = ev[`${head}:*`];
    part = entry ? evPart(tb, head, e.signal.slice(i + 1), lang) : "";
  }
  if (!entry) return `${humanSig(e.signal)}: ${numStr(e.value)}`;
  const tpl = e.baseline != null && entry[`${lang}_b`] ? entry[`${lang}_b`] : entry[lang];
  const how = head === "feat" ? tb.evidence_parts.how[howKey(e.value)][lang] : "";
  return tpl.replaceAll("{value}", numStr(e.value)).replaceAll("{baseline}", e.baseline != null ? numStr(e.baseline) : "")
            .replaceAll("{part}", part).replaceAll("{how}", how);
}

/** A UI sentence in `lang`, with {name} placeholders filled. English when the table is missing. */
export function ui(tb, key, lang = "en", vars = {}) {
  let text = tb?.ui?.[key]?.[lang] ?? tb?.ui?.[key]?.en ?? key.replaceAll("_", " ");
  for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
  return text;
}

// ---------------- shared live state (2D map and 3D factory)
export function newLiveState() {
  return { alerts: {}, risks: {}, status: {}, health: {}, connected: false };
}

/** Set of "zone/asset/sensor" for every sensor in the plant layout (a verdict for any other sensor is stale). */
export function sensorIndex(plant) {
  return new Set((plant?.zones ?? []).flatMap(z => (z.assets ?? []).flatMap(a => (a.sensors ?? []).map(s => `${z.id}/${a.id}/${s.id}`))));
}

/** zone id -> Set of asset and camera ids (and "zone", the reserved zone-wide asset), from the plant layout. */
export function plantIndex(plant) {
  return Object.fromEntries((plant?.zones ?? []).map(z => [z.id,
    new Set(["zone", ...(z.assets ?? []).map(a => a.id), ...(z.cameras ?? []).map(c => c.id)])]));
}

/** Fold one MQTT message into the state. Returns what changed (or null if ignored).
 *  `now` is when it was received (performance.now(): monotonic); retained messages are dated by their
 *  remaining expiry. The topic must name the same zone/asset/guard/source as the payload, and with
 *  `zones` (plantIndex) only this plant's zones and assets are accepted. */
export function applyMessage(state, topic, text, { now, retained = false, expiryS, zones = null, sensors = null } = {}) {
  if (!text) return null;                                  // cleared retained message
  const at = receivedAtFor(now, retained, expiryS);
  const t = topic.split("/");
  if (t[0] === "alert" && t.length === 2) {
    const a = parseAlert(text);
    if (!a || a.zone !== t[1] || (zones && !zones[a.zone])) return null;
    const prev = state.alerts[a.zone]?.alert;
    state.alerts[a.zone] = { alert: a, receivedAt: at };
    return { kind: "alert", changed: !prev || prev.level !== a.level || prev.alert_id !== a.alert_id, alert: a, prev };
  }
  if (t[0] === "risk" && t.length === 4) {
    const r = parseRisk(text);
    if (!r || r.guard !== t[1] || r.zone !== t[2] || r.asset !== t[3] || (zones && !zones[r.zone]?.has(r.asset))) return null;
    state.risks[`${r.zone}/${r.asset}`] = { risk: r, receivedAt: at };
    return { kind: "risk", risk: r };
  }
  if (t[0] === "health" && t.length === 4) {             // is the SENSOR trustworthy (maintenance, never an alarm)
    let h = null;
    try { h = JSON.parse(text); } catch { return null; }
    const key = t.slice(1).join("/");
    if (!h || `${h.zone}/${h.asset}/${h.sensor}` !== key || (sensors && !sensors.has(key))) return null;
    const reasons = (Array.isArray(h.reasons) ? h.reasons : []).filter(r => r !== "residual_alone");   // not usable (v1)
    state.health ??= {};
    // kept only until its MQTT expiry: trust refreshes a verdict that still holds; none = stale (as for alerts)
    if ((h.status === "suspect" || h.status === "failed") && reasons.length && isNum(expiryS))
      state.health[key] = { health: { ...h, reasons }, until: now + expiryS * 1000 };
    else delete state.health[key];
    return { kind: "health" };
  }
  if (t[0] === "status" && t.length === 2) {
    const s = parseStatus(text);
    if (!s || s.source !== t[1]) return null;
    state.status[s.source] = s.state;
    return { kind: "status", status: s };
  }
  return null;
}

/** "Sensors needing attention": unexpired verdicts, failed first; each with its wording in `lang`. */
export function attentionList(state, now, lang = "en", tb = null) {
  return Object.entries(state.health ?? {}).filter(([, v]) => now < v.until)
    .map(([key, { health: h }]) => ({ key, zone: h.zone, asset: h.asset, sensor: h.sensor, status: h.status,
                                      label: tr(tb, "health", h.status, lang),
                                      why: h.reasons.map(r => tr(tb, "health_reasons", r, lang)).join("; ") }))
    .sort((a, b) => (a.status === "failed" ? 0 : 1) - (b.status === "failed" ? 0 : 1) || a.key.localeCompare(b.key));
}

// ---------------- what the panels say (shared by the 2D map and the 3D factory)
const ACTIVE = ["advisory", "warning", "critical"];
export const isActive = level => ACTIVE.includes(level);

/** The zone's sentence. Stale or offline never shows an old message as if it were current. */
export function zoneNote(entry, level, { now, fusionOnline, connected, lang = "en", tb = null, zoneName, assetName, camera = false }) {
  if (level === "unknown") {
    if (!connected) return ui(tb, "broker_lost_zone", lang);
    if (!fusionOnline) return ui(tb, "fusion_offline_zone", lang);
    if (!entry) return ui(tb, "no_report_yet", lang);
    if (now - entry.receivedAt > STALE_MS)
      return ui(tb, "no_recent_update", lang, { s: Math.max(0, Math.round((now - entry.receivedAt) / 1000)) });
    if (!entry.alert.no_data_from.length) return ui(tb, "no_report_yet", lang);
  }
  if (!entry) return ui(tb, "no_report_yet", lang);
  return lang === "en" ? entry.alert.message : describeAlert(entry.alert, lang, tb, zoneName, assetName, camera);
}

/** A Guard's view of one machine: rows to show, and whether it is past its own ttl_s (then it is NOT current). */
export function riskView(entry, now, lang = "en", tb = null) {
  const r = entry.risk, ageS = Math.max(0, Math.round((now - entry.receivedAt) / 1000));
  const expired = now - entry.receivedAt > r.ttl_s * 1000;
  const rows = [[ui(tb, "guard", lang), r.guard], [ui(tb, "hazard", lang), tr(tb, "hazards", r.hazard, lang)]];
  if (!expired) {
    rows.push([ui(tb, "score", lang), r.score.toFixed(2)], [ui(tb, "confidence", lang), r.confidence.toFixed(1)]);
    const m = r.minutes_to_critical;   // MachineGuard forecasts up to 48 h ahead: hours read better than 2880 min
    if (m != null) rows.push([ui(tb, "limit_in", lang), m >= 120 ? ui(tb, "about_h", lang, { h: Math.round(m / 60) }) : ui(tb, "about_min", lang, { m })]);
  }
  rows.push([ui(tb, "updated", lang), ageS < 2 ? ui(tb, "just_now", lang) : ui(tb, "seconds_ago", lang, { s: ageS })]);
  return { expired, ageS, rows, note: expired ? ui(tb, "expired", lang, { s: ageS, ttl: r.ttl_s }) : null,
           why: expired ? [] : r.evidence.slice(0, 5).map(e => explainEvidence(e, lang, tb)) };
}

/** Why an active alarm stands: evidence, the Guard views behind it, the escalation, who went silent, what is
 *  shelved, who acknowledged. `name(zone, asset)` turns ids into names; `time(ms)` formats a wall-clock time. */
export function alertDetails(alert, lang = "en", tb = null, name = (z, a) => a, time = ms => new Date(ms).toLocaleTimeString()) {
  const active = isActive(alert.level);
  const contributors = active ? alert.contributing.map(c => ui(tb, c.zone ? "contributor_elsewhere" : "contributor", lang, {
    asset: name(c.zone ?? alert.zone, c.asset), zone: c.zone ?? "", guard: c.guard,
    hazard: tr(tb, "hazards", c.hazard, lang), score: c.score.toFixed(2) })) : [];
  return {
    why: active ? alert.evidence.slice(0, 5).map(e => explainEvidence(e, lang, tb)) : [],
    contributors,
    escalation: alert.escalation ? ui(tb, "escalated", lang, { rule: lang === "en" ? alert.escalation.because
      : [alert.escalation.rule, ...(alert.escalation.also ?? [])].map(r => tr(tb, "rules", r, lang)).join("; ") }) : null,
    silent: alert.no_data_from.map(s => `${name(alert.zone, s.asset)} (${s.guard})`),
    shelved: alert.shelved.map(s => ui(tb, "shelved_line", lang, { asset: name(alert.zone, s.asset), hazard: tr(tb, "hazards", s.hazard, lang),
                                                                 by: s.by, until: time(s.until_ts), reason: s.reason })),
    ack: !active ? null : alert.acknowledged ? ui(tb, "acked_by", lang, { by: alert.acknowledged.by, time: time(alert.acknowledged.ts) })
                                             : ui(tb, "not_acked", lang),
  };
}

// ---------------- 3D factory
/** How a zone looks in 3D. ISA-101: no colour, no glow when normal; colour = abnormal only.
 *  Critical pulses at ~1 Hz to draw the eye; no data is hatched (never grey, grey means normal). */
export function alarmVisual(level, tMs) {
  const s = levelStyle(level);
  const base = { normal: 0, advisory: 0.35, warning: 0.6, critical: 0.85, unknown: 0 }[level] ?? 0;
  const pulse = level === "critical" ? 0.5 + 0.5 * Math.sin((tMs / 1000) * 2 * Math.PI) : 1;
  return { color: s.fill, glow: level === "critical" ? base * (0.45 + 0.55 * pulse) : base,
           hatched: level === "unknown", label: s.label };
}

/** Camera image (u right, v down, both 0..1) -> floor point inside the rectangle the camera watches.
 *  ponytail: linear, no lens/perspective model; a calibrated homography per camera when real cameras exist. */
export function imageToFloor(u, v, rect) {
  return { x: rect.x + u * rect.w, z: rect.z + v * rect.d };
}

export function plantBounds(zones) {
  const x0 = Math.min(...zones.map(z => z.x)), z0 = Math.min(...zones.map(z => z.y));
  const x1 = Math.max(...zones.map(z => z.x + z.w)), z1 = Math.max(...zones.map(z => z.y + z.h));
  return { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0 };
}

/** Axis-aligned zone rectangles -> wall segments in plant metres (x, z = plant x, y).
 *  An edge covered by two zones is an interior partition (with both zone ids); covered once, outer wall. */
export function wallSegments(zones) {
  const out = [];
  for (const horizontal of [true, false]) {
    const lines = new Map();                                  // coord -> [{a, b, id}]
    for (const z of zones) {
      const edges = horizontal ? [[z.y, z.x, z.x + z.w], [z.y + z.h, z.x, z.x + z.w]]
                               : [[z.x, z.y, z.y + z.h], [z.x + z.w, z.y, z.y + z.h]];
      for (const [c, a, b] of edges) (lines.get(c) ?? lines.set(c, []).get(c)).push({ a, b, id: z.id });
    }
    for (const [c, edges] of lines) {
      const cuts = [...new Set(edges.flatMap(e => [e.a, e.b]))].sort((p, q) => p - q);
      const runs = [];                                        // merged pieces covered by the same zones
      for (let i = 0; i + 1 < cuts.length; i++) {
        const [a, b] = [cuts[i], cuts[i + 1]];
        const ids = edges.filter(e => e.a <= a && e.b >= b).map(e => e.id).sort();
        const last = runs.at(-1);
        if (!ids.length) continue;
        if (last && last.b === a && last.ids.join("|") === ids.join("|")) last.b = b;
        else runs.push({ a, b, ids });
      }
      for (const r of runs)
        out.push(horizontal ? { x1: r.a, z1: c, x2: r.b, z2: c, interior: r.ids.length > 1, zones: r.ids }
                            : { x1: c, z1: r.a, x2: c, z2: r.b, interior: r.ids.length > 1, zones: r.ids });
    }
  }
  return out;
}

// ---------------- English / Hindi (i18n.json; same sentences as notify.py describe())
const tr = (tb, group, key, lang) => tb?.[group]?.[key]?.[lang] ?? String(key).replaceAll("_", " ");

export function levelText(level, lang, tb) { return tr(tb, "levels", level, lang); }

function actionText(level, hazard, lang, tb) {
  const ha = tb?.hazard_actions?.[hazard ?? ""];
  return ha && (level === "warning" || level === "critical") ? ha[lang] : tr(tb, "actions", level, lang);
}

function staleNote(a, lang, tb) {                 // Alert v3 no_data_from (never parse the message)
  if (!a.no_data_from?.length) return "";
  const who = a.no_data_from.map(s => `${s.asset} (${s.guard})`).join(", ");
  return ` ${tr(tb, "words", "no_data", lang)}: ${who}${lang === "hi" ? "।" : "."}`;
}

function shelvedNote(a, lang, tb) {               // Alert v4 shelved: out of the level, never out of sight
  if (!a.shelved?.length) return "";
  const what = a.shelved.map(s => `${s.asset} (${tr(tb, "hazards", s.hazard, lang)})`).join(", ");
  return ` ${tr(tb, "words", "shelved", lang)}: ${what}${lang === "hi" ? "।" : "."}`;
}

/** One sentence per alert from its structured fields (never a translation of free text).
 *  Must match notify.py describe() exactly. */
export function describeAlert(a, lang, tb, zoneName, assetName, camera = false) {
  const stop = lang === "hi" ? "।" : ".", lvl = tr(tb, "levels", a.level, lang), zone = zoneName ?? a.zone;
  const note = shelvedNote(a, lang, tb) + staleNote(a, lang, tb);
  if (a.level === "normal" || a.level === "unknown" || !a.hazard) {
    const tail = a.level === "normal" ? tr(tb, "actions", "cleared", lang) : a.level === "unknown" ? actionText("unknown", null, lang, tb) : "";
    return `${lvl}: ${zone}${stop} ${tail}${note}`.trim();
  }
  const what = tr(tb, "hazards", a.hazard, lang), asset = assetName ?? a.asset;
  const why = a.escalation ? ` (${[a.escalation.rule, ...(a.escalation.also ?? [])].map(r => tr(tb, "rules", r, lang)).join("; ")})` : "";
  const seen = tr(tb, "words", "seen_by", lang);
  if (lang === "en") {
    const where = camera && asset ? `in ${zone}, ${seen} ${asset}` : asset ? `on ${asset} in ${zone}` : `in ${zone}`;
    return `${lvl}: ${what} ${where}${why}. ${actionText(a.level, a.hazard, lang, tb)}${note}`;
  }
  const where = camera && asset ? `${zone} में (${asset} ${seen})` : asset ? `${zone} में ${asset}` : `${zone} में`;
  return `${lvl}: ${where} — ${what}${why}। ${actionText(a.level, a.hazard, lang, tb)}${note}`;
}

// ---------------- step-5 follow-ups, round 2: sound, machine colour, alert log, marker positions
/** Which tone to sound: an unacknowledged, fresh Warning or Critical (ISA-18.2: advisory stays silent).
 *  `zones` = [{ level (effective, after staleness), alert }]. */
export function soundFor(zones) {
  let out = null;
  for (const { level, alert } of zones) {
    if (!alert || alert.acknowledged || (level !== "warning" && level !== "critical")) continue;
    if (level === "critical") return "critical";
    out = "warning";
  }
  return out;
}

/** A machine's or camera's colour, from fusion's verdict only: the alarm's lead asset (and, for an escalation
 *  rule, every same-zone asset behind it) takes the zone's level. A silent source, an expired view, or one that
 *  has never reported to this page is hatched: no data is never shown as normal. */
export function assetLevel(id, zoneLevel, alert, riskEntry, now) {
  if (zoneLevel === "unknown") return "unknown";
  if (alert?.no_data_from?.some(s => s.asset === id)) return "unknown";
  if (riskEntry && now - riskEntry.receivedAt > riskEntry.risk.ttl_s * 1000) return "unknown";
  const culprit = alert && isActive(zoneLevel)
    && (alert.asset === id || (alert.escalation && alert.contributing.some(c => c.asset === id && !c.zone)));
  if (culprit) return zoneLevel;
  return riskEntry ? "normal" : "unknown";
}

/** Add an alert to the log (newest first) if it is news: a new alarm, a level change, or an acknowledgement.
 *  A zone's first entry is news only if it is an alarm (start-up "normal" or "not watched yet" is not).
 *  The retained copy of something already listed (from the incident log) is not news. Returns true if added. */
export function feedAdd(feed, a, max = 50) {
  const last = feed.find(e => e.alert.zone === a.zone && e.kind === "alert");
  const what = x => [x.alert_id, x.level, x.asset, x.hazard, x.escalation?.rule ?? ""].join("|");   // what an operator acts on
  let added = false;
  if (last ? what(last.alert) !== what(a) : isActive(a.level)) {
    feed.unshift({ kind: "alert", at: a.ts, alert: a });
    added = true;
  }
  const ack = a.acknowledged;
  if (ack && isActive(a.level) && !feed.some(e => e.kind === "ack" && e.alert.zone === a.zone && e.alert.alert_id === a.alert_id
                                                && e.by === ack.by && e.at === ack.ts)) {
    feed.unshift({ kind: "ack", at: a.acknowledged.ts, by: a.acknowledged.by, alert: a });
    added = true;
  }
  feed.length = Math.min(feed.length, max);
  return added;
}

// ---------------- camera view (VisionGuard's labelled pictures, operators only)
export const SNAPSHOT_STALE_MS = 5000;   // VisionGuard sends one about every second

/** What the camera view shows. Pictures are not retained, so each is dated by when it ARRIVED (monotonic). */
export function cameraView({ cam, signedIn, shot, now, lang = "en", tb = null }) {
  if (!cam?.snapshot) return { image: false, stale: false, text: ui(tb, "camera_off", lang) };
  if (!signedIn) return { image: false, stale: false, text: ui(tb, "camera_sign_in", lang) };
  if (!shot) return { image: false, stale: false, text: ui(tb, "camera_waiting", lang) };
  const ms = Math.max(0, now - shot.receivedAt), s = Math.round(ms / 1000);
  return ms > SNAPSHOT_STALE_MS ? { image: true, stale: true, text: ui(tb, "camera_stale", lang, { s }) }
                                : { image: true, stale: false, text: ui(tb, "camera_age", lang, { s }) };
}

/** The camera's current (unexpired) view says a fall is latched: the operator may clear it after checking. */
export function fallLatched(riskEntry, now) {
  return !!riskEntry && now - riskEntry.receivedAt <= riskEntry.risk.ttl_s * 1000
    && riskEntry.risk.evidence.some(e => e.signal === "fall_latched");
}

/** Marker centres (px) for a fitted zone: surveyed x/y (plant metres) when given, else spread evenly. */
export function placeMarkers(z) {
  const items = [...(z.assets ?? []).map(a => ({ ...a, kind: "asset" })), ...(z.cameras ?? []).map(c => ({ ...c, kind: "camera" }))];
  const s = z.pw / z.w, slot = z.pw / (items.length + 1);
  return items.map((it, i) => it.x != null && it.y != null
    ? { id: it.id, kind: it.kind, name: it.name, cx: z.px + (it.x - z.x) * s, cy: z.py + (it.y - z.y) * s }
    : { id: it.id, kind: it.kind, name: it.name, cx: z.px + (i + 1) * slot, cy: z.py + z.ph * 0.55 });
}
