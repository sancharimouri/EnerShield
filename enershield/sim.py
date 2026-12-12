"""Virtual sensors: they replay real recordings and simple physics models over MQTT, the same messages real
ESP32 sensor nodes would send. Faults can be injected live, or played as a looping demo tour.

    python -m enershield.sim fetch                    download the datasets into data/
    python -m enershield.sim run [--speed 2] [--tour] run every device in plant.json
    python -m enershield.sim inject motor-1 inner_race_014 [--param depth=0.4] [--duration 30]
    python -m enershield.sim inject motor-1 clear
    python -m enershield.sim inject boiler-1 --sensor level-1 --sensor-fault loop_ne43 [--duration 60]
    python -m enershield.sim inject --node boiler-1-node --sensor-fault node_brownout [--duration 3]
Every device is seen through its sensor parts (enershield/instrument.py, which lists the sensor faults).

Devices (each one is an asset in plant.json; a label goes to every device of that asset that knows it):
    motor-1 vibration    real CWRU bearing recordings: normal, inner_race_*, ball_*, outer_race_*
    motor-1 temperature  winding temperature: motor:fan_failure, motor:overload (load_pct)
    motor-1 run state    runs 240 s, stops 60 s: run:stop, run:start
    panel-2              230 V / 50 Hz supply, IEEE 1159 events: pq:sag (depth), pq:swell (magnitude),
                         pq:interruption, pq:harmonics (thd), pq:flicker (depth, hz), pq:transient,
                         load:overload (factor), load:short_circuit, load:inrush (peak_x_rated), load:arc,
                         load:leakage (milliamps), load:hot_joint (deg_c)
    air-node-1           room model + real MQ2 readings: air:solvent_leak (pct_lel), air:co_buildup (ppm),
                         air:h2s_release (ppm), air:o2_depletion (pct), air:smoke (ug_m3), air:heat (deg_c, rh)
    boiler-1             PI-controlled boiler: boiler:feedwater_loss, boiler:pressure_creep (rate_bar_min),
                         boiler:load_rise / load_drop (size), boiler:level_stuck, boiler:pressure_stuck
"""
import argparse
import csv
import json
import math
import queue
import time
import urllib.request
from pathlib import Path

import numpy as np

from enershield.messages import Reading, client, dumps, plant

DATA = Path("data")
CWRU_FILES = {"normal": 97, "inner_race_007": 105, "inner_race_014": 169, "inner_race_021": 209,
              "ball_007": 118, "ball_014": 185, "ball_021": 222, "outer_race_007": 130, "outer_race_021": 234}
# outer_race_014 (file 197) is left out: it shows no outer-race signature.
CWRU_URL = "https://engineering.case.edu/sites/default/files/{}.mat"
GAS_URL = ("https://data.mendeley.com/public-files/datasets/zkwgkjkjn9/files/"
           "717d82f4-2c24-4ad5-8f11-cc73ba405cd0/file_downloaded")
GAS_CSV = DATA / "multimodal-gas" / "Gas_Sensors_Measurements.csv"
CWRU_FS = 12000


def fetch():
    files = {DATA / "cwru" / f"{n}.mat": CWRU_URL.format(n) for n in (*CWRU_FILES.values(), 98, 99, 100)}
    for dest, url in {**files, GAS_CSV: GAS_URL}.items():
        if dest.exists():
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        print("downloading", dest)
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})   # Mendeley refuses urllib's default
        with urllib.request.urlopen(req, timeout=120) as r:
            dest.write_bytes(r.read())


def load_cwru(label: str) -> np.ndarray:
    """Drive-end acceleration (g) at 12 kHz. The normal files are really 48 kHz: read as 12 kHz they would
    compress every frequency 4x, and a model would 'detect faults' from that artefact alone."""
    import scipy.io
    from scipy.signal import resample_poly
    n = CWRU_FILES.get(label) or {"normal_1hp": 98, "normal_2hp": 99, "normal_3hp": 100}[label]
    x = np.asarray(scipy.io.loadmat(DATA / "cwru" / f"{n}.mat")[f"X{n:03d}_DE_time"], dtype=np.float64).ravel()
    return resample_poly(x, CWRU_FS, 48000) if n in (97, 98, 99, 100) else x


def split(x: np.ndarray):
    """(train, test): first 70 % trains models, last 30 % is what the simulator plays. They never overlap."""
    cut = int(len(x) * 0.7)
    return x[:cut], x[cut:]


