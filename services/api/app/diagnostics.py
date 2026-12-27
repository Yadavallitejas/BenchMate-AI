from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timezone
from statistics import median
from typing import Sequence

from app.schemas import (
    AllowedTestCode,
    CalibrationRecord,
    DiagnosticResult,
    HardwareCommand,
)

DEFAULT_SHUNT_OHMS = 100.0
DEFAULT_NO_CURRENT_THRESHOLD_MA = 0.2
DEFAULT_OVER_LIMIT_MA = 12.0
DEFAULT_MIN_CALIBRATION_SAMPLES = 20
DEFAULT_CALIBRATION_TOLERANCE_PCT = 0.35
DEFAULT_STALE_AFTER_SECONDS = 2.0
DEFAULT_ROLLING_WINDOW_SIZE = 8
MAX_CURRENT_DISCREPANCY_MA = 0.25
MAX_CALIBRATION_SPREAD_RATIO = 0.5  # Reject calibration if sample spread is overly noisy.


@dataclass(frozen=True)
class DiagnosticSample:
    sequence: int
    led_output: bool
    led_sense_mv: float
    computed_current_ma: float
    observed_at: datetime


class CalibrationError(ValueError):
    """Raised when calibration cannot produce a safe, stable baseline."""


def compute_current_ma(sense_mv: float, shunt_ohms: float = DEFAULT_SHUNT_OHMS) -> float:
    """Authoritative low-side shunt current calculation: I_mA = sense_mV / shunt_ohms."""
    if not math.isfinite(sense_mv):
        raise ValueError("sense_mv must be a finite number.")
    if not math.isfinite(shunt_ohms) or shunt_ohms <= 0:
        raise ValueError("shunt_ohms must be a positive finite number.")
    if sense_mv < 0:
        raise ValueError("sense_mv cannot be negative.")
    return round(sense_mv / shunt_ohms, 4)


def calibrate_baseline(
    on_currents_ma: Sequence[float],
    *,
    shunt_ohms: float = DEFAULT_SHUNT_OHMS,
    min_samples: int = DEFAULT_MIN_CALIBRATION_SAMPLES,
    tolerance_pct: float = DEFAULT_CALIBRATION_TOLERANCE_PCT,
    no_current_threshold_ma: float = DEFAULT_NO_CURRENT_THRESHOLD_MA,
    over_limit_ma: float = DEFAULT_OVER_LIMIT_MA,
    now: datetime | None = None,
) -> CalibrationRecord:
    """Compute a robust median baseline from >=20 stable healthy LED-ON samples."""
    if min_samples < DEFAULT_MIN_CALIBRATION_SAMPLES:
        raise CalibrationError(
            f"At least {DEFAULT_MIN_CALIBRATION_SAMPLES} stable ON samples are required for calibration."
        )
    if len(on_currents_ma) < min_samples:
        raise CalibrationError(
            f"Calibration needs at least {min_samples} stable LED-ON samples (received {len(on_currents_ma)})."
        )

    window = [float(val) for val in on_currents_ma[-min_samples:]]
    if any((not math.isfinite(val)) or val < 0 for val in window):
        raise CalibrationError("Calibration samples contain invalid non-finite or negative values.")

    if max(window) >= over_limit_ma:
        raise CalibrationError(
            f"Cannot calibrate: sample reached {max(window):.2f} mA, at or above safety limit {over_limit_ma:.2f} mA. "
            "Turn output OFF and verify the 470-ohm current-limiting resistor is installed."
        )

    baseline = round(float(median(window)), 4)
    if baseline < no_current_threshold_ma:
        raise CalibrationError(
            f"Cannot calibrate: median ON current ({baseline:.2f} mA) is below the conduction threshold "
            f"({no_current_threshold_ma:.2f} mA). Ensure the LED circuit is complete before calibrating."
        )

    spread = max(window) - min(window)
    if baseline > 0 and (spread / baseline) > MAX_CALIBRATION_SPREAD_RATIO:
        raise CalibrationError(
            f"Calibration samples are too unstable (spread {spread:.2f} mA around median {baseline:.2f} mA). "
            "Wait for a steady reading and retry."
        )

    band_low = round(max(no_current_threshold_ma, baseline * (1.0 - tolerance_pct)), 4)
    band_high = round(min(over_limit_ma, baseline * (1.0 + tolerance_pct)), 4)
    timestamp = now or datetime.now(timezone.utc)

    return CalibrationRecord(
        healthy_current_ma=baseline,
        band_low_ma=band_low,
        band_high_ma=band_high,
        no_current_threshold_ma=no_current_threshold_ma,
        over_limit_ma=over_limit_ma,
        tolerance_pct=tolerance_pct,
        shunt_ohms=shunt_ohms,
        sample_count=len(window),
        calibrated_at=timestamp,
    )


