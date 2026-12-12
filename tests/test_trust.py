from enershield.sim import build
from enershield.trust import HealthBook, Trust


def run(devs, trust, seconds, t0=0):
    out = []
    for k in range(t0, t0 + seconds):
        for d in devs:
            for r in d.step(1000.0 + k):
                out += trust.ingest(r)
    return out


def test_a_ct_lead_coming_off_is_outvoted_by_the_run_contact_and_the_vibration():
    devs = [d for d in build() if d.asset == "motor-1"]
    trust = Trust(warmup_s=600)
    assert not [h for h in run(devs, trust, 700) if h.status != "ok"]          # healthy: no verdict
    ct = next(d for d in devs if "current-1" in d.dev.sensors.values())
    assert ct.fault("current-1", "ct_open") is None
    verdicts = run(devs, trust, 300, 700)
    assert any(h.sensor == "current-1" and "state_disagrees" in h.reasons for h in verdicts)
    assert not any(h.sensor != "current-1" and h.status != "ok" for h in verdicts)


def test_a_node_brownout_and_the_power_on_85_are_named():
    devs = [d for d in build() if d.asset == "panel-2"]
    trust = Trust(warmup_s=60)
    run(devs, trust, 80)
    for d in devs:
        for sid in d.dev.sensors.values():
            d.fault(sid, "node_brownout", duration_s=8)
    verdicts = run(devs, trust, 15, 80)
    assert any("node_fault" in h.reasons for h in verdicts)
    assert any(h.sensor == "temp-1" and "power_on_value" in h.reasons for h in verdicts)


def test_the_book_lowers_confidence_but_never_hides_a_shown_alarm_or_a_hard_limit():
    from enershield.messages import Risk, SensorHealth
    book = HealthBook()
    book.update(SensorHealth("assembly-line", "motor-1", "current-1", "suspect", ["state_disagrees"], 0.5, 0, 0), now=0)
    r = book.apply(Risk("machineguard", "assembly-line", "motor-1", "vib-1", "bearing_fault", 0.9, 0.9, 0), now=1)
    assert r.confidence < 0.9 and r.evidence["sensor_health:state_disagrees"] == 0.9
    from enershield.fusion import likelihood
    assert likelihood(r.score, r.confidence) * 3 >= 5                          # still shown (severity 3)
    hard = Risk("machineguard", "assembly-line", "motor-1", "temp-1", "overheating", 1.0, 0.9, 0, evidence={"over_limit": 155})
    assert book.apply(hard, now=1).confidence == 0.9
    assert book.apply(Risk("machineguard", "assembly-line", "motor-1", "vib-1", "x", 0.9, 0.9, 0), now=400).confidence == 0.9   # expired
