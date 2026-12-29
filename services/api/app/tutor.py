from __future__ import annotations

import json
import time
from typing import Any
from uuid import UUID

from app.sarvam import (
    SarvamClient,
    SarvamConfigError,
    SarvamCreditsExhaustedError,
    SarvamError,
)
from app.schemas import (
    DiagnosticResult,
    ProposeTestRequest,
    TestRunResponse,
    TutorProposalCode,
    TutorTurnResponse,
)
from app.service import LabService

LANGUAGE_NAMES: dict[str, str] = {
    "en-IN": "English (India)",
    "hi-IN": "Hindi",
    "bn-IN": "Bengali",
    "gu-IN": "Gujarati",
    "kn-IN": "Kannada",
    "ml-IN": "Malayalam",
    "mr-IN": "Marathi",
    "od-IN": "Odia",
    "pa-IN": "Punjabi",
    "ta-IN": "Tamil",
    "te-IN": "Telugu",
}

ALLOWED_PROPOSAL_CODES: tuple[TutorProposalCode, ...] = (
    "CHECK_LED_POLARITY",
    "CHECK_JUMPER",
    "REPEAT_CURRENT_SAMPLE",
)

RULE_EXPLANATIONS: dict[str, str] = {
    "DEVICE_OFFLINE": "No valid advancing telemetry frame has been received yet; connect the ESP32 before diagnosing.",
    "TELEMETRY_STALE": "More than 2 seconds elapsed without a valid advancing sample; old values are not live evidence.",
    "LED_OUTPUT_OFF": "The ESP32 LED output is LOW, so near-zero shunt current is expected. Safe state for inspection.",
    "CALIBRATING": "Output is ON and conducting, but at least 20 stable samples must be saved as the session baseline.",
    "LED_PATH_OK": "Measured median shunt current falls within this session's calibrated healthy band.",
    "LED_NO_CURRENT": (
        "Output is ON but current is below the expected band/threshold. This proves only that the monitored path is "
        "not conducting as expected — it does NOT prove whether the LED is reversed, disconnected, damaged, or a jumper is open."
    ),
    "LED_OVER_CURRENT": (
        "Measured current crossed the safety limit. Keep output OFF and visually inspect wiring; confirm the mandatory "
        "470-ohm series current-limiting resistor is installed before retesting."
    ),
    "SENSOR_INVALID": "Reading is outside expected bounds; check component values (470 Ω, 100 Ω) and ADC wiring.",
}

SYSTEM_PROMPT = """You are BenchMate AI, a cautious practical electronics lab tutor.
Strict safety and integrity rules:
1. Only cite facts supplied inside the Evidence Packet JSON. Never invent readings, pins, component values, or timestamps.
2. Separate your answer clearly into: Observed Fact, Hypothesis, and Next Check.
3. For low/zero current with LED output ON, state ONLY that the monitored current path is not conducting as expected. Never claim the LED is reversed vs disconnected vs a bad jumper from current alone.
4. Never advise removing/bypassing the mandatory 470-ohm current-limiting resistor, shorting outputs, using mains voltage, or putting 5 V on an ESP32 pin.
5. You cannot control hardware directly. You may only call read-only tools or propose_next_test using CHECK_LED_POLARITY, CHECK_JUMPER, or REPEAT_CURRENT_SAMPLE. Proposals become pending learner suggestions only.
6. Reply concisely in plain natural language in the requested language_code (English for en-IN; native script or natural code-mix with English technical terms for hi-IN, bn-IN, gu-IN, kn-IN, ml-IN, mr-IN, od-IN, pa-IN, ta-IN, or te-IN). Do NOT output raw JSON, markdown fences, or internal snake_case field names like rule_code, button_pressed, pot_raw_adc, or sample_age_seconds — phrase them naturally for a student (e.g., "LED output is ON", "current is 2.30 mA").
7. Always base your numbers on the latest Evidence Packet in this turn; never repeat stale numbers from earlier messages."""