def load_mq() -> dict[str, list[int]]:
    out = {}
    with open(GAS_CSV) as f:
        for r in csv.DictReader(f):
            out.setdefault(r["Gas"], []).append(int(r["MQ2"]))
    return out


class Device:
    """Holds the injected events of one simulated machine. Time unit: one step = one second."""
    labels: dict = {}                  # label -> default params

    def __init__(self, zone, asset, sensors, rng):
        self.zone, self.asset, self.sensors, self.rng = zone, asset, sensors, rng   # sensors: role -> sensor id
        self.events: dict[str, dict] = {}
        self.ends: dict[str, int] = {}
        self.n = 0

    def apply(self, label, params=None, duration_s=None) -> bool:
        if label == "clear":
            self.events.clear()
            self.ends.clear()
            return True
        if label not in self.labels:
            return False
        self.events[label] = {**self.labels[label], **(params or {})}
        self.ends.pop(label, None)
        if duration_s:
            self.ends[label] = self.n + max(1, round(duration_s))
        return True

    def expire(self):
        for label, end in list(self.ends.items()):
            if self.n >= end:
                del self.ends[label]
                self.events.pop(label, None)

    def reading(self, role, ts, **kw):
        typ = role.split(":")[0]                         # "voltage_waveform:L1" -> one phase's voltage sensor
        return Reading(self.zone, self.asset, self.sensors[role], typ, UNITS.get(typ, ""), ts, **kw)


UNITS = {"vibration": "g", "temperature": "degC", "run_state": "bool", "voltage_waveform": "V",
         "current_waveform": "A", "residual_current": "A", "flammable": "%LEL", "co": "ppm", "h2s": "ppm",
         "oxygen": "%", "pm25": "ug/m3", "humidity": "%", "gas_raw": "adc", "pressure": "bar", "level": "%"}
RANGE = {"level": (0, 100), "humidity": (0, 100), "flammable": (0, 100), "oxygen": (0, 100), "pressure": (-1, 400)}


def clip(role, v):
    lo, hi = RANGE.get(role, (0, 1e9))
    return min(max(v, lo), hi)


class Vibration(Device):
    """Endless replay of CWRU recordings. Every switch and loop seam blends over 50 ms: an abrupt splice makes a
    click a model could learn as a shortcut. Fluctuations blend at constant power, means linearly."""
    labels = {k: {} for k in CWRU_FILES}

    def __init__(self, zone, asset, sensors, rng, signals=None, xfade_s=0.05):
        super().__init__(zone, asset, sensors, rng)
        # healthy = the held-out pieces of the 1-3 HP recordings in a row (9 s): the 0 HP one holds only 1.5 s, and
        # looped that short it scored 0.5-0.6 (a false alarm on the floor map); 1-3 HP looped stay below 0.5
        self.signals = signals or {k: split(load_cwru(k))[1] for k in CWRU_FILES} | {
            "normal": np.concatenate([split(load_cwru(k))[1] for k in ("normal_1hp", "normal_2hp", "normal_3hp")])}
        self.k = round(xfade_s * CWRU_FS)
        w = np.linspace(0, 1, self.k)
        self.w, self.fade_in, self.fade_out = w, np.sin(w * np.pi / 2), np.cos(w * np.pi / 2)
        self.label, self.sig, self.pos, self.buf = "normal", self.signals["normal"], 0, np.empty(0)

    def blend(self, old, new):
        mo, mn = old.mean(), new.mean()
        return self.fade_out * (old - mo) + self.fade_in * (new - mn) + (1 - self.w) * mo + self.w * mn

    def apply(self, label, params=None, duration_s=None):
        if label not in self.labels and label != "clear":
            return False
        label = "normal" if label == "clear" else label
        if label != self.label:
            nxt = np.concatenate([self.buf, self.sig[(self.pos + np.arange(self.k)) % len(self.sig)]])[:self.k]
            self.label, self.sig = label, self.signals[label]
            self.buf, self.pos = self.blend(nxt, self.sig[:self.k]), self.k
        return True

    def chunk(self, n):
        out, filled, end = np.empty(n), 0, len(self.sig) - self.k     # the last k samples are the loop seam
        while filled < n:
            if len(self.buf):
                take = min(n - filled, len(self.buf))
                out[filled:filled + take], self.buf = self.buf[:take], self.buf[take:]
            elif self.pos >= end:
                self.buf, self.pos = self.blend(self.sig[end:], self.sig[:self.k]), self.k
                continue
            else:
                take = min(n - filled, end - self.pos)
                out[filled:filled + take] = self.sig[self.pos:self.pos + take]
                self.pos += take
            filled += take
        return out

    running = staticmethod(lambda: True)                 # build() ties it to the motor's run contact

    def step(self, ts):
        self.n += 1
        x = self.chunk(CWRU_FS) if self.running() else self.rng.normal(0, 0.004, CWRU_FS)   # stopped: sensor noise
        return [self.reading("vibration", ts, fs=CWRU_FS, values=x.round(5).tolist())]


