"""ElectroGuard: power quality and electrical faults on a panel, from its voltage and current waveforms.

Rules come from the standards (no training); each is scored so 0.5 = the standard's threshold:
    voltage_sag          one-cycle RMS < 0.9 of nominal (IEEE 1159; full at 0.1)
    supply_interruption  one-cycle RMS < 0.1 of nominal
    voltage_swell        one-cycle RMS > 1.1 of nominal (full at 1.8)
    flicker              Pst >= 1 (IEC 61000-4-15 flickermeter: lamp flicker people notice; full at 3), once 10 s of
                         steady data exist; seconds with a sag or swell are left out (IEC 61000-4-30); sensor noise
                         is taken out of Pst, and a noisy sensor raises the bar instead of silencing it
    harmonics            voltage THD over 8 % on the 10-minute average, or 12 % on the 3 s average (IEEE 519)
    voltage_transient    a short burst that rises above the wave's own cycle-to-cycle noise, at least 0.2 of the peak,
                         after which the wave returns to its earlier shape (smaller blips happen all day)
    short_circuit        half-cycle current > 5x rated while the voltage collapses below 0.8 (a motor start does not)
    electrical_overload  thermal image of the cable/motor, like a class-10 overload relay: 1.3x rated for minutes
                         alarms, a 6x motor start for 6 s does not
    arc_fault            series arc: flat current at the zero crossings, high-frequency noise, uneven cycles
    earth_leakage        residual current > 15 mA (full at 30 mA, where an RCD trips)
    panel_overheating    panel temperature > 70 degC (full at 90), PVC insulation's limit: loose joints start panel fires
    phase_imbalance      3-phase: voltage unbalance |V2|/|V1| over 3 s > 2 % (EN 50160; full at 5 %), or a reversed
                         phase sequence; on a panel feeding one 3-phase motor ("motor": true) also a lost phase
                         (single-phasing: a blown fuse) or current unbalance over 15 %
    the neutral          3-phase: the neutral CT (or L1+L2+L3 when there is none) gets the same thermal overload model:
                         triplen harmonics from computers and LED drivers add up in the neutral, which has no breaker
A short on a current-limited source (inverter, UPS: only ~1.1-2x rated): the current jumps as the voltage vanishes
(>= 1.15x the load 3 s before, and >= +0.2x rated). That is short_circuit 1.0, held while the voltage stays gone and the
current raised (5 s through lost readings, 60 s at most: a source trips a short within seconds).
Sensor checks (physics, so a healthy supply can't trip them), as sensor_suspect:<kind> evidence at confidence 0.5:
    stuck                    almost no swing around a steady offset: mains has no DC. Not judged.
    saturated                5+ equal samples at a frame extreme beyond the nominal peak (an ADC at its limit). Still
                             judged, but it under-reads: with a voltage collapse it is short_circuit 0.5 at least.
    no_voltage_with_current  no voltage for 2 frames while the same conductor carries an ordinary load (0.1-2x
                             rated): a lost voltage sensor, not a power cut (no current) or a bolted fault (huge
                             current). That voltage is then not judged; its view goes silent (No data, never safe).
A channel that stops arriving doesn't hold the others back: after 1.5 s the rest are judged at confidence 0.5.
One opinion per sensor: each phase's voltage (power quality) and current (load faults), residual, temperature, the
neutral, and "phase-balance" for the cross-phase rules. Daily summary per panel (worst THD, Pst and unbalance, alarm
episodes per hazard): logs/pq-daily.jsonl, written when the panel's next UTC day starts.

    python -m enershield.electroguard run
    python -m enershield.electroguard evaluate    -> results/electroguard.json
"""
import json
import math
import sys
from collections import deque
from functools import cache
from pathlib import Path

import numpy as np
from scipy.signal import bilinear, butter, lfilter, lfilter_zi, sosfilt, sosfilt_zi, sosfiltfilt, welch

from enershield.messages import Reading, Risk, client, dumps, loads, plant

TAIL_CYCLES, SETTLE_S, MIN_TRANSIENT = 9, 0.12, 0.2
WAVES, VUF_LIMIT, CLIP_RUN, NOVOLT_FRAMES = ("voltage_waveform", "current_waveform"), 0.02, 5, 2
RISE_X, PRE_FAULT_S, HOLD_S, LIMITED_MAX_S, GAP_S, LATE_S = 1.15, 3, 5, 60, 1.5, 1.5
PQ_WORST = ("thd", "pst", "voltage_unbalance_pct", "current_unbalance_pct")
K_NO_TRIP, K_TRIP = 1.05, 1.2
TAU_S = 10 / math.log(7.2 ** 2 / (7.2 ** 2 - K_TRIP ** 2))   # class 10: 7.2x rated trips in 10 s from cold
CAUSAL = ["short_circuit", "arc_fault", "electrical_overload", "supply_interruption", "voltage_sag", "voltage_swell",
          "voltage_transient", "harmonics", "flicker"]
VIEWS = {"voltage_waveform": ("supply_interruption", "voltage_sag", "voltage_swell", "voltage_transient", "harmonics",
                              "flicker"),
         "current_waveform": ("short_circuit", "arc_fault", "electrical_overload"),
         "residual_current": ("earth_leakage",), "temperature": ("panel_overheating",)}


def ramp(x, threshold, full):
    """0.5 at the threshold, 1.0 at full, linear in between and below it (0..1)."""
    return max(0.0, 0.5 * x / threshold) if x <= threshold else min(1.0, 0.5 + 0.5 * (x - threshold) / (full - threshold))


# ---------------------------------------------------------------- waveform maths (IEC 61000-4-30 style)
def spectrum(x, fs, pad=8):
    return np.fft.rfftfreq(len(x) * pad, 1 / fs), np.abs(np.fft.rfft((x - x.mean()) * np.hanning(len(x)), len(x) * pad))


def peak(fr, mag, f, half_width):
    """(interpolated frequency, magnitude) of the largest peak within f +- half_width."""
    idx = np.flatnonzero((fr >= f - half_width) & (fr <= f + half_width))
    if len(idx) == 0:
        return f, 0.0
    i = idx[np.argmax(mag[idx])]
    if 0 < i < len(mag) - 1 and mag[i] > 0:
        a, b, c = np.log(mag[i - 1:i + 2] + 1e-30)
        d = 0.5 * (a - c) / (a - 2 * b + c) if a - 2 * b + c != 0 else 0.0
        return float(fr[i] + d * (fr[1] - fr[0])), float(mag[i])
    return float(fr[i]), float(mag[i])


