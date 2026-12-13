// Small canvas drawings of the signal each guard actually reads. Illustrations, labelled as such in the
// page; shapes follow the real detectors (arc shoulders, envelope-spectrum BPFI peaks, %LEL limits).
import { useEffect, useRef } from "react";

const INK = "rgba(228,233,233,", FONT = "400 10.5px 'Share Tech Mono', ui-monospace, monospace";   // as on the twin page
const SPEED = 1.7;
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function useCanvas(draw) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current, g = c.getContext("2d");
    let raf = 0, visible = false, w = 0, h = 0;
    const size = () => {
      const r = c.getBoundingClientRect(), d = Math.min(devicePixelRatio, 2);
      w = r.width; h = r.height;
      c.width = Math.round(w * d); c.height = Math.round(h * d);
      g.setTransform(d, 0, 0, d, 0, 0);
    };
    let t0 = null;                                       // each chart runs its own clock from its first frame, SPEED x real time
    const clock = t => { t0 ??= t; return 1 + ((t - t0) / 1000) * SPEED; };
    const paint = t => { g.clearRect(0, 0, w, h); draw(g, w, h, t); };
    const loop = t => { paint(clock(t)); if (visible && !reducedMotion()) raf = requestAnimationFrame(loop); };
    const ro = new ResizeObserver(() => { size(); paint(t0 === null ? 4.2 : clock(performance.now())); });
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      cancelAnimationFrame(raf);
      if (visible) raf = requestAnimationFrame(loop);
    });
    ro.observe(c); io.observe(c);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); };
  }, [draw]);
  return <canvas ref={ref} className="signal" />;
}

function axis(g, w, h, pad) {
  g.strokeStyle = INK + ".12)"; g.lineWidth = 1;
  g.beginPath(); g.moveTo(pad, h - pad); g.lineTo(w - pad / 2, h - pad); g.stroke();
}
function label(g, text, x, y, alpha = 0.55, align = "left") {
  g.font = FONT; g.fillStyle = INK + alpha + ")"; g.textAlign = align; g.fillText(text, x, y);
}

// ---- ElectroGuard: arcing current goes flat near zero ("shoulders") and crackles when it restarts
const arcDraw = color => (g, w, h, t) => {
  const mid = h * 0.5, amp = h * 0.32, cycles = 2.6, pad = 16;
  g.setLineDash([3, 4]); g.strokeStyle = INK + ".16)"; g.lineWidth = 1; g.beginPath();
  for (let x = pad; x <= w - pad; x++) { const ph = ((x - pad) / (w - 2 * pad)) * cycles * 2 * Math.PI + t * 1.4; g.lineTo(x, mid - amp * Math.sin(ph)); }
  g.stroke(); g.setLineDash([]);
  let prevFlat = null;
  for (let x = pad; x <= w - pad; x++) {
    const ph = ((x - pad) / (w - 2 * pad)) * cycles * 2 * Math.PI + t * 1.4, s = Math.sin(ph);
    const flat = Math.abs(s) < 0.2;
    const restart = !flat && Math.abs(s) < 0.42;
    const y = mid - (flat ? 0 : amp * s + (restart ? (Math.sin(x * 2.7 + t * 40) * 0.5 + Math.sin(x * 5.1 - t * 63) * 0.5) * 7 : 0));
    if (flat !== prevFlat) {
      if (prevFlat !== null) g.stroke();
      g.beginPath(); g.moveTo(x, y);
      g.strokeStyle = flat ? color : INK + ".85)"; g.lineWidth = flat ? 3 : 1.6;
      prevFlat = flat;
    } else g.lineTo(x, y);
  }
  g.stroke();
};