class MotorThermal(Device):
    """Winding temperature, first-order: settles at 35 degC + 80 K x load^2 x cooling, time constant 15 min.
    A healthy motor at 75 % load sits near 80 degC; a lost fan multiplies the rise by 2.5. It also reports the motor's
    current (a CT, 1 s RMS): 20 A x load while running, near zero while stopped."""
    labels = {"motor:fan_failure": {}, "motor:overload": {"load_pct": 130.0}}
    running = staticmethod(lambda: True)                 # build() ties it to the motor's run contact

    def __init__(self, *a):
        super().__init__(*a)
        self.temp = 35 + 80 * 0.75 ** 2

    def step(self, ts):
        self.expire()
        on = self.running()
        load = self.events.get("motor:overload", {}).get("load_pct", 75) / 100 if on else 0.0
        cooling = 2.5 if "motor:fan_failure" in self.events else 1.0
        self.temp += (35 + 80 * load ** 2 * cooling - self.temp) * (1 - math.exp(-1 / 900))
        self.n += 1
        out = [self.reading("temperature", ts, value=round(self.temp + float(self.rng.normal(0, 0.2)), 2))]
        if "current" in self.sensors:
            amps = 20 * load * (1 + float(self.rng.normal(0, 0.01))) if on else abs(float(self.rng.normal(0, 0.02)))
            out.append(self.reading("current", ts, value=round(amps, 3)))
        return out


class RunState(Device):
    """1 = running. The conveyor runs 240 s, stops 60 s; VisionGuard arms a camera's danger zone from it."""
    labels = {"run:stop": {}, "run:start": {}}
    value = 1.0

    def step(self, ts):
        self.expire()
        self.value = 0.0 if "run:stop" in self.events else 1.0 if "run:start" in self.events else float(self.n % 300 < 240)
        self.n += 1
        return [self.reading("run_state", ts, value=self.value)]


