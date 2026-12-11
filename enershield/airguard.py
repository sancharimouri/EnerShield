"""AirGuard: gas, smoke, oxygen and heat in a room, judged on the limits a safety officer already uses.

Every limit is applied to a 10 s average, so one noisy sample never alarms; 0.5 = the alarm level:
    flammable_gas      alarm 10 %LEL, full 20 %LEL; HARD LIMIT at 20 %LEL (evacuate)
    toxic_gas          CO / H2S: alarm at the 8-hour TWA (50 / 10 ppm), full at the 15-minute STEL (400 / 15 ppm);
                       HARD LIMIT when the 15-minute dose reaches the STEL (Factories Act 1948, 2nd Schedule)
    oxygen_deficiency  alarm 19.5 %, full 18 %; HARD LIMIT below 19.5 %
    oxygen_enrichment  alarm 23.5 %, full 25 % (clothing and oil ignite far more easily)
    smoke              PM2.5 rise over a slow baseline (alarm 150, full 500 ug/m3) or its absolute level (500 / 1500)
    heat_stress        indoor WBGT over the ISO 7243 limit for the zone's work rate (moderate 28 C), full 3 C over
A hard limit is sent as `over_limit` evidence with score 1.0, and it latches until the value is clearly back
(IEC 60079-29-1 practice: no flapping around a limit). One opinion per sensor.

    python -m enershield.airguard run
    python -m enershield.airguard evaluate    -> results/airguard.json
"""
import json
import math
import sys
from collections import deque
from pathlib import Path

import numpy as np

from enershield.electroguard import ramp
from enershield.messages import Reading, Risk, client, dumps, loads, plant

AVG_S, STEL_S, TWA_S, BASELINE_S = 10, 900, 8 * 3600, 600
TOXIC = {"co": (50.0, 400.0), "h2s": (10.0, 15.0)}           # (8-h TWA, 15-min STEL) ppm
WBGT_LIMIT = {"rest": 33.0, "light": 30.0, "moderate": 28.0, "heavy": 26.0, "very_heavy": 25.0}
ROLES = ("flammable", "co", "h2s", "oxygen", "pm25", "temperature", "humidity")
PLAUSIBLE = {"flammable": (0, 100), "co": (0, 10000), "h2s": (0, 1000), "oxygen": (0, 100), "pm25": (0, 10000),
             "temperature": (-40, 125), "humidity": (0, 100)}


def wbgt_indoor(ta, rh):
    e = rh / 100 * 6.105 * math.exp(17.27 * ta / (237.7 + ta))   # vapour pressure, hPa
    return 0.567 * ta + 0.393 * e + 3.94


class Baseline:
    """Slow reference (tau 10 min) that FREEZES while the signal is well above it, so lasting smoke can't become the
    new normal. It follows any fall, and learns freely in its first minute (a guard started mid-event)."""

    def __init__(self, freeze_at):
        self.value, self.n, self.freeze_at = None, 0, freeze_at

    def update(self, x):
        ref = self.value if self.n >= 60 else None
        if self.value is None:
            self.value = x
        elif self.n < 60:
            self.value += (x - self.value) / (self.n + 1)
        elif x < self.value or x - self.value < self.freeze_at:
            self.value += (x - self.value) * (1 - math.exp(-1 / BASELINE_S))
        self.n += 1
        return ref


class Node:
    def __init__(self, sensors, wbgt_limit):
        self.sensors, self.wbgt_limit = sensors, wbgt_limit      # role -> sensor id
        self.win = {r: deque() for r in ROLES}                   # (ts, value), last 10 s
        self.dose = {(g, w): deque() for g in TOXIC for w in (STEL_S, TWA_S)}    # (ts, ppm x s)
        self.sums = {k: 0.0 for k in self.dose}
        self.last = {g: None for g in TOXIC}
        self.pm25, self.pm25_ref = Baseline(75.0), None
        self.latched, self.last_emit = set(), None


