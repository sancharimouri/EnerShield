// Recorded-style demo for showing the twin without the running stack. Clearly labelled in the UI as a
// replay: it is NOT plant data. Messages have the same shape the Guards and fusion publish, so they go
// through the same applyMessage() path as live MQTT.
export const DEMO_LENGTH_S = 44;

const ZONES = { "boiler-house": 5, "solvent-store": 5, "assembly-line": 3, "electrical-panel-room": 4 };
const SCRIPT = [   // [from s, zone, level, likelihood, guard, asset, hazard, score, message, evidence, rule, second view]
  [6, "assembly-line", "advisory", 2, "machineguard", "motor-1", "bearing_fault", 0.42,
   "Bearing wear starting on the conveyor motor.", [["env_bpfi", 18.2, 1.6], ["feat:kurtosis", 4.1]]],
  [11, "assembly-line", "warning", 4, "machineguard", "motor-1", "bearing_fault", 0.81,
   "Inner-race bearing fault on the conveyor motor. Plan a stop.", [["env_bpfi", 512.7, 1.6], ["feat:kurtosis", 237.3]]],
  [17, "electrical-panel-room", "critical", 5, "electroguard", "panel-2", "arc_fault", 0.97,
   "Arc fault in the main panel. Isolate the feeder.", [["shoulder_fraction", 0.16, 0.08], ["hf_ratio", 0.021, 0.005]]],
  [26, "assembly-line", "critical", 4, "machineguard", "motor-1", "bearing_fault", 0.81,
   "Bearing fault on motor-1 at warning level while cam-1 sees a person in the danger zone. Stop motor-1 or clear the area.",
   [["env_bpfi", 512.7, 1.6], ["feat:kurtosis", 237.3]], "person_at_failing_machine",
   ["visionguard", "cam-1", "zone_intrusion", 0.9, [["persons", 3], ["in_danger_zone", 1]]]],
  [31, "electrical-panel-room", "normal"],
  [37, "assembly-line", "normal"],
];

/** Messages to publish at demo time t (seconds): the state of every zone at t, as fusion would send it. */
export function demoMessages(t) {
  const now = Date.now(), tt = ((t % DEMO_LENGTH_S) + DEMO_LENGTH_S) % DEMO_LENGTH_S;
  const out = [["status/fusion", { source: "fusion", state: "online", ts: now }]];
  for (const g of ["machineguard", "electroguard", "visionguard"]) out.push([`status/${g}`, { source: g, state: "online", ts: now }]);
  for (const [zone, severity] of Object.entries(ZONES)) {
    const step = SCRIPT.filter(s => s[1] === zone && s[0] <= tt).at(-1);
    const [from, , level = "normal", L = 1, guard, asset, hazard, score, message, ev = [], rule, second] = step ?? [];
    const hazardous = level !== "normal";
    const toEv = list => list.map(([signal, value, baseline]) => ({ signal, value, ...(baseline != null ? { baseline } : {}) }));
    const evidence = toEv(ev);
    const views = hazardous ? [[guard, asset, hazard, score, evidence], ...(second ? [[...second.slice(0, 4), toEv(second[4])]] : [])] : [];
    out.push([`alert/${zone}`, {
      v: 6, ts: now, alert_id: `${zone}-demo-${from ?? 0}`, zone, level, risk: L * severity, likelihood: L, severity,
      state: "updated", hazard: hazardous ? hazard : null, asset: hazardous ? asset : null,
      contributing: views.map(([g, a, h, s]) => ({ guard: g, asset: a, hazard: h, score: s, confidence: 0.9, ts: now })),
      evidence: hazardous ? evidence : [],
      message: hazardous ? `${level.toUpperCase()}: ${message}` : "Normal: all monitored equipment within healthy limits.",
      ...(rule ? { escalation: { rule, because: message } } : {}),
    }]);
    for (const [g, a, h, s, e] of views)
      out.push([`risk/${g}/${zone}/${a}`, { v: 1, ts: now, guard: g, zone, asset: a, hazard: h, score: s, confidence: 0.9,
                                             ttl_s: 10, evidence: e, model: "demo-replay" }]);
  }
  return out;
}
