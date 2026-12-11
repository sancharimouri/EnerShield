from enershield.messages import Alert


def test_cyberwave_bridge_opens_updates_and_resolves_one_alert_per_zone():
    from enershield.cyberwave_bridge import action, title
    a = Alert("solvent-store", "warning", 0, state="raised", hazard="flammable_gas")
    assert action(a, False) == ("create", "warning")
    a.level = "critical"
    a.escalation = {"rule": "flammable_gas_near_ignition", "because": "", "also": []}
    assert action(a, True) == ("update", "critical") and "flammable_gas_near_ignition" in title(a)
    assert action(Alert("solvent-store", "normal", 9, state="cleared"), True) == ("resolve", None)
    assert action(Alert("solvent-store", "normal", 9), False) is None
    assert action(Alert("boiler-house", "unknown", 0, state="unknown"), False) == ("create", "warning")
