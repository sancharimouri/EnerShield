"""VisionGuard: missing PPE, people in a machine's danger zone, and falls, from the factory's cameras.

- Detector: RF-DETR Small trained on SH17 (notebook 01), run as ONNX on the CPU (or a GPU when onnxruntime has one).
- PPE: a visible head (>= 20 px tall) needs a helmet on it; a clearly visible person (>= 15 % of the frame height)
  needs a safety vest. A head too small to show a helmet is not judged, never guessed.
- Danger zone: a person's FEET (bottom-centre of the box) inside a polygon, only while the camera's machine runs
  (`armed_by`, a run_state sensor; no reading for 10 s = armed).
- Falls: MediaPipe Pose on each person: the torso goes from upright (<= 30 deg) to lying (>= 60 deg, box at least as
  wide as tall) within 1 s and stays down 1 s. Lying still 10 s is "man down". A fallen person the detector loses
  stays latched until someone stands on that spot for 3 s.
- A covered, dark or frozen camera sends nothing, so fusion shows No data, never "safe".
- Each camera sends three opinions a second: fall, zone_intrusion and no_ppe (counts only, never pictures).
- A camera with "snapshot": true (off by default: privacy) also sends a labelled JPEG ~1/s on snapshot/{zone}/{camera}
  (never retained) for the twin's camera view. An operator clears a latched fall (the person got up unseen) on
  cmd/visionguard/clear/{account} with {"camera", "reason"}; refused while anyone in view is down, answered on
  cmd/visionguard/result/{account}, logged to logs/visionguard-clears.jsonl.

    python -m enershield.visionguard run [--camera cam-3 ...]     cameras from plant.json, Risks on risk/visionguard/#
    python -m enershield.visionguard evaluate [--data DIR]        -> results/visionguard.json (notebook 03 runs it)
"""
import hashlib
import json
import math
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

from enershield.electroguard import ramp
from enershield.messages import Reading, Risk, client, dumps, loads, plant

MODELS = Path("models/vision")
CLASSES = ["person", "ear", "ear-mufs", "face", "face-guard", "face-mask", "foot", "tool", "glasses", "gloves",
           "helmet", "hands", "head", "medical-suit", "shoes", "safety-suit", "safety-vest"]
MIN_SCORE, LOW_SCORE = 0.4, 0.1          # boxes between the two only keep an existing track alive
MIN_HEAD_PX = 20.0
UPRIGHT_DEG, LYING_DEG = 30.0, 60.0
FAST_S, STAY_S, MAN_DOWN_S, CLEAR_S = 1.0, 1.0, 10.0, 3.0
UP_FRAMES, N, TTL_S = 2, 5, 10
MIN_DETAIL, FROZEN_S, GREY_SPREAD = 4.0, 30.0, 5.0
IR_CONFIDENCE, MIN_CONFIDENCE, ARM_STALE_S = 0.6, 0.8, 10.0


@dataclass(frozen=True)
class Det:
    cls: str
    box: tuple[float, float, float, float]   # x1, y1, x2, y2 in pixels
    score: float


# ---------------------------------------------------------------- models
class Detector:
    """RF-DETR ONNX: (1,3,R,R) ImageNet-normalised RGB in; boxes (cx,cy,w,h, normalised) and class logits out."""
    MEAN, STD = np.array([0.485, 0.456, 0.406], np.float32), np.array([0.229, 0.224, 0.225], np.float32)

    def __init__(self, model=MODELS / "rfdetr_sh17.onnx", threshold=LOW_SCORE, threads=2):
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads
        gpu = [p for p in ("CUDAExecutionProvider", "DmlExecutionProvider") if p in ort.get_available_providers()]
        self.sess = ort.InferenceSession(str(model), so, providers=gpu + ["CPUExecutionProvider"])
        self.lock = threading.Lock()         # cameras share one detector (DirectML runs one call at a time)
        inp = self.sess.get_inputs()[0]
        self.name, self.res, self.threshold = inp.name, int(inp.shape[-1]), threshold

    def __call__(self, frame):
        import cv2
        h, w = frame.shape[:2]
        # as rfdetr does it: float first, then bilinear resize without antialiasing (else the parity test fails)
        x = cv2.resize(frame.astype(np.float32) / 255, (self.res, self.res), interpolation=cv2.INTER_LINEAR)
        x = ((x - self.MEAN) / self.STD).transpose(2, 0, 1)[None]
        with self.lock:
            boxes, logits = self.sess.run(None, {self.name: x})
        prob = 1 / (1 + np.exp(-logits[0]))
        q, c = np.unravel_index(np.argsort(-prob, axis=None)[:300], prob.shape)
        out = []
        for qi, ci, s in zip(q, c, prob[q, c]):
            if s > self.threshold and ci < len(CLASSES):         # the last slot is "no object"
                cx, cy, bw, bh = boxes[0, qi]
                out.append(Det(CLASSES[ci], (float((cx - bw / 2) * w), float((cy - bh / 2) * h),
                                             float((cx + bw / 2) * w), float((cy + bh / 2) * h)), float(s)))
        return out


