from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from app.diagnostics import (
    CalibrationError,
    DiagnosticSample,
    build_allowlisted_command,
    calibrate_baseline,
    compute_current_ma,
    evaluate_diagnosis,
)


def _sample(seq: int, current_ma: float, *, led_on: bool = True, age_s: float = 0.0, now: datetime) -> DiagnosticSample:
    return DiagnosticSample(
        sequence=seq,
        led_output=led_on,
        led_sense_mv=current_ma * 100.0,
        computed_current_ma=current_ma,
        observed_at=now - timedelta(seconds=age_s),
    )


def test_compute_current_ma_uses_shunt_ohms() -> None:
    assert compute_current_ma(230.0, 100.0) == 2.3
    assert compute_current_ma(0.0, 100.0) == 0.0
    assert compute_current_ma(250.0, 50.0) == 5.0


@pytest.mark.parametrize(
    ("sense_mv", "shunt_ohms"),
    [(-1.0, 100.0), (100.0, 0.0), (100.0, -10.0), (float("nan"), 100.0), (float("inf"), 100.0)],
)
def test_compute_current_ma_rejects_invalid_inputs(sense_mv: float, shunt_ohms: float) -> None:
    with pytest.raises(ValueError):
        compute_current_ma(sense_mv, shunt_ohms)


def test_calibrate_baseline_computes_median_and_band() -> None:
    samples = [2.2, 2.3, 2.25, 2.3, 2.35, 2.28, 2.32, 2.3, 2.29, 2.31] * 2
    samples[3] = 2.8  # Mild outlier; median must stay robust.
    cal = calibrate_baseline(samples, shunt_ohms=100.0, min_samples=20, tolerance_pct=0.35)

    assert cal.sample_count == 20
    assert cal.healthy_current_ma == 2.3
    assert cal.band_low_ma == pytest.approx(2.3 * 0.65, abs=0.001)
    assert cal.band_high_ma == pytest.approx(2.3 * 1.35, abs=0.001)


def test_calibrate_baseline_rejects_fewer_than_20_samples() -> None:
    with pytest.raises(CalibrationError, match="at least 20"):
        calibrate_baseline([2.3] * 19)


def test_calibrate_baseline_rejects_over_limit_and_low_current_and_unstable_spread() -> None:
    with pytest.raises(CalibrationError, match="safety limit"):
        calibrate_baseline([2.3] * 19 + [12.5])

    with pytest.raises(CalibrationError, match="conduction threshold"):
        calibrate_baseline([0.05] * 20)

    with pytest.raises(CalibrationError, match="unstable"):
        calibrate_baseline([1.0, 3.5] * 10)


def test_evaluate_diagnosis_offline_and_stale() -> None:
    now = datetime.now(timezone.utc)
    offline = evaluate_diagnosis([], now=now)
    assert offline.state == "stale"
    assert offline.rule_code == "DEVICE_OFFLINE"

    stale = evaluate_diagnosis([_sample(1, 2.3, age_s=2.5, now=now)], now=now)
    assert stale.state == "stale"
    assert stale.rule_code == "TELEMETRY_STALE"


def test_evaluate_diagnosis_output_off_and_calibrating() -> None:
    now = datetime.now(timezone.utc)
    off = evaluate_diagnosis([_sample(1, 0.0, led_on=False, now=now)], now=now)
    assert off.state == "output_off"
    assert off.rule_code == "LED_OUTPUT_OFF"

    uncalibrated = evaluate_diagnosis([_sample(2, 2.3, led_on=True, now=now)], calibration=None, now=now)
    assert uncalibrated.state == "calibrating"
    assert uncalibrated.rule_code == "CALIBRATING"


def test_evaluate_diagnosis_healthy_band_uses_rolling_median() -> None:
    now = datetime.now(timezone.utc)
    cal = calibrate_baseline([2.3] * 20, now=now)
    # One noisy dip should not flip a healthy rolling window to low_current.
    samples = [
        _sample(1, 2.3, now=now, age_s=1.0),
        _sample(2, 2.28, now=now, age_s=0.75),
        _sample(3, 0.1, now=now, age_s=0.5),
        _sample(4, 2.32, now=now, age_s=0.25),
        _sample(5, 2.31, now=now, age_s=0.0),
    ]
    result = evaluate_diagnosis(samples, calibration=cal, now=now)
    assert result.state == "healthy"
    assert result.rule_code == "LED_PATH_OK"
    assert result.severity == "pass"
    assert result.evidence["window_sample_count"] == 5