def frequency(x, fs, f0=50.0):
    """The real line frequency (India's grid drifts 49.5-50.5 Hz), so drift can't fake a sag or harmonics."""
    f, m = peak(*spectrum(x, fs), f0, 2.0)
    return f if m > 0 else f0


def half_cycle_rms(x, fs, f0=50.0):
    """One-cycle RMS refreshed every half cycle: the quantity IEEE 1159's sag/swell limits are defined on."""
    n = fs / frequency(x, fs, f0)
    w = int(round(n))
    starts = np.round(np.arange(int((len(x) - w) // (n / 2)) + 2) * n / 2).astype(int)
    starts = starts[starts + w <= len(x)]
    cs = np.concatenate([[0.0], np.cumsum(np.asarray(x, float) ** 2)])
    return np.sqrt(np.maximum(cs[starts + w] - cs[starts], 0.0) / w)


def thd(x, fs, f0=50.0):
    fr, mag = spectrum(x, fs)
    f, v1 = peak(fr, mag, f0, 2.0)
    hs = [peak(fr, mag, h * f, 0.6)[1] for h in range(2, 41) if h * f < fs / 2 - 1]
    return float(np.sqrt(np.sum(np.square(hs))) / v1) if v1 > 0 else 0.0


def fundamental_peak(x, fs, f0):
    return 2 * peak(*spectrum(x, fs, pad=1), f0, 2.0)[1] / np.sum(np.hanning(len(x)))


def highpass(x, fs, cutoff):
    return np.zeros_like(x) if cutoff >= fs / 2 else sosfiltfilt(butter(4, cutoff, btype="high", fs=fs, output="sos"), x)


def cycle_residual(x, fs, f0):
    """x(t) - x(t - one cycle): the steady wave and all its harmonics cancel, a transient survives."""
    f = frequency(x, fs, f0)
    n = np.arange(len(x), dtype=float)
    return (x - np.interp(n - fs / f, n, x))[int(np.ceil(fs / f)):], f


def cycle_harmonics(seg, fs, f):
    t = np.arange(len(seg)) / fs
    return np.array([abs(np.mean(seg * np.exp(-2j * np.pi * h * f * t))) * 2 for h in range(1, 16) if h * f < fs / 2])


def returns_to_shape(x, fs, f, at_s):
    """After a transient the wave returns to its earlier shape; after a step (sag, swell) it stays different."""
    T = fs / f
    n2 = int(round(2 * T))
    b_end, a_start = int(at_s * fs) - n2, int((at_s + SETTLE_S) * fs)
    if b_end - n2 < 0 or a_start + n2 > len(x):
        return True
    before, after = cycle_harmonics(x[b_end - n2:b_end], fs, f), cycle_harmonics(x[a_start:a_start + n2], fs, f)
    return True if before[0] <= 0 else bool(np.sqrt(np.sum((after - before) ** 2)) / before[0] < 0.05)


def transient_burst(x, fs, f0, exclude_s=(), judge_from_s=0.0, judge_to_s=np.inf):
    """ratio = burst peak / wave peak (how big); burstiness = loudest 2 ms over the median 2 ms (how localised)."""
    r, f = cycle_residual(x, fs, f0)
    n = max(1, int(0.002 * fs))
    m = len(r) // n
    env = np.sqrt(np.mean(r[:m * n].reshape(m, n) ** 2, axis=1))
    v1 = fundamental_peak(x, fs, f)
    t_win = (len(x) - len(r) + np.arange(m) * n) / fs
    keep = (t_win >= judge_from_s) & (t_win <= judge_to_s)
    for t_ex in exclude_s:                       # a sag's own step edges are the sag rule's business
        keep &= np.abs(t_win - t_ex) > 0.05
    if not keep.any():
        return {"ratio": 0.0, "burstiness": 0.0, "at_s": 0.0, "returns": True}
    med = float(np.median(env))
    j = int(np.flatnonzero(keep)[np.argmax(env[keep])])
    near = np.abs(r[max(0, (j - 1) * n):(j + 2) * n])
    return {"ratio": float(near.max() / v1) if v1 > 0 and len(near) else 0.0,
            "burstiness": float(env[j] / med) if med > 0 else 0.0,
            "at_s": float(t_win[j]), "returns": returns_to_shape(x, fs, f, float(t_win[j]))}


def is_resize(x, fs, f0, at_s):
    """Is the burst a change of the 50 Hz wave's size (sag, swell) rather than a ringing transient? In a sag the
    cycle residual is the earlier wave scaled, so it follows the wave; a 300-900 Hz ringing does not."""
    f = frequency(x, fs, f0)
    T = int(round(fs / f))
    lo, hi = max(T, int((at_s - 1.5 / f) * fs)), min(len(x), int((at_s + 1.5 / f) * fs))
    if hi - lo < T // 2:
        return False
    now, before = x[lo:hi], x[lo - T:hi - T]
    r, ref = now - before, np.abs(now) + np.abs(before)
    big = np.abs(r) > 0.3 * np.abs(r).max()
    if big.sum() < 4 or not ref[big].any():
        return False
    return bool(np.corrcoef(np.abs(r[big]), ref[big])[0, 1] > 0.7)


def arc_signs(i, fs, f0):
    a, rms = fundamental_peak(i, fs, f0), float(np.sqrt(np.mean(i ** 2)))
    if a <= 0 or rms <= 0:
        return 0.0, 0.0, 0.0
    r, _ = cycle_residual(i, fs, f0)
    return (float(np.mean(np.abs(i) < 0.05 * a)), float(np.sqrt(np.mean(highpass(i, fs, 2000.0) ** 2)) / rms),
            float(np.sqrt(np.mean(r ** 2)) / rms))


# ---------------------------------------------------------------- flickermeter (IEC 61000-4-15, 230 V lamp)
class Flickermeter:
    """Voltage -> squaring demodulator -> lamp-eye filter -> 300 ms brain memory -> Pinst; Pst from its percentiles.
    Scaled so 8.8 Hz modulation of 0.25 % gives a Pinst peak of 1 (the standard's calibration point).
    ponytail: digital approximation, within ~10 % of the standard's test points; not a certified instrument."""

    def __init__(self, fs_in, gain=None):
        self.dec = max(1, int(round(fs_in / 400.0)))
        self.fs = fs_in / self.dec
        self.lp = butter(6, 35.0, fs=fs_in, output="sos")
        self.hp = butter(1, 0.05, btype="high", fs=self.fs)
        k, lam = 1.74802, 2 * np.pi * 4.05981
        w1, w2, w3, w4 = (2 * np.pi * f for f in (9.15494, 2.27979, 1.22535, 21.9))
        self.w = bilinear(np.polymul([k * w1, 0.0], [1 / w2, 1.0]),
                          np.polymul([1.0, 2 * lam, w1 ** 2], np.polymul([1 / w3, 1.0], [1 / w4, 1.0])), self.fs)
        a = np.exp(-1 / (0.3 * self.fs))
        self.brain = ([1 - a], [1, -a])
        self.norm_a = np.exp(-1 / (27.3 * self.fs))
        self.gain = gain if gain is not None else calibration_gain(fs_in)
        self.z_lp = self.z_hp = self.norm = None
        self.pinst = np.zeros(int(600 * self.fs))      # the last 10 minutes
        self.count, self.seen_s, self.phase = 0, 0.0, 0

    def feed(self, v):
        sq = np.asarray(v, float) ** 2
        if self.z_lp is None:
            self.z_lp = sosfilt_zi(self.lp) * sq.mean()
        lp, self.z_lp = sosfilt(self.lp, sq, zi=self.z_lp)
        d = lp[(self.dec - self.phase) % self.dec::self.dec]
        self.phase = (self.phase + len(sq)) % self.dec
        if not len(d):
            return np.empty(0)
        out = np.empty(len(d))
        for j, x in enumerate(d):                       # slow mean of v^2 (27.3 s): per-unit input
            self.norm = x if self.norm is None else self.norm_a * self.norm + (1 - self.norm_a) * x
            out[j] = x / self.norm if self.norm > 0 else 0.0
        if self.z_hp is None:
            self.z_hp = lfilter_zi(*self.hp) * out[0]
            self.z_w, self.z_brain = np.zeros(max(len(self.w[0]), len(self.w[1])) - 1), np.zeros(1)
        y, self.z_hp = lfilter(*self.hp, out, zi=self.z_hp)
        y, self.z_w = lfilter(*self.w, y, zi=self.z_w)
        p, self.z_brain = lfilter(*self.brain, y ** 2, zi=self.z_brain)
        p = self.gain * p
        settled = p[int(max(0.0, 3.0 - self.seen_s) * self.fs):]       # filter start-up is not counted
        self.seen_s += len(p) / self.fs
        if n := len(settled):
            idx = (self.count + np.arange(n)) % len(self.pinst)
            self.pinst[idx[-len(self.pinst):]] = settled[-len(self.pinst):]
            self.count += n
        return settled

    def pst(self):
        if self.count < 10 * self.fs:
            return None
        xs = [0.1, 0.7, 1, 1.5, 2.2, 3, 4, 6, 8, 10, 13, 17, 30, 50, 80]
        P = dict(zip(xs, np.percentile(self.pinst[:min(self.count, len(self.pinst))], [100 - x for x in xs])))
        return float(np.sqrt(max(0.0, 0.0314 * P[0.1] + 0.0525 * np.mean([P[0.7], P[1], P[1.5]])
                                 + 0.0657 * np.mean([P[2.2], P[3], P[4]]) + 0.28 * np.mean([P[6], P[8], P[10], P[13], P[17]])
                                 + 0.08 * np.mean([P[30], P[50], P[80]]))))


@cache
def calibration_gain(fs_in):
    m = Flickermeter(fs_in, gain=1.0)
    t = np.arange(int(fs_in * 12)) / fs_in
    v = 230 * np.sqrt(2) * (1 + 0.25 / 200 * np.sin(2 * np.pi * 8.8 * t)) * np.sin(2 * np.pi * 50 * t)
    p = np.concatenate([m.feed(f) for f in np.split(v, 12)])
    return 1.0 / float(p[-int(4 * m.fs):].max())


def noise_rms(x, fs):
    """White sensor noise, from the median power above 2.5 kHz where a supply has no content."""
    if fs < 6250:
        return None
    f, pxx = welch(np.asarray(x, float), fs=fs, nperseg=min(len(x), 1024))
    return float(np.sqrt(np.median(pxx[f > 2500]) / np.log(2) * fs / 2))


@cache
def noise_pst_per_unit(fs_in):
    """Pst that white noise of relative RMS 1 reads on this flickermeter (it grows linearly with the noise)."""
    rng, m = np.random.default_rng(0), Flickermeter(fs_in)
    t = np.arange(int(fs_in)) / fs_in
    for _ in range(20):
        m.feed(230 * np.sqrt(2) * np.sin(2 * np.pi * 50 * t) + rng.normal(0, 2.3, len(t)))
    return float(m.pst()) / 0.01


# ---------------------------------------------------------------- the guard
class Panel:
    def __init__(self, a):
        self.v_nom, self.f0, self.rated = a["nominal_voltage_v"], a["line_hz"], a["rated_current_a"]
        self.tail, self.tail_ts, self.open_run = None, None, {}
        self.thd_hist, self.theta = [], None
        self.flicker, self.flag_until, self.noise = None, -1, deque(maxlen=60)
        self.latest = {}                         # scalar sensor type -> (ts, value)
        self.waves = {}                          # ts -> {(type, phase): Reading}
        self.novolt, self.pre_i, self.limited, self.v_gone = 0, None, None, None   # the sensor checks, per conductor
        self.vuf = deque()                       # (ts, unbalance) for the 3 s value


def phasor(x, fs, f):
    """The fundamental's complex amplitude over whole cycles."""
    n = int(len(x) // (fs / f) * (fs / f))
    return 2 / n * np.sum(x[:n] * np.exp(-2j * np.pi * f * np.arange(n) / fs))


def longest_run(mask):
    idx = np.flatnonzero(mask)
    return int(max(len(r) for r in np.split(idx, np.flatnonzero(np.diff(idx) > 1) + 1))) if idx.size else 0


class ElectroGuard:
    def __init__(self, layout=None):
        from enershield.instrument import DeviceScreen
        layout = layout or plant()
        self.screen = DeviceScreen(layout)
        self.panels, self.cfg, self.ch, self.cond = {}, {}, {}, {}
        self.days, self.pq_log = {}, None                # daily power-quality summary (run_live sets the file)
        for z in layout["zones"]:
            for a in z["assets"]:
                if a["kind"] == "panel":
                    key = (z["id"], a["id"])
                    self.panels[key], self.cfg[key] = Panel(a), a
                    self.ch[key] = {s["id"]: (s["type"], s.get("phase")) for s in a["sensors"]}

    def state(self, key, ph):
        """One conductor's state: the panel itself when single-phase."""
        return self.panels[key] if ph is None else self.cond.setdefault((key, ph), Panel(self.cfg[key]))

    def ingest(self, r: Reading) -> list[Risk]:
        """A second is judged once all its waveforms are in (the latest residual current and temperature are judged
        with it); a channel later than 1.5 s doesn't hold the rest back."""
        key = (r.zone, r.asset)
        p, ch = self.panels.get(key), self.ch.get(key, {})
        if p is None or r.sensor not in ch:
            return []
        typ, ph = ch[r.sensor]
        if r.values is None:
            if (r := self.screen.screen(r)) and r.quality != "bad" and r.value is not None:   # bad or power-on: a gap
                p.latest[typ] = (r.ts, r.value)
            return []
        out = []
        for t in sorted(t for t in p.waves if t < r.ts - LATE_S):  # a channel went silent: judge what came
            out += self.views(key, t, self.judge_all(key, t, p.waves.pop(t)), complete=False)
        w = p.waves.setdefault(r.ts, {})
        w[(typ, ph)] = r
        if {k for k in ch.values() if k[0] in WAVES} <= set(w):
            del p.waves[r.ts]
            p.waves = {t: x for t, x in p.waves.items() if t > r.ts}
            out += self.views(key, r.ts, self.judge_all(key, r.ts, w))
        return out

    def views(self, key, ts, per, complete=True):
        """per: sensor -> (findings, notes, doubtful). One Risk per sensor: its worst finding, the cause first."""
        out = []
        for sensor, (found, notes, doubtful) in per.items():
            if not found:
                continue
            h, s, ev = max(found, key=lambda f: (f[1], -CAUSAL.index(f[0]) if f[0] in CAUSAL else 0))
            ev = dict(ev) | notes
            minutes = ev.pop("_minutes", None)
            out.append(Risk("electroguard", *key, sensor, h, round(s, 4), 0.9 if complete and not doubtful else 0.5,
                            ts, ttl_s=10, evidence=ev, minutes_to_critical=minutes))
        self.daily(key, ts, out)
        return out

    def daily(self, key, ts, risks):
        """Worst THD/Pst/unbalance and alarm episodes per hazard, one line per panel per UTC day."""
        from datetime import datetime, timezone
        day = datetime.fromtimestamp(ts, timezone.utc).date().isoformat()
        d = self.days.get(key)
        if d is not None and d["day"] != day:
            self.write_day(self.days.pop(key))
            d = None
        if d is None:
            d = self.days[key] = {"day": day, "zone": key[0], "asset": key[1], "worst": {}, "episodes": {}, "_on": set()}
        for r in risks:
            for k in PQ_WORST:
                if k in r.evidence:
                    d["worst"][k] = max(d["worst"].get(k, r.evidence[k]), r.evidence[k])
            if r.score >= 0.5 and (r.sensor, r.hazard) not in d["_on"]:
                d["episodes"][r.hazard] = d["episodes"].get(r.hazard, 0) + 1
            d["_on"] = {x for x in d["_on"] if x[0] != r.sensor} | ({(r.sensor, r.hazard)} if r.score >= 0.5 else set())

    def write_day(self, d):
        if self.pq_log:
            Path(self.pq_log).parent.mkdir(parents=True, exist_ok=True)
            with open(self.pq_log, "a") as f:
                f.write(json.dumps({k: v for k, v in d.items() if k != "_on"}) + "\n")

    def judge_all(self, key, ts, w):
        """Every finding for this second, by the sensor it belongs to."""
        p, ch = self.panels[key], self.ch[key]
        sid = {v: k for k, v in ch.items()}
        per = {}
        probs = self.problems(key, w, ts)
        three = any(ph for _, ph in ch.values())

        def put(k, found, ph=None):
            name = sid.get(k, k[0])
            f, notes, doubtful = per.setdefault(name, ([], {}, False))
            tag = {f"phase:{ph}": 1.0} if three and ph else {}
            f += [(h, sc, ev | tag) for h, sc, ev in found]
            if k in probs:
                notes[f"sensor_suspect:{probs[k]}"] = 1.0
                # a current clipped above rated still proves a large current: only other problems cost confidence
                per[name] = (f, notes, doubtful or not (k[0] == "current_waveform" and probs[k] == "saturated"))
        for k in probs:
            put(k, [])
        volts = {ph: r for (t, ph), r in w.items() if t == "voltage_waveform" and probs.get((t, ph)) not in
                 ("stuck", "no_voltage_with_current")}
        currents = {ph: r for (t, ph), r in w.items() if t == "current_waveform" and probs.get((t, ph)) != "stuck"}
        los = {}
        for ph, vr in sorted(volts.items(), key=lambda kv: str(kv[0])):
            found = []
            los[ph] = self.voltage(self.state(key, ph), np.asarray(vr.values, float), vr.fs, ts, found)
            put(("voltage_waveform", ph), found, ph)
        for t, ph in ch.values():
            if t == "voltage_waveform" and ph not in volts:
                self.state(key, ph).open_run.clear()       # a missing voltage breaks any run in progress
        for ph, ir in sorted(currents.items(), key=lambda kv: str(kv[0])):
            found = []
            lo = los.get(ph, min(los.values()) if three and los and ph != "N" else None)
            self.current(self.state(key, ph), np.asarray(ir.values, float), ir.fs, lo, found, neutral=ph == "N")
            st = self.state(key, ph)
            if probs.get(("current_waveform", ph)) == "saturated" and lo is not None and lo < 0.8:
                found.append(("short_circuit", 0.5, {"min_rms_pu": round(lo, 3)}))    # a clipped ADC under-reads
            if st.limited:                                  # a short the source holds to ~1-2x rated
                found.append(("short_circuit", 1.0, {"current_rise_x": round(st.limited[0], 2),
                                                      "pre_fault_current_x_rated": round(st.limited[1], 2)}))
            put(("current_waveform", ph), found, ph)
        same = lambda rs: len(rs) == 3 and len({(r.ts, r.fs, len(r.values)) for r in rs.values()}) == 1   # noqa: E731
        three_i = {ph: r for ph, r in currents.items() if ph in ("L1", "L2", "L3")}
        if three and ("current_waveform", "N") not in sid and same(three_i):
            found = []                                      # Kirchhoff: the neutral is L1 + L2 + L3
            n = sum(np.asarray(r.values, float) for r in three_i.values())
            self.current(self.state(key, "N"), n, three_i["L1"].fs, None, found, neutral=True)
            put(("neutral", None), found)
        if three:
            found = []
            self.unbalance(p, {ph: r for ph, r in volts.items() if ph != "N"}, ts, found)
            if self.cfg[key].get("motor") and same(three_i):
                self.motor_phases(p, three_i, found)
            if found:
                put(("phase-balance", None), found)
        if (res := p.latest.get("residual_current")) and abs(ts - res[0]) <= 30:
            put(("residual_current", None), [("earth_leakage", ramp(res[1] * 1000, 15.0, 30.0), {"residual_mA": round(res[1] * 1000, 2)})])
        if (t := p.latest.get("temperature")) and abs(ts - t[0]) <= 30:
            put(("temperature", None), [("panel_overheating", ramp(t[1], 70.0, 90.0), {"panel_c": t[1]})])
        seen = {k: v for _, notes, _ in per.values() for k, v in notes.items()}
        return {name: (f, seen | notes, d) for name, (f, notes, d) in per.items()}   # every view says what's suspect

    def problems(self, key, w, ts):
        """(type, phase) -> stuck / saturated / no_voltage_with_current, for channels that can't be right. Also
        follows each conductor's current-limited short."""
        p, out, rms = self.panels[key], {}, {}
        for k, rd in w.items():
            x = np.asarray(rd.values, float)
            pk = (p.v_nom if k[0] == "voltage_waveform" else p.rated) * math.sqrt(2)
            rms[k] = float(np.sqrt(np.mean(x ** 2)))
            if np.ptp(x) < 0.02 * pk and abs(float(x.mean())) > 0.05 * pk:
                out[k] = "stuck"
            elif any(abs(e) >= pk and longest_run(x == e) >= CLIP_RUN for e in (x.max(), x.min())):
                out[k] = "saturated"
        level = {}
        for (t, ph), rd in w.items():
            if t == "current_waveform" and (t, ph) not in out:
                hc = half_cycle_rms(np.asarray(rd.values, float), rd.fs, p.f0) / p.rated
                level[ph] = (float(np.median(hc)), float(hc.min()), float(hc.max())) if hc.size else None
        vph = {ph for t, ph in rms if t == "voltage_waveform"}
        for ph in {ph for t, ph in self.ch[key].values() if t == "voltage_waveform"} - vph:
            st = self.state(key, ph)
            st.novolt = 0                                   # no voltage reading: "in a row" starts again
            if st.limited and level.get(ph) and level[ph][0] >= max(0.1, RISE_X * st.limited[1]):
                st.limited = (*st.limited[:2], ts, st.limited[3])    # the current alone keeps confirming it
        for ph in {ph for t, ph in self.ch[key].values()}:
            st = self.state(key, ph)
            if st.limited and (ts - st.limited[2] > HOLD_S or ts - st.limited[3] > LIMITED_MAX_S):
                st.limited = None                           # unconfirmed too long, or longer than any source holds one
        for ph in vph:
            st, vk, lv = self.state(key, ph), ("voltage_waveform", ph), level.get(ph)
            gone = vk not in out and rms[vk] < 0.1 * p.v_nom
            vanished = gone and st.v_gone is not None and not st.v_gone[1] and 0 < ts - st.v_gone[0] <= GAP_S
            if vk not in out:
                st.v_gone = (ts, gone)
            if lv and vk not in out and rms[vk] >= 0.8 * p.v_nom:
                st.pre_i = (ts, lv[0])
            if st.limited:
                if vk not in out and not gone or lv and lv[0] < max(0.1, RISE_X * st.limited[1]):
                    st.limited = None                       # voltage back, tripped, or the old load again
                elif gone and lv:
                    st.limited = (*st.limited[:2], ts, st.limited[3])
            elif vanished and lv and st.pre_i and 0 < ts - st.pre_i[0] <= PRE_FAULT_S:
                pre = st.pre_i[1]
                if lv[0] >= RISE_X * pre and lv[0] - pre >= 0.2:     # the current jumped as the voltage went
                    st.limited = (lv[0] / max(pre, 1e-3), pre, ts, ts)
            ordinary = gone and not st.limited and lv is not None and lv[1] > 0.1 and lv[2] <= 2.0
            st.novolt = st.novolt + 1 if ordinary else 0
            if st.novolt >= NOVOLT_FRAMES:
                out[vk] = "no_voltage_with_current"
        return out

    @staticmethod
    def unbalance(p, volts, ts, found):
        """Voltage unbalance |V2|/|V1| from the three fundamental phasors (IEC 61000-4-30), over 3 s."""
        if set(volts) != {"L1", "L2", "L3"} or len({(r.ts, r.fs, len(r.values)) for r in volts.values()}) != 1:
            return                                          # 1 ms apart is 18 degrees: fakes a large unbalance
        fs = volts["L1"].fs
        f = frequency(np.asarray(volts["L1"].values, float), fs, p.f0)
        va, vb, vc = (phasor(np.asarray(volts[ph].values, float), fs, f) for ph in ("L1", "L2", "L3"))
        a = np.exp(2j * np.pi / 3)
        v1, v2 = abs(va + a * vb + a * a * vc) / 3, abs(va + a * a * vb + a * vc) / 3
        if max(v1, v2) < 0.1 * p.v_nom * math.sqrt(2):
            return                                          # no supply: the interruption rule speaks
        rev = v2 > v1
        p.vuf.append((ts, min(v1, v2) / max(v1, v2)))
        while p.vuf[0][0] <= ts - 3:
            p.vuf.popleft()
        vuf = math.sqrt(np.mean([u * u for _, u in p.vuf]))
        found.append(("phase_imbalance", 1.0 if rev else ramp(vuf, VUF_LIMIT, 0.05),
                      {"voltage_unbalance_pct": round(100 * vuf, 2)} | ({"phase_sequence_reversed": 1.0} if rev else {})))

    @staticmethod
    def motor_phases(p, currents, found):
        """A panel feeding one 3-phase motor: a lost phase (single-phasing) or large current unbalance overheats it."""
        rms = {ph: float(np.sqrt(np.mean(np.asarray(r.values, float) ** 2))) / p.rated for ph, r in currents.items()}
        lost = [ph for ph, x in sorted(rms.items()) if x < 0.05]
        if lost and max(rms.values()) > 0.2:
            found.append(("phase_imbalance", 1.0, {f"phase_lost:{lost[0]}": round(rms[lost[0]], 3)}))
            return
        fs = currents["L1"].fs
        f = frequency(np.asarray(currents["L1"].values, float), fs, p.f0)
        ia, ib, ic = (phasor(np.asarray(currents[ph].values, float), fs, f) for ph in ("L1", "L2", "L3"))
        a = np.exp(2j * np.pi / 3)
        i1, i2 = abs(ia + a * ib + a * a * ic) / 3, abs(ia + a * a * ib + a * ic) / 3
        if i1 >= 0.2 * p.rated * math.sqrt(2):              # lightly loaded: unbalance means little
            found.append(("phase_imbalance", ramp(i2 / i1, 0.15, 0.4), {"current_unbalance_pct": round(100 * i2 / i1, 1)}))

    def judge(self, p: Panel, ts, vr: Reading, ir: Reading):
        """Every finding for this second: [(hazard, score, evidence)]."""
        found = []
        lo = self.voltage(p, np.asarray(vr.values, float), vr.fs, ts, found)
        self.current(p, np.asarray(ir.values, float), ir.fs, lo, found)
        if (res := p.latest.get("residual_current")) and abs(ts - res[0]) <= 30:
            found.append(("earth_leakage", ramp(res[1] * 1000, 15.0, 30.0), {"residual_mA": round(res[1] * 1000, 2)}))
        if (t := p.latest.get("temperature")) and abs(ts - t[0]) <= 30:
            found.append(("panel_overheating", ramp(t[1], 70.0, 90.0), {"panel_c": t[1]}))
        return found

    def runs(self, p, kind, mask, t, step, contiguous):
        """Duration (s) of the latest run of `mask` in this second, continuing one from the previous second."""
        if not mask.any():
            p.open_run.pop(kind, None)
            return None
        idx = np.flatnonzero(mask)
        breaks = np.flatnonzero(np.diff(idx) > 1)
        start_i = idx[breaks[-1] + 1] if len(breaks) else idx[0]
        start = p.open_run[kind] if start_i == 0 and contiguous and kind in p.open_run else float(t[start_i])
        if mask[-1]:
            p.open_run[kind] = start
        else:
            p.open_run.pop(kind, None)
        return (float(t[idx[-1]]) + step - start) / 1000

    def voltage(self, p: Panel, v, fs, ts, found):
        ts_ms = ts * 1000
        contiguous = p.tail is not None and 0 < ts_ms - p.tail_ts <= 1500
        tail = p.tail if contiguous else np.empty(0)
        x = np.concatenate([tail, v])            # the last cycles of the previous second: boundary events whole
        f = frequency(v, fs, p.f0)
        p.tail, p.tail_ts = v[-TAIL_CYCLES * int(round(fs / f)):].copy(), ts_ms
        if not contiguous:
            p.open_run.clear()
        r_all = half_cycle_rms(x, fs, p.f0) / p.v_nom
        step = 500.0 / f
        x0 = ts_ms - len(tail) / fs * 1000
        t_all = x0 + np.arange(len(r_all)) * step
        own = t_all + 1000.0 / f > ts_ms
        r, t = r_all[own], t_all[own]
        lo, hi = float(r.min()), float(r.max())
        dur = {k: self.runs(p, k, rule(r), t, step, contiguous) for k, rule in
               (("interruption", lambda r: r < 0.1), ("sag", lambda r: r < 0.9), ("swell", lambda r: r > 1.1))}
        if lo < 0.1:
            found.append(("supply_interruption", max(ramp(1 - lo, 0.1, 0.9), ramp(1 - lo, 0.9, 0.98)), {"min_rms_pu": round(lo, 3)}))
        elif lo < 0.95:
            found.append(("voltage_sag", ramp(1 - lo, 0.1, 0.9), {"min_rms_pu": round(lo, 3)}))
        if hi > 1.05:
            found.append(("voltage_swell", ramp(hi - 1, 0.1, 0.8), {"max_rms_pu": round(hi, 3)}))
        if lo < 0.9 or hi > 1.1:                 # a dip or swell says nothing about flicker (this second and the next)
            p.flag_until = ts_ms + 1000
        if ts_ms <= p.flag_until or not contiguous:
            p.flicker = None
        if lo < 0.1:
            return lo                            # no voltage: THD, flicker and transients mean nothing
        if ts_ms > p.flag_until:
            p.flicker = p.flicker or Flickermeter(fs)
            p.flicker.feed(v)
        if (n := noise_rms(v, fs)) is not None:
            p.noise.append(n / (p.v_nom * lo if lo > 0 else p.v_nom))
        self.harmonics(p, thd(v, fs, p.f0), ts_ms, found)
        if (pst := p.flicker.pst() if p.flicker else None) is not None:
            noise = noise_pst_per_unit(fs) * float(np.median(p.noise)) if p.noise else 0.0
            clean = float(np.sqrt(max(0.0, pst * pst - noise * noise)))    # noise adds in power
            limit = max(1.0, noise)
            found.append(("flicker", ramp(clean, limit, 3 * limit), {"pst": round(clean, 3), "limit": round(limit, 3)}))
        short = [d for d in (dur["sag"], dur["swell"]) if d is not None]
        if self.transient(x, fs, p.f0, r_all, t_all, x0, len(tail) / fs, found, short=bool(short) and max(short) <= 2 / f):
            # a ringing transient lifted the one-cycle RMS for a moment: the "sag/swell" is its by-product
            found[:] = [(h, min(0.49, s), e) if h in ("voltage_sag", "voltage_swell") else (h, s, e) for h, s, e in found]
        return lo

    @staticmethod
    def harmonics(p: Panel, h, ts_ms, found):
        p.thd_hist = [(t, x) for t, x in p.thd_hist if t > ts_ms - 600_000] + [(ts_ms, h)]
        agg = lambda span: math.sqrt(np.mean([x * x for t, x in p.thd_hist if t > ts_ms - span]))   # noqa: E731
        span_s = (ts_ms - p.thd_hist[0][0]) / 1000 + 1
        short = agg(3000) if span_s >= 3 else None
        ten = agg(600_000) if span_s >= 60 else None
        score = max(ramp(short, 0.12, 0.30) if short is not None else min(0.49, ramp(h, 0.12, 0.30)),
                    ramp(ten, 0.08, 0.20) if ten is not None else 0.0)
        found.append(("harmonics", score, {"thd": round(h, 4)}))

    @staticmethod
    def transient(x, fs, f0, r_all, t_all, x0, tail_s, found, short=False):
        """Judges the second's transient; True when a short sag/swell is really a ringing burst."""
        out = (r_all < 0.9) | (r_all > 1.1)
        edges = t_all[np.flatnonzero(np.diff(out.astype(int))) + 1]
        # bursts in the last SETTLE_S wait for the next second, which sees them with signal on both sides
        window = dict(judge_from_s=max(0.0, tail_s - SETTLE_S), judge_to_s=len(x) / fs - SETTLE_S)
        b = transient_burst(x, fs, f0, exclude_s=tuple((edges - x0) / 1000), **window)
        explained = False
        if short:
            e = transient_burst(x, fs, f0, **window)
            if e["returns"] and e["burstiness"] >= 4 and e["ratio"] >= MIN_TRANSIENT and not is_resize(x, fs, f0, e["at_s"]):
                b, explained = e, True
        burst, size = ramp(b["burstiness"], 4.0, 12.0), ramp(b["ratio"], MIN_TRANSIENT, 0.8)
        found.append(("voltage_transient", min(burst, size) if b["returns"] else min(0.49, burst, size),
                      {"burstiness": round(b["burstiness"], 2), "transient_ratio": round(b["ratio"], 4)}))
        return explained

    def current(self, p: Panel, i, fs, lo, found, neutral=False):
        if not neutral:                                  # the neutral has no short-circuit or arc rule
            peak_x = float((half_cycle_rms(i, fs, p.f0) / p.rated).max())
            sc = ramp(peak_x, 10.0, 20.0) if lo is None else ramp(peak_x, 5.0, 10.0) if lo < 0.8 else min(0.49, ramp(peak_x, 5.0, 10.0))
            found.append(("short_circuit", sc, {"max_halfcycle_current_x_rated": round(peak_x, 2)}))
        load2 = float(np.mean(i ** 2)) / p.rated ** 2
        # unknown history: steady if within rating, cold if above it (a start in progress isn't old heat)
        p.theta = (load2 if load2 <= 1 else 0.0) if p.theta is None else load2 + (p.theta - load2) * math.exp(-len(i) / fs / TAU_S)
        trip = K_TRIP ** 2
        found.append(("electrical_overload", ramp(p.theta, K_NO_TRIP ** 2, trip),
                      {"neutral_current_x_rated" if neutral else "current_x_rated": round(math.sqrt(load2), 3),
                       "thermal_load_pct": round(100 * p.theta / trip, 1)}
                      | ({"_minutes": round(TAU_S * math.log((load2 - p.theta) / (load2 - trip)) / 60, 1)}
                         if p.theta < trip < load2 else {})))     # heading for the trip region: minutes to it
        if neutral:
            return
        hc = half_cycle_rms(i, fs, p.f0) / p.rated
        if fs >= 10_000 and not (hc.max() > 0.2 and hc.min() < 0.02):     # not judged while the breaker opens
            shoulder, hf, var = arc_signs(i, fs, p.f0)
            found.append(("arc_fault", ramp(shoulder, 0.08, 0.15) if hf >= 0.005 and var >= 0.01 else 0.0,
                          {"shoulder_fraction": round(shoulder, 4), "hf_ratio": round(hf, 5), "cycle_variation": round(var, 4)}))


# ---------------------------------------------------------------- evaluation
CLASSES = ["normal", "sag", "swell", "interruption", "harmonics", "flicker", "osc_transient", "flicker_iec"]
EXPECTED = {"normal": None, "sag": "voltage_sag", "swell": "voltage_swell", "interruption": "supply_interruption",
            "harmonics": "harmonics", "osc_transient": "voltage_transient", "flicker_iec": "flicker",
            # 10-20 % modulation crosses +-10 %: IEC 61000-4-30 calls those dips/swells, any of the three is right
            "flicker": {"flicker", "voltage_sag", "voltage_swell"}}
SECONDS = {"normal": 15, "sag": 3, "swell": 3, "interruption": 3, "osc_transient": 3, "harmonics": 5, "flicker": 15,
           "flicker_iec": 20}
IEC_PST1 = [(39, 0.906), (110, 0.725), (1620, 0.402)]   # (changes a minute, dV/V % giving Pst = 1)


def literature_signal(cls, rng, fs, f, seconds, info):
    """Test voltages from the published parametric models used across the power-quality literature (IEEE 1159
    based; arXiv 2009.11426), per unit, NOT from our simulator: the test shares no code with what it tests.
    A short event falls in the second-to-last second."""
    t = np.arange(int(fs * seconds)) / fs
    phi = rng.uniform(0, 2 * np.pi)
    base = np.sin(2 * np.pi * f * t + phi)
    lead = max(0, seconds - 2)
    if cls == "normal":
        return base
    if cls in ("sag", "swell", "interruption"):
        a = {"sag": rng.uniform(0.1, 0.9), "swell": rng.uniform(0.1, 0.8), "interruption": rng.uniform(0.9, 1.0)}[cls]
        t1 = lead + rng.uniform(0.1, 0.7)
        t2 = t1 + rng.uniform(1, 9) / f
        return (1 + (1 if cls == "swell" else -1) * a * ((t >= t1) & (t < t2))) * base
    if cls == "harmonics":
        info["a"], info["phi"] = rng.uniform(0.05, 0.15, 3), phi
        info["thd"] = float(np.sqrt(np.sum(info["a"] ** 2)))
        return harmonic_signal(info, fs, f, seconds)
    if cls == "flicker":
        af, beta = rng.uniform(0.1, 0.2), rng.uniform(5, 20)
        return (1 + af * np.sin(2 * np.pi * beta * t)) * base
    if cls == "flicker_iec":                    # the standard's Pst = 1 table, scaled by k (Pst grows with dV/V)
        cpm, dv = IEC_PST1[rng.integers(len(IEC_PST1))]
        info["k"] = k = rng.uniform(2, 4) if rng.random() < 0.5 else rng.uniform(0.3, 0.6)
        return (1 + k * dv / 200 * np.sign(np.sin(2 * np.pi * cpm / 120 * t + rng.uniform(0, 2 * np.pi)))) * base
    a, tau, fn = rng.uniform(0.1, 0.8), rng.uniform(0.008, 0.04), rng.uniform(300, 900)   # oscillatory transient
    t1 = lead + rng.uniform(0.1, 0.8)
    info["a"] = a
    on = t >= t1
    return base + on * a * np.exp(-(t - t1) / tau * on) * np.sin(2 * np.pi * fn * (t - t1))


def harmonic_signal(info, fs, f, seconds):
    x = 2 * np.pi * f * np.arange(int(fs * seconds)) / fs + info["phi"]
    return np.sin(x) + sum(a * np.sin(h * x) for a, h in zip(info["a"], (3, 5, 7)))


def stream(guard, v_pu, rng, snr_db, f, fs=10_000, rated=63.0, ts0=1000):
    """Feed a per-unit voltage stream second by second, with a steady 40 % load current. Returns every finding."""
    v = 230 * np.sqrt(2) * v_pu
    v = v + rng.normal(0, np.sqrt(np.mean(v ** 2)) * 10 ** (-snr_db / 20), len(v))
    i = 0.4 * rated * np.sqrt(2) * np.sin(2 * np.pi * f * np.arange(len(v)) / fs - 0.5) + rng.normal(0, 0.05, len(v))
    p = next(iter(guard.panels.values()))
    out = []
    for k in range(len(v) // fs):
        sl = slice(k * fs, (k + 1) * fs)
        mk = lambda typ, x: Reading("z", "panel", typ, typ, "", ts0 + k, fs=fs, values=x)   # noqa: E731
        p.latest = {"residual_current": (ts0 + k, 0.0005), "temperature": (ts0 + k, 40.0)}
        out.append(guard.judge(p, ts0 + k, mk("v", np.clip(v[sl], -1500, 1500).round(2)), mk("i", i[sl].round(3))))
    return out


PANEL = {"zones": [{"id": "z", "assets": [{"id": "panel", "kind": "panel", "nominal_voltage_v": 230, "line_hz": 50,
                                           "rated_current_a": 63,
                                           "sensors": [{"id": t, "type": t} for t in VIEWS]}]}]}
PANEL3 = {"zones": [{"id": "z", "assets": [{"id": "panel", "kind": "panel", "nominal_voltage_v": 230, "line_hz": 50,
                                            "rated_current_a": 63, "sensors": [
    *[{"id": f"{t[0]}-{ph}", "type": t, "phase": ph} for t in WAVES for ph in ("L1", "L2", "L3")],
    {"id": "residual_current", "type": "residual_current"}]}]}]}


def evaluate_literature(n=200, seed=2028):
    """200 cases per class at 10 kHz, SNR 20-50 dB, 49.5-50.5 Hz. Right = what the standard expects: the hazard
    flagged, or nothing for normal supply and for transients under 0.2 of the peak (counted blips, not alarms)."""
    rng = np.random.default_rng(seed)
    res = {}
    for cls in CLASSES:
        ok = []
        for case in range(n):
            snr, f = rng.uniform(20, 50), rng.uniform(49.5, 50.5)
            info = {}
            sig = literature_signal(cls, rng, 10_000, f, SECONDS[cls], info)
            if cls == "harmonics" and info["thd"] < 0.12:      # only the 10-minute window can call 8-12 % THD
                sig = harmonic_signal(info, 10_000, f, 65)
            seconds = stream(ElectroGuard(PANEL), sig, rng, snr, f, ts0=1000 + 100 * case)
            judged = seconds if cls == "normal" else seconds[-2:]   # the event second and the one after it
            flags = {h for found in judged for h, s, _ in found if s >= 0.5}
            quiet = cls == "osc_transient" and info["a"] < MIN_TRANSIENT or cls == "flicker_iec" and info["k"] < 1
            expected = None if quiet else EXPECTED[cls]
            ok.append(not flags if expected is None else bool(flags & (expected if isinstance(expected, set) else {expected})))
        res[cls] = {"n": n, "rate": float(np.mean(ok))}
    return res


def evaluate_own_current(trials=10, seed=779):
    """Current-side faults on our own simulator (circular: one author wrote both; reported separately)."""
    from enershield.sim import Panel as SimPanel
    rng = np.random.default_rng(seed)
    cases = {   # name: (expected hazard, seconds to watch, params, duration, sample rate)
        "load:short_circuit": ("short_circuit", 1, {}, None, 10_000), "load:arc": ("arc_fault", 1, {}, None, 10_000),
        "load:limited_short": ("short_circuit", 4, {}, None, 10_000),          # inverter/UPS: ~1.5x rated, 0 V
        "3-phase unbalance": ("phase_imbalance", 4, {"drop": 0.12, "phase": 2}, None, 4000),
        "3-phase neutral": ("electrical_overload", 300, {"amps": 50.0}, None, 2000),
        "load:leakage": ("earth_leakage", 1, {}, None, 10_000),
        "load:overload": ("electrical_overload", 150, {"factor": 2.0}, None, 2000),
        "load:inrush": (None, 2, {}, None, 10_000), "long motor start": (None, 9, {"peak_x_rated": 6.0}, 6.0, 2000)}
    out = {}
    for name, (expected, steps, params, dur, fs) in cases.items():
        ok = []
        for _ in range(trials):
            three = name.startswith("3-phase")
            roles = {f"{t}:{ph}": f"{t[0]}-{ph}" for t in WAVES for ph in ("L1", "L2", "L3")} if three else \
                {"voltage_waveform": "voltage_waveform", "current_waveform": "current_waveform"}
            sim = SimPanel("z", "panel", roles | {"residual_current": "residual_current"},
                           np.random.default_rng(rng.integers(2 ** 32)), fs=fs)
            g = ElectroGuard(PANEL3 if three else PANEL)
            for t in range(2):
                [g.ingest(r) for r in sim.step(t)]
            label = {"long motor start": "load:inrush", "3-phase unbalance": "pq:unbalance",
                     "3-phase neutral": "load:neutral"}.get(name, name)
            sim.apply(label, params, dur)
            flags = {risk.hazard for t in range(2, steps + 3) for r in sim.step(t) for risk in g.ingest(r) if risk.score >= 0.5}
            ok.append(not flags if expected is None else expected in flags)
        out[name] = {"n": trials, "expected": expected or "nothing raised", "rate": float(np.mean(ok))}
    return out


def run_live():
    g = ElectroGuard()
    g.pq_log = "logs/pq-daily.jsonl"
    mqtt = client("electroguard", status=True)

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
    for zone, asset in g.panels:
        mqtt.subscribe(f"plant/{zone}/{asset}/#")
    print("electroguard running", flush=True)
    while True:
        __import__("time").sleep(3600)


if __name__ == "__main__":
    if sys.argv[1:2] == ["evaluate"]:
        res = {"literature_voltage_seed_2028": evaluate_literature(), "own_simulator_current": evaluate_own_current()}
        Path("results").mkdir(exist_ok=True)
        Path("results/electroguard.json").write_text(json.dumps(res, indent=2))
        print(json.dumps(res, indent=2))
    else:
        run_live()