class Pose:
    """MediaPipe Pose Landmarker lite on a person's crop: shoulder and hip mid-points in frame pixels, or None."""

    def __init__(self, model=MODELS / "pose_landmarker_lite.task", min_visibility=0.5):
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions, vision
        self.mp, self.min_vis = mp, min_visibility
        self.lm = vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
            base_options=BaseOptions(model_asset_path=str(model)), running_mode=vision.RunningMode.IMAGE))

    def __call__(self, frame, box):
        h, w = frame.shape[:2]
        bw, bh = box[2] - box[0], box[3] - box[1]
        x1, y1 = int(max(0, box[0] - 0.15 * bw)), int(max(0, box[1] - 0.15 * bh))     # limbs leave boxes
        x2, y2 = int(min(w, box[2] + 0.15 * bw)), int(min(h, box[3] + 0.15 * bh))
        crop = np.ascontiguousarray(frame[y1:y2, x1:x2])
        if crop.size == 0:
            return None
        res = self.lm.detect(self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=crop))
        if not res.pose_landmarks:
            return None
        lm = res.pose_landmarks[0]
        if min(lm[i].visibility for i in (11, 12, 23, 24)) < self.min_vis:       # shoulders and hips
            return None
        def mid(a, b):
            return (x1 + (lm[a].x + lm[b].x) / 2 * (x2 - x1), y1 + (lm[a].y + lm[b].y) / 2 * (y2 - y1))
        return {"shoulder": mid(11, 12), "hip": mid(23, 24)}


# ---------------------------------------------------------------- rules
def area(b):
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def inter(a, b):
    return area((max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])))


def iou(a, b):
    i = inter(a, b)
    return i / max(area(a) + area(b) - i, 1e-9)


def centre(b):
    return (b[0] + b[2]) / 2, (b[1] + b[3]) / 2


def ppe_violations(dets, required=("helmet", "safety-vest"), frame_h=None):
    """[{"person": index among confident persons, "missing": [...]}]."""
    ok = [d for d in dets if d.score >= MIN_SCORE]
    persons = [d for d in ok if d.cls == "person"]
    heads = [d for d in ok if d.cls == "head" and d.box[3] - d.box[1] >= MIN_HEAD_PX]
    helmets = [d.box for d in ok if d.cls == "helmet"]
    vests = [d.box for d in ok if d.cls == "safety-vest"]
    owner = {}
    for k, h in enumerate(heads):                        # a head belongs to the person whose top edge is nearest
        cx, cy = centre(h.box)
        cands = [i for i, p in enumerate(persons) if p.box[0] <= cx <= p.box[2] and p.box[1] <= cy <= p.box[3]]
        if cands:
            owner[k] = min(cands, key=lambda i: abs(persons[i].box[1] - h.box[1]))
    out = []
    for i, p in enumerate(persons):
        missing = []
        own = [h.box for k, h in enumerate(heads) if owner.get(k) == i]
        if "helmet" in required and own and not any(inter(m, h) / max(area(h), 1e-9) >= 0.3 for h in own for m in helmets):
            missing.append("helmet")
        if "safety-vest" in required and frame_h and p.box[3] - p.box[1] >= 0.15 * frame_h \
                and not any(inter(v, p.box) / max(area(v), 1e-9) >= 0.6 for v in vests):
            missing.append("safety-vest")
        if missing:
            out.append({"person": i, "missing": missing})
    return out


def point_in_polygon(x, y, poly):
    """Ray casting; a point on an edge is inside."""
    inside = False
    for k in range(len(poly)):
        (x1, y1), (x2, y2) = poly[k], poly[(k + 1) % len(poly)]
        if abs((x - x1) * (y2 - y1) - (y - y1) * (x2 - x1)) < 1e-12 and min(x1, x2) - 1e-12 <= x <= max(x1, x2) + 1e-12 \
                and min(y1, y2) - 1e-12 <= y <= max(y1, y2) + 1e-12:
            return True
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def feet_in_zone(box, w, h, polygons):
    return any(point_in_polygon((box[0] + box[2]) / 2 / w, box[3] / h, poly) for poly in polygons)