// ---- MachineGuard: envelope spectrum, inner-race defect peaks growing (BPFI ≈ 162 Hz at 1797 rpm, CWRU)
const spectrumDraw = color => (g, w, h, t) => {
  const pad = 22, f1 = 600, base = h - pad, grow = reducedMotion() ? 1 : 0.25 + 0.75 * ((t % 7) / 7) ** 0.7;
  axis(g, w, h, pad);
  const X = f => pad + (f / f1) * (w - 1.5 * pad);
  g.strokeStyle = INK + ".35)"; g.lineWidth = 1; g.beginPath();
  for (let f = 0; f <= f1; f += 1.5) {
    const noise = 4 + 3 * Math.abs(Math.sin(f * 0.71) * Math.sin(f * 0.13));
    let y = noise;
    for (const [c, a] of [[162, 1], [324, 0.62], [486, 0.38]]) for (const [o, s] of [[0, 1], [-30, 0.35], [30, 0.35]]) {
      const d = f - (c + o);
      y += a * s * grow * (h * 0.62) * Math.exp(-(d * d) / 6);
    }
    g.lineTo(X(f), base - y);
  }
  g.stroke();
  for (const [c, a, txt] of [[162, 1, "BPFI 162 Hz"], [324, 0.62, "2×"], [486, 0.38, "3×"]]) {
    const top = base - 4 - a * grow * h * 0.62;
    g.fillStyle = color; g.beginPath(); g.arc(X(c), top, 3, 0, 7); g.fill();
    label(g, txt, X(c) + 6, Math.max(14, top - 4), 0.75);
  }
  label(g, "0", pad, h - 6, 0.35); label(g, `${f1} Hz`, w - pad / 2, h - 6, 0.35, "right");
};

// ---- VisionGuard: what leaves the camera is counts; the drawing shows the floor plan the counts come from
const visionDraw = (color, poly) => (g, w, h, t) => {
  // A frame is read and dropped; only three numbers leave. A scan line sweeps the camera frame; behind it the picture is
  // gone and a packet carries each person's result across to the counters.
  const F = { x: 10, y: 12, w: Math.round(w * 0.58), h: h - 24 }, T = 4.4, sweep = 0.72 * T, cyc = t % T;
  const sx = F.x + F.w * Math.min(1, cyc / sweep);
  const P = ([u, v]) => [F.x + 12 + u * (F.w - 24), F.y + 14 + v * (F.h - 30)];
  const pts = poly.map(P);
  const people = [[0.14, 0.34, 0.05], [0.8, 0.4, -0.04], [0.5, 0.3, 0.05]].map(([u, v, sp], i) => {
    const uu = i === 2 ? 0.5 + 0.12 * Math.sin(t * 0.5) : u + 0.1 * Math.sin(t * 0.4 * (i + 1) * 0.6 + i);
    const vv = i === 2 ? 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.45)) : v + 0.05 * Math.sin(t + i);
    return [uu, vv];
  });
  const inside = ([x, y]) => {
    let c = false;
    for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
      const [xi, yi] = pts[a], [xj, yj] = pts[b];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const feet = people.map(P), hot = feet.map(inside), inZone = hot.filter(Boolean).length;
  // viewfinder: corner brackets, an empty dotted frame behind everything
  g.strokeStyle = INK + ".35)"; g.lineWidth = 1.5;
  for (const [cx, cy, dx, dy] of [[F.x, F.y, 1, 1], [F.x + F.w, F.y, -1, 1], [F.x, F.y + F.h, 1, -1], [F.x + F.w, F.y + F.h, -1, -1]]) {
    g.beginPath(); g.moveTo(cx, cy + 16 * dy); g.lineTo(cx, cy); g.lineTo(cx + 16 * dx, cy); g.stroke();
  }
  g.fillStyle = INK + ".14)";
  for (let x = F.x + 14; x < F.x + F.w - 6; x += 16) for (let y = F.y + 14; y < F.y + F.h - 6; y += 16) g.fillRect(x, y, 1.5, 1.5);
  // the picture: only ahead of the scan line
  g.save(); g.beginPath(); g.rect(sx, F.y, F.x + F.w - sx, F.h); g.clip();
  g.beginPath(); pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath();
  g.fillStyle = INK + ".07)"; g.fill(); g.setLineDash([5, 4]); g.strokeStyle = INK + ".35)"; g.lineWidth = 1.2; g.stroke(); g.setLineDash([]);
  feet.forEach(([x, y]) => {
    g.strokeStyle = INK + ".85)"; g.fillStyle = INK + ".85)"; g.lineWidth = 2.2; g.lineCap = "round";
    g.beginPath(); g.arc(x, y - 30, 4.5, 0, 7); g.fill();
    g.beginPath(); g.moveTo(x, y - 24); g.lineTo(x, y - 10); g.moveTo(x - 6, y - 20); g.lineTo(x + 6, y - 20); g.moveTo(x, y - 10); g.lineTo(x - 4, y); g.moveTo(x, y - 10); g.lineTo(x + 4, y); g.stroke();
  });
  g.restore();
  // behind the line: just the detection boxes, fading as the picture is thrown away
  feet.forEach(([x, y], i) => {
    if (x > sx) return;
    const fade = Math.max(0, 1 - (sx - x) / (F.w * 0.45));
    g.globalAlpha = fade; g.strokeStyle = hot[i] ? color : INK + ".8)"; g.lineWidth = 1.4; g.strokeRect(x - 10, y - 38, 20, 40);
    if (i === 1) { g.strokeStyle = color; g.beginPath(); g.arc(x, y - 30, 8, 0, 7); g.stroke(); }
    g.globalAlpha = 1;
  });
  if (cyc < sweep) { g.strokeStyle = "rgba(255,177,43,.9)"; g.lineWidth = 1.5; g.beginPath(); g.moveTo(sx, F.y); g.lineTo(sx, F.y + F.h); g.stroke();
    const gr = g.createLinearGradient(sx - 40, 0, sx, 0); gr.addColorStop(0, "rgba(255,177,43,0)"); gr.addColorStop(1, "rgba(255,177,43,.18)"); g.fillStyle = gr; g.fillRect(sx - 40, F.y, 40, F.h); }
  // the counters on the right
  const cx = F.x + F.w + (w - F.x - F.w) * 0.22, rows = [["People", String(feet.length), INK + ".95)", -1], ["No helmet", "1", INK + ".95)", 1], ["In danger zone", String(inZone), inZone ? color : INK + ".95)", -2]];
  const ry = k => F.y + F.h * (0.2 + 0.3 * k);
  rows.forEach(([name, val, col], k) => {
    g.font = "400 34px 'Share Tech Mono', ui-monospace, monospace"; g.fillStyle = col; g.textAlign = "left"; g.fillText(val, cx, ry(k) + 8);
    label(g, name.toUpperCase(), cx + 34, ry(k) + 4, 0.6);
  });
  // packets: when the line passes a person, a dot carries the result to its counters
  feet.forEach(([x, y], i) => {
    const tc = ((x - F.x) / F.w) * sweep, age = cyc - tc;
    if (age < 0 || age > 1.1) return;
    const u = age / 1.1, e = 1 - (1 - u) ** 3;
    const targets = [0, ...(i === 1 ? [1] : []), ...(hot[i] ? [2] : [])];
    targets.forEach(k => {
      const tx = cx - 8, ty = ry(k) + 2, mx = (x + tx) / 2, my = Math.min(y, ty) - 30;
      const px = (1 - e) * (1 - e) * x + 2 * (1 - e) * e * mx + e * e * tx, py = (1 - e) * (1 - e) * (y - 20) + 2 * (1 - e) * e * my + e * e * ty;
      g.globalAlpha = 1 - u * u; g.fillStyle = "rgb(255,177,43)"; g.beginPath(); g.arc(px, py, 3, 0, 7); g.fill(); g.globalAlpha = 1;
    });
  });
};

