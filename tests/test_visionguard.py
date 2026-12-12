import json
from pathlib import Path

import numpy as np
import pytest

from enershield.visionguard import CLASSES, MODELS, Camera, Det, iou

PARITY = MODELS / "parity"
rng = np.random.default_rng(0)
FRAME = rng.integers(0, 255, (480, 640, 3), dtype=np.uint8)       # a view with detail and colour


def frame():
    return FRAME.copy() + rng.integers(0, 2, FRAME.shape, dtype=np.uint8)   # live noise: never frozen


def fall_scores(cam, steps):
    """steps: (seconds, detections, torso angle or None); returns the fall score after each step."""
    out = []
    for t, dets, ang in steps:
        cam.detect = lambda f, d=dets: d
        cam.pose = (lambda f, box, a=ang: {"hip": (0, 0), "shoulder": (np.sin(np.radians(a)), -np.cos(np.radians(a)))}) \
            if ang is not None else (lambda f, box: None)
        risks = cam.process(frame(), t)
        out.append(next((r.score for r in risks if r.hazard == "fall"), out[-1] if out else None))
    return out


def test_a_fast_fall_alarms_and_stays_latched_when_the_detector_loses_the_person():
    cam = Camera("z", {"id": "cam"}, None)
    up, down = Det("person", (300, 100, 380, 400), 0.9), Det("person", (200, 330, 500, 420), 0.5)
    steps = [(0, [up], 0), (1, [up], 0), (1.5, [down], 85), (3, [down], 85)] + [(t, [], None) for t in range(4, 10)]
    scores = fall_scores(cam, steps)
    assert scores[1] == 0.0 and scores[3] == 0.95
    assert scores[-1] == 0.95                            # lost from view, still alarmed


def test_a_covered_camera_says_nothing_and_a_missing_helmet_is_reported():
    cam = Camera("z", {"id": "cam"}, lambda f: [])
    assert cam.process(np.zeros((480, 640, 3), np.uint8), 0) == []            # fusion shows No data, never Normal
    worker = [Det("person", (300, 100, 380, 400), 0.9), Det("head", (320, 100, 360, 140), 0.9),
              Det("safety-vest", (305, 160, 375, 260), 0.9)]
    cam = Camera("z", {"id": "cam"}, lambda f: worker)
    risks = []
    for t in range(5):
        risks = cam.process(frame(), t) or risks
    ppe = next(r for r in risks if r.hazard == "no_ppe")
    assert ppe.score >= 0.5 and ppe.evidence["no_helmet"] == 1 and ppe.evidence["no_vest"] == 0


@pytest.mark.skipif(not (PARITY / "parity_refs.json").exists(), reason="needs the notebook 01 model and references")
def test_onnx_detector_matches_rfdetr_on_the_reference_images():
    from PIL import Image

    from enershield.visionguard import Detector
    spec = json.loads((PARITY / "parity_refs.json").read_text())
    det = Detector(threshold=spec["threshold"])
    n = matched = extra = 0
    for name, refs in spec["refs"].items():
        with Image.open(PARITY / name) as im:
            got, used = det(np.asarray(im.convert("RGB"))), set()
        for r in refs:
            n += 1
            j = next((j for j, g in enumerate(got) if j not in used and g.cls == CLASSES[r["cls"]]
                      and iou(g.box, r["box"]) > 0.98 and abs(g.score - r["score"]) < 0.01), None)
            if j is not None:
                used.add(j)
                matched += 1
        extra += len(got) - len(used)
    assert n > 20 and matched == n and extra == 0, (n, matched, extra)


def test_a_latched_fall_is_drawn_and_an_operator_can_clear_it_only_when_nobody_is_down():
    from enershield.visionguard import snapshot
    cam = Camera("z", {"id": "cam", "danger_zones": [[[0.1, 0.5], [0.9, 0.5], [0.9, 0.9], [0.1, 0.9]]]}, None)
    up, down = Det("person", (300, 100, 380, 400), 0.9), Det("person", (200, 330, 500, 420), 0.5)
    fall_scores(cam, [(0, [up], 0), (1, [up], 0), (1.5, [down], 85), (3, [down], 85)])
    assert cam.clear_latch() is not None                 # the fallen person is still in view: refused
    fall_scores(cam, [(t, [], None) for t in range(4, 10)])   # lost from view (track dropped): latched
    jpeg = snapshot(frame(), cam.overlay())
    assert jpeg[:2] == b"\xff\xd8" and cam.latched
    assert cam.clear_latch() is None and not cam.latched