class FallTracker:
    """One person's fall state from (time, torso angle): 0 = upright, 90 = lying."""

    def __init__(self):
        self.hist = deque(maxlen=200)
        self.lying_since = None
        self.fast = self.man_down = False
        self.up_run = 0

    @property
    def falling(self):
        return self.fast and self.lying_since is not None

    def update(self, t, kp, box):
        (hx, hy), (sx, sy) = kp["hip"], kp["shoulder"]
        return self.update_angle(t, math.degrees(math.atan2(abs(sx - hx), -(sy - hy))), box)

    def update_box(self, t, box):
        """Pose lost: only a clearly flat box (w > 1.5 h) counts as lying, a tall one as up; in between holds."""
        w, h = box[2] - box[0], box[3] - box[1]
        return self.update_angle(t, 85.0 if w > 1.5 * h else 5.0 if h > w else 45.0, box)

    def update_angle(self, t, ang, box):
        self.hist.append((t, ang))
        if ang <= UPRIGHT_DEG:                           # up again, twice in a row (one frame can be pose noise)
            self.up_run += 1
            if self.lying_since is None or self.up_run >= UP_FRAMES:
                self.lying_since, self.fast, self.man_down = None, False, False
                return False
            return self._down(t)
        self.up_run = 0
        if ang < LYING_DEG or box[2] - box[0] < box[3] - box[1]:
            return self._down(t)                         # bending, kneeling, pose jitter: hold
        if self.lying_since is None:
            self.lying_since = t
            upright = [tu for tu, a in self.hist if a <= UPRIGHT_DEG and tu < t]
            gap = t - self.hist[-2][0] if len(self.hist) > 1 else 0.0
            self.fast = bool(upright) and t - upright[-1] <= max(FAST_S, 2 * gap)   # within 1 s (or 2 frames)
        return self._down(t)

    def _down(self, t):
        if self.lying_since is None:
            return False
        self.man_down = t - self.lying_since >= MAN_DOWN_S
        return self.fast and t - self.lying_since >= STAY_S


class Tracker:
    """ByteTrack-style (Zhang et al. 2022) without a Kalman filter: confident boxes matched by IoU, then weak ones
    (which keep a track alive but never start one), then a box that changed shape (standing -> lying) near a lost
    track. ponytail: constant velocity, no appearance features; re-identification after long occlusion needs them."""

    def __init__(self, max_lost=4, min_iou=0.3, low_iou=0.5):
        self.max_lost, self.min_iou, self.low_iou = max_lost, min_iou, low_iou
        self.tracks = {}                                 # id -> (last box, frames lost, centre velocity)
        self.next = 0

    def predicted(self, t):
        box, lost, (vx, vy) = self.tracks[t]
        k = lost + 1
        return (box[0] + k * vx, box[1] + k * vy, box[2] + k * vx, box[3] + k * vy)

    def assign(self, boxes, which, free, ids, thr):
        if not which or not free:
            return
        m = np.array([[iou(boxes[k], self.predicted(t)) for t in free] for k in which])
        for r, c in zip(*linear_sum_assignment(np.where(m >= thr, 1 - m, 1e6))):
            if m[r, c] >= thr:
                ids[which[r]] = free[c]
        free[:] = [t for t in free if t not in ids]

    def update(self, boxes, scores):
        ids = [None] * len(boxes)
        strong = [k for k, s in enumerate(scores) if s >= MIN_SCORE]
        weak = [k for k, s in enumerate(scores) if s < MIN_SCORE]
        free = list(self.tracks)
        self.assign(boxes, strong, free, ids, self.min_iou)
        self.assign(boxes, weak, free, ids, self.low_iou)
        flipped = set()
        for _, d, k, t in sorted((k in weak, math.dist(centre(boxes[k]), centre(self.tracks[t][0])), k, t)
                                 for k in strong + weak for t in free if ids[k] is None):
            old = self.tracks[t][0]
            if ids[k] is None and t in free and d < old[3] - old[1]:
                ids[k] = t
                free.remove(t)
                flipped.add(k)
        for t in free:
            box, lost, v = self.tracks[t]
            self.tracks[t] = (box, lost + 1, v)
        for k in strong:
            if ids[k] is None:
                ids[k], self.next = self.next, self.next + 1
        for k, t in enumerate(ids):
            if t is None:
                continue
            v = (0.0, 0.0)
            if t in self.tracks and k not in flipped:    # a shape change moves the centre, not the person
                old, lost, _ = self.tracks[t]
                (ox, oy), (nx, ny) = centre(old), centre(boxes[k])
                v = ((nx - ox) / (lost + 1), (ny - oy) / (lost + 1))
            self.tracks[t] = (boxes[k], 0, v)
        self.tracks = {t: v for t, v in self.tracks.items() if v[1] <= self.max_lost}
        return ids


# ---------------------------------------------------------------- one camera
class Person:
    def __init__(self):
        self.hist = deque(maxlen=N)                      # (no helmet, no vest, in zone) per frame
        self.fall, self.fallen, self.box, self.upright = FallTracker(), False, None, True


