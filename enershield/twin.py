"""Twin server: the plant's web pages, live data and operator commands, on http://127.0.0.1:8080.
- Pages from enershield/web/ (SOC, 3D twin, layout editor, commissioning walk, Guard renders).
- /plant.json: the layout without camera sources (they can carry passwords). /i18n.json: English/Hindi wording.
  /sim.json, /inject.json: what the simulator accepts; /incidents.json: the alert log; /history.json: 10 minutes of
  scores; /video: the video guide's permanent address (web/video.json).
- /events: live data as server-sent events: every alert, sensor verdict, Risk and service status, the current
  state first. The browser never talks to the broker, so it can't publish anything there. Each message is translated
  into the format the pages check (millisecond timestamps, evidence as a list).
- Operators sign in (HTTP Basic, accounts in operators.json, hashed) to act:
    POST /cmd/ack {zone, alert_id} · /cmd/shelve {zone, asset, hazard, reason, minutes[, action]} ·
    /cmd/retire {zone, guard, asset, sensor, reason} · /cmd/clear-latch {camera, reason} · /cmd/sim {...sim/cmd}
  answered with fusion's or VisionGuard's verdict. GET /snapshot/{zone}/{camera}.jpg: a camera's latest picture.
- Layout editor and walk: POST /layout/check (anyone) and /layout/save (operators; NEW files in layouts/, 0600).
- --open-demo ACCOUNT (hackathon only): every visitor acts as that operator; it can't save layouts or take sensors
  out of service (run fusion with --demo-account ACCOUNT).
    python -m enershield.twin [--port 8080] [--open-demo op-demo]
    python -m enershield.twin add-operator NAME        (asks for the password)
ponytail: plain HTTP: Basic auth is only safe on localhost; put it behind HTTPS before it leaves this machine.
"""
import base64
import getpass
import hashlib
import hmac
from html import escape
import json
import os
import queue
import re
import secrets
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from enershield.messages import client, plant

HERE = Path(__file__).parent
WEB, LAYOUT = HERE / "web", HERE / "plant.json"
OPERATORS, LAYOUTS = Path("operators.json"), Path("layouts")
MAX_BODY = 20 * 2 ** 20                          # a layout plus its floor-plan image
ID = re.compile(r"[a-z0-9][a-z0-9-]{0,59}")
TYPES = {"vibration", "current", "current_waveform", "voltage", "voltage_waveform", "temperature", "pressure", "level",
         "flow", "gas_raw", "co", "h2s", "oxygen", "flammable", "pm25", "humidity", "sound", "residual_current",
         "run_state"}
MODELS = {"adxl345": {"vibration"}, "mpu6050": {"vibration"}, "sct013": {"current", "current_waveform"},
          "zmpt101b": {"voltage", "voltage_waveform"}, "ds18b20": {"temperature"}, "mlx90614": {"temperature"},
          "mq2": {"gas_raw"}, "ec-co": {"co"}, "ec-h2s": {"h2s"}, "ec-o2": {"oxygen"}, "inmp441": {"sound"},
          "loop-4-20": {"pressure", "level", "flow", "temperature", "flammable"}}
WAVES = ("voltage_waveform", "current_waveform")


