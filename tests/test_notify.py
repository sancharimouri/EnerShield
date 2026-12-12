from enershield.messages import Alert, SensorHealth
from enershield.notify import Notifier


def test_hindi_first_messages_only_for_news_and_maintenance_hears_of_sensors(tmp_path):
    box = tmp_path / "outbox.jsonl"
    n = Notifier(outbox=box)
    zone = "assembly-line"
    assert n.on_alert(Alert(zone, "normal", 0, "a1")) == []
    m = n.on_alert(Alert(zone, "warning", 10, "a2", "raised", 12, "bearing_fault", "motor-1"))
    assert len(m) == 1 and m[0]["text"].splitlines()[0] != m[0]["text"].splitlines()[1]     # Hindi line, then English
    assert n.on_alert(Alert(zone, "warning", 12, "a2", "updated", 12, "bearing_fault", "motor-1")) == []   # not news
    assert n.on_alert(Alert(zone, "warning", 14, "a2", "updated", 12, "bearing_fault", "motor-1",
                            acknowledged={"by": "op-asha", "ts": 14}))[0]["acked_by"] == "op-asha"
    assert n.on_alert(Alert(zone, "normal", 30, "a2", "cleared"))                          # the end of it
    assert n.on_alert(Alert(zone, "warning", 60, "a3", "raised", 12, "bearing_fault", "motor-1")) == []   # held 5 min
    assert n.flush(320)                                                                   # then sent
    h = SensorHealth(zone, "motor-1", "vib-1", "suspect", ["state_disagrees"], 0.5, 0, 0)
    assert n.on_health(h, None) == []                                                     # no expiry: stale leftover
    assert n.on_health(h, 300)[0]["to"] == "maintenance" and n.on_health(h, 300) == []    # once
    assert Notifier(outbox=box).health_told                                               # remembered after a restart