class Camera:
    """Frames in (detector and pose injected, so tests need no model), three Risks a second out, or nothing."""

    def __init__(self, zone, cam, detect, pose=None, clock=time.monotonic):
        self.zone, self.cam, self.detect, self.pose, self.clock = zone, cam, detect, pose, clock
        self.required = tuple(cam.get("ppe", ("helmet", "safety-vest")))
        self.zones = cam.get("danger_zones", [])
        self.tracker, self.people, self.latched = Tracker(), {}, []
        self.last_emit = self.armed = self.same = self.hash = None
        self.ir, self.scores, self.health = False, [], "ok"

    def set_running(self, running):
        self.armed = (running, self.clock())

    def zones_armed(self):
        return self.armed is None or self.clock() - self.armed[1] > ARM_STALE_S or self.armed[0] is not False

    def view(self, frame, ts):
        """'ok', 'blind' (most of the view without detail: covered, dark, washed out) or 'frozen' (same frame 30 s)."""
        small = np.asarray(frame)[::8, ::8]
        self.ir = small.ndim == 2 or float(np.ptp(small, axis=2).mean()) < GREY_SPREAD     # night / IR: grey
        grey = small.mean(axis=2) if small.ndim == 3 else small.astype(float)
        tiles = [t for row in np.array_split(grey, 4, axis=0) for t in np.array_split(row, 4, axis=1) if t.size]
        if sum(float(t.std()) < MIN_DETAIL for t in tiles) >= 0.75 * len(tiles):
            return "blind"
        h = hashlib.blake2b(np.ascontiguousarray(small).tobytes(), digest_size=16).digest()
        if h != self.hash:
            self.hash, self.same = h, ts
        return "frozen" if ts - self.same >= FROZEN_S else "ok"

    def process(self, frame, ts):
        """One frame at ts (seconds); returns the camera's Risks at most once a second, else []."""
        health = self.health = self.view(frame, ts)
        if health != "ok":
            for p in self.people.values():               # a fall in progress when the view went: latch it
                if p.fall.falling and not p.fallen and p.box is not None:
                    self.latch(p.box, ts, p.fall.lying_since, "fall")
            if not (self.latched or any(p.fallen or p.fall.man_down for p in self.people.values())):
                return []                                # blind: say nothing (fusion: No data) ...
            return self.emit(ts, blind=True)             # ... unless a fall is raised: losing the view never clears it
        h, w = frame.shape[:2]
        dets = self.detect(frame)
        strong = [d for d in dets if d.cls == "person" and d.score >= MIN_SCORE]
        weak = [d for d in dets if d.cls == "person" and LOW_SCORE <= d.score < MIN_SCORE]
        ids = self.tracker.update([d.box for d in strong + weak], [d.score for d in strong + weak])
        missing = {v["person"]: v["missing"] for v in ppe_violations(dets, self.required, frame_h=h)}
        armed = self.zones_armed()
        self.scores = [d.score for d in strong]
        for k, (d, tid) in enumerate(zip(strong + weak, ids)):
            if tid is None:
                continue
            p = self.people.setdefault(tid, Person())
            was_down, last_box, since = p.fallen or p.fall.man_down, p.box, p.fall.lying_since
            p.box = d.box
            if k < len(strong):                          # a weak box keeps its track; PPE and zone hold their verdict
                m = missing.get(k, [])
                p.hist.append(("helmet" in m, "safety-vest" in m, armed and feet_in_zone(d.box, w, h, self.zones)))
            if self.pose is not None:
                kp = self.pose(frame, d.box)
                p.fallen = p.fall.update(ts, kp, d.box) if kp else p.fall.update_box(ts, d.box)
                p.upright = p.fall.hist[-1][1] <= UPRIGHT_DEG
            else:
                p.upright = d.box[3] - d.box[1] > d.box[2] - d.box[0]
            if was_down and p.upright and last_box is not None:
                self.latch(last_box, ts, since, "fall")   # got up, or a helper took over the track: clear by standing
        live = set(self.tracker.tracks)
        for t, p in self.people.items():                 # a fallen person the detector lost: latch the spot
            if t not in live and (p.fallen or p.fall.man_down or p.fall.falling) and p.box is not None:
                self.latch(p.box, ts, p.fall.lying_since, "fall" if p.fallen or p.fall.falling else "man_down")
        self.people = {t: p for t, p in self.people.items() if t in live}
        self.latched = [s for s in self.latched if not self.cleared(s, ts)]
        return self.emit(ts)

    def latch(self, box, ts, lying_since, kind):
        since = lying_since if lying_since is not None else ts
        for s in self.latched:                           # the same spot again is one latch
            if inter(s["box"], box) > 0:
                s["since"] = min(s["since"], since)
                s["kind"] = "fall" if kind == "fall" else s["kind"]
                s.pop("upright_since", None)
                return
        self.latched.append({"box": box, "lost": ts, "since": since, "kind": kind})

    def cleared(self, spot, ts):
        """Only someone upright, seen now, standing on the spot for CLEAR_S clears it (walking past doesn't)."""
        seen = {t for t, v in self.tracker.tracks.items() if v[1] == 0}
        if not any(p.upright and p.box is not None and inter(p.box, spot["box"]) >= 0.2 * area(p.box)
                   for t, p in self.people.items() if t in seen):
            spot.pop("upright_since", None)
            return False
        spot.setdefault("upright_since", ts)
        return ts - spot["upright_since"] >= CLEAR_S

    def overlay(self):
        """What a snapshot draws: each person's box and state, latched falls, danger zones, the view's health."""
        def state(p):
            last = p.hist[-1] if p.hist else (False, False, False)
            return "fallen" if p.fallen or p.fall.man_down else "in_zone" if last[2] else \
                "no_ppe" if last[0] or last[1] else "ok"
        return {"people": [(p.box, state(p)) for p in self.people.values() if p.box is not None],
                "latched": [s["box"] for s in self.latched], "zones": self.zones, "armed": self.zones_armed(),
                "health": self.health}

    def clear_latch(self):
        """An operator clears latched falls (the person got up unseen; checked in person). Returns why it was
        refused, or None. Never while the view is down or anyone in view is not standing."""
        if self.health != "ok":
            return "camera view not live: cannot confirm nobody is down; check in person"
        seen = {t for t, v in self.tracker.tracks.items() if v[1] == 0}
        if any(p.fallen or p.fall.man_down or (t in seen and (not p.upright or p.fall.lying_since is not None))
               for t, p in self.people.items()):
            return "a person is seen down or not standing: help them; the alarm clears when they stand"
        if not self.latched:
            return "no fall is latched on this camera"
        self.latched = []
        return None

    def emit(self, ts, blind=False):
        if self.last_emit is not None and 0 <= ts - self.last_emit < 1:
            return []
        self.last_emit = ts
        cur = list(self.people.values())
        def frac(p, i):
            return sum(f[i] for f in p.hist) / N
        no_ppe = max((max(frac(p, 0), frac(p, 1)) for p in cur), default=0.0)
        in_zone = max((frac(p, 2) for p in cur), default=0.0)
        fallen = sum(p.fallen for p in cur) + sum(s["kind"] == "fall" for s in self.latched)
        man_down = sum(p.fall.man_down for p in cur) + sum(s["kind"] == "man_down" or ts - s["since"] >= MAN_DOWN_S
                                                          for s in self.latched)
        ev = {"persons": float(len(cur)),
              "no_helmet": float(sum(p.hist[-1][0] for p in cur if p.hist)),
              "no_vest": float(sum(p.hist[-1][1] for p in cur if p.hist)),
              "in_danger_zone": float(sum(p.hist[-1][2] for p in cur if p.hist))}
        ev |= {"fallen": float(fallen)} if fallen else {}
        ev |= {"man_down": float(man_down)} if man_down else {}
        ev |= {"fall_latched": round(ts - min(s["lost"] for s in self.latched), 1)} if self.latched else {}
        ev |= {"view_blind": 1.0} if blind else {"ir_frame": 1.0} if self.ir else {}
        ev |= {"zone_disarmed": 1.0} if self.zones and not self.zones_armed() else {}
        # people lying down score low with the detector: confidence never drops under 0.8 because of that
        conf = round(float(np.clip(np.median(self.scores), MIN_CONFIDENCE, 0.95)) if self.scores and not blind
                     else MIN_CONFIDENCE, 2)
        weak = min(conf, IR_CONFIDENCE) if self.ir and not blind else conf    # never measured on IR: one step lower
        scores = {"fall": (0.95 if fallen else 0.9 if man_down else 0.0, conf),
                  "zone_intrusion": (ramp(in_zone, 2 / N, 1.0) if in_zone else 0.0, weak),
                  "no_ppe": (ramp(no_ppe, 3 / N, 1.0) if no_ppe else 0.0, weak)}
        return [Risk("visionguard", self.zone, self.cam["id"], hz, hz, round(s, 3), c, ts, TTL_S, dict(ev))
                for hz, (s, c) in scores.items()]


