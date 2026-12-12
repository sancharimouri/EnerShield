"""MachineGuard: bearing damage and motor overheating from vibration and winding temperature.

How it decides, per vibration sensor, once a second:
1. Sensor check: a stuck, impossible or randomly spiking signal is a sensor problem, not a machine problem. It lowers
   confidence and never raises the machine score.
2. 30 features of the window (level, peakiness, 16 spectrum bands, 8 envelope bands), compared with the same machine
   when healthy (Mahalanobis distance, learned from healthy data only). Damage only adds vibration, so every feature
   except skewness counts only above its healthy level. score = 0.5 at the alarm threshold.
3. Smoothed (EWMA 0.3), and only an alarm when 3 of the last 5 windows cross: one knock is not a failing bearing.
4. Naming: impacts from a bearing defect ring the machine's resonance at the defect's own rate, which shows as a line
   in the envelope spectrum (inner race BPFI, outer race BPFO, ball 2xBSF, cage FTF). Named only if that line stands
   20x above the noise and 10x above the healthy machine; otherwise it stays "abnormal_vibration".
5. Forecast: one point a minute (the median raw score) over the last 6 h. While not alarming, a robust slope
   (Theil-Sen) projected to the 0.5 line gives minutes_to_critical, only with >= 1 h of history (>= 7 points, no
   outage over 30 min), >= 2/3 of pairwise slopes rising and <= 48 h to go. Bearing wear is slow: a forecast
   needs an hour of trend and never appears in a short demo. The limits were fixed before measuring on IMS.
Winding temperature: 0.5 at 130 degC (class B rise), 1.0 at 155 degC (class F hot spot).

    python -m enershield.machineguard fit        learn motor-1's healthy baseline (CWRU training segments)
    python -m enershield.machineguard run        listen to the simulator, publish risks
    python -m enershield.machineguard evaluate   CWRU faults + NASA IMS run-to-failure -> results/machineguard.json
"""
import json
import sys
import tempfile
from collections import deque
from datetime import datetime
from fractions import Fraction
from pathlib import Path

import numpy as np
from scipy.signal import butter, hilbert, resample_poly, sosfiltfilt, welch
from scipy.stats import kurtosis, skew

from enershield.messages import Reading, Risk, client, dumps, loads, plant
from enershield.processguard import theil_sen

FS = 12000                                       # analysis rate: covers the 2-5 kHz resonance band
BANDS, ENV_BANDS = np.geomspace(10, 5500, 17), np.geomspace(5, 500, 9)
TEMP_ALARM_C, TEMP_FULL_C = 130.0, 155.0
MODELS = Path("models")


def ramp(x, threshold, full):
    """0.5 at the threshold, 1.0 at full, linear in between and below it (0..1)."""
    return max(0.0, 0.5 * x / threshold) if x <= threshold else min(1.0, 0.5 + 0.5 * (x - threshold) / (full - threshold))


# ---------------------------------------------------------------- signal maths
def to_12k(x, fs):
    if fs == FS:
        return x
    r = Fraction(FS / fs).limit_denominator(1000)
    return resample_poly(x, r.numerator, r.denominator)


def envelope_spectrum(x, fs=FS, band=(2000, 5000)):
    env = np.abs(hilbert(sosfiltfilt(butter(4, band, btype="band", fs=fs, output="sos"), x)))
    return welch(env - env.mean(), fs=fs, nperseg=min(2 ** 15, len(env)))


def prominence(fr, p, f0):
    """Envelope line at f0 (+-1 bin) over the median within +-15 Hz."""
    i = int(np.argmin(abs(fr - f0)))
    floor = float(np.median(p[(fr > f0 - 15) & (fr < f0 + 15)]))
    return 0.0 if not np.isfinite(floor) or floor <= 0 else float(p[max(0, i - 1):i + 2].max() / floor)


