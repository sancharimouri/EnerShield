"""ProcessGuard: a steam boiler's water level and pressure, watched for their TREND and not just their limit.

What comes before Indian boiler accidents: low water while the burner keeps firing, pressure creeping to the
safety valve, and a gauge nobody noticed had stuck. Limits come from the plant layout's boiler block.
    low_water_level  0.5 at the LOW point (40 % of the way from low-low to normal), 1.0 at low-low; or by the trend
                     (robust Theil-Sen slope over 2 min): 0.5 when low-low is 10 min away, 1.0 at 2 min.
                     HARD LIMIT at low-low (the burner must trip); clears 5 points above it.
    overpressure     0.5 halfway from working to safety-valve pressure, 1.0 at it; or 10 / 2 min away by the trend.
                     HARD LIMIT at the safety-valve pressure; clears back at the halfway pressure.
A gauge that can't be trusted never makes the boiler look safe:
    missing  no good reading for 10 s (silent, impossible, its device says bad: a 4-20 mA loop at NE43 failure current)
    frozen   exactly the same value for 2 minutes while the other variable moves (real transmitters jitter)
    plugged  a 4-20 mA transmitter whose jitter over 2 minutes falls below 0.4x what it showed in its first 10 min of
             good readings, while the other variable moves: a blocked impulse line loses the process noise while the
             electronics still jitter, so "frozen" can't see it. Untrusted, but a statistic may not delete an alarm:
             the plugged reading still counts when it is the worse one. A line already plugged while learning is not
             caught (a known limit).
With no trustworthy gauge left the hazard scores at least 0.5 ("check the gauge glass now"); confidence drops to 0.5.
Boilers often carry two water gauges: each is tracked on its own and the worse one counts. The steam temperature is a second pressure gauge (a drum holds
saturated steam, so its temperature fixes its pressure): it stands in when the transmitter can't be trusted, and
when the two differ by more than 1 bar the worse one counts (a stuck sensing element still jitters).

    python -m enershield.processguard run
    python -m enershield.processguard evaluate    -> results/processguard.json
"""
import json
import sys
from collections import deque
from pathlib import Path

import numpy as np

from enershield.electroguard import ramp
from enershield.messages import Reading, Risk, client, dumps, loads, plant

AVG_S, TREND_S, FROZEN_S, START_S = 10, 120, 120, 30
SWELL_BAND_PCT = 2.5    # the level trend forecasts low water only below normal - this (swell and shrink settle inside)
STEAM_MIN_C, DISAGREE_BAR = 105.0, 1.0
LEARN_S, PLUG_RATIO = 600, 0.4
PLAUSIBLE = {"level": (0, 100), "pressure": (-1, 400), "temperature": (-50, 400)}


def p_from_tsat(t_c):
    """Gauge pressure (bar) of saturated steam at t_c (Tsat ~ 100 x Pabs^0.255, within ~0.2 bar of steam tables)."""
    return (max(t_c, 1.0) / 100.0) ** (1 / 0.255) - 1.013


def theil_sen(x, y):
    """Median of pairwise slopes: one spike can't fake a trend."""
    x, y = np.asarray(x, float), np.asarray(y, float)
    i, j = np.triu_indices(len(x), 1)
    dx = x[j] - x[i]
    return float(np.median((y[j] - y[i])[dx != 0] / dx[dx != 0])) if (dx != 0).any() else 0.0


def minutes_left(margin, rate, min_rate):
    if margin <= 0:
        return 0.0
    return margin / rate / 60 if rate > min_rate else None


class Boiler:
    def __init__(self, spec, sensors, loops):
        self.spec, self.sensors = spec, sensors      # sensor id -> role (level, pressure, temperature)
        self.win = {sid: deque() for sid in sensors}
        self.learn = {sid: [] for sid in loops}      # 4-20 mA transmitters: first 10 min of jitter, for "plugged"
        self.jitter, self.faults = {}, {}
        self.seen, self.latched, self.held = set(), set(), {}
        self.first_ts = self.last_emit = None

    def ids(self, role):
        return [sid for sid, r in self.sensors.items() if r == role]


