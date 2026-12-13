<div align="center">

<a href="https://enershield-ai.vercel.app/">
  <img src="docs/readme/hero.gif" alt="EnerShield home page: the logo assembles, then the 3D plant and the headline 'Every factory accident starts as a signal nobody was watching'" width="100%">
</a>

<h1>EnerShield AI</h1>

<p><b>Five AI Guards, one live digital twin, sensors that check themselves.</b><br>
Industrial safety for India's small factories (MSMEs), built by Team Rookiez at HackOdisha 6.0.</p>

<a href="https://enershield-ai.vercel.app/"><img alt="Live website" src="https://img.shields.io/badge/live-website-ffb12b?style=for-the-badge&labelColor=0b0f12"></a>
<a href="https://youtu.be/jijRLBjkePk"><img alt="Demo video" src="https://img.shields.io/badge/demo-video-ffb12b?style=for-the-badge&labelColor=0b0f12&logo=youtube&logoColor=e6eaea"></a>
<a href="https://enershield-ai.vercel.app/index.html"><img alt="Open the SOC" src="https://img.shields.io/badge/open-the_SOC-d6ad5c?style=for-the-badge&labelColor=0b0f12"></a>
<a href="https://enershield-ai.vercel.app/factory.html"><img alt="3D twin" src="https://img.shields.io/badge/open-3D_twin-d6ad5c?style=for-the-badge&labelColor=0b0f12"></a>
<a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-9aa2a6?style=for-the-badge&labelColor=0b0f12"></a>

<p>
  <a href="#what-it-is"><b>What it is</b></a> ·
  <a href="#the-five-guards"><b>Guards</b></a> ·
  <a href="#how-it-fits-together"><b>Architecture</b></a> ·
  <a href="#results"><b>Results</b></a> ·
  <a href="#run-it-locally"><b>Run locally</b></a> ·
  <a href="TRACKS.md"><b>Sponsor tracks</b></a>
</p>

</div>

<table>
  <tr>
    <td width="50%"><img src="docs/readme/soc.gif" alt="The Safety Operations Center: a live floor map, zone alerts, guard scores and an alert log" width="100%"></td>
    <td width="50%"><img src="docs/readme/twin.gif" alt="The 3D twin: the plant in orbit view, a zone glowing as its alert rises, then the walk view" width="100%"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Safety Operations Center (SOC)</b> · live floor map, alerts, acknowledge / shelve</sub></td>
    <td align="center"><sub><b>3D twin</b> · orbit, walk and plan views, readings and cameras in place</sub></td>
  </tr>
</table>

## What it is

**A small factory has machines, electrical panels, a boiler, solvents and people, and usually no one watching all of
them at once.** EnerShield puts one AI "Guard" on each family of hazards, fuses their scores into one risk level per
zone, and shows it live on a 2D control-room view and a 3D twin of the plant.

- 🛡️ **Five Guards**, each trained or tuned on real public data for its own hazards.
- 🔗 **One risk per zone.** The fusion engine combines all five on a 5 × 5 risk matrix and escalates across hazards
  (a person standing next to a failing machine counts for more than either alone).
- 🧪 **Sensors that check themselves.** A trust service tells a failing sensor from a failing machine, so a loose
  probe goes to maintenance and never hides a real alarm.
- 🗺️ **Your own factory in minutes.** Draw the floor plan in the layout editor, then walk the floor with a phone to
  place machines; every view reads that one layout file.
- 🇮🇳 **Hindi and English** everywhere, and incident-report drafts in both for the safety officer.

> [!NOTE]
> The sensors in the demo are **simulated**: real public datasets (bearings, power events, gas, boiler process) are
> replayed over MQTT exactly as ESP32 sensor nodes would send them, so the same code runs on real hardware.
> Camera clips are a Pexels stock clip and AI-generated clips, labelled on screen as demo footage.

## The five Guards

<img src="docs/readme/collage-guards.jpg" alt="The five Guards as gold line drawings: MachineGuard (motor and pump), ElectroGuard (panels), ProcessGuard (boiler), AirGuard (solvent store), VisionGuard (camera over a conveyor), and the fusion engine" width="100%">

