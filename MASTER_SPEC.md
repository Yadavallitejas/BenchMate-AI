---
title: "BenchMate AI — Master Development Specification"
subtitle: "Real-hardware-first multilingual engineering laboratory"
author: "Project handoff"
date: "24 December 2026"
---

**Tagline:** Build it. Break it. Understand it.

**Hackathon track:** Learn a New Skill  
**Participation:** Solo  
**Build mode:** Physical ESP32 laboratory + clearly labelled virtual simulator  
**Primary languages for the demo:** Telugu and English  
**Document version:** 1.0 · 24 December 2026

## Document map

- Product brief, hackathon track fit and complete PRD.
- MVP scope, user journey and physical-versus-simulation behavior.
- System architecture, telemetry flow and component boundaries.
- ESP32 wiring, firmware protocol, calibration and safety.
- Diagnostic rules, AI guardrails and Sarvam API integration.
- Backend endpoints, database schema and UI/UX screen specifications.
- Testing, five-day execution, Antigravity/Codex instructions and submission copy.

> **Decision:** Build one excellent, verifiable electronics troubleshooting experiment—not a broad electronics platform. BenchMate must read real measurements from an ESP32, combine them with the learner's spoken question, run deterministic engineering checks, and use Sarvam to explain the evidence and teach the next step.

## 0. Important hackathon constraint

**Track-selection constraint:** the official hackathon FAQ states that there is **no open-ended track**. BenchMate must be submitted under **Learn a New Skill**, whose brief is to build a tutor or practice application for learning something new. Do not select an invented “Other” track.

Official event details checked on 24 December 2026:

- Online, solo or teams of up to four.
- Build window: 12:00 AM IST, 25 December 2026 to 12:00 AM IST, 30 December 2026. 29 December is the final full build day.
- The FAQ states 1,000 Sarvam credits for the hackathon.
- At least one Sarvam AI product must be used.
- One main track is selected in the final submission.
- Leaderboard contributes 10% of the final score; judges' review contributes the other 90%.
- Final submission instructions are to be announced in the hackathon Discord. The website's progress-update form is **not** the final submission form.

Reference links and API documentation are listed in Section 16.

## 1. Product brief

### 1.1 One-sentence definition

BenchMate AI is a multilingual, AI-guided practical engineering tutor that connects to a real ESP32 experiment, observes measured electrical signals, guides a learner through troubleshooting, and verifies whether the experiment works after the learner makes a change.

### 1.2 Problem

Students can often describe electronic components after watching a video, but struggle when a physical circuit does not behave as expected. A generic chatbot can list possible causes, but it usually does not have live evidence from the learner's board and cannot verify whether a repair worked.

### 1.3 Product promise

**BenchMate does not diagnose from a guess. It diagnoses from measurements, asks the learner to run a test, explains the evidence, and verifies the result.**

### 1.4 Primary learner

A beginner-to-intermediate engineering student who has an ESP32, breadboard and basic components, but may not have access to a lab instructor at the moment they get stuck.

### 1.5 Core user journey

1. Learner opens the LED troubleshooting experiment.
2. Learner connects an ESP32 over USB and grants browser serial permission.
3. The application verifies the device identity and receives JSON telemetry.
4. Learner turns on the LED test or intentionally creates a safe open-circuit fault.
5. Learner describes the issue by voice or text, in Telugu or English.
6. Saaras transcribes the voice; the backend passes the transcript, current experiment state and validated measurements to Sarvam 105B.
7. The deterministic diagnostic engine classifies the evidence. Sarvam explains the result and asks one useful next question or proposes a safe test.
8. The learner confirms and performs the test. The app reads fresh telemetry.
9. BenchMate compares before/after values and generates a short evidence-backed lab report.

### 1.6 Why it is differentiated

| Typical AI tutor | BenchMate AI |
|---|---|
| Explains from text alone | Uses live ESP32 telemetry plus learner input |
| Lists possible faults | Runs deterministic checks against expected ranges |
| Gives an answer | Requests a learner action and measures again |
| Treats chat history as progress | Records verified experiment outcomes and demonstrated skills |
| Screen-only experience | Physical board plus virtual fallback |

## 2. Product requirements document (PRD)

### 2.1 Goals

**Must achieve by submission:**

- A browser app connects to a real ESP32 and receives live telemetry.
- One practical LED experiment measures current indirectly through a known low-side shunt resistor.
- The learner can ask a question by voice or text.
- Saaras v4, Sarvam 105B and Bulbul v4 Flash are genuinely called by server-side code.
- A rule-based diagnostic engine reports evidence and uncertainty; the LLM cannot invent sensor values or directly control GPIO.
- The learner can run a controlled test, repair an open circuit, and see the measured current return to the calibrated healthy range.
- A virtual simulator provides the same telemetry contract, but always displays a visible SIMULATION label.
- A final report records test evidence, diagnosis and outcome.

**Should achieve if time permits:**

- A second input experiment using a potentiometer and push button.
- A small set of fault challenges with reproducible expected outcomes.
- Telugu and English language selection and spoken responses.
- A polished demo mode that can be reset to a known state.

**Could add after the core works:**

- INA219 voltage/current module support.
- Circuit photo upload and a separately verified vision model.
- More component families (LDR, temperature sensor, I2C devices).
- Learning analytics across multiple sessions.

### 2.2 Non-goals for the five-day MVP

- No mains-voltage experiments, power electronics, battery charging, motors or high-current loads.
- No general-purpose auto-generated firmware flashing or arbitrary GPIO control by the LLM.
- No claim that a photo alone can reliably identify every wiring fault.
- No full circuit simulator or SPICE engine.
- No user accounts, payments, social feed or elaborate admin dashboard.
- No voice-agent phone calls or always-on audio streaming.

