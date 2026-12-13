import { Children, Fragment, cloneElement, createContext, isValidElement, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import plant from "../../enershield/plant.json";
import { PlantStage } from "./scene/PlantStage.js";
import { HERO, CHAPTERS, FUSION, SIM, CTA } from "./content.js";
import MagicBento from "./bits/MagicBento.jsx";
import CountUp from "./bits/CountUp.jsx";
import ElectricBorder from "./bits/ElectricBorder.jsx";
import Intro from "./Intro.jsx";
import logo3d from "./assets/logo3d.png";
import { TrustStory, DesignStory, STORY_RAIL } from "./Stories.jsx";
import { ArcWave, Spectrum, VisionCounts, GasCurve, PressureTrend, RiskMatrix, MessageFlow, CostRanges } from "./visuals/Signals.jsx";
import Floater from "./visuals/Floater.jsx";

gsap.registerPlugin(ScrollTrigger);

// ISA-101 alarm colours, the same as the live twin (logic.js)
const LEVEL = { advisory: "#F2C94C", warning: "#F2994A", critical: "#D64545" };
const LEVEL_NAME = { advisory: "Advisory", warning: "Warning", critical: "Critical" };
const reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const TWIN = "../factory.html";
const SOC = "../index.html";
// Team links: fill these in once they exist; an empty one shows "coming soon" instead of a dead link
const REPO = "https://github.com/sancharimouri/EnerShield";
const MEMBERS = [
  { name: "Sanchari Mouri", github: "https://github.com/sancharimouri", linkedin: "https://www.linkedin.com/in/sancharimouri", email: "sancharimouri@gmail.com" },
  { name: "Saptak Saha", github: "https://github.com/saptak69-boop", linkedin: "https://www.linkedin.com/in/saptak-saha-1b66a1389", email: "saptaks57@gmail.com" },
  { name: "Gargee Ghosh", github: "https://github.com/gargee19", linkedin: "https://www.linkedin.com/in/gargee-ghosh-4a61a0389", email: "gargeeghosh21@gmail.com" },
];
const LINKS = [
  { key: "repo", name: "Source code", sub: "GitHub repository", icon: <path d="M12 2.5a9.5 9.5 0 0 0-3 18.5c.5.1.7-.2.7-.5v-1.7c-2.7.6-3.3-1.2-3.3-1.2-.4-1.1-1.1-1.4-1.1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.9.8.1-.6.3-1.1.6-1.3-2.1-.2-4.4-1.1-4.4-4.8 0-1.1.4-1.9 1-2.6-.1-.2-.4-1.2.1-2.6 0 0 .8-.3 2.6 1a9 9 0 0 1 4.8 0c1.8-1.3 2.6-1 2.6-1 .5 1.4.2 2.4.1 2.6.6.7 1 1.5 1 2.6 0 3.7-2.3 4.6-4.4 4.8.3.3.7.9.7 1.8v2.7c0 .3.2.6.7.5A9.5 9.5 0 0 0 12 2.5z"/> },
  { key: "github", name: "GitHub", sub: "Team Rookiez", icon: <path d="M12 2.5a9.5 9.5 0 0 0-3 18.5c.5.1.7-.2.7-.5v-1.7c-2.7.6-3.3-1.2-3.3-1.2-.4-1.1-1.1-1.4-1.1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.9.8.1-.6.3-1.1.6-1.3-2.1-.2-4.4-1.1-4.4-4.8 0-1.1.4-1.9 1-2.6-.1-.2-.4-1.2.1-2.6 0 0 .8-.3 2.6 1a9 9 0 0 1 4.8 0c1.8-1.3 2.6-1 2.6-1 .5 1.4.2 2.4.1 2.6.6.7 1 1.5 1 2.6 0 3.7-2.3 4.6-4.4 4.8.3.3.7.9.7 1.8v2.7c0 .3.2.6.7.5A9.5 9.5 0 0 0 12 2.5z"/> },
  { key: "linkedin", name: "LinkedIn", sub: "Follow the build", icon: <path d="M4.5 3.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM3 9h3v12H3zM9 9h2.9v1.7c.4-.8 1.5-1.9 3.3-1.9 3.4 0 4 2.2 4 5.1V21h-3v-6.3c0-1.5 0-3.4-2.1-3.4s-2.4 1.6-2.4 3.3V21H9z"/> },
  { key: "email", name: "Email", sub: "Write to the team", icon: <path d="M3 5.5h18v13H3zM3.5 6l8.5 7 8.5-7" fill="none" stroke="currentColor" strokeWidth="1.6"/> },
];
const ICON = Object.fromEntries(LINKS.map(l => [l.key, l.icon]));
// End credits: source, credit line, licence (as in the repo's README; "belongs to its authors" where none is stated)
const CREDITS = [
  ["CWRU Bearing Data Center", "Case Western Reserve University", "Belongs to its authors; cited"],
  ["NASA IMS bearings", "NASA Prognostics Center of Excellence; IMS, University of Cincinnati", "NASA open data"],
  ["MultimodalGasData", "MQ gas-sensor recordings", "CC BY 4.0"],
  ["SKAB", "Skoltech Anomaly Benchmark", "Belongs to its authors; cited"],
  ["CAUCAFall", "Universidad del Cauca fall dataset", "Belongs to its authors; cited"],
  ["GMDCSA-24", "Fall detection dataset (Zenodo 10.5281/zenodo.12921216)", "MIT"],
  ["SH17 PPE", "17-class personal protective equipment images", "CC BY-NC-SA 4.0: non-commercial demo use"],
  ["IEEE 1159 power events", "Generated in-house from the standard's event definitions", "Ours"],
  ["Demo camera footage", "A Pexels stock clip and clips we generated with Wan 2.1", "Pexels licence; Apache-2.0 model"],
];

function Menu({ go }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const off = e => { if (!box.current?.contains(e.target)) setOpen(false); };
    const esc = e => { if (e.key === "Escape") setOpen(false); };
    addEventListener("pointerdown", off); addEventListener("keydown", esc);
    return () => { removeEventListener("pointerdown", off); removeEventListener("keydown", esc); };
  }, [open]);
  const jump = id => e => { e.preventDefault(); setOpen(false); go(id); };
  return (
    <div className="menu" ref={box}>
      <button className="menu__btn" aria-expanded={open} aria-controls="site-menu" aria-label="Menu" onClick={() => setOpen(o => !o)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={open ? "M6 6l12 12M18 6 6 18" : "M4 7h16M4 12h16M4 17h16"} /></svg>
      </button>
      {open && (
        <ul className="menu__list" id="site-menu">
          <li><a href={SOC}><b>Safety Operations Center</b><span>The live control room: every zone, Guard and alert</span></a></li>
          <li><a href={TWIN}><b>3D live twin</b><span>Walk the plant, watch alarms in place</span></a></li>
          <li><a href="../editor.html"><b>Layout editor</b><span>Draw a factory over its floor plan</span></a></li>
          <li><a href="../walk.html"><b>Commissioning walk</b><span>Place machines on the real floor, with a phone</span></a></li>
          <li><a href={`${TWIN}?demo`}><b>Replay the demo</b><span>Labelled made-up events, no broker needed</span></a></li>
          <li><a href={`${TWIN}#video-guide`}><b>Video guide</b><span>EnerShield in a few minutes</span></a></li>
          <li><a href="#team" onClick={jump("team")}><b>Connect with the team</b><span>GitHub, LinkedIn, email</span></a></li>
        </ul>
      )}
    </div>
  );
}
const dangerPoly = plant.zones.find(z => z.id === "assembly-line")?.cameras?.[0]?.danger_zones?.[0] ?? [[0.3, 0.55], [0.75, 0.55], [0.8, 0.95], [0.25, 0.95]];

