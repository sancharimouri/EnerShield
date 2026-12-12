"""The sensor PART between a machine and its reading, and the device checks every Guard makes first.

Instrumented wraps a simulated device: per reading it applies the part's faults, its transfer (a MEMS accelerometer
also reads gravity, clips at full scale and reads in LSB steps; a DS18B20 reads in 1/16 degC) and the diagnostics
its firmware would send (Reading.diag: MEMS self-test, 4-20 mA loop current, the reset reason after a restart).
Sensor faults (params override the defaults):
    selftest_fail       MEMS element damaged: output x gain, self-test fails                 (DC-coupled MEMS)
    detached            fell off / lies loose: vibration x coupling                           (vibration)
    mount_loose         magnet or stud loose: rocking gain + one-sided rattle impacts         (vibration)
    ct_open             CT lead off: ~0 A                                                     (current)
    ct_unclamped        split core not closed: x gain, phase shift, 3rd harmonic              (current)
    ct_both_conductors  clamped round live AND neutral: only the residual                     (current)
    ds18b20_reset85     the chip resets (bad pull-up or power): exactly 85.0 at random        (ds18b20)
    probe_off           contact probe fell off: relaxes to room temperature                   (temperature)
    mq_heater_fail      MQ heater open: raw output near zero                                  (gas_raw)
    cell_dead           electrochemical cell dead: reads 0 (clean air, for CO and H2S!)       (co, h2s, oxygen)
    loop_ne43           the transmitter signals a failure (NAMUR NE43: <= 3.6 mA)             (4-20 mA loops)
    impulse_plugged     impulse line blocked: the reading barely follows the process          (pressure, level, flow)
    voltage_lost        voltage sensor wire off: noise around 0 V                             (voltage)
    stuck               the reading freezes at its last value                                 (any)
    spike               random huge single-sample spikes                                      (any)
    node_brownout       the node's supply dips: nothing for 3 s, then a restart (a DS18B20 reads its power-on 85.0)

DeviceScreen, what the sensor's own firmware proves (deterministic, no statistics):
- a DS18B20's power-on 85.0 right after a reported restart is dropped (only that exact case, never two reads in a
  row: firmware repeating reset_reason can't hide a real 85.0);
- a 4-20 mA loop at an NE43 failure current (<= 3.6 or >= 21 mA) is quality bad, whatever the firmware said;
- a failed MEMS self-test marks the sensor's readings suspect until a later self-test passes. Never dropped: a weak
  element still shows real vibration.
Guards treat bad as no data (the last alarm holds, then No data) and suspect as judged but shown (confidence 0.5).
"""
import math

import numpy as np

# model -> (DC-coupled, full scale, LSB, power-on value)
PARTS = {"adxl345": (True, 16.0, 0.0039, None), "mpu6050": (True, 16.0, 16 / 32768, None),
         "ds18b20": (False, None, 0.0625, 85.0), "sct013": (False, None, None, None),
         "zmpt101b": (False, None, None, None), "mlx90614": (False, None, None, None), "mq2": (False, None, None, None),
         "ec-co": (False, None, None, None), "ec-h2s": (False, None, None, None), "ec-o2": (False, None, None, None),
         "loop-4-20": (False, None, None, None)}
LOOP_SPAN = {"pressure": (0.0, 25.0), "level": (0.0, 100.0), "flow": (0.0, 1000.0), "temperature": (0.0, 400.0),
             "flammable": (0.0, 100.0)}    # the receiver's scaling: 4 mA = lo, 20 mA = hi
SELFTEST_S, BROWNOUT_S, NE43 = 300, 3.0, (3.6, 21.0)
CURRENT = ("current", "current_waveform")


def _mount_loose(x, dc, p, fs, t, rng):
    y = x * (1 + p["depth"] * np.sin(2 * math.pi * 2.3 * (t + np.arange(len(x)) / fs)))   # rocks on its mount
    return y + p["rattle_g"] * (rng.random(len(x)) < p["rattle_prob"]), dc


def _ct_unclamped(x, dc, p, fs, t, rng):
    if len(x) == 1:
        return x * p["gain"], dc
    peak = max(float(np.abs(x).max()), 1e-9)
    return p["gain"] * np.roll(x + 0.1 * x ** 3 / peak ** 2, round(fs / 600)), dc     # 30 degrees at 50 Hz


def _probe_off(x, dc, p, fs, t, rng):
    start = p.setdefault("from", float(x[0]))
    return np.full_like(x, p["ambient_c"] + (start - p["ambient_c"]) * math.exp(-t / p["tau_s"])), dc