### 2.3 Functional requirements

| ID | Requirement | Priority | Acceptance evidence |
|---|---|---|---|
| FR-01 | Create a lab session for the LED experiment | P0 | Session appears in UI and database |
| FR-02 | Connect ESP32 through browser serial at 115200 baud | P0 | Device handshake succeeds; device ID and firmware version visible |
| FR-03 | Parse newline-delimited JSON telemetry | P0 | Invalid lines are rejected; valid lines update live values |
| FR-04 | Display physical/simulation source explicitly | P0 | Persistent mode badge; source stored on every sample |
| FR-05 | Record 16–30 second voice question and transcribe with Saaras v4 | P0 | Transcript appears in chat; request ID logged |
| FR-06 | Send transcript plus bounded experiment context to Sarvam 105B | P0 | Context-aware tutoring response returned |
| FR-07 | Use Bulbul v4 Flash to speak the response | P0 | Audio plays; selected speaker is valid for language/model |
| FR-08 | Run deterministic LED-current diagnosis | P0 | Rule code, measurement and expected band shown |
| FR-09 | Require learner confirmation before a hardware test command | P0 | No GPIO action occurs before button confirmation |
| FR-10 | Verify recovery using fresh telemetry | P0 | Before/after values and pass/fail shown |
| FR-11 | Generate an evidence-backed experiment report | P0 | Report contains data source, measurement, rule and result |
| FR-12 | Offer the virtual adapter | P1 | Simulator emits same schema with source=simulation |
| FR-13 | Record potentiometer and button readings | P1 | UI updates values and challenge can inspect them |
| FR-14 | Export report as JSON or printable page | P1 | Download/print works |
| FR-15 | Circuit photograph analysis | P2 | Only after the main product is complete and a suitable vision model is tested |

### 2.4 Non-functional requirements

- **Safety:** only 3.3 V logic and a current-limited LED experiment; no mains or unknown external supplies.
- **Integrity:** the AI never creates or edits raw telemetry. Every measurement shown in the UI is traceable to an incoming device/simulator sample.
- **Reliability:** stale telemetry is clearly identified; a disconnected board cannot silently show the last reading as live.
- **Security:** Sarvam key remains on the backend; browser code must never receive it.
- **Privacy:** do not persist raw audio by default. Persist transcript only for the lab session and allow a clear session reset.
- **Accessibility:** readable contrast, large measurement values, keyboard-operable controls, text alternative for all speech.
- **Performance:** 4 telemetry frames per second is sufficient for the MVP; do not call an LLM for every frame.

### 2.5 Success metrics

- 1 successful physical-device connection in a clean browser session.
- At least 95% of valid telemetry frames parse during a 5-minute test.
- Voice question transcribed and answered in Telugu and English.
- Healthy LED current baseline captured and stored.
- An open-circuit fault detected as “no/low current path,” without falsely claiming an exact cause.
- A learner action restores current to the calibrated healthy band.
- 3 Sarvam products appear in actual backend code and are documented in the public repository.
- A new judge can follow the README and reproduce the demo in 10 minutes, excluding hardware setup time.

## 3. Scope and final demo story

### 3.1 The one experiment to perfect

**LED current-path investigation.** The learner controls an LED from an ESP32 GPIO through a fixed current-limiting resistor. A 100-ohm low-side shunt provides a small, measurable voltage proportional to the load current. The ESP32 ADC samples this voltage and sends it to the browser.

The learner can create a safe open-path fault by removing a jumper/LED connection with the output switched OFF. BenchMate sees current fall near zero, explains that the current path is open or not conducting, guides a visual check of polarity/connection, and verifies the repair after the learner reconnects it.

### 3.2 Diagnosis limitations

A near-zero current reading proves that current is not flowing in the monitored path. By itself, it **cannot distinguish** a disconnected LED, reversed LED, broken jumper, bad contact or another open path. BenchMate must report the evidence and ask for a distinguishing inspection/test; it must not invent certainty.

### 3.3 Secondary experiment

A 10 kΩ potentiometer provides an analog value, and a push button provides a digital input. These demonstrate that the system can observe more than one type of sensor signal. They are secondary; do not delay the LED experiment to perfect them.

## 4. System architecture

![BenchMate system architecture](assets/system-architecture.png)

### 4.1 Runtime components

| Component | Responsibility | Technology |
|---|---|---|
| Web app | Lab workspace, voice recording, serial connection, measurement dashboard | React + TypeScript + Vite |
| Device connector | USB serial permission, line reader, JSON parser, serial writer | Browser Web Serial API; Chrome/Edge desktop |
| API backend | Session state, validation, diagnostic rules, Sarvam proxy, report generation | Python + FastAPI + Pydantic |
| Physical firmware | GPIO output, ADC sampling, button/pot readings, JSONL telemetry | Arduino framework for ESP32 |
| Simulator adapter | Generates reproducible telemetry and controlled fault scenarios | TypeScript or Python module |
| Database | Sessions, telemetry, diagnosis, turns and assessments | SQLite for MVP |
| Sarvam services | Speech recognition, tutoring, speech synthesis | Saaras v4, Sarvam 105B, Bulbul v4 Flash |

### 4.2 Data flow

