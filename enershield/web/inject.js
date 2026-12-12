// One Inject button per zone (SOC and 3D twin): re-plays that zone's demo fault, the one the plant tour plays there
// (/inject.json), on the SIMULATOR. The Guards and fusion then raise a genuine alert in real time. Simulated sensors only:
// a demo, never plant data.
const NICE = { inner_race_014: "Bearing fault", "load:hot_joint": "Hot cable joint", "air:solvent_leak": "Solvent leak",
               "boiler:feedwater_loss": "Feedwater loss" };
export const faultText = f => NICE[f.label] ?? f.label.replace(/^\w+:/, "").replaceAll("_", " ");

export const loadFaults = () => fetch("inject.json").then(r => (r.ok ? r.json() : {})).catch(() => ({}));

/** Send the zone's fault (or clear it). Returns null when the simulator took it, else a reason to show. */
export async function inject(conn, f, clear = false) {
  if (!conn?.connected) return "Not connected to the broker.";
  if (!conn.user) return "Sign in as an operator to inject faults.";
  const cmd = { v: 1, ts: Date.now(), zone: f.zone, asset: f.asset, sensor: f.sensor, params: f.params ?? {},
                ...(clear ? { action: "clear" } : { action: "machine_fault", label: f.label, duration_s: 120 }) };
  const r = await conn.publishConfirmed(`sim/cmd/${f.zone}/${f.asset}/${f.sensor}`, JSON.stringify(cmd));
  return r === "ok" ? null : r === "nobody" ? "The simulator isn't running." : `Not sent: ${r}`;
}

let timer = 0;
export function toast(text, bad = false) {
  let t = document.getElementById("toast");
  if (!t) { t = document.createElement("p"); t.id = "toast"; t.className = "toast"; t.setAttribute("role", "status"); document.body.append(t); }
  t.textContent = text;
  t.classList.toggle("bad", bad);
  t.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { t.hidden = true; }, 5000);
}

/** Inject and say what happens next. */
export async function injectAndTell(conn, f, zoneName, assetName, clear = false) {
  const err = await inject(conn, f, clear);
  if (err) toast(err, true);
  else toast(clear ? `${zoneName}: simulated fault cleared.`
                   : `${faultText(f)} injected on ${assetName} (${zoneName}). Watch the Guards and fusion raise the alarm; it clears itself in 2 minutes.`);
  return !err;
}
