from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.sarvam import (
    SarvamAuthError,
    SarvamBadRequestError,
    SarvamClient,
    SarvamConfigError,
    SarvamCreditsExhaustedError,
    SarvamRateLimitError,
    SarvamUnavailableError,
)


def _settings(tmp_path: Path, **overrides: Any) -> Settings:
    db_file = tmp_path / "test_sarvam.db"
    base = {
        "database_url": f"sqlite:///{db_file.as_posix()}",
        "sarvam_api_key": "mock-key-never-real",
        "sarvam_tts_speaker_en": "mock_en_speaker",
        "sarvam_tts_speaker_te": "mock_te_speaker",
        "sarvam_max_retries": 2,
    }
    base.update(overrides)
    return Settings(**base)


async def _noop_sleep(_seconds: float) -> None:
    return None


def _create_session(client: TestClient) -> str:
    resp = client.post(
        "/api/v1/sessions",
        json={"experiment_id": "led-current-path", "mode": "physical", "locale": "te-IN"},
    )
    assert resp.status_code == 201
    return resp.json()["id"]


def _seed_low_current(client: TestClient, session_id: str) -> None:
    for seq in range(1, 21):
        client.post(
            f"/api/v1/sessions/{session_id}/telemetry",
            json={
                "schema_version": "1.0",
                "type": "telemetry",
                "source": "physical",
                "device_id": "benchmate-esp32-01",
                "firmware_version": "0.1.0",
                "board_profile": "esp32-wroom32-devkit-v1",
                "sequence": seq,
                "timestamp_ms": seq * 250,
                "gpio": {"led_output": True, "button_pressed": False},
                "analog": {"led_sense_raw": 310, "led_sense_mv": 230.0, "pot_raw": 2048},
                "derived": {"led_current_ma": 2.3},
            },
        )
    assert client.post(f"/api/v1/sessions/{session_id}/calibrate", json={}).status_code == 200
    for seq in range(21, 25):
        client.post(
            f"/api/v1/sessions/{session_id}/telemetry",
            json={
                "schema_version": "1.0",
                "type": "telemetry",
                "source": "physical",
                "device_id": "benchmate-esp32-01",
                "firmware_version": "0.1.0",
                "board_profile": "esp32-wroom32-devkit-v1",
                "sequence": seq,
                "timestamp_ms": seq * 250,
                "gpio": {"led_output": True, "button_pressed": False},
                "analog": {"led_sense_raw": 2, "led_sense_mv": 2.0, "pot_raw": 2048},
                "derived": {"led_current_ma": 0.02},
            },
        )


def test_saaras_transcribe_uses_v4_codemix_and_rejects_overlong_duration(tmp_path: Path) -> None:
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        assert request.url.path == "/speech-to-text"
        assert request.headers.get("api-subscription-key") == "mock-key-never-real"
        body_text = request.content.decode("latin-1")
        assert "saaras:v4" in body_text
        assert "codemix" in body_text
        return httpx.Response(
            200,
            json={
                "request_id": "stt-req-123",
                "transcript": "Naa LED velagatledu, enduku?",
                "language_code": "te-IN",
                "language_probability": 0.94,
            },
        )

    settings = _settings(tmp_path)
    sarvam = SarvamClient(settings, transport=httpx.MockTransport(handler), sleep_fn=_noop_sleep)
    with TestClient(create_app(settings, sarvam_client=sarvam)) as client:
        sid = _create_session(client)

        too_long = client.post(
            f"/api/v1/sessions/{sid}/voice/transcribe",
            files={"file": ("clip.webm", b"fake-webm-bytes", "audio/webm")},
            data={"mode": "codemix", "duration_seconds": "26.5"},
        )
        assert too_long.status_code == 400
        assert len(captured) == 0

        ok = client.post(
            f"/api/v1/sessions/{sid}/voice/transcribe",
            files={"file": ("clip.webm", b"fake-webm-bytes", "audio/webm")},
            data={"mode": "codemix", "duration_seconds": "8.2"},
        )
        assert ok.status_code == 200
        data = ok.json()
        assert data["request_id"] == "stt-req-123"
        assert data["transcript"] == "Naa LED velagatledu, enduku?"
        assert data["model"] == "saaras:v4"
        assert data["mode"] == "codemix"
        assert "mock-key-never-real" not in ok.text


