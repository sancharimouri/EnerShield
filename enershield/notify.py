"""Notifier: zone alerts and sensor verdicts -> short Hindi-first messages, written to logs/outbox.jsonl.
Nothing leaves the machine (an SMS/WhatsApp gateway is a later step). Few messages, each one news (ISA-18.2):
- to the supervisor: a new Warning/Critical alarm, an alarm getting worse (a higher level or a new cross-hazard
  rule), and the end of an alarm we told them about; a watched zone losing its data; fusion going offline and back;
  who acknowledged an alarm we reported. Below Critical at most one raise per zone per 5 minutes: a held raise goes
  out when the window ends if the alarm is still on. Critical always goes out at once.
- to maintenance: a sensor turning suspect or failed (or its reasons changing), and once when it is fine again.
  A sensor problem is a job for maintenance, never an alarm.
What was told survives a restart: it is rebuilt from the outbox.
    python -m enershield.notify [--twin-url URL]
"""
import json
import math
import queue
import sys
import time
from functools import cache
from pathlib import Path

from enershield.messages import Alert, SensorHealth, client, loads, plant

RANK = {"normal": 0, "unknown": 0, "advisory": 1, "warning": 2, "critical": 3}
QUIET_S = 300


@cache
def words():
    return json.loads(Path(__file__).with_name("i18n.json").read_text(encoding="utf-8"))


def t(group, key, lang):
    entry = words()[group].get(key)
    return entry[lang] if entry else key.replace("_", " ")


def describe(a, lang, zone, asset, camera=False):
    """One sentence from the alert's fields (never by translating free text). Hindi puts the place first."""
    stop, lvl = ("।" if lang == "hi" else "."), t("levels", a.level, lang)
    note = ""
    if a.shelved:
        note += f" {t('words', 'shelved', lang)}: " + ", ".join(f"{s['asset']} ({t('hazards', s['hazard'], lang)})"
                                                                for s in a.shelved) + stop
    if a.no_data_from:
        note += f" {t('words', 'no_data', lang)}: {', '.join(a.no_data_from)}{stop}"
    if a.level in ("normal", "unknown") or not a.hazard:
        tail = t("actions", "cleared", lang) if a.level == "normal" else ""
        return f"{lvl}: {zone}{stop} {tail}{note}".strip()
    ha = words()["hazard_actions"].get(a.hazard)
    act = ha[lang] if ha and a.level in ("warning", "critical") else t("actions", a.level, lang)
    what = t("hazards", a.hazard, lang)
    why = f" ({'; '.join(t('rules', r, lang) for r in rules(a))})" if a.escalation else ""
    seen = t("words", "seen_by", lang)
    if lang == "en":
        where = f"in {zone}, {seen} {asset}" if camera else f"on {asset} in {zone}"
        return f"{lvl}: {what} {where}{why}. {act}{note}"
    where = f"{zone} में ({asset} {seen})" if camera else f"{zone} में {asset}"
    return f"{lvl}: {where} — {what}{why}। {act}{note}"


def sms_parts(text):
    """Devanagari needs UCS-2: 70 characters in one SMS, 67 per part when split."""
    one, part = (70, 67) if any(ord(c) > 127 for c in text) else (160, 153)
    return 1 if len(text) <= one else math.ceil(len(text) / part)


def rules(a):
    return [a.escalation["rule"], *a.escalation.get("also", [])] if a.escalation else []