# ---------------------------------------------------------------- layout check (the editor and the walk)
def layout_errors(p):
    """Why a layout can't run, one readable line each; [] = it can."""
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) != float("inf")  # noqa: E731
    if not isinstance(p, dict) or not str(p.get("name", "")).strip():
        return ["the plant needs a name"]
    zones = p.get("zones")
    if not isinstance(zones, list) or not zones:
        return ["the plant needs at least one zone"]
    try:
        errors, ids = [], {"zone": [], "asset": [], "camera": []}
        byid = {z.get("id"): z for z in zones}
        for z in zones:
            ids["zone"].append(z["id"])
            if not ID.fullmatch(str(z["id"])):
                errors.append(f"zone id {z['id']!r}: lowercase letters, digits and '-'")
            if z.get("severity") not in (1, 2, 3, 4, 5):
                errors.append(f"zone {z['id']!r}: severity 1-5")
            if not all(num(z.get(k)) for k in "xywh") or z["w"] <= 0 or z["h"] <= 0:
                errors.append(f"zone {z['id']!r}: x, y and a positive w, h are needed")
                continue
            for n in z.get("adjacent", []):
                if n == z["id"]:
                    errors.append(f"zone {z['id']!r} lists itself as adjacent")
                elif n not in byid:
                    errors.append(f"zone {z['id']!r} adjacent to unknown zone {n!r}")
                elif z["id"] not in byid[n].get("adjacent", []):
                    errors.append(f"adjacency {z['id']!r} -> {n!r} is one-sided")
            assets, cams = z.get("assets", []), z.get("cameras", [])
            runs = [s["id"] for a in assets for s in a.get("sensors", []) if s.get("type") == "run_state"]
            errors += [f"zone {z['id']!r}: run_state id {i!r} used twice (cameras arm by id)" for i in dupes(runs)]
            for o in assets + cams:
                if ("x" in o) != ("y" in o):
                    errors.append(f"{o['id']!r}: a floor position needs both x and y")
                elif "x" in o and not (z["x"] <= o["x"] <= z["x"] + z["w"] and z["y"] <= o["y"] <= z["y"] + z["h"]):
                    errors.append(f"{o['id']!r}: position ({o['x']}, {o['y']}) is outside zone {z['id']!r}")
            for c in cams:
                ids["camera"].append(c["id"])
                if not str(c.get("source", "")).strip():
                    errors.append(f"camera {c['id']!r} needs a source (a video file or stream URL)")
                if not (num(c.get("fps", 2)) and 0 < c.get("fps", 2) <= 30):
                    errors.append(f"camera {c['id']!r}: fps 0-30")
                if c.get("armed_by") and c["armed_by"] not in runs:
                    errors.append(f"camera {c['id']!r}: armed_by {c['armed_by']!r} is not a run_state sensor in zone {z['id']!r}")
                errors += [f"camera {c['id']!r}: also_watches {i!r} is not an asset in zone {z['id']!r}"
                           for i in c.get("also_watches", []) if i not in {a["id"] for a in assets}]
                if c.get("also_watches") and not c.get("armed_by"):
                    errors.append(f"camera {c['id']!r}: also_watches needs armed_by")
                errors += [f"camera {c['id']!r}: ppe is helmet and/or safety-vest" for x in c.get("ppe", [])
                           if x not in ("helmet", "safety-vest")][:1]
                errors += [f"camera {c['id']!r}: a danger zone needs >= 3 points inside [0, 1]"
                           for poly in c.get("danger_zones", [])
                           if len(poly) < 3 or not all(num(x) and num(y) and 0 <= x <= 1 and 0 <= y <= 1 for x, y in poly)]
            for a in assets:
                ids["asset"].append(a["id"])
                ss = a.get("sensors", [])
                errors += [f"duplicate sensor id {i!r} on asset {a['id']!r}" for i in dupes(s["id"] for s in ss)]
                errors += [f"unknown sensor type {s.get('type')!r} on {a['id']}/{s['id']}" for s in ss if s.get("type") not in TYPES]
                errors += [f"{a['id']}/{s['id']}: unknown sensor model {s['model']!r}" for s in ss
                           if s.get("model") and s["model"] not in MODELS]
                errors += [f"{a['id']}/{s['id']}: a {s['model']} is not a {s.get('type')} sensor" for s in ss
                           if s.get("model") in MODELS and s.get("type") not in MODELS[s["model"]]]
                errors += [f"{a['id']}/{s['id']}: role is measured or controlled" for s in ss
                           if s.get("role") not in (None, "measured", "controlled")]
                errors += phase_errors(a)
                if a.get("bearing") and not num(a.get("rpm")):
                    errors.append(f"asset {a['id']!r}: 'bearing' needs 'rpm'")
                b = a.get("boiler")
                if b and not (all(num(b.get(k)) and b[k] > 0 for k in ("working_bar", "safety_valve_bar", "normal_pct", "low_low_pct"))
                              and b["working_bar"] < b["safety_valve_bar"] and b["low_low_pct"] < b["normal_pct"] < 100):
                    errors.append(f"asset {a['id']!r}: boiler needs working < safety-valve pressure and low-low < normal level")
        errors += [f"duplicate {k} id {i!r}" for k, v in ids.items() for i in dupes(v)]
        everything = set(ids["asset"])
        errors += [f"asset {a['id']!r}: supply {a['supply']!r} is not another asset" for z in zones for a in z.get("assets", [])
                   if a.get("supply") and (a["supply"] == a["id"] or a["supply"] not in everything)]
        return errors
    except (KeyError, TypeError, AttributeError, ValueError) as e:
        return [f"malformed layout: {e.__class__.__name__} {e}"]