TUTOR_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_experiment_state",
            "description": "Read-only summary of active session, mode, calibration baseline, and safety latch.",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_latest_measurements",
            "description": "Read-only latest validated shunt voltage, recomputed current, sample age, and rule result.",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "explain_rule",
            "description": "Return a fixed engineering explanation for a deterministic diagnostic rule code.",
            "parameters": {
                "type": "object",
                "properties": {
                    "rule_code": {
                        "type": "string",
                        "enum": list(RULE_EXPLANATIONS.keys()),
                    }
                },
                "required": ["rule_code"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_next_test",
            "description": "Suggest a safe pending check for the learner. Does NOT execute hardware commands.",
            "parameters": {
                "type": "object",
                "properties": {
                    "test_code": {
                        "type": "string",
                        "enum": list(ALLOWED_PROPOSAL_CODES),
                    },
                    "reason": {"type": "string"},
                },
                "required": ["test_code", "reason"],
            },
        },
    },
]


def _build_evidence_packet(
    *,
    lab_service: LabService,
    session_id: UUID,
    language_code: str,
) -> tuple[dict[str, Any], DiagnosticResult]:
    session = lab_service.get_session(session_id)
    report = lab_service.get_report(session_id)
    diagnosis = lab_service.get_diagnosis(session_id)
    latest = report.latest_telemetry
    experiments = {exp.id: exp for exp in lab_service.list_experiments()}
    exp = experiments.get(session.experiment_id)

    packet: dict[str, Any] = {
        "experiment_id": session.experiment_id,
        "experiment_title": exp.definition.title if exp else session.experiment_id,
        "language_code": language_code,
        "language_name": LANGUAGE_NAMES.get(language_code, language_code),
        "telemetry_source": session.mode,
        "source_label": report.data_source_label,
        "device_id": session.device_id,
        "board_profile": latest.get("board_profile") if latest else (exp.definition.default_board_profile if exp else None),
        "firmware_version": latest.get("firmware_version") if latest else None,
        "sample_count": report.sample_count,
        "on_sample_count": session.on_sample_count,
        "measurements": {
            "led_output": latest["gpio"]["led_output"] if latest else None,
            "button_pressed": latest["gpio"]["button_pressed"] if latest else None,
            "pot_raw_adc": latest["analog"]["pot_raw"] if latest else None,
            "led_sense_mv": diagnosis.evidence.get("latest_sense_mv"),
            "median_current_ma": diagnosis.evidence.get("median_current_ma"),
            "shunt_ohms": diagnosis.evidence.get("shunt_ohms", 100.0),
            "series_limiter_ohms": exp.definition.series_limiter_ohms if exp else 470.0,
            "sample_age_seconds": diagnosis.evidence.get("age_seconds"),
            "window_sample_count": diagnosis.evidence.get("window_sample_count"),
        },
        "calibration_baseline": (
            {
                "healthy_current_ma": session.calibration.healthy_current_ma,
                "band_low_ma": session.calibration.band_low_ma,
                "band_high_ma": session.calibration.band_high_ma,
                "sample_count": session.calibration.sample_count,
            }
            if session.calibration
            else None
        ),
        "deterministic_diagnosis": {
            "state": diagnosis.state,
            "rule_code": diagnosis.rule_code,
            "severity": diagnosis.severity,
            "certainty": diagnosis.certainty,
            "message": diagnosis.message,
            "uncertainty_note": diagnosis.uncertainty_note,
            "requires_inspection": diagnosis.requires_inspection,
        },
        "safety_lockout_active": bool(session.safety_latch and session.safety_latch.over_limit_active),
        "permitted_proposals": list(ALLOWED_PROPOSAL_CODES),
    }
    return packet, diagnosis


