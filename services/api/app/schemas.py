from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

SessionMode = Literal["physical", "simulation"]
SessionLocale = Literal["en-IN", "te-IN"]
SessionStatus = Literal["created", "active", "completed"]


class HealthResponse(BaseModel):
    status: Literal["ok"]
    service: str
    version: str
    database: Literal["ok", "error"]
    sarvam_key_configured: bool
    phase: str = "phase-1-skeleton"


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


class SessionResponse(BaseModel):
    id: UUID
    experiment_id: str
    device_id: str | None
    mode: SessionMode
    locale: SessionLocale
    status: SessionStatus
    calibration: dict[str, Any] | None
    started_at: datetime
    ended_at: datetime | None
