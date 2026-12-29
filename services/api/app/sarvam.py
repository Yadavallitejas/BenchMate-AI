from __future__ import annotations

import asyncio
import logging
import random
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx

from app.config import SUPPORTED_LOCALES, TTS_SPEAKER_ENV_MAP, Settings

logger = logging.getLogger("benchmate.sarvam")

MAX_TTS_CHARS = 2500
MAX_AUDIO_DURATION_SECONDS = 25.0  # Safety margin under REST 30 s limit.
MAX_AUDIO_BYTES = 10 * 1024 * 1024  # 10 MB cap.

ALLOWED_AUDIO_MIME_TYPES: frozenset[str] = frozenset(
    {
        "audio/webm",
        "audio/wav",
        "audio/x-wav",
        "audio/wave",
        "audio/mpeg",
        "audio/mp3",
        "audio/ogg",
        "audio/opus",
        "audio/mp4",
        "audio/m4a",
        "audio/x-m4a",
        "audio/aac",
        "audio/flac",
    }
)


class SarvamError(Exception):
    """Base error for Sarvam API integration failures."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        request_id: str | None = None,
        latency_ms: int = 0,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.request_id = request_id
        self.latency_ms = latency_ms


class SarvamConfigError(SarvamError):
    """Missing API key or unconfigured explicit Bulbul v4 speaker."""


class SarvamBadRequestError(SarvamError):
    """HTTP 400: invalid payload, model, language, speaker, or audio."""


class SarvamAuthError(SarvamError):
    """HTTP 403: missing or invalid API subscription key."""


class SarvamCreditsExhaustedError(SarvamError):
    """HTTP 402: Sarvam credits exhausted. Never retry."""


class SarvamRateLimitError(SarvamError):
    """HTTP 429: rate limit exceeded after bounded retries."""


class SarvamUnavailableError(SarvamError):
    """HTTP 503: upstream service unavailable after bounded retries."""


class SarvamUpstreamError(SarvamError):
    """Network error, timeout, or unexpected HTTP status."""


@dataclass(frozen=True)
class STTResult:
    transcript: str
    language_code: str | None
    language_probability: float | None
    request_id: str | None
    model: str
    mode: str
    latency_ms: int


@dataclass(frozen=True)
class ChatResult:
    request_id: str | None
    model: str
    message: dict[str, Any]
    finish_reason: str | None
    latency_ms: int


@dataclass(frozen=True)
class TTSResult:
    request_id: str | None
    audio_base64: str
    model: str
    speaker: str
    language_code: str
    latency_ms: int


def _sanitize_error_detail(response: httpx.Response) -> str:
    try:
        body = response.json()
        if isinstance(body, dict):
            err = body.get("error")
            if isinstance(err, dict) and isinstance(err.get("message"), str):
                return err["message"][:240]
            if isinstance(body.get("message"), str):
                return body["message"][:240]
            if isinstance(body.get("detail"), str):
                return body["detail"][:240]
    except Exception:
        pass
    return f"HTTP {response.status_code} from Sarvam API."


def _extract_request_id(response: httpx.Response) -> str | None:
    header_id = response.headers.get("x-request-id") or response.headers.get("request-id")
    try:
        body = response.json()
        if isinstance(body, dict):
            body_id = body.get("request_id") or body.get("id")
            if isinstance(body_id, str) and body_id.strip():
                return body_id.strip()
    except Exception:
        pass
    return header_id.strip() if isinstance(header_id, str) and header_id.strip() else None


class SarvamClient:
    """Backend-only async client for Saaras v4, Sarvam 105B V2, and Bulbul v4 Flash."""

    def __init__(
        self,
        settings: Settings,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._settings = settings
        self._base_url = settings.sarvam_base_url.rstrip("/")
        self._timeout = settings.sarvam_timeout_seconds
        self._max_retries = settings.sarvam_max_retries
        self._transport = transport
        self._sleep_fn = sleep_fn

    def _require_api_key(self) -> str:
        key = self._settings.get_sarvam_api_key()
        if not key:
            raise SarvamConfigError(
                "SARVAM_API_KEY is missing or still set to a placeholder in backend environment."
            )
        return key

    async def _request_with_retry(
        self,
        *,
        endpoint: str,
        model: str,
        make_call: Callable[[httpx.AsyncClient, dict[str, str]], Awaitable[httpx.Response]],
    ) -> tuple[httpx.Response, int]:
        api_key = self._require_api_key()
        headers = {"api-subscription-key": api_key}
        start = time.monotonic()

        async with httpx.AsyncClient(
            base_url=self._base_url,
            timeout=self._timeout,
            transport=self._transport,
        ) as client:
            for attempt in range(self._max_retries + 1):
                try:
                    response = await make_call(client, headers)
                except httpx.TimeoutException as exc:
                    latency_ms = int((time.monotonic() - start) * 1000)
                    logger.warning(
                        "sarvam_timeout endpoint=%s model=%s attempt=%d latency_ms=%d",
                        endpoint,
                        model,
                        attempt + 1,
                        latency_ms,
                    )
                    raise SarvamUpstreamError(
                        f"Sarvam request to {endpoint} timed out.",
                        latency_ms=latency_ms,
                    ) from exc
                except httpx.RequestError as exc:
                    latency_ms = int((time.monotonic() - start) * 1000)
                    logger.warning(
                        "sarvam_network_error endpoint=%s model=%s attempt=%d latency_ms=%d err=%s",
                        endpoint,
                        model,
                        attempt + 1,
                        latency_ms,
                        type(exc).__name__,
                    )
                    raise SarvamUpstreamError(
                        f"Network error calling Sarvam {endpoint}.",
                        latency_ms=latency_ms,
                    ) from exc

                latency_ms = int((time.monotonic() - start) * 1000)
                request_id = _extract_request_id(response)
                status_code = response.status_code

                logger.info(
                    "sarvam_call endpoint=%s model=%s status=%d request_id=%s attempt=%d latency_ms=%d",
                    endpoint,
                    model,
                    status_code,
                    request_id or "none",
                    attempt + 1,
                    latency_ms,
                )

                if 200 <= status_code < 300:
                    return response, latency_ms

                detail = _sanitize_error_detail(response)

                # Non-retryable client/auth/credit errors.
                if status_code == 400:
                    raise SarvamBadRequestError(
                        detail, status_code=400, request_id=request_id, latency_ms=latency_ms
                    )
                if status_code == 403:
                    raise SarvamAuthError(
                        "Sarvam rejected the API key (403). Check SARVAM_API_KEY in backend .env.",
                        status_code=403,
                        request_id=request_id,
                        latency_ms=latency_ms,
                    )
                if status_code == 402:
                    # Explicitly NEVER retry 402 credits exhausted.
                    raise SarvamCreditsExhaustedError(
                        "Sarvam credits are exhausted (402). Switching to text-only deterministic fallback.",
                        status_code=402,
                        request_id=request_id,
                        latency_ms=latency_ms,
                    )

                # Bounded exponential backoff with jitter ONLY for 429 and 503.
                if status_code in (429, 503):
                    if attempt < self._max_retries:
                        backoff = min(4.0, 0.5 * (2**attempt)) + random.uniform(0.0, 0.25)
                        await self._sleep_fn(backoff)
                        continue
                    if status_code == 429:
                        raise SarvamRateLimitError(
                            "Sarvam rate limit exceeded (429) after retries.",
                            status_code=429,
                            request_id=request_id,
                            latency_ms=latency_ms,
                        )
                    raise SarvamUnavailableError(
                        "Sarvam service temporarily unavailable (503) after retries.",
                        status_code=503,
                        request_id=request_id,
                        latency_ms=latency_ms,
                    )

                raise SarvamUpstreamError(
                    detail, status_code=status_code, request_id=request_id, latency_ms=latency_ms
                )

        raise SarvamUpstreamError(f"Exhausted retries calling {endpoint}.")

    async def transcribe_audio(
        self,
        *,
        audio_bytes: bytes,
        filename: str,
        content_type: str,
        mode: str = "codemix",
        language_code: str | None = None,
    ) -> STTResult:
        """Call Saaras v4 POST /speech-to-text with multipart upload. Raw bytes stay in memory only."""
        if not audio_bytes:
            raise SarvamBadRequestError("Audio clip is empty.", status_code=400)
        if len(audio_bytes) > MAX_AUDIO_BYTES:
            raise SarvamBadRequestError("Audio clip exceeds 10 MB limit.", status_code=400)

        normalized_mime = content_type.split(";", 1)[0].strip().lower()
        if normalized_mime not in ALLOWED_AUDIO_MIME_TYPES:
            raise SarvamBadRequestError(
                f"Unsupported audio MIME type '{normalized_mime}'.", status_code=400
            )
        if mode not in ("codemix", "transcribe"):
            raise SarvamBadRequestError(
                f"Unsupported Saaras mode '{mode}'. Use 'codemix' or 'transcribe'.", status_code=400
            )

        model = self._settings.sarvam_stt_model
        form_data: dict[str, str] = {"model": model, "mode": mode}
        if language_code and language_code.strip() and language_code.strip().lower() != "auto":
            form_data["language_code"] = language_code.strip()

        response, latency_ms = await self._request_with_retry(
            endpoint="/speech-to-text",
            model=model,
            make_call=lambda client, headers: client.post(
                "/speech-to-text",
                headers=headers,
                data=form_data,
                files={"file": (filename or "recording.webm", audio_bytes, normalized_mime)},
            ),
        )
        try:
            body = response.json()
        except ValueError as exc:
            raise SarvamUpstreamError(
                "Saaras response was not valid JSON.",
                status_code=response.status_code,
                latency_ms=latency_ms,
            ) from exc
        if not isinstance(body, dict):
            raise SarvamUpstreamError("Saaras response JSON was not an object.", latency_ms=latency_ms)
        transcript = body.get("transcript")
        if not isinstance(transcript, str):
            raise SarvamUpstreamError("Saaras response did not include a string transcript.", latency_ms=latency_ms)

        prob_raw = body.get("language_probability")
        prob = float(prob_raw) if isinstance(prob_raw, (int, float)) else None
        lang = body.get("language_code") if isinstance(body.get("language_code"), str) else None

        return STTResult(
            transcript=transcript.strip(),
            language_code=lang,
            language_probability=prob,
            request_id=_extract_request_id(response),
            model=model,
            mode=mode,
            latency_ms=latency_ms,
        )

    async def chat_completions(
        self,
        *,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | None = "auto",
        max_tokens: int = 1500,
        reasoning_effort: str | None = "none",
    ) -> ChatResult:
        """Call Sarvam 105B V2 POST /v2/chat/completions (never legacy V1)."""
        model = self._settings.sarvam_chat_model
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "max_tokens": max_tokens,
        }
        if reasoning_effort is not None:
            payload["reasoning_effort"] = reasoning_effort
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = tool_choice or "auto"

        response, latency_ms = await self._request_with_retry(
            endpoint="/v2/chat/completions",
            model=model,
            make_call=lambda client, headers: client.post(
                "/v2/chat/completions",
                headers={**headers, "Content-Type": "application/json"},
                json=payload,
            ),
        )
        try:
            body = response.json()
        except ValueError as exc:
            raise SarvamUpstreamError(
                "Sarvam V2 chat response was not valid JSON.",
                status_code=response.status_code,
                latency_ms=latency_ms,
            ) from exc
        if not isinstance(body, dict):
            raise SarvamUpstreamError("Sarvam V2 chat response JSON was not an object.", latency_ms=latency_ms)
        choices = body.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise SarvamUpstreamError("Sarvam V2 chat response missing choices.", latency_ms=latency_ms)

        message = choices[0].get("message")
        if not isinstance(message, dict):
            raise SarvamUpstreamError("Sarvam V2 chat response missing message object.", latency_ms=latency_ms)

        return ChatResult(
            request_id=_extract_request_id(response),
            model=str(body.get("model") or model),
            message=message,
            finish_reason=choices[0].get("finish_reason"),
            latency_ms=latency_ms,
        )

    async def synthesize_speech(
        self,
        *,
        text: str,
        language_code: str,
    ) -> TTSResult:
        """Call Bulbul v4 Flash POST /text-to-speech with an explicit verified speaker ID."""
        cleaned = text.strip()
        if not cleaned:
            raise SarvamBadRequestError("TTS text must not be blank.", status_code=400)
        if len(cleaned) > MAX_TTS_CHARS:
            raise SarvamBadRequestError(
                f"TTS text exceeds REST limit of {MAX_TTS_CHARS} characters.", status_code=400
            )
        if language_code not in SUPPORTED_LOCALES:
            raise SarvamBadRequestError(
                f"Unsupported TTS language_code '{language_code}'. "
                f"Supported: {', '.join(SUPPORTED_LOCALES)}.",
                status_code=400,
            )

        speaker = self._settings.get_tts_speaker(language_code)
        if not speaker:
            env_name = TTS_SPEAKER_ENV_MAP[language_code][1]
            raise SarvamConfigError(
                f"{env_name} is not configured with a valid Bulbul v4 voice catalogue ID. "
                "Select one from https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/voices "
                "and set it in backend .env."
            )

        model = self._settings.sarvam_tts_model
        payload = {
            "text": cleaned,
            "language_code": language_code,
            "model": model,
            "speaker": speaker,
        }

        response, latency_ms = await self._request_with_retry(
            endpoint="/text-to-speech",
            model=model,
            make_call=lambda client, headers: client.post(
                "/text-to-speech",
                headers={**headers, "Content-Type": "application/json"},
                json=payload,
            ),
        )
        try:
            body = response.json()
        except ValueError as exc:
            raise SarvamUpstreamError(
                "Bulbul TTS response was not valid JSON.",
                status_code=response.status_code,
                latency_ms=latency_ms,
            ) from exc
        if not isinstance(body, dict):
            raise SarvamUpstreamError("Bulbul TTS response JSON was not an object.", latency_ms=latency_ms)
        audios = body.get("audios")
        if not isinstance(audios, list) or not audios or not isinstance(audios[0], str):
            raise SarvamUpstreamError("Bulbul TTS response did not return base64 audio.", latency_ms=latency_ms)

        return TTSResult(
            request_id=_extract_request_id(response),
            audio_base64=audios[0],
            model=model,
            speaker=speaker,
            language_code=language_code,
            latency_ms=latency_ms,
        )