// ---- AirGuard: flammable vapour in % of the lower explosive limit, against 10 % / 25 % alarm lines
const gasDraw = (warn, crit) => (g, w, h, t) => {
  const pad = 22, top = 14, H = h - pad - top, Y = v => h - pad - (v / 35) * H;
  axis(g, w, h, pad);
  for (const [v, c] of [[10, warn], [25, crit]]) {
    g.strokeStyle = c; g.globalAlpha = 0.7; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(pad, Y(v)); g.lineTo(w - pad / 2, Y(v)); g.stroke();
    g.setLineDash([]); g.globalAlpha = 1;
  }
  const run = reducedMotion() ? 1 : (t % 8) / 8, n = Math.floor(run * (w - 1.5 * pad));
  g.lineWidth = 1.8; g.beginPath();
  for (let i = 0; i <= n; i++) {
    const u = i / (w - 1.5 * pad), v = 1.5 + 30 * u ** 2.2 + Math.sin(i * 0.4) * 0.6;
    g.strokeStyle = v > 25 ? crit : v > 10 ? warn : INK + ".85)";
    g.lineTo(pad + i, Y(v));
  }
  g.stroke();
  label(g, "Time", w - pad / 2, h - 6, 0.35, "right");
};

// ---- ProcessGuard: pressure creeping toward the safety valve while drum level falls
const pressureDraw = color => (g, w, h, t) => {
  const pad = 22, mid = h / 2, run = reducedMotion() ? 1 : (t % 9) / 9, n = Math.floor(run * (w - 1.5 * pad));
  axis(g, w, h, pad);
  g.strokeStyle = color; g.globalAlpha = 0.7; g.setLineDash([4, 4]);
  g.beginPath(); g.moveTo(pad, 24); g.lineTo(w - pad / 2, 24); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  const line = (f, alpha) => { g.strokeStyle = INK + alpha + ")"; g.lineWidth = 1.7; g.beginPath(); for (let i = 0; i <= n; i++) g.lineTo(pad + i, f(i / (w - 1.5 * pad), i)); g.stroke(); };
  line((u, i) => mid + 8 - u * u * (mid - 30) + Math.sin(i * 0.31) * 1.5, ".9");
  line((u, i) => mid + 26 + u * 40 + Math.sin(i * 0.2) * 1.2, ".4");
};