const BENTO = {
  columns: 6, rowHeight: 222, gap: 0, radius: 0, theme: "dark", textAutoHide: false,
  enableStars: false, enableTilt: false, enableMagnetism: false, clickEffect: false, spotlightRadius: 320,
  style: {
    "--mb-surface": "linear-gradient(180deg, rgba(38,45,50,.78) 0%, rgba(25,29,33,.86) 100%)",
    "--mb-edge": "rgba(214,222,222,.10)", "--mb-ink": "#e6eaea", "--mb-muted": "rgba(230,234,234,.66)",
    "--mb-faint": "rgba(230,234,234,.36)", "--mb-line": "rgba(230,234,234,.1)",
  },
};

const VISUAL = {
  arc: c => <ElectricBorder color={LEVEL[c.level]} speed={0.6} chaos={0.35} thickness={1.2} glow={0.5} intensity={0.55} borderRadius={4}>
              <ArcWave color={LEVEL[c.level]} /></ElectricBorder>,
  spectrum: c => <Spectrum color={LEVEL[c.level]} />,
  vision: c => <VisionCounts color={LEVEL[c.level]} poly={dangerPoly} />,
  gas: () => <GasCurve warn={LEVEL.advisory} crit={LEVEL.critical} />,
  pressure: c => <PressureTrend color={LEVEL.warning} />,
};

// A bento grid fills the whole screen (below the top bar): the row height is the viewport's, split over `rows`
const BAR = 0, MARGIN = 0;       // the top bar hides on scroll, so a grid covers the whole page
const LiveCtx = createContext(false);
let STAGE = null, LENIS = null, holdT = 0;
const HOLD_MS = 900;          // when a grid appears the scroll pauses this long, so a quick scroll can't skip past it                // the plant background, for the pictures the grid tiles turn over

// Numbers roll up like an odometer, evenly from 0, once their tile has turned over (hovering the tile rolls them again).
// Each digit is a strip 0-9; the lowest one turns continuously, a higher one turns as the one below passes 9.
const FLIP_MS = 800, PAIR_MS = 450, COUNT_MS = 1000;
const FlipCtx = createContext(false);
const flipAt = el => parseFloat(el?.closest(".magic-bento__cell")?.style.getPropertyValue("--flip")) || 0;
function digits(tok, k) {
  const d = tok.includes(".") ? tok.split(".")[1].length : 0, units = Number(tok.replaceAll(",", "")) * 10 ** d * k;
  const n = [...tok].filter(ch => /\d/.test(ch)).length, pos = [];
  for (let q = 0; q < n; q++) pos[q] = q ? (Math.floor(units / 10 ** q) % 10) + Math.max(0, pos[q - 1] - 9) : units % 10;   // carry only while the column below turns 9 -> 0
  let q = n;
  return [...tok].map((ch, m) => {
    if (!/\d/.test(ch)) return <Fragment key={m}>{ch}</Fragment>;
    q--;
    return <span key={m} className="odo__col"><span className="odo__strip" style={{ transform: `translateY(${-pos[q] * 1.1}em)` }}>{"01234567890".split("").map((c, i) => <span key={i}>{c}</span>)}</span></span>;
  });
}
function Odo({ text }) {
  const flipping = useContext(FlipCtx), box = useRef(null), [k, setK] = useState(flipping ? 0 : 1), [tick, setTick] = useState(0);
  useEffect(() => {
    const card = box.current?.closest(".magic-bento__card");
    if (!card) return;
    const f = () => setTick(n => n + 1);
    card.addEventListener("mouseenter", f);
    return () => card.removeEventListener("mouseenter", f);
  }, []);
  useEffect(() => {
    if (!flipping || reduced) { setK(1); return; }
    let raf, t0;
    setK(0);
    const wait = tick ? 0 : flipAt(box.current) + FLIP_MS;
    const f = now => { t0 ??= now; const u = Math.min(1, (now - t0) / COUNT_MS); setK(u); if (u < 1) raf = requestAnimationFrame(f); };
    const to = setTimeout(() => { raf = requestAnimationFrame(f); }, wait);
    return () => { clearTimeout(to); cancelAnimationFrame(raf); };
  }, [flipping, text, tick]);
  return <span ref={box} className="odo" aria-label={text}><span aria-hidden="true">{text.split(/(\d[\d,]*(?:\.\d+)?)/).map((part, n, all) => (n % 2 ? <Fragment key={n}>{digits(part, k)}</Fragment> : n && n === all.length - 1 && part ? <span key={n} className="odo__u">{part}</span> : part))}</span></span>;
}