1. ESP32 prints one JSON object per line at 115200 baud.
2. Browser requests a serial port after a user click, opens it, decodes text and parses each newline-delimited object.
3. Browser validates the minimum telemetry shape and forwards it to FastAPI via WebSocket or `POST /telemetry`.
4. Backend validates the schema, timestamps the received sample and stores it.
5. Diagnostic engine evaluates the latest stable window (not a single noisy sample).
6. When the learner speaks, browser uploads a short audio clip to FastAPI. Backend calls Saaras.
7. Backend calls Sarvam 105B with transcript, experiment state, calibrated thresholds and the latest validated measurement summary.
8. Backend validates any proposed next test against a strict allow-list and marks it pending; it does not execute the test.
9. Learner explicitly confirms the test in the UI. Browser writes a fixed command to the ESP32 serial port. Firmware only accepts the small command allow-list.
10. Backend calls Bulbul for the assistant's short spoken response and returns audio to the browser.

### 4.3 Physical versus virtual modes

Both adapters implement the same `TelemetryV1` contract.

- Physical frames must contain `source: "physical"` and the real device ID/firmware version.
- Simulator frames must contain `source: "simulation"` and a simulator scenario ID.
- The UI must show a persistent badge: **PHYSICAL DEVICE** or **SIMULATION**.
- The server must reject source changes within a session unless the learner explicitly ends the session and starts another mode.
- Never replay synthetic values in a physical session.

### 4.4 Deployment model

**Demo-ready approach:** host the web frontend and FastAPI backend over HTTPS. Use Chrome or Edge on desktop; Web Serial is a secure-context browser capability and requires a user gesture/permission. The browser connects directly to the USB serial port and streams parsed telemetry to the backend. If browser serial access is unavailable during development, use the optional local `pyserial` bridge described in `AGENTS.md` as a fallback.

The deployed simulator remains available to judges who do not have an ESP32. A physical demo video and live physical session provide evidence that hardware integration is genuine.

## 5. Hardware and ESP32 firmware plan

![BenchMate LED current-sense wiring](assets/hardware-wiring.png)

### 5.1 Board assumption — verify before wiring

The default pin map below assumes a **classic ESP32-WROOM-32 DevKit V1**. The exact ESP32 model has not been supplied yet. If the board is ESP32-S3, C3, C6 or another variant, verify its pinout and change `board_pins.h` before wiring. Do not assume GPIO34/35 exist or are ADC1 pins on every ESP32 family.

For a classic ESP32-WROOM-32 DevKit V1, GPIO34 and GPIO35 are input-only ADC1-capable pins; GPIO18 and GPIO27 are used as digital pins in this design. Keep analog inputs within the board's 0–3.3 V domain. Use ADC1 pins to avoid the classic ESP32 ADC2/Wi-Fi contention issue.

### 5.2 Bill of materials

| Item | Quantity | Purpose |
|---|---:|---|
| ESP32 DevKit (actual board) | 1 | Controller and USB telemetry |
| Breadboard + USB data cable | 1 each | Prototype and serial connection |
| Red LED | 1 | Monitored load |
| 470 Ω resistor, 1/4 W | 1 | Main LED current limiting |
| 100 Ω resistor, 1/4 W | 1 | Low-side current-sense shunt |
| 10 kΩ potentiometer | 1 | Optional analog input |
| Momentary push button | 1 | Optional digital input |
| Jumper wires | As needed | Connections |

No INA219 is required for the MVP. It can be an upgrade, not a dependency.

### 5.3 Default pin map for classic ESP32-WROOM-32

| ESP32 pin | Connection | Direction | Purpose |
|---|---|---|---|
| GPIO18 | Through 470 Ω resistor to LED anode | Output | LED test output |
| GPIO34 | Sense node between LED cathode and 100 Ω shunt | ADC input only | Current estimate |
| GPIO27 | Button to GND; use internal pull-up | Digital input | Learner input |
| GPIO35 | Potentiometer wiper | ADC input only | Analog challenge |
| 3V3 | Pot outer terminal | Supply | Potentiometer reference |
| GND | Shunt bottom, button and pot outer terminal | Ground | Common reference |

### 5.4 LED current-sense wiring

Connect in this order:

```text
ESP32 GPIO18
    |
  470 ohm current-limiting resistor
    |
  LED anode (long leg)
  LED cathode (short leg / flat side)
    |
    +------ SENSE NODE ------ GPIO34 (ADC1 input)
    |
  100 ohm shunt resistor
    |
ESP32 GND
```

- Connect ESP32 GND as the common ground.
- GPIO18 HIGH sends a small current through the LED path.
- GPIO34 reads the voltage across the 100 Ω shunt.
- Estimate current using `I_mA = sense_mV / 100`. Example: 230 mV across 100 Ω is approximately 2.3 mA.
- The expected current depends on LED forward voltage, resistor tolerance and actual board output. Calibrate a healthy baseline after wiring; do not treat a generic threshold as universal.
- The 470 Ω resistor is mandatory. Never connect an LED directly to a GPIO pin or 3.3 V rail without current limiting.
- Only create an open-circuit fault while the LED output is OFF. Do not intentionally short the resistor or output.

### 5.5 Optional button and potentiometer

- Button: one terminal to GPIO27, the other to GND. Configure `INPUT_PULLUP`; pressed reads LOW.
- Potentiometer: outer terminals to 3V3 and GND; wiper to GPIO35. The wiper must never be connected to 5 V.

### 5.6 Firmware behavior

- Serial baud: 115200.
- Output: newline-delimited JSON telemetry every 250 ms (4 Hz).
- Sample ADC using multiple reads and average/median filtering.
- Use ESP32 calibrated millivolt ADC reading where available; keep raw ADC count too.
- Start with LED output OFF.
- LED ON command auto-times-out after 10 seconds.
- Only accept `ping` and `set_led` commands; do not accept arbitrary pin numbers or source code.
- Every command returns an acknowledgement with the same command ID.
- Firmware version and board profile are included in every telemetry frame.

