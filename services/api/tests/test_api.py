from __future__ import annotations

from pathlib import Path
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def _make_client(tmp_path: Path, **env_overrides: str) -> TestClient:
    db_file = tmp_path / "test_benchmate.db"
    settings = Settings(
        database_url=f"sqlite:///{db_file.as_posix()}",
        frontend_origin="http://localhost:5173",
        **env_overrides,
    )
    app = create_app(settings)
    return TestClient(app)


def test_health_endpoint_returns_ok_without_leaking_secret(tmp_path: Path) -> None:
    secret_value = "test-secret-never-return-this"
    with _make_client(tmp_path, sarvam_api_key=secret_value) as client:
        response = client.get("/api/v1/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["database"] == "ok"
    assert body["sarvam_key_configured"] is True
    assert secret_value not in response.text


def test_health_reports_placeholder_key_as_unconfigured(tmp_path: Path) -> None:
    with _make_client(tmp_path, sarvam_api_key="replace_me") as client:
        response = client.get("/api/v1/health")

    assert response.status_code == 200
    assert response.json()["sarvam_key_configured"] is False


def test_list_experiments_returns_seeded_led_experiment(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        response = client.get("/api/v1/experiments")

    assert response.status_code == 200
    experiments = response.json()
    assert len(experiments) == 1
    assert experiments[0]["id"] == "led-current-path"
    assert experiments[0]["definition"]["shunt_ohms"] == 100.0
    assert experiments[0]["definition"]["series_limiter_ohms"] == 470.0


def test_create_session_physical_and_simulation(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        for mode in ("physical", "simulation"):
            resp = client.post(
                "/api/v1/sessions",
                json={
                    "experiment_id": "led-current-path",
                    "mode": mode,
                    "locale": "te-IN" if mode == "physical" else "en-IN",
                },
            )
            assert resp.status_code == 201
            session = resp.json()
            parsed_id = UUID(session["id"])
            assert str(parsed_id) == session["id"]
            assert session["mode"] == mode
            assert session["experiment_id"] == "led-current-path"
            assert session["status"] == "created"
            assert session["calibration"] is None


def test_create_session_rejects_invalid_mode(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        resp = client.post(
            "/api/v1/sessions",
            json={"experiment_id": "led-current-path", "mode": "hybrid"},
        )

    assert resp.status_code == 422


def test_create_session_rejects_unknown_experiment(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        resp = client.post(
            "/api/v1/sessions",
            json={"experiment_id": "does-not-exist", "mode": "physical"},
        )

    assert resp.status_code == 404


def test_get_session_persists_across_app_instances(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        created = client.post(
            "/api/v1/sessions",
            json={
                "experiment_id": "led-current-path",
                "mode": "physical",
                "locale": "en-IN",
                "device_id": "benchmate-esp32-01",
            },
        )
        assert created.status_code == 201
        session_id = created.json()["id"]

    # New app instance against the same SQLite database file.
    with _make_client(tmp_path) as fresh_client:
        fetched = fresh_client.get(f"/api/v1/sessions/{session_id}")

    assert fetched.status_code == 200
    body = fetched.json()
    assert body["id"] == session_id
    assert body["mode"] == "physical"
    assert body["device_id"] == "benchmate-esp32-01"


def test_get_session_returns_404_for_unknown_uuid_and_422_for_invalid_uuid(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        missing = client.get(f"/api/v1/sessions/{uuid4()}")
        malformed = client.get("/api/v1/sessions/not-a-uuid")

    assert missing.status_code == 404
    assert malformed.status_code == 422


def test_cors_allows_localhost_and_blocks_untrusted_origin(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        allowed = client.options(
            "/api/v1/health",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "GET",
            },
        )
        blocked = client.options(
            "/api/v1/health",
            headers={
                "Origin": "https://evil.example",
                "Access-Control-Request-Method": "GET",
            },
        )

    assert allowed.headers.get("access-control-allow-origin") == "http://localhost:5173"
    assert "access-control-allow-origin" not in blocked.headers
