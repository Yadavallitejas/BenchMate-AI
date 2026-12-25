from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def _make_client(tmp_path: Path) -> TestClient:
    db_file = tmp_path / "test_telemetry.db"
    settings = Settings(database_url=f"sqlite:///{db_file.as_posix()}")
    return TestClient(create_app(settings))


def _frame(
    *,
    seq: int,
    source: str = "physical",
    device_id: str = "benchmate-esp32-01",
    led_output: bool = True,
    sense_mv: float = 230.0,
    client_current_ma: float | None = None,
) -> dict:
    return {
        "schema_version": "1.0",
        "type": "telemetry",
        "source": source,
        "device_id": device_id,
        "firmware_version": "0.1.0",
        "board_profile": "esp32-wroom32-devkit-v1",
        "sequence": seq,
        "timestamp_ms": 1000 + seq * 250,
        "gpio": {"led_output": led_output, "button_pressed": False},
        "analog": {"led_sense_raw": 310, "led_sense_mv": sense_mv, "pot_raw": 2048},
        "derived": {
            "led_current_ma": round(sense_mv / 100.0, 2) if client_current_ma is None else client_current_ma
        },
    }


def _create_session(client: TestClient, mode: str = "physical") -> str:
    resp = client.post(
        "/api/v1/sessions",
        json={"experiment_id": "led-current-path", "mode": mode, "locale": "en-IN"},
    )
    assert resp.status_code == 201
    return resp.json()["id"]


def test_ingest_valid_frame_and_recompute_authoritative_current(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sid = _create_session(client, "physical")
        # Client claims 9.9 mA even though 230 mV / 100 ohm = 2.3 mA.
        resp = client.post(
            f"/api/v1/sessions/{sid}/telemetry",
            json=_frame(seq=1, sense_mv=230.0, client_current_ma=9.9),
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["accepted"] is True
        assert body["computed_current_ma"] == 2.3
        assert body["client_current_ma"] == 9.9
        assert body["current_discrepancy_ma"] == 7.6
        assert body["diagnosis"]["evidence"]["client_current_discrepancy_ma"] == 7.6

        session = client.get(f"/api/v1/sessions/{sid}").json()
        assert session["device_id"] == "benchmate-esp32-01"
        assert session["status"] == "active"


def test_ack_and_malformed_messages_are_rejected_by_telemetry_endpoint(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sid = _create_session(client, "physical")
        ack = {"type": "ack", "id": "boot", "ok": True, "message": "BenchMate firmware ready"}
        resp_ack = client.post(f"/api/v1/sessions/{sid}/telemetry", json=ack)
        assert resp_ack.status_code == 422

        bad = _frame(seq=1)
        bad["unexpected"] = "nope"
        assert client.post(f"/api/v1/sessions/{sid}/telemetry", json=bad).status_code == 422

        out_of_range = _frame(seq=2, sense_mv=4000.0)
        assert client.post(f"/api/v1/sessions/{sid}/telemetry", json=out_of_range).status_code == 422


def test_source_lock_and_device_binding(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sid = _create_session(client, "physical")

        wrong_source = client.post(
            f"/api/v1/sessions/{sid}/telemetry",
            json=_frame(seq=1, source="simulation"),
        )
        assert wrong_source.status_code == 409

        ok = client.post(
            f"/api/v1/sessions/{sid}/telemetry",
            json=_frame(seq=1, source="physical", device_id="esp32-A"),
        )
        assert ok.status_code == 200

        wrong_device = client.post(
            f"/api/v1/sessions/{sid}/telemetry",
            json=_frame(seq=2, source="physical", device_id="esp32-B"),
        )
        assert wrong_device.status_code == 409


def test_duplicate_and_out_of_order_sequences_are_flagged_not_persisted(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sid = _create_session(client, "physical")
        assert client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=5)).json()["accepted"] is True

        dup = client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=5)).json()
        assert dup["accepted"] is False
        assert dup["duplicate_or_out_of_order"] is True

        old = client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=4)).json()
        assert old["accepted"] is False
        assert old["duplicate_or_out_of_order"] is True

        report = client.get(f"/api/v1/sessions/{sid}/report").json()
        assert report["sample_count"] == 1
        assert report["data_source_label"] == "PHYSICAL DEVICE"


def test_full_calibration_open_path_and_recovery_flow(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sid = _create_session(client, "physical")

        # Insufficient samples rejected.
        for seq in range(1, 10):
            client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=seq, sense_mv=230.0))
        assert client.post(f"/api/v1/sessions/{sid}/calibrate", json={}).status_code == 409

        # Finish 20 stable ON samples and calibrate.
        for seq in range(10, 21):
            client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=seq, sense_mv=230.0))
        cal_resp = client.post(f"/api/v1/sessions/{sid}/calibrate", json={"tolerance_pct": 0.35})
        assert cal_resp.status_code == 200
        assert cal_resp.json()["healthy_current_ma"] == 2.3

        # Open path produces low_current warning without overclaiming exact cause.
        low = None
        for seq in range(21, 30):
            low = client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=seq, sense_mv=2.0)).json()
        assert low is not None
        assert low["diagnosis"]["state"] == "low_current"
        assert low["diagnosis"]["rule_code"] == "LED_NO_CURRENT"

        # Restore path and verify recovery.
        rec = None
        for seq in range(30, 39):
            rec = client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=seq, sense_mv=230.0)).json()
        assert rec is not None
        assert rec["diagnosis"]["state"] == "healthy"
        assert rec["diagnosis"]["rule_code"] == "LED_PATH_OK"