The starter firmware is included at `firmware/esp32/benchmate_esp32.ino`. It is a baseline for the classic ESP32 pin profile and must be compiled/tested against the actual board before use.

### 5.7 Telemetry contract

See `schemas/telemetry.schema.json`. Example:

```json
{
  "schema_version": "1.0",
  "type": "telemetry",
  "source": "physical",
  "device_id": "benchmate-esp32-01",
  "firmware_version": "0.1.0",
  "board_profile": "esp32-wroom32-devkit-v1",
  "sequence": 42,
  "timestamp_ms": 10500,
  "gpio": {"led_output": true, "button_pressed": false},
  "analog": {"led_sense_raw": 312, "led_sense_mv": 230, "pot_raw": 2048},
  "derived": {"led_current_ma": 2.3}
}
```

All numbers above are illustrative. The application must display actual received values and timestamps.

### 5.8 Calibration procedure

1. Connect the circuit exactly as shown and inspect for shorts before powering.
2. Start a session and leave LED output OFF; confirm sense voltage is near zero.
3. Run the LED test ON; collect at least 20 stable frames.
4. If available, verify the current with a multimeter in series (never place an ammeter directly across a supply).
5. Store the median healthy current as `healthy_current_ma` in the session calibration.
6. Use a conservative no-current threshold, initially `< 0.2 mA`, and a healthy band based on the measured median (e.g. ±35%). Tune after real tests. These are starting heuristics, not universal electrical specifications.
7. Turn LED output OFF, remove a jumper or open the monitored path, then turn ON only for a short verification reading. It should report near-zero current.
8. Restore the connection and verify the reading returns to the calibrated band.

## 6. Diagnostic engine and AI behavior

### 6.1 Rule-based diagnosis is authoritative

Use deterministic Python rules for electrical status. Sarvam is the tutor and explanation layer, not the measurement authority.

Initial rule set:

| Rule code | Condition | Status | System action |
|---|---|---|---|
| `DEVICE_OFFLINE` | No frame for >2 seconds | Unknown | Mark telemetry stale; ask to reconnect |
| `LED_OUTPUT_OFF` | GPIO output is LOW | Inactive | Explain that no LED current is expected |
| `LED_PATH_OK` | Output HIGH and median current within calibrated band | Pass | Explain measured current and ask learner to interpret it |
| `LED_NO_CURRENT` | Output HIGH and current below no-current/healthy threshold | Warning | Report “current path is not conducting as expected”; ask learner to inspect LED orientation, jumper and contact |
| `LED_OVER_CURRENT` | Output HIGH and current above safety threshold | Critical | Immediately command output OFF; ask learner to stop and inspect resistor/wiring |
| `SENSOR_INVALID` | ADC outside configured range or impossible value | Unknown | Do not diagnose; request wiring/ADC check |
| `TELEMETRY_STALE` | Sequence stops advancing or timestamps are invalid | Unknown | Stop using old values as current evidence |

### 6.2 Evidence packet sent to Sarvam 105B

Send a compact JSON context object, not a raw telemetry stream:

- experiment ID and version
- selected language
- last learner message/transcript
- latest stable median and sample count
- calibrated expected current band
- device source (`physical` / `simulation`)
- firmware/board profile
- recent diagnostic rule codes and evidence
- permitted next actions

### 6.3 Allowed model tools

The model may request only bounded, backend-owned functions such as:

- `get_experiment_state()` — read-only.
- `get_latest_measurements()` — read-only.
- `propose_next_test(test_code, learner_reason)` — creates a pending UI suggestion; does not execute hardware.
- `explain_rule(rule_code)` — returns a fixed engineering explanation.

The server validates each function name and argument against an allow-list. The browser displays the proposed test and requires a learner click. Only then may the browser write a fixed `set_led` command. Do not expose raw serial writes, arbitrary GPIO control or firmware upload as LLM tools.

### 6.4 Teaching response format

Every teaching turn should contain:

- `response_text`: concise explanation in the learner's selected language.
- `evidence_summary`: values actually received and their timestamps.
- `certainty`: `confirmed`, `likely` or `unknown`.
- `next_step`: one safe learner action or question.
- `test_code`: an allow-listed test code or null.
- `learning_point`: one concept to remember.

Validate the output before returning it to the frontend. If structured output is unavailable for a selected model or fails validation, parse conservatively and fall back to plain text plus backend-generated evidence fields.

### 6.5 Safety rules for the tutor

- Never say “the LED is reversed” from a zero-current reading alone.
- Distinguish measured facts from hypotheses.
- Never invent voltage/current, component values or board pin mappings.
- Never recommend removing the 470 Ω current-limiting resistor.
- Never request mains-voltage measurements or connect unknown external supplies.
- Never make the LLM directly control outputs.
- If current is unexpectedly high, stop the LED output and instruct the learner to power down before inspection.

## 7. Sarvam API integration specification

Keep all Sarvam API calls in the FastAPI backend. Store the key in `SARVAM_API_KEY`; never place it in Vite `VITE_*` variables, browser storage or source control.

### 7.1 Saaras v4 — voice input

