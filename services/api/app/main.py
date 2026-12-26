from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.middleware.cors import CORSMiddleware

from app.config import Settings
from app.db import init_db
from app.repository import LabRepository
from app.sarvam import (
    MAX_AUDIO_DURATION_SECONDS,
    SarvamAuthError,
    SarvamBadRequestError,
    SarvamClient,
    SarvamConfigError,
    SarvamCreditsExhaustedError,
    SarvamRateLimitError,
    SarvamUnavailableError,
    SarvamUpstreamError,
)
from app.schemas import (
    CalibrateRequest,
    CalibrationRecord,
    ChatTurnRecord,
    DiagnosticResult,
    ExperimentSummary,
    HealthResponse,
    ProposeTestRequest,
    SafetyAcknowledgeRequest,
    SessionCreateRequest,
    SessionReportResponse,
    SessionResponse,
    SimulatorResetRequest,
    SimulatorScenarioInfo,
    SimulatorStepRequest,
    SimulatorStepResponse,
    SpeechRequest,
    SpeechResponse,
    TelemetryIngestResponse,
    TelemetryV1,
    TestRunResponse,
    TranscribeResponse,
    TutorTurnRequest,
    TutorTurnResponse,
)
from app.service import LabService, ResourceNotFoundError, SessionConflictError
from app.tutor import TutorService
from app.ws import SessionEventHub


def get_service(request: Request) -> LabService:
    return request.app.state.lab_service


def get_hub(request: Request) -> SessionEventHub:
    return request.app.state.event_hub


def get_sarvam(request: Request) -> SarvamClient:
    return request.app.state.sarvam_client


def get_tutor(request: Request) -> TutorService:
    return request.app.state.tutor_service


def _sarvam_http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, (SarvamBadRequestError, SarvamConfigError)):
        return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    if isinstance(exc, SarvamAuthError):
        return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    if isinstance(exc, SarvamCreditsExhaustedError):
        return HTTPException(status_code=status.HTTP_402_PAYMENT_REQUIRED, detail=str(exc))
    if isinstance(exc, SarvamRateLimitError):
        return HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc))
    if isinstance(exc, SarvamUnavailableError):
        return HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc))
    return HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc))


