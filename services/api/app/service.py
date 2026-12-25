from __future__ import annotations

from uuid import UUID, uuid4

from app.config import Settings
from app.repository import LabRepository
from app.schemas import (
    ExperimentSummary,
    HealthResponse,
    SessionCreateRequest,
    SessionResponse,
)


class ResourceNotFoundError(Exception):
    """Raised when a requested experiment or session does not exist."""


class LabService:
    """Application service coordinating health checks, experiments, and sessions."""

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
        return SessionResponse.model_validate(record)