class Panel(Device):
    """230 V / 50 Hz panel: voltage and current waveforms, residual current and temperature, one consistent picture
    per second (a sag shows on both; a short trips the breaker). The healthy supply is real, not ideal: 3rd/5th
    harmonics (THD ~2.5 %), +-0.3 Hz drift, ~45 dB noise. Events are timed in samples.
    3-phase when the sensors name phases (roles "voltage_waveform:L1", "current_waveform:N"): phases 120 degrees
    apart, any event takes `phase` (1-3) to hit one phase only, plus pq:unbalance (drop: one phase's voltage falls by
    this fraction) and load:neutral (amps of 3rd-harmonic current per phase: triplens add up in the neutral).
    load:limited_short: a short on a current-limited source (inverter, UPS): the voltage collapses while the current
    is held at limit_x x rated, then the source trips."""
    labels = {"load:limited_short": {"limit_x": 1.5}, "pq:unbalance": {"drop": 0.1}, "load:neutral": {"amps": 10.0},
              "pq:sag": {"depth": 0.5}, "pq:swell": {"magnitude": 1.3}, "pq:interruption": {},
              "pq:harmonics": {"thd": 0.12}, "pq:flicker": {"depth": 0.03, "hz": 8.8}, "pq:transient": {},
              "load:overload": {"factor": 1.3}, "load:short_circuit": {}, "load:inrush": {"peak_x_rated": 2.4},
              "load:arc": {}, "load:leakage": {"milliamps": 40.0}, "load:hot_joint": {"deg_c": 45.0}}
    default_s = {"pq:sag": 0.1, "pq:swell": 0.1, "pq:interruption": 0.2, "pq:transient": 0.01,
                 "load:short_circuit": 0.06, "load:inrush": 0.4, "load:limited_short": 10.0}
    THREE_ONLY = {"pq:unbalance", "load:neutral"}
    LOAD, PF = 0.4, 0.5                # normal load 40 % of rated; lagging power-factor angle (rad)

    def __init__(self, zone, asset, sensors, rng, fs=10000, nominal_v=230, line_hz=50, rated_a=63):
        super().__init__(zone, asset, sensors, rng)
        self.fs, self.vpk, self.f0, self.f, self.rated = fs, nominal_v * 2 ** 0.5, line_hz, line_hz, rated_a
        self.list = []                 # [label, params, start sample, end sample or None]
        self.phase, self.tripped = 0.0, False
        self.bg = rng.uniform(0, 2 * np.pi, 2)
        self.temp, self.joint = 35 + 30 * self.LOAD ** 2, 0.0
        self.three = [p for p in ("L1", "L2", "L3") if f"voltage_waveform:{p}" in sensors]

    def apply(self, label, params=None, duration_s=None, offset_s=0.0):
        if label == "clear":
            self.list, self.tripped = [], False
            return True
        if label not in self.labels or (label in self.THREE_ONLY or "phase" in (params or {})) and not self.three:
            return False
        start = self.n + round(offset_s * self.fs)
        dur = duration_s or self.default_s.get(label)
        self.list.append([label, {**self.labels[label], **(params or {})}, start,
                          None if dur is None else start + max(1, round(dur * self.fs))])
        return True

    def step(self, ts):
        N, fs = int(self.fs), self.fs
        k = self.n + np.arange(N)
        live = lambda e: (k >= e[2]) & ((k < e[3]) if e[3] is not None else True)      # noqa: E731
        self.f = float(np.clip(self.f + self.rng.normal(0, 0.02), self.f0 - 0.3, self.f0 + 0.3))
        theta = self.phase + 2 * np.pi * self.f * np.arange(N) / fs
        self.phase = float((self.phase + 2 * np.pi * self.f * N / fs) % (2 * np.pi))
        residual = abs(self.rng.normal(0.0005, 0.0003)) + sum(
            e[1]["milliamps"] / 1000 for e in self.list if e[0] == "load:leakage" and live(e).any())
        trip_at = next((e[3] for e in self.list if e[0] in ("load:short_circuit", "load:limited_short")
                        and e[3] is not None and self.n <= e[3] <= self.n + N), None)
        self.tripped |= trip_at is not None
        out, total = [], 0
        for j, ph in enumerate(self.three or [None]):
            v, i = self.wave(k, theta - 2 * np.pi * j / 3, trip_at, live, j)
            total = total + i
            sfx = f":{ph}" if ph else ""
            out += [self.reading("voltage_waveform" + sfx, ts, fs=fs, values=np.clip(v, -1500, 1500).round(2).tolist()),
                    self.reading("current_waveform" + sfx, ts, fs=fs, values=np.clip(i, -10000, 10000).round(3).tolist())]
            if j == 0:
                first = i
        if "current_waveform:N" in self.sensors:         # Kirchhoff: the neutral carries what the phases don't cancel
            out.append(self.reading("current_waveform:N", ts, fs=fs, values=np.clip(total, -10000, 10000).round(3).tolist()))
        i = first
        self.list = [e for e in self.list if e[3] is None or e[3] > self.n + N]
        self.n += N
        out.append(self.reading("residual_current", ts, value=round(float(residual), 5)))
        if "temperature" in self.sensors:
            load = float(np.sqrt(np.mean(i ** 2))) / self.rated
            self.temp += (35 + 30 * min(load, 3.0) ** 2 - self.temp) * (1 - np.exp(-1 / 900))
            joint = sum(e[1]["deg_c"] for e in self.list if e[0] == "load:hot_joint" and live(e).any())
            self.joint += (joint - self.joint) * (1 - np.exp(-1 / 120))
            out.append(self.reading("temperature", ts, value=round(self.temp + self.joint + float(self.rng.normal(0, 0.2)), 2)))
        return out

    def wave(self, k, theta, trip_at, live, j=0):
        N, fs = len(k), self.fs
        v_amp, i_amp = np.ones(N), np.full(N, self.LOAD)
        v_extra = 0.02 * np.sin(3 * theta + self.bg[0]) + 0.015 * np.sin(5 * theta + self.bg[1])
        i_extra = 0.05 * np.sin(5 * (theta - self.PF))
        arc = np.zeros(N, dtype=bool)
        for label, p, start, end in self.list:
            m = live([label, p, start, end])
            if not m.any() or self.three and "phase" in p and int(p["phase"]) != j + 1:
                continue
            if label == "pq:sag":
                v_amp[m] *= p["depth"]; i_amp[m] *= p["depth"]
            elif label == "pq:swell":
                v_amp[m] *= p["magnitude"]; i_amp[m] *= p["magnitude"]
            elif label == "pq:interruption":
                v_amp[m] *= 0.02; i_amp[m] = 0.0
            elif label == "pq:harmonics":                     # 7th, 9th, 11th, 13th, equal shares of the THD
                v_extra = v_extra + m * sum(p["thd"] / 2 * np.sin(h * theta) for h in (7, 9, 11, 13))
            elif label == "pq:flicker":
                v_amp[m] *= 1 + p["depth"] * np.sin(2 * np.pi * p["hz"] * k[m] / fs)
            elif label == "pq:transient" and 0 <= start - self.n < N:   # one 3.5 kHz ringing burst
                s0 = start - self.n
                b = np.arange(min(40, N - s0))
                v_extra[s0:s0 + len(b)] += 0.5 * np.sin(2 * np.pi * 3500 * b / fs) * np.exp(-b / 8)
            elif label == "load:overload":
                i_amp[m] *= p["factor"] / self.LOAD
            elif label == "load:short_circuit":
                i_amp[m] = 20.0; v_amp[m] *= 0.3
            elif label == "load:inrush":                      # motor start: near locked-rotor current, then falls
                run_up = end - start if end is not None else int(0.4 * fs)
                held = np.clip(1.0 - (k[m] - start) / run_up, 0.0, 1.0) ** 0.25
                i_amp[m] *= 1 + (p["peak_x_rated"] / self.LOAD - 1) * held
            elif label == "load:arc":
                arc |= m
            elif label == "load:limited_short":              # the inverter holds the current at its limit
                v_amp[m] *= 0.05; i_amp[m] = p["limit_x"]
            elif label == "pq:unbalance" and j + 1 == int(p.get("phase", 1)):
                v_amp[m] *= 1 - p["drop"]
            elif label == "load:neutral":                    # 3rd harmonic: 3 x 120 degrees = 360, the phases add up
                i_extra = i_extra + m * p["amps"] / (self.rated * self.LOAD) * np.sin(3 * (theta - self.PF))
        if self.tripped:
            off = k >= (trip_at if trip_at is not None else self.n)
            v_amp[off] *= 0.02; i_amp[off] = 0.0
        v = self.vpk * v_amp * (np.sin(theta) + v_extra) + self.rng.normal(0, 1.3, N)
        ipk = self.rated * 2 ** 0.5
        i = ipk * i_amp * (np.sin(theta - self.PF) + i_extra)
        if arc.any():                                        # series arc: flat shoulders at zero crossings + HF
            flat = arc & (np.abs(np.sin(theta - self.PF)) < 0.25)
            i[flat] = 0.0
            hot = arc & ~flat
            i[hot] += self.rng.normal(0, 0.04 * ipk * self.LOAD, hot.sum())
        return v, i + self.rng.normal(0, 0.05, N)