// The guard chapters' grid (from the team's sketch): the chart takes 37 % of the width over both rows; a narrow tall tile over a
// short one; the 3D render, the widest tile, top right with two small tiles under it.
// Each guard's grid as the team set it in the layout playground: column widths (%), and where the render sits in its
// tile (x, y in % of the tile, then scale). Rows are 64 / 36 for all.
const LAYOUT = {
  machine:    { cols: [42.9, 19.4, 19.0, 18.7], render: [3.9, 6.8, 1.01] },
  electrical: { cols: [42.2, 16.2, 18.6, 23.0], render: [3.3, 5.5, 1.14] },
  process:    { cols: [49.2, 17.7, 18.6, 14.5], render: [-1.3, 6.6, 1.07] },
  air:        { cols: [37.0, 17.0, 23.0, 23.0], render: [-0.3, 12.4, 1.00] },
  vision:     { cols: [42.7, 15.7, 18.6, 23.0], render: [2.7, 8.5, 1.00] },
};
const guardGrid = id => ({ gridTemplateColumns: LAYOUT[id].cols.map(c => c + "fr").join(" "), gridTemplateRows: "64fr 36fr" });

// Each tile is under a piece of the plant picture; the pieces turn over like book pages (right to left, hinged on their
// left edge), two at a time, and the tiles are what is underneath.
function Bento({ rows, glow, items, run, snap, layout }) {
  const [h, setH] = useState(typeof innerHeight === "number" ? innerHeight : 900), [w, setW] = useState(typeof innerWidth === "number" ? innerWidth : 1400);
  const root = useRef(null);
  useEffect(() => { const f = () => { setH(innerHeight); setW(innerWidth); }; addEventListener("resize", f); return () => removeEventListener("resize", f); }, []);
  useLayoutEffect(() => {
    if (!snap) return;
    [...root.current.querySelectorAll(".magic-bento__cell")].forEach((cell, i) => {
      cell.style.setProperty("--flip", `${Math.floor(i / 2) * PAIR_MS}ms`);
      if (snap === "none") return;
      const r = cell.getBoundingClientRect(), pg = document.createElement("i");
      pg.className = "page"; pg.setAttribute("aria-hidden", "true");
      Object.assign(pg.style, { backgroundImage: `url(${snap})`, backgroundSize: `${innerWidth}px ${innerHeight}px`, backgroundPosition: `${-r.left}px ${-r.top}px` });
      cell.append(pg);
    });
  }, [snap, run]);
  const rowHeight = Math.max(110, Math.floor((h - BAR - MARGIN - (rows - 1) * BENTO.gap) / rows));
  const style = layout && w > 900 ? { ...BENTO.style, ...layout, height: `${h}px` } : BENTO.style;
  return <div ref={root} className="bento-root"><MagicBento key={run} {...BENTO} style={style} intro={false} rowHeight={rowHeight} glowColor={glow} items={items} /></div>;
}

// One pinned scene per chapter. Scroll progress p (0..1) through the section drives everything:
// the headline rises in with the pinned view, holds in the lower half, then fades; the grid then fades in over the
// whole screen (no rise), comes alive, holds for a few scrolls, and fades out. Only the plant behind keeps moving.
// Each state is all or nothing, set by where the section is, never scrubbed by the scroll: the headline and its line show
// together (one short rise) while the first part of the section is on screen; then the grid is fully there (its tiles
// turn over) until near the end, then gone at once. Nothing is ever half transparent or half drawn.
const TEXT_ON = 0.36, GRID_ON = 0.45, GRID_OFF = 0.95;     // fractions of the pinned scroll (section is 390vh)
function Scene({ id, intro, rows, glow, lv, items, layout }) {
  const sec = useRef(null), txt = useRef(null), wrap = useRef(null), on = useRef(false);
  const [run, setRun] = useState(0), [live, setLive] = useState(false), [snap, setSnap] = useState(null);
  useEffect(() => {
    const upd = () => {
      const r = sec.current.getBoundingClientRect(), vh = innerHeight, span = r.height - vh;
      const p = span > 0 ? Math.min(1, Math.max(0, -r.top / span)) : 0;
      txt.current.classList.toggle("is-on", r.top < vh * 0.5 && r.bottom > vh * 0.5 && p < TEXT_ON);
      const gridOn = p >= GRID_ON && p < GRID_OFF && r.top <= 0;
      if (gridOn === on.current) return;
      on.current = gridOn;
      const w = wrap.current.style;
      w.visibility = gridOn ? "visible" : "hidden"; w.opacity = gridOn ? 1 : 0; w.pointerEvents = gridOn ? "auto" : "none";
      document.body.classList.toggle("on-bento", gridOn);     // hide the chapter rail; dim the plant behind the grid
      STAGE?.setDim(gridOn ? 0.35 : 0);
      setLive(gridOn); setSnap(null);
      if (gridOn) {
        setRun(n => n + 1);
        if (LENIS && !document.body.classList.contains("intro-on")) {
          LENIS.stop(); clearTimeout(holdT); holdT = setTimeout(() => LENIS?.start(), HOLD_MS);
        }
        if (reduced || !STAGE) setSnap("none"); else STAGE.snap().then(url => on.current && setSnap(url));
      }
    };
    addEventListener("scroll", upd, { passive: true }); addEventListener("resize", upd);
    upd();
    return () => { removeEventListener("scroll", upd); removeEventListener("resize", upd); };
  }, []);
  return (
    <section className="chapter" id={id} data-key={id} ref={sec}>
      <div className="chapter__pin">
        <div className="chapter__intro" ref={txt}>{intro}</div>
        <div className={`bento-wrap ${layout ? "bento-wrap--guard" : ""} ${live ? "is-live" : ""} ${snap ? "is-flipping" : ""}`} ref={wrap} style={lv ? { "--lv": lv } : undefined}>
          <LiveCtx.Provider value={live}><FlipCtx.Provider value={!!snap}><Bento rows={rows} glow={glow} items={items} run={run} snap={snap} layout={layout} /></FlipCtx.Provider></LiveCtx.Provider>
        </div>
      </div>
    </section>
  );
}

