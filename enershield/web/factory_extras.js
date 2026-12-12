// 3D twin extras: live readings over the machines, gas clouds and heat glow, camera pictures pinned in place,
// a guided alarm tour, an incident replay, a what-if fault console and the video guide.
// Everything shown comes from live RiskEvents/Alerts, the server's recorded history (/history.json) or fusion's
// incident log; the replay only re-plays what was recorded, and what-if faults go to the SIMULATOR only.
const HIST_MS = 10 * 60000;
const GUARD_COLOR = { airguard: 0xf2c94c, electroguard: 0xff8a3d, machineguard: 0xff9f1c, processguard: 0xff7a45, visionguard: 0xffc35a };
const short = s => String(s ?? "").replace(/\s*\(.*\)$/, "");

export function initExtras(ctx) {
  const { THREE, CSS2DObject, scene, world, state, el, $ } = ctx;
  const hist = {};                                     // "zone/asset" -> [{t, s, guard}] newest last
  const alerts = [];                                   // every alert we know of, oldest first (replay)
  let replay = null, tourRun = null;

  // ---------- data in
  function onRisk(r) {
    const k = `${r.zone}/${r.asset}`;
    (hist[k] ??= []).push({ t: Date.now(), s: r.score, guard: r.guard });
    while (hist[k].length && hist[k][0].t < Date.now() - HIST_MS) hist[k].shift();
  }
  function onAlert(a) { alerts.push(a); }
  for (const line of ctx.incidents ?? []) {           // fusion's own log, validated like a live message
    const a = ctx.parseAlert(JSON.stringify(line));
    if (a) alerts.push(a);
  }
  fetch("history.json").then(r => (r.ok ? r.json() : {})).then(h => {
    if (!h?.now) return;
    const shift = Date.now() - h.now;
    for (const [key, pts] of Object.entries(h.series ?? {})) {
      const [guard, za] = key.split("|");
      const arr = (hist[za] ??= []);
      arr.unshift(...pts.map(([t, s]) => ({ t: t + shift, s, guard })));
      arr.sort((a, b) => a.t - b.t);
    }
  }).catch(() => {});

  // value of a machine at time T (live: now) — the latest point at or before T, if recent enough
  function scoreAt(key, T) {
    const arr = hist[key];
    if (!arr?.length) return null;
    let p = null;
    for (let i = arr.length - 1; i >= 0; i--) if (arr[i].t <= T) { p = arr[i]; break; }
    return p && T - p.t < 30000 ? p : null;
  }

  // ---------- live readings: a small card over every machine and camera
  const cards = {};
  for (const [key, o] of Object.entries(world.assets)) {
    const div = el("div", { class: "reading" });
    div.append(el("b", {}, short(o.asset.name)), el("span", { class: "rv" }, "–"));
    div.insertAdjacentHTML("beforeend", `<svg viewBox="0 0 80 18" preserveAspectRatio="none"><path class="rs"/></svg>`);
    const obj = new CSS2DObject(div);
    obj.position.copy(o.anchor).add(new THREE.Vector3(0, o.asset.kind === "camera" ? 0.9 : 1.1, 0));
    scene.add(obj);
    cards[key] = { div, obj };
  }

  // ---------- gas clouds (AirGuard) and heat glow (everything else), sized by the live score
  const auras = {};
  for (const [key, o] of Object.entries(world.assets)) {
    if (o.asset.kind === "camera") continue;
    const mat = new THREE.MeshBasicMaterial({ color: 0xffc35a, transparent: true, opacity: 0, depthWrite: false });
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 18), mat);
    m.position.copy(o.anchor).setY(Math.max(1, o.anchor.y * 0.55));
    m.visible = false;
    const light = new THREE.PointLight(0xff9f1c, 0, 9, 1.6);
    light.position.copy(m.position);
    scene.add(m, light);
    auras[key] = { m, mat, light };
  }

  // ---------- camera pictures pinned over each camera (operators only: snapshot/# is not public)
  const shots = {};
  for (const z of state.plant.zones) for (const c of z.cameras ?? []) {
    if (!c.snapshot) continue;
    const key = `${z.id}/${c.id}`, o = world.assets[key];
    if (!o) continue;
    const img = el("img", { class: "camshot", alt: `Latest picture: ${c.name}` });
    const wrap = el("div", { class: "camshot-wrap" });
    const x = el("button", { type: "button", class: "camshot-x", "aria-label": `Close ${short(c.name)}'s picture`, title: "Close" }, "×");
    wrap.append(img, el("span", {}, short(c.name)), x);
    wrap.hidden = true;
    const obj = new CSS2DObject(wrap);
    obj.position.copy(o.anchor).add(new THREE.Vector3(0, 2.2, 0));
    scene.add(obj);
    const shot = shots[`snapshot/${z.id}/${c.id}`] = { img, wrap, url: null, at: 0, closed: false };
    x.addEventListener("click", e => { e.stopPropagation(); shot.closed = true; wrap.hidden = true; });
  }
  let watched = false;
  function watchCameras() {
    const conn = ctx.getConn();
    if (watched || !conn?.user) return;
    for (const topic of Object.keys(shots)) conn.watch(topic);
    watched = true;
  }
  function onSnapshot(topic, payload) {
    const s = shots[topic];
    if (!s) return;
    if (s.url) URL.revokeObjectURL(s.url);
    s.url = URL.createObjectURL(new Blob([payload], { type: "image/jpeg" }));
    s.img.src = s.url;
    s.at = Date.now();
  }

  // ---------- toolbar
  const show = { readings: true, cameras: true };
  const bar = $("extras");
  const btn = (label, title, fn) => { const b = el("button", { type: "button", class: "ghost", title }, label); b.addEventListener("click", fn); bar.append(b); return b; };
  const tourBtn = btn("Guided tour", "Fly from alarm to alarm with captions", () => (tourRun ? stopTour() : startTour()));
  const whatBtn = btn("What-if", "Send a simulated fault and watch the plant react", () => { $("whatif").hidden = !$("whatif").hidden; whatBtn.setAttribute("aria-pressed", String(!$("whatif").hidden)); });
  const readBtn = btn("Readings", "Live score cards over the machines", () => { show.readings = !show.readings; readBtn.setAttribute("aria-pressed", String(show.readings)); });
  const camBtn = btn("Cameras", "Latest camera pictures in place", () => { show.cameras = !show.cameras; camBtn.setAttribute("aria-pressed", String(show.cameras));
    if (show.cameras) for (const s of Object.values(shots)) s.closed = false; });
  readBtn.setAttribute("aria-pressed", "true"); camBtn.setAttribute("aria-pressed", "true");

  // ---------- guided tour: overview, then every zone (worst first), then its culprit machine
  const caption = $("caption");
  function say(title, text, step, total) {
    caption.hidden = false;
    caption.replaceChildren(el("b", {}, title), el("p", {}, text), el("span", {}, `${step} / ${total}`));
  }
  function startTour() {
    const RANK = { critical: 4, warning: 3, advisory: 2, normal: 1, unknown: 0 };
    const zones = [...state.plant.zones].sort((a, b) => RANK[ctx.levelOf(b.id)] - RANK[ctx.levelOf(a.id)]);
    const steps = [() => { const h = ctx.home(); ctx.fly(h.pos, h.target); ctx.clearSelection();
      return [state.plant.plant, `${zones.length} zones watched by five AI Guards. Colour means trouble: yellow advisory, orange warning, red critical.`]; }];
    for (const z of zones) {
      steps.push(() => { ctx.select({ zone: z.id });
        const a = ctx.alertOf(z.id), lvl = ctx.levelOf(z.id);
        return [`${z.name} · ${ctx.lvlText(lvl)}`, a?.message ? a.message.replace(/^[A-Z]+: /, "") : "No alert from fusion for this zone right now."]; });
      const a = ctx.alertOf(z.id);
      if (a?.asset && world.assets[`${z.id}/${a.asset}`] && ["advisory", "warning", "critical"].includes(ctx.levelOf(z.id)))
        steps.push(() => { ctx.select({ zone: z.id, asset: a.asset });
          const c = a.contributing?.find(x => x.asset === a.asset);
          return [short(ctx.nameOf({ zone: z.id, asset: a.asset })), c ? `${c.guard}: ${String(c.hazard).replaceAll("_", " ")}, score ${Number(c.score).toFixed(2)}. Acknowledge it from the panel on the right.` : "The machine behind this zone's alarm."]; });
    }
    let i = 0;
    const next = () => {
      if (i >= steps.length) { stopTour(); return; }
      const [title, text] = steps[i](); say(title, text, i + 1, steps.length); i++;
      tourRun.timer = setTimeout(next, 6500);
    };
    tourRun = { timer: 0 };
    tourBtn.textContent = "Stop tour"; tourBtn.setAttribute("aria-pressed", "true");
    next();
  }
  function stopTour() {
    if (tourRun) clearTimeout(tourRun.timer);
    tourRun = null;
    caption.hidden = true;
    tourBtn.textContent = "Guided tour"; tourBtn.setAttribute("aria-pressed", "false");
  }

  // ---------- incident replay: the plant as it was, from fusion's own alerts and the recorded scores
  const rbar = $("replay"), slider = $("replay-pos"), rtime = $("replay-time"), rplay = $("replay-play");
  function alertAt(zid, T) {
    let best = null;
    for (const a of alerts) if (a.zone === zid && a.ts <= T && (!best || a.ts >= best.ts)) best = a;
    return best;
  }
  function startReplay(from) {
    stopTour();
    const t1 = Date.now(), t0 = Math.max(t1 - HIST_MS, Math.min(from, t1 - 30000));
    replay = { t0, t1, T: t0, playing: true, last: performance.now() };
    ctx.setOverride({ level: zid => alertAt(zid, replay.T)?.level ?? "unknown", alert: zid => alertAt(zid, replay.T) });
    rbar.hidden = false;
    rplay.textContent = "Pause";
  }
  function stopReplay() {
    replay = null;
    ctx.setOverride(null);
    rbar.hidden = true;
  }
  rplay.addEventListener("click", () => { if (!replay) return; replay.playing = !replay.playing; replay.last = performance.now(); rplay.textContent = replay.playing ? "Pause" : "Play"; });
  slider.addEventListener("input", () => { if (replay) replay.T = replay.t0 + (replay.t1 - replay.t0) * Number(slider.value) / 1000; });
  $("replay-exit").addEventListener("click", stopReplay);

  // ---------- what-if: a simulated fault on any simulated sensor (operators; demo mode signs everyone in)
  const target = $("wi-target"), fault = $("wi-fault"), out = $("wi-out");
  fetch("sim.json").then(r => (r.ok ? r.json() : [])).then(list => {
    const entries = (Array.isArray(list) ? list : []).filter(e => world.assets[`${e.zone}/${e.asset}`]);
    target.replaceChildren(...entries.map((e, i) => el("option", { value: i }, `${short(ctx.nameOf({ zone: e.zone, asset: e.asset }))} · ${e.sensor}`)));
    const fill = () => {
      const e = entries[Number(target.value)];
      fault.replaceChildren(...[...(e?.machine ?? []).map(m => el("option", { value: `m:${m}` }, m.replaceAll("_", " "))),
                                ...(e?.sensor_faults ?? []).map(k => el("option", { value: `s:${k}` }, `sensor ${k}`))]);
    };
    target.addEventListener("change", fill); fill();
    const send = async extra => {
      const e = entries[Number(target.value)], conn = ctx.getConn();
      if (!e) return;
      if (!conn?.user) { out.textContent = "Sign in as an operator to send faults."; return; }
      const cmd = { v: 1, ts: Date.now(), zone: e.zone, asset: e.asset, sensor: e.sensor, params: {}, ...extra };
      const r = await conn.publishConfirmed(`sim/cmd/${e.zone}/${e.asset}/${e.sensor}`, JSON.stringify(cmd));
      out.textContent = r === "ok" ? `Sent to the simulator. Watch ${short(ctx.nameOf({ zone: e.zone, asset: e.asset }))}.` : r === "nobody" ? "The simulator isn't running." : `Not sent: ${r}`;
      if (r === "ok") ctx.select({ zone: e.zone, asset: e.asset });
    };
    $("wi-send").addEventListener("click", () => {
      const [k, v] = fault.value.split(/:(.*)/s);
      send(k === "m" ? { action: "machine_fault", label: v, duration_s: 90 } : { action: "sensor_fault", kind: v, duration_s: 60 });
    });
    $("wi-clear").addEventListener("click", () => send({ action: "clear" }));
  }).catch(() => {});
  $("wi-close").addEventListener("click", () => { $("whatif").hidden = true; whatBtn.setAttribute("aria-pressed", "false"); });

  // ---------- video guide (permanent address: factory.html#video-guide, or /video)
  const vg = $("video-guide");
  let video = { youtube: "" };
  fetch("video.json").then(r => (r.ok ? r.json() : {})).then(v => { video = v ?? {}; $("vg-title").textContent = video.title || "Video guide";
    $("vg-note").textContent = video.youtube ? "Opens the full guide on YouTube." : "The full video guide goes up on YouTube shortly; this link will open it."; }).catch(() => {});
  const openGuide = () => { vg.hidden = false; vg.querySelector("video")?.play?.().catch(() => {}); };
  const closeGuide = () => { vg.hidden = true; if (location.hash === "#video-guide") history.replaceState(null, "", location.pathname + location.search); };
  $("vg-open").addEventListener("click", () => { location.hash = "video-guide"; });
  $("vg-close").addEventListener("click", closeGuide);
  vg.addEventListener("click", e => { if (e.target === vg) closeGuide(); });
  $("vg-play").addEventListener("click", () => { if (video.youtube) window.open(video.youtube, "_blank", "noopener"); else $("vg-note").classList.add("flash"); });
  const onHash = () => (location.hash === "#video-guide" ? openGuide() : (vg.hidden = true));
  addEventListener("hashchange", onHash); onHash();
  addEventListener("keydown", e => { if (e.key === "Escape" && !vg.hidden) closeGuide(); });

  // ---------- per frame / per second
  function tick() {                                  // once a second: cards and camera pictures
    watchCameras();
    const T = replay ? replay.T : Date.now();
    for (const [key, c] of Object.entries(cards)) {
      c.obj.visible = show.readings;
      if (!show.readings) continue;
      const p = scoreAt(key, T), arr = hist[key] ?? [];
      const lvl = p ? (p.s >= 0.75 ? "critical" : p.s >= 0.5 ? "warning" : p.s >= 0.3 ? "advisory" : "normal") : "unknown";
      c.div.dataset.level = lvl;
      const v = c.div.querySelector(".rv"), txt = p ? p.s.toFixed(2) : "–";
      if (v.textContent !== txt) v.textContent = txt;
      const pts = arr.filter(q => q.t > T - 120000 && q.t <= T);
      c.div.querySelector(".rs").setAttribute("d", pts.length > 1
        ? pts.map((q, i) => `${i ? "L" : "M"}${((q.t - (T - 120000)) / 120000 * 80).toFixed(1)} ${(17 - q.s * 16).toFixed(1)}`).join("") : "");
    }
    for (const s of Object.values(shots)) {
      const live = show.cameras && !s.closed && !replay && s.at && Date.now() - s.at < 20000;
      s.wrap.hidden = !live;
    }
  }
  setInterval(tick, 1000); tick();

  function frame(nowMs) {
    if (replay?.playing) {                           // 20x: ten minutes in thirty seconds
      replay.T = Math.min(replay.t1, replay.T + (nowMs - replay.last) * 20);
      replay.last = nowMs;
      if (replay.T >= replay.t1) { replay.playing = false; rplay.textContent = "Play"; }
    }
    if (replay) {
      slider.value = String(Math.round((replay.T - replay.t0) / (replay.t1 - replay.t0) * 1000));
      rtime.textContent = `${new Date(replay.T).toLocaleTimeString([], { hour12: false })} · replay ${replay.playing ? "20×" : "paused"}`;
    }
    const T = replay ? replay.T : Date.now(), pulse = 0.85 + 0.15 * Math.sin(nowMs / 420);
    for (const [key, a] of Object.entries(auras)) {
      const p = scoreAt(key, T), s = p?.s ?? 0, gas = p?.guard === "airguard";
      const on = s >= 0.25;
      a.m.visible = on;
      a.light.intensity = on && !gas ? s * 6 * pulse : 0;
      if (!on) continue;
      const col = GUARD_COLOR[p.guard] ?? 0xffc35a;
      a.mat.color.setHex(col); a.light.color.setHex(col);
      const r = gas ? 1.5 + s * 6 : 0.7 + s * 2.2;
      a.m.scale.setScalar(r * (gas ? 0.92 + 0.08 * Math.sin(nowMs / 900) : pulse));
      a.mat.opacity = gas ? 0.06 + s * 0.2 : s * 0.3 * pulse;
    }
  }

  return { onRisk, onAlert, onSnapshot, frame, replayFrom: ts => startReplay(ts - 60000) };
}