- Endpoint: `POST https://api.sarvam.ai/speech-to-text`
- Content type: `multipart/form-data`
- Header: `api-subscription-key: $SARVAM_API_KEY`
- Model: `saaras:v4`
- Mode: `codemix` for code-mixed speech or `transcribe` for the original-language transcript.
- Max synchronous REST clip: 30 seconds. Limit the UI recording to approximately 20–25 seconds.
- Supported formats include WebM, WAV, MP3 and others. Browser `MediaRecorder` WebM output is supported by the documented API.
- Optional keyterms: `ESP32`, `GPIO`, `ADC`, `LED`, `resistor`, `breadboard`, `potentiometer`.

Backend route: `POST /api/v1/sessions/{session_id}/voice/transcribe`.

The browser uploads a non-empty recording. Backend checks MIME type and duration, calls Saaras v4, returns transcript, detected language and Sarvam request ID. Do not store the raw audio by default.

### 7.2 Sarvam 105B — reasoning and tutoring

- Endpoint: `POST https://api.sarvam.ai/v2/chat/completions`
- Header: `api-subscription-key: $SARVAM_API_KEY`
- Model: `sarvam-105b` for deeper tutoring/reasoning.
- Use the OpenAI-compatible `messages` shape and V2 tool calling (`tools`, `tool_choice`).
- Keep the system prompt short and pass only the current experiment state and a compact recent history.
- One tool call per model turn is sufficient for the MVP; execute it on the backend and send the tool result back to the model as documented.
- Use a stable opaque UUID for the session if session affinity is enabled; never put personal data in the affinity header.

Example request shape:

```json
{
  "model": "sarvam-105b",
  "messages": [
    {"role": "system", "content": "You are BenchMate, a cautious practical electronics tutor. Only use supplied measurements. Never control hardware directly."},
    {"role": "user", "content": "The LED is not glowing. Here is the current experiment state: ..."}
  ],
  "tools": [
    {
      "type": "function",
      "function": {
        "name": "propose_next_test",
        "description": "Suggest a safe, learner-confirmed diagnostic test. Does not execute hardware.",
        "parameters": {
          "type": "object",
          "properties": {
            "test_code": {"type": "string", "enum": ["CHECK_LED_POLARITY", "CHECK_JUMPER", "REPEAT_CURRENT_SAMPLE"]},
            "reason": {"type": "string"}
          },
          "required": ["test_code", "reason"]
        }
      }
    }
  ],
  "tool_choice": "auto"
}
```

The real backend must append assistant/tool messages and make the follow-up completion when a tool call is returned. Never execute a tool call merely because the model asked for it; validate, create a pending suggestion, and wait for user confirmation for any hardware interaction.

### 7.3 Bulbul v4 Flash — spoken response

- Endpoint: `POST https://api.sarvam.ai/text-to-speech`
- Header: `api-subscription-key: $SARVAM_API_KEY`
- Model: `bulbul:v4-flash` (set explicitly; do not rely on the legacy default).
- Text limit: 2,500 characters for REST.
- Pass `language_code` and an explicit v4 `speaker` that is valid for that language/model.
- Supported language codes include `te-IN` and `en-IN`. Select the Telugu speaker from the official v4 voice catalogue; do not copy the documentation's English/Hindi example speaker into a Telugu request.
- The REST response returns base64 audio in the `audios` array; backend decodes or forwards it in a browser-safe response.
- Generate speech only for the final concise tutor response, not for every telemetry frame.

### 7.4 Error and credit handling

- `403`: stop retrying; report missing/invalid API key.
- `400`: report invalid payload/model/language/speaker/audio input and log the sanitized error.
- `429` or `503`: retry with exponential backoff and jitter, with a small bounded retry count; do not retry in a tight loop.
- `402`: credits exhausted; stop paid calls and switch to a transparent text-only fallback, not an endless retry.
- Track API request IDs, model names, latency and app-level call count. Do not log the API key or raw audio.
- Hackathon FAQ states 1,000 credits. Check the Indus dashboard for actual balance and usage; do not assume a per-team allocation if the dashboard/organizers do not specify it.

### 7.5 Credit-efficient call policy

- One STT call per submitted voice question.
- One LLM call per meaningful learner turn, with a second call only when a tool result needs interpretation.
- One TTS call for a short final response; cache repeated static prompts locally when appropriate.
- No model calls during 4 Hz telemetry polling.
- Prefer text input during debugging to avoid consuming STT/TTS credits.
- Provide a text-only fallback if credits or network are unavailable.

## 8. Backend, database and API contracts

### 8.1 Suggested repository structure

```text
benchmate-ai/
  apps/web/                         # React + TypeScript + Vite
  services/api/app/                # FastAPI routes, schemas, models, services
  firmware/esp32/                  # benchmate_esp32.ino + board_pins.h
  schemas/telemetry.schema.json
  docs/                             # diagrams and handoff documents
  tests/unit/ and tests/integration/
  .env.example
  AGENTS.md
  MASTER_SPEC.md
  README.md
```

### 8.2 Database schema

SQLite is sufficient for the hackathon. Use SQLAlchemy/SQLModel and migrations only if time allows.

| Table | Important columns | Purpose |
|---|---|---|
| `devices` | `device_id` PK, `board_profile`, `firmware_version`, `last_seen_at` | Device registry |
| `experiments` | `id`, `code`, `version`, `definition_json` | Experiment metadata and expected ranges |
| `sessions` | `id` UUID, `experiment_id`, `device_id`, `mode`, `locale`, `status`, `calibration_json`, `started_at`, `ended_at` | Lab session |
| `telemetry_samples` | `id`, `session_id`, `sequence`, `source`, `payload_json`, `observed_at` | Immutable measurement history |
| `diagnostic_events` | `id`, `session_id`, `rule_code`, `severity`, `evidence_json`, `certainty`, `confirmed_at` | Rule results and learner confirmation |
| `chat_turns` | `id`, `session_id`, `role`, `text`, `language_code`, `sarvam_request_id`, `created_at` | Tutor conversation; no raw audio |
| `test_runs` | `id`, `session_id`, `test_code`, `requested_by`, `approved_at`, `result_json` | Audit trail of learner-approved tests |
| `skill_assessments` | `id`, `session_id`, `skill_code`, `score`, `evidence_json`, `assessed_at` | Demonstrated learning evidence |

