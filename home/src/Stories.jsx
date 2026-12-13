// Two pinned scroll stories after the live twin: sensor trust ("is it the machine, or the sensor?") and factory
// design (the layout editor and the commissioning walk). A story is one drafting frame that stays on screen while
// its steps change: the step text is all or nothing (it rises in whole), the drawing adds layers per step, and only
// the walls assembling in the design story follow the scroll itself (the --p variable, 0..1 across the section).
import { useEffect, useMemo, useRef, useState } from "react";
import plant from "../../enershield/plant.json";

const clamp01 = v => Math.min(1, Math.max(0, v));

function Story({ id, no, name, meta, steps, per = 72, vis, onStep }) {
  const sec = useRef(null), stage = useRef(null);
  const [step, setStep] = useState(0);
  useEffect(() => {
    const n = steps.length;
    const upd = () => {
      const r = sec.current.getBoundingClientRect(), span = r.height - innerHeight;
      const p = span > 0 ? clamp01(-r.top / span) : 0;
      stage.current.style.setProperty("--p", p.toFixed(4));
      setStep(Math.min(n - 1, Math.floor(p * n)));
      const pinned = r.top <= 1 && r.bottom >= innerHeight - 1;
      sec.current.classList.toggle("is-pinned", pinned);
    };
    addEventListener("scroll", upd, { passive: true }); addEventListener("resize", upd); upd();
    return () => { removeEventListener("scroll", upd); removeEventListener("resize", upd); };
  }, [steps.length]);
  useEffect(() => onStep?.(step), [step]);
  const s = steps[step];
  return (
    <section className={`story story--${id}`} id={id} ref={sec} style={{ height: `${steps.length * per + 100}vh` }}>
      <div className="story__stage" ref={stage} data-step={step}>
        <div className="story__frame" aria-hidden="true"><i /><i /><i /><i /></div>
        <p className="story__meta story__meta--l">{no} · {name}</p>
        <p className="story__meta story__meta--r">{meta}</p>
        {s.card ? (
          <h2 className="story__card" key={step}>{s.card.map((l, i) => <span key={i} style={{ "--i": i }}>{l}</span>)}</h2>
        ) : (
          <div className="story__text" key={step}>
            <p className="story__idx">[{String(step).padStart(2, "0")} / {String(steps.length - 1).padStart(2, "0")}]</p>
            <h3 className="story__h">{s.title}</h3>
            <p className="story__body">{s.body}</p>
            {s.cta && <div className="story__cta">{s.cta.map(([t, href]) => <a key={href} className="btn" href={href}>{t}</a>)}</div>}
          </div>
        )}
        <ol className="story__steps" aria-hidden="true">
          {steps.slice(1).map((x, i) => <li key={i} className={i + 1 === step ? "on" : i + 1 < step ? "done" : ""}>{x.short}</li>)}
        </ol>
        {step < steps.length - 1 && <p className="story__hint">[ SCROLL TO CONTINUE ]</p>}
        <div className={`story__vis ${s.card ? "is-dim" : ""}`}>{vis(step)}</div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------- sensor trust story
const TRUST_STEPS = [
  { card: ["Is it the machine,", "or the sensor?"] },
  { short: "Silence", title: "02:47. Motor 1 goes quiet.", body: "The conveyor motor's vibration drops to almost nothing. Either the motor has stopped, or we have just lost our eyes on it." },
  { short: "Doubt", title: "Silence looks like safety. It isn't.", body: "An accelerometer hanging off its bracket reads exactly like a motor at rest. A plain threshold would call the zone normal and stop worrying." },
  { short: "Ask the part", title: "First, ask the part itself.", body: "Every node reports its own diagnostics. The accelerometer fails its self-test, and gravity now points along the wrong axis: it has come off its mount." },
  { short: "Ask the neighbours", title: "Then ask its neighbours.", body: "Three witnesses sit on the same node. The run contact says running; the current clamp says the motor is drawing load; only the vibration says stopped. The odd one out is the suspect." },
  { short: "Verdict", title: "The verdict: fix the sensor, keep watching.", body: "The sensor is marked suspect, not the machine. MachineGuard keeps its last verdict instead of reading silence as healthy, the SOC lists the sensor under \"needing attention\", and maintenance gets one message." },
  { short: "Agreement", title: "When all three agree, it is the machine.", body: "Vibration rising, current climbing, contact running: no witness disagrees, so the bearing alarm goes out at full confidence. A sensor verdict can lower a Guard's confidence to 0.5, never below, and never touches a legal limit or gas.",
    cta: [["Open the SOC", "../index.html"]] },
];

function trace(seed, n, amp, base, spikes = 0) {       // a repeating line (drawn twice for a seamless loop)
  let r = seed; const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
  const pts = Array.from({ length: n }, (_, i) => {
    const s = spikes && i % spikes < 2 ? (rnd() - 0.5) * amp * 3.2 : 0;
    return base + Math.sin(i * 0.7) * amp * 0.35 + (rnd() - 0.5) * amp + s;
  });
  pts[n - 1] = pts[0];
  return [...pts, ...pts.slice(1)].map((y, i) => `${i ? "L" : "M"}${(i * 220 / (n - 1)).toFixed(1)} ${y.toFixed(1)}`).join(" ");
}

function TrustVis({ step }) {
  const T = useMemo(() => ({
    vib: trace(3, 56, 16, 0, 9), flat: trace(5, 56, 1.4, 0), high: trace(7, 56, 30, 0, 5),
    cur: trace(11, 56, 4, 0), curHigh: trace(13, 56, 6, -12),
  }), []);
  const quiet = step >= 1 && step <= 5, agree = step >= 6;
  const rows = [
    ["VIBRATION", "vib-1 · accelerometer", agree ? T.high : quiet ? T.flat : T.vib, agree ? "warn" : step >= 5 ? "suspect" : ""],
    ["MOTOR CURRENT", "current-1 · SCT-013 clamp", agree ? T.curHigh : T.cur, ""],
    ["RUN CONTACT", "run-1 · auxiliary contact", "M0 -14 L440 -14", ""],
  ];
  const vote = [agree ? "RUNNING · RISING" : "SAYS STOPPED", agree ? "LOAD RISING" : "DRAWING LOAD", "RUNNING"];   // per row
  const on = k => (step >= k ? "on" : "");
  return (
    <svg viewBox="0 0 720 440" className="tv" role="img" aria-label="Motor 1 with its accelerometer, current clamp and run contact wired to one sensor node, and their live readings">
      <g className="tv__motor">
        <path d="M150 300h230M170 300v18h190v-18" />                                   {/* base plate */}
        <rect x="170" y="200" width="160" height="100" rx="10" />                      {/* motor body */}
        {[0, 1, 2, 3, 4, 5, 6].map(i => <path key={i} d={`M${188 + i * 21} 204v92`} className="tv__fin" />)}
        <rect x="330" y="222" width="26" height="56" rx="4" />                         {/* end bell */}
        <path d="M356 250h44" /><rect x="400" y="236" width="22" height="28" rx="3" />  {/* shaft + coupling */}
        <rect x="216" y="168" width="58" height="32" rx="3" />                         {/* terminal box */}
        <path d="M245 168C245 136 160 140 104 124" className="tv__cable" />              {/* supply cable */}
      </g>
      {/* the three witnesses */}
      <g className={`tv__s tv__s--vib ${step >= 3 && step <= 5 ? "bad" : ""} ${step >= 5 && !agree ? "suspect" : ""}`}>
        <g className={`tv__acc ${quiet ? "fell" : ""}`}><rect x="300" y="182" width="18" height="18" rx="2" /><path d="M309 182v-8" /></g>
        <text x="324" y="168">vib-1</text>
      </g>
      <g className="tv__s"><ellipse cx="150" cy="134" rx="8" ry="13" transform="rotate(-62 150 134)" /><text x="40" y="160">current-1</text></g>
      <g className="tv__s"><rect x="86" y="318" width="40" height="24" rx="3" /><path d="M96 330h8l6-6M118 330h-6" /><text x="66" y="364">run-1</text></g>
      {/* wired to one node */}
      <g className="tv__node">
        <path d="M309 200C320 260 300 380 260 392M150 146C140 230 190 380 230 392M126 330C160 330 190 380 230 392" />
        <rect x="216" y="384" width="104" height="30" rx="4" /><text x="268" y="403" textAnchor="middle">motor-1-node</text>
      </g>
      {/* live readings, one row per witness */}
      {rows.map(([label, sub, d, tone], i) => (
        <g key={label} transform={`translate(468 ${60 + i * 112})`} className={`tv__row ${tone}`}>
          <text className="tv__lbl" y="-30">{label}</text><text className="tv__sub" y="-16">{sub}</text>
          <rect x="0" y="-6" width="220" height="64" className="tv__win" />
          <svg x="0" y="-6" width="220" height="64" viewBox="0 -32 220 64" preserveAspectRatio="none">
            <path d={d} className={`tv__line ${i === 2 ? "" : "run"}`} />
          </svg>
          <text className={`tv__vote ${on(4)} ${i === 0 && !agree ? "odd" : "ok"}`} x="220" y="-30" textAnchor="end">
            {i === 0 && !agree ? "✗ " : "✓ "}{vote[i]}
          </text>
        </g>
      ))}
      {/* doubt: two stories fit the same reading */}
      <g className={`tv__q ${step === 2 ? "on" : ""}`}>
        <rect x="150" y="142" width="132" height="22" /><text x="216" y="157" textAnchor="middle">MOTOR STOPPED?</text>
        <rect x="312" y="128" width="136" height="22" /><text x="380" y="143" textAnchor="middle">SENSOR FELL OFF?</text>
      </g>
      {/* ask the part */}
      <g className={`tv__card ${step === 3 ? "on" : ""}`} transform="translate(318 96)">
        <rect width="140" height="78" />
        <text x="10" y="16" className="h">vib-1 DIAGNOSTICS</text>
        <text x="10" y="36">SELF-TEST</text><text x="130" y="36" textAnchor="end" className="bad">FAIL</text>
        <text x="10" y="52">GRAVITY AXIS</text><text x="130" y="52" textAnchor="end" className="bad">MOVED</text>
        <text x="10" y="68">NODE RESET</text><text x="130" y="68" textAnchor="end">NONE</text>
      </g>
      {/* the vote converges */}
      <g className={`tv__ballot ${step === 4 ? "on" : ""}`}><path d="M456 90H436V350H456M436 220H420" /><text x="414" y="216" textAnchor="end">2 : 1</text></g>
      {/* verdict */}
      <g className={`tv__verdict ${step === 5 ? "on" : ""}`}>
        <rect x="16" y="6" width="330" height="48" /><text x="28" y="25" className="h">SOC · SENSORS NEEDING ATTENTION</text>
        <text x="28" y="43">motor-1 / vib-1 · suspect · came off its mount</text>
        <rect x="16" y="60" width="330" height="44" className="msg" /><text x="28" y="78">TO MAINTENANCE · check motor-1's vibration sensor</text>
        <text x="28" y="95" className="hi">मोटर-1 का कंपन सेंसर जाँचें</text>
      </g>
      <g className={`tv__verdict alarm ${agree ? "on" : ""}`}>
        <rect x="16" y="6" width="330" height="44" /><text x="28" y="25" className="h">ASSEMBLY LINE · WARNING</text>
        <text x="28" y="41">bearing fault · all three witnesses agree</text>
      </g>
    </svg>
  );
}

export function TrustStory() {
  return <Story id="trust" no="08" name="SENSOR TRUST" meta="MOTOR-1-NODE · ESP32 · 3 WITNESSES" steps={TRUST_STEPS} per={125}
                vis={step => <TrustVis step={step} />} />;
}

// --------------------------------------------------------------------------------------------- factory design story
const DESIGN_STEPS = [
  { card: ["Draw your factory.", "The twin follows."] },
  { short: "Floor plan", title: "Start from the plan you already have.", body: "Drop in the floor plan as it is: a PNG, JPG or WebP, or a page of a PDF. No CAD file, no surveyor." },
  { short: "Scale", title: "Two clicks set the scale.", body: "Click both ends of a wall whose length you know and type it in. From then on, every point on the drawing is in metres." },
  { short: "Walls", title: "Zones snap together.", body: "Draw each zone over the plan; walls snap to the grid and to each other, and every edit can be undone." },
  { short: "Neighbours", title: "Zones that touch become neighbours.", body: "The editor finds which zones share a wall. Fusion uses those pairs: gas in the solvent store next to a spark source in the boiler house is one story, not two." },
  { short: "Equipment", title: "Machines, cameras, sensors.", body: "Place each machine (12 kinds, from motors to furnaces), each camera with its view, and the sensors on every machine." },
  { short: "Check", title: "Nothing broken gets saved.", body: "The server checks the whole layout before it can be saved. Here a pump was dragged out of its zone and a camera has no video source." },
  { short: "Save", title: "Fixed, then saved as a new file.", body: "Each save is a new layout file, never written over an old one, and only signed-in operators can save at all." },
  { short: "Walk", title: "Then walk it on the floor.", body: "On a phone, pick two points on the plan and tap the same two on the real floor: the plan snaps to the room, a third point reports the error in metres. Scan a node's label to wire its sensors." },
  { short: "Live", title: "One layout. Every view.", body: "The SOC floor map, the 3D twin, all five Guards, fusion and the Cyberwave twins read the same file. A new factory needs no new code.",
    cta: [["Open the layout editor", "../editor.html"], ["Open the commissioning walk", "../walk.html"]] },
];

const M = 10;                                            // drawing units per metre (the plant is 40 x 35 m)
// The plant's walls, cut at the doors: each flies in from its own side of the screen as the scroll goes on.
const WALLS = [
  [[0, 0], [30, 0], 0, -520], [[0, 0], [0, 22], -620, -60], [[0, 25], [0, 35], -640, 140],
  [[0, 35], [18, 35], -200, 520], [[21, 35], [40, 35], 260, 540], [[40, 15], [40, 35], 640, 120],
  [[30, 0], [30, 15], 560, -380], [[30, 15], [40, 15], 620, -240], [[20, 0], [20, 6], 120, -560],
  [[20, 8], [20, 15], -380, -520], [[0, 15], [8, 15], -660, -260], [[10, 15], [30, 15], 300, -600],
  [[30, 15], [30, 24], 600, 300], [[30, 26], [30, 35], 460, 560],
];
const DOORS = [[0, 22, 0, 25], [18, 35, 21, 35], [20, 6, 20, 8], [8, 15, 10, 15], [30, 24, 30, 26]];
const zones = plant.zones, zc = z => [(z.x + z.w / 2) * M, (z.y + z.h / 2) * M];
const pairs = zones.flatMap(z => (z.adjacent ?? []).filter(o => o > z.id).map(o => [z, zones.find(y => y.id === o)])).filter(([, b]) => b);
const things = zones.flatMap(z => [...(z.assets ?? []).map(a => ({ ...a, zone: z })), ...(z.cameras ?? []).map(c => ({ ...c, kind: "camera", zone: z }))]);

function DesignVis({ step }) {
  const n = DESIGN_STEPS.length, wallA = 3 / n;
  const on = k => (step >= k ? "on" : "");
  const bad = step === 6;
  const pump = things.find(t => t.id === "pump-3"), cam = things.find(t => t.id === "cam-4");
  return (
    <svg viewBox="-80 -46 560 446" className="dv" role="img" aria-label="A factory floor plan being drawn: scale set, walls assembled into four zones, neighbours linked, machines, cameras and sensors placed, checked and saved">
      <defs>
        <pattern id="dv-grid" width={M} height={M} patternUnits="userSpaceOnUse"><path d={`M${M} 0H0V${M}`} /></pattern>
        <pattern id="dv-grid5" width={M * 5} height={M * 5} patternUnits="userSpaceOnUse"><path d={`M${M * 5} 0H0V${M * 5}`} /></pattern>
        <filter id="dv-scan"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="4" /><feDisplacementMap in="SourceGraphic" scale="2.4" /></filter>
        <pattern id="dv-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V6" /></pattern>
      </defs>
      <g className={`dv__paper ${on(1)}`}>
        <rect x="-40" y="-30" width="480" height="410" fill="url(#dv-grid)" /><rect x="-40" y="-30" width="480" height="410" fill="url(#dv-grid5)" className="major" />
      </g>
      {/* the uploaded plan: a scanned look, under everything; fades back once the walls are drawn */}
      <g className={`dv__scan ${on(1)} ${step >= 3 ? "back" : ""}`} filter="url(#dv-scan)">
        {WALLS.map(([a, b], i) => <path key={i} d={`M${a[0] * M} ${a[1] * M}L${b[0] * M} ${b[1] * M}`} />)}
        {DOORS.map(([x1, y1, x2, y2], i) => <path key={i} className="door" d={`M${x1 * M} ${y1 * M}A${Math.hypot(x2 - x1, y2 - y1) * M} ${Math.hypot(x2 - x1, y2 - y1) * M} 0 0 1 ${x2 * M + (y2 - y1) * M} ${y2 * M - (x2 - x1) * M}`} />)}
        <rect x="300" y="0" width="100" height="150" fill="url(#dv-hatch)" className="void" />
        <text x="4" y="-10">PLAN.PNG · GROUND FLOOR</text>
        <path d="M-20 0V350M-26 0H-14M-26 350H-14" className="dim" />
      </g>
      <path className={`dv__sweep ${step === 1 ? "on" : ""}`} d="M-40 0H440" />
      {/* scale: two clicks and a typed length */}
      <g className={`dv__scale ${on(2)}`}>
        <circle cx="0" cy={35 * M} r="6" className="a" /><circle cx={40 * M} cy={35 * M} r="6" className="b" />
        <path d={`M0 ${37.5 * M}H${40 * M}M0 ${36.4 * M}V${38.6 * M}M${40 * M} ${36.4 * M}V${38.6 * M}`} className="ln" />
        <rect x={20 * M - 38} y={37.5 * M - 10} width="76" height="20" /><text x={20 * M} y={37.5 * M + 4} textAnchor="middle">40.0 m ⏎</text>
      </g>
      {/* walls: scrubbed by the scroll, each from its own side */}
      <g className="dv__walls">
        {WALLS.map(([a, b, dx, dy], i) => (
          <path key={i} d={`M${a[0] * M} ${a[1] * M}L${b[0] * M} ${b[1] * M}`}
                style={{ "--a": wallA + (0.06 + 0.55 * i / (WALLS.length - 1)) / n, "--d": 0.32 / n, "--dx": dx, "--dy": dy, "--r": (i % 2 ? 1 : -1) * (8 + i * 2) }} />
        ))}
      </g>
      {/* neighbours */}
      <g className={`dv__zones ${on(4)} ${step >= 9 ? "live" : ""}`}>
        {zones.map(z => (
          <g key={z.id} className={`z ${z.id === "assembly-line" ? "warn" : ""}`}>
            <rect x={z.x * M + 3} y={z.y * M + 3} width={z.w * M - 6} height={z.h * M - 6} />
            <text x={z.x * M + 8} y={z.y * M + 16}>{z.name.toUpperCase()}</text>
            {step >= 9 && <text x={z.x * M + 8} y={z.y * M + 28} className="lvl">{z.id === "assembly-line" ? "WARNING" : "NORMAL"}</text>}
          </g>
        ))}
        {pairs.map(([a, b]) => <path key={a.id + b.id} className="adj" d={`M${zc(a).join(" ")}L${zc(b).join(" ")}`} />)}
        {pairs.map(([a, b]) => <circle key={a.id + b.id} className="adjdot" cx={(zc(a)[0] + zc(b)[0]) / 2} cy={(zc(a)[1] + zc(b)[1]) / 2} r="3" />)}
      </g>
      {/* machines, cameras, sensors */}
      <g className={`dv__things ${on(5)}`}>
        {things.map((t, i) => {
          const moved = bad && t.id === "pump-3", x = (moved ? 22.5 : t.x) * M, y = (moved ? 6 : t.y) * M;
          const err = bad && (t.id === "pump-3" || t.id === "cam-4");
          if (t.kind === "camera") {
            const [cx, cy] = zc(t.zone), ang = Math.atan2(cy - y, cx - x), L = 80, h = 0.5;
            return (
              <g key={t.id} className={`t cam ${err ? "err" : ""}`} style={{ "--i": i }}>
                <path className="cone" d={`M${x} ${y}L${x + L * Math.cos(ang - h)} ${y + L * Math.sin(ang - h)}A${L} ${L} 0 0 1 ${x + L * Math.cos(ang + h)} ${y + L * Math.sin(ang + h)}Z`} />
                <rect x={x - 6} y={y - 4} width="12" height="8" rx="1.5" /><text x={x + 9} y={y - 6}>{t.id}</text>
              </g>
            );
          }
          const k = t.sensors?.length ?? 0;
          return (
            <g key={t.id} className={`t ${err ? "err" : ""}`} style={{ "--i": i, transform: `translate(${x}px, ${y}px)` }}>
              <rect x="-9" y="-9" width="18" height="18" />
              {Array.from({ length: k }, (_, j) => <circle key={j} className="sn" r="1.8" cx={15 * Math.cos(j / k * 6.283 - 1.2)} cy={15 * Math.sin(j / k * 6.283 - 1.2)} />)}
              <text x="0" y="31" textAnchor="middle">{t.id}</text><text x="0" y="41" textAnchor="middle" className="k">{k} SENSORS</text>
            </g>
          );
        })}
      </g>
      {/* the check: real messages from the server's layout check */}
      <g className={`dv__check ${bad ? "on" : ""}`}>
        <circle cx={22.5 * M} cy={6 * M} r="15" /><circle cx={cam.x * M} cy={cam.y * M} r="13" />
        <g transform="translate(212 96)">
          <rect width="236" height="66" /><text x="10" y="16" className="h">LAYOUT CHECK · 2 PROBLEMS</text>
          <text x="10" y="35">'pump-3': position (22.5, 6) is outside</text><text x="10" y="47">  zone 'boiler-house'</text>
          <text x="10" y="60">camera 'cam-4' needs a source</text>
        </g>
      </g>
      <g className={`dv__saved ${step === 7 ? "on" : ""}`} transform="translate(196 176)">
        <rect width="200" height="44" /><text x="12" y="18" className="h">✓ LAYOUT VALID · SAVED</text><text x="12" y="34">layouts/demo-plant-2.json · new file</text>
      </g>
      {/* the walk: two references on the plan, the same two on the floor */}
      <g className={`dv__walk ${step === 8 ? "on" : ""}`}>
        <g className="ref"><circle cx="0" cy={35 * M} r="9" /><text x="-16" y={35 * M + 22}>A</text></g>
        <g className="ref"><circle cx={40 * M} cy={15 * M} r="9" /><text x={40 * M + 12} y={15 * M - 10}>B</text></g>
        <g transform="translate(330 196)" className="phone">
          <rect width="96" height="176" rx="12" /><rect x="6" y="14" width="84" height="148" rx="4" className="screen" />
          <path d="M8 120L48 96L88 120M8 140L48 108L88 140M28 162L48 96L68 162" className="floor" />
          <circle cx="48" cy="118" r="8" className="ret" /><path d="M48 106v24M36 118h24" className="ret" />
          <text x="48" y="32" textAnchor="middle">TAP POINT B</text><text x="48" y="44" textAnchor="middle" className="k">ON THE FLOOR</text>
        </g>
        <g transform={`translate(${15 * M - 64} ${26 * M - 62})`} className="qr">
          <rect width="128" height="22" /><text x="6" y="14">ES1;node=motor-1-node;kit=machine</text>
        </g>
      </g>
    </svg>
  );
}

export function DesignStory() {
  const [xy, setXY] = useState(null);
  const meta = xy ? `X: ${xy[0].toFixed(1)} M · Y: ${xy[1].toFixed(1)} M` : "PLANT · 40 × 35 M · 4 ZONES";
  const move = e => {                                   // pointer position on the drawing, in plant metres
    const svg = e.currentTarget.querySelector("svg.dv"); if (!svg) return;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    setXY(pt.x >= 0 && pt.x <= 400 && pt.y >= 0 && pt.y <= 350 ? [pt.x / M, pt.y / M] : null);
  };
  return (
    <div onPointerMove={move} onPointerLeave={() => setXY(null)}>
      <Story id="design" no="09" name="FACTORY DESIGN" meta={meta} steps={DESIGN_STEPS} per={115} vis={step => <DesignVis step={step} />} />
    </div>
  );
}

export const STORY_RAIL = [{ id: "trust", name: "Sensor trust" }, { id: "design", name: "Factory design" }];