def phase_errors(a):
    """Single phase: one voltage and one current waveform. 3-phase: every waveform marked, one per conductor."""
    ss = a.get("sensors", [])
    w = [s for s in ss if s.get("type") in WAVES]
    if not any(s.get("phase") for s in ss):
        return [f"asset {a['id']!r}: more than one {t} without a phase" for t in WAVES if sum(s["type"] == t for s in w) > 1]
    e = [f"{a['id']}/{s['id']}: phase only applies to voltage/current waveforms" for s in ss if s.get("phase") and s.get("type") not in WAVES]
    e += [f"{a['id']}/{s['id']}: a 3-phase asset needs a phase on every waveform" for s in w if not s.get("phase")]
    e += [f"{a['id']}/{s['id']}: phase is L1, L2, L3 or N (voltage: not N)" for s in w if s.get("phase") and
          (s["phase"] not in ("L1", "L2", "L3", "N") or s["type"] == "voltage_waveform" and s["phase"] == "N")]
    e += [f"asset {a['id']!r}: two {t} sensors on {ph}" for t in WAVES for ph in ("L1", "L2", "L3", "N")
          if sum(s["type"] == t and s.get("phase") == ph for s in w) > 1]
    return e


def dupes(ids):
    seen, out = set(), []
    for i in ids:
        (out.append(i) if i in seen else seen.add(i))
    return out


def public(layout):
    """What a browser may see: no camera sources; `plant` = the name (the editor's and walk's word for it)."""
    out = json.loads(json.dumps(layout))
    for z in out["zones"]:
        for c in z.get("cameras", []):
            c.pop("source", None)
    return out | {"plant": out.get("name", "")}


def from_browser(layout, live):
    """Back from the editor: `plant` -> `name`, and hidden camera sources restored from the live layout by id."""
    layout = dict(layout)
    if "plant" in layout:
        layout["name"] = layout.pop("plant")
    layout.pop("v", None)
    src = {c["id"]: c["source"] for z in live["zones"] for c in z.get("cameras", []) if "source" in c}
    for z in layout.get("zones", []) if isinstance(layout.get("zones"), list) else []:
        for c in z.get("cameras", []):
            if not c.get("source") and c.get("id") in src:
                c["source"] = src[c["id"]]
    return layout


# ---------------------------------------------------------------- operators
def hash_pw(pw, salt=None, n=200_000):
    salt = salt or secrets.token_hex(16)
    return f"pbkdf2${n}${salt}${hashlib.pbkdf2_hmac('sha256', pw.encode(), bytes.fromhex(salt), n).hex()}"


def login(header):
    """The operator account of a Basic auth header, or None."""
    try:
        user, _, pw = base64.b64decode(header[6:], validate=True).decode().partition(":")
        stored = json.loads(OPERATORS.read_text())[user]          # read fresh: a new password counts at once
        _, n, salt, _ = stored.split("$")
        return user if pw and hmac.compare_digest(hash_pw(pw, salt, int(n)), stored) else None
    except (TypeError, ValueError, KeyError, OSError, AttributeError):
        return None


# ---------------------------------------------------------------- live data, in the pages' message format
# The server translates each message into the format the pages check field by field (logic.js parseAlert/parseRisk). Times there are milliseconds.
def ms(t):
    return None if t is None else int(round(t * 1000))


def numbers(ev):
    return [{"signal": k, "value": float(v)} for k, v in (ev or {}).items()
            if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) != float("inf")]


def page_risk(views):
    """One machine's view for the pages: its strongest sensor's Risk, the others >= 0.5 riding as also:<hazard>."""
    lead = max(views, key=lambda r: (r["score"] >= 0.5, r["score"] * r["confidence"], r["score"]))
    also = {r["hazard"]: r["score"] for r in views if r["score"] >= 0.5 and r["hazard"] != lead["hazard"]}
    return {"v": 1, "ts": ms(lead["ts"]), "guard": lead["guard"], "zone": lead["zone"], "asset": lead["asset"],
            "hazard": lead["hazard"], "score": lead["score"], "confidence": lead["confidence"],
            "ttl_s": max(1, int(lead["ttl_s"])), "minutes_to_critical": lead.get("minutes_to_critical"),
            "evidence": numbers(lead["evidence"]) + [{"signal": f"also:{h}", "value": v} for h, v in also.items()],
            "model": lead["guard"]}


