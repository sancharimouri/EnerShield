"""Fusion: every Guard's opinions in, one alert level per zone out.

- Risk = likelihood x zone severity on a 5x5 matrix (HIRA). Likelihood 1 below a Guard's own alarm line (score 0.5);
  above it, score x confidence spreads over 2-5. Bands: 1-4 normal, 5-9 advisory, 10-16 warning, 17-25 critical.
- No data is never "safe": a zone starts Unknown, and a source that goes silent can't leave it Normal. Losing data
  never clears an alarm: the silent view behind it is held until that source speaks again.
- Few, meaningful alarms (ISA-18.2): raise after 2 s and 2 events; clear or step down after 10 s and 3 events; the
  same machine and hazard isn't raised again at the same or a lower level within 30 s and 6 events. Getting worse
  is immediate, and Critical is never delayed. An alarm raised 3 times within an hour (and 60 events) latches: it
  clears only after a full quiet hour.
- Escalation rules across hazards (named, always Critical): flammable gas near an ignition source (here or next
  door), a person in the danger zone of a failing machine, a person in toxic or oxygen-poor air, and any reading
  past a legal or standard hard limit.
- Operators (ISA-18.2), on cmd/fusion/{ack,shelve,retire}/{account}, answered on cmd/fusion/result/{account}:
  acknowledge the zone's current alarm (by alert_id): it stays on that alarm while it lasts at the same or a lower
  level, and is lost when it gets worse. Shelve an advisory or warning view of one machine + hazard for at most 8 h
  with a reason: it leaves the zone level but stays listed; it comes back on expiry, when it gets worse, or when it
  leads a critical rule. Critical is never shelvable. Take a sensor out of service once it has been silent for 10
  min: never one last critical or behind a critical rule, its alarm acknowledged first, never by the open-demo
  account; logged to logs/retired.jsonl first, enrolled again the moment it reports. Shelves survive a restart
  (logs/shelves.json).

    python -m enershield.fusion run [--speed 2]    alert/{zone} (retained) + logs/incidents.jsonl
    python -m enershield.fusion evaluate           -> results/fusion.json
"""
import json
import math
import sys
import time
from dataclasses import asdict
from pathlib import Path

from enershield.messages import LEVELS, Alert, Risk, client, dumps, loads, plant

RANK = {lvl: i for i, lvl in enumerate(LEVELS)}
ALARMS = ("advisory", "warning", "critical")
RAISE_S, RAISE_N = 2, 2
CLEAR_S, CLEAR_N = 10, 3
SUPPRESS_S, SUPPRESS_N = 30, 6
CHATTER_S, CHATTER_N, CHATTER_RAISES = 3600, 60, 3
LATCH_NOTE = " Repeating alarm: latched until it stays clear for an hour."
IGNITION = {"arc_fault", "short_circuit", "electrical_overload", "overheating", "panel_overheating", "smoke"}
FUEL = {"flammable_gas", "oxygen_enrichment"}
TOXIC_AIR = {"toxic_gas", "oxygen_deficiency"}
MACHINE = {"bearing_fault", "abnormal_vibration", "overheating"}
DOWN = ("fallen", "man_down", "fall_latched")
MAX_SHELF_S, RETIRE_SILENT_S = 8 * 3600, 600       # VisionGuard: someone is on the floor, seen or not


def likelihood(score, confidence):
    return 1 if score < 0.5 else min(5, 1 + math.floor(4 * min(max(score * confidence, 0.0), 1.0) + 1e-9))


def level_for(risk):
    return "normal" if risk <= 4 else "advisory" if risk <= 9 else "warning" if risk <= 16 else "critical"


def name(h):
    return h.replace("_", " ")


# ---------------------------------------------------------------- escalation rules
def active(v, hazards):
    return v.hazard if v.hazard in hazards and likelihood(v.score, v.confidence) >= 2 else None


def people(v):
    """People a camera knows are there: seen now, or fallen and no longer seen (a latched fall)."""
    if v.guard != "visionguard":
        return 0
    return max(v.evidence.get("persons", 0), 1 if any(v.evidence.get(k, 0) > 0 for k in DOWN) else 0)


