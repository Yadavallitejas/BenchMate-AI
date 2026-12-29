# BenchMate AI

**Build it. Break it. Understand it.**

BenchMate AI is a multilingual, ESP32-connected practical electronics laboratory tutor built for the **Sarvam Year-End Hackathon (25–30 December 2026)**.

- **Hackathon track:** Learn a New Skill
- **Participation:** Solo
- **Live deployment:** [benchmate-ai.vercel.app](https://benchmate-ai.vercel.app) (Vercel Free) · Backend: `https://benchmate-api.onrender.com` (Render Free, `/api/v1/health`)
- **Languages (11 supported):** English (`en-IN`), Hindi (`hi-IN`), Bengali (`bn-IN`), Gujarati (`gu-IN`), Kannada (`kn-IN`), Malayalam (`ml-IN`), Marathi (`mr-IN`), Odia (`od-IN`), Punjabi (`pa-IN`), Tamil (`ta-IN`), and Telugu (`te-IN`), including code-mix voice input
- **Sarvam products integrated (backend-only):**
  - **Saaras v4** (`saaras:v4`) — speech-to-text (`POST https://api.sarvam.ai/speech-to-text`)
  - **Sarvam 105B** (`sarvam-105b`) — reasoning/tutoring (`POST https://api.sarvam.ai/v2/chat/completions`, V2)
  - **Bulbul v4 Flash** (`bulbul:v4-flash`) — text-to-speech (`POST https://api.sarvam.ai/text-to-speech`)

---

## Problem, Solution & Innovation

- **Problem:** Beginners can watch electronics tutorials but get stuck when a real breadboard circuit fails. Generic chatbots guess causes without live electrical evidence and cannot verify whether a fix worked.
- **Solution:** BenchMate reads measured shunt voltage from an ESP32 (or a clearly labelled deterministic virtual simulator), computes current deterministically (`I_mA = sense_mV / 100`), explains evidence and uncertainty via Sarvam 105B in any of 11 supported languages, proposes safe allow-listed checks requiring explicit learner confirmation, and verifies recovery with fresh readings.
- **Innovation:** Closed-loop practical learning — **measure → diagnose deterministically → explain cautiously → learner-approved action → verify recovery** — with strict separation between `PHYSICAL DEVICE` and `SIMULATION` data sources.

---

## Safety & Architecture Guarantees

- Backend owns `SARVAM_API_KEY` (never placed in `VITE_*` variables, frontend bundles, localStorage, or Git).
- Raw voice recordings are processed strictly in memory and never persisted to disk or SQLite.
- Deterministic Python rules ([diagnostics.py](services/api/app/diagnostics.py)) — never the LLM — compute current and decide pass/warning/critical/unknown states.
- Near-zero current reports only that the monitored path is not conducting as expected; it never overclaims reversed LED vs disconnected jumper from current alone.
- Mandatory **470 Ω** series current-limiting resistor and **3.3 V** logic only. Firmware boots LED OFF, enforces a 10 s auto-off timer, and accepts only `ping` and `set_led`.
- Simulator sessions emit `source="simulation"` with `device_id="sim-benchmate-virtual-01"`, lock out physical device IDs/USB ports, and display a persistent `SIMULATION MODE` banner on every screen and report.

---

## Supported Languages (11 Official Sarvam Languages)

All 11 BCP-47 language codes are accepted across sessions, `saaras:v4` voice transcription, `sarvam-105b` tutoring, and `bulbul:v4-flash` speech synthesis. Legacy 2-locale SQLite databases auto-migrate on startup without losing existing sessions.

| Language | Native | `language_code` | Default `bulbul:v4-flash` Speaker | Env Override | Live TTS Status |
|---|---|---|---|---|---|
| English (India) | English | `en-IN` | `aparna_en_edtech` | `SARVAM_TTS_SPEAKER_EN` | Live-verified |
| Hindi | हिन्दी | `hi-IN` | `aditya_hi_conversational` | `SARVAM_TTS_SPEAKER_HI` | Official catalogue (mock-tested) |
| Bengali | বাংলা | `bn-IN` | `arnab_bn_conversation` | `SARVAM_TTS_SPEAKER_BN` | Official catalogue (mock-tested) |
| Gujarati | ગુજરાતી | `gu-IN` | `bhavik_gu_conversation` | `SARVAM_TTS_SPEAKER_GU` | Official catalogue (mock-tested) |
| Kannada | ಕನ್ನಡ | `kn-IN` | `chaitra_kn_conversation` | `SARVAM_TTS_SPEAKER_KN` | Official catalogue (mock-tested) |
| Malayalam | മലയാളം | `ml-IN` | `anagha_ml_companion` | `SARVAM_TTS_SPEAKER_ML` | Official catalogue (mock-tested) |
| Marathi | मराठी | `mr-IN` | `ishita_mr_conversational` | `SARVAM_TTS_SPEAKER_MR` | Official catalogue (mock-tested) |
| Odia | ଓଡ଼ିଆ | `od-IN` | `jyotirmayee_or_edtech` *(catalogue tag `or`)* | `SARVAM_TTS_SPEAKER_OD` | Official catalogue (mock-tested) |
| Punjabi | ਪੰਜਾਬੀ | `pa-IN` | `anand_pa_conversation` | `SARVAM_TTS_SPEAKER_PA` | Official catalogue (mock-tested) |
| Tamil | தமிழ் | `ta-IN` | `arun_ta_customer` | `SARVAM_TTS_SPEAKER_TA` | Official catalogue (mock-tested) |
| Telugu | తెలుగు | `te-IN` | `kavitha_te_conversation` | `SARVAM_TTS_SPEAKER_TE` | Live-verified |

Speaker IDs are sourced verbatim from `https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/voices` and built into `services/api/app/config.py` as defaults when the corresponding `SARVAM_TTS_SPEAKER_*` variable is unset. Placeholder values (e.g. `replace_with_...`) are explicitly rejected.

---

## Clean-Clone Setup (Windows PowerShell)

### Prerequisites

- **Python 3.12** (verified locally: `3.12.10`)
- **Node.js & npm** (verified locally: Node `26.13.0`, npm `11.20.0`)
- **Google Chrome or Microsoft Edge desktop** (required for Web Serial USB connection)
- Optional for hardware: **Arduino IDE** + Espressif ESP32 board package + **ArduinoJson 6.x**

### 1. Configure environment (backend-only secret)

```powershell
Copy-Item .env.example .env
```

Edit `.env` locally (never commit it) and set:
- `SARVAM_API_KEY` — your Sarvam subscription key
- Optional: any `SARVAM_TTS_SPEAKER_*` override from the 11-language table above (verified official defaults are built in when omitted)

### 2. Install & start Backend (`services/api`)

```powershell
cd services/api
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

### 3. Install & start Frontend (`apps/web`)

In a second PowerShell window:

```powershell
cd apps/web
npm install
npm run dev
```

Open **`http://localhost:5173`** in Chrome or Edge.

### 4. Run Automated Tests & Production Build

```powershell
# Backend (50 tests; Sarvam calls mocked — zero credits spent)
cd services/api
.\.venv\Scripts\python.exe -m pytest -v

# Frontend (parser, breadboard solver, React UI states, typecheck, Vite build)
cd ..\..\apps\web
npm run test:parser
npm run test:breadboard
npm run test:ui
npm run typecheck
npm run build
```

---

## Try It Without Hardware (Virtual Simulator)

1. Open **`http://localhost:5173`** → **Home** → **Open Virtual Simulator**.
2. In **Lab Workbench**, the amber **SIMULATION MODE** banner stays visible across every tab.
3. Click **`Measure Circuit (20 Samples)`** on the 3D interactive breadboard → verify LED glows and chart plots ~`2.30 mA`.
4. Click **`Calibrate Healthy Baseline`** → green healthy band (`1.50–3.10 mA`) appears on chart (`LED_PATH_OK`).
5. Click **`Unplug 1 Wire`** (or click any wire + **`Delete Wire`**, or click **`Flip LED (+/−)`**) → click **`Test Fault Reading (20 Samples)`** → LED turns off, chart drops to ~`0.02 mA`, rule warns `LED_NO_CURRENT` with cautious uncertainty wording.
6. Reconnect the wire (or click **`Reset Wiring`**) → click **`Measure Circuit (20 Samples)`** → chart returns to healthy band (`LED_PATH_OK`).
7. Ask **BenchMate AI Tutor** in any of the 11 supported languages by text or voice (≤25 s) → click **`Listen (Bulbul Voice)`**.
8. Open **Challenge** → **`Verify Repair`** (`PASS — Current Recovery Verified`) and **Report** (`SIMULATION`, `VERIFIED RECOVERY`, `Export JSON`, `Print Report`).
9. Click **`End Session`** before switching to a real ESP32.

---

## Physical ESP32-WROOM-32 Bring-Up (Flash, Connect & Calibrate)

> Default pin map in [firmware/esp32/board_pins.h](firmware/esp32/board_pins.h) assumes classic **ESP32-WROOM-32 DevKit V1** only. Confirm silkscreen labels (`18`/`D18`, `34`/`D34`, `27`/`D27`, `35`/`D35`, `3V3`, `GND`) before wiring.

1. **Wire with USB unplugged:** `GPIO18 → 470 Ω resistor (mandatory) → LED anode (long leg) → LED cathode (short leg) → sense node → 100 Ω shunt → GND`; connect `sense node → GPIO34`. Never apply 5 V to any ESP32 pin.
2. **Flash firmware:** Install **ArduinoJson 6.x**, open `firmware/esp32/benchmate_esp32.ino` alongside `board_pins.h`, select your ESP32 board and COM port, flash, confirm `boot` ACK and advancing JSONL telemetry at `115200` baud, then **close Serial Monitor**.
3. **Connect & calibrate:** On **Home** click **Start Physical Lab** → **Connect Device** → **Connect ESP32 (115200)**. Follow the 5-step guided bar: propose & confirm `SET_LED_ON`, collect ≥20 stable ON samples, save baseline, turn output OFF, open one jumper, re-test (`LED_NO_CURRENT`), restore jumper, verify recovery (`LED_PATH_OK`).

### Physical Hardware Acceptance Status

- **H-01** Connect board, allow serial, device ID & FW visible — **NOT RUN**
- **H-02** LED output OFF reads near zero — **NOT RUN**
- **H-03** Healthy LED ON reads stable current within calibrated band — **NOT RUN**
- **H-04** Controlled open path (output OFF while unplugging) reads `LED_NO_CURRENT` — **NOT RUN**
- **H-05** Restored jumper returns to calibrated healthy band (`LED_PATH_OK`) — **NOT RUN**
- **H-06** Unplug USB marks telemetry stale within 2 s — **NOT RUN**
- **H-07** Push button changes live telemetry state — **NOT RUN**
- **H-08** Potentiometer changes `pot_raw` ADC reading — **NOT RUN**
- **H-09** Over-limit condition turns output OFF and locks retest until inspected — **NOT RUN**

---

## 90-Second Demo Script

- **0–10 s:** Show the problem (students stuck with a non-glowing LED circuit) and BenchMate's promise: diagnose from measurements, never guesses.
- **10–25 s:** Ask a question in Telugu, English, or another supported Indian language (`Saaras v4` transcript preview) and show `Sarvam 105B` grounded answer + `Bulbul v4 Flash` audio playback.
- **25–45 s:** Show the `PHYSICAL DEVICE` (or clearly stated `SIMULATION`) badge, measured shunt voltage/current chart, calibrated band, and deterministic rule (`LED_NO_CURRENT` with cautious uncertainty wording).
- **45–65 s:** With LED output OFF, restore the open jumper/wire and confirm the next test.
- **65–80 s:** Show fresh readings returning to the healthy band (`LED_PATH_OK`), `Challenge → Verify Repair`, and the before/after `Report`.
- **80–90 s:** Highlight the three Sarvam integrations and **Learn a New Skill** track fit.

---

## Hackathon & GitHub Submission Checklist

- [x] Track: **Learn a New Skill**
- [x] Backend-only `SARVAM_API_KEY`; `.env` gitignored and absent from Git history and frontend bundle
- [x] Three live-verified Sarvam products (`saaras:v4`, `sarvam-105b` V2, `bulbul:v4-flash`) across 11 official languages (`en-IN` and `te-IN` live-verified; other 9 catalogue-verified and mock-tested)
- [x] Automated tests passing (50 backend + 23 frontend) and production build verified
- [x] Deployed live on free HTTPS (`https://benchmate-ai.vercel.app` + `https://benchmate-api.onrender.com`)
- [x] Clear separation between `PHYSICAL DEVICE` and `SIMULATION` modes
- [ ] Physical ESP32-WROOM-32 hardware acceptance tests (H-01 to H-09) recorded
- [ ] Choose and add a `LICENSE` file before final public submission
- [ ] Record 90-second demo video and submit via official Discord instructions before deadline