def evaluate_diagnosis(
    recent_samples: Sequence[DiagnosticSample],
    *,
    calibration: CalibrationRecord | None = None,
    shunt_ohms: float = DEFAULT_SHUNT_OHMS,
    no_current_threshold_ma: float = DEFAULT_NO_CURRENT_THRESHOLD_MA,
    over_limit_ma: float = DEFAULT_OVER_LIMIT_MA,
    stale_after_seconds: float = DEFAULT_STALE_AFTER_SECONDS,
    rolling_window_size: int = DEFAULT_ROLLING_WINDOW_SIZE,
    now: datetime | None = None,
    client_current_discrepancy_ma: float | None = None,
    enforce_staleness: bool = True,
) -> DiagnosticResult:
    """Deterministic rule engine over a stable rolling window of validated samples."""
    evaluated_at = now or datetime.now(timezone.utc)

    if not recent_samples:
        return DiagnosticResult(
            state="stale",
            rule_code="DEVICE_OFFLINE",
            severity="unknown",
            certainty="unknown",
            message="No valid advancing telemetry received yet.",
            uncertainty_note="Connect the ESP32 and wait for advancing telemetry before diagnosing.",
            evidence={"sample_count": 0, "shunt_ohms": shunt_ohms},
            evaluated_at=evaluated_at,
        )

    latest = recent_samples[-1]
    age_seconds = max(0.0, (evaluated_at - latest.observed_at).total_seconds())
    if enforce_staleness and age_seconds > stale_after_seconds:
        return DiagnosticResult(
            state="stale",
            rule_code="TELEMETRY_STALE",
            severity="unknown",
            certainty="unknown",
            message=f"Telemetry is stale ({age_seconds:.1f}s since last advancing frame; limit is {stale_after_seconds:.1f}s).",
            uncertainty_note="Do not rely on old readings as live circuit evidence. Reconnect or inspect USB serial.",
            evidence={
                "age_seconds": round(age_seconds, 2),
                "stale_after_seconds": stale_after_seconds,
                "last_sequence": latest.sequence,
            },
            evaluated_at=evaluated_at,
        )

    # Validate latest sensor bounds defensively.
    if (
        not math.isfinite(latest.led_sense_mv)
        or not math.isfinite(latest.computed_current_ma)
        or latest.led_sense_mv < 0
        or latest.led_sense_mv > 3300
    ):
        return DiagnosticResult(
            state="unknown",
            rule_code="SENSOR_INVALID",
            severity="unknown",
            certainty="unknown",
            message="Latest ADC reading is outside the valid 0–3300 mV range.",
            uncertainty_note="Check the sense-node wiring and ESP32 ADC pin assignment before continuing.",
            evidence={"led_sense_mv": latest.led_sense_mv, "sequence": latest.sequence},
            evaluated_at=evaluated_at,
        )

    # Build rolling window from contiguous tail sharing the current LED output state.
    same_state: list[DiagnosticSample] = []
    for sample in reversed(recent_samples):
        if sample.led_output != latest.led_output:
            break
        same_state.append(sample)
        if len(same_state) >= rolling_window_size:
            break
    same_state.reverse()

    currents = [s.computed_current_ma for s in same_state]
    median_current = round(float(median(currents)), 4)
    effective_over_limit = calibration.over_limit_ma if calibration else over_limit_ma
    effective_no_current = calibration.no_current_threshold_ma if calibration else no_current_threshold_ma

    evidence: dict[str, object] = {
        "latest_sequence": latest.sequence,
        "window_sample_count": len(same_state),
        "median_current_ma": median_current,
        "latest_sense_mv": round(latest.led_sense_mv, 2),
        "shunt_ohms": shunt_ohms,
        "over_limit_ma": effective_over_limit,
        "no_current_threshold_ma": effective_no_current,
        "age_seconds": round(age_seconds, 2),
    }
    if calibration is not None:
        evidence["calibrated_healthy_ma"] = calibration.healthy_current_ma
        evidence["expected_band_low_ma"] = calibration.band_low_ma
        evidence["expected_band_high_ma"] = calibration.band_high_ma
    if client_current_discrepancy_ma is not None and client_current_discrepancy_ma > MAX_CURRENT_DISCREPANCY_MA:
        evidence["client_current_discrepancy_ma"] = round(client_current_discrepancy_ma, 4)

    # Critical safety check runs regardless of LED state (e.g., wiring fault feeding shunt).
    if median_current >= effective_over_limit or latest.computed_current_ma >= effective_over_limit:
        return DiagnosticResult(
            state="over_limit",
            rule_code="LED_OVER_CURRENT",
            severity="critical",
            certainty="confirmed",
            message=(
                f"Over-limit current detected (latest {latest.computed_current_ma:.2f} mA, "
                f"median {median_current:.2f} mA >= {effective_over_limit:.2f} mA). "
                "Turn LED output OFF immediately and inspect wiring."
            ),
            uncertainty_note=(
                "High shunt voltage can indicate a missing/bypassed 470-ohm resistor, a short, "
                "or an unintended voltage source. Keep output OFF and visually inspect before retesting."
            ),
            evidence=evidence,
            recommended_safety_action="SET_LED_OFF",
            requires_inspection=True,
            evaluated_at=evaluated_at,
        )

    if not latest.led_output:
        return DiagnosticResult(
            state="output_off",
            rule_code="LED_OUTPUT_OFF",
            severity="inactive",
            certainty="confirmed",
            message="LED output is OFF, so little or no current is expected through the shunt.",
            uncertainty_note="Safe state for inspecting or modifying breadboard wiring.",
            evidence=evidence,
            evaluated_at=evaluated_at,
        )

    # LED output is ON.
    if calibration is None:
        if median_current < effective_no_current:
            return DiagnosticResult(
                state="low_current",
                rule_code="LED_NO_CURRENT",
                severity="warning",
                certainty="likely",
                message=(
                    f"LED output is ON, but median current is {median_current:.2f} mA "
                    f"(below {effective_no_current:.2f} mA). The monitored current path is not conducting as expected."
                ),
                uncertainty_note=(
                    "Low or zero current alone only proves the path is not conducting as expected. "
                    "It does not distinguish between an open jumper, disconnected component, reversed LED polarity, "
                    "poor breadboard contact, or another break until you inspect the circuit."
                ),
                evidence=evidence,
                evaluated_at=evaluated_at,
            )
        return DiagnosticResult(
            state="calibrating",
            rule_code="CALIBRATING",
            severity="info",
            certainty="unknown",
            message=(
                f"LED output is ON and conducting ({median_current:.2f} mA median over {len(same_state)} sample(s)). "
                "No session baseline has been calibrated yet."
            ),
            uncertainty_note=(
                f"Collect at least {DEFAULT_MIN_CALIBRATION_SAMPLES} stable healthy ON samples and save a calibration baseline "
                "before evaluating pass/warning against an expected band."
            ),
            evidence=evidence,
            evaluated_at=evaluated_at,
        )

    # Calibrated LED-ON evaluation.
    if median_current < effective_no_current or median_current < calibration.band_low_ma:
        return DiagnosticResult(
            state="low_current",
            rule_code="LED_NO_CURRENT",
            severity="warning",
            certainty="confirmed" if len(same_state) >= 3 else "likely",
            message=(
                f"Median current is {median_current:.2f} mA, below the calibrated healthy band "
                f"({calibration.band_low_ma:.2f}–{calibration.band_high_ma:.2f} mA). "
                "The monitored current path is not conducting as expected."
            ),
            uncertainty_note=(
                "A low current reading alone cannot prove whether the LED is reversed, disconnected, "
                "damaged, or whether a jumper or contact is open. Turn LED output OFF before inspecting."
            ),
            evidence=evidence,
            evaluated_at=evaluated_at,
        )

    if calibration.band_low_ma <= median_current <= calibration.band_high_ma:
        return DiagnosticResult(
            state="healthy",
            rule_code="LED_PATH_OK",
            severity="pass",
            certainty="confirmed" if len(same_state) >= 3 else "likely",
            message=(
                f"Median current is {median_current:.2f} mA, within the calibrated healthy band "
                f"({calibration.band_low_ma:.2f}–{calibration.band_high_ma:.2f} mA)."
            ),
            uncertainty_note=(
                "Measurement matches the session's known-good baseline across the recent stable window."
            ),
            evidence=evidence,
            evaluated_at=evaluated_at,
        )

    return DiagnosticResult(
        state="unknown",
        rule_code="SENSOR_INVALID",
        severity="warning",
        certainty="unknown",
        message=(
            f"Median current ({median_current:.2f} mA) is above the calibrated band "
            f"({calibration.band_high_ma:.2f} mA) but below the critical safety limit "
            f"({effective_over_limit:.2f} mA)."
        ),
        uncertainty_note=(
            "Check component values (470-ohm series limiter and 100-ohm shunt) and ADC wiring before relying on this reading."
        ),
        evidence=evidence,
        evaluated_at=evaluated_at,
    )


def build_allowlisted_command(test_code: AllowedTestCode, command_id: str) -> HardwareCommand | None:
    """Return the fixed serial command payload for an allow-listed test, or None for manual inspections."""
    if test_code == "SET_LED_ON":
        return HardwareCommand(type="command", id=command_id, action="set_led", value=True)
    if test_code == "SET_LED_OFF":
        return HardwareCommand(type="command", id=command_id, action="set_led", value=False)
    if test_code == "REPEAT_CURRENT_SAMPLE":
        return HardwareCommand(type="command", id=command_id, action="ping", value=None)
    # CHECK_LED_POLARITY and CHECK_JUMPER are manual learner inspections (no GPIO command).
    return None
