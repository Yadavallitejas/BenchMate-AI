# AGENTS.md — BenchMate AI

You are implementing BenchMate AI, a real-hardware-first multilingual electronics learning application for the Sarvam Year-End Hackathon. Read `MASTER_SPEC.md` before changing code. Build the smallest end-to-end product that proves the physical learning loop.

## Product objective

A student connects an ESP32 over USB, asks a question in Telugu or English, receives a diagnosis grounded in actual measured current, performs a safe learner-approved action, and verifies the fix using new ESP32 telemetry. The main hackathon track is **Learn a New Skill**.

## Non-negotiable architecture

- Frontend: React + TypeScript + Vite.
- Backend: Python + FastAPI + Pydantic.
- Database: SQLite for the hackathon MVP.
- Firmware: ESP32 Arduino framework; JSON Lines over USB serial at 115200 baud.
- Sarvam API calls only from the backend.
- Sarvam products: Saaras v4 (`saaras:v4`), Sarvam 105B (`sarvam-105b`, V2 Chat Completions), Bulbul v4 Flash (`bulbul:v4-flash`).
- Use browser Web Serial API in Chrome/Edge desktop as primary device transport. Optional `pyserial` local bridge is a fallback, not the first implementation.
- Physical and simulated telemetry must use the same schema but must never be confused. Persist `source` on every frame and show a persistent mode badge.

## Execution order

1. Inspect repository, create a task checklist and confirm the exact ESP32 board/chip. If the board is not a classic ESP32-WROOM-32 DevKit V1, revise `board_pins.h` and the wiring table before connecting components.
2. Scaffold backend/frontend and `.env.example`; implement health endpoint and SQLite session creation.
3. Implement serial telemetry schema, parser and UI dashboard. Verify a real telemetry frame before starting AI work.
4. Implement the LED measurement circuit and calibration workflow. Keep a fixed 470-ohm series resistor and 100-ohm low-side shunt.
5. Implement deterministic diagnostic rules and tests.
6. Integrate Saaras v4 voice transcription on the backend.
7. Integrate Sarvam 105B V2 chat completions. Give the model only validated context. If using tool calls, restrict tools to read-only queries and `propose_next_test`; a proposal must create a pending UI action, not operate the board.
8. Add Bulbul v4 Flash TTS, choosing an explicit valid v4 speaker for `te-IN` or `en-IN` from the official catalogue.
9. Implement simulator adapter only after physical data path and one real closed-loop experiment work.
10. Write README, test instructions, demo script and submit-ready text. Run all tests and record actual hardware validation separately from simulator validation.

## Hardware safety constraints

- Default pin map assumes classic ESP32-WROOM-32 DevKit V1 only: GPIO18 LED output, GPIO34 current-sense ADC input, GPIO27 button, GPIO35 potentiometer ADC input.
- Do not copy these pin numbers to ESP32-S3/C3/C6 or another board without checking its pinout.
- Only 3.3 V logic. Never put 5 V on an ESP32 GPIO/ADC input.
- LED circuit: GPIO18 -> 470 Ω resistor -> LED anode -> LED cathode -> sense node -> 100 Ω shunt -> GND; sense node also connects to GPIO34.
- Button uses GPIO27 to GND with internal pull-up. Potentiometer outer terminals go to 3V3/GND; wiper to GPIO35.
- The 470 Ω current-limiting resistor is mandatory. Never instruct a learner to bypass/remove it or short the output.
- Firmware boots LED OFF and applies a 10-second auto-off timeout.
- Firmware only accepts `ping` and `set_led` commands; no arbitrary pin IDs, uploaded code or unsafe remote shell commands.
- On a high-current rule, switch output OFF and require user inspection before another test.

## Diagnostic integrity

- The diagnostic engine—not the LLM—computes current and determines pass/warning/critical/unknown states.
- Current estimate: `current_ma = sense_mV / shunt_ohms`.
- Calibrate from at least 20 stable samples with a known-good circuit. Use a robust median; do not hardcode a universal healthy band.
- Zero/low current proves only that the monitored current path is not conducting as expected. It does not prove the LED is reversed vs disconnected vs a bad jumper.
- Never invent sensor values, board pins, component values or exact fault causes.
- Mark telemetry stale after 2 seconds without a valid advancing sample.
- The LLM may explain, ask a question or propose an allow-listed test. Hardware commands require an explicit learner confirmation in the UI.

## Sarvam integration requirements

- Keep `SARVAM_API_KEY` in backend environment variables only. Never use a `VITE_` prefix, frontend bundle, localStorage or committed file.
- Saaras endpoint: `POST https://api.sarvam.ai/speech-to-text`, `model=saaras:v4`, short audio <=30 seconds, use `mode=codemix` or `transcribe`, use `api-subscription-key` header.
- Sarvam 105B endpoint: `POST https://api.sarvam.ai/v2/chat/completions`, `model=sarvam-105b`, `api-subscription-key` header. Use V2, not legacy V1.
- Bulbul endpoint: `POST https://api.sarvam.ai/text-to-speech`, `model=bulbul:v4-flash`, explicit `language_code` and valid `speaker`; REST input <=2,500 chars.
- Do not call any Sarvam endpoint for each telemetry sample. Call only on learner turns or short final speech responses.
- Handle 403, 400, 429, 503 and 402 separately. Use bounded exponential backoff for 429/503; do not retry 402.

## Code quality and delivery

- Use typed Pydantic models and TypeScript types for telemetry/API contracts.
- Add unit tests for telemetry validation, stale detection, current calculation, calibration, diagnosis and tool allow-list.
- Add integration tests for Sarvam adapters with mocked HTTP calls; keep one manual live API smoke test.
- Never commit API keys, raw voice recordings, personal information or local `.env` files.
- Use `.env.example` with placeholder values only.
- Fail clearly and show actionable errors. No silent exceptions.
- Keep README setup instructions reproducible from a clean clone.
- Commit meaningful work daily during Dec 25–29, 2026. Do not pretend commits were made if they were not.
- Do not claim a feature or physical test is complete without a passing test or explicit recorded manual verification.
- Keep the scope frozen: no circuit photo analysis, general-purpose simulator, INA219 dependency or multi-board support until the core physical loop is proven.

## Definition of done

A clean browser session can connect a real, correctly identified ESP32; display live physical telemetry; record and transcribe a short question; get an evidence-based Sarvam response; require learner confirmation for any test command; observe an open path as low current; verify current recovery after restoration; play Bulbul speech; and generate a report that distinguishes physical measurements from simulation.
