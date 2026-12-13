// The story, one chapter per part of the plant. Numbers are from results/*.json (measured, not claimed).
// `camera`: where the plant model is seen from (zone or asset to frame, azimuth/elevation in radians, distance
// as a multiple of the target's size). `level`: the ISA-101 alarm colour the zone shows in this chapter.

export const HERO = {
  statement: "Every factory|accident starts as|a *signal* nobody|was watching.",   // | = forced line break (the hero is exactly 4 lines)
  lede: "EnerShield watches the wires, machines, air and people of a small Indian factory, and points to the one thing that needs you now.",
};

export const CHAPTERS = [
  {
    id: "electrical",
    zone: "electrical-panel-room", focus: "panel-2", level: "critical",
    camera: { az: 0.9, el: 0.48, dist: 3.2 },
    place: "Electrical panel room", guard: "ElectroGuard",
    hazard: "arc_fault",
    how: { name: "Judged by the standards", text: "IEEE 1159 for sags, swells and interruptions; IEEE 519 for harmonics; IEC 61008 for leakage; IEC 61000-4-30 for how to measure." },
    statement: "A *30* *mA* leak can stop a heart. The breaker waits for 10 amps.",
    lede: "ElectroGuard reads the supply 10,000 times a second and names the fault while the breaker is still waiting.",
    hero: { visual: "arc", title: "Arc fault, caught by its shape",
            text: "An arcing connection makes the current go flat near zero and crackle. The guard measures both, every cycle.",
            legend: [["level", "Flat near zero: arcing"], ["ink", "Current, cycle by cycle"], ["dash", "Healthy current"]],
            stat: { value: "10,000", label: "current samples a second, so every half-cycle is seen" } },
    sensors: [
      { name: "Voltage waveform", spec: "10 kHz", part: "ZMPT101B isolated module", does: "Sags, swells, flicker and harmonics, judged by IEEE 1159 and IEEE 519." },
      { name: "Current waveform", spec: "10 kHz", part: "SCT-013 split-core CT", does: "Short circuits, overloads and arcing, from the current's shape." },
      { name: "Earth leakage", spec: "30 mA", part: "Core-balance CT", does: "Alarms at 30 mA, the level an RCD trips at (IEC 61008)." },
    ],
    result: { value: 0, suffix: "", label: "false alarms on 200 synthetic healthy-supply waveforms (IEEE 1159 equations), at 20 to 50 dB noise",
              more: "Of 200 each: sags and harmonics all caught, swells 98 %, flicker 98.5 %, interruptions 90.5 %. Every simulated short, arc, leak and overload caught." },
  },
  {
    id: "machine",
    zone: "assembly-line", focus: "motor-1", level: "warning",
    camera: { az: -0.35, el: 0.42, dist: 4.2 },
    place: "Assembly line", guard: "MachineGuard",
    hazard: "bearing_fault",
    how: { name: "Learns what healthy sounds like", text: "A baseline of 30 vibration features from the running machine; anything far from it is flagged, then envelope analysis names the part." },
    statement: "Bearings fail for *weeks* before they seize.",
    lede: "MachineGuard hears the defect frequency rise long before heat or noise gives it away, and says which part is wearing.",
    hero: { visual: "spectrum", title: "The defect has a frequency",
            text: "A cracked inner race strikes the balls at a rate set by the bearing's geometry. That peak grows in the envelope spectrum.",
            legend: [["level", "Defect peaks: BPFI, 2×, 3×"], ["ink", "Envelope spectrum"]],
            stat: { value: "162 Hz", label: "inner-race defect frequency at 1,797 rpm (CWRU test bearing)" } },
    sensors: [
      { name: "Vibration", spec: "12 kHz", part: "ADXL345, IIS3DWB for production", does: "12,000 samples a second; bearing, imbalance, misalignment, looseness." },
      { name: "Motor current", spec: "Per phase", part: "SCT-013 split-core CT", does: "Overload, jams and phase loss from the motor's current signature." },
      { name: "Temperature and sound", spec: "16 kHz", part: "Surface probe and microphone", does: "A second opinion that confirms what vibration found." },
    ],
    result: { value: 75, suffix: " h", label: "or more of steady warning before failure on each of NASA's four run-to-failure bearings (75 to 159 hours)",
              more: "Trained only on healthy machines, so it works on a motor that has never failed before." },
  },
  {
    id: "vision",
    zone: "assembly-line", focus: "cam-2", level: "warning",
    camera: { az: 0.05, el: 0.82, dist: 1.85, zoneView: true },
    place: "Assembly line", guard: "VisionGuard",
    hazard: "zone_intrusion",
    how: { name: "Private by design", text: "Built for India's DPDP Act 2023: no faces, no identities, no stored video. By default only counts and rule values reach the plant network; a live picture for signed-in operators is switched on per camera." },
    statement: "Helmets come off when *nobody* is looking.",
    lede: "VisionGuard watches the CCTV a factory already has for missing PPE, people inside danger zones and falls.",
    hero: { visual: "vision", title: "Counts leave the camera, not video",
            text: "Frames are read in memory and thrown away. The plant sees how many people, how many without a helmet, how many in the danger zone.",
            legend: [["level", "Person in the danger zone"], ["ink", "Person seen"], ["amber", "Scan: frame read, then dropped"]],
            stat: { value: "3", label: "numbers leave the camera: people, without a helmet, in the danger zone" } },
    sensors: [
      { name: "Existing CCTV", spec: "2 fps", part: "Any RTSP camera", does: "No new cameras to buy; one per line is enough to start." },
      { name: "Helmets and vests", spec: "17 classes", part: "RF-DETR detector, trained on SH17", does: "Checks each visible head for a helmet and each person for a vest." },
      { name: "Falls and man down", spec: "10 s", part: "Pose estimation, per tracked person", does: "A fast fall to the floor, or someone lying still for 10 seconds. A fallen person stays flagged until someone checks." },
    ],
    result: { value: 69, suffix: " %", label: "mAP50 for the PPE detector on SH17's validation images, never used for training",
              more: "Falls at 2 frames a second: 72 % caught on GMDCSA-24 (12 of 81 everyday clips raised a false alarm), 60 % on CAUCAFall (2 of 50). Missing helmet flagged with 86 % precision and 72 % recall, missing vest 84 % and 96 %. We publish the misses." },
  },
  {
    id: "air",
    zone: "solvent-store", focus: "air-node-1", level: "advisory",
    camera: { az: 0.55, el: 0.5, dist: 3.4 },
    place: "Solvent store", guard: "AirGuard",
    hazard: "flammable_gas",
    how: { name: "Limits a safety officer already uses", text: "The Factories Act's exposure limits for CO and H₂S, 10 and 20 % of the explosive limit, and 19.5 % oxygen. Past a limit, the zone is Critical whatever its rating." },
    statement: "Solvent vapour is *invisible* until it finds a spark.",
    lede: "AirGuard tracks flammable vapour against its explosive limit, and the toxic gases a nose can't trust.",
    hero: { visual: "gas", title: "Alarm well below the explosive limit",
            text: "Industry practice raises an alarm at 10 % of the lower explosive limit and evacuates at 25 %. The guard also tracks how fast it is rising.",
            legend: [["ink", "Flammable vapour, % of LEL"], ["advisory", "Alarm at 10 % LEL"], ["critical", "Evacuate at 25 % LEL"]],
            stat: { value: "25 %", label: "of the lower explosive limit: the store is evacuated" } },
    sensors: [
      { name: "Flammable gas", spec: "10 % LEL", part: "MQ-2 / MQ-5, catalytic bead for production", does: "LPG, methane and solvent vapour as a percentage of the explosive limit." },
      { name: "Carbon monoxide", spec: "ppm", part: "MQ-7, electrochemical for production", does: "Incomplete combustion from boilers and forklifts." },
      { name: "Oxygen and H₂S", spec: "19.5 % O₂", part: "Electrochemical cells", does: "Confined spaces, tanks and pits." },
    ],
    result: { value: 0, suffix: "", label: "false alarms in 10 hours of simulated healthy air",
              more: "Every simulated leak, CO, H₂S, smoke and heat fault was caught, and low oxygen once below 19.5 %. The limits are the Factories Act's and gas-detector practice; the gas channels are simulated until real nodes exist." },
  },
  {
    id: "process",
    zone: "boiler-house", focus: "boiler-1", level: "advisory",
    camera: { az: -0.75, el: 0.4, dist: 2.6 },
    place: "Boiler house", guard: "ProcessGuard",
    hazard: "overpressure",
    how: { name: "Reads what is already there", text: "Most boilers already have pressure and level transmitters. ProcessGuard listens on 4–20 mA or Modbus; nothing is replaced." },
    statement: "A boiler gives *hours* of warning in its pressure and water level.",
    lede: "ProcessGuard reads the transmitters a plant already has and watches the trend, not just the limit.",
    hero: { visual: "pressure", title: "The trend comes before the trip",
            text: "Pressure creeping toward the safety valve while the drum level falls is a pattern, long before either crosses a limit.",
            legend: [["ink", "Pressure"], ["dim", "Drum water level"], ["warning", "Safety valve set point"]],
            stat: { value: "2 min", label: "to flag a gauge that has stopped moving; a plain alarm never fires" } },
    sensors: [
      { name: "Pressure", spec: "4–20 mA", part: "4–20 mA transmitter or 0.5–4.5 V transducer", does: "Boiler, vessel and line overpressure." },
      { name: "Drum water level", spec: "Low-low", part: "Ultrasonic or float switch", does: "Low water, the classic cause of boiler explosions." },
      { name: "Existing instruments", spec: "Modbus", part: "Modbus RTU or 4–20 mA", does: "Reads the plant's own transmitters; nothing replaced." },
    ],
    result: { value: 8, suffix: " min", label: "of warning before the drum runs dry after a feedwater pump trips, against about 4 minutes from a plain low-level alarm",
              more: "A gauge that has stopped moving is flagged in about 2 minutes; a plain alarm never fires. Simulated boiler; the stuck-gauge rule is checked against real transmitter noise." },
  },
];