def create_app(
    settings: Settings | None = None,
    *,
    sarvam_client: SarvamClient | None = None,
) -> FastAPI:
    app_settings = settings or Settings()
    sqlite_path = app_settings.sqlite_path
    repository = LabRepository(sqlite_path)
    lab_service = LabService(app_settings, repository)
    event_hub = SessionEventHub()
    client = sarvam_client or SarvamClient(app_settings)
    tutor_service = TutorService(lab_service, client)

    @asynccontextmanager
    async def lifespan(_app_instance: FastAPI) -> AsyncIterator[None]:
        init_db(sqlite_path)
        yield

    application = FastAPI(
        title=app_settings.app_name,
        version=app_settings.app_version,
        lifespan=lifespan,
    )
    application.state.settings = app_settings
    application.state.lab_service = lab_service
    application.state.event_hub = event_hub
    application.state.sarvam_client = client
    application.state.tutor_service = tutor_service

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

    @application.post("/api/v1/sessions/{session_id}/end", response_model=SessionResponse, tags=["sessions"])
    async def end_session(
        session_id: UUID,
        service: LabService = Depends(get_service),
        hub: SessionEventHub = Depends(get_hub),
    ) -> SessionResponse:
        try:
            ended = service.end_session(session_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        await hub.broadcast(session_id, {"event": "session_ended", "data": ended.model_dump(mode="json")})
        return ended

    @application.get(
        "/api/v1/simulator/scenarios",
        response_model=list[SimulatorScenarioInfo],
        tags=["simulator"],
    )
    def list_simulator_scenarios(
        service: LabService = Depends(get_service),
    ) -> list[SimulatorScenarioInfo]:
        return service.list_simulator_scenarios()

    @application.post(
        "/api/v1/sessions/{session_id}/simulator/step",
        response_model=SimulatorStepResponse,
        tags=["simulator"],
    )
    async def step_simulator(
        session_id: UUID,
        payload: SimulatorStepRequest,
        service: LabService = Depends(get_service),
        hub: SessionEventHub = Depends(get_hub),
    ) -> SimulatorStepResponse:
        try:
            result = service.step_simulator(session_id, payload)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except SessionConflictError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        await hub.broadcast(
            session_id,
            {
                "event": "telemetry",
                "data": result.last_ingest.model_dump(mode="json"),
                "frame": result.last_frame.model_dump(mode="json"),
            },
        )
        return result

    @application.post(
        "/api/v1/sessions/{session_id}/simulator/reset",
        response_model=SessionResponse,
        tags=["simulator"],
    )
    async def reset_simulator(
        session_id: UUID,
        payload: SimulatorResetRequest,
        service: LabService = Depends(get_service),
        hub: SessionEventHub = Depends(get_hub),
    ) -> SessionResponse:
        try:
            updated = service.reset_simulator(session_id, payload)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except SessionConflictError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        await hub.broadcast(
            session_id,
            {"event": "simulator_reset", "data": {"scenario_id": payload.scenario_id}},
        )
        return updated

    @application.post(
        "/api/v1/sessions/{session_id}/telemetry",
        response_model=TelemetryIngestResponse,
        tags=["telemetry"],
    )
    async def ingest_telemetry(
        session_id: UUID,
        frame: TelemetryV1,
        service: LabService = Depends(get_service),
        hub: SessionEventHub = Depends(get_hub),
    ) -> TelemetryIngestResponse:
        try:
            result = service.ingest_telemetry(session_id, frame)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except SessionConflictError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

        await hub.broadcast(
            session_id,
            {
                "event": "telemetry",
                "data": result.model_dump(mode="json"),
                "frame": frame.model_dump(mode="json"),
            },
        )
        return result

    @application.get(
        "/api/v1/sessions/{session_id}/diagnosis",
        response_model=DiagnosticResult,
        tags=["diagnostics"],
    )
    def get_diagnosis(
        session_id: UUID,
        service: LabService = Depends(get_service),
    ) -> DiagnosticResult:
        try:
            return service.get_diagnosis(session_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    @application.post(
        "/api/v1/sessions/{session_id}/calibrate",
        response_model=CalibrationRecord,
        tags=["diagnostics"],
    )
    async def calibrate_session(
        session_id: UUID,
        payload: CalibrateRequest,
        service: LabService = Depends(get_service),
        hub: SessionEventHub = Depends(get_hub),
    ) -> CalibrationRecord:
        try:
            calibration = service.calibrate_session(session_id, payload)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except SessionConflictError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

        await hub.broadcast(
            session_id,
            {"event": "calibration", "data": calibration.model_dump(mode="json")},
        )
        return calibration

    @application.post(
        "/api/v1/sessions/{session_id}/tests/propose",
        response_model=TestRunResponse,
        status_code=status.HTTP_201_CREATED,
        tags=["tests"],
    )
    async def propose_test(
        session_id: UUID,
        payload: ProposeTestRequest,
        service: LabService = Depends(get_service),
        hub: SessionEventHub = Depends(get_hub),
    ) -> TestRunResponse:
        try:
            test_run = service.propose_test(session_id, payload)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

        await hub.broadcast(
            session_id,
            {"event": "pending_test", "data": test_run.model_dump(mode="json")},
        )
        return test_run

    @application.get(
        "/api/v1/sessions/{session_id}/tests",
        response_model=list[TestRunResponse],
        tags=["tests"],
    )
    def list_test_runs(
        session_id: UUID,
        service: LabService = Depends(get_service),
    ) -> list[TestRunResponse]:
        try:
            return service.list_test_runs(session_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    @application.post(
        "/api/v1/sessions/{session_id}/tests/{test_id}/approve",
        response_model=TestRunResponse,
        tags=["tests"],
    )
    async def approve_test(
        session_id: UUID,
        test_id: UUID,
        service: LabService = Depends(get_service),
        hub: SessionEventHub = Depends(get_hub),
    ) -> TestRunResponse:
        try:
            test_run = service.approve_test(session_id, test_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except SessionConflictError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

        await hub.broadcast(
            session_id,
            {"event": "test_approved", "data": test_run.model_dump(mode="json")},
        )
        return test_run

    @application.post(
        "/api/v1/sessions/{session_id}/tests/{test_id}/cancel",
        response_model=TestRunResponse,
        tags=["tests"],
    )
    async def cancel_test(
        session_id: UUID,
        test_id: UUID,
        service: LabService = Depends(get_service),
        hub: SessionEventHub = Depends(get_hub),
    ) -> TestRunResponse:
        try:
            test_run = service.cancel_test(session_id, test_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except SessionConflictError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

        await hub.broadcast(
            session_id,
            {"event": "test_cancelled", "data": test_run.model_dump(mode="json")},
        )
        return test_run

    @application.post(
        "/api/v1/sessions/{session_id}/safety/acknowledge",
        response_model=SessionResponse,
        tags=["safety"],
    )
    async def acknowledge_safety(
        session_id: UUID,
        payload: SafetyAcknowledgeRequest,
        service: LabService = Depends(get_service),
        hub: SessionEventHub = Depends(get_hub),
    ) -> SessionResponse:
        try:
            updated = service.acknowledge_safety_inspection(session_id, payload)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

        await hub.broadcast(
            session_id,
            {"event": "safety_acknowledged", "data": updated.model_dump(mode="json")},
        )
        return updated

    @application.get(
        "/api/v1/sessions/{session_id}/report",
        response_model=SessionReportResponse,
        tags=["reports"],
    )
    def get_report(
        session_id: UUID,
        service: LabService = Depends(get_service),
    ) -> SessionReportResponse:
        try:
            return service.get_report(session_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    @application.post(
        "/api/v1/sessions/{session_id}/voice/transcribe",
        response_model=TranscribeResponse,
        tags=["sarvam"],
    )
    async def transcribe_voice(
        session_id: UUID,
        file: UploadFile = File(...),
        mode: str = Form(default="codemix"),
        language_code: str | None = Form(default=None),
        duration_seconds: float | None = Form(default=None),
        service: LabService = Depends(get_service),
        sarvam: SarvamClient = Depends(get_sarvam),
    ) -> TranscribeResponse:
        try:
            service.get_session(session_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

        if duration_seconds is not None and duration_seconds > MAX_AUDIO_DURATION_SECONDS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Voice recording duration ({duration_seconds:.1f}s) exceeds the "
                    f"{MAX_AUDIO_DURATION_SECONDS:.0f}s app limit (Sarvam REST limit is 30s)."
                ),
            )

        # Read audio strictly into memory; never persist raw recordings to disk or SQLite.
        audio_bytes = await file.read()
        try:
            result = await sarvam.transcribe_audio(
                audio_bytes=audio_bytes,
                filename=file.filename or "recording.webm",
                content_type=file.content_type or "audio/webm",
                mode=mode,
                language_code=language_code,
            )
        except (
            SarvamBadRequestError,
            SarvamConfigError,
            SarvamAuthError,
            SarvamCreditsExhaustedError,
            SarvamRateLimitError,
            SarvamUnavailableError,
            SarvamUpstreamError,
        ) as exc:
            raise _sarvam_http_error(exc) from exc

        return TranscribeResponse(
            request_id=result.request_id,
            transcript=result.transcript,
            language_code=result.language_code,
            language_probability=result.language_probability,
            mode="transcribe" if result.mode == "transcribe" else "codemix",
            model=result.model,
            latency_ms=result.latency_ms,
        )

    @application.post(
        "/api/v1/sessions/{session_id}/turn",
        response_model=TutorTurnResponse,
        tags=["sarvam"],
    )
    async def tutor_turn(
        session_id: UUID,
        payload: TutorTurnRequest,
        service: LabService = Depends(get_service),
        tutor: TutorService = Depends(get_tutor),
        hub: SessionEventHub = Depends(get_hub),
    ) -> TutorTurnResponse:
        try:
            service.get_session(session_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

        response = await tutor.handle_turn(
            session_id=session_id,
            user_message=payload.message,
            language_code=payload.language_code,
        )
        if response.pending_test is not None:
            await hub.broadcast(
                session_id,
                {"event": "pending_test", "data": response.pending_test.model_dump(mode="json")},
            )
        return response

    @application.get(
        "/api/v1/sessions/{session_id}/turns",
        response_model=list[ChatTurnRecord],
        tags=["sarvam"],
    )
    def list_turns(
        session_id: UUID,
        service: LabService = Depends(get_service),
    ) -> list[ChatTurnRecord]:
        try:
            return service.list_chat_turns(session_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    @application.post(
        "/api/v1/sessions/{session_id}/speech",
        response_model=SpeechResponse,
        tags=["sarvam"],
    )
    async def synthesize_speech(
        session_id: UUID,
        payload: SpeechRequest,
        service: LabService = Depends(get_service),
        sarvam: SarvamClient = Depends(get_sarvam),
    ) -> SpeechResponse:
        try:
            service.get_session(session_id)
        except ResourceNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

        try:
            result = await sarvam.synthesize_speech(
                text=payload.text,
                language_code=payload.language_code,
            )
        except (
            SarvamBadRequestError,
            SarvamConfigError,
            SarvamAuthError,
            SarvamCreditsExhaustedError,
            SarvamRateLimitError,
            SarvamUnavailableError,
            SarvamUpstreamError,
        ) as exc:
            raise _sarvam_http_error(exc) from exc

        return SpeechResponse(
            request_id=result.request_id,
            audio_base64=result.audio_base64,
            model=result.model,
            speaker=result.speaker,
            language_code=payload.language_code,
            latency_ms=result.latency_ms,
        )

    @application.websocket("/api/v1/sessions/{session_id}/events")
    async def session_events_ws(websocket: WebSocket, session_id: UUID) -> None:
        service: LabService = websocket.app.state.lab_service
        hub: SessionEventHub = websocket.app.state.event_hub
        try:
            service.get_session(session_id)
        except ResourceNotFoundError:
            await websocket.close(code=4404, reason="Session not found")
            return

        await hub.connect(session_id, websocket)
        try:
            while True:
                # Keep socket open; client does not need to send frames.
                await websocket.receive_text()
        except WebSocketDisconnect:
            await hub.disconnect(session_id, websocket)
        except Exception:
            await hub.disconnect(session_id, websocket)

    return application


app = create_app()
