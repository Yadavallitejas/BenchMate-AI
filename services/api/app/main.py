from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware

from app.config import Settings
from app.db import init_db
from app.repository import LabRepository
from app.schemas import (
    ExperimentSummary,
    HealthResponse,
    SessionCreateRequest,
    SessionResponse,
)
from app.service import LabService, ResourceNotFoundError


def get_service(request: Request) -> LabService:
    return request.app.state.lab_service


def create_app(settings: Settings | None = None) -> FastAPI:
    app_settings = settings or Settings()
    sqlite_path = app_settings.sqlite_path
    repository = LabRepository(sqlite_path)
    lab_service = LabService(app_settings, repository)

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI) -> AsyncIterator[None]:
        init_db(sqlite_path)
        yield

    application = FastAPI(
        title=app_settings.app_name,
        version=app_settings.app_version,
        lifespan=lifespan,
    )
    application.state.settings = app_settings
    application.state.lab_service = lab_service

    application.add_middleware(
        CORSMiddleware,
        allow_origins=app_settings.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type"],
    )

    @application.get("/api/v1/health", response_model=HealthResponse, tags=["system"])
    def get_health(service: LabService = Depends(get_service)) -> HealthResponse:
        return service.health()

    @application.get("/api/v1/experiments", response_model=list[ExperimentSummary], tags=["experiments"])
    def list_experiments(service: LabService = Depends(get_service)) -> list[ExperimentSummary]:
        return service.list_experiments()

    @application.post(
        "/api/v1/sessions",
        response_model=SessionResponse,
        status_code=status.HTTP_201_CREATED,
        tags=["sessions"],
    )
    def create_session(
        payload: SessionCreateRequest,
        service: LabService = Depends(get_service),
    ) -> SessionResponse:
        try:
            return service.create_session(payload)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    @application.get("/api/v1/sessions/{session_id}", response_model=SessionResponse, tags=["sessions"])
    def get_session(
        session_id: UUID,
        service: LabService = Depends(get_service),
    ) -> SessionResponse:
        try:
            return service.get_session(session_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    return application


app = create_app()
