from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
from uuid import UUID, uuid4

from app.config import Settings
from app.diagnostics import (
    DEFAULT_MIN_CALIBRATION_SAMPLES,
    DEFAULT_ROLLING_WINDOW_SIZE,
    DEFAULT_SHUNT_OHMS,
    CalibrationError,
    DiagnosticSample,
    build_allowlisted_command,
    calibrate_baseline,
    compute_current_ma,
    evaluate_diagnosis,
)
from app.repository import LabRepository
from app.schemas import (
    CalibrateRequest,
    CalibrationRecord,
    ChatTurnRecord,
    DiagnosticResult,
    ExperimentSummary,
    HealthResponse,
    ProposeTestRequest,
    SafetyAcknowledgeRequest,
    SafetyLatch,
    SessionCreateRequest,
    SessionReportResponse,
    SessionResponse,
    SimulatorResetRequest,
    SimulatorScenarioInfo,
    SimulatorStepRequest,
    SimulatorStepResponse,
    TelemetryIngestResponse,
    TelemetryV1,
    TestRunResponse,
)
from app.simulator import SIMULATOR_DEVICE_ID, build_simulated_frame, list_scenarios


class ResourceNotFoundError(Exception):
    """Raised when a requested experiment, session, or test run does not exist."""


class SessionConflictError(Exception):
    """Raised when telemetry source/device conflicts with an active session or safety latch blocks action."""


