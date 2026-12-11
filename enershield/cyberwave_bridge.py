"""Mirror the plant on Cyberwave: one environment, one twin per machine and camera, and every zone alert as a twin alert.

    python -m enershield.cyberwave_bridge        needs CYBERWAVE_API_KEY (in .env) and fusion running

Machines are Cyberwave cylinders and cameras their standard camera, placed at their plant.json position (metres).
A zone alert goes to the twin of the machine it names (else the zone's first machine); it is resolved when the zone clears.
"""
import sys
import time

from enershield.messages import Alert, client, loads, plant

SEVERITY = {"advisory": "info", "warning": "warning", "critical": "critical", "unknown": "warning"}
SHAPE = {"camera": "cyberwave/standard-cam"}     # everything else is a cylinder


def action(alert: Alert, is_open: bool):
    """What to do on Cyberwave for one zone alert: ("create" | "update" | "resolve", severity) or None."""
    if alert.level == "normal" or alert.state == "cleared":
        return ("resolve", None) if is_open else None
    sev = SEVERITY[alert.level]
    return ("update", sev) if is_open else ("create", sev)


def title(alert: Alert) -> str:
    if alert.level == "unknown":
        return f"{alert.zone}: no data from {', '.join(alert.no_data_from) or 'any sensor'}"
    rule = f" ({alert.escalation['rule']})" if alert.escalation else ""
    return f"{alert.zone}: {alert.level} {alert.hazard or ''}{rule}".strip()


class Bridge:
    def __init__(self, cw, layout):
        self.cw = cw
        name = f"EnerShield: {layout['name']}"
        env = next((e for e in cw.environments.list() if e.name == name), None) or cw.environments.create(name=name)
        self.env = env.uuid
        have = {t.name: t for t in cw.twins.list(environment_id=self.env)}
        self.twins, self.first, self.open = {}, {}, {}
        for z in layout["zones"]:
            things = [(a, a.get("kind", "")) for a in z.get("assets", [])] + [(c, "camera") for c in z.get("cameras", [])]
            for thing, kind in things:
                tid = thing["id"]
                data = have.get(tid) or cw.twins.create(
                    asset_id=cw.assets.get_by_registry_id(SHAPE.get(kind, "cyberwave/cylinder")).uuid,
                    environment_id=self.env, name=tid, description=thing.get("name", ""),
                    position_x=thing["x"], position_y=thing["y"], position_z=0,
                    metadata={"zone": z["id"], "kind": kind})
                self.twins[tid] = data.uuid
            self.first[z["id"]] = (z.get("assets") or z.get("cameras"))[0]["id"]

    def on_alert(self, alert: Alert):
        todo = action(alert, alert.zone in self.open)
        if not todo:
            return
        verb, sev = todo
        if verb == "resolve":
            self.open.pop(alert.zone).resolve()
        elif verb == "update":
            self.open[alert.zone].update(name=title(alert), description=alert.message, severity=sev)
        else:
            twin = self.cw.twin(twin_id=self.twins[alert.asset if alert.asset in self.twins else self.first[alert.zone]])
            self.open[alert.zone] = twin.alerts.create(
                title(alert), description=alert.message, severity=sev, alert_type=alert.hazard or "no_data",
                source_type="simulation", metadata={"alert_id": alert.alert_id, "risk": alert.risk})


def main():
    import cyberwave
    bridge = Bridge(cyberwave.Cyberwave(), plant())
    print(f"mirrored {len(bridge.twins)} machines and cameras on Cyberwave", flush=True)
    mqtt = client("cyberwave-bridge")
    mqtt.on_message = lambda c, u, m: bridge.on_alert(loads(Alert, m.payload))
    mqtt.subscribe("alert/#")
    while True:     # ponytail: one REST call per alert change on paho's thread; queue them if Cyberwave gets slow
        time.sleep(1)


if __name__ == "__main__":
    sys.exit(main())
