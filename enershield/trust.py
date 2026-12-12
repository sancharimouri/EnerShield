"""Sensor trust: is the SENSOR trustworthy, or is the machine really failing? Cross-sensor and device checks that
publish SensorHealth on health/{zone}/{asset}/{sensor}. It reads raw readings only (never a Guard's opinion), on the
readings' own clock, and learns what normal looks like in its first 30 min (assumed healthy; a restart re-learns).
A verdict lowers trust and goes to maintenance; it never hides an alarm.
    device    the part's own diagnostics: an NE43 loop failure (failed); a failed self-test, a DS18B20's power-on 85.0
              on the one reading after a reported restart (suspect)
    vote      run contact x current x vibration agree on running or stopped; the one odd voter out is suspect
    residual  AAKR + Zhang (2021): one MEASURED variable off alone, with the rest normal without it, is suspect;
              several together, or a controlled variable, is the process: no verdict. Gas never.
    node      several sensors of one node silent together (each for 3 of its own reporting periods, >= 5 s):
              node_fault; after a REPORTED restart, node_reset for 60 s
    supply    panels on one supply: one that misses the others' sag, or reads above them, is suspect. A panel that
              sags ALONE is real until proven otherwise: no verdict.
    slow ref  a temperature probe colder than its load says (it reads like room air): suspect. Never "hotter".
Only DEVICE_REASONS are proof from the part itself. The rest are statistics: a Guard may only lower its confidence on
them (HealthBook), never on a hard limit, never for gas. A verdict lasts only while its check can still judge.

    python -m enershield.trust run [--warmup-min 30]
"""
import json
import sys
import time
from collections import deque
from pathlib import Path

import numpy as np

from enershield.instrument import PARTS
from enershield.messages import HEALTH_EXPIRY_S, Reading, SensorHealth, client, dumps, loads, plant

GAS = {"gas_raw", "co", "h2s", "oxygen", "flammable", "pm25"}
CURRENT, VOLTAGE = ("current", "current_waveform"), ("voltage", "voltage_waveform")
SCALAR = {"current", "voltage", "temperature", "pressure", "level", "flow", "humidity", "residual_current"}
REASONS = {"self_test_failed": ("suspect", 0.5), "loop_failure": ("failed", 0.1), "power_on_value": ("suspect", 0.3),
           "node_fault": ("suspect", 0.3), "node_reset": ("suspect", 0.5), "state_disagrees": ("suspect", 0.5),
           "residual_alone": ("suspect", 0.5), "misses_shared_sag": ("suspect", 0.5), "off_supply": ("suspect", 0.5),
           "follows_ambient": ("suspect", 0.5)}         # reason -> (status, integrity)
DEVICE_REASONS = {"self_test_failed", "loop_failure", "power_on_value"}
FRESH_S, REFRESH_S, VOTE_HOLD_S, RESID_HOLD_S = 5, 60, 30, 30
SILENT_S, TOGETHER_S, RESET_HOLD_S = 5, 2, 60
SAG_HOLD_S, SAG_CLEAR_S, RATIO_HOLD_S, SLOW_HOLD_S, TAU_S = 2, 60, 600, 600, 900.0
Z_LIMIT, S_MAX = 5.0, 0.5   # judged only if the others explain >= 75 % of a variable's variance (residual sd < half)


class Hold:
    """Raise after `cond` held on_s; clear after it was false off_s (reading time)."""

    def __init__(self, on_s, off_s=None):
        self.on_s, self.off_s, self.on, self.t = on_s, on_s if off_s is None else off_s, False, None

    def __call__(self, cond, ts):
        if cond == self.on:
            self.t = None
        elif self.t is None:
            self.t = ts
        elif ts - self.t >= (self.on_s if cond else self.off_s):
            self.on, self.t = cond, None
        return self.on


def level(r):
    """One number per reading: a waveform's AC RMS (a MEMS part's gravity is not 'running'), else the value."""
    if r.quality == "bad":
        return None
    if r.values is not None:
        x = np.asarray(r.values, float)
        return float(np.sqrt(np.mean((x - x.mean()) ** 2)))
    return r.value


