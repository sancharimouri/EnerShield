# Incident report draft: solvent-store, critical

_Automatic draft from EnerShield. The safety officer checks, corrects and signs it._

## Facts recorded by EnerShield

| | |
|---|---|
| alert_id | solvent-store-1797143438-22 |
| zone | solvent-store |
| level | critical |
| risk_1_to_25 | 20 |
| hazard | flammable_gas |
| machine | air-node-1 |
| raised_at | 13 Dec 2026 12:12:09 IST |
| summary | CRITICAL: flammable gas on air-node-1 (score 0.87, confidence 0.9, risk 20/25) Repeating alarm: latched until it stays clear for an hour. |
| escalation_rule | None |

| Guard | Machine | Sensor | Hazard | Score |
|---|---|---|---|---|
| airguard | air-node-1 | flammable-1 | flammable_gas | 0.87 |
| airguard | air-node-1 | temp-1 | heat_stress | 0.33 |
| airguard | air-node-1 | pm25-1 | smoke | 0.06 |
| airguard | air-node-1 | co-1 | toxic_gas | 0.02 |
| airguard | air-node-1 | oxygen-1 | oxygen_deficiency | 0.01 |
| airguard | air-node-1 | h2s-1 | toxic_gas | 0.01 |

## Account (English)

AUTOMATIC DRAFT - INCIDENT REPORT (FORM 18 SPIRIT)

What happened
A critical alert for flammable gas was raised by machine air-node-1. The risk level is 20 on the zone 5x5 risk matrix. 

Where and when
The incident occurred in the solvent-store on 13 Dec 2026 at 12:12:09 IST.

What the sensors showed
Sensor flammable-1 on asset air-node-1 read past the alarm line for flammable gas. Other sensors in the area—temp-1, pm25-1, co-1, oxygen-1, and h2s-1—all read normal.

Immediate checks to make
1. Inspect air-node-1 and sensor flammable-1 immediately.
2. Check the solvent-store for any leaks or sources of flammable gas.
3. Verify that temperature, carbon monoxide, oxygen, hydrogen sulfide, and particulate matter levels remain stable. 
4. Ensure the area is safe before permitting any further work.

## विवरण (हिंदी)

ऑटोमैटिक ड्राफ्ट - इंसिडेंट रिपोर्ट (FORM 18 SPIRIT)

क्या हुआ
मशीन air-node-1 ने ज्वलनशील गैस (flammable gas) का गंभीर अलर्ट दिया है। zone 5x5 रिस्क मैट्रिक्स पर इसका रिस्क लेवल 20 है।

कहाँ और कब
यह घटना 13 Dec 2026 को 12:12:09 IST पर solvent-store में हुई।

सेंसर ने क्या दिखाया
asset air-node-1 के सेंसर flammable-1 की रीडिंग अलार्म लाइन से ऊपर चली गई है। इलाके के अन्य सेंसर—temp-1, pm25-1, co-1, oxygen-1, और h2s-1—की रीडिंग नॉर्मल है।

तुरंत जाँचने वाले काम
1. air-node-1 और सेंसर flammable-1 की तुरंत जाँच करें।
2. solvent-store में किसी भी तरह के लीकेज या ज्वलनशील गैस के स्रोत की जाँच करें।
3. कन्फर्म करें कि temperature, carbon monoxide, oxygen, hydrogen sulfide और particulate matter का लेवल स्थिर (stable) है।
4. आगे का काम शुरू करने से पहले सुनिश्चित करें कि इलाका पूरी तरह सुरक्षित है।

## Prune receipt for the English draft

Verify at https://www.withprune.com/verify

```json
{
  "receipt_request_id": "a2d1dd47-36c1-4149-ac6b-feec24787536",
  "receipt_signed_at": "2026-12-13T06:49:27.418546+00:00",
  "receipt_signing_key_id": "d4c5e8e9",
  "receipt_signature": "POPXY7SIILQSuPQt6rAq/VLSxTFWEDrXXUFPsWQ6LRKoGe7o5RIacPABN7BxhoQonTOhBbgWpIxaOIfUeaoIDw==",
  "receipt_request_sha256": "b0fd142615041b9cec743e7be5958c67c2cd33709207b0d9bf2a693063df9909",
  "receipt_response_sha256": "366cbc4b70c0785978e179aecfdcff87e277fdeb8df8bd8290552da7aecc23c7",
  "receipt_model": "gemini-3.5-flash-lite",
  "cache_hit": false,
  "cost_with_prune_usd": 0.000121
}
```