class Air(Device):
    """A well-mixed room: each gas moves toward its target with time constant volume / airflow (300 s: a ~50 m3
    store at ~12 air changes an hour), so leaks build up and clear like real ones. The MQ2 channel replays real
    readings (MultimodalGasData): NoGas normally, Mixture with solvent vapour, Smoke with smoke."""
    BASE = {"flammable": 0.0, "co": 2.0, "h2s": 0.0, "oxygen": 20.9, "pm25": 60.0, "temperature": 26.0, "humidity": 50.0}
    NOISE = {"flammable": 0.3, "co": 1.0, "h2s": 0.2, "oxygen": 0.05, "pm25": 4.0, "temperature": 0.2, "humidity": 1.0}
    labels = {"air:solvent_leak": {"pct_lel": 25.0}, "air:co_buildup": {"ppm": 120.0}, "air:h2s_release": {"ppm": 20.0},
              "air:o2_depletion": {"pct": 17.5}, "air:smoke": {"ug_m3": 800.0}, "air:heat": {"deg_c": 38.0, "rh": 75.0}}

    def __init__(self, zone, asset, sensors, rng, mq=None, tau_s=300.0):
        super().__init__(zone, asset, sensors, rng)
        self.mq = mq or load_mq()
        self.cursor = {k: int(rng.integers(len(v))) for k, v in self.mq.items()}
        self.c, self.tau = dict(self.BASE), tau_s

    def target(self):
        t, e = dict(self.BASE), self.events
        t["flammable"] += e.get("air:solvent_leak", {}).get("pct_lel", 0)
        t["co"] += e.get("air:co_buildup", {}).get("ppm", 0)
        t["h2s"] += e.get("air:h2s_release", {}).get("ppm", 0)
        t["oxygen"] += e["air:o2_depletion"]["pct"] - self.BASE["oxygen"] if "air:o2_depletion" in e else 0
        t["pm25"] += e.get("air:smoke", {}).get("ug_m3", 0)
        if "air:heat" in e:
            t["temperature"], t["humidity"] = e["air:heat"]["deg_c"], e["air:heat"]["rh"]
        return t

    def step(self, ts):
        self.expire()
        a, target = 1 - math.exp(-1 / self.tau), self.target()
        for g in self.c:
            self.c[g] += (target[g] - self.c[g]) * a
        out = []
        for role in self.sensors:
            if role == "gas_raw":
                cls = "Smoke" if self.c["pm25"] - 60 > 150 else "Mixture" if self.c["flammable"] > 2 else "NoGas"
                self.cursor[cls] = (self.cursor[cls] + 1) % len(self.mq[cls])
                value = float(self.mq[cls][self.cursor[cls]])
            else:
                value = clip(role, self.c[role] + float(self.rng.normal(0, self.NOISE[role])))
            out.append(self.reading(role, ts, value=round(value, 3)))
        self.n += 1
        return out