class AirGuard:
    def __init__(self, layout=None):
        layout = layout or plant()
        self.nodes = {(z["id"], a["id"]): Node({s["type"]: s["id"] for s in a["sensors"]},
                                               WBGT_LIMIT[z.get("work_rate", "moderate")])
                      for z in layout["zones"] for a in z["assets"] if a["kind"] == "air_monitor"}

    def ingest(self, r: Reading) -> list[Risk]:
        """Judges once a second, on the first reading of each new second."""
        n = self.nodes.get((r.zone, r.asset))
        if n is None or r.type not in ROLES or r.value is None:
            return []
        lo, hi = PLAUSIBLE[r.type]
        v = min(r.value, hi) if r.type in ("flammable", "co", "h2s", "pm25") else r.value   # over range = full scale
        if lo <= v <= hi:      # ponytail: an impossible reading is dropped; a failed channel holding its alarm is next
            self.add(n, r.type, r.ts, v)
        if n.last_emit is not None and 0 <= r.ts - n.last_emit < 1:
            return []
        n.last_emit = r.ts
        return [Risk("airguard", r.zone, r.asset, n.sensors[role], h, round(s, 3), 0.9, r.ts, ttl_s=10, evidence=ev)
                for role, (h, s, ev) in self.judge(n, r.ts).items()]

    @staticmethod
    def add(n, role, ts, v):
        n.win[role].append((ts, v))
        while ts - n.win[role][0][0] >= AVG_S:
            n.win[role].popleft()
        if role == "pm25":
            n.pm25_ref = n.pm25.update(v)
        if role in TOXIC:                       # dose = ppm x seconds; a gap is not exposure
            dt = min(max(ts - n.last[role], 0), 5) if n.last[role] is not None else 1
            n.last[role] = ts
            for w in (STEL_S, TWA_S):
                d = n.dose[(role, w)]
                d.append((ts, v * dt))
                n.sums[(role, w)] += v * dt
                while ts - d[0][0] >= w:
                    n.sums[(role, w)] -= d.popleft()[1]

    @staticmethod
    def latch(n, q, past, back):
        if past:
            n.latched.add(q)
        elif back:
            n.latched.discard(q)
        return q in n.latched

    def judge(self, n, ts):
        """role -> (hazard, score, evidence) for this second."""
        a = {}
        for role in ROLES:
            xs = [v for t, v in n.win[role] if 0 <= ts - t < AVG_S]
            a[role] = sum(xs) / len(xs) if xs else None
        out = {}
        if (x := a["flammable"]) is not None:
            over = self.latch(n, "lel", x >= 20, x < 18)
            out["flammable"] = ("flammable_gas", 1.0 if over else ramp(x, 10, 20),
                                {"pct_lel": round(x, 2)} | ({"over_limit": 20.0} if over else {}))
        for g, (twa, stel) in TOXIC.items():
            if (x := a[g]) is None:
                continue
            dose = n.sums[(g, STEL_S)] / STEL_S
            over = self.latch(n, g, dose >= stel, dose < 0.9 * stel)
            out[g] = ("toxic_gas", 1.0 if over else max(ramp(x, twa, stel), ramp(dose, stel, 2 * stel)),
                      {"ppm": round(x, 2), "stel_15min": round(dose, 2),
                       "twa_8h_so_far": round(n.sums[(g, TWA_S)] / TWA_S, 2)} | ({"over_limit": stel} if over else {}))
        if (x := a["oxygen"]) is not None:
            over = self.latch(n, "o2", x < 19.5, x > 19.8)
            out["oxygen"] = ("oxygen_deficiency", 1.0 if over else ramp(max(0.0, 20.9 - x), 1.4, 2.9),
                             {"oxygen_pct": round(x, 2)} | ({"over_limit": 19.5} if over else {}))
            if x > 21.5 and ramp(x - 20.9, 2.6, 4.1) > out["oxygen"][1]:
                out["oxygen"] = ("oxygen_enrichment", ramp(x - 20.9, 2.6, 4.1), {"oxygen_pct": round(x, 2)})
        if (x := a["pm25"]) is not None:
            rise = x - n.pm25_ref if n.pm25_ref is not None else 0.0
            out["pm25"] = ("smoke", max(ramp(max(0.0, rise), 150, 500) if n.pm25_ref is not None else 0.0,
                                        ramp(x, 500, 1500)), {"pm25": round(x, 1), "rise": round(rise, 1)})
        if a["temperature"] is not None and a["humidity"] is not None:
            w = wbgt_indoor(a["temperature"], a["humidity"])
            out["temperature"] = ("heat_stress", ramp(max(0.0, w - 20), n.wbgt_limit - 20, n.wbgt_limit - 17),
                                  {"wbgt_c": round(w, 1), "limit_c": n.wbgt_limit})
        return {role: f for role, f in out.items() if role in n.sensors}