def test_tutor_turn_uses_v2_endpoint_and_tool_call_creates_pending_suggestion_only(tmp_path: Path) -> None:
    calls: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v2/chat/completions"
        assert request.headers.get("api-subscription-key") == "mock-key-never-real"
        payload = json.loads(request.content.decode("utf-8"))
        assert payload["model"] == "sarvam-105b"
        calls.append(payload)

        if len(calls) == 1:
            # Verify evidence packet is injected in system context.
            system_text = " ".join(m["content"] for m in payload["messages"] if m["role"] == "system")
            assert "LED_NO_CURRENT" in system_text
            assert "physical" in system_text
            assert "2.3" in system_text
            return httpx.Response(
                200,
                json={
                    "id": "chat-req-1",
                    "model": "sarvam-105b",
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "tool_calls",
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "call_1",
                                        "type": "function",
                                        "function": {
                                            "name": "propose_next_test",
                                            "arguments": json.dumps(
                                                {
                                                    "test_code": "CHECK_JUMPER",
                                                    "reason": "Inspect jumper continuity with LED output OFF.",
                                                }
                                            ),
                                        },
                                    }
                                ],
                            },
                        }
                    ],
                },
            )

        # Second call receives role=tool response and returns structured reply.
        assert any(m.get("role") == "tool" and m.get("tool_call_id") == "call_1" for m in payload["messages"])
        return httpx.Response(
            200,
            json={
                "id": "chat-req-2",
                "model": "sarvam-105b",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "stop",
                        "message": {
                            "role": "assistant",
                            "content": json.dumps(
                                {
                                    "response_text": (
                                        "Observed Fact: Current is 0.02 mA (LED_NO_CURRENT). "
                                        "Hypothesis: The path is not conducting as expected; current alone cannot prove polarity vs open jumper. "
                                        "Next Check: Turn LED output OFF and inspect the jumper."
                                    ),
                                    "certainty": "likely",
                                    "next_step": "Turn output OFF and inspect jumpers.",
                                    "test_code": "CHECK_JUMPER",
                                    "learning_point": "Zero current proves an open path, not a single unique fault.",
                                }
                            ),
                        },
                    }
                ],
            },
        )

    settings = _settings(tmp_path)
    sarvam = SarvamClient(settings, transport=httpx.MockTransport(handler), sleep_fn=_noop_sleep)
    with TestClient(create_app(settings, sarvam_client=sarvam)) as client:
        sid = _create_session(client)
        _seed_low_current(client, sid)

        resp = client.post(
            f"/api/v1/sessions/{sid}/turn",
            json={"message": "Why is my LED not glowing?", "language_code": "en-IN"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["fallback_used"] is False
        assert body["model"] == "sarvam-105b"
        assert body["request_id"] == "chat-req-2"
        assert body["test_code"] == "CHECK_JUMPER"
        assert body["pending_test"] is not None
        assert body["pending_test"]["status"] == "pending"
        assert body["pending_test"]["command"] is None
        assert len(calls) == 2

        turns = client.get(f"/api/v1/sessions/{sid}/turns").json()
        assert len(turns) == 2
        assert turns[0]["role"] == "user"
        assert turns[1]["role"] == "assistant"


def test_tutor_rejects_disallowed_tool_and_never_retries_402(tmp_path: Path) -> None:
    attempts = 0

    def handler_402(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(402, json={"error": {"message": "Insufficient credits"}})

    settings = _settings(tmp_path)
    sarvam = SarvamClient(settings, transport=httpx.MockTransport(handler_402), sleep_fn=_noop_sleep)
    with TestClient(create_app(settings, sarvam_client=sarvam)) as client:
        sid = _create_session(client)
        resp = client.post(
            f"/api/v1/sessions/{sid}/turn",
            json={"message": "Help me debug", "language_code": "en-IN"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["fallback_used"] is True
        assert body["model"] == "deterministic-fallback"
        assert "402" in (body["fallback_reason"] or "")
        # Crucial: NEVER retry 402!
        assert attempts == 1


def test_bulbul_tts_contract_and_placeholder_speaker_rejection(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/text-to-speech"
        payload = json.loads(request.content.decode("utf-8"))
        assert payload["model"] == "bulbul:v4-flash"
        assert payload["language_code"] == "te-IN"
        assert payload["speaker"] == "mock_te_speaker"
        return httpx.Response(200, json={"request_id": "tts-1", "audios": ["UklGRg=="]})

    settings = _settings(tmp_path)
    sarvam = SarvamClient(settings, transport=httpx.MockTransport(handler), sleep_fn=_noop_sleep)
    with TestClient(create_app(settings, sarvam_client=sarvam)) as client:
        sid = _create_session(client)
        ok = client.post(
            f"/api/v1/sessions/{sid}/speech",
            json={"text": "పరీక్ష పూర్తి అయింది.", "language_code": "te-IN"},
        )
        assert ok.status_code == 200
        assert ok.json()["audio_base64"] == "UklGRg=="
        assert ok.json()["speaker"] == "mock_te_speaker"
        assert ok.json()["request_id"] == "tts-1"

        too_long = client.post(
            f"/api/v1/sessions/{sid}/speech",
            json={"text": "a" * 2501, "language_code": "en-IN"},
        )
        assert too_long.status_code == 422

    # Placeholder Telugu speaker must fail cleanly rather than inventing a speaker ID.
    unset_settings = _settings(tmp_path, sarvam_tts_speaker_te="replace_with_valid_te_IN_v4_speaker")
    unset_client = SarvamClient(unset_settings, transport=httpx.MockTransport(handler), sleep_fn=_noop_sleep)
    with TestClient(create_app(unset_settings, sarvam_client=unset_client)) as client:
        sid = _create_session(client)
        bad = client.post(
            f"/api/v1/sessions/{sid}/speech",
            json={"text": "Hello", "language_code": "te-IN"},
        )
        assert bad.status_code == 400
        assert "SARVAM_TTS_SPEAKER_TE" in bad.json()["detail"]


def test_retry_policy_for_429_503_400_403_402(tmp_path: Path) -> None:
    async def _run() -> None:
        settings = _settings(tmp_path, sarvam_max_retries=2)

        # 429 succeeds on 2nd attempt.
        seq_429 = [429, 200]
        count_429 = 0

        def h429(_req: httpx.Request) -> httpx.Response:
            nonlocal count_429
            code = seq_429[count_429]
            count_429 += 1
            if code == 200:
                return httpx.Response(200, json={"request_id": "ok-429", "transcript": "hi"})
            return httpx.Response(429, json={"error": {"message": "rate limited"}})

        c429 = SarvamClient(settings, transport=httpx.MockTransport(h429), sleep_fn=_noop_sleep)
        res = await c429.transcribe_audio(audio_bytes=b"abc", filename="a.wav", content_type="audio/wav")
        assert res.transcript == "hi"
        assert count_429 == 2

        # 503 exhausts bounded retries (1 initial + 2 retries = 3 calls).
        count_503 = 0

        def h503(_req: httpx.Request) -> httpx.Response:
            nonlocal count_503
            count_503 += 1
            return httpx.Response(503, json={"error": {"message": "down"}})

        c503 = SarvamClient(settings, transport=httpx.MockTransport(h503), sleep_fn=_noop_sleep)
        with pytest.raises(SarvamUnavailableError):
            await c503.transcribe_audio(audio_bytes=b"abc", filename="a.wav", content_type="audio/wav")
        assert count_503 == 3

        # 400, 403, 402 never retry.
        for code, exc_cls in (
            (400, SarvamBadRequestError),
            (403, SarvamAuthError),
            (402, SarvamCreditsExhaustedError),
        ):
            cnt = 0

            def h_once(_req: httpx.Request, status_code: int = code) -> httpx.Response:
                nonlocal cnt
                cnt += 1
                return httpx.Response(status_code, json={"error": {"message": f"err {status_code}"}})

            client = SarvamClient(settings, transport=httpx.MockTransport(h_once), sleep_fn=_noop_sleep)
            with pytest.raises(exc_cls):
                await client.transcribe_audio(audio_bytes=b"abc", filename="a.wav", content_type="audio/wav")
            assert cnt == 1

        # Missing key raises SarvamConfigError immediately without calling HTTP.
        no_key = SarvamClient(_settings(tmp_path, sarvam_api_key="replace_me"), sleep_fn=_noop_sleep)
        with pytest.raises(SarvamConfigError):
            await no_key.transcribe_audio(audio_bytes=b"abc", filename="a.wav", content_type="audio/wav")

        # 429 exhaustion raises SarvamRateLimitError after bounded retries.
        c429_always = SarvamClient(
            settings,
            transport=httpx.MockTransport(lambda _r: httpx.Response(429, json={"message": "limit"})),
            sleep_fn=_noop_sleep,
        )
        with pytest.raises(SarvamRateLimitError):
            await c429_always.transcribe_audio(audio_bytes=b"abc", filename="a.wav", content_type="audio/wav")

    asyncio.run(_run())


def test_tutor_falls_back_when_model_returns_empty_content(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v2/chat/completions"
        payload = json.loads(request.content.decode("utf-8"))
        assert payload.get("reasoning_effort") == "none"
        return httpx.Response(
            200,
            json={
                "id": "chat-empty",
                "model": "sarvam-105b",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "length",
                        "message": {"role": "assistant", "content": None, "reasoning_content": "cut off..."},
                    }
                ],
            },
        )

    settings = _settings(tmp_path)
    sarvam = SarvamClient(settings, transport=httpx.MockTransport(handler), sleep_fn=_noop_sleep)
    with TestClient(create_app(settings, sarvam_client=sarvam)) as client:
        sid = _create_session(client)
        resp = client.post(
            f"/api/v1/sessions/{sid}/turn",
            json={"message": "What should I do next?", "language_code": "en-IN"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["fallback_used"] is True
        assert body["response_text"].strip() != ""
        assert "empty reply" in (body["fallback_reason"] or "").lower()


def test_tutor_handles_blank_json_response_text_and_non_json_200(tmp_path: Path) -> None:
    def blank_json_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "id": "chat-blank-json",
                "model": "sarvam-105b",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "stop",
                        "message": {"role": "assistant", "content": json.dumps({"response_text": "   "})},
                    }
                ],
            },
        )

    settings = _settings(tmp_path)
    sarvam = SarvamClient(settings, transport=httpx.MockTransport(blank_json_handler), sleep_fn=_noop_sleep)
    with TestClient(create_app(settings, sarvam_client=sarvam)) as client:
        sid = _create_session(client)
        resp = client.post(
            f"/api/v1/sessions/{sid}/turn",
            json={"message": "Explain my circuit", "language_code": "en-IN"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["fallback_used"] is True
        assert "{" not in body["response_text"]

    def html_200_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>gateway glitch</html>", headers={"content-type": "text/html"})

    sarvam_html = SarvamClient(settings, transport=httpx.MockTransport(html_200_handler), sleep_fn=_noop_sleep)
    with TestClient(create_app(settings, sarvam_client=sarvam_html)) as client:
        sid = _create_session(client)
        resp = client.post(
            f"/api/v1/sessions/{sid}/turn",
            json={"message": "Explain my circuit", "language_code": "en-IN"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["fallback_used"] is True
        assert "not valid json" in (body["fallback_reason"] or "").lower()


def test_all_11_sarvam_languages_and_legacy_sqlite_migration(tmp_path: Path) -> None:
    import sqlite3

    from app.config import DEFAULT_TTS_SPEAKERS, SUPPORTED_LOCALES
    from app.db import init_db

    # 1. Legacy 2-locale SQLite DB migrates cleanly without losing existing sessions.
    legacy_db = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(legacy_db))
    conn.executescript(
        """
        CREATE TABLE experiments (
            id TEXT PRIMARY KEY,
            code TEXT NOT NULL UNIQUE,
            version TEXT NOT NULL,
            definition_json TEXT NOT NULL
        );
        INSERT INTO experiments VALUES ('led-current-path', 'LED_CURRENT_PATH', '1.0', '{}');
        CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            experiment_id TEXT NOT NULL,
            device_id TEXT NULL,
            mode TEXT NOT NULL CHECK (mode IN ('physical', 'simulation')),
            locale TEXT NOT NULL CHECK (locale IN ('en-IN', 'te-IN')),
            status TEXT NOT NULL,
            calibration_json TEXT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT NULL,
            FOREIGN KEY (experiment_id) REFERENCES experiments(id)
        );
        INSERT INTO sessions VALUES (
            '00000000-0000-0000-0000-000000000001', 'led-current-path', NULL, 'simulation',
            'te-IN', 'active', NULL, '2026-12-25T00:00:00+00:00', NULL
        );
        """
    )
    conn.commit()
    conn.close()

    init_db(str(legacy_db))

    seen_tts: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/text-to-speech"
        payload = json.loads(request.content.decode("utf-8"))
        seen_tts.append((payload["language_code"], payload["speaker"]))
        return httpx.Response(200, json={"request_id": "tts-11", "audios": ["UklGRg=="]})

    # Omit explicit speaker overrides to confirm verified defaults work for all 11 languages.
    settings = Settings(
        database_url=f"sqlite:///{legacy_db.as_posix()}",
        sarvam_api_key="mock-key-never-real",
    )
    sarvam = SarvamClient(settings, transport=httpx.MockTransport(handler), sleep_fn=_noop_sleep)
    with TestClient(create_app(settings, sarvam_client=sarvam)) as client:
        # Existing pre-migration session still accessible.
        existing = client.get("/api/v1/sessions/00000000-0000-0000-0000-000000000001")
        assert existing.status_code == 200
        assert existing.json()["locale"] == "te-IN"

        # Invalid locale still rejected with 422.
        invalid = client.post(
            "/api/v1/sessions",
            json={"experiment_id": "led-current-path", "mode": "simulation", "locale": "fr-FR"},
        )
        assert invalid.status_code == 422

        # Every one of the 11 official languages creates a session and synthesizes with its verified speaker.
        assert len(SUPPORTED_LOCALES) == 11
        for code in SUPPORTED_LOCALES:
            s_resp = client.post(
                "/api/v1/sessions",
                json={"experiment_id": "led-current-path", "mode": "simulation", "locale": code},
            )
            assert s_resp.status_code == 201, f"Failed for locale {code}: {s_resp.text}"
            sid = s_resp.json()["id"]
            tts_resp = client.post(
                f"/api/v1/sessions/{sid}/speech",
                json={"text": "Test reading 2.3 mA", "language_code": code},
            )
            assert tts_resp.status_code == 200, f"TTS failed for {code}: {tts_resp.text}"
            assert tts_resp.json()["speaker"] == DEFAULT_TTS_SPEAKERS[code]

    assert len(seen_tts) == 11