def page_alert(a, severity, evidence):
    lik = a["risk"] // severity if a["level"] != "unknown" and a["risk"] >= severity else None
    contrib = {}
    for c in a.get("causes", []):
        k = (c["guard"], c["asset"], c["hazard"])
        if k not in contrib or c["score"] > contrib[k]["score"]:
            contrib[k] = {"guard": c["guard"], "asset": c["asset"], "hazard": c["hazard"], "score": c["score"],
                          "confidence": c["confidence"], "ts": ms(a["ts"]), "zone": a["zone"]}
    silent = list(dict.fromkeys(tuple(s.split("/")[:2]) for s in a.get("no_data_from", [])))
    return {"v": 6, "ts": ms(a["ts"]), "alert_id": a["alert_id"] or f"{a['zone']}-0", "zone": a["zone"], "level": a["level"],
            "risk": int(a["risk"]), "likelihood": lik, "severity": severity, "state": a["state"], "hazard": a.get("hazard"),
            "asset": a.get("asset"), "contributing": list(contrib.values()), "evidence": evidence, "message": a["message"],
            "escalation": a.get("escalation"), "no_data_from": [{"guard": g, "asset": x} for g, x in silent],
            "shelved": [{"asset": x["asset"], "hazard": x["hazard"], "level": x["level"], "until_ts": ms(x["until"]),
                         "by": x["by"], "reason": x["reason"]} for x in a.get("shelved", [])],
            "acknowledged": a["acknowledged"] | {"ts": ms(a["acknowledged"]["ts"])} if a.get("acknowledged") else None}


