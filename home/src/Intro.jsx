import { useEffect, useRef, useState } from "react";
import logo3d from "./assets/logo3d.png";


// Opening sequence. Concentric arcs spin at their own speeds and directions (some breathing their length) around a
// holographic EnerShield logo while the plant scene really loads (fonts + first rendered frame). When it is ready the
// logo flickers out, each ring turns to face right, unwinds into a straight line and the lines streak off the right
// edge; the plant comes into focus and the headline sweeps in from the left trailing afterimages.

const RINGS = [   // radius, stroke width, dash (fraction of circumference), seconds per turn (- = counter), opacity
  [96, 1.2, 0.62, 7.0, 0.55], [88, 2.6, 0.34, -3.2, 1], [80, 1.0, 0.8, 5.0, 0.45], [72, 3.2, 0.22, 2.2, 0.95],
  [64, 1.4, 0.5, -4.4, 0.7], [56, 2.2, 0.28, -1.8, 0.9], [48, 1.0, 0.7, 6.0, 0.4],
];
const TURN = 600;                                                   // ms the rings take to ease into place
const SLIDE = 1450;                                                 // ms into the exit when lines, logo and headline all move
const MIN_MS = 3800;                                                // the loader shows at least this long
const GHOSTS = [0.42, 0.26, 0.15, 0.08];
const EASE = "cubic-bezier(.12,.86,.2,1)";

