// The live feed for both twin pages, with optional operator sign-in, and the operator's alarm actions (acknowledge,
// shelve, unshelve, out of service; ISA-18.2). Anyone may watch; every action needs an operator account, checked by
// the twin server, which tells fusion who acted. The password stays in this page's memory only. VisionGuard takes one
// command the same way (clear a camera's fall latch), and only operators may see camera pictures.
import { ui, isActive } from "./logic.js";

/** The live feed from the twin server (/events, server-sent events) with optional operator sign-in. The browser
 *  never talks to the broker: commands go to the server over HTTP (Basic auth), which checks the account and passes
 *  them on. `url` and `clientPrefix` are unused. */
export function liveConnection(url, clientPrefix, on) {
  let es = null, live = false, creds = null, failed = false, shownUser;
  const watched = new Map();                     // snapshot topic -> polling timer (camera pictures, operators only)
  const auth = () => (creds?.password ? { Authorization: `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(`${creds.user}:${creds.password}`)))}` } : {});
  const authChanged = (force = false) => { const u = creds ? creds.user : null; if (force || u !== shownUser) { shownUser = u; on.auth?.(); } };

  function open() {
    if (es) es.close();
    es = new EventSource("events");
    es.onopen = () => { live = true; on.connect?.(); };
    es.onerror = () => { if (live) { live = false; on.close?.(); } };   // EventSource reconnects by itself
    es.onmessage = e => {
      try {
        const m = JSON.parse(e.data);
        const text = typeof m.msg === "string" ? m.msg : JSON.stringify(m.msg);
        on.message?.(m.topic, text, { retain: !!m.retained, properties: m.expiry ? { messageExpiryInterval: m.expiry } : {} });
      } catch (err) { console.error("ignored a bad live message", err); }
    };
  }

  async function post(path, body) {
    try {
      const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", ...auth() }, body: JSON.stringify(body) });
      const res = await r.json().catch(() => ({}));
      if (r.status === 401) return { ok: false, reason: "not signed in" };
      return r.status === 504 ? null : { ok: !!res.ok, reason: res.why ?? res.error ?? null };
    } catch { return { ok: false, reason: "the twin server is not answering" }; }
  }

  function poll(topic) {                         // a camera's latest picture, about once a second
    fetch(`${topic}.jpg`, { headers: auth(), cache: "no-store" })
      .then(r => (r.ok ? r.arrayBuffer() : null)).then(b => { if (b && watched.has(topic)) on.message?.(topic, b, {}); }).catch(() => {});
  }

  return {
    open,
    get connected() { return live; },
    get user() { return creds ? creds.user : null; },
    get authFailed() { return failed; },
    async signIn(user, password) {
      const before = creds;
      creds = { user, password };
      const r = await fetch("whoami", { headers: auth(), cache: "no-store" }).then(x => (x.ok ? x.json() : null)).catch(() => null);
      if (r?.user !== user) { creds = before?.user ? before : null; failed = true; authChanged(true); throw new Error("refused"); }
      failed = false;
      if (!es) open();                           // the open demo signs in instead of opening
      authChanged(true);
    },
    signOut() { creds = null; failed = false; for (const t of watched.values()) clearInterval(t); watched.clear(); authChanged(true); },
    /** The simulator's commands (sim/cmd/...): "ok", "nobody" (simulator not running) or an error text. */
    async publishConfirmed(topic, text) {
      const r = await post("cmd/sim", { topic, cmd: JSON.parse(text) });
      return !r ? "nobody" : r.ok ? "ok" : r.reason ?? "refused";
    },
    watch(topic) { if (!watched.has(topic)) { watched.set(topic, setInterval(() => poll(topic), 1000)); poll(topic); } },
    unwatch(topic) { clearInterval(watched.get(topic)); watched.delete(topic); },
    /** An operator command (ack, shelve, retire; VisionGuard's clear): {ok, reason}, or null when nobody answered. */
    async command(kind, body, retried = false, service = "fusion") {
      if (!creds) return { ok: false, reason: "not signed in" };
      return post(service === "visionguard" ? "cmd/clear-latch" : `cmd/${kind}`, body);
    },
  };
}

// ---------------- DOM pieces (text only, never HTML)
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  for (const k of kids) n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return n;
}

/** Sign-in form, or "Signed in as X" with a sign-out button. */
export function operatorBox(conn, t, status) {
  if (conn.user) {
    const out = el("button", { type: "button", class: "ghost" }, t("sign_out"));
    out.addEventListener("click", () => conn.signOut());
    return el("div", { class: "operator" }, el("span", {}, t("signed_in_as", { user: conn.user })), out);
  }
  const user = el("input", { name: "username", autocomplete: "username", required: true, spellcheck: "false",
                             autocapitalize: "none", pattern: "[a-z0-9][a-z0-9-]{0,63}" });
  const pw = el("input", { name: "password", type: "password", autocomplete: "current-password", required: true });
  const msg = el("p", { class: "hint", role: "status" }, status ?? (conn.authFailed ? t("sign_in_failed") : t("sign_in_to_act")));
  const form = el("form", { class: "operator" },
    el("label", {}, t("account"), user), el("label", {}, t("password"), pw),
    el("button", { type: "submit" }, t("sign_in")), msg);
  form.addEventListener("submit", async e => {
    e.preventDefault();
    msg.textContent = t("signing_in");
    try { await conn.signIn(user.value.trim(), pw.value); }
    catch { /* the page re-renders this box with the refusal (conn.authFailed) */ }
  });
  return form;
}

