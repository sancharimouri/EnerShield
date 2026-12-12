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
import { ArcWave, Spectrum, VisionCounts, GasCurve, PressureTrend, RiskMatrix, MessageFlow } from "./visuals/Signals.jsx";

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
const ramp = (x, a, b) => Math.min(1, Math.max(0, (x - a) / (b - a)));

// Digits shuffle, then lock left to right, each time a grid comes alive.
function Scramble({ text }) {
  const live = useContext(LiveCtx), [s, setS] = useState(text), [tick, setTick] = useState(0), box = useRef(null);
  useEffect(() => {                                       // hovering the tile shuffles its numbers again
    const card = box.current?.closest(".magic-bento__card");
    if (!card) return;
    const f = () => setTick(n => n + 1);
    card.addEventListener("mouseenter", f);
    return () => card.removeEventListener("mouseenter", f);
  }, []);
  useEffect(() => {
    if (!live || reduced) { setS(text); return; }
    const t0 = performance.now(), D = 1000;
    let raf;
    const f = now => {
      const k = Math.min(1, (now - t0) / D), lock = Math.floor(k * text.length);
      setS([...text].map((ch, i) => (i < lock || !/[0-9]/.test(ch) ? ch : String(Math.floor(Math.random() * 10)))).join(""));
      if (k < 1) raf = requestAnimationFrame(f); else setS(text);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, [live, text, tick]);
  return <span ref={box} aria-label={text}>{s}</span>;
}

function Bento({ rows, glow, items, run }) {
  const [h, setH] = useState(typeof innerHeight === "number" ? innerHeight : 900);
  useEffect(() => { const f = () => setH(innerHeight); addEventListener("resize", f); return () => removeEventListener("resize", f); }, []);
  const rowHeight = Math.max(110, Math.floor((h - BAR - MARGIN - (rows - 1) * BENTO.gap) / rows));
  return <MagicBento key={run} {...BENTO} rowHeight={rowHeight} glowColor={glow} items={items} />;
}

// One pinned scene per chapter. Scroll progress p (0..1) through the section drives everything:
// the headline rises in with the pinned view, holds in the lower half, then fades; the grid then fades in over the
// whole screen (no rise), comes alive, holds for a few scrolls, and fades out. Only the plant behind keeps moving.
const PH = { textOut: [0.345, 0.45], gridIn: [0.45, 0.51], gridOut: [0.93, 0.985] };   // ~120vh of hold for the grid (section is 390vh)
function Scene({ id, intro, rows, glow, lv, items }) {
  const sec = useRef(null), txt = useRef(null), wrap = useRef(null), on = useRef(false), rail = useRef(false);
  const [run, setRun] = useState(0), [live, setLive] = useState(false);
  useEffect(() => {
    const upd = () => {
      const r = sec.current.getBoundingClientRect(), vh = innerHeight, span = r.height - vh;
      const p = span > 0 ? Math.min(1, Math.max(0, -r.top / span)) : 0;
      const rollIn = r.top > 0 ? ramp(vh - r.top, 0, vh * 0.5) : 1;       // fades up as the pinned view rolls in
      const out = ramp(p, ...PH.textOut), gi = ramp(p, ...PH.gridIn), bo = gi * (1 - ramp(p, ...PH.gridOut));
      txt.current.style.opacity = rollIn * (1 - out);
      txt.current.style.transform = `translateY(${-28 * out}px)`;
      const w = wrap.current.style;
      w.opacity = bo; w.transform = `scale(${0.985 + 0.015 * gi})`;
      w.visibility = bo > 0.001 ? "visible" : "hidden"; w.pointerEvents = bo > 0.5 ? "auto" : "none";
      sec.current.dataset.bo = bo;
      if (bo > 0.5) { document.body.classList.add("on-bento"); rail.current = true; } else if (rail.current) { document.body.classList.remove("on-bento"); rail.current = false; }
      if (!on.current && bo > 0.15 && p < 0.93) { on.current = true; setRun(n => n + 1); setLive(true); }
      else if (on.current && bo < 0.01) { on.current = false; setLive(false); }
    };
    addEventListener("scroll", upd, { passive: true }); addEventListener("resize", upd);
    upd();
    return () => { removeEventListener("scroll", upd); removeEventListener("resize", upd); };
  }, []);
  return (
    <section className="chapter" id={id} data-key={id} ref={sec}>
      <div className="chapter__pin">
        <div className="chapter__intro" ref={txt}>{intro}</div>
        <div className={`bento-wrap ${live ? "is-live" : ""}`} ref={wrap} style={lv ? { "--lv": lv } : undefined}>
          <LiveCtx.Provider value={live}><Bento rows={rows} glow={glow} items={items} run={run} /></LiveCtx.Provider>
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
function Cell({ title, children, sub, className = "" }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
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
      {title && <h3 className="cell__title">{typeof title === "string" && /\d/.test(title) ? <Scramble text={title} /> : title}</h3>}
      {sub && <p className="cell__sub">{sub}</p>}
      {Children.map(children, ch => (isValidElement(ch) && typeof ch.props.className === "string" && ch.props.className.includes("cell__text") ? cloneElement(ch, {}, hlFacts(ch.props.children)) : ch))}
    </div>
  );
}

function SensorCell({ s }) {
  return (
    <Cell className="cell--sensor" title={s.name} sub={s.part}>
      {s.spec && <p className="spec"><Scramble text={s.spec} /></p>}
      <p className="cell__text">{s.does}</p>
    </Cell>
  );
}

// "A; B; C." or "A. B." becomes a numbered list, so a wide tile reads as steps instead of a paragraph
function Steps({ text }) {
  const parts = text.split(/;\s*|\.\s+(?=[A-Z])/).map(x => x.trim().replace(/\.$/, "")).filter(Boolean);
  if (parts.length < 2) return <p className="cell__text">{text}</p>;
  return <ol className="steps">{parts.map((x, i) => <li key={i}><b>{String(i + 1).padStart(2, "0")}</b><span>{x.charAt(0).toUpperCase() + x.slice(1)}</span></li>)}</ol>;
}
const nice = h => h.replaceAll("_", " ").replace(/^./, m => m.toUpperCase());
const RENDER = Object.fromEntries(Object.entries(import.meta.glob("./assets/guards/*.webp", { eager: true, import: "default" }))
  .map(([k, v]) => [k.split("/").pop().replace(".webp", ""), v]));
function chapterItems(c) {
  const lvName = LEVEL_NAME[c.level];
  // 6 columns x 3 rows = 18 cells exactly: a wide chart (3 columns), a tall result with "how it is judged" under it, and square tiles
  return [
    { colSpan: 3, rowSpan: 3, content: (
      <Cell className={`cell--hero ${["arc", "gas"].includes(c.hero.visual) ? "cell--hero-sm" : ""} ${c.hero.visual === "vision" ? "cell--hero-md" : ""} ${c.hero.visual === "arc" ? "cell--hero-narrow" : ""}`} title={c.hero.title}>
        <div className="cell__visual">{VISUAL[c.hero.visual](c)}</div>
        <p className="cell__text">{c.hero.text}</p>
      </Cell>) },
    { content: <SensorCell s={c.sensors[0]} /> },
    { content: <SensorCell s={c.sensors[1]} /> },
    c.result
      ? { rowSpan: 3, content: (
          <Cell className="cell--result" sub="Measured result">
            <p className="figure"><Scramble text={`${c.result.value}${c.result.suffix}`} /></p>
            <p className="cell__text cell__text--strong">{c.result.label}</p>
            <p className="cell__text">{c.result.more}</p>
            <div className="cell__how"><p className="cell__sub">How it is judged</p><h4 className="cell__title">{c.how.name}</h4><Steps text={c.how.text} /></div>
          </Cell>) }
      : { rowSpan: 3, content: (
          <Cell className="cell--status" title="Not built yet">
            <p className="cell__text">This guard is planned for the next build step. The sensors and test datasets are chosen; there are no results to show, so we don't show any.</p>
            <div className="cell__how"><p className="cell__sub">How it is judged</p><h4 className="cell__title">{c.how.name}</h4><Steps text={c.how.text} /></div>
          </Cell>) },
    { content: <SensorCell s={c.sensors[2]} /> },
    { content: <Cell className="cell--render" sub={`${c.guard} kit`}><div className="holo" style={{ "--src": `url(${RENDER[c.id]})` }}><img src={RENDER[c.id]} alt={`${c.guard} sensor kit (concept render)`} loading="lazy" /></div></Cell> },
    { content: <Cell className="cell--big" sub="Hazard it names" title={nice(c.hazard)}><p className="cell__text">Sent to the fusion engine with its evidence.</p></Cell> },
    { content: <Cell className="cell--big cell--level" sub="Zone shown as" title={lvName}><p className="cell__text">The colour the twin shows for this zone (illustration).</p></Cell> },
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
              <span className={`w${word.startsWith("*") ? " accent" : ""}`} aria-hidden="true">{[...word.replace("*", "").replace("*", "")].map((ch, j) => <span key={j} className="c" style={{ "--ci": n++ }}>{ch}</span>)}</span>{" "}
            </Fragment>
          ))}
        </span>
      ))}
    </Tag>
  );
}