// ---- Fusion: 5 x 5 risk matrix (likelihood x zone severity), bands as in enershield/fusion.py
const BAND = r => (r <= 4 ? "n" : r <= 9 ? "a" : r <= 16 ? "w" : "c");
const matrixDraw = (cols, st) => (g, w, h, t) => {
  const lab = 22, size = Math.floor(Math.min((w - 2 * lab - 8) / 5, (h - 2 * lab - 8) / 5)), x0 = Math.round((w - 5 * size) / 2), y0 = Math.round((h - 5 * size) / 2);   // the 5 x 5 block sits dead centre, labels outside it
  st.geo = { x0, y0, size };
  const path = [[2, 3], [4, 3], [5, 4]], step = reducedMotion() ? 2 : Math.floor(t / 1.6) % path.length;
  for (let L = 1; L <= 5; L++) for (let S = 1; S <= 5; S++) {
    const x = x0 + (S - 1) * size, y = y0 + (5 - L) * size, b = BAND(L * S);
    g.fillStyle = b === "n" ? INK + ".05)" : cols[b]; g.globalAlpha = b === "n" ? 1 : 0.82;
    g.fillRect(x + 2, y + 2, size - 4, size - 4); g.globalAlpha = 1;
  }
  const [L, S] = st.cell || path[step], cx = x0 + (S - 0.5) * size, cy = y0 + (5 - L + 0.5) * size;
  g.strokeStyle = INK + ".95)"; g.lineWidth = 2; g.strokeRect(cx - size / 2 + 2, cy - size / 2 + 2, size - 4, size - 4);
  label(g, String(L * S), cx, cy + 4, 1, "center");
  const NAME = { n: "Normal", a: "Advisory", w: "Warning", c: "Critical" };
  label(g, `Likelihood ${L} × Severity ${S} = ${L * S}  ·  ${NAME[BAND(L * S)]}`, w / 2, Math.max(14, y0 - 8), 0.9, "center");
  label(g, "Severity", x0 + 2.5 * size, y0 + 5 * size + 16, 0.55, "center");
  g.save(); g.translate(x0 - 10, y0 + 2.5 * size); g.rotate(-Math.PI / 2); label(g, "Likelihood", 0, 0, 0.45, "center"); g.restore();
};

// ---- Sim-to-real: the same messages flow whether a simulator or a real sensor publishes them
const flowDraw = () => (g, w, h, t) => {
  const names = ["Sensor or simulator", "MQTT broker", "Guards", "Fusion", "Twin"];
  const n = names.length, y = h * 0.42, gap = (w - 40) / (n - 1);
  g.strokeStyle = INK + ".2)"; g.lineWidth = 1; g.beginPath(); g.moveTo(20, y); g.lineTo(w - 20, y); g.stroke();
  const dots = [];
  for (let k = 0; k < 4; k++) {
    const u = reducedMotion() ? k / 4 : ((t * 0.18 + k / 4) % 1);
    dots.push(20 + u * (w - 40));
    g.fillStyle = INK + ".9)"; g.beginPath(); g.arc(dots[k], y, 2.6, 0, 7); g.fill();
  }
  names.forEach((nm, i) => {
    const x = 20 + i * gap;
    const lit = Math.max(0, ...dots.map(d => Math.exp(-(((d - x) / 18) ** 2))));   // 1 as a dot passes through the ring, fading either side
    g.fillStyle = lit > 0.5 ? "#ffb12b" : "#0b1624"; g.strokeStyle = lit > 0.5 ? "#ffb12b" : INK + ".6)"; g.lineWidth = 1.2;
    g.beginPath(); g.arc(x, y, 3.8, 0, 7); g.fill(); g.stroke();
    const align = i === 0 ? "left" : i === n - 1 ? "right" : "center";
    label(g, nm, i === 0 ? x - 6 : i === n - 1 ? x + 6 : x, i % 2 ? y + 28 : y - 16, 0.7, align);
  });
};