class Live:
    """One MQTT connection. Every browser gets the current state, then each message as it comes. While fusion is
    online, each zone's alert is re-sent every 5 s (fusion publishes only on change; the pages call an alert
    older than 15 s stale)."""
    HIST_S = 600

    def __init__(self):
        lay = plant()
        self.severity = {z["id"]: z["severity"] for z in lay["zones"]}
        self.alerts, self.health, self.status, self.risks, self.snaps, self.sent = {}, {}, {}, {}, {}, {}
        self.subs, self.lock = set(), threading.Lock()
        self.results, self.cond = {}, threading.Condition()
        self.series, self.latest, self.plant_hist, self.arrivals = {}, {}, [], []
        self.events_total, self.started = 0, time.time() * 1000
        self.mqtt = client(f"twin-{os.getpid()}")
        self.mqtt.on_message = self.on_message
        for t in ("alert/#", "health/#", "status/#", "risk/#", "snapshot/#", "cmd/fusion/result/+", "cmd/visionguard/result/+"):
            self.mqtt.subscribe(t, qos=1)
        threading.Thread(target=self.beat, daemon=True).start()

    def push(self, event):
        for q in list(self.subs):
            try:
                q.put_nowait(event)
            except queue.Full:                                    # a stuck browser loses messages, never the server
                pass

    def on_message(self, c, u, m):
        t, now = m.topic, time.time()
        if t.startswith("snapshot/"):
            self.snaps[t[9:]] = m.payload
            return
        if "/result/" in t:
            with self.cond:
                self.results[t] = json.loads(m.payload)
                self.cond.notify_all()
            return
        text = m.payload.decode()
        with self.lock:
            try:
                if t.startswith("status/"):
                    if text:
                        self.status[t] = {"v": 1, "ts": ms(now), "source": t[7:], "state": text}
                        self.push({"topic": t, "msg": self.status[t], "retained": bool(m.retain)})
                elif t.startswith("health/"):
                    expiry = getattr(m.properties, "MessageExpiryInterval", None)
                    if not text or not expiry:
                        self.health.pop(t, None)                  # cleared, or a leftover without expiry: stale
                        return
                    h = json.loads(text)
                    h = h | {"v": 1, "ts": ms(h["ts"]), "since": ms(h.get("since")), "source": "trust"}
                    self.health[t] = (h, now + expiry)
                    self.push({"topic": t, "msg": h, "expiry": expiry})
                elif t.startswith("alert/") and text:
                    a = json.loads(text)
                    lead = self.risks.get(next(((c["guard"], a["zone"], a["asset"]) for c in a.get("causes", [])
                                                if c["asset"] == a.get("asset")), None), {})
                    ev = next((numbers(r["evidence"]) for r, _ in lead.values() if r["hazard"] == a.get("hazard")), [])
                    self.alerts[t] = page_alert(a, self.severity.get(a["zone"], 3), ev)
                    self.push({"topic": t, "msg": self.alerts[t]})
                elif t.startswith("risk/") and text:
                    r = json.loads(text)
                    views = self.risks.setdefault((r["guard"], r["zone"], r["asset"]), {})
                    views[r["sensor"]] = (r, now)
                    fresh = [v for v, at in views.values() if now - at <= v["ttl_s"]]
                    page, topic = page_risk(fresh), f"risk/{r['guard']}/{r['zone']}/{r['asset']}"
                    self.record(page, now)
                    if now - self.sent.get(topic, 0) >= 1:          # one update per machine per second is plenty
                        self.sent[topic] = now
                        self.push({"topic": topic, "msg": page})
            except (ValueError, KeyError, TypeError) as e:
                print(f"ignored a bad message on {t}: {e}", flush=True)

    def record(self, r, now):
        """The last 10 minutes of every machine's score, so pages open with full charts (/history.json)."""
        t, key = now * 1000, f"{r['guard']}|{r['zone']}/{r['asset']}"
        s = self.series.setdefault(key, [])
        if s and t - s[-1][0] < 1000:
            s[-1] = [s[-1][0], r["score"]]
        else:
            s.append([t, r["score"]])
        self.latest[f"{r['zone']}/{r['asset']}"] = (t, r["score"], r["ttl_s"])
        self.arrivals.append(t)
        self.events_total += 1

    def beat(self):
        while True:
            time.sleep(1)
            now = time.time() * 1000
            with self.lock:
                live = [sc for rt, sc, ttl in self.latest.values() if now - rt < ttl * 1000]
                if live:
                    self.plant_hist.append([now, max(live)])
                cut = now - self.HIST_S * 1000
                for s in [*self.series.values(), self.plant_hist]:
                    while s and s[0][0] < cut:
                        s.pop(0)
                while self.arrivals and self.arrivals[0] < now - 60000:
                    self.arrivals.pop(0)
                if int(now / 1000) % 5 == 0 and self.status.get("status/fusion", {}).get("state") == "online":
                    for t, a in self.alerts.items():
                        self.push({"topic": t, "msg": a})

    def current(self):
        """Everything a page needs on opening, in the order the pages expect."""
        now = time.time()
        with self.lock:
            fusion_on = self.status.get("status/fusion", {}).get("state") == "online"
            out = [{"topic": t, "msg": s, "retained": True, "expiry": 3600} for t, s in sorted(self.status.items())]
            out += [{"topic": t, "msg": a, "retained": not fusion_on} for t, a in sorted(self.alerts.items())]
            out += [{"topic": t, "msg": h, "retained": True, "expiry": max(1, int(until - now))}
                    for t, (h, until) in sorted(self.health.items()) if until > now]
            for (g, z, a), views in sorted(self.risks.items()):
                fresh = [v for v, at in views.values() if now - at <= v["ttl_s"]]
                if fresh:
                    out.append({"topic": f"risk/{g}/{z}/{a}", "msg": page_risk(fresh)})
            return out

    def history(self):
        with self.lock:
            return {"now": time.time() * 1000, "started": self.started, "events_total": self.events_total,
                    "arrivals": list(self.arrivals), "plant": [list(p) for p in self.plant_hist],
                    "series": {k: [list(p) for p in v] for k, v in self.series.items() if v}}

    def sensors_of(self, guard, zone, asset):
        with self.lock:
            return sorted(self.risks.get((guard, zone, asset), {}))

    def command(self, topic, body, result=None, wait=4.0):
        """Publish an operator's command and wait for the service's verdict (None: no answer in time)."""
        with self.cond:
            self.results.pop(result, None)
        self.mqtt.publish(topic, json.dumps(body), qos=1)
        if result is None:
            return {"ok": True, "why": None}
        with self.cond:
            self.cond.wait_for(lambda: result in self.results, timeout=wait)
            return self.results.pop(result, None)