// The depthwizard home cursor: a white arrow at the pointer, a square that trails it with a short comet tail (amber here),
// and a bigger ghost square over links. Smoothing is by elapsed time (same feel at any frame rate); the tail is a curve, not a polyline.
function Cursor() {
  const arrow = useRef(null), square = useRef(null), canvas = useRef(null);
  useEffect(() => {
    if (!matchMedia("(pointer: fine)").matches || reduced) return;
    const ctx = canvas.current.getContext("2d");
    const c = { tx: innerWidth / 2, ty: innerHeight / 2, x: innerWidth / 2, y: innerHeight / 2, trail: [], last: performance.now() };
    const size = () => {
      const s = devicePixelRatio || 1;
      canvas.current.width = Math.floor(innerWidth * s); canvas.current.height = Math.floor(innerHeight * s);
      canvas.current.style.width = innerWidth + "px"; canvas.current.style.height = innerHeight + "px";
      ctx.setTransform(s, 0, 0, s, 0, 0);
    };
    const TAIL = 560;                                      // ms of tail (the original's 34 frames)
    const draw = now => {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      const tr = c.trail;
      if (tr.length < 3) return;
      ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "rgb(255,177,43)"; ctx.lineWidth = 1.4;
      for (let i = 2; i < tr.length; i++) {                // thin, constant width; fades toward the tail; curved through midpoints so no steps show
        const r = 1 - (now - tr[i].t) / TAIL;
        if (r <= 0) continue;
        const a = tr[i - 2], b = tr[i - 1], d = tr[i];
        ctx.globalAlpha = Math.min(1, r * r * 0.72);
        ctx.beginPath(); ctx.moveTo((a.x + b.x) / 2, (a.y + b.y) / 2); ctx.quadraticCurveTo(b.x, b.y, (b.x + d.x) / 2, (b.y + d.y) / 2); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };
    let raf = 0;
    const loop = now => {
      const dt = Math.min(64, now - c.last); c.last = now;
      const k = 1 - Math.exp(-dt / 52);                    // time-based, a little tighter than the original's 0.18 per frame
      c.x += (c.tx - c.x) * k; c.y += (c.ty - c.y) * k;
      square.current.style.transform = `translate3d(${c.x.toFixed(2)}px, ${c.y.toFixed(2)}px, 0) translate(-50%, -50%)`;
      if (Math.hypot(c.tx - c.x, c.ty - c.y) > 0.3) c.trail.push({ x: c.x, y: c.y, t: now });
      while (c.trail.length && now - c.trail[0].t > TAIL) c.trail.shift();
      draw(now);
      raf = requestAnimationFrame(loop);
    };
    const move = e => {
      c.tx = e.clientX; c.ty = e.clientY;
      arrow.current.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;   // the arrow is the pointer itself: no delay
      arrow.current.style.opacity = square.current.style.opacity = "1";
      square.current.classList.toggle("is-hover", !!e.target.closest?.("a, button"));
    };
    size(); document.body.classList.add("cursor-enabled");
    addEventListener("mousemove", move, { passive: true }); addEventListener("resize", size);
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); removeEventListener("mousemove", move); removeEventListener("resize", size); document.body.classList.remove("cursor-enabled"); };
  }, []);
  return (
    <div className="cursor-layer" aria-hidden="true">
      <svg ref={arrow} className="cursor-arrow" width="18" height="24" viewBox="0 0 18 24">
        <path d="M2 1.6 L16.2 12.6 L10.7 13.4 L15 21.1 L11.9 22.8 L7.55 15.05 L3.15 19.2 Z" fill="#f6f7f7" stroke="#0b1110" strokeWidth="1" />
      </svg>
      <canvas ref={canvas} className="cursor-trail" />
      <div ref={square} className="cursor-square" />
    </div>
  );
}

// Highlighted words: guard names in the subtitles, numbers and standards in the grids
const NAMES = /(EnerShield|ElectroGuard|MachineGuard|VisionGuard|AirGuard|ProcessGuard)/;
const FACTS = /(\d[\d,.]*(?:\s?(?:%|kHz|mA|fps|dB|Hz|ms|min|h|s|hours|seconds|minutes|classes|videos|recordings))?|IEEE \d+|IEC [\d-]+|ISA-[\d.]+|ISA-\d+)/;
const hl = (text, re) => typeof text !== "string" ? text : text.split(re).map((x, i) => (i % 2 ? <b className="hl" key={i}>{x}</b> : x));
const hlFacts = ch => ch;       // grids do not highlight running text; only a few big figures are coloured (CSS)

// Every tile measures its own text: if it overflows, the type shrinks (never cut off), re-checked on resize and font load.
function Cell({ title, children, sub, className = "", fit: autofit = true }) {   // fit={false}: keep the type size (the tile lays itself out)
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!autofit) return;
    const fit = () => {
      let f = 1, n = 0;
      el.style.setProperty("--fit", "1");
      while (n++ < 16 && f > 0.5 && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) {
        f *= 0.94; el.style.setProperty("--fit", f.toFixed(3));
      }
    };
    fit();
    document.fonts?.ready.then(fit);
    const ro = new ResizeObserver(fit); ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, []);
  return (
    <div className={`cell ${className}`} ref={ref}>
      {title && <h3 className="cell__title">{typeof title === "string" && /\d/.test(title) ? <Odo text={title} /> : title}</h3>}
      {sub && <p className="cell__sub">{sub}</p>}
      {Children.map(children, ch => (isValidElement(ch) && typeof ch.props.className === "string" && ch.props.className.includes("cell__text") ? cloneElement(ch, {}, hlFacts(ch.props.children)) : ch))}
    </div>
  );
}

