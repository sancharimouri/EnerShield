import base64

from enershield import twin
from enershield.messages import plant


def test_layout_check_translation_and_operator_passwords(tmp_path, monkeypatch):
    live = plant()
    seen = twin.public(live)
    assert all("source" not in c for z in seen["zones"] for c in z.get("cameras", []))          # no camera URLs out
    back = twin.from_browser(seen, live)
    assert twin.layout_errors(back) == [] and back["name"] == live["name"]                      # sources restored
    broken = twin.from_browser(seen, live)
    broken["zones"][0]["adjacent"] = ["nowhere"]
    broken["zones"][1]["assets"][0]["sensors"].append({"id": "x", "type": "teleport"})
    assert len(twin.layout_errors(broken)) == 3            # unknown zone, now one-sided back, unknown type

    a = {"zone": "assembly-line", "level": "warning", "ts": 10.0, "alert_id": "a1", "state": "raised", "risk": 12,
         "hazard": "bearing_fault", "asset": "motor-1", "message": "WARNING", "escalation": None,
         "causes": [{"guard": "machineguard", "asset": "motor-1", "sensor": "vib-1", "hazard": "bearing_fault",
                     "score": 0.9, "confidence": 0.9}],
         "no_data_from": ["airguard/air-node-1/co-1", "airguard/air-node-1/h2s-1"],
         "acknowledged": {"by": "op-asha", "ts": 11.0}, "shelved": []}
    old = twin.page_alert(a, 3, [])
    assert old["ts"] == 10000 and old["likelihood"] == 4 and old["acknowledged"]["ts"] == 11000
    assert old["no_data_from"] == [{"guard": "airguard", "asset": "air-node-1"}]               # one per machine
    r = lambda s, h, sc: {"guard": "electroguard", "zone": "z", "asset": "p", "sensor": s, "hazard": h, "score": sc,  # noqa: E731
                          "confidence": 0.9, "ts": 5.0, "ttl_s": 10, "evidence": {"thd": 0.2, "note": "text"}}
    v = twin.page_risk([r("v", "harmonics", 0.6), r("i", "electrical_overload", 0.8)])
    assert v["hazard"] == "electrical_overload" and {"signal": "also:harmonics", "value": 0.6} in v["evidence"]
    assert all(isinstance(e["value"], float) for e in v["evidence"])                             # text evidence dropped
    assert [c.get("label") or c.get("sensor_fault") for c in twin.sim_commands(
        {"action": "clear", "asset": "motor-1", "sensor": "vib-1"})] == ["clear", "clear"]

    monkeypatch.setattr(twin, "OPERATORS", tmp_path / "operators.json")
    twin.OPERATORS.write_text('{"op-asha": "%s"}' % twin.hash_pw("correct horse"))
    basic = lambda u, p: "Basic " + base64.b64encode(f"{u}:{p}".encode()).decode()   # noqa: E731
    assert twin.login(basic("op-asha", "correct horse")) == "op-asha"
    assert twin.login(basic("op-asha", "wrong")) is None and twin.login(basic("nobody", "x")) is None