// ---- Costing: prototype parts per sensor node, ₹ thousand (the deck's costing table). Each range bar grows in, then a
// marker glides across the range it can cost.
const COST = [["MachineGuard", 2.5, 4], ["ElectroGuard", 3, 5], ["ProcessGuard", 3, 5], ["AirGuard", 4, 7],
              ["Vision, on CCTV", 0, 1], ["Vision, edge unit", 12, 15]];
const costDraw = () => (g, w, h, t) => {
  const max = 16, left = Math.min(132, w * 0.32), right = 10, top = 6, bottom = 20;
  const X = v => left + (v / max) * (w - left - right), rowH = (h - top - bottom) / COST.length;
  const s = reducedMotion() ? 99 : (t - 1) / SPEED;                     // seconds since the chart started
  g.lineWidth = 1;
  for (let v = 0; v <= max; v += 4) {
    g.strokeStyle = INK + ".08)"; g.beginPath(); g.moveTo(X(v), top); g.lineTo(X(v), h - bottom); g.stroke();
    label(g, `₹${v}k`, X(v), h - 5, 0.4, v === 0 ? "left" : v === max ? "right" : "center");
  }
  COST.forEach(([name, lo, hi], i) => {
    const y = top + rowH * (i + 0.5), k = Math.min(1, Math.max(0, (s - 1.4 - i * 0.18) / 0.9)), e = 1 - (1 - k) ** 3;
    label(g, name, 0, y + 4, 0.72);
    const x0 = X(lo), x1 = X(lo + (hi - lo) * e);
    g.fillStyle = "rgba(255,177,43,.22)"; g.fillRect(x0, y - 4, Math.max(2, x1 - x0), 8);
    g.fillStyle = "#ffb12b"; g.fillRect(x0, y - 4, 1.5, 8); if (k >= 1) g.fillRect(x1 - 1.5, y - 4, 1.5, 8);
    if (k < 1) return;
    const v = lo + (hi - lo) * (0.5 + 0.5 * Math.sin(s * 0.9 + i * 1.3)), xm = X(v);   // the marker, gliding within the range
    g.fillStyle = "rgba(255,177,43,.25)"; g.beginPath(); g.arc(xm, y, 7, 0, 7); g.fill();
    g.fillStyle = "#ffd27a"; g.beginPath(); g.arc(xm, y, 3, 0, 7); g.fill();
    const txt = `₹${lo}–${hi}k`, after = X(hi) + 8 + 50 < w;
    label(g, txt, after ? X(hi) + 8 : x0 - 8, y + 4, 0.6, after ? "left" : "right");
  });
};

const make = factory => function Signal(props) {
  const ref = useRef(null);
  if (!ref.current) ref.current = factory(props);
  return useCanvas(ref.current);
};

export const ArcWave = make(({ color }) => arcDraw(color));
export const Spectrum = make(({ color }) => spectrumDraw(color));
export const VisionCounts = make(({ color, poly }) => visionDraw(color, poly));
export const GasCurve = make(({ warn, crit }) => gasDraw(warn, crit));
export const PressureTrend = make(({ color }) => pressureDraw(color));
// Hover a cell (or click to hold it) to read its likelihood x severity score and the band it falls in.
export function RiskMatrix({ colors }) {
  const st = useRef(null), lock = useRef(false);
  if (!st.current) st.current = {};
  const draw = useRef(null);
  if (!draw.current) draw.current = matrixDraw(colors, st.current);
  const at = e => {
    const r = e.currentTarget.getBoundingClientRect(), { x0, y0, size } = st.current.geo || {};
    if (!size) return null;
    const S = Math.floor((e.clientX - r.left - x0) / size) + 1, L = 5 - Math.floor((e.clientY - r.top - y0) / size);
    return S >= 1 && S <= 5 && L >= 1 && L <= 5 ? [L, S] : null;
  };
  return (
    <div style={{ height: "100%", cursor: "pointer" }}
      onMouseMove={e => { if (!lock.current) st.current.cell = at(e); }}
      onMouseLeave={() => { if (!lock.current) st.current.cell = null; }}
      onClick={e => { const c = at(e); lock.current = !!c && !(lock.current && st.current.cell && st.current.cell[0] === c[0] && st.current.cell[1] === c[1]); st.current.cell = c; }}>
      {useCanvas(draw.current)}
    </div>
  );
}
export const MessageFlow = make(() => flowDraw());
export const CostRanges = make(() => costDraw());