class Notifier:
    def __init__(self, layout=None, outbox=Path("logs/outbox.jsonl"), url="http://127.0.0.1:8080"):
        layout = layout or plant()
        self.zones = {z["id"]: z.get("name", z["id"]) for z in layout["zones"]}
        self.names = {(z["id"], a["id"]): a.get("name", a["id"]) for z in layout["zones"]
                      for a in z["assets"] + z.get("cameras", [])}
        self.cameras = {(z["id"], c["id"]) for z in layout["zones"] for c in z.get("cameras", [])}
        self.sensors = {(z["id"], a["id"], s["id"]) for z in layout["zones"] for a in z["assets"] for s in a["sensors"]}
        self.outbox, self.url = outbox, url
        self.told, self.last, self.sent, self.pending = {}, {}, {}, {}   # per zone
        self.lost, self.fusion_down, self.health_told = set(), False, {}
        for line in outbox.read_text(encoding="utf-8").splitlines() if outbox and outbox.exists() else []:
            try:
                m = json.loads(line)
            except ValueError:
                continue
            z = m.get("zone")
            if m.get("to") == "maintenance":
                key = (z, m.get("asset"), m.get("sensor"))
                if m.get("reasons"):
                    self.health_told[key] = tuple(m["reasons"])
                else:
                    self.health_told.pop(key, None)
            elif m.get("acked_by"):
                if self.told.get(z, {}).get("alert_id") == m.get("alert_id"):
                    self.told[z]["acked"] = m["acked_by"]
            elif m.get("level") in ("warning", "critical"):
                self.told[z] = {"alert_id": m["alert_id"], "level": m["level"], "rules": m.get("rules", [])}
            elif m.get("level") == "normal":
                self.told.pop(z, None)

    def on_alert(self, a: Alert):
        prev, self.last[a.zone] = self.last.get(a.zone), a
        told = self.told.get(a.zone)
        if a.level == "unknown":                     # news only if the zone WAS watched (not at start-up)
            if a.zone in self.lost or a.zone not in self.zones or prev is None or prev.level == "unknown":
                return []
            self.lost.add(a.zone)
            return [self.send(a)]
        self.lost.discard(a.zone)
        if RANK[a.level] < 2:
            self.pending.pop(a.zone, None)
            if told is not None and a.level == "normal":
                del self.told[a.zone]
                return [self.send(a)]
            return []
        new = told is None or told["alert_id"] != a.alert_id
        worse = not new and (RANK[a.level] > RANK[told["level"]] or bool(set(rules(a)) - set(told["rules"])))
        if not (new or worse):
            if a.acknowledged and told.get("acked") != a.acknowledged["by"]:
                told["acked"] = by = a.acknowledged["by"]
                text = "\n".join(t("ui", "acked_entry", lang).replace("{zone}", self.zones.get(a.zone, a.zone))
                                 .replace("{by}", by) for lang in ("hi", "en"))
                return [self.write({"ts": a.acknowledged["ts"], "zone": a.zone, "level": a.level,
                                    "alert_id": a.alert_id, "acked_by": by, "text": f"{text}\n{self.url}"})]
            return []
        if a.level != "critical" and new and 0 <= a.ts - self.sent.get(a.zone, -1e18) < QUIET_S:
            self.pending[a.zone] = a                 # held, not lost: flush() delivers it
            return []
        return [self.raise_(a)]

    def flush(self, now):
        """Deliver held raises whose quiet window has ended, if the alarm is still the zone's current one."""
        out = []
        for zone, a in list(self.pending.items()):
            if now - self.sent.get(zone, -1e18) >= QUIET_S:
                del self.pending[zone]
                cur = self.last.get(zone)
                if cur is not None and cur.alert_id == a.alert_id and RANK[cur.level] >= 2:
                    out.append(self.raise_(cur))
        return out

    def on_fusion(self, state, ts):
        down = state == "offline"
        if down == self.fusion_down:
            return []
        self.fusion_down = down
        key = "monitoring_lost" if down else "monitoring_back"
        return [self.write({"ts": ts, "zone": None, "level": "unknown" if down else "normal", "alert_id": None,
                            "text": f"{t('words', key, 'hi')}\n{t('words', key, 'en')}\n{self.url}"})]

    def on_health(self, h: SensorHealth, expiry_s):
        """`expiry_s`: the message's MQTT expiry; a verdict without one is a stale retained leftover: ignored.
        `residual_alone` never reaches anyone (not usable on real data)."""
        if expiry_s is None:
            return []
        key = (h.zone, h.asset, h.sensor)
        reasons = tuple(r for r in h.reasons if r != "residual_alone") if h.status in ("suspect", "failed") else ()
        if key not in self.sensors or h.status == "unknown" or reasons == self.health_told.get(key, ()):
            return []
        if reasons:
            self.health_told[key] = reasons
        else:
            del self.health_told[key]
        zone, asset = self.zones[h.zone], self.names[(h.zone, h.asset)]
        lines = [f"{t('health', h.status if reasons else 'ok', lang)}: {asset}, {h.sensor} ({zone})"
                 + (f": {'; '.join(t('health_reasons', r, lang) for r in reasons)}" if reasons else "")
                 for lang in ("hi", "en")]
        return [self.write({"to": "maintenance", "ts": h.ts, "zone": h.zone, "asset": h.asset, "sensor": h.sensor,
                            "status": h.status if reasons else "ok", "reasons": list(reasons),
                            "text": "\n".join([*lines, self.url])})]

    def raise_(self, a):
        self.pending.pop(a.zone, None)
        if a.level != "critical":
            self.sent[a.zone] = a.ts
        self.told[a.zone] = {"alert_id": a.alert_id, "level": a.level, "rules": rules(a)}
        return self.send(a)

    def send(self, a):
        zone, asset = self.zones.get(a.zone, a.zone), self.names.get((a.zone, a.asset), a.asset)
        cam = (a.zone, a.asset) in self.cameras
        text = f"{describe(a, 'hi', zone, asset, cam)}\n{describe(a, 'en', zone, asset, cam)}\n{self.url}"
        return self.write({"ts": a.ts, "zone": a.zone, "level": a.level, "alert_id": a.alert_id, "rules": rules(a),
                           "text": text})

    def write(self, msg):
        msg = {"to": "supervisor", "channel": "sms (simulated)", **msg, "sms_parts": sms_parts(msg["text"])}
        if self.outbox is not None:
            self.outbox.parent.mkdir(parents=True, exist_ok=True)
            with open(self.outbox, "a", encoding="utf-8") as f:
                f.write(json.dumps(msg, ensure_ascii=False) + "\n")
        return msg


def run_live(url):
    n, inbox = Notifier(url=url), queue.Queue()
    mqtt = client("notify", status=True)
    mqtt.on_message = lambda c, u, m: inbox.put((m.topic, m.payload, getattr(m.properties, "MessageExpiryInterval", None)))
    for topic in ("alert/#", "health/#", "status/fusion"):
        mqtt.subscribe(topic, qos=1)
    print("notifier running: outbox logs/outbox.jsonl (simulated, nothing is sent)", flush=True)
    while True:
        try:
            topic, payload, expiry = inbox.get(timeout=5)
        except queue.Empty:
            topic = None
        msgs = n.flush(time.time())
        try:
            if topic == "status/fusion":
                msgs += n.on_fusion(payload.decode(), time.time())
            elif topic and topic.startswith("health/"):
                msgs += n.on_health(loads(SensorHealth, payload), expiry)
            elif topic:
                msgs += n.on_alert(loads(Alert, payload))
        except (ValueError, TypeError) as e:
            print(f"ignored a bad message on {topic}: {e}", flush=True)
        for m in msgs:
            print(f"to {m['to']} ({m['sms_parts']} SMS part(s)):\n{m['text']}", flush=True)


if __name__ == "__main__":
    run_live(sys.argv[sys.argv.index("--twin-url") + 1] if "--twin-url" in sys.argv else "http://127.0.0.1:8080")
