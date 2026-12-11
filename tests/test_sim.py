import numpy as np

from enershield.sim import Air, Boiler, Panel, Vibration

rng = lambda: np.random.default_rng(0)   # noqa: E731
run = lambda d, s: [d.step(t) for t in range(s)][-1]   # noqa: E731 (readings of the last second)


def test_vibration_switch_is_seamless_and_keeps_playing():
    t = np.arange(5 * 12000) / 12000
    signals = {k: np.sin(2 * np.pi * 50 * t) for k in Vibration.labels} | {"inner_race_014": 3 * np.sin(2 * np.pi * 50 * t)}
    v = Vibration("z", "m", {"vibration": "vib-1"}, rng(), signals=signals)
    a = np.array(run(v, 7)[0].values)                       # loops past the 5 s recording without a jump
    v.apply("inner_race_014")
    b = np.array(run(v, 2)[0].values)
    assert np.abs(np.diff(a)).max() < 0.05 and abs(np.abs(b).max() - 3) < 0.01


def test_panel_sag_halves_the_voltage_and_a_short_trips_the_breaker():
    p = Panel("z", "p", {"voltage_waveform": "v", "current_waveform": "i", "residual_current": "r"}, rng())
    rms = lambda r: float(np.sqrt(np.mean(np.square(r.values))))   # noqa: E731
    assert abs(rms(p.step(0)[0]) - 230) < 3
    p.apply("pq:sag", duration_s=1.0)
    assert abs(rms(p.step(1)[0]) - 115) < 3
    p.apply("load:short_circuit")
    p.step(2)
    assert rms(p.step(3)[0]) < 10                          # tripped: stays off until cleared
    p.apply("clear")
    assert abs(rms(p.step(4)[0]) - 230) < 3


def test_solvent_leak_builds_up_with_the_room_time_constant():
    mq = {"NoGas": [300] * 10, "Mixture": [700] * 10, "Smoke": [900] * 10}
    a = Air("z", "a", {"flammable": "f", "gas_raw": "g"}, rng(), mq=mq)
    a.apply("air:solvent_leak", {"pct_lel": 25})
    f, g = run(a, 300)                                     # one time constant: 63 % of the way
    assert 14 < f.value < 18 and g.value == 700


def test_feedwater_loss_drains_the_boiler_and_a_stuck_gauge_hides_it():
    spec = {"working_bar": 10.5, "safety_valve_bar": 12.0, "normal_pct": 62, "low_low_pct": 25}
    b = Boiler("z", "b", {"level": "l", "pressure": "p"}, rng(), spec)
    assert abs(run(b, 600)[0].value - 62) < 3
    b.apply("boiler:feedwater_loss")
    assert run(b, 600)[0].value < 30
    b.apply("clear")
    run(b, 1200)
    b.apply("boiler:level_stuck")
    b.apply("boiler:feedwater_loss")
    stuck = [r[0].value for r in (b.step(t) for t in range(300))]
    assert len(set(stuck)) == 1