def _plugged(x, dc, p, fs, t, rng):
    y = p.get("y", float(x[0]))
    p["y"] = y + (float(x.mean()) - y) * (1 - math.exp(-len(x) / fs / p["tau_s"]))
    return p["y"] + rng.normal(0, 0.01, len(x)), dc


def _stuck(x, dc, p, fs, t, rng):
    p.setdefault("held", x.copy())
    return p["held"] if len(p["held"]) == len(x) else np.full_like(x, p["held"][-1]), dc


def _spike(x, dc, p, fs, t, rng):
    hit = rng.random(len(x)) < p["prob"]
    return np.where(hit, x + p["size"] * (np.abs(x).max() + 1) * rng.choice([-1, 1], len(x)), x), dc


# kind -> (applies to (sensor, part), default params, transform or None (handled after the transfer))
FAULTS = {
    "selftest_fail": (lambda s, m: bool(m and m[0]), {"gain": 0.1}, lambda x, dc, p, *_: (x * p["gain"], dc * p["gain"])),
    "detached": (lambda s, m: s["type"] == "vibration", {"coupling": 0.05, "g_after": 0.0},
                 lambda x, dc, p, *_: (x * p["coupling"], p["g_after"] if dc else 0.0)),
    "mount_loose": (lambda s, m: s["type"] == "vibration", {"depth": 0.5, "rattle_prob": 0.0005, "rattle_g": 2.0},
                    _mount_loose),
    "ct_open": (lambda s, m: s["type"] in CURRENT, {}, lambda x, dc, p, fs, t, rng: (rng.normal(0, 0.005, len(x)), dc)),
    "ct_unclamped": (lambda s, m: s["type"] in CURRENT, {"gain": 0.6}, _ct_unclamped),
    "ct_both_conductors": (lambda s, m: s["type"] in CURRENT, {"residual": 0.01},
                           lambda x, dc, p, *_: (x * p["residual"], dc)),
    "ds18b20_reset85": (lambda s, m: s.get("model") == "ds18b20", {"prob": 0.05}, None),
    "probe_off": (lambda s, m: s["type"] == "temperature", {"ambient_c": 30.0, "tau_s": 300.0}, _probe_off),
    "mq_heater_fail": (lambda s, m: s["type"] == "gas_raw", {"raw": 20.0},
                       lambda x, dc, p, fs, t, rng: (np.abs(rng.normal(p["raw"], 3.0, len(x))), dc)),
    "cell_dead": (lambda s, m: s["type"] in ("co", "h2s", "oxygen"), {}, lambda x, dc, *_: (x * 0.0, dc)),
    "loop_ne43": (lambda s, m: s.get("model") == "loop-4-20", {"ma": 3.5}, None),
    "impulse_plugged": (lambda s, m: s["type"] in ("pressure", "level", "flow"), {"tau_s": 60.0}, _plugged),
    "voltage_lost": (lambda s, m: s["type"] == "voltage_waveform", {},
                     lambda x, dc, p, fs, t, rng: (rng.normal(0, 0.5, len(x)), dc)),
    "stuck": (lambda s, m: True, {}, _stuck),
    "spike": (lambda s, m: True, {"prob": 0.001, "size": 8.0}, _spike),
    "node_brownout": (lambda s, m: s.get("node") is not None, {}, None),
}