| Guard | Watches | How | Learns from |
|---|---|---|---|
| ⚙️ **MachineGuard** | bearing damage, motor overheating | vibration envelope spectrum, bearing fault frequencies, healthy-baseline scoring | CWRU and NASA IMS bearings |
| ⚡ **ElectroGuard** | sags, swells, harmonics, flicker, arcs, shorts, 30 mA leakage, overload, hot joints | IEEE 1159 classes, IEC flicker (Pst), class-10 thermal model | IEEE 1159 waveforms (synthetic) |
| 🔥 **ProcessGuard** | boiler low water, pressure creep, stuck gauges | trend to the hard limit, frozen-gauge check | SKAB, a simulated PI-controlled boiler |
| 🌫️ **AirGuard** | flammable gas, CO, H₂S, low oxygen, smoke, heat | legal / standard limits, random-forest gas classifier | MultimodalGasData (MQ sensors) |
| 👷 **VisionGuard** | missing PPE, people in danger zones, falls | RF-DETR detector (ONNX) + MediaPipe pose | SH17; checked on CAUCAFall, GMDCSA-24, Construction-PPE |

<table>
  <tr>
    <td width="50%"><img src="docs/readme/guards.gif" alt="Home page chapters: ElectroGuard's 30 mA leakage scene and MachineGuard's bearing spectrum" width="100%"></td>
    <td width="50%"><img src="docs/readme/camera-fall.jpg" alt="VisionGuard's labelled camera frame: a worker on the floor marked FALLEN and FALL LATCHED, in an AI-generated clip" width="100%"></td>
  </tr>
  <tr>
    <td align="center"><sub>Each Guard's chapter on the home page, with its measured results</sub></td>
    <td align="center"><sub>VisionGuard on the boiler-floor camera · AI-generated clip, labelled <i>SYNTHETIC</i></sub></td>
  </tr>
</table>

## Is it the machine, or the sensor?

A vibration sensor that falls off its bracket reads exactly like a motor at rest: silence looks like safety. The
**sensor trust service** asks the part first (its own self-test, 4–20 mA loop current, restart flags), then its
neighbours on the same node (run contact, motor current), and only then decides. A statistical verdict can lower a
Guard's confidence; it can **never** silence a hard limit or a gas reading.

<table>
  <tr>
    <td width="50%"><img src="docs/readme/trust.gif" alt="Sensor trust story: the motor goes quiet, the part's diagnostics fail, the neighbours disagree, the verdict is fix the sensor" width="100%"></td>
    <td width="50%"><img src="docs/readme/design.gif" alt="Factory design story: start from a floor plan, set the scale, zones snap together, machines, cameras and sensors placed, the layout checked and saved" width="100%"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Sensor trust</b> · the machine or the sensor?</sub></td>
    <td align="center"><sub><b>Factory design</b> · draw your factory, the twin follows</sub></td>
  </tr>
</table>

## Build your own plant

| | |
|---|---|
| <img src="docs/readme/editor.gif" alt="Layout editor: tracing zones over a floor plan, adding machines and cameras" width="100%"> | **Layout editor** (`/editor.html`). Load a floor-plan image, set its scale with two clicks, trace zones, drop machines, cameras and sensors. The server checks the layout against the same contract every Guard uses before it saves a new file. |
| <img src="docs/readme/walk.gif" alt="Commissioning walk: the plant map with a machine being placed" width="100%"> | **Commissioning walk** (`/walk.html`). On the factory floor: scan a sensor node's QR label, tap where the machine stands. In Chrome on Android, WebXR AR aligns the plan to the real room from two corners. Open it on a phone from the QR code on the page. |

## How it fits together

```mermaid
flowchart LR
  subgraph Plant["Plant floor (simulated today, ESP32 nodes next)"]
    S1[Vibration · current · temperature]
    S2[Voltage and current waveforms]
    S3[Gas · O₂ · smoke · heat]
    S4[Boiler level · pressure]
    C[CCTV cameras]
  end
  S1 & S2 & S3 & S4 -->|MQTT plant/#| B[(Mosquitto broker)]
  C --> VG
  B --> MG[MachineGuard] & EG[ElectroGuard] & AG[AirGuard] & PG[ProcessGuard]
  B --> TR[Sensor trust]
  TR -->|health/#| MG & EG & PG
  MG & EG & AG & PG & VG[VisionGuard] -->|risk/#| F[Fusion engine]
  F -->|alert/#| TW[Twin server]
  F --> N[Notifier · Hindi / English]
  F --> R[Incident report drafts<br/>Prune · Featherless]
  F --> CW[Cyberwave digital twins]
  TW -->|server-sent events| SOC[SOC 2D] & T3D[3D twin] & H[Home page]
```

<details>
<summary><b>What's in the repo</b></summary>