# ---------------------------------------------------------------- evaluation
SCENARIOS = {"air:solvent_leak": ("pct_lel", [12, 25, 50]), "air:co_buildup": ("ppm", [80, 300, 800]),
             "air:h2s_release": ("ppm", [12, 25, 60]), "air:o2_depletion": ("pct", [19.8, 19.0, 17.0]),
             "air:smoke": ("ug_m3", [300, 800, 2000]), "air:heat": ("deg_c", [33, 36, 40])}


def scenario(label, params, seconds, seed, mq, warm=600):
    """Seconds from injection to the first alarm (score >= 0.5) and to the first hard limit."""
    from enershield.sim import Air
    layout = plant()
    a = next(a for z in layout["zones"] for a in z["assets"] if a["id"] == "air-node-1")
    sim = Air("solvent-store", "air-node-1", {s["type"]: s["id"] for s in a["sensors"]}, np.random.default_rng(seed), mq=mq)
    g = AirGuard(layout)
    first_alarm = first_limit = None
    alarms = limits = 0
    for k in range(warm + seconds):
        if k == warm and label:
            sim.apply(label, params)
        for r in sim.step(k):
            risks = g.ingest(r)
            if not risks or k < warm:
                continue
            if any(x.score >= 0.5 for x in risks):
                alarms += 1
                first_alarm = k - warm if first_alarm is None else first_alarm
            if any("over_limit" in x.evidence for x in risks):
                limits += 1
                first_limit = k - warm if first_limit is None else first_limit
    return {"first_alarm_s": first_alarm, "first_limit_s": first_limit, "alarm_events": alarms, "limit_events": limits}


def evaluate():
    """Synthetic calibrated gas channels + real MQ2 replay through the simulator's room model (tau 300 s): this tests
    the limit logic end to end, not a sensor. Healthy air 2 h x 5 seeds; each fault at 3 strengths x 5 seeds."""
    from enershield.sim import load_mq
    mq = load_mq()
    healthy = [scenario(None, {}, 7200, s, mq) for s in range(5)]
    res = {"healthy_2h_x5": {"alarm_events": sum(h["alarm_events"] for h in healthy),
                             "limit_events": sum(h["limit_events"] for h in healthy)}, "faults": {}}
    for label, (key, values) in SCENARIOS.items():
        for v in values:
            runs = [scenario(label, {key: v}, 1800, s, mq) for s in range(5)]
            med = lambda xs: int(np.median(xs)) if (xs := [x for x in xs if x is not None]) else None   # noqa: E731
            res["faults"][f"{label} {v} {key}"] = {
                "median_first_alarm_s": med([r["first_alarm_s"] for r in runs]),
                "median_first_limit_s": med([r["first_limit_s"] for r in runs]),
                "seeds_alarmed": f"{sum(r['first_alarm_s'] is not None for r in runs)}/5"}
    return res


def run_live():
    g = AirGuard()
    mqtt = client("airguard")

    def on_message(c, u, m):
        for risk in g.ingest(loads(Reading, m.payload)):
            c.publish(risk.topic, dumps(risk))
    mqtt.on_message = on_message
    for zone, asset in g.nodes:
        mqtt.subscribe(f"plant/{zone}/{asset}/#")
    print("airguard running", flush=True)
    while True:
        __import__("time").sleep(3600)


if __name__ == "__main__":
    if sys.argv[1:2] == ["evaluate"]:
        res = evaluate()
        Path("results").mkdir(exist_ok=True)
        Path("results/airguard.json").write_text(json.dumps(res, indent=2))
        print(json.dumps(res, indent=2))
    else:
        run_live()
