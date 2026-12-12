// Alarm tones for both twin pages (Web Audio: no files, works offline). Off until the operator turns it on:
// browsers only allow sound after a click, so a remembered "on" would fail silently after a reload.
// ISA-18.2 priority by sound: Critical = three fast beeps every 3 s, Warning = one beep every 10 s, Advisory none.
// "lost" = the page lost the broker: two low beeps every 15 s, so a silent screen is never taken for "all clear".
const PATTERN = { critical: { every: 3000, beeps: 3, hz: 880 }, warning: { every: 10_000, beeps: 1, hz: 660 },
                  lost: { every: 15_000, beeps: 2, hz: 330 } };

export function alarmSound() {
  let ctx = null, last = -Infinity, lastKind = null;

  function beep(hz, at) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "square";
    o.frequency.value = hz;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.25, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
    o.connect(g).connect(ctx.destination);
    o.start(at);
    o.stop(at + 0.2);
  }

  return {
    get on() { return !!ctx; },
    /** On, but the browser has suspended audio (sleep, a device change, Safari): the button must say so. */
    get blocked() { return !!ctx && ctx.state !== "running"; },
    /** Turn on (needs the click that calls it) or off; a click while blocked resumes instead. */
    toggle() {
      if (ctx && ctx.state !== "running") { ctx.resume().catch(() => {}); return true; }
      if (ctx) { ctx.close(); ctx = null; return false; }
      ctx = new AudioContext();
      last = -Infinity;
      lastKind = null;
      return true;
    },
    /** Call every render with soundFor()'s answer; a new or higher alarm sounds at once. */
    update(kind, nowMs = performance.now()) {
      if (ctx && ctx.state !== "running") { ctx.resume().catch(() => {}); lastKind = null; return; }   // beep once resumed
      if (!ctx || !kind) { lastKind = kind; return; }
      const p = PATTERN[kind];
      if (kind === lastKind && nowMs - last < p.every) return;
      lastKind = kind;
      last = nowMs;
      for (let i = 0; i < p.beeps; i++) beep(p.hz, ctx.currentTime + i * 0.28);
    },
  };
}
