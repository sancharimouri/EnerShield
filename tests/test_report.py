from enershield.report import write

ALERT = {"zone": "boiler-house", "level": "critical", "ts": 1765500000.0, "alert_id": "boiler-house-1", "state": "raised",
         "risk": 25, "hazard": "low_water_level", "asset": "boiler-1", "message": "Boiler 1 water level low",
         "causes": [{"guard": "processguard", "asset": "boiler-1", "sensor": "level-1", "hazard": "low_water_level",
                     "score": 1.0, "confidence": 0.9}],
         "escalation": {"rule": "hard_limit", "because": "", "also": []}, "no_data_from": []}


def test_a_report_keeps_its_facts_without_any_model(tmp_path, monkeypatch):
    monkeypatch.delenv("PRUNE_API_KEY", raising=False)
    text = write(ALERT, tmp_path).read_text()
    assert "| processguard | boiler-1 | level-1 | low_water_level | 1.00 |" in text
    assert "| escalation_rule | hard_limit |" in text and "Account (English)" not in text
