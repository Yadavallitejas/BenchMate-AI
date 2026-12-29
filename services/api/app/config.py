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

SUPPORTED_LOCALES: tuple[str, ...] = (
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
)

# Verified verbatim from https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/voices
# Note: Odia uses language_code "od-IN" while its catalogue persona IDs use the "or" tag.
DEFAULT_TTS_SPEAKERS: dict[str, str] = {
    "en-IN": "aparna_en_edtech",
    "hi-IN": "aditya_hi_conversational",
    "bn-IN": "arnab_bn_conversation",
    "gu-IN": "bhavik_gu_conversation",
    "kn-IN": "chaitra_kn_conversation",
    "ml-IN": "anagha_ml_companion",
    "mr-IN": "ishita_mr_conversational",
    "od-IN": "jyotirmayee_or_edtech",
    "pa-IN": "anand_pa_conversation",
    "ta-IN": "arun_ta_customer",
    "te-IN": "kavitha_te_conversation",
}

TTS_SPEAKER_ENV_MAP: dict[str, tuple[str, str]] = {
    "en-IN": ("sarvam_tts_speaker_en", "SARVAM_TTS_SPEAKER_EN"),
    "hi-IN": ("sarvam_tts_speaker_hi", "SARVAM_TTS_SPEAKER_HI"),
    "bn-IN": ("sarvam_tts_speaker_bn", "SARVAM_TTS_SPEAKER_BN"),
    "gu-IN": ("sarvam_tts_speaker_gu", "SARVAM_TTS_SPEAKER_GU"),
    "kn-IN": ("sarvam_tts_speaker_kn", "SARVAM_TTS_SPEAKER_KN"),
    "ml-IN": ("sarvam_tts_speaker_ml", "SARVAM_TTS_SPEAKER_ML"),
    "mr-IN": ("sarvam_tts_speaker_mr", "SARVAM_TTS_SPEAKER_MR"),
    "od-IN": ("sarvam_tts_speaker_od", "SARVAM_TTS_SPEAKER_OD"),
    "pa-IN": ("sarvam_tts_speaker_pa", "SARVAM_TTS_SPEAKER_PA"),
    "ta-IN": ("sarvam_tts_speaker_ta", "SARVAM_TTS_SPEAKER_TA"),
    "te-IN": ("sarvam_tts_speaker_te", "SARVAM_TTS_SPEAKER_TE"),
}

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
    # Explicit Bulbul v4 voice catalogue IDs (verified defaults used when unset; placeholders rejected).
    sarvam_tts_speaker_en: str | None = Field(default=None)
    sarvam_tts_speaker_hi: str | None = Field(default=None)
    sarvam_tts_speaker_bn: str | None = Field(default=None)
    sarvam_tts_speaker_gu: str | None = Field(default=None)
    sarvam_tts_speaker_kn: str | None = Field(default=None)
    sarvam_tts_speaker_ml: str | None = Field(default=None)
    sarvam_tts_speaker_mr: str | None = Field(default=None)
    sarvam_tts_speaker_od: str | None = Field(default=None)
    sarvam_tts_speaker_pa: str | None = Field(default=None)
    sarvam_tts_speaker_ta: str | None = Field(default=None)
    sarvam_tts_speaker_te: str | None = Field(default=None)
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
        entry = TTS_SPEAKER_ENV_MAP.get(language_code)
        if entry is None:
            return None
        attr_name, _env_name = entry
        raw = getattr(self, attr_name, None)
        if raw is None:
            return DEFAULT_TTS_SPEAKERS.get(language_code)
        if _is_placeholder(raw):
            return None
        return raw.strip()