def escalation(zone, views, adjacent, severity, watches):
    """Every rule that holds: [(rule, because, [views behind it])], most specific first."""
    here, hits = views.get(zone, []), []
    for gas in here:                    # flammable gas here + ignition here or next door
        if (fuel := active(gas, FUEL)):
            ign = next(((z, v, h) for z in [zone, *adjacent.get(zone, [])] for v in views.get(z, [])
                        if (h := active(v, IGNITION)) and (v.guard, v.asset) != (gas.guard, gas.asset)), None)
            if ign:
                z, v, h = ign
                hits.append(("flammable_gas_near_ignition", f"{name(fuel).capitalize()} on {gas.asset} with an ignition "
                             f"source {'in this zone' if z == zone else 'in ' + z}: {name(h)} on {v.asset}. Isolate "
                             f"{v.asset} and evacuate.", [gas, v]))
                break
    if not hits:                        # ignition here + flammable gas next door: the people who must isolate it are here
        for v in here:
            if (h := active(v, IGNITION)):
                gas = next(((z, g, f) for z in adjacent.get(zone, []) for g in views.get(z, []) if (f := active(g, FUEL))), None)
                if gas:
                    z, g, f = gas
                    hits.append(("flammable_gas_near_ignition", f"{name(h).capitalize()} on {v.asset} here, next to "
                                 f"{name(f)} in {z}. Isolate {v.asset} now; keep people out of {z}.", [v, g]))
                    break
    intruders = [v for v in here if active(v, {"zone_intrusion"})]
    for m in here:                      # a machine failing at warning level + a person in its danger zone
        h = active(m, MACHINE)
        near = [p for p in intruders if m.asset in watches.get(p.asset, {m.asset})]
        if h and near and RANK[level_for(likelihood(m.score, m.confidence) * severity[zone])] >= RANK["warning"]:
            hits.append(("person_at_failing_machine", f"{name(h).capitalize()} on {m.asset} while {near[0].asset} sees "
                         f"a person in the danger zone. Stop {m.asset} or clear the area.", [m, near[0]]))
            break
    seen = sorted((v for v in here if people(v)), key=lambda v: not any(v.evidence.get(k, 0) > 0 for k in DOWN))
    for a in here:                      # toxic or oxygen-poor air + people present
        if (h := active(a, TOXIC_AIR)) and seen:
            down = any(seen[0].evidence.get(k, 0) > 0 for k in DOWN)
            hits.append(("person_in_toxic_air", f"{name(h).capitalize()} on {a.asset} with "
                         f"{'a person down' if down else 'people'} seen by {seen[0].asset}. "
                         f"{'Rescue only with breathing apparatus; ' if down else ''}Evacuate the zone.", [a, seen[0]]))
            break
    for v in here:                      # a reading past a legal or standard limit
        if "over_limit" in v.evidence:
            hits.append(("hard_limit", f"{name(v.hazard).capitalize()} on {v.asset} is past its limit of "
                         f"{v.evidence['over_limit']:g}. Follow the emergency procedure.", [v]))
            break
    return hits


# ---------------------------------------------------------------- engine
class Zone:
    def __init__(self, severity):
        self.severity, self.views, self.events = severity, {}, 0     # (guard, asset, sensor) -> latest Risk
        self.alert = None
        self.pending = self.cleared = self.latched = None
        self.raises, self.held = [], set()
        self.shelved, self.ack, self.dirty = {}, None, False   # (asset, hazard) -> shelf; (id, level, what, who)