class Boiler(Device):
    """Small steam boiler, lumped physics: enough to show what precedes Indian boiler accidents (low water while
    firing continues, pressure creeping to the safety valve, a stuck gauge nobody noticed).
    Level and pressure each follow a PI controller. The gauge glass swells when steam demand jumps (bubbles grow)
    and the controller sees the shown level, so it is fooled the classic way. Losing feedwater empties 62 % -> 25 %
    in ~10 min; a stuck burner adds ~0.3 bar/min. The safety valve lifts at its set pressure + 3 %."""
    labels = {"boiler:feedwater_loss": {}, "boiler:pressure_creep": {"rate_bar_min": 0.3}, "boiler:level_stuck": {},
              "boiler:pressure_stuck": {}, "boiler:load_rise": {"size": 0.3}, "boiler:load_drop": {"size": 0.3}}
    NOISE = {"level": 0.5, "pressure": 0.03, "temperature": 0.3}

    def __init__(self, zone, asset, sensors, rng, spec):
        super().__init__(zone, asset, sensors, rng)
        self.spec = spec
        self.level, self.p = spec["normal_pct"], spec["working_bar"]
        self.i_level = self.i_p = self.walk = 0.0
        self.steam_avg = self.frozen = self.p_stuck = None

    def apply(self, label, params=None, duration_s=None):
        if label == "clear":
            self.frozen = self.p_stuck = None
        return super().apply(label, params, duration_s)

    def step(self, ts):
        self.expire()
        if "boiler:level_stuck" not in self.events:
            self.frozen = None
        if "boiler:pressure_stuck" not in self.events:
            self.p_stuck = None
        e, s = self.events, self.spec
        self.walk = float(np.clip(self.walk + self.rng.normal(0, 0.003), -0.1, 0.1))
        steam = 0.6 + 0.1 * math.sin(2 * math.pi * self.n / 86400) + self.walk
        steam = max(steam + e.get("boiler:load_rise", {}).get("size", 0) - e.get("boiler:load_drop", {}).get("size", 0), 0.05)
        self.steam_avg = steam if self.steam_avg is None else self.steam_avg + (steam - self.steam_avg) / 60
        shown = float(np.clip(self.level + 25 * (steam - self.steam_avg), 0, 100))
        e_l, e_p = s["normal_pct"] - shown, s["working_bar"] - self.p
        self.i_level = float(np.clip(self.i_level + e_l, -50, 50))
        self.i_p = float(np.clip(self.i_p + e_p, -50, 50))
        feed = 0.0 if "boiler:feedwater_loss" in e else float(np.clip(steam + 0.08 * e_l + 0.002 * self.i_level, 0, 2))
        fire = float(np.clip(steam + 0.6 * e_p + 0.01 * self.i_p, 0, 2))
        if "boiler:pressure_creep" in e:
            fire = steam + e["boiler:pressure_creep"]["rate_bar_min"] / 60 / 0.05
        self.level = float(np.clip(self.level + 0.103 * (feed - steam), 0, 100))
        self.p = min(float(np.clip(self.p + 0.05 * (fire - steam), 0, 30)), s["safety_valve_bar"] * 1.03)
        shown = float(np.clip(self.level + 25 * (steam - self.steam_avg), 0, 100))
        true = {"level": shown, "pressure": self.p, "temperature": 100.0 * max(self.p + 1.013, 0.05) ** 0.255}
        if "boiler:level_stuck" in e and self.frozen is None:
            self.frozen = round(self.level + self.rng.normal(0, self.NOISE["level"]), 2)
        if "boiler:pressure_stuck" in e and self.p_stuck is None:
            self.p_stuck = self.p
        if self.p_stuck is not None:
            true["pressure"] = self.p_stuck          # the sensing element is stuck, its electronics still add noise
        out = []
        for role in self.sensors:
            v = self.frozen if role == "level" and self.frozen is not None else true[role] + self.rng.normal(0, self.NOISE[role])
            out.append(self.reading(role, ts, value=round(clip(role, float(v)), 3)))
        self.n += 1
        return out


