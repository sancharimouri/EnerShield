# HackOdisha 6.0: tracks we entered

EnerShield AI by Team Rookiez, 12–13 December 2026. What we built for each track, the proof, and the result.

| Track | What we built with it | Proof | Status | Result |
|---|---|---|---|---|
| **Main track** | The full system: five Guards, fusion, sensor trust, 2D SOC and 3D twin, layout editor, commissioning walk | [Live site](https://enershield-ai.vercel.app) · [video](https://youtu.be/jijRLBjkePk) · this repo | ✅ submitted | pending |
| **Cyberwave** | Every machine and camera in the plant is a Cyberwave digital twin; every zone alert from the live site is raised on its machine's twin | [`enershield/cyberwave_bridge.py`](enershield/cyberwave_bridge.py) · live environment "EnerShield: Demo MSME plant" (9 twins) | ✅ done | pending |
| **Prune** | All incident-report AI calls go through Prune; each draft keeps Prune's signed receipt (model that answered, cost, cache hit) | [`enershield/report.py`](enershield/report.py) · receipt `a2d1dd47-36c1-4149-ac6b-feec24787536` (verifiable at withprune.com/verify) | ✅ done | pending |
| **Featherless** | The Hindi version of every report draft, written by an open model (google/gemma-4-31B-it) served by Featherless | [`enershield/report.py`](enershield/report.py) | ✅ done | pending |
| **ArgosX: Most Secured Build** | Security headers (CSP with hashed inline scripts and more), no keys in the browser or in git, open-demo visitors refused server-side for saves and sensor retirement | CSP with hashed inline scripts, nosniff, frame and referrer policies, live on the site · Pro scan of https://enershield-ai.vercel.app entered on the [event leaderboard](https://getargosx.com/events/hackodisha-6) | ✅ scanned (13 Dec) | report in ArgosX review |
| **Livefolio** | EnerShield AI added as a featured project (live site, code, video, tech stack) | Livefolio portfolio | ✅ project added | pending |

## Notes

- The Cyberwave bridge mirrors alerts only while it runs; during judging it ran from a team laptop linked to the live
  server.
- Prune routes each request itself: we ask for Gemini 2.5 Flash, and the receipt records the model that actually
  answered.
- The report drafts are for the plant's safety officer to check and sign; the model is given only decided facts
  (readings past the alarm line, sensors reading normal), never free text from workers.

This file is updated as results are announced.