# ---------------------------------------------------------------- evaluation (notebook 03, on a Kaggle GPU)
def wilson(k, n, z=1.96):
    if n == 0:
        return 0.0, 1.0
    p, d = k / n, 1 + z * z / n
    c, half = (p + z * z / (2 * n)) / d, z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, c - half), min(1.0, c + half)


def rate(k, n):
    return {"k": k, "n": n, "rate": round(k / n, 3) if n else None, "ci95": [round(v, 3) for v in wilson(k, n)]}


def frames(video, fps):
    """RGB frames at `fps` on the clip's own clock, through the system ffmpeg (audio dropped)."""
    w, h = map(int, subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                    "stream=width,height", "-of", "csv=p=0", str(video)],
                                   capture_output=True, text=True).stdout.strip().split(",")[:2])
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(video), "-an", "-vf", f"fps={fps:g}", "-f", "rawvideo",
                          "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    try:
        while len(buf := p.stdout.read(w * h * 3)) == w * h * 3:
            yield np.frombuffer(buf, np.uint8).reshape(h, w, 3)
    finally:
        p.kill()
        p.stdout.close()
        p.wait()


def fall_onsets(video, fps, detect, pose):
    """Seconds at which a fall alarm starts (a continuing alarm counts once), and the clip's length."""
    cam = Camera("eval", {"id": "cam"}, detect, pose)
    onsets, on, k = [], False, -1
    for k, frame in enumerate(frames(video, fps)):
        for r in cam.process(frame, k / fps):
            if r.hazard == "fall":
                if r.score >= 0.5 and not on:
                    onsets.append(k / fps)
                on = r.score >= 0.5
    return onsets, (k + 1) / fps