export default function Intro({ ready, lenis }) {
  const [gone, setGone] = useState(false);
  const box = useRef(null);

  useEffect(() => {
    const body = document.body, stage = document.querySelector(".stage"), veil = document.querySelector(".intro-veil");
    const h1 = document.querySelector(".statement--hero");
    history.scrollRestoration = "manual"; scrollTo(0, 0);
    body.classList.add("intro-on");
    h1.style.opacity = 0;
    if (stage) { stage.style.transition = "none"; stage.style.filter = "blur(14px) brightness(0.6) saturate(0.6)"; stage.style.transform = "scale(1.07)"; }
    lenis.current?.stop();
    let alive = true, timers = [];
    const later = (ms, f) => timers.push(setTimeout(() => alive && f(), ms));

    Promise.all([
      Promise.race([ready, new Promise(r => setTimeout(r, 7000))]),     // never hang on a slow or missing GPU
      document.fonts?.ready, new Promise(r => setTimeout(r, MIN_MS)),
    ]).then(() => alive && finale());

    function finale() {
      // one motion: as the unwound lines streak right, the logo dissolves and the headline sweeps in from the left
      unwind(() => later(900, () => { body.classList.remove("intro-on"); finish(); }));
      later(150, () => box.current.classList.add("is-out"));          // the logo dissolves first (0.9 s)...
      later(SLIDE, title);                                              // ...then the headline sweeps in as the lines streak out
      if (stage) {
        stage.style.transition = "filter 1.2s cubic-bezier(.4,0,.2,1), transform 1.2s cubic-bezier(.4,0,.2,1)";
        stage.style.filter = "blur(0px) brightness(1) saturate(1)"; stage.style.transform = "scale(1)";
      }
      if (veil) { veil.style.transition = "opacity 1.4s ease"; veil.style.opacity = 0; }
    }

    // Each ring turns so its arc ends at the bottom, then unwinds: the arc shrinks while a straight line grows from
    // the bottom tangent to the right (same length, stretched a little), then the line streaks off the right edge.
    function unwind(done) {
      const C = 110, NS = "http://www.w3.org/2000/svg";
      const rings = [...box.current.querySelectorAll(".intro__ring")].map((g, i) => {
        const m = new DOMMatrix(getComputedStyle(g).transform);
        const th = Math.atan2(m.b, m.a) * 180 / Math.PI;
        const [r, , , sec, op] = RINGS[i];
        const circle = g.querySelector("circle");
        const a = 360 * parseFloat(getComputedStyle(circle).strokeDasharray) / (2 * Math.PI * r);   // current arc (breathing ones vary)
        g.style.animation = "none"; circle.style.animation = "none";
        // Never reverse: a clockwise ring keeps turning clockwise until its leading end reaches the top and leaves along the
        // top tangent (which points right); an anticlockwise one turns on until its leading end is at the bottom.
        const dir = sec > 0 ? 1 : -1, v = 360 / Math.abs(sec) * TURN / 1000;        // degrees it would turn in TURN ms
        const want = dir > 0 ? 270 - a : 90;                                          // rotation that puts the leading end there
        let D = ((((want - th) * dir) % 360) + 360) % 360;                            // distance ahead, in its own direction
        if (D < v / 3 + 10) D += 360;                                                 // too close to slow down smoothly: one more lap
        D *= dir;
        const path = document.createElementNS(NS, "path");
        for (const a of ["stroke", "stroke-width", "stroke-linecap", "opacity"]) path.setAttribute(a, circle.getAttribute(a));
        path.setAttribute("fill", "none");
        return { g, circle, path, r, a, op, th, D, v0: v * dir, dir };
      });
      const off = innerWidth / 2 + 200, t0 = performance.now();
      const ease = k => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
      const step = now => {
        if (!alive) return;
        let busy = false;
        rings.forEach((R, i) => {
          const t = now - t0 - i * 40;                                  // nearly together, so the lines leave as one
          if (t < TURN) {                                               // keep spinning at its own speed, easing into place
            const k = Math.max(0, t) / TURN;                           // cubic Hermite: starts at the ring's speed, ends still
            const p = R.D * (3 * k * k - 2 * k * k * k) + R.v0 * (k * k * k - 2 * k * k + k);
            R.g.style.transform = `rotate(${R.th + p}deg)`; busy = true; return;
          }
          if (!R.path.isConnected) { R.circle.replaceWith(R.path); R.g.style.transform = "none"; }
          const u = ease(Math.min(1, (t - TURN) / 1000));               // unwind, still moving the same way round
          const s = Math.min(1, Math.max(0, (t - SLIDE) / 1100)), tx = s * s * off;   // then accelerate off to the right
          const arc = R.a * (1 - u), len = R.r * (R.a * Math.PI / 180) * u * 1.5 + s * 120;
          const end = R.dir > 0 ? 270 : 90, tail = (end - R.dir * arc) * Math.PI / 180, bx = C, by = C + (R.dir > 0 ? -R.r : R.r);
          let d = arc > 0.3 ? `M${(C + R.r * Math.cos(tail)).toFixed(2)} ${(C + R.r * Math.sin(tail)).toFixed(2)}A${R.r} ${R.r} 0 ${arc > 180 ? 1 : 0} ${R.dir > 0 ? 1 : 0} ${bx} ${by}` : `M${bx} ${by}`;
          d += `L${(bx + len).toFixed(2)} ${by}`;
          R.path.setAttribute("d", d);
          R.g.style.transform = `translate3d(${tx.toFixed(1)}px,0,0)`;
          if (s < 1 || t < SLIDE) busy = true;
        });
        if (busy) requestAnimationFrame(step); else done();
      };
      requestAnimationFrame(step);
    }

    function title() {
      // afterimages: copies of the headline behind it, each a beat later and fainter
      const ghosts = GHOSTS.map(op => {
        const g = h1.cloneNode(true);
        g.classList.add("intro-ghost"); g.setAttribute("aria-hidden", "true"); g.removeAttribute("aria-label");
        Object.assign(g.style, { opacity: op, left: h1.offsetLeft + "px", top: h1.offsetTop + "px", width: h1.offsetWidth + "px" });
        h1.parentNode.insertBefore(g, h1);
        return g;
      });
      h1.style.opacity = 1;
      body.classList.add("intro-title");           // the subtitle, buttons and amber marks come in with the headline, not after
      const sweep = (el, delay) => [...el.querySelectorAll(".ln")].forEach((ln, i) =>
        ln.animate([{ transform: "translate3d(-105vw,0,0)" }, { transform: "translate3d(0,0,0)" }], { duration: 1150, delay: delay + i * 70, easing: EASE, fill: "backwards" }));
      sweep(h1, 0);
      ghosts.forEach((g, k) => {
        sweep(g, (k + 1) * 55);
        g.animate([{ opacity: GHOSTS[k] }, { opacity: 0 }], { duration: 420, delay: 760 + k * 55, fill: "forwards" });
      });
      later(1700, () => ghosts.forEach(g => g.remove()));
    }

    function finish() {
      if (stage) { stage.style.transition = ""; stage.style.filter = ""; stage.style.transform = ""; }
      if (veil) veil.style.display = "none";
      lenis.current?.start();
      body.classList.remove("intro-title");
      setGone(true);
    }

    return () => {
      alive = false; timers.forEach(clearTimeout);
      body.classList.remove("intro-on", "intro-title"); h1.style.opacity = ""; lenis.current?.start();
      document.querySelectorAll(".intro-ghost").forEach(g => g.remove());
    };
  }, []);

  if (gone) return null;
  return (
    <div className="intro" aria-hidden="true">
      <div className="intro__rings" ref={box}>
        <svg viewBox="0 0 220 220" width="220" height="220">
          <defs>
            <linearGradient id="intro-g" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#ffd27a" /><stop offset="1" stopColor="#ff9f1c" />
            </linearGradient>
          </defs>
          {RINGS.map(([r, w, dash, sec, op], i) => {
            const c = 2 * Math.PI * r;
            return (
              <g key={i} className={`intro__ring ${i % 3 === 1 ? "is-breathe" : ""}`} style={{ "--t": `${Math.abs(sec)}s`, "--dir": sec < 0 ? "reverse" : "normal", "--i": i }}>
                <circle cx="110" cy="110" r={r} fill="none" stroke="url(#intro-g)" strokeWidth={w} strokeLinecap="round" opacity={op}
                  strokeDasharray={`${c * dash} ${c * (1 - dash)}`} style={{ "--c": c, "--d": c * dash }} />
              </g>
            );
          })}
        </svg>
        <div className="intro__holo" style={{ "--logo": `url(${logo3d})` }}><img src={logo3d} alt="" /></div>
      </div>
    </div>
  );
}