def build(seed=42):
    """Every simulated device in plant.json, each seen through its sensor parts."""
    from enershield.instrument import Instrumented
    parts = np.random.default_rng(seed + 1)
    return [Instrumented(d, {s["id"]: s for z in plant()["zones"] for a in z["assets"] if a["id"] == d.asset
                             for s in a["sensors"]}, np.random.default_rng(parts.integers(2 ** 32))) for d in devices(seed)]


def devices(seed=42) -> list[Device]:
    rng = np.random.default_rng(seed)
    sub = lambda: np.random.default_rng(rng.integers(2 ** 32))     # noqa: E731
    devices = []
    for z in plant()["zones"]:
        for a in z["assets"]:
            by_type = {s["type"]: s["id"] for s in a["sensors"]}
            pick = lambda *types: {t: by_type[t] for t in types if t in by_type}   # noqa: E731
            if a["kind"] == "motor":
                vib, th = Vibration(z["id"], a["id"], pick("vibration"), sub()), MotorThermal(z["id"], a["id"], pick("temperature", "current"), sub())
                rs = RunState(z["id"], a["id"], pick("run_state"), sub())
                vib.running = th.running = lambda rs=rs: rs.value >= 0.5     # one machine: it stops as a whole
                devices += [vib, th, rs]
            elif a["kind"] == "panel":
                roles = {s["type"] + (f":{s['phase']}" if s.get("phase") else ""): s["id"] for s in a["sensors"]}
                devices.append(Panel(z["id"], a["id"], roles, sub(), fs=a.get("fs", 10000),
                                     nominal_v=a["nominal_voltage_v"], line_hz=a["line_hz"], rated_a=a["rated_current_a"]))
            elif a["kind"] == "air_monitor":
                devices.append(Air(z["id"], a["id"], pick(*Air.BASE, "gas_raw"), sub()))
            elif a["kind"] == "boiler":
                devices.append(Boiler(z["id"], a["id"], pick("level", "pressure", "temperature"), sub(), a["boiler"]))
    return devices


TOUR = [   # (seconds into the loop, asset, label[, size]): faults in every zone, each long enough to alarm, then cleared.
    # Measured first alarm: bearing 4 s, arc 0 s, solvent leak 50 % LEL 71 s, feedwater loss 90 s, hot joint 133 s,
    # pressure creep 53 s, leakage 1 s. Each zone's first fault is its Inject button (120 s). One gas fault per loop:
    # the room takes minutes to air out (the zone is Normal again at about 380 s).
    # Not here: motor winding heat (fan failure, overload) takes many minutes; play it, and CO, from the console.
    (0, "motor-1", "clear"), (0, "panel-2", "clear"), (0, "air-node-1", "clear"), (0, "boiler-1", "clear"),
    (30, "motor-1", "inner_race_014"), (40, "panel-2", "load:arc"), (90, "air-node-1", "air:solvent_leak", {"pct_lel": 50.0}),
    (100, "panel-2", "clear"), (150, "motor-1", "clear"), (150, "boiler-1", "boiler:feedwater_loss"),
    (220, "air-node-1", "clear"), (270, "panel-2", "load:hot_joint"), (300, "boiler-1", "clear"),
    (360, "boiler-1", "boiler:pressure_creep"), (420, "panel-2", "clear"), (450, "panel-2", "load:leakage"),
    (470, "boiler-1", "clear"), (510, "panel-2", "clear"),
]
TOUR_S = 540