def test_evaluate_diagnosis_low_current_keeps_honest_uncertainty_wording() -> None:
    now = datetime.now(timezone.utc)
    cal = calibrate_baseline([2.3] * 20, now=now)
    samples = [_sample(i, 0.02, now=now, age_s=(4 - i) * 0.25) for i in range(1, 5)]
    result = evaluate_diagnosis(samples, calibration=cal, now=now)

    assert result.state == "low_current"
    assert result.rule_code == "LED_NO_CURRENT"
    assert result.severity == "warning"
    assert "not conducting as expected" in result.message.lower()
    # Must explicitly state it cannot prove reversed vs disconnected vs jumper.
    note = result.uncertainty_note.lower()
    assert "cannot prove" in note or "does not distinguish" in note
    assert "reversed" in note
    assert "disconnected" in note


def test_evaluate_diagnosis_over_limit_requests_led_off_and_inspection() -> None:
    now = datetime.now(timezone.utc)
    cal = calibrate_baseline([2.3] * 20, now=now)
    result = evaluate_diagnosis([_sample(1, 14.5, led_on=True, now=now)], calibration=cal, now=now)

    assert result.state == "over_limit"
    assert result.rule_code == "LED_OVER_CURRENT"
    assert result.severity == "critical"
    assert result.recommended_safety_action == "SET_LED_OFF"
    assert result.requires_inspection is True
    assert "470-ohm" in result.uncertainty_note


def test_evaluate_diagnosis_flags_invalid_sensor_range_and_discrepancy() -> None:
    now = datetime.now(timezone.utc)
    bad = DiagnosticSample(
        sequence=1,
        led_output=True,
        led_sense_mv=3500.0,
        computed_current_ma=35.0,
        observed_at=now,
    )
    res_invalid = evaluate_diagnosis([bad], now=now)
    assert res_invalid.state == "unknown"
    assert res_invalid.rule_code == "SENSOR_INVALID"

    res_disc = evaluate_diagnosis(
        [_sample(2, 2.3, now=now)],
        now=now,
        client_current_discrepancy_ma=1.5,
    )
    assert res_disc.evidence["client_current_discrepancy_ma"] == 1.5


def test_allowlisted_commands_only_map_safe_tests() -> None:
    on_cmd = build_allowlisted_command("SET_LED_ON", "cmd-1")
    assert on_cmd is not None and on_cmd.action == "set_led" and on_cmd.value is True

    off_cmd = build_allowlisted_command("SET_LED_OFF", "cmd-2")
    assert off_cmd is not None and off_cmd.action == "set_led" and off_cmd.value is False

    ping_cmd = build_allowlisted_command("REPEAT_CURRENT_SAMPLE", "cmd-3")
    assert ping_cmd is not None and ping_cmd.action == "ping"

    # Manual inspection actions must never emit GPIO commands.
    assert build_allowlisted_command("CHECK_LED_POLARITY", "cmd-4") is None
    assert build_allowlisted_command("CHECK_JUMPER", "cmd-5") is None


def test_evaluate_diagnosis_above_band_below_over_limit_returns_unknown() -> None:
    now = datetime.now(timezone.utc)
    cal = calibrate_baseline([2.3] * 20, tolerance_pct=0.35, now=now)
    # Band high is ~3.1 mA; 5.0 mA is above band but below 12.0 mA safety limit.
    result = evaluate_diagnosis([_sample(1, 5.0, led_on=True, now=now)], calibration=cal, now=now)
    assert result.state == "unknown"
    assert result.rule_code == "SENSOR_INVALID"


def test_evaluate_diagnosis_over_limit_triggers_even_when_output_flag_is_off() -> None:
    now = datetime.now(timezone.utc)
    result = evaluate_diagnosis([_sample(1, 13.0, led_on=False, now=now)], now=now)
    assert result.state == "over_limit"
    assert result.rule_code == "LED_OVER_CURRENT"
    assert result.recommended_safety_action == "SET_LED_OFF"


def test_rolling_window_does_not_mix_previous_off_samples_into_on_median() -> None:
    now = datetime.now(timezone.utc)
    cal = calibrate_baseline([2.3] * 20, now=now)
    samples = [
        _sample(1, 0.0, led_on=False, now=now, age_s=1.0),
        _sample(2, 0.0, led_on=False, now=now, age_s=0.75),
        _sample(3, 0.0, led_on=False, now=now, age_s=0.5),
        _sample(4, 2.3, led_on=True, now=now, age_s=0.25),
        _sample(5, 2.32, led_on=True, now=now, age_s=0.0),
    ]
    result = evaluate_diagnosis(samples, calibration=cal, now=now)
    assert result.state == "healthy"
    assert result.evidence["window_sample_count"] == 2