def summary(rows):
    falls, adl = [r for r in rows if r["fall"]], [r for r in rows if not r["fall"]]
    return {"fall_clips": len(falls), "everyday_clips": len(adl),
            "falls_detected": rate(sum(r["detected"] for r in falls), len(falls)),
            "everyday_clips_with_false_alarm": rate(sum(r["false_alarms"] > 0 for r in adl), len(adl)),
            "missed": [r["video"] for r in falls if not r["detected"]],
            "false_alarm_clips": [r["video"] for r in adl if r["false_alarms"]]}


def score_clip(name, onsets, lo, hi, fall):
    inside = [t for t in onsets if fall and lo <= t <= hi]
    return {"video": name, "fall": fall, "detected": bool(inside), "false_alarms": len(onsets) - len(inside),
            "onsets_s": onsets}


def evaluate_caucafall(root, fps, detect, pose):
    """CAUCAFall (Eraso et al. 2022, CC BY 4.0): 10 subjects x 5 falls + 5 everyday actions, a CCTV-like corner
    camera, day and night light. Fall onset = the first frame labelled 'fall'; clips end with the person down,
    so detected = an alarm within [onset - 1 s, clip end]; any other alarm is false."""
    rows = []
    for video in sorted(Path(root).glob("**/Subject.*/*/*.avi")):
        names = [s.strip() for s in (video.parent / "classes.txt").read_text().splitlines() if s.strip()]
        labels = sorted(p for p in video.parent.glob("*.txt") if p.name != "classes.txt")
        onset = next((k / 20.0 for k, f in enumerate(labels) if "fall" in names and any(
            line.split()[:1] == [str(names.index("fall"))] for line in f.read_text().splitlines())), None)
        onsets, length = fall_onsets(video, fps, detect, pose)
        rows.append(score_clip(f"{video.parent.parent.name}/{video.parent.name}", onsets,
                               (onset or 0) - 1.0, length, onset is not None))
    return {**summary(rows), "rows": rows}


def evaluate_gmdcsa(root, fps, detect, pose):
    """GMDCSA-24 (Alam et al. 2024): 4 subjects, falls and everyday actions in a home, labels in each folder's csv
    ('Fall (FW)[0 to 3]'). Detected = an alarm within [fall start - 1 s, fall end + 5 s]."""
    import re
    rows = []
    for csv in sorted(Path(root).glob("**/Subject */*.csv")):
        fall = csv.stem.lower() == "fall"
        for line in csv.read_text(errors="replace").splitlines()[1:]:
            name = line.split(",")[0].strip()
            span = re.findall(r"Fall(?:ing)?\s*\(?\w*\)?\s*\[\s*([\d.]+)\s*(?:to)?\s*([\d.]+)\s*\]", line)
            if not name.endswith(".mp4") or (fall and not span):
                continue                                 # a fall clip without a time range can't be scored
            lo, hi = (float(span[0][0]) - 1.0, float(span[-1][1]) + 5.0) if fall else (0, 0)
            onsets, _ = fall_onsets(csv.parent / csv.stem / name, fps, detect, pose)
            rows.append(score_clip(f"{csv.parent.name}/{csv.stem}/{name}", onsets, lo, hi, fall))
    return {**summary(rows), "rows": rows}