class Fusion:
    def __init__(self, layout=None, clock=time.monotonic, speed=1.0, wall=time.time, log_dir=None, demo_accounts=()):
        layout = layout or plant()
        self.wall, self.log_dir, self.demo = wall, Path(log_dir) if log_dir else None, set(demo_accounts)
        self.clock = lambda: clock() * speed          # event-time seconds (only differences matter)
        self.zones = {z["id"]: Zone(z["severity"]) for z in layout["zones"]}
        self.adjacent = {z["id"]: z.get("adjacent", []) for z in layout["zones"]}
        self.severity = {z["id"]: z["severity"] for z in layout["zones"]}
        self.watches = {c["id"]: {a["id"], *c.get("also_watches", [])} for z in layout["zones"]
                        for c in z.get("cameras", []) for a in z["assets"]
                        if any(s["id"] == c.get("armed_by") for s in a["sensors"])}   # camera -> the machine(s) it guards
        self.nodes, self.n = {}, 0                    # (guard, asset) -> (newest ts, clock when it came)
        for zid in self.zones:
            self.zones[zid].alert = self.unknown(zid, "Not monitored yet: no Guard has reported here.", new_id=True)
        self.load_shelves()

    # ---------------- operators
    def view_level(self, z, v):
        L = likelihood(v.score, v.confidence)
        return "normal" if L == 1 else level_for(L * z.severity)

    def on_ack(self, zone, alert_id, by):
        """Acknowledge the zone's current alarm. Returns why it was refused, or None."""
        z = self.zones.get(zone)
        if z is None:
            return f"unknown zone {zone}"
        a = z.alert
        if a.level not in ALARMS:
            return "nothing to acknowledge: the zone has no active alarm"
        if a.alert_id != alert_id:
            return "that alarm is no longer current (it was replaced or cleared); look again"
        if a.acknowledged:
            return f"already acknowledged by {a.acknowledged['by']}"
        z.ack = (a.alert_id, a.level, what(a), {"by": by, "ts": self.wall()})
        z.alert, z.dirty = self.with_ack(z, Alert(**asdict(a))), True
        return None

    @staticmethod
    def with_ack(z, a):
        """An acknowledgement stays on its alarm while it is no worse and about the same thing."""
        if z.ack is not None:
            aid, level, about, who = z.ack
            if a.alert_id == aid and a.level in ALARMS and RANK[a.level] <= RANK[level] and what(a) == about:
                a.acknowledged = who
                return a
            z.ack = None
        a.acknowledged = None
        return a

    def on_shelve(self, zone, asset, hazard, by, reason="", minutes=60, action="shelve"):
        """Shelve (or unshelve) one machine + hazard. Returns why it was refused, or None."""
        z, key = self.zones.get(zone), (asset, hazard)
        if z is None:
            return f"unknown zone {zone}"
        if action == "unshelve":
            if key not in z.shelved:
                return f"{asset} {hazard} is not shelved"
            self.unshelve(z, key)
        else:
            if not str(reason).strip() or not 0 < minutes <= MAX_SHELF_S / 60:
                return "a reason and 1-480 minutes are needed"
            levels = [self.view_level(z, v) for v in z.views.values() if self.fresh(v) and (v.asset, v.hazard) == key]
            if not any(lv != "normal" for lv in levels):
                return f"no active {hazard} alarm with live data on {asset} to shelve (a silent source's can't be)"
            level = max(levels, key=RANK.get)
            if level == "critical" or z.alert.level == "critical" and (z.alert.asset, z.alert.hazard) == key:
                return "critical alarms are never shelved"
            hits = self.escalate(zone) if z.alert.escalation else None
            if hits and any(v.zone == zone and v.asset == asset for v in hits[0][2]):
                return f"{asset} is behind a critical rule ({hits[0][0]}): never shelved"
            z.shelved[key] = {"asset": asset, "hazard": hazard, "level": level, "by": by, "reason": reason,
                              "until": self.wall() + minutes * 60}
            if z.latched == key:                     # the operator owns it now: it clears with the normal delay
                z.latched = None
        z.dirty = True
        self.save_shelves()
        return None

    def on_retire(self, zone, guard, asset, sensor, by, reason=""):
        """Take a dead or removed sensor out of service so a warning-or-lower alarm it holds can clear."""
        z, key = self.zones.get(zone), (guard, asset, sensor)
        if by in self.demo:
            return "the open demo account can't take sensors out of service"
        if z is None or key not in z.views:
            return f"{'/'.join(key)} is not a data source in {zone}"
        v = z.views[key]
        ts, at = self.nodes[(guard, asset)]
        silent = ts + self.clock() - at - v.ts                      # by its own clock: a restart can't shortcut it
        if silent < RETIRE_SILENT_S:
            return f"{'/'.join(key)} reported {silent:.0f} s ago: only a sensor silent for 10 min can be taken out of service"
        if self.view_level(z, v) == "critical" or any((zone, *key) in zz.held for zz in self.zones.values()
                                                      if zz.alert.escalation):
            return (f"{'/'.join(key)} was last critical or is behind a critical rule: the hazard may have destroyed it; "
                    "check the place in person")
        a = z.alert
        if a.level in ("advisory", "warning") and a.asset == asset and not a.acknowledged:
            return "acknowledge the alarm this sensor holds first"
        if self.log_dir is None:
            return "no log to record it in: nothing changed"
        try:                                         # logged FIRST: no record, no change
            self.log_dir.mkdir(parents=True, exist_ok=True)
            with open(self.log_dir / "retired.jsonl", "a") as f:
                f.write(json.dumps({"ts": self.wall(), "zone": zone, "source": "/".join(key), "by": by, "reason": reason}) + "\n")
        except OSError as e:
            return f"could not log the change ({e.__class__.__name__}): nothing changed"
        del z.views[key]
        z.shelved.pop((asset, v.hazard), None)       # a returning sensor must not come back silenced
        z.dirty = True
        self.save_shelves()
        return None

    @staticmethod
    def unshelve(z, key):
        """The zone 'cleared' while shelved is no evidence the alarm ended: it must come back at once."""
        z.shelved.pop(key, None)
        if z.cleared is not None and (z.cleared[2], z.cleared[3]) == key:
            z.cleared = None

    def update_shelves(self, z, fresh):
        for key, sh in list(z.shelved.items()):
            worse = any((v.asset, v.hazard) == key and RANK[self.view_level(z, v)] > RANK[sh["level"]] for v in fresh)
            if worse or self.wall() >= sh["until"]:
                self.unshelve(z, key)
                z.dirty = True
                self.save_shelves()

    def load_shelves(self):
        try:
            path = self.log_dir / "shelves.json" if self.log_dir else None
            for zid, items in (json.loads(path.read_text()) if path and path.exists() else {}).items():
                for sh in items:
                    if zid in self.zones and self.wall() < sh["until"] <= self.wall() + MAX_SHELF_S:
                        self.zones[zid].shelved[(sh["asset"], sh["hazard"])] = sh
        except (OSError, ValueError, KeyError, TypeError):    # a damaged file loses the shelves: the safe side
            pass

    def save_shelves(self):
        if self.log_dir:
            self.log_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.log_dir / "shelves.tmp"
            tmp.write_text(json.dumps({zid: list(z.shelved.values()) for zid, z in self.zones.items() if z.shelved}))
            tmp.replace(self.log_dir / "shelves.json")

    def on_risk(self, r: Risk):
        z = self.zones.get(r.zone)
        if z is None:
            return
        node = self.nodes.get((r.guard, r.asset))
        if node is None or r.ts >= node[0]:           # each machine's view ages on its OWN clock
            self.nodes[(r.guard, r.asset)] = (r.ts, self.clock())
        z.views[(r.guard, r.asset, r.sensor)] = r
        z.events += 1

    def fresh(self, r):
        ts, at = self.nodes[(r.guard, r.asset)]
        return ts + self.clock() - at - r.ts <= r.ttl_s

    def new_id(self, zone):
        self.n += 1
        return f"{zone}-{int(time.time())}-{self.n}"

    def unknown(self, zone, message, new_id=False, stale=()):
        z = self.zones[zone]
        return Alert(zone, "unknown", time.time(), self.new_id(zone) if new_id else z.alert.alert_id, "unknown",
                     message=message, no_data_from=list(stale))

    def tick(self):
        """Re-judge every zone now; returns the alerts to publish."""
        return [a for zone in self.zones if (a := self.step(zone)) is not None]

    def step(self, zone):
        z = self.zones[zone]
        cand, ca, stale = self.assess(zone)
        out = self.decide(zone, cand, ca, stale)
        shelved = sorted(z.shelved.values(), key=lambda s: (s["asset"], s["hazard"]))
        if out is None and (stale != z.alert.no_data_from or shelved != z.alert.shelved):
            # who went silent (or came back), and what is shelved, is always news
            base = strip_notes(z.alert.message) if z.alert.level != "unknown" else ""
            z.alert = Alert(**asdict(z.alert) | {"no_data_from": stale, "shelved": shelved,
                                                 "message": (base + shelf_note(shelved) + no_data(stale)).strip()
                                                 or "Not monitored."})
            out = z.alert
        if out is None and z.dirty:                  # an operator changed it: publish at once
            out = z.alert
        z.dirty = False
        return out

    def assess(self, zone):
        """(candidate level, candidate Alert or None, silent sources)."""
        z = self.zones[zone]
        if not z.views:
            return "unknown", None, []
        fresh = [v for k, v in sorted(z.views.items()) if self.fresh(v)]
        stale = ["/".join(k) for k, v in sorted(z.views.items()) if not self.fresh(v)]
        alarming = z.alert.level in ALARMS
        held = [z.views[tuple(k.split("/"))] for k in stale if alarming
                and likelihood(z.views[tuple(k.split("/"))].score, z.views[tuple(k.split("/"))].confidence) > 1]
        pool = fresh + held
        hits = self.escalate(zone)
        self.update_shelves(z, fresh)
        for v in (hits[0][2] if hits else []):       # a view behind a critical rule is never shelved
            if v.zone == zone and (v.asset, v.hazard) in z.shelved:
                self.unshelve(z, (v.asset, v.hazard))
                self.save_shelves()
        shelved = sorted(z.shelved.values(), key=lambda s: (s["asset"], s["hazard"]))
        active = [v for v in pool if (v.asset, v.hazard) not in z.shelved]   # shelved views count as likelihood 1
        best = max(active, key=lambda v: (likelihood(v.score, v.confidence), v.score), default=None)
        L = likelihood(best.score, best.confidence) if best else 1
        if not pool or (L == 1 and stale):
            # the alarm's cause cleared on fresh data while an unrelated source is silent: it ends into Unknown
            cleared = alarming and not held and not hits
            return "unknown", self.unknown(zone, no_data(stale).strip(), stale=stale) if cleared else None, stale
        risk = L * z.severity
        level = "normal" if L == 1 else level_for(risk)
        causes = [{"guard": v.guard, "asset": v.asset, "sensor": v.sensor, "hazard": v.hazard, "score": v.score,
                   "confidence": v.confidence} for v in sorted(pool, key=lambda v: -v.score)]
        if hits and L >= 2:                           # a compound hazard: above the matrix, named and explained
            rule, because, related = hits[0]
            because += "".join(f" Also: {b}" for _, b, _ in hits[1:])
            return "critical", Alert(zone, "critical", time.time(), "", "updated", risk, related[0].hazard,
                                     related[0].asset, f"CRITICAL: {because} (zone's own risk {risk}/25)"
                                     + shelf_note(shelved) + no_data(stale),
                                     causes, {"rule": rule, "because": because, "also": [h[0] for h in hits[1:]]},
                                     stale), stale
        msg = (f"{level.upper()}: {name(best.hazard)} on {best.asset} (score {best.score:.2f}, confidence "
               f"{best.confidence:.1f}, risk {risk}/25)") if level != "normal" else \
            ("Normal apart from shelved alarms, which are still active." if shelved else
             "Normal: all monitored equipment within healthy limits.")
        if level != "normal" and z.latched == (best.asset, best.hazard):
            msg += LATCH_NOTE
        msg += shelf_note(shelved)
        return level, Alert(zone, level, time.time(), "", "updated", risk, best.hazard if level != "normal" else None,
                            best.asset if level != "normal" else None, msg + no_data(stale), causes, None, stale), stale

    def escalate(self, zone):
        """While a zone is escalated, the views behind it count even when silent: losing data never clears it."""
        z = self.zones[zone]
        held = z.held if z.alert.escalation else set()
        views = {zid: [v for k, v in sorted(zz.views.items()) if self.fresh(v) or (zid, *k) in held]
                 for zid, zz in self.zones.items()}
        hits = escalation(zone, views, self.adjacent, self.severity, self.watches)
        if hits:
            z.held = {(zone, v.guard, v.asset, v.sensor) for v in hits[0][2] if (v.guard, v.asset, v.sensor) in z.views}
        return hits

    def decide(self, zone, cand, ca, stale):
        """ISA-18.2 timing: when a candidate level becomes the zone's alert."""
        z, now = self.zones[zone], self.clock()
        cur, aid = z.alert.level, z.alert.alert_id
        quiet = (CHATTER_S, CHATTER_N) if z.latched and z.latched == (z.alert.asset, z.alert.hazard) else (CLEAR_S, CLEAR_N)
        if cand == "unknown":
            if ca is None:
                z.pending = None
            if cur == "unknown" or (cur != "normal" and ca is None):
                return None                           # an active alarm + data loss: kept
            if cur == "normal":
                return self.set(zone, self.unknown(zone, no_data(stale).strip() or "Not monitored.", True, stale))
            if not self.waited(z, "down", cand, now, *quiet):
                return None
            z.latched, z.cleared = None, (now, z.events, z.alert.asset, z.alert.hazard, cur)
            return self.set(zone, ca, state="cleared", alert_id=aid)
        if cur == "unknown" and cand == "normal":
            return self.set(zone, ca, alert_id=aid)
        if cand == cur:
            if z.alert.escalation and not ca.escalation:   # a rule ending at the same level: clear delay
                if not self.waited(z, "down", cand, now, CLEAR_S, CLEAR_N):
                    return None
                return self.set(zone, ca, alert_id=aid)
            z.pending = None
            if cand != "normal" and news(ca) != news(z.alert):
                return self.set(zone, ca, alert_id=aid)
            self.set(zone, ca, state=z.alert.state, alert_id=aid)
            return None
        if RANK[cand] > RANK.get(cur, -1):
            if cur in ("advisory", "warning"):            # getting worse: immediate
                return self.set(zone, ca, alert_id=aid)
            if cand != "critical":                        # Critical is never delayed or suppressed
                c = z.cleared
                if c and (ca.asset, ca.hazard) == (c[2], c[3]) and RANK[cand] <= RANK[c[4]] \
                        and (now - c[0] < SUPPRESS_S or z.events - c[1] < SUPPRESS_N):
                    return None
                if not self.waited(z, "up", cand, now, RAISE_S, RAISE_N):
                    return None
            z.pending = None
            if self.repeating(z, now, ca) and LATCH_NOTE not in ca.message:
                ca.message = ca.message.split(" No data from:")[0] + LATCH_NOTE + no_data(stale)
            return self.set(zone, ca, state="raised", alert_id=self.new_id(zone))
        if not self.waited(z, "down", cand, now, *quiet):   # stepping down or clearing
            return None
        if cand == "normal":
            z.latched, z.cleared = None, (now, z.events, z.alert.asset, z.alert.hazard, cur)
            return self.set(zone, ca, state="cleared", alert_id=aid)
        return self.set(zone, ca, alert_id=aid)

    @staticmethod
    def waited(z, direction, cand, now, seconds, events):
        if not z.pending or z.pending[0] != direction:
            z.pending = (direction, cand, now, z.events)
        if now - z.pending[2] >= seconds and z.events - z.pending[3] + 1 >= events:
            z.pending = None
            return True
        return False

    @staticmethod
    def repeating(z, now, ca):
        z.raises = [r for r in z.raises if now - r[0] < CHATTER_S or z.events - r[1] < CHATTER_N]
        z.raises.append((now, z.events, ca.asset, ca.hazard))
        if sum((r[2], r[3]) == (ca.asset, ca.hazard) for r in z.raises) >= CHATTER_RAISES:
            z.latched = (ca.asset, ca.hazard)
        return z.latched == (ca.asset, ca.hazard)

    def set(self, zone, alert, **changes):
        z = self.zones[zone]
        shelved = sorted(z.shelved.values(), key=lambda s: (s["asset"], s["hazard"]))
        z.alert = self.with_ack(z, Alert(**asdict(alert) | changes | {"shelved": shelved}))
        return z.alert