def shaft_hz(x, nominal_hz, tol=0.05):
    """Running speed from the vibration itself (motors slip 1-5 % under load, enough to move fault lines off their
    bins): the frequency near nameplate whose first 3 harmonics carry the most power. None if the 1x line is weak."""
    n = 8 * len(x)
    p = np.abs(np.fft.rfft((x - x.mean()) * np.hanning(len(x)), n)) ** 2
    df = FS / n
    grid = np.arange(nominal_hz * (1 - tol), nominal_hz * (1 + tol), df)
    lp = np.log(p + 1e-30)
    f = float(grid[int(np.argmax(sum(lp[np.rint(h * grid / df).astype(int)] for h in (1, 2, 3))))])
    band = p[int(nominal_hz * (1 - 2 * tol) / df):int(nominal_hz * (1 + 2 * tol) / df)]
    i = round(f / df)
    return f if p[i - 1:i + 2].max() >= 10 * np.median(band) else None


def band_power(fr, p, edges):
    df = fr[1] - fr[0]
    floor = 1e-12 * max(p.sum() * df, 1e-30)
    return np.array([np.log10(p[(fr >= lo) & (fr < hi)].sum() * df + floor) for lo, hi in zip(edges[:-1], edges[1:])])


def features(x):
    xc = x - x.mean()                            # the DC level is the sensor's business, not the machine's
    rms, peak = float(np.sqrt(np.mean(xc ** 2))), float(np.abs(xc).max())
    shape = (3.0, 0.0) if rms < 1e-12 else (float(kurtosis(xc, fisher=False)), float(skew(xc)))
    return np.concatenate([[rms, peak, peak / max(rms, 1e-12), *shape, float(xc.std())],
                           band_power(*welch(xc, fs=FS, nperseg=2048), BANDS),
                           band_power(*envelope_spectrum(xc), ENV_BANDS)])


UP = np.array([i != 4 for i in range(30)])       # feature 4 is skewness: it may move either way


# ---------------------------------------------------------------- sensor checks
def sensor_issues(x, ref):
    """Problems with the sensor itself in one raw 12 kHz window. ref = healthy (mean, std of means, rms)."""
    if not np.all(np.isfinite(x)) or np.abs(x).max() > 1e4:
        return ["out_of_range"]
    if x.std() < 1e-6 * max(ref["rms"], 1e-9) or len(np.unique(x)) < 5:
        return ["stuck"]
    issues = []
    if x.std() < 0.25 * ref["rms"]:
        issues.append("low_level")
    if abs(x.mean() - ref["mean"]) > 5 * ref["std"] * max(1.0, x.std() / max(ref["rms"], 1e-12)):
        issues.append("dc_offset")
    med = float(np.median(x))
    sigma = max(1.4826 * float(np.median(np.abs(x - med))), 1e-12)
    if np.count_nonzero(np.abs(x - med) / sigma > 10) >= 2:
        fr, p = envelope_spectrum(x - x.mean())
        m = (fr >= 5) & (fr <= 500)
        if p[m].max() / np.median(p[m]) < 60:    # outliers with no rhythm: random spikes, not bearing impacts
            issues.append("spikes")
    if max(np.count_nonzero(x == x.min()), np.count_nonzero(x == x.max())) >= 0.001 * len(x):
        issues.append("saturated")
    return issues


BLOCKING = {"stuck", "spikes", "out_of_range"}   # these corrupt the features: the window is not scored


# ---------------------------------------------------------------- healthy baseline
def sustained_level(d, per=1):
    """The highest level 3 of any 5 consecutive readings exceed (per = windows per reading)."""
    span, rank = 5 * per, 3 * per
    if len(d) < span:
        return float(np.sort(d)[-min(rank, len(d))])
    return float(np.sort(np.lib.stride_tricks.sliding_window_view(d, span), axis=1)[:, -rank].max())


