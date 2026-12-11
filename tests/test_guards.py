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
