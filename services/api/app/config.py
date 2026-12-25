from __future__ import annotations

from pathlib import Path
from typing import List

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

API_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = API_ROOT.parent.parent

# Resolve env files: backend-local .env wins over repo-root .env; real env vars win over both.
ENV_FILES = (
    str(REPO_ROOT / ".env"),
    str(API_ROOT / ".env"),
)

DEFAULT_LOCALHOST_ORIGINS: tuple[str, ...] = (
    "http://localhost:5173",
    "http://127.0.0.1:5173",
)

_PLACEHOLDER_MARKERS = (
    "replace_me",
    "replace_with_",
    "your_sarvam_api_key",
)


def _is_placeholder(value: str | None) -> bool:
    if value is None:
        return True
    cleaned = value.strip().lower()
    if not cleaned:
        return True
    return any(cleaned == marker or cleaned.startswith(marker) for marker in _PLACEHOLDER_MARKERS)


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=ENV_FILES,
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "BenchMate AI API"
    app_version: str = "0.1.0"
    database_url: str = Field(default="sqlite:///./benchmate.db")
    frontend_origin: str = Field(default="http://localhost:5173")

    # Backend-only secret; never returned to clients or logged.
    sarvam_api_key: SecretStr | None = Field(default=None)
    sarvam_base_url: str = Field(default="https://api.sarvam.ai")
    sarvam_stt_model: str = Field(default="saaras:v4")
    sarvam_chat_model: str = Field(default="sarvam-105b")
    sarvam_tts_model: str = Field(default="bulbul:v4-flash")
    # Must be explicitly configured from the official Bulbul v4 voice catalogue; never invented.
    sarvam_tts_speaker_te: str | None = Field(default=None)
    sarvam_tts_speaker_en: str | None = Field(default=None)
    sarvam_timeout_seconds: float = Field(default=20.0, gt=0.5, le=60.0)
    sarvam_max_retries: int = Field(default=2, ge=0, le=3)

    @property
    def cors_origins(self) -> List[str]:
        origins: list[str] = []
        for candidate in (self.frontend_origin, *DEFAULT_LOCALHOST_ORIGINS):
            cleaned = candidate.strip().rstrip("/")
            if cleaned and cleaned not in origins:
                origins.append(cleaned)
        return origins

    @property
    def sqlite_path(self) -> str:
        url = self.database_url.strip()
        if not url.startswith("sqlite:///"):
            raise ValueError(
                f"Only sqlite:/// DATABASE_URL is supported in the MVP (got scheme in {url.split(':', 1)[0]!r})."
            )
        raw_path = url[len("sqlite:///") :]
        if raw_path == ":memory:":
            return raw_path
        path = Path(raw_path)
        if not path.is_absolute():
            path = (API_ROOT / path).resolve()
        return str(path)

    @property
    def sarvam_key_configured(self) -> bool:
        if self.sarvam_api_key is None:
            return False
        return not _is_placeholder(self.sarvam_api_key.get_secret_value())

    def get_sarvam_api_key(self) -> str | None:
        if not self.sarvam_key_configured or self.sarvam_api_key is None:
            return None
        return self.sarvam_api_key.get_secret_value().strip()

    def get_tts_speaker(self, language_code: str) -> str | None:
        raw = self.sarvam_tts_speaker_te if language_code == "te-IN" else self.sarvam_tts_speaker_en
        if _is_placeholder(raw):
            return None
        assert raw is not None
        return raw.strip()
