from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.simulator import SIMULATOR_DEVICE_ID, build_simulated_frame


def _make_client(tmp_path: Path) -> TestClient:
    db_file = tmp_path / "test_simulator.db"
    settings = Settings(database_url=f"sqlite:///{db_file.as_posix()}")
    return TestClient(create_app(settings))


def _create_session(client: TestClient, mode: str) -> str:
    resp = client.post(
        "/api/v1/sessions",
        json={"experiment_id": "led-current-path", "mode": mode, "locale": "en-IN"},
    )
    assert resp.status_code == 201
    return resp.json()["id"]


def test_only_three_repeatable_deterministic_scenarios_exist(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        scenarios = client.get("/api/v1/simulator/scenarios").json()
        assert [s["id"] for s in scenarios] == [
            "healthy_led_path",
            "open_led_path",
            "restored_led_path",
        ]

    f1 = build_simulated_frame(scenario_id="healthy_led_path", sequence=1, step_index=0, led_output=True)
    f2 = build_simulated_frame(scenario_id="healthy_led_path", sequence=1, step_index=0, led_output=True)
    assert f1.model_dump() == f2.model_dump()
    assert f1.source == "simulation"
    assert f1.device_id == SIMULATOR_DEVICE_ID
    assert f1.device_id.startswith("sim-")
    assert f1.board_profile == "sim-healthy_led_path"


def test_simulator_full_cycle_and_report_labelling(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sid = _create_session(client, "simulation")

        # 1. Healthy LED path (20 ON frames) -> calibrate
        healthy = client.post(
            f"/api/v1/sessions/{sid}/simulator/step",
            json={"scenario_id": "healthy_led_path", "led_output": True, "count": 20},
        )
        assert healthy.status_code == 200
        assert healthy.json()["last_frame"]["source"] == "simulation"
        assert healthy.json()["last_frame"]["device_id"] == SIMULATOR_DEVICE_ID

        cal = client.post(f"/api/v1/sessions/{sid}/calibrate", json={"tolerance_pct": 0.35})
        assert cal.status_code == 200
        assert cal.json()["healthy_current_ma"] == 2.3

        # 2. Open LED path -> LED_NO_CURRENT warning
        open_res = client.post(
            f"/api/v1/sessions/{sid}/simulator/step",
            json={"scenario_id": "open_led_path", "led_output": True, "count": 5},
        ).json()
        assert open_res["last_ingest"]["diagnosis"]["state"] == "low_current"
        assert open_res["last_ingest"]["diagnosis"]["rule_code"] == "LED_NO_CURRENT"

        # 3. Restored LED path -> LED_PATH_OK recovery
        restored = client.post(
            f"/api/v1/sessions/{sid}/simulator/step",
            json={"scenario_id": "restored_led_path", "led_output": True, "count": 5},
        ).json()
        assert restored["last_ingest"]["diagnosis"]["state"] == "healthy"
        assert restored["last_ingest"]["diagnosis"]["rule_code"] == "LED_PATH_OK"

        # Report MUST visibly label SIMULATION
        report = client.get(f"/api/v1/sessions/{sid}/report").json()
        assert report["data_source_label"] == "SIMULATION"
        assert report["session"]["mode"] == "simulation"
        assert report["sample_count"] == 30


def test_simulation_burst_does_not_go_stale_after_2s_while_physical_does(tmp_path: Path) -> None:
    from datetime import datetime, timedelta, timezone
    from uuid import UUID

    db_file = tmp_path / "test_sim_stale.db"
    settings = Settings(database_url=f"sqlite:///{db_file.as_posix()}")
    app = create_app(settings)
    with TestClient(app) as client:
        sim_id = _create_session(client, "simulation")
        phys_id = _create_session(client, "physical")
        service = app.state.lab_service
        old_time = datetime.now(timezone.utc) - timedelta(seconds=10)

        sim_frame = build_simulated_frame(
            scenario_id="healthy_led_path", sequence=1, step_index=0, led_output=True
        )
        service.ingest_telemetry(UUID(sim_id), sim_frame, observed_at=old_time)
        sim_diag = client.get(f"/api/v1/sessions/{sim_id}/diagnosis").json()
        assert sim_diag["state"] != "stale"
        assert sim_diag["rule_code"] == "CALIBRATING"

        phys_frame = sim_frame.model_copy(
            update={"source": "physical", "device_id": "benchmate-esp32-01"}
        )
        service.ingest_telemetry(UUID(phys_id), phys_frame, observed_at=old_time)
        phys_diag = client.get(f"/api/v1/sessions/{phys_id}/diagnosis").json()
        assert phys_diag["state"] == "stale"
        assert phys_diag["rule_code"] == "TELEMETRY_STALE"


def test_source_and_device_id_locking_prevents_cross_contamination(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        phys_id = _create_session(client, "physical")
        sim_id = _create_session(client, "simulation")

        # Simulator endpoints are strictly forbidden on physical sessions.
        assert (
            client.post(
                f"/api/v1/sessions/{phys_id}/simulator/step",
                json={"scenario_id": "healthy_led_path", "led_output": True, "count": 1},
            ).status_code
            == 409
        )
        assert (
            client.post(
                f"/api/v1/sessions/{phys_id}/simulator/reset",
                json={"scenario_id": "healthy_led_path"},
            ).status_code
            == 409
        )

        # Spoofed physical frame using simulator device_id must be rejected in physical session.
        spoof_sim_in_phys = build_simulated_frame(
            scenario_id="healthy_led_path", sequence=1, step_index=0, led_output=True
        ).model_dump()
        spoof_sim_in_phys["source"] = "physical"
        assert client.post(f"/api/v1/sessions/{phys_id}/telemetry", json=spoof_sim_in_phys).status_code == 409

        # Physical device_id must be rejected in simulation session even if source="simulation".
        spoof_phys_in_sim = build_simulated_frame(
            scenario_id="healthy_led_path", sequence=1, step_index=0, led_output=True
        ).model_dump()
        spoof_phys_in_sim["device_id"] = "benchmate-esp32-01"
        assert client.post(f"/api/v1/sessions/{sim_id}/telemetry", json=spoof_phys_in_sim).status_code == 409

        # True physical frame must be rejected in simulation session.
        real_in_sim = build_simulated_frame(
            scenario_id="healthy_led_path", sequence=1, step_index=0, led_output=True
        ).model_dump()
        real_in_sim["source"] = "physical"
        real_in_sim["device_id"] = "benchmate-esp32-01"
        assert client.post(f"/api/v1/sessions/{sim_id}/telemetry", json=real_in_sim).status_code == 409


def test_end_session_blocks_further_frames_and_allows_mode_switch_in_new_session(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sim_id = _create_session(client, "simulation")
        assert (
            client.post(
                f"/api/v1/sessions/{sim_id}/simulator/step",
                json={"scenario_id": "healthy_led_path", "led_output": True, "count": 2},
            ).status_code
            == 200
        )

        ended = client.post(f"/api/v1/sessions/{sim_id}/end")
        assert ended.status_code == 200
        assert ended.json()["status"] == "completed"
        assert ended.json()["ended_at"] is not None

        # Further steps or telemetry on ended session are blocked.
        assert (
            client.post(
                f"/api/v1/sessions/{sim_id}/simulator/step",
                json={"scenario_id": "open_led_path", "led_output": True, "count": 1},
            ).status_code
            == 409
        )

        # User can now cleanly open a brand-new physical session.
        phys_id = _create_session(client, "physical")
        assert phys_id != sim_id
        assert client.get(f"/api/v1/sessions/{phys_id}").json()["mode"] == "physical"
        assert client.get(f"/api/v1/sessions/{phys_id}/report").json()["data_source_label"] == "PHYSICAL DEVICE"


def test_simulator_reset_clears_calibration_when_requested(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        sim_id = _create_session(client, "simulation")
        client.post(
            f"/api/v1/sessions/{sim_id}/simulator/step",
            json={"scenario_id": "healthy_led_path", "led_output": True, "count": 20},
        )
        assert client.post(f"/api/v1/sessions/{sim_id}/calibrate", json={}).status_code == 200

        reset_resp = client.post(
            f"/api/v1/sessions/{sim_id}/simulator/reset",
            json={"scenario_id": "healthy_led_path", "clear_calibration": True},
        )
        assert reset_resp.status_code == 200
        assert reset_resp.json()["calibration"] is None
        assert reset_resp.json()["mode"] == "simulation"