def incidents(path=Path("logs/incidents.jsonl"), n=200):
    """The last n NEWS lines of fusion's incident log (a new alarm, a change of level, machine, hazard, rule or
    acknowledgement), oldest first, in the pages' format."""
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()[-20000:]
    except OSError:
        return []
    sev = {z["id"]: z["severity"] for z in plant()["zones"]}
    out, last = [], {}
    for line in lines:
        try:
            a = json.loads(line)
            key = (a["alert_id"], a["level"], a.get("asset"), a.get("hazard"), (a.get("escalation") or {}).get("rule"),
                   json.dumps(a.get("acknowledged"), sort_keys=True))
            if last.get(a["zone"]) != key:
                last[a["zone"]] = key
                out.append(page_alert(a, sev.get(a["zone"], 3), []))
        except (ValueError, KeyError, TypeError):
            continue                                              # a torn last line while fusion writes
    return out[-n:]


def sim_catalogue():
    """What the simulator accepts, per simulated sensor: the SOC's simulation console (/sim.json)."""
    from enershield import sim
    from enershield.instrument import FAULTS, PARTS
    out = []
    for z in plant()["zones"]:
        for a in z["assets"]:
            ss = {s["type"]: s for s in a["sensors"]}

            def entry(s, labels):
                faults = [k for k, (ok, _, _) in FAULTS.items() if k != "node_brownout" and ok(s, PARTS.get(s.get("model")))]
                return {"zone": z["id"], "asset": a["id"], "sensor": s["id"], "source": "sim", "machine": list(labels),
                        "sensor_faults": faults}
            if a["kind"] == "motor":
                out += [entry(ss[t], lab) for t, lab in (("vibration", [k for k in sim.Vibration.labels if k != "normal"]),
                                                         ("temperature", sim.MotorThermal.labels),
                                                         ("run_state", sim.RunState.labels)) if t in ss]
            elif a["kind"] == "panel":
                three = any(s.get("phase") for s in a["sensors"])
                v = next(s for s in a["sensors"] if s["type"] == "voltage_waveform")
                out.append(entry(v, [k for k in sim.Panel.labels if three or k not in sim.Panel.THREE_ONLY]))
            elif a["kind"] in ("air_monitor", "boiler"):
                dev = sim.Air if a["kind"] == "air_monitor" else sim.Boiler
                first = ss.get("flammable") or ss.get("level") or a["sensors"][0]
                out.append(entry(first, dev.labels))
    return out


def zone_faults():
    """Each zone's demo fault for the Inject buttons: the first fault the plant tour plays there (/inject.json)."""
    from enershield.sim import TOUR
    where = {a["id"]: (z["id"], a["sensors"][0]["id"]) for z in plant()["zones"] for a in z["assets"] if a["sensors"]}
    out = {}
    for _, asset, label, *params in TOUR:
        z, sensor = where.get(asset, (None, None))
        if label != "clear" and z and z not in out:
            out[z] = {"zone": z, "asset": asset, "sensor": sensor, "label": label, "params": params[0] if params else {}}
    return out


def sim_commands(c):
    """The pages' simulator command (sim/cmd/{zone}/{asset}/{sensor}) -> the simulator's own (sim/cmd)."""
    a = c.get("action")
    base = {"asset": c["asset"], "params": c.get("params") or {}, "duration_s": c.get("duration_s")}
    if a == "machine_fault":
        return [base | {"label": c["label"]}]
    if a == "sensor_fault":
        return [base | {"sensor": c["sensor"], "sensor_fault": c["kind"]}]
    if a == "clear":                                              # machine faults and sensor faults alike
        return [base | {"label": "clear"}, base | {"sensor": c["sensor"], "sensor_fault": "clear"}]
    raise ValueError(f"unknown simulator action {a!r}")