def what(a):
    """What an acknowledgement is about: the machine, the hazard and the rule the operator saw."""
    return a.asset, a.hazard, a.escalation and a.escalation["rule"]


def shelf_note(shelved):
    return (" Shelved: " + ", ".join(f"{s['asset']} {name(s['hazard'])} (by {s['by']})" for s in shelved) + ".") \
        if shelved else ""


def strip_notes(msg):
    for marker in (" Shelved:", " No data from:"):
        msg = msg.split(marker)[0]
    return msg


def no_data(stale):
    return f" No data from: {', '.join(stale)}." if stale else ""


def news(a):
    """What an operator would act on at an unchanged level (a drifting score is not news)."""
    return (a.asset, a.hazard, a.escalation and a.escalation["rule"], a.no_data_from, a.risk,
            sorted({(c["guard"], c["asset"]) for c in a.causes}))


# ---------------------------------------------------------------- evaluation
def replay(events, severity=3):
    """MachineGuard's events through fusion in real time (clock = event time): raises, and whether alerted."""
    t = [0.0]
    f = Fusion({"zones": [{"id": "rig", "severity": severity, "assets": [{"id": "bearing", "sensors": []}]}]},
               clock=lambda: t[0])
    raises, first, alerted = 0, None, []
    for i, e in enumerate(events):
        t[0] = e.ts - events[0].ts
        f.on_risk(e)
        for a in f.tick():
            if a.state == "raised":
                raises += 1
                first = i if first is None else first
        alerted.append(f.zones["rig"].alert.level in ALARMS)
    return {"raises": raises, "first_raise_index": first, "alerted": alerted}


