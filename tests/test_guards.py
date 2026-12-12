from enershield.machineguard import HEALTHY, MachineGuard, back_to_back, fit_motor
from enershield.messages import Reading
from enershield.sim import load_cwru, split


def test_machineguard_bearing_fault_alarms_and_healthy_stays_quiet():
    key = ("assembly-line", "motor-1")
    g = MachineGuard(baselines={key: fit_motor()})
    healthy = back_to_back(split(load_cwru(HEALTHY[1]))[1])
    assert all(g.window(*key, "vib-1", w, i).score < 0.5 for i, w in enumerate(healthy))
    risks = [g.window(*key, "vib-1", w, i) for i, w in enumerate(back_to_back(split(load_cwru("inner_race_014"))[1]))]
    assert risks[-1].score >= 0.5 and risks[-1].hazard == "bearing_fault"


def test_machineguard_winding_temperature():
    g = MachineGuard(baselines={})
    risk = lambda c: g.ingest(Reading("assembly-line", "motor-1", "temp-1", "temperature", "degC", 0, value=c))  # noqa: E731
    assert risk(70).score < 0.5 <= risk(130).score < risk(155).score == 1.0




def test_electroguard_sag_and_clean_supply():
    import numpy as np
    from enershield.electroguard import PANEL, ElectroGuard, literature_signal, stream
    flags = lambda seconds: {h for found in seconds for h, s, _ in found if s >= 0.5}   # noqa: E731
    rng = np.random.default_rng(0)
    assert not flags(stream(ElectroGuard(PANEL), literature_signal("normal", rng, 10_000, 50, 3, {}), rng, 40, 50))
    t = np.arange(30_000) / 10_000
    sag = np.sin(2 * np.pi * 50 * t) * np.where((t > 1.3) & (t < 1.4), 0.5, 1.0)
    assert "voltage_sag" in flags(stream(ElectroGuard(PANEL), sag, rng, 40, 50))




def test_airguard_leak_alarms_then_hits_the_hard_limit():
    from enershield.airguard import scenario
    r = scenario("air:solvent_leak", {"pct_lel": 50}, 400, 0, None)
    assert r["first_alarm_s"] < r["first_limit_s"] < 400
    assert scenario(None, {}, 600, 0, None)["alarm_events"] == 0




def test_processguard_warns_before_the_plain_alarm_and_flags_a_frozen_gauge():
    from enershield.processguard import scenario
    r = scenario(["boiler:feedwater_loss"], 700, 0)
    assert r["first_alarm_s"] < r["plain_alarm_s"] < r["limit_s"]
    r = scenario(["boiler:level_stuck", "boiler:feedwater_loss"], 200, 0)
    assert r["frozen_s"] is not None and r["plain_alarm_s"] is None


def test_machineguard_forecast_needs_an_hour_of_rising_trend():
    from enershield.machineguard import forecast_minutes
    rising = [(60 * m, 0.1 + 0.002 * m) for m in range(0, 70, 10)]       # 0.1 -> 0.22 over an hour
    assert 120 < forecast_minutes(rising) < 160                          # 0.28 left at 0.002 a minute
    assert forecast_minutes(rising[:3]) is None                         # 20 min of history: no forecast
    assert forecast_minutes([(t, 0.3) for t, _ in rising]) is None      # flat: no forecast


def test_electroguard_short_on_a_ups_and_a_dead_voltage_sensor():
    import numpy as np

    from enershield.electroguard import PANEL, ElectroGuard
    from enershield.sim import Panel
    roles = {"voltage_waveform": "voltage_waveform", "current_waveform": "current_waveform",
             "residual_current": "residual_current"}
    sim, g = Panel("z", "panel", roles, np.random.default_rng(1)), ElectroGuard(PANEL)
    for t in range(3):
        [g.ingest(r) for r in sim.step(t)]
    sim.apply("load:limited_short")
    risks = [x for t in range(3, 6) for r in sim.step(t) for x in g.ingest(r)]
    assert any(x.hazard == "short_circuit" and x.score == 1.0 and "current_rise_x" in x.evidence for x in risks)

    sim, g = Panel("z", "panel", roles, np.random.default_rng(2)), ElectroGuard(PANEL)
    seen = []
    for t in range(5):
        for r in sim.step(t):
            if r.type == "voltage_waveform" and t >= 2:                  # the voltage sensor's wire falls off
                r.values = list(np.random.default_rng(t).normal(0, 0.5, len(r.values)))
            seen += g.ingest(r)
    last = [x for x in seen if x.ts == 4]
    assert not any(x.sensor == "voltage_waveform" for x in last)        # not judged: no data, never "safe"
    assert all("sensor_suspect:no_voltage_with_current" in x.evidence for x in last)


def test_airguard_failed_cell_keeps_its_alarm_and_a_rising_leak_is_forecast():
    import numpy as np

    from enershield.airguard import AirGuard
    g = AirGuard()
    r = lambda t, v, q="good": Reading("solvent-store", "air-node-1", "flammable-1", "flammable", "%LEL", t, value=v, quality=q)   # noqa: E731
    out = []
    for t in range(200):
        out = g.ingest(r(t, 2 + 0.04 * t + float(np.random.default_rng(t).normal(0, 0.05))))
    assert out and out[0].minutes_to_critical is not None and out[0].minutes_to_critical < 10
    for t in range(200, 230):
        out = g.ingest(r(t, 15.0))                                         # alarm (over 10 %LEL)
    assert out[0].score >= 0.5
    for t in range(230, 260):
        out = g.ingest(r(t, -5.0))                                         # the cell fails: impossible value
    assert out and out[0].score >= 0.5 and out[0].confidence == 0.5 and "sensor_fault:flammable-1" in out[0].evidence


def test_processguard_plugged_line_and_a_failed_loop_are_never_trusted():
    import numpy as np

    from enershield.instrument import Instrumented
    from enershield.messages import plant
    from enershield.processguard import ProcessGuard
    from enershield.sim import Boiler
    a = next(a for z in plant()["zones"] for a in z["assets"] if a["id"] == "boiler-1")
    dev = Instrumented(Boiler("boiler-house", "boiler-1", {s["type"]: s["id"] for s in a["sensors"]},
                              np.random.default_rng(3), a["boiler"]), {s["id"]: s for s in a["sensors"]},
                       np.random.default_rng(4))
    g = ProcessGuard()
    for k in range(700):                                   # learn each transmitter's healthy jitter
        [g.ingest(r) for r in dev.step(k)]
    assert dev.fault("level-1", "impulse_plugged") is None
    dev.apply("boiler:load_rise", {"size": 0.3})            # the pressure moves, the plugged level barely does
    risks = [x for k in range(700, 900) for r in dev.step(k) for x in g.ingest(r)]
    assert any("sensor_plugged:level-1" in x.evidence and x.confidence == 0.5 for x in risks)
    assert dev.fault("pressure-1", "loop_ne43") is None
    risks = [x for k in range(900, 920) for r in dev.step(k) for x in g.ingest(r)]
    assert any("sensor_fault:pressure-1" in x.evidence for x in risks)
    assert dev.fault("vib-1", "loop_ne43") is not None     # no such sensor on this device
