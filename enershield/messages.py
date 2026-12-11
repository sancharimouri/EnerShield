"""Message formats and MQTT topics shared by every part of EnerShield.

    plant/{zone}/{asset}/{sensor}   Reading   one sensor value, or a short waveform
    risk/{guard}/{zone}/{asset}/{sensor}  Risk  one Guard's opinion of one machine, from one sensor (or channel)
    alert/{zone}                    Alert     the zone's risk level, retained so a new screen sees it at once
    sim/cmd                         dict      fault injection for the simulator

Every message is JSON. Times are Unix seconds.
"""
import json
from dataclasses import asdict, dataclass, field
from pathlib import Path

LEVELS = ["normal", "advisory", "warning", "critical"]   # plus "unknown": no data, never shown as safe
BROKER = ("127.0.0.1", 1883)


@dataclass
class Reading:
    zone: str
    asset: str
    sensor: str
    type: str                          # vibration, temperature, voltage_waveform, ... (plant.json)
    unit: str
    ts: float
    value: float | None = None         # scalar sensors
    fs: float | None = None            # waveform sensors: samples per second ...
    values: list[float] | None = None  # ... and the samples; values[0] was taken at ts

    @property
    def topic(self):
        return f"plant/{self.zone}/{self.asset}/{self.sensor}"


@dataclass
class Risk:
    guard: str
    zone: str
    asset: str
    sensor: str                        # the sensor (or channel) this opinion comes from: one view per sensor
    hazard: str                        # bearing_fault, gas_leak, fall, ...
    score: float                       # 0 = fine, 1 = certain danger now
    confidence: float                  # how much the Guard trusts its own score
    ts: float
    ttl_s: float = 30                  # after this, silence means "no data"
    evidence: dict[str, float] = field(default_factory=dict)   # the numbers behind the score

    @property
    def topic(self):
        return f"risk/{self.guard}/{self.zone}/{self.asset}/{self.sensor}"


@dataclass
class Alert:
    zone: str
    level: str                         # LEVELS or "unknown"
    ts: float
    alert_id: str = ""                 # one id per alarm, from raised to cleared
    state: str = "updated"             # raised, updated, cleared or unknown
    risk: int = 0                      # likelihood x zone severity, 1-25 (5x5 risk matrix)
    hazard: str | None = None
    asset: str | None = None
    message: str = ""
    causes: list[dict] = field(default_factory=list)   # the Risks behind the level, strongest first
    escalation: dict | None = None     # {"rule", "because", "also"}: a cross-hazard rule made it critical
    no_data_from: list[str] = field(default_factory=list)   # "guard/asset/sensor" that went silent

    @property
    def topic(self):
        return f"alert/{self.zone}"


def dumps(msg) -> str:
    return json.dumps(asdict(msg))


def loads(cls, payload):
    return cls(**json.loads(payload))


def plant(path=Path(__file__).with_name("plant.json")) -> dict:
    return json.loads(Path(path).read_text())


def client(name: str):
    """A connected MQTT client that runs its network loop in the background."""
    import paho.mqtt.client as mqtt
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=name)
    c.connect(*BROKER)
    c.loop_start()
    return c
