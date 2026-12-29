from __future__ import annotations

import math
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

SessionMode = Literal["physical", "simulation"]
SessionLocale = Literal[
    "en-IN",
    "hi-IN",
    "bn-IN",
    "gu-IN",
    "kn-IN",
    "ml-IN",
    "mr-IN",
    "od-IN",
    "pa-IN",
    "ta-IN",
    "te-IN",
]
SessionStatus = Literal["created", "active", "completed"]

DiagnosticState = Literal[
    "output_off",
    "calibrating",
    "healthy",
    "low_current",
    "over_limit",
    "stale",
    "unknown",
]

DiagnosticRuleCode = Literal[
    "DEVICE_OFFLINE",
    "TELEMETRY_STALE",
    "LED_OUTPUT_OFF",
    "CALIBRATING",
    "LED_PATH_OK",
    "LED_NO_CURRENT",
    "LED_OVER_CURRENT",
    "SENSOR_INVALID",
]

DiagnosticSeverity = Literal["inactive", "info", "pass", "warning", "critical", "unknown"]
CertaintyLevel = Literal["confirmed", "likely", "unknown"]

AllowedTestCode = Literal[
    "SET_LED_ON",
    "SET_LED_OFF",
    "CHECK_LED_POLARITY",
    "CHECK_JUMPER",
    "REPEAT_CURRENT_SAMPLE",
]

TestRunStatus = Literal["pending", "approved", "cancelled", "blocked"]


class HealthResponse(BaseModel):
    status: Literal["ok"]
    service: str
    version: str
    database: Literal["ok", "error"]
    sarvam_key_configured: bool
    phase: str = "phase-6-virtual-simulator"


class ExperimentDefinition(BaseModel):
    title: str
    summary: str
    default_board_profile: str
    serial_baud: int
    shunt_ohms: float
    series_limiter_ohms: float
    logic_voltage: float
    pins: dict[str, str]
    safety_notes: list[str]


class ExperimentSummary(BaseModel):
    id: str
    code: str
    version: str
    definition: ExperimentDefinition


class SessionCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    experiment_id: str = Field(min_length=1, max_length=80)
    mode: SessionMode
    locale: SessionLocale = "en-IN"
    device_id: str | None = Field(default=None, min_length=1, max_length=80)

    @field_validator("experiment_id", "device_id")
    @classmethod
    def strip_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("must not be blank")
        return cleaned


class CalibrationRecord(BaseModel):
    healthy_current_ma: float
    band_low_ma: float
    band_high_ma: float
    no_current_threshold_ma: float
    over_limit_ma: float
    tolerance_pct: float
    shunt_ohms: float
    sample_count: int
    calibrated_at: datetime


class SafetyLatch(BaseModel):
    over_limit_active: bool
    reason: str
    triggered_at: datetime
    acknowledged_at: datetime | None = None


class SessionResponse(BaseModel):
    id: UUID
    experiment_id: str
    device_id: str | None
    mode: SessionMode
    locale: SessionLocale
    status: SessionStatus
    calibration: CalibrationRecord | None
    safety_latch: SafetyLatch | None = None
    on_sample_count: int = 0
    calibration_required_samples: int = 20
    started_at: datetime
    ended_at: datetime | None


class TelemetryGpio(BaseModel):
    model_config = ConfigDict(extra="forbid")

    led_output: bool
    button_pressed: bool


