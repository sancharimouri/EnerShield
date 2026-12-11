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