// A small line-art figure floating in a fusion tile, drawn only while the grid is on screen
function Float({ kind }) {
  const live = useContext(LiveCtx);
  return <div className="cell__float">{live && <Floater kind={kind} />}</div>;
}
const FLOATS = ["nodata", "calm", "why"];

const nice = h => h.replaceAll("_", " ").replace(/^./, m => m.toUpperCase());
const INKC = "rgba(228,233,233,.85)";
const LEGEND_COLOUR = c => ({ level: LEVEL[c.level], ink: INKC, dim: "rgba(228,233,233,.4)", amber: "#ffb12b", ...LEVEL });
// The line-art 3D render of the guard's machine, at the view the team locked (some mirrored), loaded while the grid is on screen.
const MIRROR = new Set(["electrical", "process", "air"]);
function GuardRender({ c }) {
  const live = useContext(LiveCtx);
  return (
    <div className="render3d" style={{ transform: `translate(${LAYOUT[c.id].render[0]}%, ${LAYOUT[c.id].render[1]}%) scale(${LAYOUT[c.id].render[2]})` }}>
      {live && <iframe src={`../guard-renders.html?embed${MIRROR.has(c.id) ? "&mirror" : ""}#${c.guard.toLowerCase()}`}
                       title={`${c.guard}: line drawing of the machine it watches`} tabIndex={-1} loading="eager" />}
    </div>
  );
}
// Every guard tile is built the same way, like a panel on the twin page: a header, one value, one caption.
function Tile({ label, meta, className = "", children }) {
  return (
    <Cell className={`t ${className}`}>
      <header className="t__h">{label}{meta && <i>{meta}</i>}</header>
      {children}
    </Cell>
  );
}
const SOURCE = { electrical: "electroguard", machine: "machineguard", vision: "ppe_detector", air: "airguard", process: "processguard" };
function chapterItems(c) {
  const col = LEGEND_COLOUR(c), first = t => t.split(/;\s*|\.\s+(?=[A-Z])/)[0].replace(/\.$/, "") + ".";
  return [
    { rowSpan: 2, content: (
      <Tile label="Signal" meta="Illustration" className="t--graph">
        <h3 className="t__title">{c.hero.title}</h3>
        <div className="cell__visual">{VISUAL[c.hero.visual](c)}</div>
        <ul className="legend">{c.hero.legend.map(([k, name]) => <li key={name}><i className={k === "dash" ? "dash" : ""} style={k === "dash" ? undefined : { background: col[k] }} />{name}</li>)}</ul>
        <div className="t__stat"><b className="stat"><Odo text={c.hero.stat.value} /></b><p className="t__cap">{c.hero.stat.label}</p></div>
      </Tile>) },
    { content: (
      <Tile label="Measured" className="t--result">
        <p className="figure"><Odo text={`${c.result.value}${c.result.suffix}`} /></p>
        <p className="t__cap">{c.result.label}</p>
        <p className="t__src">results/{SOURCE[c.id]}.json</p>
      </Tile>) },
    { colSpan: 2, content: <Tile label={c.guard} meta="Machine model" className="t--render"><GuardRender c={c} /></Tile> },
    { content: (
      <Tile label="Reads" className="t--reads">
        <ul className="reads">{c.sensors.map(x => <li key={x.name}><b><Odo text={x.spec} /></b><span>{x.name}</span></li>)}</ul>
      </Tile>) },
    { content: <Tile label="Hazard named" className="t--fact"><p className="t__v">{nice(c.hazard)}</p><p className="t__cap">Sent to the fusion engine with its evidence.</p></Tile> },
    { content: <Tile label="Judged by" className="t--fact"><p className="t__v">{c.how.name}</p><p className="t__cap">{first(c.how.text)}</p></Tile> },
  ];
}