def evaluate_ppe(root, detect):
    """Ultralytics Construction-PPE val (CC BY 4.0, never used for training): it labels missing PPE explicitly
    (no-helmet, no-vest), so truth is explicit. Per labelled person matched to a detected one (IoU >= 0.5):
    does the PPE rule alarm when the item is missing? Persons the detector misses count as missed alarms."""
    import cv2
    names = {0: "helmet", 2: "safety-vest", 5: "person", 6: "no-helmet", 11: "no-vest"}
    cnt = {k: {"tp": 0, "fp": 0, "fn": 0, "tn": 0} for k in ("helmet", "safety-vest")}
    images = sorted(Path(root).glob("**/images/val/*.jpg"))
    for img in images:
        frame = cv2.imread(str(img))
        lab = img.parent.parent.parent / "labels/val" / (img.stem + ".txt")
        if frame is None or not lab.exists():
            continue
        h, w = frame.shape[:2]
        gt = []
        for line in lab.read_text().splitlines():
            p = line.split()
            if len(p) == 5 and int(p[0]) in names:
                cx, cy, bw, bh = map(float, p[1:])
                gt.append((names[int(p[0])], ((cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h)))
        persons = [b for c, b in gt if c == "person"]
        def owner(b, top_half):                          # the smallest person box holding the item's centre
            cx, cy = centre(b)
            return min((i for i, p in enumerate(persons) if p[0] <= cx <= p[2]
                        and p[1] <= cy <= (p[1] + p[3]) / 2 + (0 if top_half else (p[3] - p[1]) / 2)),
                       key=lambda i: area(persons[i]), default=None)
        truth = {kind: {owner(b, kind == "helmet"): c == kind for c, b in gt if c in (kind, "no-" + kind.split("-")[-1])}
                 for kind in cnt}                         # person -> True worn / False missing (unlabelled: unknown)
        truth["safety-vest"] = {b: v for b, v in truth["safety-vest"].items()    # the rule judges vests on
                                if b is not None and persons[b][3] - persons[b][1] >= 0.15 * h}   # big persons only
        dets = detect(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
        found = [d for d in dets if d.cls == "person" and d.score >= MIN_SCORE]
        miss = {v["person"]: v["missing"] for v in ppe_violations(dets, frame_h=h)}
        pairs = sorted(((iou(d.box, p), a, b) for a, d in enumerate(found) for b, p in enumerate(persons)), reverse=True)
        match = {}
        for v, a, b in pairs:
            if v >= 0.5 and a not in match.values() and b not in match:
                match[b] = a
        for kind, c in cnt.items():
            for b, worn in truth[kind].items():
                if b is None:
                    continue
                alarm = b in match and kind in miss.get(match[b], [])
                c["tp" if alarm and not worn else "fp" if alarm else "fn" if not worn else "tn"] += 1
            c["fp"] += sum(kind in m for a, m in miss.items() if a not in match.values())   # alarms on no labelled person
    return {"images": len(images), **{k: {**c, "precision": rate(c["tp"], c["tp"] + c["fp"]),
                                          "recall": rate(c["tp"], c["tp"] + c["fn"])} for k, c in cnt.items()}}


def evaluate(data):
    detect, pose = Detector(), Pose()
    return {"detector": json.loads(Path("results/ppe_detector.json").read_text())["metrics"],
            "ppe_construction_ppe": evaluate_ppe(Path(data) / "construction-ppe", detect),
            "falls_caucafall_2fps": evaluate_caucafall(Path(data) / "caucafall", 2.0, detect, pose),
            "falls_gmdcsa24_2fps": evaluate_gmdcsa(Path(data) / "gmdcsa24", 2.0, detect, pose)}


# ---------------------------------------------------------------- live
STYLE = {"ok": ((200, 200, 200), "ok"), "no_ppe": ((0, 215, 255), "no PPE"),     # BGR; the label is drawn too,
         "in_zone": ((0, 140, 255), "in zone"), "fallen": ((0, 0, 255), "FALLEN")}  # so colour is never the only cue
MAX_SKIP_S, RATE_LOG_S = 1.0, 30.0


def snapshot(frame, ov, width=640):
    """JPEG of the frame (at most 640 wide) with danger zones, people by state and latched falls (dashed).
    A view that is not live is stamped NOT LIVE: an old picture must never pass for a live one."""
    import cv2
    img = cv2.cvtColor(np.asarray(frame), cv2.COLOR_RGB2BGR)
    s = min(1.0, width / img.shape[1])
    img = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA) if s < 1 else img
    H, W = img.shape[:2]
    def label(text, x, y, colour):
        (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.5, 1)
        x, y = int(x), max(int(y), th + 4)
        cv2.rectangle(img, (x, y - th - 4), (x + tw + 4, y), colour, -1)
        cv2.putText(img, text, (x + 2, y - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.5,
                    (255, 255, 255) if colour == (0, 0, 255) else (0, 0, 0), 1, cv2.LINE_AA)
    zc = (0, 140, 255) if ov["armed"] else (160, 160, 160)
    for poly in ov["zones"]:
        pts = np.array([(round(x * W), round(y * H)) for x, y in poly], np.int32)
        cv2.polylines(img, [pts], True, zc, 2, cv2.LINE_AA)
        label("danger zone" if ov["armed"] else "danger zone (machine off)", *pts.min(axis=0), zc)
    for box in ov["latched"]:
        x1, y1, x2, y2 = (round(v * s) for v in box)
        for i in range(x1, x2, 12):
            for y in (y1, y2):
                cv2.line(img, (i, y), (min(i + 6, x2), y), (0, 0, 255), 2)
        for i in range(y1, y2, 12):
            for x in (x1, x2):
                cv2.line(img, (x, i), (x, min(i + 6, y2)), (0, 0, 255), 2)
        label("FALL LATCHED", x1, y2 + 18, (0, 0, 255))
    for box, state in ov["people"]:
        colour, text = STYLE[state]
        x1, y1, x2, y2 = (round(v * s) for v in box)
        cv2.rectangle(img, (x1, y1), (x2, y2), colour, 3 if state == "fallen" else 2)
        label(text, x1, y1, colour)
    if ov["health"] != "ok":
        cv2.rectangle(img, (0, 0), (W - 1, H - 1), (0, 0, 255), 8)
        label(f"NOT LIVE: VIEW {ov['health'].upper()}", 8, H // 2, (0, 0, 255))
    return cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 70])[1].tobytes()


def open_video(source):
    import os

    import cv2
    if source.startswith(("rtsp://", "rtsps://")):      # UDP drops packets on a busy network: smeared frames
        os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")
    return cv2.VideoCapture(source)


def run_camera(cam, source, mqtt, stop, lock):
    """Read the camera in real time at its fps: a slow CPU lowers the frame rate, never the video's speed. After a
    stall it catches up at most 1 s (an RTSP stream has no backlog; a file would otherwise fast-forward)."""
    import cv2
    cap, step, n = open_video(source), 1 / cam.cam.get("fps", 2), 0
    native, start = min(60.0, cap.get(cv2.CAP_PROP_FPS) or 25.0), time.monotonic()   # RTSP may report 90 kHz
    last_shot, rate_t0, rate_n = None, time.monotonic(), 0
    while not stop.is_set():
        t = time.monotonic()
        want = int((t - start) * native)                 # the frame that is "now" in the video
        if want - n > native * MAX_SKIP_S:
            start += (want - n - native * MAX_SKIP_S) / native
            want = int(n + native * MAX_SKIP_S)
        while n <= want and cap.grab():
            n += 1
        ok, frame = cap.retrieve() if n > want else (False, None)
        if not ok:                                       # a file loops on purpose (the demo); a stream reopens
            cap.release()
            cap, n, start = open_video(source), 0, time.monotonic()
            stop.wait(0.2)
            continue
        rgb, now = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB), time.time()
        with lock:                                       # an operator command touches the same camera
            risks = cam.process(rgb, now)
            ov = cam.overlay() if cam.cam.get("snapshot") and (last_shot is None or now - last_shot >= 1) else None
        for r in risks:
            mqtt.publish(r.topic, dumps(r))
        if ov is not None:                               # never retained: a picture is only for the moment
            last_shot = now
            mqtt.publish(f"snapshot/{cam.zone}/{cam.cam['id']}", snapshot(rgb, ov))
        rate_n += 1
        if t - rate_t0 >= RATE_LOG_S:
            got = rate_n / (t - rate_t0)
            print(f"{cam.cam['id']}: {got:.1f} frames/s (set to {1 / step:.1f})"
                  + ("; too slow: use a GPU or fewer cameras" if got < 0.9 / step else ""), flush=True)
            rate_t0, rate_n = t, 0
        stop.wait(max(0.0, step - (time.monotonic() - t)))