class Baseline:
    """Learned from healthy windows only, in time order: the first half learns the healthy spread, the second half
    sets the alarm threshold at the largest distance seen there (capped at 1.5x the level 3 of 5 readings reach, so
    one knock during learning can't blind the Guard)."""

    def __init__(self, **arrays):
        self.__dict__.update(arrays)

    @classmethod
    def fit(cls, windows, per=1, rpm=None, bearing=None, calib=0.5):
        from sklearn.covariance import LedoitWolf
        F = np.array([features(w) for w in windows])
        cut = int(len(F) * (1 - calib))
        mean, scale = F[:cut].mean(axis=0), np.maximum(F[:cut].std(axis=0), 1e-9)
        Z = np.where(UP, np.maximum((F[:cut] - mean) / scale, 0), (F[:cut] - mean) / scale)
        b = cls(mean=mean, scale=scale, center=Z.mean(axis=0), precision=LedoitWolf().fit(Z).precision_, threshold=1.0)
        d = b.distance(F[cut:])
        b.threshold = min(float(d.max()), 1.5 * sustained_level(d, per))
        means = np.array([w.mean() for w in windows])
        b.ref = np.array([means.mean(), means.std(), np.mean([np.sqrt(np.mean((w - w.mean()) ** 2)) for w in windows])])
        if rpm and bearing:                      # healthy envelope lines, so naming compares like with like
            proms = [lines(w, rpm, bearing) for w in windows]
            b.lines = np.array([np.median([p[k] for p in proms]) for k in LINES])
        return b

    def distance(self, F):
        Z = (np.atleast_2d(F) - self.mean) / self.scale
        Z = np.where(UP, np.maximum(Z, 0), Z) - self.center
        return np.sqrt(np.einsum("ij,jk,ik->i", Z, self.precision, Z))

    def score(self, f):
        return float(1 / (1 + np.exp(-4 * (self.distance(f)[0] / self.threshold - 1))))

    def save(self, path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        np.savez(path, **self.__dict__)

    @classmethod
    def load(cls, path):
        with np.load(path) as z:
            return cls(**{k: z[k] for k in z.files})


# ---------------------------------------------------------------- naming the fault
LINES = ("bpfi", "bpfo", "bsf2", "ftf")


def fault_hz(rpm, b):
    s = rpm / 60
    return {"bpfi": b["bpfi"] * s, "bpfo": b["bpfo"] * s, "bsf2": 2 * b["bsf"] * s, "ftf": b["ftf"] * s}


def running_rpm(x, rpm):
    hz = shaft_hz(x, rpm / 60)
    return rpm if hz is None else hz * 60


def lines(x, rpm, bearing, spectrum=None):
    fr, p = spectrum or envelope_spectrum(x)
    return {k: prominence(fr, p, hz) for k, hz in fault_hz(running_rpm(x, rpm), bearing).items()}


def diagnose(x, rpm, bearing, healthy=None):
    """("bearing_fault", {line: prominence}) or ("abnormal_vibration", {}). A cracked cage (or a roller riding in it)
    puts a comb of lines at every multiple of FTF; while the cage line is up, another line only counts if it beats the
    neighbouring comb teeth 3x (IMS test 1: BPFI ~ 20 x FTF sits on a tooth)."""
    if not rpm or not bearing:
        return "abnormal_vibration", {}
    rpm = running_rpm(x, rpm)
    fr, p = envelope_spectrum(x)
    hz = fault_hz(rpm, bearing)
    prom = {k: prominence(fr, p, f) for k, f in hz.items()}
    base = dict(zip(LINES, healthy if healthy is not None else [1.0] * 4))
    hit = {k for k in LINES if prom[k] > max(20.0, 10 * base[k])}
    if "ftf" in hit:
        def off_comb(k):
            m = hz[k] / hz["ftf"]
            n = round(m)
            teeth = (n - 1, n + 1) if abs(hz[k] - n * hz["ftf"]) < 2.0 else (int(np.floor(m)), int(np.ceil(m)))
            return prom[k] >= 3 * max(prominence(fr, p, t * hz["ftf"]) for t in teeth if t >= 1)
        hit = {k for k in hit if k == "ftf" or off_comb(k)}
    if not hit:
        return "abnormal_vibration", {}
    return "bearing_fault", {f"env_{k}": round(prom[k], 1) for k in hit} | {"speed_rpm": round(rpm, 1)}


# ---------------------------------------------------------------- the guard
class MachineGuard:
    def __init__(self, layout=None, baselines=None):
        layout = layout or plant()
        self.assets = {(z["id"], a["id"]): a for z in layout["zones"] for a in z["assets"]}
        self.baselines = baselines if baselines is not None else {
            k: Baseline.load(MODELS / f"{k[1]}.npz") for k in self.assets if (MODELS / f"{k[1]}.npz").exists()}
        self.state, self.run, self.last_running = {}, {}, {}
        from enershield.instrument import DeviceScreen
        self.screen = DeviceScreen(layout)

    def ingest(self, r: Reading):
        a = self.assets.get((r.zone, r.asset))
        if a is None or (r := self.screen.screen(r)) is None or r.quality == "bad":    # the device says: no data
            return None
        if r.type == "temperature" and a["kind"] == "motor":
            if r.value is None or not -40 <= r.value <= 250:      # an open or shorted RTD, not a winding: no data
                return None
            return Risk("machineguard", r.zone, r.asset, r.sensor, "overheating",
                        round(ramp(r.value, TEMP_ALARM_C, TEMP_FULL_C), 4), 0.9, r.ts, evidence={"winding_c": r.value})
        if r.type == "run_state" and r.value is not None:
            self.run[(r.zone, r.asset)] = (r.ts, r.value)
            return None
        if r.type != "vibration" or (r.zone, r.asset) not in self.baselines:
            return None
        key, raw, run = (r.zone, r.asset, r.sensor), np.asarray(r.values, float), self.run.get((r.zone, r.asset))
        stopped = run is not None and 0 <= r.ts - run[0] <= RUN_FRESH_S and run[1] < 0.5
        # "stopped" but vibrating like the running machine: a stuck PLC bit or contactor. Never let it silence the machine
        run_suspect = stopped and float(np.std(raw)) >= 0.5 * self.baselines[(r.zone, r.asset)].ref[2]
        if stopped and not run_suspect:
            # a stopped machine's vibration is noise, not its condition: the last RUNNING verdict stands (a stop
            # doesn't fix a bearing); nothing known yet = say nothing (No data), never a confident "healthy"
            last = self.last_running.get(key)
            return None if last is None else Risk(**{**last.__dict__, "ts": r.ts, "minutes_to_critical": None,
                                                     "evidence": last.evidence | {"machine_stopped": 1.0}})
        risk = self.window(r.zone, r.asset, r.sensor, to_12k(raw, r.fs), r.ts)
        self.last_running[key] = risk
        if run_suspect:
            risk.evidence["run_state_suspect"] = 1.0
        if r.quality == "suspect":                       # a failed self-test: judged, never hidden, but doubted
            risk.confidence, risk.evidence["sensor_suspect:self_test"] = min(risk.confidence, 0.5), 1.0
        return risk

    def window(self, zone, asset, sensor, x, ts):
        b, a = self.baselines[(zone, asset)], self.assets[(zone, asset)]
        st = self.state.setdefault((zone, asset, sensor), {"ewma": 0.0, "recent": deque(maxlen=5), "suspect": 0,
                                                            "last": ("abnormal_vibration", {}), "minute": None,
                                                            "mscores": [], "trend": deque(), "fc": None, "fc_ts": None})
        issues = sensor_issues(x, dict(zip(("mean", "std", "rms"), b.ref)))
        if "spikes" in issues and st["ewma"] >= 0.5 and sum(st["recent"]) >= 3:
            issues.remove("spikes")              # already alarming on clean windows: these outliers are impacts
        if issues:
            st["suspect"] = 5
        evidence = {}
        if BLOCKING & set(issues):               # keep the last diagnosis, don't make one up
            hazard, evidence = st["last"][0], dict(st["last"][1])
        else:
            f = features(x)
            s = b.score(f[None])
            st["ewma"] = 0.3 * s + 0.7 * st["ewma"]
            st["recent"].append(s > 0.5)
            if not issues:                       # a suspect window never bends the trend
                add_score(st, ts, float(s))
            hazard, evidence = diagnose(x, a.get("rpm"), a.get("bearing"), getattr(b, "lines", None))
            st["last"] = (hazard, dict(evidence))
            z = (f - b.mean) / b.scale
            top = np.argsort(-np.abs(np.where(UP, np.maximum(z, 0), z)))[:3]
            evidence |= {f"feature_{i}_z": round(float(z[i]), 2) for i in top}
        alarm = sum(st["recent"]) >= 3
        suspect = st["suspect"] > 0
        st["suspect"] = max(0, st["suspect"] - 1)
        evidence |= {f"sensor_suspect:{i}": 1.0 for i in issues}
        blocked = bool(BLOCKING & set(issues))
        return Risk("machineguard", zone, asset, sensor, hazard, round(st["ewma"] if alarm else min(st["ewma"], 0.49), 4),
                    0.3 if suspect else 0.9, ts, ttl_s=10, evidence=evidence,
                    minutes_to_critical=None if alarm or blocked or suspect else current_forecast(st, ts))


RUN_FRESH_S = 10                                 # a run contact older than this is not trusted (unknown = running)
FORECAST_SPAN_S, FORECAST_MIN_SPAN_S, FORECAST_MAX_GAP_S = 6 * 3600, 3600, 30 * 60
FORECAST_HORIZON_MIN, FORECAST_MIN_RISING, FORECAST_MIN_POINTS = 48 * 60, 2 / 3, 7


def forecast_minutes(points, line=0.5):
    """Minutes until the trend of [(ts_s, score)] reaches `line`, or None (see the module doc)."""
    if len(points) < FORECAST_MIN_POINTS or points[-1][0] - points[0][0] < FORECAST_MIN_SPAN_S:
        return None
    t = np.array([p[0] for p in points], float) / 60
    y = np.array([p[1] for p in points], float)
    i, j = np.triu_indices(len(t), 1)
    if np.mean(y[j] > y[i]) < FORECAST_MIN_RISING:
        return None
    slope = theil_sen(t, y)                              # score per minute
    now = float(np.median(y - slope * (t - t[-1])))      # the trend line's value now, not the last noisy point
    if slope <= 0 or now >= line:
        return None
    minutes = (line - now) / slope
    return round(minutes, 1) if minutes <= FORECAST_HORIZON_MIN else None


def add_score(st, ts, s):
    """One (minute, median score) point a minute; a forecast is redrawn each new minute."""
    m = int(ts // 60)
    if st["minute"] is not None and m < st["minute"]:   # the clock stepped back: the history is out of order
        st["trend"].clear()
        st["mscores"], st["fc"] = [], None
    elif st["minute"] is not None and m != st["minute"] and st["mscores"]:
        point = (st["minute"] * 60, float(np.median(st["mscores"])))
        if st["trend"] and point[0] - st["trend"][-1][0] > FORECAST_MAX_GAP_S:
            st["trend"].clear()                          # an outage: never draw a trend across it
        st["trend"].append(point)
        while st["trend"][-1][0] - st["trend"][0][0] > FORECAST_SPAN_S:
            st["trend"].popleft()
        st["mscores"], st["fc"], st["fc_ts"] = [], forecast_minutes(list(st["trend"])), ts
    st["minute"] = m
    st["mscores"].append(s)


def current_forecast(st, ts):
    """The forecast counted down to `ts`; None once its history is over 30 min old."""
    if st["fc"] is None or not 0 <= ts - st["fc_ts"] <= FORECAST_MAX_GAP_S:
        return None
    return round(max(0.0, st["fc"] - (ts - st["fc_ts"]) / 60), 1)


def fit_windows(x, hop_s=0.5):
    """Overlapping 1 s windows, for learning only (scoring uses back-to-back 1 s windows)."""
    return [x[i:i + FS] for i in range(0, len(x) - FS + 1, int(hop_s * FS))]


def time_ordered(segments, calib=0.5):
    """Every recording's first part (learn) before every recording's last part (threshold)."""
    cut = lambda s: int(len(s) * (1 - calib))   # noqa: E731
    return [w for s in segments for w in s[:cut(s)]] + [w for s in segments for w in s[cut(s):]]


def fit_motor():
    """motor-1's baseline from the training 70 % of CWRU's four healthy recordings (0-3 HP)."""
    from enershield.sim import load_cwru, split
    a = plant()["zones"][2]["assets"][0]
    segments = [fit_windows(split(load_cwru(k))[0], 0.25) for k in HEALTHY]
    return Baseline.fit(time_ordered(segments), per=4, rpm=a["rpm"], bearing=a["bearing"])


HEALTHY = ["normal", "normal_1hp", "normal_2hp", "normal_3hp"]


# ---------------------------------------------------------------- evaluation
def back_to_back(x):
    return [x[i:i + FS] for i in range(0, len(x) - FS + 1, FS)]


def evaluate_cwru():
    """Learn on healthy training segments, then play each fault's held-out 30 % (looped 3x, after 3 healthy
    seconds): how many seconds until the alarm, and how often is it named a bearing fault?"""
    from enershield.sim import CWRU_FILES, load_cwru, split
    key = ("assembly-line", "motor-1")
    fit = fit_motor()

    def run(ws):                                 # a fresh guard (empty state) on the same baseline
        g = MachineGuard(baselines={key: fit})
        return [g.window(*key, "vib-1", w, i) for i, w in enumerate(ws)]
    healthy = [w for k in HEALTHY for w in back_to_back(split(load_cwru(k))[1])]
    hs = [e.score for e in run(healthy)]
    out = {"healthy_windows": len(hs), "healthy_alarm_rate": float(np.mean(np.array(hs) >= 0.5)), "faults": {}}
    lead = back_to_back(split(load_cwru("normal_1hp"))[1])          # its 3 held-out seconds
    for label in CWRU_FILES:
        if label == "normal":
            continue
        ev = run(lead + back_to_back(split(load_cwru(label))[1]) * 3)[len(lead):]
        first = next((i for i, e in enumerate(ev) if e.score >= 0.5), None)
        out["faults"][label] = {"seconds_to_alarm": None if first is None else first + 1,
                                "named_bearing_fault_rate": float(np.mean([e.hazard == "bearing_fault" for e in ev]))}
    return out


IMS_FS = 20480                                   # NASA says 20 kHz; the outer-race line sits at BPFO only at 20,480
IMS_RUNS = {"t2_b1": (2, 1, "outer race"), "t1_b3": (1, 3, "inner race"), "t1_b4": (1, 4, "roller"),
            "t3_b3": (3, 3, "outer race")}
IMS_BEARING = {"bpfi": 296.9 / (2000 / 60), "bpfo": 236.4 / (2000 / 60), "bsf": 139.9 / (2000 / 60),
               "ftf": 14.8 / (2000 / 60)}       # Rexnord ZA-2115 at 2000 rpm


def load_ims(test, bearing):
    """(file times, 1 s windows) for one bearing; the raw ASCII files are parsed once into data/ims/cache."""
    cache, raw = DATA_IMS / "cache", DATA_IMS / "raw" / {1: "1st_test", 2: "2nd_test", 3: "4th_test"}[test]
    col = 2 * (bearing - 1) if test == 1 else bearing - 1        # test 1 has x and y per bearing: x
    ts_path = cache / f"ims_t{test}_ts.npy"
    if not ts_path.exists():
        files = sorted(raw.iterdir())
        ncol = 8 if test == 1 else 4
        data = np.stack([np.fromfile(f, sep=" ", dtype=np.float32).reshape(-1, ncol) for f in files])
        cache.mkdir(parents=True, exist_ok=True)
        for c in range(ncol):
            np.save(cache / f"ims_t{test}_c{c}.npy", data[:, :, c])
        np.save(ts_path, np.array([datetime.strptime(f.name, "%Y.%m.%d.%H.%M.%S") for f in files], "datetime64[s]"))
    return np.load(ts_path), np.load(cache / f"ims_t{test}_c{col}.npy", mmap_mode="r")


DATA_IMS = Path("data/ims")


def sustained_onset(on, frac=0.8):
    """Earliest alarm after which the alarm stays on for >= 80 % of the remaining life (a first alarm that then
    flaps is not an early warning)."""
    after = np.cumsum(np.asarray(on, int)[::-1])[::-1]
    return next((i for i in range(len(on)) if on[i] and after[i] / (len(on) - i) >= frac), None)


def ims_events(run):
    """Run-to-failure: learn on the first 15 % of life, set the threshold on the next 15 %, score the rest.
    Returns the Risks (stamped with each file's time), hours_before_failure(i) and the bearing's life in hours."""
    test, bearing, _ = IMS_RUNS[run]
    ts, X = load_ims(test, bearing)
    W = [to_12k(np.asarray(x, np.float64), IMS_FS) for x in X]
    a, b = int(len(W) * 0.15), int(len(W) * 0.30)
    fit = Baseline.fit(W[:b], rpm=2000, bearing=IMS_BEARING, calib=(b - a) / b)
    g = MachineGuard(layout={"zones": [{"id": "rig", "assets": [{"id": "bearing", "kind": "bearing", "rpm": 2000,
                                                                "bearing": IMS_BEARING}]}]},
                     baselines={("rig", "bearing"): fit})
    secs = ts.astype("datetime64[s]").astype(np.int64)
    ev = [g.window("rig", "bearing", "vib-1", w, float(secs[b + i])) for i, w in enumerate(W[b:])]
    hours = lambda i: float((ts[-1] - ts[b + i]) / np.timedelta64(1, "h"))   # noqa: E731
    return ev, hours, float((ts[-1] - ts[0]) / np.timedelta64(1, "h"))


def forecast_quality(ev):
    """Each minutes_to_critical against the time until the NEXT alarm: within 2x = it came between half and twice
    the forecast; early = later than 2x (warned too soon); late = sooner than half (the dangerous side)."""
    q = {"events": len(ev), "forecasts": 0, "within_2x": 0, "early": 0, "late": 0, "no_alarm_after": 0}
    ratios, first, nxt = [], None, None
    alarm_at = []
    for e in reversed(ev):
        nxt = e.ts if e.score >= 0.5 else nxt
        alarm_at.append(nxt)
    for e, a in zip(ev, reversed(alarm_at)):
        if e.minutes_to_critical is None or e.score >= 0.5:
            continue
        q["forecasts"] += 1
        if a is None:
            q["no_alarm_after"] += 1
            continue
        actual = (a - e.ts) / 60
        first = actual if first is None else first
        r = e.minutes_to_critical / actual if actual > 0 else float("inf")
        ratios.append(r)
        q["early" if r < 0.5 else "late" if r > 2 else "within_2x"] += 1
    q["median_forecast_over_actual"] = round(float(np.median(ratios)), 2) if ratios else None
    q["first_forecast_hours_before_alarm"] = None if first is None else round(first / 60, 1)
    return q


def evaluate_ims(run):
    ev, hours, life = ims_events(run)
    on = [e.score >= 0.5 for e in ev]
    onset = sustained_onset(on)
    named = next((i for i, e in enumerate(ev) if e.hazard == "bearing_fault" and e.score >= 0.5), None)
    return {"failure": IMS_RUNS[run][2], "life_hours": round(life, 1),
            "sustained_alarm_hours_before_failure": None if onset is None else round(hours(onset), 1),
            "first_alarm_hours_before_failure": None if not any(on) else round(hours(on.index(True)), 1),
            "first_named_bearing_fault_hours_before_failure": None if named is None else round(hours(named), 1),
            "forecast": forecast_quality(ev)}


def run_live():
    g = MachineGuard()
    mqtt = client("machineguard", status=True)

    from enershield.messages import SensorHealth
    from enershield.trust import HealthBook
    book = HealthBook()                                  # the trust service's verdicts on this Guard's sensors

    def on_message(c, u, m):
        if m.topic.startswith("health/"):
            book.update(loads(SensorHealth, m.payload))
            return
        if (risk := g.ingest(loads(Reading, m.payload))) is not None:
            c.publish(risk.topic, dumps(book.apply(risk)))
    mqtt.on_message = on_message
    mqtt.subscribe("health/#")
    for (zone, asset), a in g.assets.items():
        if a["kind"] == "motor":
            mqtt.subscribe(f"plant/{zone}/{asset}/#")
    print("machineguard running; baselines:", sorted(k[1] for k in g.baselines) or "none (run fit first)", flush=True)
    while True:
        __import__("time").sleep(3600)


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "run"
    if cmd == "fit":
        fit_motor().save(MODELS / "motor-1.npz")
        print("saved", MODELS / "motor-1.npz")
    elif cmd == "evaluate":
        res = {"cwru": evaluate_cwru(), "ims": {r: evaluate_ims(r) for r in IMS_RUNS}}
        Path("results").mkdir(exist_ok=True)
        Path("results/machineguard.json").write_text(json.dumps(res, indent=2))
        print(json.dumps(res, indent=2))
    else:
        run_live()