```
enershield/
├── sim.py              plant simulator: real datasets replayed as sensor readings over MQTT
├── instrument.py       the sensor parts (MEMS, DS18B20, 4–20 mA, MQ cells) and their faults
├── machineguard.py     bearings and motor heat
├── electroguard.py     power quality, arcs, shorts, leakage, overload
├── processguard.py     boiler level and pressure
├── airguard.py         gas, oxygen, smoke, heat
├── visionguard.py      PPE, danger zones, falls (RF-DETR + MediaPipe)
├── trust.py            sensor trust: machine fault or sensor fault?
├── fusion.py           one risk level per zone, escalation rules, incident log
├── notify.py           supervisor and maintenance messages (Hindi first)
├── report.py           incident report drafts (Prune, Featherless)
├── cyberwave_bridge.py zones and machines mirrored as Cyberwave twins
├── twin.py             web server: live feed, operator sign-in, layout check and save
├── demo.py             one command starts everything
├── plant.json          the demo plant's layout (zones, machines, cameras, sensors)
└── web/                SOC, 3D twin, layout editor, commissioning walk, built home page
home/                   the home page source (React, Vite, GSAP, three.js)
notebooks/              Kaggle notebooks: PPE detector training, gas classifier, vision evaluation
results/                every number in this README, as JSON
tests/                  pytest suite
```

</details>

## Results

Every number comes from a file in [`results/`](results); `uv run python -m enershield.<guard> evaluate` reproduces it.
Test sets were never used for training or for picking thresholds.

<table>
  <tr>
    <td width="50%"><img src="docs/readme/chart-lead-time.png" alt="Bar chart: minutes of warning before the hard limit. Boiler feedwater loss 8.2, pressure creep 11.2 / 4.2 / 1.1; CO 11.6, H2S 11.0 and 6.7, solvent 5.5 and 1.4" width="100%"></td>
    <td width="50%"><img src="docs/readme/chart-electroguard.png" alt="Bar chart: ElectroGuard catches 90 to 100 % of each IEEE 1159 class and 100 % of every own-simulator fault" width="100%"></td>
  </tr>
</table>

| Guard | Test | Result |
|---|---|---|
| ⚙️ MachineGuard | CWRU bearing faults · healthy CWRU data | every fault alarmed within **3 s** · **0** false alarms |
| ⚙️ MachineGuard | NASA IMS run-to-failure | steady alarm **75–159 h** before failure |
| ⚡ ElectroGuard | 200 synthetic waveforms per IEEE 1159 class | **90–100 %** per class; every short, arc, leakage, overload caught |
| 🔥 ProcessGuard | simulated boiler faults, 5 runs each | warns **1–11 min** before the hard limit (feedwater loss: **8.2 min**) |
| 🌫️ AirGuard | 10 h healthy air · gas, smoke, heat faults | **0** false alarms · every fault caught in **5 of 5** runs |
| 🌫️ Gas classifier | MultimodalGasData, held-out 30 % | **93.6 %** accuracy (one MQ-2 alone: 23 %) |
| 👷 PPE detector | SH17 validation set (1,620 images) | mAP50 **0.69** · person AP50 0.92 |
| 👷 Missing PPE | Construction-PPE, 200 images | helmet precision **0.86** / recall 0.72 · vest 0.84 / 0.96 |
| 👷 Falls at 2 fps | CAUCAFall · GMDCSA-24 | **30 / 50** and **56 / 78** falls caught · false alarms on 4 % and 15 % of everyday clips |

> [!IMPORTANT]
> The weak spots are kept on record: falls are caught at 60–72 % on a 2 fps CPU budget, ball-bearing faults are
> alarmed but not always named, and a learned sensor-vs-machine model was dropped because it called late bearing
> damage a sensor fault. Details in [`results/`](results) and the notebooks.

## Built with