export const FUSION = {
  statement: "Five guards. *One* answer per zone.",
  lede: "The fusion engine weighs every guard's view by how likely the hazard is and how much harm the zone can do, like a safety officer's 5 × 5 risk matrix, and raises one alarm instead of a hundred.",
  cards: [
    { name: "No data is never safe", text: "A silent sensor turns its zone hatched grey, never green. Losing data never clears an alarm." },
    { name: "Alarms that calm down", text: "Raise after 2 seconds, clear after 10, never repeat within 30 (ISA-18.2). Critical is never delayed." },
    { name: "Every alarm says why", text: "The bearing frequency, the leakage current, the person count: the evidence travels with the alarm." },
    { name: "Every incident is logged", text: "Each raise, change and clear is written with its evidence, ready for the incident report." },
  ],
};

export const SIM = {
  statement: "Simulated today. A *₹600* sensor node tomorrow. Nothing else changes.",
  lede: "Virtual sensors replay real recordings over MQTT. A real ESP32 publishes the same messages, so the guards, fusion and twin don't notice the switch.",
  datasets: ["CWRU bearings", "NASA IMS run-to-failure", "IEEE 1159 power events", "MultimodalGasData (MQ sensors)", "SKAB process", "CAUCAFall and GMDCSA-24 falls", "SH17 PPE"],
};

export const CTA = {
  statement: "Watch it *live*.",
  lede: "Open the live twin of the demo plant. Inject a fault and watch the zone change colour.",
};