class AAKR:
    """Auto-associative kernel regression on standardised healthy vectors; per-variable leave-one-out estimates."""

    def __init__(self, X):
        X = np.asarray(X, float)
        self.mu, self.sd = X.mean(0), np.maximum(X.std(0), 1e-9)
        Z = (X - self.mu) / self.sd
        fit, hold = Z[: int(len(Z) * 0.75)], Z[int(len(Z) * 0.75):]
        self.M = fit[np.linspace(0, len(fit) - 1, min(len(fit), 500)).astype(int)]
        nn = np.sqrt(((hold[:, None, :] - self.M[None]) ** 2).sum(-1).min(1))
        self.h = max(0.3, 2 * float(np.median(nn)))
        self.s = np.ones(Z.shape[1])                     # unit scale while measuring it
        self.s = np.fmax(np.nanstd(np.array([self.z(z) for z in hold]), 0), 0.05)
        # judged only if the others predict it; a variable constant through warm-up (a pump off: flow 0.0) looks
        # perfectly "predicted", but it was never shown to follow the others
        self.judge = (self.s < S_MAX) & np.array([len(np.unique(c)) >= 10 for c in X.T])

    def z(self, z, skip=None):
        """Each variable's residual from the OTHER variables (minus `skip`); NaN far from all it learned (a new
        operating state: no verdict)."""
        p, out = len(z), np.full(len(z), np.nan)
        for j in range(p):
            use = [k for k in range(p) if k != j and k != skip]
            d2 = ((self.M[:, use] - z[use]) ** 2).sum(1)
            if not use or d2.min() > (4 * self.h) ** 2:
                continue
            w = np.exp(-(d2 - d2.min()) / (2 * self.h ** 2))
            out[j] = (z[j] - w @ self.M[:, j] / w.sum()) / self.s[j]
        return out

    def lone(self, x):
        """The one variable that deviates while the others are normal without it, else None (Zhang 2021: a sensor
        fault touches one variable, a process fault several)."""
        z = (np.asarray(x, float) - self.mu) / self.sd
        r = self.z(z)
        if not np.isnan(r).any() and np.abs(r).max() <= Z_LIMIT:
            return None
        hits = []          # a far-off variable spoils the others' estimates too: test each deviating one left out
        for j in np.flatnonzero(np.abs(np.nan_to_num(r)) > Z_LIMIT):
            rest = np.delete(self.z(z, skip=j), j)
            if not np.isnan(rest).any() and np.abs(rest).max() <= Z_LIMIT:
                hits.append(int(j))
        return hits[0] if len(hits) == 1 and self.judge[hits[0]] else None


class Voter:
    """Learns a current or vibration level's running/stopped threshold against the run contact."""

    def __init__(self):
        self.on, self.off, self.thr, self.on_level = deque(maxlen=300), deque(maxlen=300), None, None

    def learn(self, v, running):
        if self.thr is not None:
            return
        (self.on if running else self.off).append(v)
        if len(self.on) >= 30 and len(self.off) >= 30:
            a, b = float(np.median(self.on)), max(float(np.median(self.off)), 1e-6)
            if a >= 3 * b:                                # separates cleanly: a usable voter
                self.thr, self.on_level = float(np.sqrt(a * b)), a
            else:                                         # not (yet) separable: keep looking
                self.on, self.off = deque(list(self.on)[-30:], 300), deque(list(self.off)[-30:], 300)