// Reveal, as on the depthwizard home page: a title's letters rise from 120 % of their height below while fading in
// (0.9 s, 14 ms apart; plays when 45 % is on screen, resets once fully off so it replays); a lede fades up 24 px, 0.45 s later.
function useInView(replay) {
  const ref = useRef(null), [on, setOn] = useState(reduced);
  useEffect(() => {
    if (reduced) return;
    const io = new IntersectionObserver(es => {
      for (const e of es) {
        if (e.intersectionRatio >= 0.45 || (!replay && e.isIntersecting)) setOn(true);
        else if (replay && !e.isIntersecting) setOn(false);
      }
    }, { threshold: [0, 0.45], rootMargin: "0px 0px -8% 0px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [replay]);
  return [ref, on];
}

function Statement({ text, as: Tag = "h2", className = "" }) {
  const [ref, on] = useInView(true);
  let n = 0;
  return (
    <Tag ref={ref} className={`statement rise ${on ? "is-in" : ""} ${className}`} aria-label={text.replaceAll("*", "").replaceAll("|", " ")}>
      {text.split("|").map((line, li) => (
        <span className="ln" key={li}>
          {line.split(" ").map((word, i) => (
            <Fragment key={i}>
              <span className={`w${word.startsWith("*") ? " accent" : ""}`} style={word.startsWith("*") ? { "--w0": n } : undefined} aria-hidden="true">{[...word.replace("*", "").replace("*", "")].map((ch, j) => <span key={j} className="c" style={{ "--ci": n++ }}>{ch}</span>)}</span>{" "}
            </Fragment>
          ))}
        </span>
      ))}
    </Tag>
  );
}

function Lede({ children }) {
  const [ref, on] = useInView(false);
  // each word leans slightly on its own (like the titles' words), so the lines still wrap as plain text
  const lean = x => typeof x !== "string" ? <b className="hl sl" key={x.key}>{x.props.children}</b>
    : x.split(/(\s+)/).map((w, i) => /^\s*$/.test(w) ? w : <span className="sl" key={i}>{w}</span>);
  const parts = hl(children, NAMES);
  return <p ref={ref} className={`lede fade-up ${on ? "is-in" : ""}`}>{Array.isArray(parts) ? parts.map((x, i) => <Fragment key={i}>{lean(x)}</Fragment>) : lean(parts)}</p>;
}

function Chapter({ c }) {
  return (
    <Scene id={c.id} rows={2} glow={LEVEL[c.level]} lv={LEVEL[c.level]} items={chapterItems(c)} layout={guardGrid(c.id)} intro={<>
      <p className="where">
        <i style={{ background: LEVEL[c.level] }} aria-hidden="true" />
        {c.place}, watched by {c.guard}
        {c.status && <span className="tag">{c.status}</span>}
      </p>
      <Statement text={c.statement} />
      <Lede>{c.lede}</Lede>
    </>} />
  );
}

const SWATCHES = [["Normal", "#8e969a"], ["Advisory", LEVEL.advisory], ["Warning", LEVEL.warning], ["Critical", LEVEL.critical], ["No data", null]];

export default function App() {
  const host = useRef(null), main = useRef(null), stageRef = useRef(null), lenisRef = useRef(null);
  // each subtitle is as wide as its title's longest line, or the buttons under it if wider, and never under 24em
  // (a short title would squeeze it). Layout positions: the letters' animations don't move them.
  useEffect(() => {
    const line = t => {                                     // words are placed per line box (.ln) or in the title itself
      const rows = new Map();
      for (const w of t.querySelectorAll(".w")) {
        const r = rows.get(w.offsetParent) ?? [1e9, -1e9];
        rows.set(w.offsetParent, [Math.min(r[0], w.offsetLeft), Math.max(r[1], w.offsetLeft + w.offsetWidth)]);
      }
      return Math.max(0, ...[...rows.values()].map(([a, b]) => b - a));
    };
    const fit = () => document.querySelectorAll(".lede").forEach(l => {
      const t = l.parentElement.querySelector(".statement"); if (!t) return;
      const buttons = l.parentElement.querySelector(".actions");
      const floor = 24 * parseFloat(getComputedStyle(l).fontSize);
      l.style.width = Math.max(line(t), buttons ? Math.max(...[...buttons.children].map(c => c.offsetLeft + c.offsetWidth)) - buttons.children[0].offsetLeft : 0, floor) + "px";
    });
    fit(); document.fonts?.ready.then(fit); addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, []);
  const [active, setActive] = useState(-1);
  const ready = useRef(null);
  if (!ready.current) { let r; ready.current = { p: new Promise(x => { r = x; }) }; ready.current.resolve = r; }
  const rail = [{ id: "top", name: "Start" }, ...CHAPTERS.map(c => ({ id: c.id, name: c.guard })),
                { id: "fusion", name: "Fusion" }, { id: "sim-to-real", name: "Sim to real" }, ...STORY_RAIL, { id: "see-it", name: "Watch it live" }];

  useEffect(() => {
    const stage = new PlantStage(host.current, plant, { reduced });
    stageRef.current = stage; STAGE = stage;
    stage.start();
    stage.ready.then(ready.current.resolve);
    let lenis = null;
    const tick = t => lenis.raf(t * 1000);
    if (!reduced) {
      lenis = new Lenis({ lerp: 0.085, wheelMultiplier: 0.9 });
      lenisRef.current = lenis; LENIS = lenis;
      if (document.body.classList.contains("intro-on")) { lenis.scrollTo(0, { immediate: true, force: true }); lenis.stop(); }   // from the top; the opening starts it again
      lenis.on("scroll", ScrollTrigger.update);
      gsap.ticker.add(tick);
      gsap.ticker.lagSmoothing(0);
    }
    return () => { stage.dispose(); gsap.ticker.remove(tick); lenis?.destroy(); lenisRef.current = null; LENIS = null; };
  }, []);

  // camera track: one key per section, measured from the laid-out page
  useLayoutEffect(() => {
    const all = CHAPTERS.map(c => ({ zone: c.zone, level: c.level }));
    const levels = Object.fromEntries(all.map(a => [a.zone, a.level]));
    levels["assembly-line"] = "warning";
    const alerts = Object.fromEntries(CHAPTERS.filter(c => c.id !== "vision").map(c => [c.zone, { asset: c.focus, hazard: c.hazard }]));
    const specs = {
      top: { cam: { overview: true, az: -0.78, el: 0.34, dist: 1.12 }, story: null },
      fusion: { cam: { overview: true, az: -0.15, el: 1.05, dist: 1.5 }, story: { levels, alerts } },
      "sim-to-real": { cam: { overview: true, az: 0.95, el: 0.3, dist: 1.35 }, story: null },
      "see-it": { cam: { overview: true, az: -0.5, el: 0.55, dist: 1.6 }, story: null },
      trust: { cam: { zone: "assembly-line", focus: "motor-1", az: -0.35, el: 0.42, dist: 4.2 }, story: null },
      design: { cam: { overview: true, az: 0, el: 1.35, dist: 1.5 }, story: null },
      team: { cam: { overview: true, az: -0.5, el: 0.55, dist: 1.6 }, story: null },
      ...Object.fromEntries(CHAPTERS.map(c => [c.id, { cam: { zone: c.zone, focus: c.focus, ...c.camera },
        story: { zone: c.zone, level: c.level, asset: c.focus, hazard: c.hazard } }])),
    };
    const measure = () => {
      const secs = [...main.current.querySelectorAll("section[id]")];
      const keys = secs.map((s, i) => {
        const y = i === 0 ? 0 : s.offsetTop, next = secs[i + 1];
        return { y, hold: next ? Math.max(0, next.offsetTop - y - innerHeight * 0.9) : 1e9, ...specs[s.id] };
      });
      stageRef.current?.setTrack(keys);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(main.current);
    // track the active chapter for the rail (each grid dims the scene and hides the rail itself, see Scene)
    const onScroll = () => {
      const vh = innerHeight;
      const secs = [...main.current.querySelectorAll("section[id]")];
      setActive(secs.findLastIndex(s => s.getBoundingClientRect().top < vh * 0.5));
    };
    const bar = () => document.body.classList.toggle("scrolled", scrollY > 40);
    addEventListener("scroll", bar, { passive: true }); bar();
    addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => { ro.disconnect(); removeEventListener("scroll", onScroll); removeEventListener("scroll", bar); };
  }, []);

  const go = id => {
    const el = document.getElementById(id);
    if (lenisRef.current) lenisRef.current.scrollTo(el, { immediate: true, force: true }); else el.scrollIntoView({ behavior: "instant" });   // jump, no fast slide
  };

  return (
    <>
      <div ref={host} className="stage" aria-hidden="true" />
      {!reduced && <div className="intro-veil" aria-hidden="true" />}
      {!reduced && <Intro ready={ready.current.p} lenis={lenisRef} />}
      <Cursor />
      <header className="nav">
        <a className="wordmark" href="#top" onClick={e => { e.preventDefault(); go("top"); }}>
          <img className="wordmark__logo" src="../logo.svg" alt="" width="34" height="34" />
          EnerShield
        </a>
        <span className="nav__right">
          <a className="nav__twin nav__soc" href={SOC}>Open the SOC</a>
          <a className="nav__twin" href={TWIN}>3D twin</a>
          <Menu go={go} />
        </span>
      </header>
      <nav className="rail" aria-label="Chapters">
        <ol>
          {rail.map((r, i) => (
            <li key={r.id} aria-current={i === active ? "step" : undefined}>
              <button onClick={() => go(r.id)}><span>{r.name}</span></button>
            </li>
          ))}
        </ol>
      </nav>

      <main ref={main}>
        <section className="hero" id="top">
          <div className="hero__copy">
            <Statement text={HERO.statement} as="h1" className="statement--hero" />
            <Lede>{HERO.lede}</Lede>
            <div className="actions">
              <button className="btn btn--solid" onClick={() => go(CHAPTERS[0].id)}>Walk through the plant <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M2 8h11M9 4l4 4-4 4"/></svg></button>
              <span className="split">
                <a href={SOC} aria-label="Open the SOC">SOC <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="2" y="3" width="12" height="9"/><path d="M5 14h6M4.5 9l2-2.5 2 1.5 3-3.5"/></svg></a>
                <a href={TWIN}>3D twin <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M8 1.5 14 5v6l-6 3.5L2 11V5zM2 5l6 3.5L14 5M8 8.5v6"/></svg></a>
              </span>
            </div>
          </div>
          <p className="scroll-hint" aria-hidden="true"><span>Scroll down to explore</span><i /></p>
        </section>

        {CHAPTERS.map((c, i) => <Chapter key={c.id} c={c} index={i} />)}

        <Scene id="fusion" rows={3} glow="#e6eaea"
          intro={<>
            <p className="where"><i style={{ background: "#e6eaea" }} aria-hidden="true" />The whole plant, decided by the fusion engine</p>
            <Statement text={FUSION.statement} />
            <Lede>{FUSION.lede}</Lede>
          </>}
          items={[
            { colSpan: 2, rowSpan: 3, content: (
              <Cell className="cell--hero" title="Risk = likelihood × severity">
                <div className="cell__visual"><RiskMatrix colors={{ a: LEVEL.advisory, w: LEVEL.warning, c: LEVEL.critical }} /></div>
                <p className="cell__text">A worn bearing in a low-severity zone is a warning. The same evidence near the solvent store is critical.</p>
              </Cell>) },
            { rowSpan: 3, content: (
              <Cell title="Colour means trouble, and only trouble" sub="ISA-101">
                <ul className="swatches swatches--list">{SWATCHES.map(([n, col]) => <li key={n}><i className={col ? "" : "hatch"} style={col ? { background: col } : undefined} />{n}</li>)}</ul>
                <p className="cell__text">Grey is normal, so the eye goes straight to what isn't.</p>
              </Cell>) },
            ...FUSION.cards.slice(0, 3).map((k, i) => ({ rowSpan: 2, content: <Cell title={k.name}><Float kind={FLOATS[i]} /><p className="cell__text">{k.name.startsWith("Alarms") ? hl(k.text, /((?<=after )\d+|(?<=within )\d+)/) : k.text}</p></Cell> })),
            { colSpan: 2, content: (
              <Cell title="Five guards, one decision" sub="Each watches one family of hazards">
                <ul className="chips">{CHAPTERS.map(c => <li key={c.id}>{c.guard}</li>)}</ul>
              </Cell>) },
            { content: <Cell title={FUSION.cards[3].name}><p className="cell__text">{FUSION.cards[3].text}</p></Cell> },
          ]} />

        <Scene id="sim-to-real" rows={3} glow="#e6eaea"
          intro={<>
            <p className="where"><i style={{ background: "#e6eaea" }} aria-hidden="true" />How it is built</p>
            <Statement text={SIM.statement} />
            <Lede>{SIM.lede}</Lede>
          </>}
          items={[
            { colSpan: 4, content: <Cell className="cell--flow" title="One message format, end to end"><div className="cell__visual cell__visual--flow"><MessageFlow /></div></Cell> },
            { content: <Cell className="cell--big" sub="One message bus" title="MQTT"><p className="cell__text">Every sensor, guard and alert is a message on one broker.</p></Cell> },
            { content: <Cell className="cell--big cell--accent" sub="One family of hazards each" title={<><Odo text="5" /> guards</>}><p className="cell__text">Electrical, machine, vision, air, process.</p></Cell> },
            { colSpan: 3, rowSpan: 2, content: (
              <Cell className="cell--cost" fit={false} title="What one machine costs to watch">
                <div className="cell__visual cell__visual--cost"><CostRanges /></div>
                <p className="cell__text">Prototype parts per sensor node, ₹ thousand. One pilot kit, all five Guards: ₹28–36k. Software: ₹0.</p>
                <div className="cell__recs">
                  <h4>Real recordings, replayed</h4>
                  <ul className="chips chips--sm">{SIM.datasets.map(d => <li key={d}>{d}</li>)}</ul>
                </div>
              </Cell>) },
            { rowSpan: 2, content: (
              <Cell className="cell--big cell--duo">
                <h3 className="cell__title cell__title--amber"><Odo text="₹600 to ₹900" /></h3>
                <p className="cell__text">The ESP32-S3 controller at the heart of every sensor node.</p>
                <h3 className="cell__title">Runs on a laptop</h3>
                <p className="cell__text">Guards, fusion and the twin run on the plant's own network. No cloud, no GPU.</p>
              </Cell>) },
            { content: <Cell className="cell--big" sub="Plant twin" title="SOC and 3D"><p className="cell__text">A Safety Operations Center and an explorable 3D plant, fed by the same messages. <a className="cell__link" href={SOC}>Open the SOC →</a></p></Cell> },
            { content: <Cell className="cell--big" sub="Two languages" title="EN · हिंदी"><p className="cell__text">Alerts and the twin speak English and Hindi.</p></Cell> },
            { content: <Cell className="cell--big cell--accent" sub="Replayed as sensors" title={<><Odo text={String(SIM.datasets.length)} /> datasets</>}><p className="cell__text">Real bearings, power, falls and PPE.</p></Cell> },
            { content: <Cell className="cell--big" sub="One shared contract" title="1 format"><p className="cell__text">Topics and messages are defined once and shared by every component.</p></Cell> },
          ]} />

        <TrustStory />
        <DesignStory />
        {/* the ending: the call to action on a translucent dark cast (the plant shows through), then one opaque grainy surface
            with the team, the source code, the credits and the links (laid out like the depthwizard home page's ending) */}
        <section className="end" id="see-it">
          <div className="end__cta">
            <p className="end__eyebrow">The demo plant, running now</p>
            <Statement text={CTA.statement} className="end__title" />
            <Lede>{CTA.lede}</Lede>
            <div className="actions end__actions">
              <a className="btn btn--solid" href={SOC}>Open the SOC</a>
              <a className="btn" href={TWIN}>Open the 3D twin</a>
            </div>
            <a className="end__source" href={`${TWIN}?demo`}>Or replay the demo, no broker needed</a>
          </div>
          <div className="end__surface">
          <div className="end__duo">
          <div className="end__team" id="team">
            <p className="end__eyebrow">Team Rookiez</p>
            <h2 className="end__h">Connect with the team</h2>
            <ul className="team__people">
              {MEMBERS.map(m => (
                <li key={m.name}>
                  <b>{m.name}</b>
                  <span className="team__icons">
                    {["github", "linkedin", "email"].map(k => (
                      <a key={k} href={k === "email" ? `mailto:${m[k]}` : m[k]} target={k === "email" ? undefined : "_blank"} rel="noopener"
                         aria-label={`${m.name} on ${k === "email" ? "email" : k === "github" ? "GitHub" : "LinkedIn"}`} title={k === "email" ? m.email : undefined}>
                        <svg viewBox="0 0 24 24" aria-hidden="true">{ICON[k]}</svg>
                      </a>))}
                  </span>
                </li>))}
            </ul>
          </div>
          <div className="end__code">
            <p className="end__eyebrow">Open source</p>
            <h2 className="end__h">Read the code</h2>
            <a className="end__repo" href={REPO} target="_blank" rel="noopener">
              <svg viewBox="0 0 24 24" aria-hidden="true">{ICON.repo}</svg>
              <b>sancharimouri/EnerShield</b>
              <i>GITHUB · MIT LICENCE ↗</i>
            </a>
          </div>
          </div>
          <div className="end__credits">
            <p className="end__eyebrow">Credits</p>
            <h2 className="end__h">Built on open data</h2>
            <ul className="credits">
              {CREDITS.map(([src, by, lic]) => <li key={src}><p className="credits__src">{src}</p><p className="credits__by">{by}</p><p className="credits__lic">{lic}</p></li>)}
              <li className="credits__logo" aria-hidden="true"><div className="intro__holo credits__holo" style={{ "--logo": `url(${logo3d})` }}><img src={logo3d} alt="" /></div></li>
            </ul>
          </div>
          <footer className="end__foot">
            <div className="end__cols">
              <div>
                <p className="end__logo"><img src="../logo.svg" alt="" width="30" height="30" />EnerShield</p>
                <p className="end__tag">Five AI Guards, one live factory twin, and sensors that check themselves. Built for India's MSMEs.</p>
              </div>
              <nav aria-label="Product">
                <p className="end__label">Product</p>
                <a href={SOC}>Safety Operations Center</a><a href={TWIN}>3D live twin</a><a href="../editor.html">Layout editor</a>
                <a href="../walk.html">Commissioning walk</a><a href={`${TWIN}?demo`}>Replay the demo</a>
              </nav>
              <nav aria-label="Project">
                <p className="end__label">Project</p>
                <a href={REPO} target="_blank" rel="noopener">Source code</a><a href={`${REPO}#readme`} target="_blank" rel="noopener">Docs</a>
                <a href={`${TWIN}#video-guide`}>Video guide</a><a href="#top" onClick={e => { e.preventDefault(); go("top"); }}>Back to the top</a>
              </nav>
            </div>
            <p className="end__bar">Designed and built by Team Rookiez (Sanchari Mouri, Saptak Saha, Gargee Ghosh) for HackOdisha 6.0 · © 2026 Team Rookiez. Code under the MIT licence; data under its source licences. Sensor readings in the demo are simulated.</p>
          </footer>
          </div>
        </section>
      </main>
    </>
  );
}
