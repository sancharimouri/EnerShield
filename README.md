# EnerShield

Five AI "Guards" watch a factory for machine, electrical, gas, boiler and worker-safety hazards. A fusion engine turns their scores into one risk level per zone, shown live on a 2D control-room view (SOC) and a 3D twin of the plant.

| Guard | Watches | Learns from |
|---|---|---|
| MachineGuard | bearing damage, motor overheating | CWRU and NASA IMS bearing data |
| ElectroGuard | sags, swells, harmonics, flicker, arcs, shorts, leakage, overload | IEEE 1159 waveforms (synthetic) |
| AirGuard | flammable gas, CO, H₂S, low oxygen, smoke, heat | MQ-sensor gas dataset |
| ProcessGuard | boiler low water, pressure creep, stuck gauges | SKAB, a simulated boiler |
| VisionGuard | missing PPE, people in danger zones, falls | SH17 (RF-DETR detector), MediaPipe pose |

A sensor trust service tells a failing sensor from a failing machine, so a loose probe doesn't raise a false alarm and a real fault is never hidden as "bad sensor".

## Where the code comes from

Team Rookiez built an earlier EnerShield prototype before HackOdisha 6.0. This repository ports and condenses parts of that code (the Guards, fusion, the simulator, the twin pages) and adds work done during the hackathon (12–13 Dec 2026). Ported results were re-run and match the earlier ones.

## Run the demo

Needs Docker and [uv](https://docs.astral.sh/uv/).

```bash
uv sync
uv run python -m enershield.sim fetch      # CWRU bearing and gas data into data/ (not in git)
docker compose up -d mosquitto             # MQTT broker on 127.0.0.1:1883
uv run python -m enershield.demo --open-demo op-demo
```

Open http://127.0.0.1:8080 (SOC) or http://127.0.0.1:8080/factory.html (3D twin). The simulator plays a plant tour: one real fault per zone in turn. Click "Inject" on a zone to start a fault yourself; "Acknowledge" and "Shelve" handle alarms. Ctrl+C stops everything; each service logs to `logs/`.

- Cameras: add `--camera cam-3 --camera cam-4`. Needs the detector in `models/vision/` (exported by `notebooks/01_train_ppe_detector.ipynb`). A laptop CPU runs about one detector frame per second in all, so pick a few cameras.
- Without `--open-demo` visitors can only watch. Add an operator with `uv run python -m enershield.twin add-operator NAME`. Sign-in is plain HTTP, so keep the twin on localhost.
- Layout editor: `/editor.html`. Commissioning walk (place machines on the floor; AR on Android Chrome): `/walk.html`.

Tests: `uv run pytest -q tests/`.

## Results

From `results/*.json`. `uv run python -m enershield.<guard> evaluate` reproduces each file (some need the larger datasets: NASA IMS, SKAB).

- **MachineGuard:** no alarm on healthy CWRU data; every CWRU fault alarmed within 3 s. On the NASA IMS run-to-failure tests it alarmed steadily 75–159 h before failure.
- **ElectroGuard:** 90–100 % per disturbance class, 200 synthetic waveforms each. Every own-simulator fault (short, arc, leakage, overload, unbalance, lost neutral) caught.
- **AirGuard:** no alarm in 10 h of healthy air; every gas, smoke and heat fault caught in 5 of 5 runs (oxygen only once it drops below the 19.5 % safe limit).
- **ProcessGuard:** warns 1–11 min before a boiler hard limit (feedwater loss: 8 min).
- **VisionGuard detector:** mAP50 0.69 on the SH17 validation set (never used for training).
- **Gas classifier:** 93.6 % accuracy on held-out data.

## Demo footage and data licences

- Camera clips in `enershield/web/media/cams/` are demo footage, never evidence: a stock clip from Pexels (Pexels licence) and clips we generated with Wan 2.1 (Apache-2.0 model). The pages label them.
- SH17 is CC BY-NC-SA 4.0, so the PPE detector is for non-commercial demo use only.
- CWRU, NASA IMS, SKAB and the gas dataset belong to their authors.

## Licence

MIT, see `LICENSE`.
