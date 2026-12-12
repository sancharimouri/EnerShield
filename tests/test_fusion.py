from enershield.fusion import Fusion
from enershield.messages import Risk


def make():
    t = [0.0]
    return Fusion(clock=lambda: t[0]), t


def risk(guard, zone, asset, sensor, hazard, score, ts, **evidence):
    return Risk(guard, zone, asset, sensor, hazard, score, 0.9, ts, ttl_s=10, evidence=evidence)


def test_unknown_until_data_then_raise_after_delay_and_clear_after_quiet():
    f, t = make()
    assert f.zones["assembly-line"].alert.level == "unknown"
    states = []
    for s in range(25):
        t[0] = s
        f.on_risk(risk("machineguard", "assembly-line", "motor-1", "vib-1", "bearing_fault", 0.9 if 3 <= s < 10 else 0.1, s))
        states += [(s, a.level, a.state) for a in f.tick() if a.zone == "assembly-line"]
    assert states[0] == (0, "normal", "updated")
    raised = next(s for s, lvl, st in states if st == "raised")
    cleared = next(s for s, lvl, st in states if st == "cleared")
    assert raised == 5 and cleared >= 10 + 10              # 2 s to raise; 10 s of quiet to clear


def test_a_silent_source_never_clears_an_alarm():
    f, t = make()
    for s in range(5):
        t[0] = s
        f.on_risk(risk("machineguard", "assembly-line", "motor-1", "vib-1", "bearing_fault", 0.95, s))
        f.tick()
    t[0] = 100                                             # nothing for 95 s
    f.tick()
    a = f.zones["assembly-line"].alert
    assert a.level in ("advisory", "warning") and a.no_data_from == ["machineguard/motor-1/vib-1"]


def test_gas_next_to_an_ignition_source_and_hard_limits_are_critical_at_once():
    f, t = make()
    f.on_risk(risk("airguard", "solvent-store", "air-node-1", "flammable-1", "flammable_gas", 0.6, 0))
    f.on_risk(risk("machineguard", "assembly-line", "motor-1", "temp-1", "overheating", 0.7, 0))
    alerts = {a.zone: a for a in f.tick()}
    assert alerts["solvent-store"].level == "critical"
    assert alerts["solvent-store"].escalation["rule"] == "flammable_gas_near_ignition"
    assert alerts["assembly-line"].escalation["rule"] == "flammable_gas_near_ignition"   # the people who must isolate it
    f.on_risk(risk("processguard", "boiler-house", "boiler-1", "level-1", "low_water_level", 1.0, 0, over_limit=25))
    a = next(a for a in f.tick() if a.zone == "boiler-house")
    assert a.level == "critical" and a.state == "raised" and a.escalation["rule"] == "hard_limit"


def test_operators_acknowledge_shelve_and_retire_within_the_rules(tmp_path):
    t, w = [0.0], [1000.0]
    f = Fusion(clock=lambda: t[0], wall=lambda: w[0], log_dir=tmp_path, demo_accounts={"op-demo"})
    feed = lambda s, score: f.on_risk(risk("machineguard", "assembly-line", "motor-1", "vib-1", "bearing_fault", score, s))  # noqa: E731
    for s in range(6):
        t[0] = s
        feed(s, 0.6)
        f.tick()
    a = f.zones["assembly-line"].alert
    assert a.level in ("advisory", "warning")
    assert f.on_ack("assembly-line", "wrong-id", "op-asha")
    assert f.on_ack("assembly-line", a.alert_id, "op-asha") is None
    assert f.zones["assembly-line"].alert.acknowledged["by"] == "op-asha"
    assert f.on_shelve("assembly-line", "motor-1", "bearing_fault", "op-asha", "") is not None     # a reason is needed
    assert f.on_shelve("assembly-line", "motor-1", "bearing_fault", "op-asha", "known, bearing ordered", 60) is None
    for s in range(6, 25):
        t[0] = s
        feed(s, 0.6)
        f.tick()
    z = f.zones["assembly-line"].alert
    assert z.level == "normal" and z.shelved and "Shelved" in z.message      # left the level, still listed
    assert (tmp_path / "shelves.json").exists()
    for s in range(25, 30):                                  # it gets worse: back at once
        t[0] = s
        feed(s, 1.0)
        f.tick()
    assert not f.zones["assembly-line"].shelved and f.zones["assembly-line"].alert.level != "normal"
    assert "silent" in f.on_retire("assembly-line", "machineguard", "motor-1", "vib-1", "op-asha")
    t[0] = 700                                               # silent for 10 min
    assert f.on_retire("assembly-line", "machineguard", "motor-1", "vib-1", "op-demo") is not None
    f.tick()
    assert "acknowledge" in f.on_retire("assembly-line", "machineguard", "motor-1", "vib-1", "op-asha")
    assert f.on_ack("assembly-line", f.zones["assembly-line"].alert.alert_id, "op-asha") is None
    assert f.on_retire("assembly-line", "machineguard", "motor-1", "vib-1", "op-asha", "sensor removed") is None
    assert "sensor removed" in (tmp_path / "retired.jsonl").read_text()
    assert not f.zones["assembly-line"].views                # out of service; it comes back when it reports