def episodes(flags):
    return sum(1 for i, a in enumerate(flags) if a and (i == 0 or not flags[i - 1]))


def evaluate_ims():
    """NASA IMS run-to-failure, 10-minute files: how many alarms would an operator see, and how early?"""
    from enershield.machineguard import IMS_RUNS, ims_events, sustained_onset
    out = {}
    for run in IMS_RUNS:
        ev, hours, _ = ims_events(run)
        on = [e.score >= 0.5 for e in ev]
        onset = sustained_onset(on)
        r = replay(ev)
        out[run] = {"failure": IMS_RUNS[run][2], "alert_raises": r["raises"],
                    "premature_raises": episodes(r["alerted"][:onset] if onset is not None else r["alerted"]),
                    "machineguard_premature_episodes": episodes(on[:onset] if onset is not None else on),
                    "first_alert_hours_before_failure": None if r["first_raise_index"] is None else round(hours(r["first_raise_index"]), 1),
                    "machineguard_sustained_onset_hours_before_failure": None if onset is None else round(hours(onset), 1),
                    "time_in_alert_after_onset": None if onset is None else round(sum(r["alerted"][onset:]) / len(r["alerted"][onset:]), 3)}
    return out


def evaluate_sensor_faults():
    """Healthy CWRU with each sensor fault, through MachineGuard then fusion. Separable faults (stuck, bias, drift,
    dense spikes, dropout) must raise 0 alerts; sparse spikes, gain and noise can't be told apart with one sensor."""
    import numpy as np

    from enershield.machineguard import HEALTHY, MachineGuard, back_to_back, fit_motor
    from enershield.sim import load_cwru, split
    key, fit = ("assembly-line", "motor-1"), fit_motor()
    base = [w for k in HEALTHY for w in back_to_back(split(load_cwru(k))[1])] * 3
    rng = np.random.default_rng(0)
    faults = {"stuck": lambda x, t: np.full(len(x), x[0]), "bias": lambda x, t: x + 0.5,
              "spike_dense": lambda x, t: x + (rng.random(len(x)) < 0.002) * rng.choice([-1.0, 1.0], len(x)) * 4.0,
              "spike_sparse": lambda x, t: x + (rng.random(len(x)) < 0.0003) * rng.choice([-1.0, 1.0], len(x)) * 1.5,
              "gain": lambda x, t: x * 1.5, "noise": lambda x, t: x + rng.normal(0, 0.05, len(x)),
              "drift": lambda x, t: x + 0.01 * (t + np.arange(len(x)) / 12000), "dropout": None}
    out = {}
    for name_, fault in faults.items():
        g = MachineGuard(baselines={key: fit})
        if fault is None:                            # 30 % of the windows never arrive
            ev = [g.window(*key, "vib-1", w, 1000.0 + i) for i, w in enumerate(base) if rng.random() >= 0.3]
        else:
            ev = [g.window(*key, "vib-1", fault(w, float(i)), 1000.0 + i) for i, w in enumerate(base)]
        out[name_] = {"alert_raises": replay(ev)["raises"]}
    return out


