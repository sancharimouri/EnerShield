<div align="center">

# HackOdisha 6.0 · Tracks we entered

**EnerShield AI** by **Team Rookiez** · 12–13 December 2026

[Live site](https://enershield-ai.vercel.app) · [Demo video](https://youtu.be/jijRLBjkePk) · [README](README.md)

</div>

## At a glance

| Track | What EnerShield does with it | Status | Result so far |
|---|---|---|---|
| 🏭 **Main track** | Industrial safety for small factories: five AI Guards, fusion, sensor trust, a live 2D and 3D digital twin | ✅ Submitted | Judging pending |
| 🛡️ **ArgosX** · Most Secured Build | Public site hardened, then scanned by ArgosX (Pro scan, human-reviewed) | ✅ Scanned | **VibeScore 92 / 100** · Security **100** · all critical issues resolved |
| 🤖 **Cyberwave** | Every machine and camera mirrored as a Cyberwave digital twin; zone alerts raised on them live | ✅ Running on the live demo | Judging pending |
| ✂️ **Prune** | Every incident-report AI call goes through Prune, with a signed receipt kept in the report | ✅ Live report produced | Judging pending |
| 🪶 **Featherless** | Hindi version of every report, written by an open model served by Featherless | ✅ Live report produced | Judging pending |
| 🗂️ **Livefolio** | EnerShield as the featured project on a team member's portfolio | ✅ Published | Judging pending |

---

## 🛡️ ArgosX · Most Secured Build

<table>
  <tr>
    <td width="42%"><img src="docs/tracks/argosx-vibescore-92.png" alt="ArgosX VibeScore card: EnerShield AI 92, UX 88, A11y 67, Security 100, Functional 94, Performance 100, all critical issues resolved" width="100%"></td>
    <td valign="top">

**Result: VibeScore 92 / 100**, all critical issues resolved.

| Area | Score |
|---|---|
| Security | **100** |
| Performance | **100** |
| Functional | 94 |
| UX | 88 |
| Accessibility | 67 |

Pro AI scan of https://enershield-ai.vercel.app on 13 Dec 2026, entered on the
[HackOdisha 6.0 leaderboard](https://getargosx.com/events/hackodisha-6).
Verify the card: [getargosx.com/s/c557dd1c44ba5eb9](https://getargosx.com/s/c557dd1c44ba5eb9) (valid 30 days) ·
[PDF](docs/tracks/argosx-vibescore-92.pdf).

</td>
  </tr>
</table>

**What earned the security score**

- **Content Security Policy** on every page: only the site's own scripts run, and the two inline scripts are allowed
  by hash, not by `unsafe-inline`. Plus `nosniff`, `X-Frame-Options`, a strict referrer policy, a permissions
  policy and cross-origin opener isolation.
- **No secrets in the browser or in git.** API keys stay in a git-ignored `.env` on the server.
- **The broker is never exposed.** The MQTT broker listens on the server only; browsers get a one-way live feed
  (server-sent events) over HTTPS.
- **The open demo can't do damage.** Every visitor is a demo operator who may acknowledge alarms and play simulated
  faults, but the server refuses saving plant layouts and taking sensors out of service for that account.

**What we'd improve next:** accessibility (67) is the weakest area: the 3D views and charts need text alternatives
and keyboard paths.

---

## 🤖 Cyberwave · digital twins

The plant's machines and cameras are mirrored as **Cyberwave digital twins** in the environment
*"EnerShield: Demo MSME plant"* (9 twins). Every zone alert raised on the live site (Advisory, Warning, Critical, and No data) is
sent to the twin of the machine that caused it, and resolved when the zone clears.

- Code: [`enershield/cyberwave_bridge.py`](enershield/cyberwave_bridge.py), tests in
  [`tests/test_cyberwave_bridge.py`](tests/test_cyberwave_bridge.py)
- How it runs: the bridge subscribes to the fusion engine's `alert/#` topic and calls the Cyberwave SDK. It mirrors
  alerts only while it runs; during judging it ran from a team laptop linked to the live server.

---

## ✂️ Prune · the AI gateway for incident reports

When an alert is raised, EnerShield drafts an incident report for the safety officer (in the spirit of the Factories
Act's Form 18). **Every AI call for that draft goes through Prune**, and Prune's **signed receipt** is stored in the
report, so anyone can check which model answered and what it cost.

- Code: [`enershield/report.py`](enershield/report.py), tests in [`tests/test_report.py`](tests/test_report.py)
- **A real report** from a live critical alert (flammable gas in the solvent store):
  [`docs/tracks/sample-incident-report.md`](docs/tracks/sample-incident-report.md)

| Receipt field | Value |
|---|---|
| Request | `a2d1dd47-36c1-4149-ac6b-feec24787536` |
| Signed at | 2026-12-13 06:49:27 UTC |
| Model that answered | gemini-3.5-flash-lite (we ask for Gemini 2.5 Flash; Prune routes the call) |
| Cost | **$0.000121** |
| Verify | [withprune.com/verify](https://www.withprune.com/verify) |

**Safety by design:** the model only ever sees facts EnerShield has already decided (readings past the alarm line,
sensors reading normal). It never sees workers' names or free text, and the draft is clearly marked for the safety
officer to check and sign.

---

## 🪶 Featherless · reports in Hindi

Most supervisors in the MSMEs we design for read Hindi first. The same report is written a second time in Hindi by
**google/gemma-4-31B-it**, an open model served by **Featherless**. It keeps the technical terms (sensor names, gas
names) in English where a supervisor would expect them.

- Code: [`enershield/report.py`](enershield/report.py)
- The Hindi section of the same real report: [`docs/tracks/sample-incident-report.md`](docs/tracks/sample-incident-report.md)

---

## 🗂️ Livefolio

EnerShield AI is the featured project, with the live site, code, video and tech stack, on
**[sancharimouri.livefolio.me](https://sancharimouri.livefolio.me)**.

---

<div align="center">
<sub>Results are added here as they are announced.</sub>
</div>