function Lede({ children }) {
  const [ref, on] = useInView(false);
  return <p ref={ref} className={`lede fade-up ${on ? "is-in" : ""}`}>{hl(children, NAMES)}</p>;
}

function Chapter({ c }) {
  return (
    <Scene id={c.id} rows={3} glow={LEVEL[c.level]} lv={LEVEL[c.level]} items={chapterItems(c)} intro={<>
      <p className="where">
        <i style={{ background: LEVEL[c.level] }} aria-hidden="true" />
        {c.place}, watched by {c.guard}
        {c.status && <span className="tag">{c.status}</span>}
      </p>
      <Statement text={c.statement} />
      <Lede>{c.lede}</Lede>
      <p className="illus">Illustration: {c.place.toLowerCase()} shown at {LEVEL_NAME[c.level].toLowerCase()} level.</p>
    </>} />
  );
}

const SWATCHES = [["Normal", "#8e969a"], ["Advisory", LEVEL.advisory], ["Warning", LEVEL.warning], ["Critical", LEVEL.critical], ["No data", null]];

export default function App() {
  const host = useRef(null), main = useRef(null), stageRef = useRef(null), lenisRef = useRef(null);
  const [active, setActive] = useState(-1);
  const ready = useRef(null);
  if (!ready.current) { let r; ready.current = { p: new Promise(x => { r = x; }) }; ready.current.resolve = r; }
  const rail = [{ id: "top", name: "Start" }, ...CHAPTERS.map(c => ({ id: c.id, name: c.guard })),
                { id: "fusion", name: "Fusion" }, { id: "sim-to-real", name: "Sim to real" }, { id: "see-it", name: "Live twin" }];

  useEffect(() => {
    const stage = new PlantStage(host.current, plant, { reduced });
    stageRef.current = stage;
    stage.start();
    stage.ready.then(ready.current.resolve);
    let lenis = null;
    const tick = t => lenis.raf(t * 1000);
    if (!reduced) {
      lenis = new Lenis({ lerp: 0.085, wheelMultiplier: 0.9 });
      lenisRef.current = lenis;
      if (document.body.classList.contains("intro-on")) lenis.stop();   // the opening sequence starts it again
      lenis.on("scroll", ScrollTrigger.update);
      gsap.ticker.add(tick);
      gsap.ticker.lagSmoothing(0);
    }
    return () => { stage.dispose(); gsap.ticker.remove(tick); lenis?.destroy(); lenisRef.current = null; };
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
    // dim the scene while a bento grid is over it, and track the active chapter for the rail
    const onScroll = () => {
      const vh = innerHeight;
      let dim = 0;
      for (const s of main.current.querySelectorAll(".chapter[data-bo]")) dim = Math.max(dim, +s.dataset.bo);
      stageRef.current?.setDim(dim * 0.35);
      document.body.classList.toggle("on-bento", dim > 0.5);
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
              <a className="btn" href={SOC}>Open the SOC <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="2" y="3" width="12" height="9"/><path d="M5 14h6M4.5 9l2-2.5 2 1.5 3-3.5"/></svg></a>
              <a className="btn btn--quiet" href={TWIN}>Open the 3D twin</a>
            </div>
          </div>
          <p className="scroll-hint" aria-hidden="true">Scroll to walk the plant</p>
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
            ...FUSION.cards.slice(0, 3).map(k => ({ rowSpan: 2, content: <Cell title={k.name}><p className="cell__text">{k.name.startsWith("Alarms") ? hl(k.text, /((?<=after )\d+|(?<=within )\d+)/) : k.text}</p></Cell> })),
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
            { content: <Cell className="cell--big cell--accent" sub="One family of hazards each" title={<><Scramble text="5" /> guards</>}><p className="cell__text">Electrical, machine, vision, air, process.</p></Cell> },
            { colSpan: 2, rowSpan: 2, content: (
              <Cell title="Real recordings, replayed">
                <ul className="chips">{SIM.datasets.map(d => <li key={d}>{d}</li>)}</ul>
                <p className="cell__text">Every result on this page was measured on data the guard never saw while it was being built.</p>
              </Cell>) },
            { rowSpan: 2, content: <Cell className="cell--big cell--accent" sub="ESP32-S3 sensor node" title={<Scramble text="₹600 to ₹900" />}><p className="cell__text">Vibration, current and leakage sensing for one machine, before the industrial upgrade.</p></Cell> },
            { rowSpan: 2, content: <Cell className="cell--big" sub="No cloud, no GPU" title="Runs on a laptop"><p className="cell__text">Guards, fusion and the twin run on the plant's own network.</p></Cell> },
            { content: <Cell className="cell--big" sub="Plant twin" title="SOC and 3D"><p className="cell__text">A Safety Operations Center and an explorable 3D plant, fed by the same messages. <a className="cell__link" href={SOC}>Open the SOC →</a></p></Cell> },
            { content: <Cell className="cell--big" sub="Two languages" title="EN · हिंदी"><p className="cell__text">Alerts and the twin speak English and Hindi.</p></Cell> },
            { content: <Cell className="cell--big cell--accent" sub="Replayed as sensors" title={<><Scramble text={String(SIM.datasets.length)} /> datasets</>}><p className="cell__text">Real bearings, power, falls and PPE.</p></Cell> },
            { content: <Cell className="cell--big" sub="One shared contract" title="1 format"><p className="cell__text">Topics and messages are defined once and shared by every component.</p></Cell> },
          ]} />

        <section className="cta" id="see-it">
          <Statement text={CTA.statement} />
          <Lede>{CTA.lede}</Lede>
          <div className="actions">
            <a className="btn btn--solid" href={SOC}>Open the Safety Operations Center</a>
            <a className="btn" href={TWIN}>Open the 3D twin</a>
            <a className="btn btn--quiet" href={`${TWIN}?demo`}>Replay the demo</a>
          </div>
          <div className="team" id="team">
            <h2 className="team__h">Connect with Team Rookiez</h2>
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
              <li className="team__repo">
                {REPO ? <a href={REPO} target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true">{ICON.repo}</svg><b>Source code</b></a>
                      : <span className="soon" aria-disabled="true"><svg viewBox="0 0 24 24" aria-hidden="true">{ICON.repo}</svg><b>Source code</b><i>GitHub repository coming soon</i></span>}
              </li>
            </ul>
          </div>
          <footer className="foot">
            <p>EnerShield is built by Team Rookiez for HackOdisha 6.0. Test data: CWRU and NASA IMS bearings, IEEE 1159 power events, MultimodalGasData, SKAB, CAUCAFall and GMDCSA-24 falls, SH17 PPE (non-commercial licence).</p>
          </footer>
        </section>
      </main>
    </>
  );
}