def _deterministic_fallback_response(
    *,
    packet: dict[str, Any],
    diagnosis: DiagnosticResult,
    language_code: str,
    reason: str,
    pending_test: TestRunResponse | None = None,
    latency_ms: int = 0,
    request_id: str | None = None,
) -> TutorTurnResponse:
    m = packet["measurements"]
    current = m.get("median_current_ma")
    current_str = f"{current:.2f} mA" if isinstance(current, (int, float)) else "no live reading"
    age = m.get("sample_age_seconds")
    age_str = f"{age:.1f}s ago" if isinstance(age, (int, float)) else "unknown age"

    if diagnosis.state == "low_current":
        next_step = (
            "With LED output OFF, inspect the jumper connections and LED polarity (keep the 470-ohm resistor installed)."
        )
        proposed_code: TutorProposalCode | None = "CHECK_JUMPER"
        learning_point = "Near-zero shunt current indicates an open or non-conducting path, not one unique component fault."
    elif diagnosis.state == "over_limit":
        next_step = "Keep LED output OFF, verify no shorts exist, and confirm the 470-ohm resistor is in series."
        proposed_code = None
        learning_point = "Always limit LED current on a 3.3 V GPIO to protect both the LED and the ESP32."
    elif diagnosis.state == "healthy":
        next_step = "Record your verified baseline reading and compare it against a multimeter if available."
        proposed_code = "REPEAT_CURRENT_SAMPLE"
        learning_point = "A calibrated baseline turns raw shunt millivolts into meaningful pass/fail evidence."
    else:
        next_step = "Verify USB serial telemetry is advancing, then run a learner-confirmed LED test."
        proposed_code = "REPEAT_CURRENT_SAMPLE"
        learning_point = "Deterministic checks require fresh, advancing telemetry before diagnosing."

    if language_code == "te-IN":
        text = (
            f"Observed Fact: ({packet['source_label']}) ప్రస్తుతం {current_str} ({age_str}), నియమం {diagnosis.rule_code}. "
            f"Hypothesis: {diagnosis.uncertainty_note} "
            f"Next Check: {next_step} ({reason})"
        )
    else:
        text = (
            f"Observed Fact ({packet['source_label']}): {current_str} ({age_str}), rule {diagnosis.rule_code}. "
            f"Hypothesis: {diagnosis.uncertainty_note} "
            f"Next Check: {next_step}"
        )

    return TutorTurnResponse(
        response_text=text,
        evidence_summary=packet,
        certainty=diagnosis.certainty,
        next_step=next_step,
        test_code=proposed_code,
        pending_test=pending_test,
        learning_point=learning_point,
        request_id=request_id,
        model="deterministic-fallback",
        latency_ms=latency_ms,
        tool_calls_executed=[],
        fallback_used=True,
        fallback_reason=reason,
    )


def _parse_structured_reply(
    raw_content: str,
    *,
    fallback_diagnosis: DiagnosticResult,
    default_test_code: TutorProposalCode | None,
) -> tuple[str, str, str, TutorProposalCode | None, str]:
    """Conservatively parse JSON tutor response or fall back to plain text safely."""
    text = raw_content.strip()
    if text.startswith("```"):
        lines = [line for line in text.splitlines() if not line.strip().startswith("```")]
        text = "\n".join(lines).strip()

    try:
        data = json.loads(text)
    except Exception:
        return (
            raw_content.strip(),
            fallback_diagnosis.certainty,
            "Review the measured evidence and confirm the next safe check.",
            default_test_code,
            "Compare fresh shunt measurements before and after each circuit change.",
        )

    if not isinstance(data, dict):
        return (
            raw_content.strip(),
            fallback_diagnosis.certainty,
            "Review the measured evidence and confirm the next safe check.",
            default_test_code,
            "Compare fresh shunt measurements before and after each circuit change.",
        )

    # Never leak raw JSON back to the learner when response_text is blank/empty.
    raw_response_text = data.get("response_text")
    response_text = raw_response_text.strip() if isinstance(raw_response_text, str) else ""
    certainty = str(data.get("certainty") or fallback_diagnosis.certainty)
    if certainty not in ("confirmed", "likely", "unknown"):
        certainty = fallback_diagnosis.certainty
    next_step = str(data.get("next_step") or "Check the live telemetry and confirm the next safe test.").strip()
    raw_code = data.get("test_code")
    test_code: TutorProposalCode | None = default_test_code
    if raw_code in ALLOWED_PROPOSAL_CODES:
        test_code = raw_code
    elif raw_code is None:
        test_code = default_test_code
    learning_point = str(
        data.get("learning_point") or "Always separate observed measurements from fault hypotheses."
    ).strip()
    return response_text, certainty, next_step, test_code, learning_point