Use UUIDs for sessions. Index `telemetry_samples(session_id, observed_at)` and `chat_turns(session_id, created_at)`. Store only a rolling telemetry window in memory for live diagnosis; persist a downsampled sample (e.g. 1 Hz) plus every diagnostic event to keep the database small.

### 8.3 REST endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/health` | Backend health and service status |
| `GET` | `/api/v1/experiments` | List available experiments |
| `POST` | `/api/v1/sessions` | Create a session (`physical` or `simulation`) |
| `GET` | `/api/v1/sessions/{id}` | Read session and latest state |
| `POST` | `/api/v1/sessions/{id}/telemetry` | Ingest validated telemetry frame |
| `POST` | `/api/v1/sessions/{id}/voice/transcribe` | Saaras transcription |
| `POST` | `/api/v1/sessions/{id}/turn` | Tutor turn and Sarvam 105B call |
| `POST` | `/api/v1/sessions/{id}/speech` | Bulbul speech generation |
| `POST` | `/api/v1/sessions/{id}/tests/propose` | Create a pending test suggestion |
| `POST` | `/api/v1/sessions/{id}/tests/{test_id}/approve` | Record learner approval and return an allowed command |
| `POST` | `/api/v1/sessions/{id}/calibrate` | Save healthy baseline and thresholds |
| `GET` | `/api/v1/sessions/{id}/report` | Return final evidence report |
| `WS` | `/api/v1/sessions/{id}/events` | Push live telemetry, diagnostics and tutor status |

### 8.4 Validation rules

- Reject unknown `schema_version`, invalid source, negative sequence, missing device ID and non-finite numeric values.
- Reject telemetry whose device ID does not match the active session.
- Flag duplicate or out-of-order sequence numbers.
- Do not accept client-supplied `diagnosis` or `certainty` as authoritative.
- Enforce max body/audio sizes and request rate limits.
- CORS allow only the deployed frontend and localhost development origins.
- Add basic per-session rate limiting to AI endpoints.

## 9. UI/UX specification

### 9.1 Visual direction

A professional engineering instrument—not a generic chatbot. Use a clean dark graphite or warm light theme, clear measurement typography, restrained accent colors, precise labels and functional motion. Avoid decorative cyberpunk effects, excessive gradients and fake oscilloscope animations.

### 9.2 Screens

**Screen A — Lab home**

- Product name and short promise.
- Experiment card: “LED current-path investigation”.
- Start Physical Lab and Open Simulator actions.
- Clear hardware requirements and safety note.
- Recent session summary (if available).

**Screen B — Device connection**

- Connect ESP32 button; triggers browser serial chooser.
- Port state: disconnected / requesting permission / connected / stale / error.
- Device ID, board profile and firmware version.
- Baud rate fixed at 115200 in MVP.
- “Run device check” action.
- Mode badge: PHYSICAL DEVICE.

**Screen C — Experiment workspace (main screen)**

- Left: experiment instructions and circuit wiring reference.
- Center: live instrument panel—LED output, estimated current, shunt voltage, button state, potentiometer ADC.
- Right: BenchMate tutor conversation and voice controls.
- Top: session timer, device state and mode badge.
- Bottom: timeline of measurements and diagnostic events.
- Primary action: “Run LED test”.
- Safety alert appears prominently if current crosses configured upper threshold.

**Screen D — Voice interaction**

- Push-to-talk, not always-listening.
- 25-second max clip timer.
- Transcript preview before submit.
- Language selector: Auto / Telugu / English.
- Text alternative and replay audio.
- Mic permission and API errors explained clearly.

**Screen E — Reverse Engineering Challenge**

- A controlled challenge with a hidden open-path fault.
- Learner chooses what to inspect and can request hints.
- Show evidence before showing the answer.
- Do not label the fault as “reverse LED” unless confirmed by learner inspection.
- After repair, learner presses Verify and the app checks a fresh stable measurement window.

**Screen F — Experiment report**

- Experiment name and physical/simulation source.
- Initial and final readings, units and timestamps.
- Calibration baseline and acceptable band.
- Diagnostic rules triggered.
- Learner actions and whether the result was verified.
- One learning takeaway and next experiment suggestion.
- Export/print report.

### 9.3 UI states

Every device and AI panel must have loading, success, stale, empty, permission-denied, disconnected, API error and retry states. Never show a green “connected” or “healthy” state from cached data after the last-seen time expires.

## 10. Testing and acceptance plan

### 10.1 Unit tests

- Telemetry schema validation: valid, missing field, wrong source, NaN/Infinity, duplicate sequence.
- Current calculation: `sense_mV / shunt_ohms`.
- Median window and stale-data logic.
- Diagnostic thresholds: output off, healthy, open path, high current, invalid sensor.
- Tool allow-list rejects unknown function names and GPIO identifiers.
- Tutor response validator rejects fabricated evidence fields.
- Audio length and supported MIME checks.

### 10.2 Integration tests