def run(speed=1.0, tour=False, seed=42):
    devices = build(seed)
    inbox = queue.Queue()
    mqtt = client("sim", status=True)
    mqtt.on_message = lambda c, u, m: inbox.put(json.loads(m.payload))
    mqtt.subscribe("sim/cmd", qos=1)
    t0, start = time.monotonic(), time.time()
    print(f"simulating {len(devices)} devices at {speed}x; inject with: python -m enershield.sim inject ASSET LABEL", flush=True)
    for n in range(10 ** 9):
        commands = [(t[1], t[2], {"params": t[3]} if len(t) > 3 else None) for t in TOUR if tour and n % TOUR_S == t[0]]
        while not inbox.empty():
            c = inbox.get()
            commands.append((c["asset"], c["label"], c))
        for asset, label, c in commands:
            if c and c.get("sensor_fault"):
                print(f"[{n}s] {sensor_fault(devices, c)}", flush=True)
                continue
            took = [d.apply(label, (c or {}).get("params"), (c or {}).get("duration_s"))
                    for d in devices if d.asset == asset]
            print(f"[{n}s] {asset} {label}" + ("" if any(took) else "  (unknown asset or label, ignored)"), flush=True)
        for d in devices:
            for r in d.step(start + n):
                mqtt.publish(r.topic, dumps(r))
        time.sleep(max(0.0, t0 + (n + 1) / speed - time.monotonic()))


def sensor_fault(devices, c):
    """A sensor fault on one sensor, or (with node) on every sensor wired to that node."""
    kind, params, dur = c["sensor_fault"], c.get("params") or {}, c.get("duration_s")
    if c.get("node"):
        hit = [(d, sid) for d in devices for sid, s in d.layout.items()
               if s.get("node") == c["node"] and sid in d.dev.sensors.values()]
        errs = [d.fault(sid, kind, params, dur) for d, sid in hit]
        return f"node {c['node']}: {kind} on {len(hit)} sensors" + ("" if hit and not any(errs) else f"  ({[e for e in errs if e] or 'no such node'})")
    if kind == "clear":
        for d in devices:
            if d.asset == c["asset"]:
                d.end_all()
        return f"{c['asset']}: sensor faults cleared"
    errs = [d.fault(c["sensor"], kind, params, dur) for d in devices if d.asset == c["asset"] and c["sensor"] in d.layout
            and c["sensor"] in d.dev.sensors.values()]
    return f"{c['asset']}/{c['sensor']}: {kind}" + ("" if errs and not any(errs) else f"  ({errs or 'no such sensor'})")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("fetch")
    r = sub.add_parser("run")
    r.add_argument("--speed", type=float, default=1.0)
    r.add_argument("--tour", action="store_true", help="loop a demo tour of faults through every zone")
    i = sub.add_parser("inject")
    i.add_argument("asset", nargs="?")
    i.add_argument("label", nargs="?", help="a fault label, or 'clear'")
    i.add_argument("--sensor")
    i.add_argument("--sensor-fault", help="a sensor fault (enershield/instrument.py), or 'clear'")
    i.add_argument("--node", help="every sensor on this node (node_brownout)")
    i.add_argument("--param", action="append", default=[], help="name=value")
    i.add_argument("--duration", type=float)
    a = ap.parse_args()
    if a.cmd == "fetch":
        fetch()
    elif a.cmd == "run":
        run(a.speed, a.tour)
    else:
        params = {k: float(v) for k, v in (p.split("=", 1) for p in a.param)}
        c = client("sim-inject")
        if not (a.node or a.asset and (a.label or a.sensor_fault)):
            ap.error("inject needs ASSET LABEL, ASSET --sensor S --sensor-fault KIND, or --node N --sensor-fault KIND")
        c.publish("sim/cmd", json.dumps({"asset": a.asset, "label": a.label, "params": params, "duration_s": a.duration,
                                         "sensor": a.sensor, "sensor_fault": a.sensor_fault, "node": a.node}),
                  qos=1).wait_for_publish(5)
        c.disconnect()


if __name__ == "__main__":
    main()