class Handler(SimpleHTTPRequestHandler):
    live: Live = None
    demo: str | None = None
    catalogue: list = []

    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(WEB), **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        # static files too: the browser asks for a newer copy on every load, so an edited page's CSS/JS is never stale
        if not any(h.lower().startswith(b"cache-control:") for h in getattr(self, "_headers_buffer", [])):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def account(self):
        h = self.headers.get("Authorization")
        return login(h) if h and h.startswith("Basic ") else self.demo

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/plant.json":
            return self.send_json(public(plant()))
        if path == "/i18n.json":
            return self.send_json(json.loads((HERE / "i18n.json").read_text(encoding="utf-8")))
        if path == "/sensor_types.json":
            return self.send_json(sorted(TYPES))
        if path == "/config.json":
            return self.send_json({"idle_minutes": 30, **({"demo_operator": {"user": self.demo}} if self.demo else {})})
        if path == "/whoami":
            user = self.account()
            return self.send_json({"user": user}, 200 if user else 401)
        if path == "/sim.json":
            return self.send_json(self.catalogue)
        if path == "/inject.json":
            return self.send_json(zone_faults())
        if path == "/incidents.json":
            return self.send_json(incidents())
        if path == "/history.json":
            return self.send_json(self.live.history())
        if path == "/video":                                      # the video guide's one permanent address
            v = json.loads((WEB / "video.json").read_text(encoding="utf-8"))
            self.send_response(302)
            self.send_header("Location", v["youtube"] if str(v.get("youtube", "")).startswith("https://")
                             else "/factory.html#video-guide")
            self.end_headers()
            return None
        if path == "/events":
            return self.events()
        if path.startswith("/snapshot/") and path.endswith(".jpg"):
            if self.account() is None:                           # pictures of people: operators only
                return self.send_json({"error": "sign in with an operator account"}, 401)
            jpg = self.live.snaps.get(path[10:-4])
            if jpg is None:
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(jpg)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return self.wfile.write(jpg)
        if m := re.fullmatch(r"/report/([a-z0-9-]+)\.html", path):   # a draft incident report (python -m enershield.report)
            if self.demo:                                             # never to open-demo visitors
                return self.send_error(404)
            h = self.headers.get("Authorization")
            if not (h and h.startswith("Basic ") and login(h)):      # a new tab: let the browser ask for the login
                self.send_response(401)
                self.send_header("WWW-Authenticate", 'Basic realm="EnerShield operators"')
                self.send_header("Content-Length", "0")
                return self.end_headers()
            md = Path("reports") / f"{m[1]}.md"
            if not md.exists():
                return self.send_error(404, "no draft yet: run python -m enershield.report")
            body = (f"<!DOCTYPE html><meta charset=utf-8><title>Report draft {m[1]}</title>"
                    f"<pre style='white-space:pre-wrap;max-width:80ch;margin:2em auto;font:15px/1.5 system-ui'>"
                    f"{escape(md.read_text())}</pre>").encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return self.wfile.write(body)
        return super().do_GET()

    def events(self):
        q = queue.Queue(maxsize=5000)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        with self.live.lock:
            self.live.subs.add(q)
        try:
            for e in self.live.current():
                self.wfile.write(f"data: {json.dumps(e)}\n\n".encode())
            self.wfile.flush()
            while True:
                try:
                    self.wfile.write(f"data: {json.dumps(q.get(timeout=15))}\n\n".encode())
                except queue.Empty:
                    self.wfile.write(b": keep-alive\n\n")
                self.wfile.flush()
        except (OSError, ValueError):
            pass                                                  # the browser went away
        finally:
            with self.live.lock:
                self.live.subs.discard(q)

    def do_POST(self):
        path = self.path.split("?")[0]
        try:
            n = int(self.headers.get("Content-Length", ""))
            if not 0 <= n <= MAX_BODY:
                raise ValueError
            body = json.loads(self.rfile.read(n))
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            self.close_connection = True
            return self.send_json({"error": f"send a JSON object of at most {MAX_BODY // 2 ** 20} MB"}, 400)
        if path.startswith("/layout/"):
            return self.layout(path, body)
        user = self.account()
        if user is None:
            return self.send_json({"error": "sign in with an operator account"}, 401)
        result = f"cmd/fusion/result/{user}"
        try:
            if path in ("/cmd/ack", "/cmd/shelve"):
                res = self.live.command(f"cmd/fusion/{path[5:]}/{user}", body, result)
            elif path == "/cmd/retire":                          # the pages retire a machine's source: every sensor of it
                res = None
                for sensor in self.live.sensors_of(body["guard"], body["zone"], body["asset"]):
                    res = self.live.command(f"cmd/fusion/retire/{user}", body | {"sensor": sensor}, result)
                    if not res or not res.get("ok"):
                        break
                res = res or {"ok": False, "why": "no such data source"}
            elif path == "/cmd/clear-latch":
                res = self.live.command(f"cmd/visionguard/clear/{user}", body, f"cmd/visionguard/result/{user}")
            elif path == "/cmd/sim":
                if self.live.status.get("status/sim", {}).get("state") != "online":
                    return self.send_json({"ok": False, "why": "the simulator isn't running"}, 504)
                for c in sim_commands(body["cmd"]):
                    res = self.live.command("sim/cmd", c)
            else:
                return self.send_error(404)
        except (KeyError, TypeError, ValueError) as e:
            return self.send_json({"ok": False, "why": f"bad command: {e}"}, 400)
        if res is None:
            return self.send_json({"ok": False, "why": "no answer: is that service running?"}, 504)
        return self.send_json(res | {"by": user}, 200 if res.get("ok") else 409)

    def layout(self, path, body):
        try:
            layout = from_browser(body["layout"], plant())
        except (KeyError, TypeError, AttributeError):
            return self.send_json({"error": 'send JSON: {"layout": {...}}'}, 400)
        errors = layout_errors(layout)
        if path == "/layout/check":
            return self.send_json({"ok": not errors, "errors": errors})
        if path != "/layout/save":
            return self.send_error(404)
        h = self.headers.get("Authorization") or ""
        user = login(h) if h.startswith("Basic ") else None
        if user is None or user == self.demo:
            return self.send_json({"error": "sign in with an operator account (not the demo one)"}, 401 if not h else 403)
        name, plan = body.get("name"), body.get("plan")
        if not isinstance(name, str) or not ID.fullmatch(name) or plan is not None and not (
                isinstance(plan, dict) and str(plan.get("image", "")).startswith("data:image/")):
            return self.send_json({"error": "name: lowercase letters, digits and '-'; plan: {image, x, y, w, h}"}, 400)
        if errors:
            return self.send_json({"error": "the layout can't run", "errors": errors}, 422)
        out, side = LAYOUTS / f"{name}.json", LAYOUTS / f"{name}.plan.json"
        LAYOUTS.mkdir(mode=0o700, exist_ok=True)
        made = []
        try:                                                      # exclusive, owner-only: never overwrites; may hold camera URLs
            for p, obj in [(out, layout)] + ([(side, {"layout": out.name, "by": user, **plan})] if plan else []):
                with os.fdopen(os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as f:
                    made.append(p)
                    json.dump(obj, f, ensure_ascii=False, indent=2 if p == out else None)
        except OSError as e:
            for p in made:
                p.unlink(missing_ok=True)
            if isinstance(e, FileExistsError):
                return self.send_json({"error": f"{Path(e.filename).name} exists: pick another name"}, 409)
            raise
        print(f"layout saved to {out} by {user}", flush=True)
        return self.send_json({"path": str(out), "plan": str(side) if plan else None}, 201)


def main():
    if sys.argv[1:2] == ["add-operator"]:
        name = sys.argv[2] if len(sys.argv) > 2 else ""
        if not ID.fullmatch(name):
            sys.exit("usage: python -m enershield.twin add-operator NAME (lowercase letters, digits, '-')")
        pw = getpass.getpass(f"password for {name}: ")
        if len(pw) < 10 or pw != getpass.getpass("again: "):
            sys.exit("passwords differ or are shorter than 10 characters")
        ops = json.loads(OPERATORS.read_text()) if OPERATORS.exists() else {}
        OPERATORS.write_text(json.dumps(ops | {name: hash_pw(pw)}, indent=1))
        OPERATORS.chmod(0o600)
        return print(f"operator {name} saved in {OPERATORS}")
    arg = lambda k, d: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d   # noqa: E731
    Handler.live, Handler.demo, Handler.catalogue = Live(), arg("--open-demo", None), sim_catalogue()
    port = int(arg("--port", 8080))
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    print(f"twin on http://127.0.0.1:{port}" + (f" (open demo: everyone is {Handler.demo})" if Handler.demo else ""), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