def run_live(only=()):
    detect, pose = Detector(), Pose()
    cams = [(z["id"], c) for z in plant()["zones"] for c in z.get("cameras", []) if not only or c["id"] in only]
    unknown = set(only) - {c["id"] for _, c in cams}
    if unknown:
        sys.exit(f"no such camera in plant.json: {', '.join(sorted(unknown))}")
    mqtt, stop = client("visionguard", status=True), threading.Event()
    guards = {c["id"]: Camera(z, c, detect, pose) for z, c in cams}
    locks = {cid: threading.Lock() for cid in guards}
    arm = {(z, c["armed_by"]): guards[c["id"]] for z, c in cams if c.get("armed_by")}   # its machine's run sensor
    def on_message(cl, ud, m):
        if m.topic.startswith("cmd/visionguard/clear/"):  # {"camera", "reason"} from operator {account}
            by, cmd = m.topic.rsplit("/", 1)[1], json.loads(m.payload)
            g = guards.get(cmd.get("camera"))
            if g is None or not str(cmd.get("reason", "")).strip():
                why = "unknown camera" if g is None else "a reason is required"
            else:
                with locks[g.cam["id"]]:
                    why = g.clear_latch()
            if why is None:
                Path("logs").mkdir(exist_ok=True)
                with open("logs/visionguard-clears.jsonl", "a") as f:
                    f.write(json.dumps({"ts": time.time(), "camera": cmd["camera"], "by": by, "reason": cmd["reason"]}) + "\n")
            cl.publish(f"cmd/visionguard/result/{by}", json.dumps({"camera": cmd.get("camera"), "ok": why is None,
                                                                   "why": why}))
            return
        r = loads(Reading, m.payload)
        if (r.zone, r.sensor) in arm:
            arm[(r.zone, r.sensor)].set_running(None if r.value is None else r.value >= 0.5)
    mqtt.on_message = on_message
    mqtt.subscribe("cmd/visionguard/clear/+")
    for z, sensor in arm:
        mqtt.subscribe(f"plant/{z}/+/{sensor}")
    for z, c in cams:
        threading.Thread(target=run_camera, args=(guards[c["id"]], c["source"], mqtt, stop, locks[c["id"]]),
                         daemon=True).start()
    print(f"visionguard watching {', '.join(guards)}", flush=True)
    while True:
        time.sleep(1)


if __name__ == "__main__":
    if sys.argv[1:2] == ["evaluate"]:
        data = sys.argv[sys.argv.index("--data") + 1] if "--data" in sys.argv else "data"
        res = evaluate(data)
        Path("results").mkdir(exist_ok=True)
        Path("results/visionguard.json").write_text(json.dumps(res, indent=2))
        print(json.dumps({k: v for k, v in res.items() if k != "detector"}, indent=1, default=str)[:3000])
    else:
        run_live([a for i, a in enumerate(sys.argv) if sys.argv[i - 1] == "--camera"])