- Saaras v4 transcription for a short Telugu and English recording.
- Sarvam 105B returns a teaching response using supplied experiment context.
- Tool-call flow returns a pending suggestion, not an executed GPIO command.
- Bulbul v4 Flash returns playable audio in Telugu and English using valid speakers.
- Backend `402`, `403`, `429`, `503` handling.
- Browser serial disconnect/reconnect does not crash the session.

### 10.3 Physical hardware acceptance tests

| Test | Procedure | Expected result |
|---|---|---|
| H-01 | Connect board, allow serial | Device ID and firmware version appear |
| H-02 | Keep LED output OFF | Current estimate near zero |
| H-03 | Run LED test ON with healthy wiring | Non-zero stable current within calibrated band |
| H-04 | Turn output OFF, open a jumper, then run brief test | Near-zero current; “path not conducting” warning |
| H-05 | Restore jumper and verify | Current returns to healthy band |
| H-06 | Disconnect USB | Device becomes stale/disconnected within 2 seconds |
| H-07 | Press button | Button state changes in live telemetry |
| H-08 | Rotate potentiometer | ADC value changes monotonically enough for a simple input demo |
| H-09 | Trigger upper threshold in controlled test | Output is turned OFF and alert shown |
| H-10 | Switch to simulator | SIMULATION badge appears; no physical claim is displayed |

### 10.4 Judge-ready acceptance test

A person who did not build the project can: open the app, choose the physical lab, connect the ESP32, ask “Why is my LED not glowing?” in Telugu or English, view a diagnosis grounded in actual current data, follow the suggested inspection, restore the connection and see verification plus a final report.

## 11. Five-day solo execution plan

The official build window ends at 12:00 AM IST on 30 December 2026. Treat 29 December as the final build day; do not plan any essential work for 30 December.

| Day | Date | Deliverables | Definition of done |
|---|---|---|---|
| Day 1 | 25 Dec | Public repo, React shell, FastAPI, `.env.example`, first Sarvam 105B call, first commit | Health endpoint works; one backend Sarvam call succeeds |
| Day 2 | 26 Dec | ESP32 firmware, wiring, Web Serial connection, telemetry schema | Actual board sends validated telemetry to UI |
| Day 3 | 27 Dec | Diagnostic engine, calibration, fault scenario, Saaras voice input | Physical open-path fault produces evidence-backed warning; voice transcript works |
| Day 4 | 28 Dec | Bulbul TTS, tutor loop, report, simulator fallback, UI polish | Full physical closed loop works; simulator clearly separated |
| Day 5 | 29 Dec | Regression tests, README, deployment, demo video, final submission | Reproducible project and all submission materials ready before midnight |

**Scope protection:** If behind schedule, cut the simulator's advanced scenarios, photos, potentiometer challenge and export styling before cutting the physical current-sense loop or Sarvam integrations.

### Daily leaderboard routine

- Commit meaningful progress to the public GitHub repo on each build day.
- Use the official progress-update form with the same email used for Luma registration.
- Publish up to two high-quality social posts; tag `@SarvamAI` and `@SarvamForDevs`, include `#SarvamYearEndHackathon`, then submit their links through the official form.
- Help another participant or send useful, specific product feedback if something genuinely needs improvement.
- Read the Discord `#rules` channel and follow the final submission instructions there.

The leaderboard gives up to 25 points for progress, 30 for Sarvam products (10 per product, max three), 15 for build streak (3 per day, max five), 20 for social posts (10 each, max two), and 10 for community recognition/product feedback (5 each, max two). Leaderboard = 10% of final score; judges' review = 90%.

## 12. Agent instructions for Antigravity / Codex

The full copy-ready agent file is `AGENTS.md`. Place it at the repository root. Key directives:

- Work in vertical slices: one end-to-end feature at a time.
- Inspect the actual ESP32 board model and keep pin mapping configurable.
- Keep Sarvam keys server-side only.
- Implement real telemetry before simulator polish.
- Build deterministic diagnostics before asking the LLM to explain them.
- The model may propose tests; the learner must approve hardware actions.
- Include tests and evidence for every claimed feature.
- Never claim physical hardware was tested unless a real device test was performed.

## 13. Proposed GitHub README and hackathon submission copy

The starter README is `README.md`. Proposed project description:

> BenchMate AI is a multilingual, ESP32-connected engineering lab tutor. It reads real circuit measurements, helps learners troubleshoot an electronics experiment through Telugu and English voice conversations, and verifies whether the fix worked. Unlike a generic chatbot, BenchMate uses measured evidence and learner-approved diagnostic steps to teach practical electronics.

**Track:** Learn a New Skill.  
**Problem:** Learners often cannot troubleshoot physical circuits without immediate lab guidance.  
**Solution:** A voice-first tutor coupled to real ESP32 telemetry and a deterministic diagnostic engine.  
**Sarvam products:** Saaras v4 (speech-to-text), Sarvam 105B (reasoning/tutoring), Bulbul v4 Flash (text-to-speech).  
**Innovation:** Closed-loop physical learning—measure, reason, test, repair, verify.  
**Demo:** Connect ESP32, create an open LED path, ask BenchMate what is wrong, follow the inspection, restore connection and verify current recovery.

### 90-second demo outline

- 0–10s: Show a real ESP32 and a non-working LED circuit; introduce the practical learning problem.
- 10–25s: Ask a Telugu/English voice question; show Saaras transcript and spoken response.
- 25–45s: Show physical-device badge, live shunt voltage/current and the diagnostic rule.
- 45–65s: Learner follows the hint, checks/restores the open connection and runs the test again.
- 65–80s: Show actual current returning to the calibrated band and the report's before/after evidence.
- 80–90s: Show the three Sarvam integrations and the product's Learn a New Skill track fit.