class Instrumented:
    """A simulated device seen through its sensor parts. Same apply/step as the device it wraps."""

    def __init__(self, dev, layout, rng, gravity_g=1.0):
        self.dev, self.layout, self.rng, self.gravity_g = dev, layout, rng, gravity_g   # layout: sensor id -> dict
        self.faults = {}                    # sensor -> kind -> params (+ start, duration)
        self.reset, self.selftest = set(), {}
        self.zone, self.asset = dev.zone, dev.asset

    def apply(self, label, params=None, duration_s=None):
        if label == "clear":                # clear means everything on this device, sensor faults included
            self.end_all()
        return self.dev.apply(label, params, duration_s)

    def fault(self, sensor, kind, params=None, duration_s=None):
        """Starts a sensor fault; returns why it can't, or None."""
        s = self.layout.get(sensor)
        if s is None or kind not in FAULTS:
            return f"no sensor {sensor} on this device, or unknown fault {kind}"
        applies, defaults, _ = FAULTS[kind]
        if not applies(s, PARTS.get(s.get("model"))):
            return f"{kind} does not apply to {sensor} ({s['type']}, model {s.get('model') or 'not set'})"
        if set(params or {}) - set(defaults) or any(v < 0 for v in (params or {}).values()):
            return f"{kind}: bad params {params} (allowed, >= 0: {sorted(defaults)})"
        dur = BROWNOUT_S if duration_s is None and kind == "node_brownout" else duration_s
        self.faults.setdefault(sensor, {})[kind] = {**defaults, **(params or {}), "start": None, "dur": dur}
        return None

    def end_all(self):
        self.reset |= {sid for sid, kinds in self.faults.items() if "node_brownout" in kinds}
        self.faults.clear()

    def step(self, ts):
        for sid, kinds in self.faults.items():
            for kind, p in list(kinds.items()):
                if p["start"] is None:
                    p["start"] = ts
                elif p["dur"] is not None and ts >= p["start"] + p["dur"]:
                    del kinds[kind]
                    if kind == "node_brownout":
                        self.reset.add(sid)
        self.faults = {sid: k for sid, k in self.faults.items() if k}
        return [o for r in self.dev.step(ts) if (o := self.reading(r)) is not None]

    def reading(self, r):
        s = self.layout.get(r.sensor)
        if s is None:
            return r
        m, faults = PARTS.get(s.get("model")), self.faults.get(r.sensor, {})
        if "node_brownout" in faults:
            return None
        reset = r.sensor in self.reset
        self.reset.discard(r.sensor)
        if not faults and not reset and s.get("model") != "loop-4-20" and not (m and (m[0] or m[1] or m[2])):
            return r
        wave = r.values is not None
        x = np.asarray(r.values if wave else [r.value], float)
        fs = r.fs if wave else 1.0
        dc = self.gravity_g if m and m[0] else 0.0
        for kind, p in faults.items():
            if FAULTS[kind][2] is not None:
                x, dc = FAULTS[kind][2](x, dc, p, fs, r.ts - p["start"], self.rng)
        x = x + dc
        if m and m[1]:
            x = np.clip(x, -m[1], m[1])
        if m and m[2]:
            x = np.round(x / m[2]) * m[2]
        diag = {}
        if "ds18b20_reset85" in faults and self.rng.random() < faults["ds18b20_reset85"]["prob"]:
            x = np.full_like(x, 85.0)
        if m and m[0] and (r.sensor not in self.selftest or r.ts - self.selftest[r.sensor] >= SELFTEST_S):
            self.selftest[r.sensor] = r.ts
            diag["self_test_passed"] = "selftest_fail" not in faults
        if s.get("model") == "loop-4-20" and r.type in LOOP_SPAN:
            lo, hi = LOOP_SPAN[r.type]
            if "loop_ne43" in faults:
                ma = faults["loop_ne43"]["ma"]
                x = np.full_like(x, lo + (ma - 4) / 16 * (hi - lo))     # what the receiver makes of it
                if not NE43[0] < ma < NE43[1]:
                    r.quality = "bad"           # the transmitter itself says the value is invalid
            else:
                ma = float(np.clip(4 + 16 * (x.mean() - lo) / (hi - lo), 3.8, 20.5))   # the NE43 saturation band
            diag["loop_ma"] = round(ma, 3)
        if reset:
            diag["reset_reason"] = "brownout"
            if m and m[3] is not None:
                x = np.full_like(x, m[3])
        if wave:
            r.values = x.round(4).tolist()
        else:
            r.value = round(float(x[0]), 4)
        r.diag = diag or None
        return r


class DeviceScreen:
    """Applies the device's own proof to each reading before a Guard judges it (see the module doc)."""

    def __init__(self, layout):
        self.por = {(z["id"], a["id"], s["id"]): PARTS[s["model"]][3] for z in layout["zones"] for a in z["assets"]
                    for s in a.get("sensors", []) if PARTS.get(s.get("model"), (None,) * 4)[3] is not None}
        self.failed, self.restarted = set(), set()

    def screen(self, r):
        key, d = (r.zone, r.asset, r.sensor), r.diag or {}
        after_reset = key in self.restarted
        (self.restarted.add if d.get("reset_reason") else self.restarted.discard)(key)
        if d.get("reset_reason") and not after_reset and r.value is not None and r.value == self.por.get(key):
            return None                                 # the register's power-on content, not a temperature
        if d.get("self_test_passed") is False:
            self.failed.add(key)
        elif d.get("self_test_passed"):
            self.failed.discard(key)
        if d.get("loop_ma") is not None and not NE43[0] < d["loop_ma"] < NE43[1]:
            r.quality = "bad"
        if key in self.failed and r.quality == "good":
            r.quality = "suspect"
        return r