class ProcessGuard:
    def __init__(self, layout=None):
        from enershield.instrument import DeviceScreen
        layout = layout or plant()
        self.screen = DeviceScreen(layout)
        self.boilers = {}
        for z in layout["zones"]:
            for a in z["assets"]:
                if "boiler" in a:
                    sensors = {s["id"]: s["type"] for s in a["sensors"] if s["type"] in PLAUSIBLE}
                    loops = [s["id"] for s in a["sensors"] if s.get("model") == "loop-4-20" and s["type"] in ("level", "pressure")]
                    self.boilers[(z["id"], a["id"])] = Boiler(a["boiler"], sensors, loops)

    def ingest(self, r: Reading) -> list[Risk]:
        b = self.boilers.get((r.zone, r.asset))
        if b is None or r.sensor not in b.sensors or r.value is None or (r := self.screen.screen(r)) is None:
            return []
        b.first_ts = r.ts if b.first_ts is None else b.first_ts
        b.seen.add(r.sensor)
        lo, hi = PLAUSIBLE[b.sensors[r.sensor]]
        if r.quality == "bad" or not lo <= r.value <= hi:
            b.faults[r.sensor] = r.ts
        else:
            w = b.win[r.sensor]
            w.append((r.ts, r.value))
            while r.ts - w[0][0] >= TREND_S:
                w.popleft()
            if r.sensor in b.learn:
                ln = b.learn[r.sensor]
                ln.append((r.ts, r.value))
                if r.ts - ln[0][0] >= LEARN_S and len(ln) >= LEARN_S // 2:
                    b.jitter[r.sensor] = float(np.std(np.diff([v for _, v in ln])))
                    del b.learn[r.sensor]
        if len(b.seen) < len(b.sensors) and r.ts - b.first_ts < START_S:   # Unknown until every gauge spoke once
            return []
        if b.last_emit is not None and 0 <= r.ts - b.last_emit < 1:
            return []
        b.last_emit = r.ts
        return self.judge(r.zone, r.asset, b, r.ts)

    @staticmethod
    def gauge(b, sid, ts):
        pts = [(t, v) for t, v in b.win[sid] if 0 <= ts - t < TREND_S]
        recent = [v for t, v in pts if ts - t < AVG_S]
        if not recent or 0 <= ts - b.faults.get(sid, -1e18) < AVG_S:
            return {"status": "missing"}
        g = {"status": "ok", "avg": sum(recent) / len(recent), "pts": pts}
        if len(pts) >= 0.8 * FROZEN_S and max(v for _, v in pts) == min(v for _, v in pts):
            g.update(status="frozen", run_s=pts[-1][0] - pts[0][0] + 1)
        elif b.jitter.get(sid) and len(pts) >= 0.8 * FROZEN_S:
            ratio = float(np.std(np.diff([v for _, v in pts]))) / b.jitter[sid]
            if ratio < PLUG_RATIO:
                g.update(status="plugged", ratio=ratio)
        sub = pts[::max(1, len(pts) // 40)]
        g["slope"] = theil_sen([t for t, _ in sub], [v for _, v in sub]) if len(pts) >= 30 else 0.0
        return g

    def judge(self, zone, asset, b, ts):
        sp = b.spec
        g = {sid: self.gauge(b, sid, ts) for sid, role in b.sensors.items() if role in ("level", "pressure")}
        temps = [x for sid in b.ids("temperature") if (x := self.gauge(b, sid, ts))["status"] == "ok"]
        moving = {role: any(g[sid]["status"] == "ok" and len({v for _, v in g[sid]["pts"]}) >= 3 for sid in b.ids(role))
                  for role in ("level", "pressure")}
        for sid, x in g.items():                       # frozen or plugged only if it can't be real
            role = b.sensors[sid]
            if x["status"] in ("frozen", "plugged"):
                v = x["avg"]
                pinned = v <= sp["low_low_pct"] or v >= 99.5 if role == "level" else v <= 0
                if pinned or not moving["pressure" if role == "level" else "level"]:
                    x["status"] = "ok"
        ev = {"level": {}, "pressure": {}}
        for sid, x in sorted(g.items()):
            role = b.sensors[sid]
            if x["status"] == "frozen":
                ev[role][f"sensor_frozen:{sid}"] = x["run_s"]
            elif x["status"] == "plugged":
                ev[role][f"sensor_plugged:{sid}"] = round(x["ratio"], 2)
            elif x["status"] == "missing":
                ev[role][f"sensor_fault:{sid}"] = 1.0
        untrusted = any(ev.values())
        # a plugged line is a statistic: flagged, but its reading still counts when it is the worse one
        usable = lambda role: [g[sid] for sid in b.ids(role) if g[sid]["status"] in ("ok", "plugged")]   # noqa: E731
        trusted = {role: any(g[sid]["status"] == "ok" for sid in b.ids(role)) for role in ("level", "pressure")}
        out = []
        if ok := usable("level"):
            lv = min(ok, key=lambda x: x["avg"])
            lvl, low = lv["avg"], sp["low_low_pct"] + 0.4 * (sp["normal_pct"] - sp["low_low_pct"])
            # below normal and falling faster than 0.3 %/min (a swell settling back falls as fast, but no water is gone)
            ttl = minutes_left(lvl - sp["low_low_pct"], -lv["slope"], 0.005) if lvl < sp["normal_pct"] - SWELL_BAND_PCT else None
            score = max(ramp(max(0.0, sp["normal_pct"] - lvl), sp["normal_pct"] - low, sp["normal_pct"] - sp["low_low_pct"]),
                        1.0 if ttl == 0.0 else ramp(1 / ttl, 1 / 10, 1 / 2) if ttl else 0.0)
            if not trusted["level"]:
                score = max(0.5, score)
            if lvl <= sp["low_low_pct"]:
                b.latched.add("level")
            elif lvl >= sp["low_low_pct"] + 5:
                b.latched.discard("level")
            b.held["level"] = (score, lvl)
            ev["level"] |= {"level_pct": round(lvl, 1), "trend_pct_min": round(lv["slope"] * 60, 2)}
        else:
            score, ttl = max(0.5, b.held.get("level", (0.0,))[0]), None
        out.append(self.risk(zone, asset, b, "level", "low_water_level", score, ttl, ev["level"], untrusted, ts))

        ok = usable("pressure")
        hot = [t for t in temps if t["avg"] >= STEAM_MIN_C]          # a cold drum holds no saturated steam
        if ok or hot:
            implied = None
            if hot:
                t = max(hot, key=lambda x: x["avg"])
                pt = p_from_tsat(t["avg"])
                implied = {"avg": pt, "slope": t["slope"] * (p_from_tsat(t["avg"] + 0.5) - p_from_tsat(t["avg"] - 0.5))}
                ev["pressure"]["pressure_from_temperature_bar"] = round(pt, 2)
                for sid in b.ids("pressure"):
                    if g[sid]["status"] == "ok" and abs(g[sid]["avg"] - pt) > DISAGREE_BAR:
                        ev["pressure"][f"pressure_disagrees:{sid}"] = round(g[sid]["avg"] - pt, 2)
                if not trusted["pressure"] or any(abs(x["avg"] - pt) > DISAGREE_BAR for x in ok):
                    ok = ok + [implied]
            x = max(ok, key=lambda x: x["avg"])
            p, half = x["avg"], (sp["working_bar"] + sp["safety_valve_bar"]) / 2
            ttl = minutes_left(sp["safety_valve_bar"] - p, x["slope"], 0.05 / 60)
            score = max(ramp(max(0.0, p - sp["working_bar"]), half - sp["working_bar"], sp["safety_valve_bar"] - sp["working_bar"]),
                        1.0 if ttl == 0.0 else ramp(1 / ttl, 1 / 10, 1 / 2) if ttl else 0.0)
            if not trusted["pressure"]:          # the thermometer (or a plugged line) stands in: never "safe" on it
                score = max(0.5, score)
            # a thermometer a few degrees high must not make the zone Critical by itself, unless clearly past the valve
            if p >= sp["safety_valve_bar"] and (x is not implied or not trusted["pressure"]
                                                or p >= sp["safety_valve_bar"] + DISAGREE_BAR):
                b.latched.add("pressure")
            elif p <= half:
                b.latched.discard("pressure")
            b.held["pressure"] = (score, p)
            ev["pressure"] |= {"pressure_bar": round(p, 2), "trend_bar_min": round(x["slope"] * 60, 3)}
        else:
            score, ttl = max(0.5, b.held.get("pressure", (0.0,))[0]), None
        out.append(self.risk(zone, asset, b, "pressure", "overpressure", score, ttl, ev["pressure"], untrusted, ts))
        return out

    @staticmethod
    def risk(zone, asset, b, role, hazard, score, ttl, ev, untrusted, ts):
        if role in b.latched:
            lim = b.spec["low_low_pct"] if role == "level" else b.spec["safety_valve_bar"]
            score, ev = 1.0, ev | {"over_limit": lim}
        return Risk("processguard", zone, asset, (b.ids(role) or [role])[0], hazard, round(score, 3),
                    0.5 if untrusted else 0.9, ts, ttl_s=10, evidence=ev,
                    minutes_to_critical=None if ttl is None else round(ttl, 1))


# ---------------------------------------------------------------- evaluation
def scenario(labels, seconds, seed, params=None, warm=600):
    """Seconds from the fault to ProcessGuard's first alarm, to a PLAIN setpoint alarm on the same transmitter
    (level <= the LOW point or pressure >= halfway: what a fixed alarm would do) and to the hard limit."""
    from enershield.sim import Boiler as SimBoiler
    layout = plant()
    a = next(a for z in layout["zones"] for a in z["assets"] if a["id"] == "boiler-1")
    sp = a["boiler"]
    low, half = sp["low_low_pct"] + 0.4 * (sp["normal_pct"] - sp["low_low_pct"]), (sp["working_bar"] + sp["safety_valve_bar"]) / 2
    sim = SimBoiler("boiler-house", "boiler-1", {s["type"]: s["id"] for s in a["sensors"]}, np.random.default_rng(seed), sp)
    g = ProcessGuard(layout)
    out = dict.fromkeys(("first_alarm_s", "plain_alarm_s", "limit_s", "frozen_s", "disagree_s")) | {"alarms": 0, "limits": 0}
    for k in range(warm + seconds):
        if k == warm:
            for lab in labels:
                sim.apply(lab, params if lab.endswith(("creep", "rise", "drop")) else {})
        for r in sim.step(k):
            risks, t = g.ingest(r), k - warm
            if k < warm:
                continue
            if out["plain_alarm_s"] is None and (r.type == "level" and r.value <= low or r.type == "pressure" and r.value >= half):
                out["plain_alarm_s"] = t
            if not risks:
                continue
            keys = {key for x in risks for key in x.evidence}
            if any(x.score >= 0.5 for x in risks):
                out["alarms"] += 1
                out["first_alarm_s"] = t if out["first_alarm_s"] is None else out["first_alarm_s"]
            if "over_limit" in keys:
                out["limits"] += 1
                out["limit_s"] = t if out["limit_s"] is None else out["limit_s"]
            if out["frozen_s"] is None and any(key.startswith(("sensor_frozen:level", "sensor_fault:level")) for key in keys):
                out["frozen_s"] = t
            if out["disagree_s"] is None and any(key.startswith("pressure_disagrees:") for key in keys):
                out["disagree_s"] = t
    return out


def evaluate():
    med = lambda xs: int(np.median(xs)) if (xs := [x for x in xs if x is not None]) else None   # noqa: E731

    def summary(runs):
        return {"median_first_alarm_s": med([r["first_alarm_s"] for r in runs]),
                "median_plain_alarm_s": med([r["plain_alarm_s"] for r in runs]),
                "median_hard_limit_s": med([r["limit_s"] for r in runs]),
                "median_warning_before_limit_s": med([r["limit_s"] - r["first_alarm_s"] for r in runs
                                                      if r["limit_s"] is not None and r["first_alarm_s"] is not None])}
    seeds = range(5)
    res = {"feedwater_loss": summary([scenario(["boiler:feedwater_loss"], 1200, s) for s in seeds])}
    for v in (0.1, 0.3, 1.0):
        res[f"pressure_creep {v} bar/min"] = summary([scenario(["boiler:pressure_creep"], 1800, s, {"rate_bar_min": v}) for s in seeds])
    st = [scenario(["boiler:level_stuck", "boiler:feedwater_loss"], 1200, s) for s in seeds]
    res["frozen_level_gauge + feedwater_loss"] = {"median_flagged_s": med([r["frozen_s"] for r in st]),
                                                  "runs_flagged": f"{sum(r['frozen_s'] is not None for r in st)}/5",
                                                  "plain_alarm_fired": f"{sum(r['plain_alarm_s'] is not None for r in st)}/5"}
    sp = [scenario(["boiler:pressure_stuck", "boiler:pressure_creep"], 1800, s, {"rate_bar_min": 0.3}) for s in seeds]
    res["stuck_pressure_transmitter + creep 0.3"] = {
        "median_disagree_s": med([r["disagree_s"] for r in sp]), "median_first_alarm_s": med([r["first_alarm_s"] for r in sp]),
        "runs_alarmed": f"{sum(r['first_alarm_s'] is not None for r in sp)}/5",
        "plain_alarm_fired": f"{sum(r['plain_alarm_s'] is not None for r in sp)}/5"}
    res["load_steps_20min_x5 (not faults): alarm events"] = {
        f"{lab} {v}": sum(scenario([f"boiler:{lab}"], 1200, s, {"size": v})["alarms"] for s in seeds)
        for lab in ("load_rise", "load_drop") for v in (0.2, 0.4)}
    healthy = [scenario([], 4 * 3600, s) for s in seeds]
    res["healthy_4h_x5"] = {"alarm_events": sum(r["alarms"] for r in healthy), "limit_events": sum(r["limits"] for r in healthy)}
    return res


def run_live():
    g = ProcessGuard()
    mqtt = client("processguard", status=True)

    from enershield.messages import SensorHealth
    from enershield.trust import HealthBook
    book = HealthBook()                                  # the trust service's verdicts on this Guard's sensors

    def on_message(c, u, m):
        if m.topic.startswith("health/"):
            book.update(loads(SensorHealth, m.payload))
            return
        for risk in g.ingest(loads(Reading, m.payload)):
            c.publish(risk.topic, dumps(book.apply(risk)))
    mqtt.on_message = on_message
    mqtt.subscribe("health/#")
    for zone, asset in g.boilers:
        mqtt.subscribe(f"plant/{zone}/{asset}/#")
    print("processguard running", flush=True)
    while True:
        __import__("time").sleep(3600)


if __name__ == "__main__":
    if sys.argv[1:2] == ["evaluate"]:
        res = evaluate()
        Path("results").mkdir(exist_ok=True)
        Path("results/processguard.json").write_text(json.dumps(res, indent=2))
        print(json.dumps(res, indent=2))
    else:
        run_live()