<p>
<img alt="Python" src="https://img.shields.io/badge/Python-0b0f12?style=flat-square&logo=python&logoColor=ffb12b">
<img alt="NumPy" src="https://img.shields.io/badge/NumPy_·_SciPy-0b0f12?style=flat-square&logo=numpy&logoColor=d6ad5c">
<img alt="scikit-learn" src="https://img.shields.io/badge/scikit--learn-0b0f12?style=flat-square&logo=scikitlearn&logoColor=ffb12b">
<img alt="PyTorch" src="https://img.shields.io/badge/PyTorch_(training)-0b0f12?style=flat-square&logo=pytorch&logoColor=d6ad5c">
<img alt="ONNX Runtime" src="https://img.shields.io/badge/ONNX_Runtime-0b0f12?style=flat-square&logo=onnx&logoColor=e6eaea">
<img alt="OpenCV" src="https://img.shields.io/badge/OpenCV-0b0f12?style=flat-square&logo=opencv&logoColor=ffb12b">
<img alt="MediaPipe" src="https://img.shields.io/badge/MediaPipe-0b0f12?style=flat-square&logo=google&logoColor=d6ad5c">
<img alt="MQTT" src="https://img.shields.io/badge/MQTT_·_Mosquitto-0b0f12?style=flat-square&logo=mqtt&logoColor=e6eaea">
<img alt="three.js" src="https://img.shields.io/badge/three.js-0b0f12?style=flat-square&logo=threedotjs&logoColor=e6eaea">
<img alt="React" src="https://img.shields.io/badge/React-0b0f12?style=flat-square&logo=react&logoColor=d6ad5c">
<img alt="Vite" src="https://img.shields.io/badge/Vite_·_GSAP-0b0f12?style=flat-square&logo=vite&logoColor=ffb12b">
<img alt="WebXR" src="https://img.shields.io/badge/WebXR_AR-0b0f12?style=flat-square&logo=googlechrome&logoColor=e6eaea">
<img alt="Docker" src="https://img.shields.io/badge/Docker-0b0f12?style=flat-square&logo=docker&logoColor=d6ad5c">
<img alt="Kaggle" src="https://img.shields.io/badge/Kaggle_GPU-0b0f12?style=flat-square&logo=kaggle&logoColor=ffb12b">
<img alt="Google Cloud" src="https://img.shields.io/badge/Google_Cloud-0b0f12?style=flat-square&logo=googlecloud&logoColor=e6eaea">
<img alt="Vercel" src="https://img.shields.io/badge/Vercel-0b0f12?style=flat-square&logo=vercel&logoColor=e6eaea">
</p>

**Sponsor tools:** Cyberwave (digital twins), Prune (AI gateway for report drafts), Featherless (Hindi model).
What we built with each, and the proof: [**TRACKS.md**](TRACKS.md).

## Run it locally

Needs Docker and [uv](https://docs.astral.sh/uv/).

```bash
uv sync
uv run python -m enershield.sim fetch      # CWRU bearing and gas data into data/ (not in git)
docker compose up -d mosquitto             # MQTT broker on 127.0.0.1:1883
uv run python -m enershield.demo --open-demo op-demo
```

| Page | Address |
|---|---|
| Home page | http://127.0.0.1:8080/home/ |
| Safety Operations Center | http://127.0.0.1:8080 |
| 3D twin | http://127.0.0.1:8080/factory.html |
| Layout editor | http://127.0.0.1:8080/editor.html |
| Commissioning walk | http://127.0.0.1:8080/walk.html |

The simulator plays a plant tour: one real fault per zone in turn. Click **Inject** on a zone to start one yourself;
**Acknowledge** and **Shelve** handle alarms. Ctrl+C stops everything; each service logs to `logs/`.

<details>
<summary><b>More options</b></summary>

- **Cameras:** add `--camera cam-3 --camera cam-4`. Needs the detector in `models/vision/` (exported by
  `notebooks/01_train_ppe_detector.ipynb`). A laptop CPU runs about one detector frame per second in all, so pick a
  few cameras.
- **Operators:** without `--open-demo` visitors can only watch. Add an operator with
  `uv run python -m enershield.twin add-operator NAME`. Sign-in is plain HTTP, so keep the twin on localhost.
- **Home page:** `cd home && npm ci && npm run build` writes the built page into `enershield/web/home/`.
- **Tests:** `uv run pytest -q tests/`.

</details>

## Where the code comes from

Team Rookiez built an earlier EnerShield prototype before HackOdisha 6.0. This repository ports and condenses parts of
that code (the Guards, fusion, the simulator, the twin pages) and adds the work done during the hackathon
(12–13 Dec 2026). Ported results were re-run and match the earlier ones.

## Credits and licences

<details>
<summary><b>Data, models and footage</b></summary>
<br>

- **Bearings:** CWRU Bearing Data Center (Case Western Reserve University); NASA IMS bearings (NASA Prognostics
  Center of Excellence; IMS, University of Cincinnati).
- **Gas:** MultimodalGasData (CC BY 4.0). **Process:** SKAB, Skoltech Anomaly Benchmark.
- **Vision:** SH17 (CC BY-NC-SA 4.0, so the PPE detector is for non-commercial demo use only); CAUCAFall;
  GMDCSA-24 (MIT); Construction-PPE.
- **Power events:** IEEE 1159 waveforms generated in-house from the standard's event definitions.
- **Demo footage:** a Pexels stock clip (Pexels licence) and clips we generated with Wan 2.1 (Apache-2.0 model),
  labelled on screen; never used as evidence.
- **Fonts:** SIL Open Font License.

</details>

**Licence:** code under [MIT](LICENSE). Datasets and models keep their own licences, some of them non-commercial.

<div align="center">
<br>
<sub>Designed and built by <b>Team Rookiez</b> (Sanchari Mouri, Saptak Saha, Gargee Ghosh) for <b>HackOdisha 6.0</b> · 12–13 December 2026</sub>
</div>