class TutorService:
    """Grounded tutoring orchestrator using Sarvam 105B V2 with strict read/propose-only tools."""

    def __init__(self, lab_service: LabService, sarvam_client: SarvamClient) -> None:
        self._lab_service = lab_service
        self._sarvam = sarvam_client

    async def handle_turn(
        self,
        *,
        session_id: UUID,
        user_message: str,
        language_code: str,
    ) -> TutorTurnResponse:
        start = time.monotonic()
        packet, diagnosis = _build_evidence_packet(
            lab_service=self._lab_service,
            session_id=session_id,
            language_code=language_code,
        )

        # Persist learner turn (text only, no raw audio).
        self._lab_service.add_chat_turn(
            session_id=session_id,
            role="user",
            text=user_message,
            language_code=language_code,
            sarvam_request_id=None,
        )

        recent_turns = self._lab_service.list_chat_turns(session_id, limit=6)
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "system",
                "content": f"Evidence Packet JSON (authoritative facts):\n{json.dumps(packet)}",
            },
        ]
        # Exclude the just-appended latest user turn from compact history; append cleanly below.
        for turn in recent_turns[:-1]:
            messages.append({"role": turn.role, "content": turn.text})
        messages.append({"role": "user", "content": user_message})

        executed_tools: list[str] = []
        pending_test: TestRunResponse | None = None
        proposed_code: TutorProposalCode | None = None

        try:
            first = await self._sarvam.chat_completions(
                messages=messages,
                tools=TUTOR_TOOLS,
                tool_choice="auto",
            )
            assistant_msg = first.message
            tool_calls = assistant_msg.get("tool_calls") or []
            final_result = first

            if isinstance(tool_calls, list) and tool_calls:
                # Bounded to one tool call per turn for predictable credit usage.
                call = tool_calls[0]
                if isinstance(call, dict):
                    fn = call.get("function") or {}
                    fn_name = str(fn.get("name") or "")
                    call_id = str(call.get("id") or "call_0")
                    raw_args = fn.get("arguments") or "{}"
                    try:
                        args = json.loads(raw_args) if isinstance(raw_args, str) else {}
                    except Exception:
                        args = {}

                    tool_output, created_pending, code = self._execute_allowlisted_tool(
                        session_id=session_id,
                        fn_name=fn_name,
                        args=args if isinstance(args, dict) else {},
                        packet=packet,
                    )
                    executed_tools.append(fn_name or "unknown_rejected")
                    if created_pending is not None:
                        pending_test = created_pending
                        proposed_code = code

                    followup_messages = [
                        *messages,
                        assistant_msg,
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": json.dumps(tool_output),
                        },
                    ]
                    final_result = await self._sarvam.chat_completions(
                        messages=followup_messages,
                        tools=TUTOR_TOOLS,
                        tool_choice="none",
                    )

            raw_content = str(final_result.message.get("content") or "").strip()
            if not raw_content:
                fallback = _deterministic_fallback_response(
                    packet=packet,
                    diagnosis=diagnosis,
                    language_code=language_code,
                    reason=(
                        f"Model returned an empty reply (finish_reason={final_result.finish_reason or 'unknown'}). "
                        "Showing deterministic evidence-based guidance instead."
                    ),
                    pending_test=pending_test,
                    latency_ms=int((time.monotonic() - start) * 1000),
                    request_id=final_result.request_id,
                )
                self._lab_service.add_chat_turn(
                    session_id=session_id,
                    role="assistant",
                    text=fallback.response_text,
                    language_code=language_code,
                    sarvam_request_id=final_result.request_id,
                )
                return fallback

            response_text, certainty, next_step, test_code, learning_point = _parse_structured_reply(
                raw_content,
                fallback_diagnosis=diagnosis,
                default_test_code=proposed_code,
            )
            if not response_text.strip():
                fallback = _deterministic_fallback_response(
                    packet=packet,
                    diagnosis=diagnosis,
                    language_code=language_code,
                    reason=(
                        "Model returned a blank response_text field. "
                        "Showing deterministic evidence-based guidance instead."
                    ),
                    pending_test=pending_test,
                    latency_ms=int((time.monotonic() - start) * 1000),
                    request_id=final_result.request_id,
                )
                self._lab_service.add_chat_turn(
                    session_id=session_id,
                    role="assistant",
                    text=fallback.response_text,
                    language_code=language_code,
                    sarvam_request_id=final_result.request_id,
                )
                return fallback

            self._lab_service.add_chat_turn(
                session_id=session_id,
                role="assistant",
                text=response_text,
                language_code=language_code,
                sarvam_request_id=final_result.request_id,
            )

            return TutorTurnResponse(
                response_text=response_text,
                evidence_summary=packet,
                certainty=certainty,  # type: ignore[arg-type]
                next_step=next_step,
                test_code=test_code,
                pending_test=pending_test,
                learning_point=learning_point,
                request_id=final_result.request_id,
                model=final_result.model,
                latency_ms=int((time.monotonic() - start) * 1000),
                tool_calls_executed=executed_tools,
                fallback_used=False,
            )
        except SarvamCreditsExhaustedError as exc:
            fallback = _deterministic_fallback_response(
                packet=packet,
                diagnosis=diagnosis,
                language_code=language_code,
                reason=str(exc),
                pending_test=pending_test,
                latency_ms=int((time.monotonic() - start) * 1000),
                request_id=exc.request_id,
            )
            self._lab_service.add_chat_turn(
                session_id=session_id,
                role="assistant",
                text=fallback.response_text,
                language_code=language_code,
                sarvam_request_id=exc.request_id,
            )
            return fallback
        except (SarvamConfigError, SarvamError) as exc:
            fallback = _deterministic_fallback_response(
                packet=packet,
                diagnosis=diagnosis,
                language_code=language_code,
                reason=str(exc),
                pending_test=pending_test,
                latency_ms=int((time.monotonic() - start) * 1000),
                request_id=exc.request_id,
            )
            self._lab_service.add_chat_turn(
                session_id=session_id,
                role="assistant",
                text=fallback.response_text,
                language_code=language_code,
                sarvam_request_id=exc.request_id,
            )
            return fallback

    def _execute_allowlisted_tool(
        self,
        *,
        session_id: UUID,
        fn_name: str,
        args: dict[str, Any],
        packet: dict[str, Any],
    ) -> tuple[dict[str, Any], TestRunResponse | None, TutorProposalCode | None]:
        if fn_name == "get_experiment_state":
            return (
                {
                    "experiment_id": packet["experiment_id"],
                    "telemetry_source": packet["telemetry_source"],
                    "calibration_baseline": packet["calibration_baseline"],
                    "safety_lockout_active": packet["safety_lockout_active"],
                },
                None,
                None,
            )
        if fn_name == "get_latest_measurements":
            return (
                {
                    "measurements": packet["measurements"],
                    "deterministic_diagnosis": packet["deterministic_diagnosis"],
                },
                None,
                None,
            )
        if fn_name == "explain_rule":
            code = str(args.get("rule_code") or "")
            if code not in RULE_EXPLANATIONS:
                return ({"error": f"Unknown rule_code '{code}'."}, None, None)
            return ({"rule_code": code, "explanation": RULE_EXPLANATIONS[code]}, None, None)
        if fn_name == "propose_next_test":
            test_code = str(args.get("test_code") or "")
            if test_code not in ALLOWED_PROPOSAL_CODES:
                return (
                    {
                        "error": (
                            f"Rejected disallowed test_code '{test_code}'. "
                            f"Allowed: {list(ALLOWED_PROPOSAL_CODES)}."
                        )
                    },
                    None,
                    None,
                )
            reason = str(args.get("reason") or "Suggested safe diagnostic check.").strip()[:400]
            # Creates a PENDING suggestion only; never executes hardware commands.
            pending = self._lab_service.propose_test(
                session_id,
                ProposeTestRequest(
                    test_code=test_code,  # type: ignore[arg-type]
                    reason=reason,
                    requested_by="assistant",
                ),
            )
            return (
                {
                    "status": "pending_learner_confirmation",
                    "test_id": str(pending.id),
                    "test_code": pending.test_code,
                    "note": "No hardware command was executed.",
                },
                pending,
                test_code,  # type: ignore[return-value]
            )
        return (
            {"error": f"Tool '{fn_name}' is not allow-listed and was rejected."},
            None,
            None,
        )