let demoUser = null;                                         // the --open-demo account (fusion refuses its retire too)
const SHELF_MINUTES = [15, 30, 60, 120, 240, 480];          // ShelveCommand allows 1-480 (one shift)

/** Acknowledge / shelve / unshelve controls for one zone's alert (rendered only for a signed-in operator). */
export function alarmActions(alert, conn, t) {
  const out = el("p", { class: "hint", role: "status" });
  const run = async (button, kind, body) => {
    button.disabled = true;
    out.textContent = t("sending");
    const r = await conn.command(kind, body);
    out.textContent = !r ? t("no_reply") : r.ok ? t("done") : t("refused", { reason: r.reason });
    button.disabled = false;
  };
  const nodes = [];
  if (isActive(alert.level) && !alert.acknowledged) {
    const b = el("button", { type: "button" }, t("acknowledge"));
    b.addEventListener("click", () => run(b, "ack", { zone: alert.zone, alert_id: alert.alert_id }));
    nodes.push(b);
  }
  if ((alert.level === "advisory" || alert.level === "warning") && alert.asset && alert.hazard && !alert.escalation) {
    const minutes = el("select", { name: "minutes" }, ...SHELF_MINUTES.map(m => el("option", { value: m, selected: m === 60 }, String(m))));
    const reason = el("input", { name: "reason", required: true, maxlength: 200 });
    const b = el("button", { type: "submit" }, t("shelve"));
    const f = el("form", { class: "shelve" }, el("label", {}, t("minutes"), minutes), el("label", {}, t("reason"), reason), b);
    f.addEventListener("submit", e => {
      e.preventDefault();
      run(b, "shelve", { action: "shelve", zone: alert.zone, asset: alert.asset, hazard: alert.hazard,
                         minutes: Number(minutes.value), reason: reason.value.trim() });
    });
    nodes.push(f);
  } else if (alert.level === "critical") nodes.push(el("p", { class: "hint" }, t("never_shelve_critical")));
  else if (alert.escalation && isActive(alert.level)) nodes.push(el("p", { class: "hint" }, t("never_shelve_escalated")));
  for (const s of alert.shelved) {
    const b = el("button", { type: "button", class: "ghost" }, `${t("unshelve")}: ${s.asset}`);
    b.addEventListener("click", () => run(b, "shelve", { action: "unshelve", zone: alert.zone, asset: s.asset, hazard: s.hazard,
                                                         minutes: 1, reason: "unshelved from the twin" }));
    nodes.push(b);
  }
  // a source that has gone silent can be taken out of service (dead or removed sensor); fusion refuses it until it
  // has been silent 10 minutes, and enrolls it again the moment it reports (RetireCommand)
  for (const src of conn.user === demoUser ? [] : alert.no_data_from ?? []) {   // never for the open-demo visitor
    const reason = el("input", { name: "reason", required: true, minlength: 3, maxlength: 200 });
    const b = el("button", { type: "submit", class: "ghost" }, `${t("retire_source")}: ${src.asset} (${src.guard})`);
    const f = el("form", { class: "retire" }, el("label", {}, t("reason"), reason), b);
    f.addEventListener("submit", e => {
      e.preventDefault();
      run(b, "retire", { zone: alert.zone, guard: src.guard, asset: src.asset, reason: reason.value.trim() });
    });
    nodes.push(f);
  }
  return nodes.length ? el("div", { class: "actions" }, ...nodes, out) : null;
}

/** Sign the operator out after `minutes` without a key, pointer or touch on this page (0 = never). A wall
 *  display left signed in would let anyone walking past acknowledge or shelve. */
export function idleSignOut(conn, minutes, onSignedOut) {
  if (!(minutes > 0)) return;
  // wall clock, not performance.now(): a laptop that slept through the shift must count that time as idle
  let last = Date.now();
  for (const ev of ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"])
    addEventListener(ev, () => { last = Date.now(); }, { passive: true, capture: true });
  setInterval(() => {
    if (conn.user && Date.now() - last > minutes * 60_000) { conn.signOut(); onSignedOut?.(); }
  }, 10_000);
}

/** Hackathon demo only (python -m twin --open-demo ACCOUNT): every visitor acts as that operator, with no sign-in
 *  shown; re-signs in if the broker drops the session. Returns false (normal sign-in) when the server didn't opt in. */
export function openDemo(conn, cfg) {
  const d = cfg?.demo_operator;
  if (!d?.user) return false;
  demoUser = d.user;
  const go = () => conn.signIn(d.user, d.password).catch(() => {});
  go();
  setInterval(() => { if (conn.connected && !conn.user) go(); }, 5000);
  return true;
}

/** A translator bound to the page's current table and language. */
export const translator = (getTb, getLang) => (key, vars) => ui(getTb(), key, getLang(), vars);