class LabService:
    """Application service coordinating sessions, telemetry validation, calibration, diagnostics, and tests."""

    def __init__(self, settings: Settings, repository: LabRepository) -> None:
        self._settings = settings
        self._repository = repository

    def health(self) -> HealthResponse:
        db_ok = self._repository.ping()
        return HealthResponse(
            status="ok",
            service=self._settings.app_name,
            version=self._settings.app_version,
            database="ok" if db_ok else "error",
            sarvam_key_configured=self._settings.sarvam_key_configured,
        )

    def list_experiments(self) -> list[ExperimentSummary]:
        records = self._repository.list_experiments()
        return [ExperimentSummary.model_validate(item) for item in records]

    def create_session(self, payload: SessionCreateRequest) -> SessionResponse:
        experiment = self._repository.get_experiment(payload.experiment_id)
        if experiment is None:
            raise ResourceNotFoundError(f"Experiment '{payload.experiment_id}' was not found.")

        record = self._repository.create_session(
            session_id=uuid4(),
            experiment_id=payload.experiment_id,
            mode=payload.mode,
            locale=payload.locale,
            device_id=payload.device_id,
        )
        return SessionResponse.model_validate(record)

    def get_session(self, session_id: UUID) -> SessionResponse:
        record = self._repository.get_session(session_id)
        if record is None:
            raise ResourceNotFoundError(f"Session '{session_id}' was not found.")
        record["on_sample_count"] = self._repository.count_on_samples(session_id)
        record["calibration_required_samples"] = DEFAULT_MIN_CALIBRATION_SAMPLES
        return SessionResponse.model_validate(record)

    def _get_shunt_ohms(self, experiment_id: str) -> float:
        experiment = self._repository.get_experiment(experiment_id)
        if experiment is None:
            return DEFAULT_SHUNT_OHMS
        return float(experiment["definition"].get("shunt_ohms", DEFAULT_SHUNT_OHMS))

    def _to_diagnostic_samples(self, rows: list[dict[str, Any]]) -> list[DiagnosticSample]:
        return [
            DiagnosticSample(
                sequence=row["sequence"],
                led_output=row["led_output"],
                led_sense_mv=row["led_sense_mv"],
                computed_current_ma=row["computed_current_ma"],
                observed_at=row["observed_at"],
            )
            for row in rows
        ]

    def ingest_telemetry(
        self,
        session_id: UUID,
        frame: TelemetryV1,
        *,
        observed_at: datetime | None = None,
    ) -> TelemetryIngestResponse:
        session = self.get_session(session_id)
        now = observed_at or datetime.now(timezone.utc)

        if session.status == "completed":
            raise SessionConflictError(
                "Session has ended. Start a new session before sending telemetry."
            )

        # Enforce active-session source lock.
        if frame.source != session.mode:
            raise SessionConflictError(
                f"Source mismatch: session expects '{session.mode}' telemetry, received '{frame.source}'."
            )

        # Prevent simulator device ID from ever entering a physical session and vice versa.
        if session.mode == "physical" and frame.device_id == SIMULATOR_DEVICE_ID:
            raise SessionConflictError(
                "Simulator device ID cannot be ingested into a physical session."
            )
        if session.mode == "simulation" and not frame.device_id.startswith("sim-"):
            raise SessionConflictError(
                "Physical device IDs cannot be reused inside a simulation session."
            )

        # Enforce device binding per session.
        if session.device_id is not None and frame.device_id != session.device_id:
            raise SessionConflictError(
                f"Device mismatch: session is bound to '{session.device_id}', received '{frame.device_id}'."
            )

        shunt_ohms = self._get_shunt_ohms(session.experiment_id)
        # Recompute current authoritatively on the backend; do not trust client-supplied derived current.
        computed_current = compute_current_ma(frame.analog.led_sense_mv, shunt_ohms)
        client_current = round(float(frame.derived.led_current_ma), 4)
        discrepancy = round(abs(computed_current - client_current), 4)

        last_seq = self._repository.get_last_sequence(session_id)
        if last_seq is not None and frame.sequence <= last_seq:
            recent_rows = self._repository.get_recent_telemetry(session_id, limit=DEFAULT_ROLLING_WINDOW_SIZE)
            diagnosis = evaluate_diagnosis(
                self._to_diagnostic_samples(recent_rows),
                calibration=session.calibration,
                shunt_ohms=shunt_ohms,
                now=now,
                client_current_discrepancy_ma=discrepancy,
                enforce_staleness=(session.mode == "physical"),
            )
            return TelemetryIngestResponse(
                accepted=False,
                duplicate_or_out_of_order=True,
                reason=f"Sequence {frame.sequence} is duplicate or out of order (last accepted: {last_seq}).",
                sequence=frame.sequence,
                source=frame.source,
                device_id=frame.device_id,
                observed_at=now,
                computed_current_ma=computed_current,
                client_current_ma=client_current,
                current_discrepancy_ma=discrepancy,
                on_sample_count=self._repository.count_on_samples(session_id),
                calibration_required_samples=DEFAULT_MIN_CALIBRATION_SAMPLES,
                diagnosis=diagnosis,
                safety_action=diagnosis.recommended_safety_action,
            )

        # Bind device & persist advancing frame.
        self._repository.bind_session_device_and_activate(
            session_id=session_id,
            device_id=frame.device_id,
            board_profile=frame.board_profile,
            firmware_version=frame.firmware_version,
            seen_at=now,
        )
        self._repository.insert_telemetry_sample(
            session_id=session_id,
            sequence=frame.sequence,
            source=frame.source,
            device_id=frame.device_id,
            led_output=frame.gpio.led_output,
            led_sense_mv=frame.analog.led_sense_mv,
            computed_current_ma=computed_current,
            payload=frame.model_dump(mode="json"),
            observed_at=now,
        )

        recent_rows = self._repository.get_recent_telemetry(session_id, limit=DEFAULT_ROLLING_WINDOW_SIZE)
        diagnosis = evaluate_diagnosis(
            self._to_diagnostic_samples(recent_rows),
            calibration=session.calibration,
            shunt_ohms=shunt_ohms,
            now=now,
            client_current_discrepancy_ma=discrepancy,
            enforce_staleness=(session.mode == "physical"),
        )

        # Persist diagnostic transitions (always log critical over_limit).
        previous = self._repository.get_latest_diagnostic_rule(session_id)
        if previous != (diagnosis.state, diagnosis.rule_code) or diagnosis.state == "over_limit":
            self._repository.insert_diagnostic_event(
                session_id=session_id,
                state=diagnosis.state,
                rule_code=diagnosis.rule_code,
                severity=diagnosis.severity,
                evidence=diagnosis.evidence,
                certainty=diagnosis.certainty,
                message=diagnosis.message,
                created_at=now,
            )

        # Latch safety lockout on over-limit until explicit learner visual inspection.
        if diagnosis.state == "over_limit":
            latch = SafetyLatch(
                over_limit_active=True,
                reason=diagnosis.message,
                triggered_at=now,
            )
            self._repository.save_safety_latch(session_id, latch.model_dump(mode="json"))

        return TelemetryIngestResponse(
            accepted=True,
            duplicate_or_out_of_order=False,
            sequence=frame.sequence,
            source=frame.source,
            device_id=frame.device_id,
            observed_at=now,
            computed_current_ma=computed_current,
            client_current_ma=client_current,
            current_discrepancy_ma=discrepancy,
            on_sample_count=self._repository.count_on_samples(session_id),
            calibration_required_samples=DEFAULT_MIN_CALIBRATION_SAMPLES,
            diagnosis=diagnosis,
            safety_action=diagnosis.recommended_safety_action,
        )

    def get_diagnosis(self, session_id: UUID, *, now: datetime | None = None) -> DiagnosticResult:
        session = self.get_session(session_id)
        shunt_ohms = self._get_shunt_ohms(session.experiment_id)
        recent_rows = self._repository.get_recent_telemetry(session_id, limit=DEFAULT_ROLLING_WINDOW_SIZE)
        # Physical sessions enforce the strict 2-second live-stream staleness timeout.
        # Simulation sessions emit discrete bursts, so they evaluate the latest simulated burst directly.
        return evaluate_diagnosis(
            self._to_diagnostic_samples(recent_rows),
            calibration=session.calibration,
            shunt_ohms=shunt_ohms,
            now=now,
            enforce_staleness=(session.mode == "physical"),
        )

    def calibrate_session(self, session_id: UUID, payload: CalibrateRequest) -> CalibrationRecord:
        session = self.get_session(session_id)
        shunt_ohms = self._get_shunt_ohms(session.experiment_id)
        on_currents = self._repository.get_recent_on_currents(session_id, limit=payload.min_samples)
        try:
            calibration = calibrate_baseline(
                on_currents,
                shunt_ohms=shunt_ohms,
                min_samples=payload.min_samples,
                tolerance_pct=payload.tolerance_pct,
            )
        except CalibrationError as exc:
            raise SessionConflictError(str(exc)) from exc

        self._repository.save_calibration(session_id, calibration.model_dump(mode="json"))
        return calibration

    def propose_test(self, session_id: UUID, payload: ProposeTestRequest) -> TestRunResponse:
        self.get_session(session_id)
        record = self._repository.create_test_run(
            test_id=uuid4(),
            session_id=session_id,
            test_code=payload.test_code,
            reason=payload.reason,
            requested_by=payload.requested_by,
        )
        return TestRunResponse.model_validate(record)

    def list_test_runs(self, session_id: UUID) -> list[TestRunResponse]:
        self.get_session(session_id)
        return [TestRunResponse.model_validate(row) for row in self._repository.list_test_runs(session_id)]

    def approve_test(self, session_id: UUID, test_id: UUID) -> TestRunResponse:
        session = self.get_session(session_id)
        existing = self._repository.get_test_run(session_id, test_id)
        if existing is None:
            raise ResourceNotFoundError(f"Test run '{test_id}' was not found for session '{session_id}'.")
        if existing["status"] != "pending":
            raise SessionConflictError(
                f"Test run '{test_id}' cannot be approved because its status is '{existing['status']}'."
            )

        test_code = existing["test_code"]
        if test_code == "SET_LED_ON" and session.safety_latch and session.safety_latch.over_limit_active:
            raise SessionConflictError(
                "SET_LED_ON is blocked after an over-limit event. Turn LED output OFF, "
                "visually inspect wiring (confirm 470-ohm resistor is installed), and acknowledge inspection first."
            )

        now = datetime.now(timezone.utc)
        command = build_allowlisted_command(test_code, f"cmd-{str(test_id)[:8]}")
        updated = self._repository.update_test_run_status(
            session_id=session_id,
            test_id=test_id,
            status="approved",
            command=command.model_dump(exclude_none=True) if command is not None else None,
            approved_at=now,
        )
        assert updated is not None
        return TestRunResponse.model_validate(updated)

    def cancel_test(self, session_id: UUID, test_id: UUID) -> TestRunResponse:
        self.get_session(session_id)
        existing = self._repository.get_test_run(session_id, test_id)
        if existing is None:
            raise ResourceNotFoundError(f"Test run '{test_id}' was not found for session '{session_id}'.")
        if existing["status"] != "pending":
            raise SessionConflictError(
                f"Test run '{test_id}' cannot be cancelled because its status is '{existing['status']}'."
            )
        updated = self._repository.update_test_run_status(
            session_id=session_id,
            test_id=test_id,
            status="cancelled",
        )
        assert updated is not None
        return TestRunResponse.model_validate(updated)

    def acknowledge_safety_inspection(
        self,
        session_id: UUID,
        payload: SafetyAcknowledgeRequest,
    ) -> SessionResponse:
        session = self.get_session(session_id)
        _ = payload  # Validated True flags via Pydantic.
        if session.safety_latch is not None:
            cleared = SafetyLatch(
                over_limit_active=False,
                reason=session.safety_latch.reason,
                triggered_at=session.safety_latch.triggered_at,
                acknowledged_at=datetime.now(timezone.utc),
            )
            self._repository.save_safety_latch(session_id, cleared.model_dump(mode="json"))
        return self.get_session(session_id)

    def get_report(self, session_id: UUID) -> SessionReportResponse:
        session = self.get_session(session_id)
        recent = self._repository.get_recent_telemetry(session_id, limit=DEFAULT_ROLLING_WINDOW_SIZE)
        latest_telemetry = recent[-1]["payload"] if recent else None
        latest_diagnosis = self.get_diagnosis(session_id) if recent else None
        return SessionReportResponse(
            session=session,
            sample_count=self._repository.count_telemetry_samples(session_id),
            latest_telemetry=latest_telemetry,
            latest_diagnosis=latest_diagnosis,
            calibration=session.calibration,
            diagnostic_history=self._repository.get_diagnostic_history(session_id),
            test_runs=self.list_test_runs(session_id),
            data_source_label="PHYSICAL DEVICE" if session.mode == "physical" else "SIMULATION",
        )

    def add_chat_turn(
        self,
        *,
        session_id: UUID,
        role: str,
        text: str,
        language_code: str,
        sarvam_request_id: str | None,
    ) -> ChatTurnRecord:
        record = self._repository.insert_chat_turn(
            session_id=session_id,
            role=role,
            text=text,
            language_code=language_code,
            sarvam_request_id=sarvam_request_id,
        )
        return ChatTurnRecord.model_validate(record)

    def list_chat_turns(self, session_id: UUID, limit: int = 20) -> list[ChatTurnRecord]:
        self.get_session(session_id)
        return [
            ChatTurnRecord.model_validate(row)
            for row in self._repository.list_chat_turns(session_id, limit=limit)
        ]

    def end_session(self, session_id: UUID) -> SessionResponse:
        session = self.get_session(session_id)
        if session.status != "completed":
            self._repository.end_session(session_id, datetime.now(timezone.utc))
        return self.get_session(session_id)

    def list_simulator_scenarios(self) -> list[SimulatorScenarioInfo]:
        return [SimulatorScenarioInfo.model_validate(s) for s in list_scenarios()]

    def reset_simulator(self, session_id: UUID, payload: SimulatorResetRequest) -> SessionResponse:
        session = self.get_session(session_id)
        if session.mode != "simulation":
            raise SessionConflictError("Simulator reset is only allowed on simulation sessions.")
        if session.status == "completed":
            raise SessionConflictError("Cannot reset a completed session. Start a new simulation session.")
        if payload.clear_calibration:
            self._repository.save_calibration(session_id, None)
        return self.get_session(session_id)

    def step_simulator(self, session_id: UUID, payload: SimulatorStepRequest) -> SimulatorStepResponse:
        session = self.get_session(session_id)
        if session.mode != "simulation":
            raise SessionConflictError(
                "Simulator frames cannot be emitted into a physical session. End the session first."
            )
        if session.status == "completed":
            raise SessionConflictError(
                "Session has ended. Start a new simulation session to run scenarios."
            )

        last_seq = self._repository.get_last_sequence(session_id)
        next_seq = 1 if last_seq is None else last_seq + 1
        last_frame: TelemetryV1 | None = None
        last_ingest: TelemetryIngestResponse | None = None

        for step in range(payload.count):
            frame = build_simulated_frame(
                scenario_id=payload.scenario_id,
                sequence=next_seq + step,
                step_index=step,
                led_output=payload.led_output,
            )
            last_frame = frame
            last_ingest = self.ingest_telemetry(session_id, frame)

        assert last_frame is not None and last_ingest is not None
        return SimulatorStepResponse(
            scenario_id=payload.scenario_id,
            emitted_count=payload.count,
            last_frame=last_frame,
            last_ingest=last_ingest,
        )