class Trust:
    def __init__(self, layout=None, warmup_s=1800):
        layout = layout or plant()
        self.warm_s = warmup_s
        self.sensors = {(z["id"], a["id"], s["id"]): (z, a, s) for z in layout["zones"] for a in z["assets"]
                        for s in a["sensors"]}
        self.t0, self.clock = None, 0
        self.last_ts, self.gaps, self.quiet, self.lvl, self.reasons, self.published = {}, {}, {}, {}, {}, {}
        self.judged, self.after_reset, self.self_test, self.reset_until = set(), set(), {}, {}
        self.groups(layout)

    def groups(self, layout):
        self.votes, self.resid, self.slow, self.nodes, self.supplies = [], [], [], {}, {}
        by_asset = {}
        for key, (z, a, s) in self.sensors.items():
            by_asset.setdefault((z["id"], a["id"]), []).append((key, s))
            if s.get("node"):
                self.nodes.setdefault(s["node"], []).append(key)
        assets = {a["id"]: (z["id"], a) for z in layout["zones"] for a in z["assets"]}
        for ss in by_asset.values():
            first = lambda types: next((k for k, s in ss if s["type"] in types), None)   # noqa: E731
            run, cur, vib = first(("run_state",)), first(CURRENT), first(("vibration",))
            if run and cur and vib:
                self.votes.append({"run": run, "voters": {cur: Voter(), vib: Voter()}, "hold": {}})
            cols = [k for k, s in ss if s["type"] in SCALAR]
            if len(cols) >= 3:
                self.resid.append({"cols": cols, "rows": [], "model": None, "last": -1e12,
                                   "hold": {k: Hold(RESID_HOLD_S) for k in cols},
                                   "measured": {k for k, s in ss if s.get("role") == "measured"}})
            load = cur or run
            for k, s in ss:
                if s["type"] == "temperature" and load:
                    self.slow.append({"temp": k, "load": load, "cur": bool(cur), "L": None, "lt": None, "rows": [],
                                      "fit": None, "iref": [], "hold": Hold(SLOW_HOLD_S)})
        # panels on one supply (the supplying asset and every asset it feeds), one voltage sensor each, phase by phase
        for sup in {a["supply"] for _, a in assets.values() if a.get("supply")}:
            by_phase = {}
            for m in (aid for aid, (_, a) in assets.items() if a.get("supply") == sup or aid == sup):
                for k, s in by_asset.get((assets[m][0], m), []):
                    if s["type"] in VOLTAGE:
                        by_phase.setdefault(s.get("phase"), {}).setdefault(m, k)
            for phase, per_panel in by_phase.items():
                vs = list(per_panel.values())
                if len(vs) >= 3:
                    self.supplies[(sup, phase)] = {"v": vs, "base": {v: [] for v in vs}, "q": {v: deque() for v in vs},
                                                   "sag": {v: Hold(SAG_HOLD_S, SAG_CLEAR_S) for v in vs},
                                                   "high": {v: Hold(RATIO_HOLD_S) for v in vs}}
        self.covered = ({k for k, (_, _, s) in self.sensors.items() if s.get("model") or s.get("node")}
                        | {k for v in self.votes for k in (v["run"], *v["voters"])}
                        | {k for g in self.resid for k in g["cols"]} | {g["temp"] for g in self.slow}
                        | {v for g in self.supplies.values() for v in g["v"]})

    def ingest(self, r: Reading) -> list[SensorHealth]:
        key = (r.zone, r.asset, r.sensor)
        if key not in self.sensors:
            return []
        self.t0 = r.ts if self.t0 is None else self.t0
        self.clock = max(self.clock, r.ts)
        warm = r.ts - self.t0 < self.warm_s
        touched = {key}
        self.device(key, r)
        touched |= self.node(key, r)
        if (v := level(r)) is not None:
            self.lvl[key] = (r.ts, v)
            touched |= self.vote(key, r.ts, warm) | self.residual(key, r.ts, warm) | self.supply(key, r.ts, warm)
            touched |= self.slow_ref(key, r, v, warm)
        if key in self.covered:
            self.judged.add(key)
        return [h for k in touched if (h := self.emit(k, r.ts))]

    def set(self, key, reason, on):
        rs = self.reasons.setdefault(key, set())
        (rs.add if on else rs.discard)(reason)

    def emit(self, key, ts):
        if key not in self.judged:
            return None
        rs = sorted(self.reasons.get(key, ()))
        status = "failed" if any(REASONS[x][0] == "failed" for x in rs) else "suspect" if rs else "ok"
        prev = self.published.get(key)
        if prev and (prev[0], prev[1]) == (status, tuple(rs)) and (status == "ok" or ts - prev[3] < REFRESH_S):
            return None                                   # not news; a non-ok verdict is refreshed (it expires)
        since = prev[2] if prev and prev[0] == status else ts
        self.published[key] = (status, tuple(rs), since, ts)
        return SensorHealth(*key, status, rs, min([REASONS[x][1] for x in rs], default=1.0), since, ts)

    def device(self, key, r):
        s, d = self.sensors[key][2], r.diag or {}
        if d.get("self_test_passed") is not None:
            self.self_test[key] = d["self_test_passed"]
        self.set(key, "self_test_failed", self.self_test.get(key) is False)
        if d.get("loop_ma") is not None:
            self.set(key, "loop_failure", d["loop_ma"] <= 3.6 or d["loop_ma"] >= 21.0)
        por = PARTS.get(s.get("model"), (None,) * 4)[3]
        reset = bool(d.get("reset_reason"))
        if por is not None:          # only the reading that carries a restart, never two in a row
            self.set(key, "power_on_value", reset and key not in self.after_reset and r.value == por)
        (self.after_reset.add if reset else self.after_reset.discard)(key)

    def node(self, key, r):
        """Several sensors of one node fail together."""
        touched, s = set(), self.sensors[key][2]
        if s.get("node") and (r.diag or {}).get("reset_reason"):     # only the node's own word: a restart happened
            self.reset_until[key] = r.ts + RESET_HOLD_S
        self.set(key, "node_fault", False)                           # it reports
        if key in self.last_ts and r.ts > self.last_ts[key]:
            g = self.gaps.setdefault(key, deque(maxlen=9))
            g.append(r.ts - self.last_ts[key])
            self.quiet[key] = max(SILENT_S, 3 * sorted(g)[len(g) // 2])
        self.last_ts[key] = max(r.ts, self.last_ts.get(key, r.ts))
        self.set(key, "node_reset", r.ts < self.reset_until.get(key, 0))
        for keys in self.nodes.values():
            # silent = 3 of its own usual periods and >= 5 s; not judged before its period is known
            silent = [k for k in keys if k in self.quiet and self.clock - self.last_ts[k] >= self.quiet[k]]
            together = len(silent) >= 2 and max(self.last_ts[k] for k in silent) - min(self.last_ts[k] for k in silent) <= TOGETHER_S
            for k in silent:
                if together and "node_fault" not in self.reasons.get(k, ()):
                    self.set(k, "node_fault", True)
                    touched.add(k)
        return touched

    def vote(self, key, ts, warm):
        touched = set()
        for g in self.votes:
            if key != g["run"] and key not in g["voters"]:
                continue
            run = self.lvl.get(g["run"])
            fresh = run is not None and ts - run[0] <= FRESH_S
            if fresh and key in g["voters"]:
                g["voters"][key].learn(self.lvl[key][1], run[1] >= 0.5)
            if warm:
                continue
            odd = set()                  # nobody when it can't be judged (a verdict then lapses)
            states, stall = ({g["run"]: run[1] >= 0.5}, False) if fresh else ({}, True)
            for k, vt in g["voters"].items():
                lv = self.lvl.get(k)
                if stall or lv is None or ts - lv[0] > FRESH_S or vt.thr is None:
                    stall = True
                    break
                states[k] = lv[1] >= vt.thr
                stall |= self.sensors[k][2]["type"] in CURRENT and lv[1] > 1.5 * vt.on_level   # inrush, overload
            if not stall:
                vals = list(states.values())
                odd = {k for k, x in states.items() if vals.count(x) == 1}
            for k in (g["run"], *g["voters"]):
                h = g["hold"].setdefault(k, Hold(VOTE_HOLD_S))
                was = h.on
                self.set(k, "state_disagrees", h(k in odd, ts))
                if h.on != was:
                    touched.add(k)
        return touched

    def residual(self, key, ts, warm):
        touched = set()
        for g in self.resid:
            if key not in g["cols"] or ts - g["last"] < 1:
                continue
            got = [self.lvl.get(k) for k in g["cols"]]
            complete = not any(x is None or ts - x[0] > FRESH_S for x in got)
            if warm:
                if complete:
                    g["last"] = ts
                    g["rows"].append(np.array([v for _, v in got]))
                continue
            g["last"] = ts
            if g["model"] is None and len(g["rows"]) >= 60:
                g["model"] = AAKR(np.array(g["rows"]))
            j = g["model"].lone(np.array([v for _, v in got])) if complete and g["model"] else None
            for i, k in enumerate(g["cols"]):
                h = g["hold"][k]
                was = h.on
                self.set(k, "residual_alone", h(i == j and k in g["measured"], ts))
                if h.on != was:
                    touched.add(k)
        return touched

    def supply(self, key, ts, warm):
        """Levels relative to each panel's own warm-up level: panels on one bus move together."""
        touched = set()
        for g in self.supplies.values():
            if key not in g["v"]:
                continue
            got = {v: self.lvl.get(v) for v in g["v"]}
            complete = not any(x is None or ts - x[0] > FRESH_S for x in got.values())
            if warm:
                if complete:
                    for v, x in got.items():
                        g["base"][v].append(x[1])
                continue
            if isinstance(g["base"][key], list):
                base = {v: float(np.median(b)) if b else 0.0 for v, b in g["base"].items()}
                # a panel switched off through the warm-up has no level to compare against
                g["live"] = {v for v, b in base.items() if b > 0.5 * float(np.median(list(base.values())))}
                g["base"] = {v: max(b, 1e-9) for v, b in base.items()}
            live = g["live"] if complete and len(g["live"]) >= 3 else set()
            rel = {v: got[v][1] / g["base"][v] for v in live}
            for v in g["v"]:
                missed = high = False                     # not judged (silent or left out): a verdict lapses
                if v in live:
                    others = [rel[o] for o in live if o != v]
                    med = float(np.median(others))
                    dq = g["q"][v]
                    if med >= 0.5:                        # an outage gives nothing to compare
                        dq.append((ts, rel[v] / med))
                    while dq and ts - dq[0][0] > 60:
                        dq.popleft()
                    agree = max(others) / max(min(others), 1e-9) - 1 <= 0.02
                    # the others sagged, this one did not (its own level may wander a few % since warm-up)
                    missed = all(o < 0.9 for o in others) and rel[v] >= 0.9 and rel[v] > 1.08 * med
                    # only ABOVE the bus: a panel reading low alone may be a real local drop (a loose, hot joint)
                    high = agree and bool(dq) and ts - dq[0][0] >= 50 and np.mean([q for _, q in dq]) > 1.05
                for reason, h, cond in (("misses_shared_sag", g["sag"][v], missed), ("off_supply", g["high"][v], high)):
                    was = h.on
                    self.set(v, reason, h(cond, ts))
                    if h.on != was:
                        touched.add(v)
        return touched

    def slow_ref(self, key, r, v, warm):
        """A temperature against its load through a thermal lag (tau 15 min)."""
        touched = set()
        for g in self.slow:
            if key == g["load"]:
                if g["cur"]:
                    if warm:
                        g["iref"].append(v)
                    ref = float(np.median(g["iref"])) if g["iref"] else max(v, 1e-9)
                    u = (v / max(ref, 1e-9)) ** 2
                else:
                    u = 1.0 if v >= 0.5 else 0.0
                g["L"] = u if g["L"] is None else g["L"] + (u - g["L"]) * (1 - np.exp(-max(r.ts - g["lt"], 0) / TAU_S))
                g["lt"] = r.ts
            elif key == g["temp"] and g["L"] is not None:
                if warm:
                    if r.ts - g["lt"] <= FRESH_S:
                        g["rows"].append((g["L"], v))
                    continue
                if g["fit"] is None:
                    if len(g["rows"]) < 60:
                        continue
                    L, T = np.array(g["rows"]).T
                    A = np.column_stack([np.ones_like(L), L])
                    coef = np.linalg.lstsq(A, T, rcond=None)[0]
                    span = L.max() - L.min()
                    g["fit"] = (coef, max(float(np.std(T - A @ coef)), 1.0), L.min() - 0.1 * span - 0.02,
                                L.max() + 0.1 * span + 0.02)
                coef, sd, lo, hi = g["fit"]
                # judged only against a load still reporting (a silent one leaves L at its last value)
                cold = r.ts - g["lt"] <= FRESH_S and lo <= g["L"] <= hi and v < coef[0] + coef[1] * g["L"] - max(15.0, 5 * sd)
                h, was = g["hold"], g["hold"].on
                self.set(key, "follows_ambient", h(cold, r.ts))
                if h.on != was:
                    touched.add(key)
        return touched


# ---------------------------------------------------------------- used by the Guards
HEALTH_CAP, SHOWN = 0.5, 5             # the confidence floor; the lowest risk (likelihood x severity) shown as an alarm
# device reasons: the Guards' DeviceScreen already acts on the same diag. Maintenance notes only: node_fault and
# node_reset (the hazard itself browns a node out: a short, a sag), off_supply (reads exactly like a real local
# overvoltage: a lost neutral), residual_alone (a real process change looks the same on its own)
IGNORED = DEVICE_REASONS | {"residual_alone", "node_fault", "node_reset", "off_supply"}


class HealthBook:
    """Statistical verdicts lower the confidence of a Guard's Risks for that asset to 0.5, never lower, with
    sensor_health:<reason> evidence. Never a hard limit (over_limit), never gas, never a verdict past its expiry, and
    never so far that a shown alarm turns Normal: the cap stops at the lowest confidence that keeps it shown."""

    def __init__(self, layout=None):
        layout = layout or plant()
        self.severity = {z["id"]: z.get("severity", 3) for z in layout["zones"]}
        self.sensors = {(z["id"], a["id"], s["id"]) for z in layout["zones"] for a in z["assets"] for s in a["sensors"]
                        if s["type"] not in GAS}
        self.held = {}                 # sensor -> (reasons, valid until, monotonic)

    def update(self, h: SensorHealth, now=None):
        now = time.monotonic() if now is None else now
        key = (h.zone, h.asset, h.sensor)
        reasons = [x for x in h.reasons if x not in IGNORED]
        if key in self.sensors and reasons:
            self.held[key] = (reasons, now + HEALTH_EXPIRY_S)
        else:
            self.held.pop(key, None)

    def apply(self, risk, now=None):
        from enershield.fusion import likelihood
        now = time.monotonic() if now is None else now
        if "over_limit" in risk.evidence or any(k.startswith("over_limit") for k in risk.evidence):
            return risk
        why = sorted({x for (z, a, _), (rs, until) in self.held.items()
                      if (z, a) == (risk.zone, risk.asset) and until > now for x in rs})
        if not why or risk.confidence <= HEALTH_CAP:
            return risk
        sev, before = self.severity.get(risk.zone, 3), risk.confidence
        shown = likelihood(risk.score, before) * sev >= SHOWN
        c = HEALTH_CAP
        while shown and c < before and likelihood(risk.score, c) * sev < SHOWN:
            c = round(c + 0.05, 2)
        risk.confidence = min(before, c)
        risk.evidence |= {f"sensor_health:{x}": before for x in why}   # the value: the confidence before
        return risk


def run_live(warmup_s=1800):
    t = Trust(warmup_s=warmup_s)
    mqtt = client("trust", status=True)
    from paho.mqtt.packettypes import PacketTypes
    from paho.mqtt.properties import Properties
    props = Properties(PacketTypes.PUBLISH)
    props.MessageExpiryInterval = HEALTH_EXPIRY_S    # retained, but a stopped trust service leaves nothing behind

    def on_message(c, u, m):
        for h in t.ingest(loads(Reading, m.payload)):
            c.publish(h.topic, dumps(h), qos=1, retain=True, properties=props)
    mqtt.on_message = on_message
    mqtt.subscribe("plant/#")
    print(f"trust running; learning for {warmup_s / 60:.0f} min", flush=True)
    while True:
        time.sleep(3600)


# ---------------------------------------------------------------- evaluation (SKAB: a real pump test bed, 1 Hz)
SKAB_VARS = ["Accelerometer1RMS", "Accelerometer2RMS", "Current", "Pressure", "Temperature", "Thermocouple", "Voltage",
             "Volume Flow RateRMS"]


def load_skab(path):
    import csv
    with open(path) as f:
        rows = list(csv.reader(f, delimiter=";"))
    idx = [rows[0].index(c) for c in SKAB_VARS]
    X = np.array([[float(r[i]) for i in idx] for r in rows[1:]])
    a = rows[0].index("anomaly") if "anomaly" in rows[0] else None
    return X, np.array([float(r[a]) > 0 if a is not None else False for r in rows[1:]])


def verdicts(model, X, judged=False):
    """Per row and variable the held residual_alone verdict, as Trust holds it; and whether each row was judged at
    all (not a new operating state)."""
    holds = [Hold(RESID_HOLD_S) for _ in range(X.shape[1])]
    out, ok = np.zeros(X.shape, bool), np.zeros(len(X), bool)
    for i, x in enumerate(X):
        j = model.lone(x)
        for k, h in enumerate(holds):
            out[i, k] = h(k == j, float(i))
        if judged:
            ok[i] = not np.isnan(model.z((x - model.mu) / model.sd)).any()
    return out, ok


def raised(v):
    return np.diff(v.astype(int), axis=0, prepend=0) == 1


def healthy_rate(model, X):
    v, ok = verdicts(model, X, judged=True)
    e = raised(v)
    return {"rows": len(X), "judged": round(float(ok.mean()), 3), "false_suspect_episodes": int(e.sum()),
            "per_sensor_day": round(float(e.sum() / (X.shape[1] * len(X) / 86400)), 2)}


def evaluate(root=Path("data/skab")):
    """The residual check on SKAB: false 'suspect' per sensor-day on anomaly-free rows (A: same regime, B: regime
    drift), process anomalies wrongly called a sensor fault (C), and injected sensor faults per variable."""
    X, _ = load_skab(root / "anomaly-free" / "anomaly-free.csv")
    block = np.arange(len(X)) // 600
    train = X[block % 2 == 0]
    model, sd = AAKR(train), train.std(0)
    res = {"A_even_blocks_learned_odd_tested": healthy_rate(model, X[block % 2 == 1]),
           "B_first_60pct_learned_last_40pct_tested": healthy_rate(AAKR(X[:int(len(X) * 0.6)]), X[int(len(X) * 0.6):])}
    rng = np.random.default_rng(7)
    starts = [b * 600 + 120 for b in range(1, block.max() + 1, 2) if (block == b).sum() == 600][:5]
    kinds = {"bias +5 sd": lambda f, j: f + 5 * sd[j], "bias +10 sd": lambda f, j: f + 10 * sd[j],
             "drift 0 to 10 sd in 300 s": lambda f, j: f + np.linspace(0, 10 * sd[j], len(f)),
             "stuck at its value": lambda f, j: np.full_like(f, f[0]),
             "10 sd spikes every 20 s": lambda f, j: f + 10 * sd[j] * (np.arange(len(f)) % 20 == 0)
             * rng.choice([-1, 1], len(f))}
    res["injected"] = {}
    for name, fault in kinds.items():
        det, delays, wrong, per_var = 0, [], 0, []
        for j in range(len(SKAB_VARS)):
            dj = 0
            for s in starts:
                seg = X[s - 120: s + 300].copy()
                seg[120:, j] = fault(seg[120:, j], j)
                new = raised(verdicts(model, seg)[0])[120:]   # raised after the fault began
                if new[:, j].any():
                    det, dj = det + 1, dj + 1
                    delays.append(int(np.flatnonzero(new[:, j])[0]))
                wrong += bool(np.delete(new, j, axis=1).any())
            per_var.append(dj)
        res["injected"][name] = {"detected": f"{det}/{len(SKAB_VARS) * len(starts)}",
                                 "mean_delay_s": round(float(np.mean(delays))) if delays else None,
                                 "another_variable_blamed": wrong, "detected_per_variable_of_5": per_var}
    res["C_each_run_learns_its_first_7_min"] = {}
    for g in ("valve1", "valve2", "other"):
        d = {"runs": 0, "normal_rows": 0, "anomaly_rows": 0, "false_suspect_episodes": 0,
             "verdicts_during_anomalies": 0, "runs_with_any": 0}
        for f in sorted((root / g).glob("*.csv"), key=lambda p: int(p.stem)):
            Xf, yf = load_skab(f)
            if yf[:420].any():
                continue
            up, y = raised(verdicts(AAKR(Xf[:420]), Xf[420:])[0]).any(1), yf[420:]
            d["runs"] += 1
            d["normal_rows"] += int((~y).sum())
            d["anomaly_rows"] += int(y.sum())
            d["false_suspect_episodes"] += int(up[~y].sum())
            d["verdicts_during_anomalies"] += int((up & y).sum())
            d["runs_with_any"] += bool((up & y).any())
        d["per_sensor_day"] = round(d["false_suspect_episodes"] / (len(SKAB_VARS) * max(d["normal_rows"], 1) / 86400), 2)
        res["C_each_run_learns_its_first_7_min"][g] = d
    return res


if __name__ == "__main__" and sys.argv[1:2] == ["evaluate"]:
    out = evaluate()
    Path("results").mkdir(exist_ok=True)
    Path("results/trust.json").write_text(json.dumps(out, indent=2))
    print(json.dumps(out, indent=2))
elif __name__ == "__main__":
    mins = float(sys.argv[sys.argv.index("--warmup-min") + 1]) if "--warmup-min" in sys.argv else 30
    run_live(mins * 60)