def test_pending_test_requires_confirmation_and_over_limit_locks_set_led_on(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sid = _create_session(client, "physical")

        # Propose SET_LED_ON -> stays pending with NO command until approved.
        proposed = client.post(
            f"/api/v1/sessions/{sid}/tests/propose",
            json={"test_code": "SET_LED_ON", "reason": "Turn LED on to measure baseline."},
        )
        assert proposed.status_code == 201
        test_data = proposed.json()
        assert test_data["status"] == "pending"
        assert test_data["command"] is None

        # Reject non-allowlisted test code.
        bad_test = client.post(
            f"/api/v1/sessions/{sid}/tests/propose",
            json={"test_code": "WRITE_ARBITRARY_GPIO", "reason": "Should fail"},
        )
        assert bad_test.status_code == 422

        # Trigger over-limit current event -> safety lockout activates.
        over = client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=1, sense_mv=1500.0)).json()
        assert over["diagnosis"]["state"] == "over_limit"
        assert over["safety_action"] == "SET_LED_OFF"

        # Approving SET_LED_ON must now be blocked (409) until visual inspection is acknowledged.
        blocked = client.post(f"/api/v1/sessions/{sid}/tests/{test_data['id']}/approve")
        assert blocked.status_code == 409

        # Partial confirmation is rejected.
        partial = client.post(
            f"/api/v1/sessions/{sid}/safety/acknowledge",
            json={"inspected_output_off": True, "confirmed_470_ohm_present": False},
        )
        assert partial.status_code == 422

        # Full inspection acknowledgement unlocks approval.
        ack = client.post(
            f"/api/v1/sessions/{sid}/safety/acknowledge",
            json={"inspected_output_off": True, "confirmed_470_ohm_present": True},
        )
        assert ack.status_code == 200
        assert ack.json()["safety_latch"]["over_limit_active"] is False

        approved = client.post(f"/api/v1/sessions/{sid}/tests/{test_data['id']}/approve")
        assert approved.status_code == 200
        assert approved.json()["status"] == "approved"
        assert approved.json()["command"]["action"] == "set_led"
        assert approved.json()["command"]["value"] is True


def test_stale_diagnosis_and_websocket_broadcast(tmp_path: Path) -> None:
    db_file = tmp_path / "test_ws.db"
    settings = Settings(database_url=f"sqlite:///{db_file.as_posix()}")
    app = create_app(settings)
    with TestClient(app) as client:
        sid = _create_session(client, "physical")
        # Inject an old sample via service to verify stale detection cleanly without sleeping.
        service = app.state.lab_service
        old_time = datetime.now(timezone.utc) - timedelta(seconds=5)
        from app.schemas import TelemetryV1

        service.ingest_telemetry(
            UUID(sid),
            TelemetryV1.model_validate(_frame(seq=1)),
            observed_at=old_time,
        )
        diag = client.get(f"/api/v1/sessions/{sid}/diagnosis").json()
        assert diag["state"] == "stale"
        assert diag["rule_code"] == "TELEMETRY_STALE"

        with client.websocket_connect(f"/api/v1/sessions/{sid}/events") as ws:
            resp = client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=2))
            assert resp.status_code == 200
            event = ws.receive_json()
            assert event["event"] == "telemetry"
            assert event["data"]["sequence"] == 2
            assert event["data"]["source"] == "physical"


def test_cancelled_test_never_emits_command_and_session_reports_on_sample_count(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sid = _create_session(client, "physical")
        for seq in range(1, 6):
            client.post(f"/api/v1/sessions/{sid}/telemetry", json=_frame(seq=seq, led_output=True, sense_mv=230.0))

        session = client.get(f"/api/v1/sessions/{sid}").json()
        assert session["on_sample_count"] == 5
        assert session["calibration_required_samples"] == 20

        proposed = client.post(
            f"/api/v1/sessions/{sid}/tests/propose",
            json={"test_code": "SET_LED_ON", "reason": "Test cancellation safety."},
        ).json()
        assert proposed["command"] is None

        cancelled = client.post(f"/api/v1/sessions/{sid}/tests/{proposed['id']}/cancel")
        assert cancelled.status_code == 200
        assert cancelled.json()["status"] == "cancelled"
        assert cancelled.json()["command"] is None

        approve_after_cancel = client.post(f"/api/v1/sessions/{sid}/tests/{proposed['id']}/approve")
        assert approve_after_cancel.status_code == 409