Do not narrate simulated values as physical. State clearly when a simulator is being shown.

## 14. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| ESP32 variant pinout differs | Hardware wiring may fail | Identify exact chip/board first; configure board profile and pins |
| ADC readings are noisy | False diagnosis | Use calibrated millivolts, stable sample windows, median filter and calibration |
| Open circuit cannot identify exact cause | Overconfident diagnosis | Report “current path not conducting”; ask learner to inspect distinguishing causes |
| Browser Serial unavailable | Cannot connect hardware | Use Chrome/Edge desktop; fallback to local pyserial bridge |
| Sarvam credits/rate limits | Voice experience interrupted | Limit calls, show usage, text fallback, bounded retry/backoff |
| Model hallucinates readings | Unsafe/incorrect instruction | Measurements and rules are backend-owned; validate outputs; no direct GPIO tool |
| Cloud network unavailable | AI calls fail | Keep device display and deterministic diagnostics operational; explain text-only/offline state |
| Five-day scope expands | Core incomplete | Freeze MVP; defer camera, INA219 and multi-experiment support |

## 15. Final build checklist

### Product
- [ ] Track selected as Learn a New Skill.
- [ ] Physical connection and live telemetry work.
- [ ] Calibration captures a real healthy current baseline.
- [ ] Open-path fault is detected without overclaiming its exact cause.
- [ ] Repair is verified through fresh measurements.
- [ ] Telugu/English voice question works.
- [ ] Sarvam 105B tutors from the evidence packet.
- [ ] Bulbul audio plays.
- [ ] Final report shows physical/simulation source and evidence.

### Engineering
- [ ] Board model and pinout checked.
- [ ] 470 Ω current-limiting resistor installed.
- [ ] Common ground verified.
- [ ] No external voltage above 3.3 V on ESP32 input pins.
- [ ] High-current condition turns output OFF.
- [ ] API key stored only server-side.
- [ ] Unit/integration/hardware tests run.
- [ ] Simulator always labelled.

### Hackathon
- [ ] Public GitHub repo.
- [ ] Daily commits across build days.
- [ ] Started → Building → Shipped update stages.
- [ ] Three actual Sarvam integrations documented in code.
- [ ] Up to two eligible social posts added to the official form.
- [ ] Community feedback/recognition captured if earned.
- [ ] Final submission submitted using instructions from Discord before the deadline.

## 16. Official technical references

All links below were checked on 24 December 2026. API contracts can change; re-check the live docs while implementing.

- **Hackathon rules:** [Event page](https://www.sarvam.ai/year-end-hackathon), [FAQ](https://www.sarvam.ai/year-end-hackathon/faq), and [Sarvam Indus](https://indus.sarvam.ai/) for API keys and credit monitoring.
- **Speech recognition:** [Saaras speech-to-text REST API](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/rest-api) — endpoint, authentication, duration, models, modes, formats and keyterms.
- **Reasoning and tools:** [Chat Completions V2](https://docs.sarvam.ai/api-reference/chat/chat-completions-v2) and [tool-calling guide](https://docs.sarvam.ai/api/token-factory/chat-completions).
- **Speech synthesis:** [Bulbul overview](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/overview), [REST API](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/rest-api) and [voice catalogue](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/voices). Select a valid v4 Telugu speaker explicitly.
- **Reliability:** [Sarvam rate limits](https://docs.sarvam.ai/api/getting-started/rate-limits) — 429/503 retry and exhausted-credit handling.

---

**Implementation principle:** The winning demo is not “an AI that says it understands electronics.” It is a real board, a real measurement, a cautious diagnosis, a learner action and a verified improvement—all explained in the learner's language.

## 17. First physical bring-up sequence

Use this sequence the first time the board is connected. The default sketch is for a classic ESP32-WROOM-32 DevKit V1 profile only; confirm the module and board revision before using its GPIO map.

1. Read the metal-shield/module marking and board silkscreen. Confirm whether the board is classic ESP32, ESP32-S3, ESP32-C3, ESP32-C6 or another variant.
2. Match the board to its official pinout. Update `firmware/esp32/board_pins.h` before wiring if it is not the stated classic ESP32 profile.
3. With USB disconnected, wire only the 470-ohm resistor, LED and 100-ohm shunt path. Verify the LED polarity and common ground. Keep the 470-ohm resistor installed.
4. Inspect for shorts and confirm that the shunt sense node connects only to the shunt top and the selected ADC input. Never apply 5 V to an ESP32 input.
5. Install ArduinoJson 6.x, compile the starter sketch for the exact board, and flash it with the LED output defaulting OFF.
6. Open a 115200-baud serial monitor. Confirm the boot acknowledgement and valid JSON telemetry before attaching the LED experiment to the browser UI.
7. Connect through Chrome or Edge Web Serial. Confirm the persistent `PHYSICAL DEVICE` badge, correct device ID, advancing sequence number and fresh timestamps.
8. Run the LED-OFF check, then a short healthy LED test. Collect at least 20 stable readings and save the measured median as the session baseline.
9. Only after a healthy baseline exists, create a controlled open-path fault while the LED output is OFF. Run a short test, confirm a low-current warning, restore the connection and verify current recovery with fresh readings.

If any reading is unstable, the board profile is uncertain, the output does not turn OFF, or wiring becomes warm, stop the test and disconnect USB before inspection. Record the actual board model, firmware build result and physical test outcome in the project README; do not mark hardware validation complete based only on a successful compile or simulator run.