class TelemetryAnalog(BaseModel):
    model_config = ConfigDict(extra="forbid")

    led_sense_raw: int = Field(ge=0, le=4095)
    led_sense_mv: float = Field(ge=0, le=3300)
    pot_raw: int = Field(ge=0, le=4095)

    @field_validator("led_sense_mv")
    @classmethod
    def ensure_finite_mv(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("led_sense_mv must be finite")
        return value


class TelemetryDerived(BaseModel):
    model_config = ConfigDict(extra="forbid")

    led_current_ma: float = Field(ge=0, le=100)

    @field_validator("led_current_ma")
    @classmethod
    def ensure_finite_current(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("led_current_ma must be finite")
        return value


class TelemetryV1(BaseModel):
    """Strict mirror of schemas/telemetry.schema.json."""

    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0"]
    type: Literal["telemetry"]
    source: SessionMode
    device_id: str = Field(min_length=1, max_length=80)
    firmware_version: str = Field(min_length=1, max_length=40)
    board_profile: str = Field(min_length=1, max_length=80)
    sequence: int = Field(ge=0)
    timestamp_ms: int = Field(ge=0)
    gpio: TelemetryGpio
    analog: TelemetryAnalog
    derived: TelemetryDerived

    @field_validator("device_id", "firmware_version", "board_profile")
    @classmethod
    def ensure_non_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("must not be blank")
        return cleaned


class DiagnosticResult(BaseModel):
    state: DiagnosticState
    rule_code: DiagnosticRuleCode
    severity: DiagnosticSeverity
    certainty: CertaintyLevel
    message: str
    uncertainty_note: str
    evidence: dict[str, Any]
    recommended_safety_action: Literal["SET_LED_OFF"] | None = None
    requires_inspection: bool = False
    evaluated_at: datetime


class TelemetryIngestResponse(BaseModel):
    accepted: bool
    duplicate_or_out_of_order: bool
    reason: str | None = None
    sequence: int
    source: SessionMode
    device_id: str
    observed_at: datetime
    computed_current_ma: float
    client_current_ma: float
    current_discrepancy_ma: float
    on_sample_count: int
    calibration_required_samples: int
    diagnosis: DiagnosticResult
    safety_action: Literal["SET_LED_OFF"] | None = None


class CalibrateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tolerance_pct: float = Field(default=0.35, gt=0.05, le=0.8)
    min_samples: int = Field(default=20, ge=20, le=200)


class ProposeTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    test_code: AllowedTestCode
    reason: str = Field(min_length=1, max_length=400)
    requested_by: Literal["learner", "rule_engine", "assistant"] = "learner"


class HardwareCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["command"] = "command"
    id: str
    action: Literal["ping", "set_led"]
    value: bool | None = None


class TestRunResponse(BaseModel):
    id: UUID
    session_id: UUID
    test_code: AllowedTestCode
    reason: str
    requested_by: str
    status: TestRunStatus
    command: HardwareCommand | None = None
    created_at: datetime
    approved_at: datetime | None = None


class SafetyAcknowledgeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    inspected_output_off: bool
    confirmed_470_ohm_present: bool

    @field_validator("inspected_output_off", "confirmed_470_ohm_present")
    @classmethod
    def must_be_true(cls, value: bool) -> bool:
        if not value:
            raise ValueError("Visual inspection confirmation is required before retesting.")
        return value


class SessionReportResponse(BaseModel):
    session: SessionResponse
    sample_count: int
    latest_telemetry: dict[str, Any] | None
    latest_diagnosis: DiagnosticResult | None
    calibration: CalibrationRecord | None
    diagnostic_history: list[dict[str, Any]]
    test_runs: list[TestRunResponse]
    data_source_label: Literal["PHYSICAL DEVICE", "SIMULATION"]


TutorProposalCode = Literal[
    "CHECK_LED_POLARITY",
    "CHECK_JUMPER",
    "REPEAT_CURRENT_SAMPLE",
]


class TranscribeResponse(BaseModel):
    request_id: str | None
    transcript: str
    language_code: str | None
    language_probability: float | None = None
    mode: Literal["codemix", "transcribe"]
    model: str
    latency_ms: int


class TutorTurnRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str = Field(min_length=1, max_length=1500)
    language_code: SessionLocale = "en-IN"

    @field_validator("message")
    @classmethod
    def strip_message(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("message must not be blank")
        return cleaned


class TutorTurnResponse(BaseModel):
    response_text: str
    evidence_summary: dict[str, Any]
    certainty: CertaintyLevel
    next_step: str
    test_code: TutorProposalCode | None = None
    pending_test: TestRunResponse | None = None
    learning_point: str
    request_id: str | None = None
    model: str
    latency_ms: int
    tool_calls_executed: list[str] = Field(default_factory=list)
    fallback_used: bool = False
    fallback_reason: str | None = None


class SpeechRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=2500)
    language_code: SessionLocale = "en-IN"

    @field_validator("text")
    @classmethod
    def strip_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("text must not be blank")
        return cleaned


class SpeechResponse(BaseModel):
    request_id: str | None
    audio_base64: str
    mime_type: Literal["audio/wav"] = "audio/wav"
    model: str
    speaker: str
    language_code: SessionLocale
    latency_ms: int


class ChatTurnRecord(BaseModel):
    id: int
    session_id: UUID
    role: Literal["user", "assistant"]
    text: str
    language_code: str
    sarvam_request_id: str | None
    created_at: datetime


SimulatorScenarioId = Literal[
    "healthy_led_path",
    "open_led_path",
    "restored_led_path",
]


class SimulatorScenarioInfo(BaseModel):
    id: SimulatorScenarioId
    label: str
    description: str


class SimulatorStepRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scenario_id: SimulatorScenarioId
    led_output: bool = True
    count: int = Field(default=1, ge=1, le=25)


class SimulatorResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scenario_id: SimulatorScenarioId = "healthy_led_path"
    clear_calibration: bool = False


class SimulatorStepResponse(BaseModel):
    scenario_id: SimulatorScenarioId
    emitted_count: int
    last_frame: TelemetryV1
    last_ingest: TelemetryIngestResponse