def evaluate():
    return {"ims_alarm_hygiene": evaluate_ims(), "sensor_faults_on_healthy_cwru": evaluate_sensor_faults()}


def run_live(speed=1.0, log=Path("logs/incidents.jsonl"), demo=()):
    f = Fusion(speed=speed, log_dir=log.parent, demo_accounts=demo)
    mqtt = client("fusion", will=("status/fusion", "offline"))
    mqtt.publish("status/fusion", "online", qos=1, retain=True)
    lock = __import__("threading").Lock()             # commands arrive on paho's thread, ticks on this one

    def on_message(c, u, m):
        with lock:
            if not m.topic.startswith("cmd/"):
                return f.on_risk(loads(Risk, m.payload))
            # ponytail: the account is the topic's last part, unauthenticated; broker logins + ACLs sign it
            _, _, action, by = m.topic.split("/")
            try:
                cmd = json.loads(m.payload)
                why = (f.on_ack(cmd["zone"], cmd["alert_id"], by) if action == "ack" else
                       f.on_shelve(cmd["zone"], cmd["asset"], cmd["hazard"], by, cmd.get("reason", ""),
                                   float(cmd.get("minutes", 60)), cmd.get("action", "shelve")) if action == "shelve" else
                       f.on_retire(cmd["zone"], cmd["guard"], cmd["asset"], cmd["sensor"], by, cmd.get("reason", ""))
                       if action == "retire" else f"unknown command {action}")
            except (ValueError, KeyError, TypeError) as e:
                why = f"bad command: {e}"
            c.publish(f"cmd/fusion/result/{by}", json.dumps({"action": action, "ok": why is None, "why": why}))
    mqtt.on_message = on_message
    mqtt.subscribe("risk/#")
    for action in ("ack", "shelve", "retire"):
        mqtt.subscribe(f"cmd/fusion/{action}/+")
    log.parent.mkdir(exist_ok=True)
    print("fusion running", flush=True)
    while True:
        time.sleep(1)
        with lock:
            alerts = f.tick()
        for a in alerts:
            mqtt.publish(a.topic, dumps(a), qos=1, retain=True)
            with log.open("a") as fh:
                fh.write(dumps(a) + "\n")


if __name__ == "__main__":
    if sys.argv[1:2] == ["evaluate"]:
        res = evaluate()
        Path("results").mkdir(exist_ok=True)
        Path("results/fusion.json").write_text(json.dumps(res, indent=2))
        print(json.dumps(res, indent=2))
    else:
        arg = lambda k, d: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d   # noqa: E731
        run_live(float(arg("--speed", 1.0)), demo=[arg("--demo-account", None)] if "--demo-account" in sys.argv else ())
