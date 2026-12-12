"""A draft incident report for each raised alert, in English and Hindi, for the safety officer to check and sign.

    python -m enershield.report [logs/incidents.jsonl]     -> reports/<alert_id>.md

The facts (what fusion saw) are written by this file and never by a model. The English account is written by a
model through Prune (cost, cache and a signed receipt for every call, kept in the report); the Hindi version by an
open model on Featherless. Without the keys, or without a network, the report still has its facts.
"""
import json
import os
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

IST = timezone(timedelta(hours=5, minutes=30))
PRUNE = ("https://api.withprune.com/v1/chat/completions", "PRUNE_API_KEY", "gemini-2.5-flash")
FEATHERLESS = ("https://api.featherless.ai/v1/chat/completions", "FEATHERLESS_API_KEY", "google/gemma-4-31B-it")
RECEIPT = ["receipt_request_id", "receipt_signed_at", "receipt_signing_key_id", "receipt_signature",
           "receipt_request_sha256", "receipt_response_sha256", "receipt_model", "cache_hit", "cost_with_prune_usd"]

ENGLISH = """You write the first draft of an incident report for the safety officer of a small Indian factory,
in the spirit of Form 18 (Factories Act 1948, notice of a dangerous occurrence). Use only the facts below; do not
invent injuries, people, names, causes or numbers. Plain English, short sentences, under 250 words, four parts:
What happened; Where and when; What the sensors showed; Immediate checks to make. Mark it as an automatic draft.
Write only the report text.

Facts (JSON): """
HINDI = """Translate this factory incident report into simple Hindi (Devanagari) that a shop-floor supervisor reads
easily. Keep machine names, sensor ids and numbers exactly as they are. Reply with the translation only.

"""


def ask(service, prompt, max_tokens=1500):
    """(text, receipt) from an OpenAI-style chat endpoint; Prune answers Gemini models in Gemini's own shape."""
    url, key, model = service
    body = json.dumps({"model": model, "max_tokens": max_tokens, "messages": [{"role": "user", "content": prompt}]})
    req = urllib.request.Request(url, body.encode(), {"Authorization": f"Bearer {os.environ[key]}",
                                                       "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        d = json.load(r)
    if "choices" in d:
        text = d["choices"][0]["message"]["content"]
    else:
        text = "".join(p.get("text", "") for p in d["candidates"][0]["content"]["parts"])
    meta = d.get("prune_metadata") or {}
    return text.strip(), {k: meta[k] for k in RECEIPT if k in meta}


def facts(alert: dict) -> dict:
    when = datetime.fromtimestamp(alert["ts"], IST).strftime("%d %b %Y %H:%M:%S IST")
    return {"alert_id": alert["alert_id"], "zone": alert["zone"], "level": alert["level"], "risk_1_to_25": alert["risk"],
            "hazard": alert["hazard"], "machine": alert["asset"], "raised_at": when, "summary": alert["message"],
            "evidence": [{k: c[k] for k in ("guard", "asset", "sensor", "hazard", "score") if k in c} for c in alert["causes"]],
            "escalation_rule": (alert.get("escalation") or {}).get("rule")}


def write(alert: dict, out=Path("reports")) -> Path:
    f = facts(alert)
    english = hindi = receipt = None
    try:
        alarm = [e for e in f["evidence"] if e["score"] >= 0.5]             # the model sees only what is decided
        told = {k: v for k, v in f.items() if k not in ("alert_id", "evidence", "summary")} | {
            "risk_1_to_25": f"{f['risk_1_to_25']} (zone 5x5 risk matrix)",
            "readings_past_the_alarm_line": [{k: e[k] for k in ("asset", "sensor", "hazard")} for e in alarm],
            "other_sensors_reading_normal": [e["sensor"] for e in f["evidence"] if e["score"] < 0.5]}
        english, receipt = ask(PRUNE, ENGLISH + json.dumps(told))
        hindi, _ = ask(FEATHERLESS, HINDI + english)
    except (KeyError, OSError, ValueError) as e:    # no key, no network, or a refused call: keep the facts
        print(f"{f['alert_id']}: model draft skipped ({type(e).__name__})", file=sys.stderr)
    lines = [f"# Incident report draft: {f['zone']}, {f['level']}", "",
             "_Automatic draft from EnerShield. The safety officer checks, corrects and signs it._", "",
             "## Facts recorded by EnerShield", "", "| | |", "|---|---|"]
    lines += [f"| {k} | {v} |" for k, v in f.items() if k != "evidence"]
    lines += ["", "| Guard | Machine | Sensor | Hazard | Score |", "|---|---|---|---|---|"]
    lines += [f"| {e['guard']} | {e['asset']} | {e['sensor']} | {e['hazard']} | {e['score']:.2f} |" for e in f["evidence"]]
    if english:
        lines += ["", "## Account (English)", "", english]
    if hindi:
        lines += ["", "## विवरण (हिंदी)", "", hindi]
    if receipt:
        lines += ["", "## Prune receipt for the English draft", "", "Verify at https://www.withprune.com/verify", "",
                  "```json", json.dumps(receipt, indent=2), "```"]
    out.mkdir(exist_ok=True)
    path = out / f"{f['alert_id']}.md"
    path.write_text("\n".join(lines) + "\n")
    return path


def main(log=Path("logs/incidents.jsonl"), out=Path("reports")):
    for line in Path(log).read_text().splitlines():
        alert = json.loads(line)
        if alert["state"] == "raised" and not (out / f"{alert['alert_id']}.md").exists():
            print(write(alert, out))


if __name__ == "__main__":
    main(*sys.argv[1:2])
