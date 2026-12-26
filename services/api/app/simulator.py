from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from app.schemas import TelemetryV1

SimulatorScenarioId = Literal[
    "healthy_led_path",
    "open_led_path",
    "restored_led_path",
]

SIMULATOR_DEVICE_ID = "sim-benchmate-virtual-01"
SIMULATOR_FIRMWARE_VERSION = "sim-1.0.0"


@dataclass(frozen=True)
class SimulatorScenarioSpec:
    id: SimulatorScenarioId
    label: str
    description: str
    on_sense_mv_pattern: tuple[float, ...]
    off_sense_mv: float = 0.0
    pot_raw: int = 2048


# Strictly 3 deterministic repeatable scenarios (no general circuit simulator).
SCENARIOS: dict[SimulatorScenarioId, SimulatorScenarioSpec] = {
    "healthy_led_path": SimulatorScenarioSpec(
        id="healthy_led_path",
        label="Healthy LED Path",
        description="Simulates normal conduction (~2.30 mA across 100 ohm shunt when LED output is ON).",
        on_sense_mv_pattern=(228.0, 230.0, 232.0, 230.0),
    ),
    "open_led_path": SimulatorScenarioSpec(
        id="open_led_path",
        label="Open LED Path",
        description="Simulates a non-conducting monitored path (~0.02 mA when LED output is ON).",
        on_sense_mv_pattern=(1.0, 2.0, 2.0, 3.0),
    ),
    "restored_led_path": SimulatorScenarioSpec(
        id="restored_led_path",
        label="Restored LED Path",
        description="Simulates current returning to the healthy band (~2.30 mA) after restoring the path.",
        on_sense_mv_pattern=(229.0, 231.0, 230.0, 230.0),
    ),
}


def build_simulated_frame(
    *,
    scenario_id: SimulatorScenarioId,
    sequence: int,
    step_index: int,
    led_output: bool,
) -> TelemetryV1:
    """Emit a deterministic TelemetryV1 frame strictly marked source='simulation'."""
    spec = SCENARIOS[scenario_id]
    if led_output:
        sense_mv = spec.on_sense_mv_pattern[step_index % len(spec.on_sense_mv_pattern)]
    else:
        sense_mv = spec.off_sense_mv

    # Approximate 12-bit ADC raw reading corresponding to sense_mv (3300 mV full scale).
    sense_raw = max(0, min(4095, round((sense_mv / 3300.0) * 4095)))
    current_ma = round(sense_mv / 100.0, 4)

    return TelemetryV1(
        schema_version="1.0",
        type="telemetry",
        source="simulation",
        device_id=SIMULATOR_DEVICE_ID,
        firmware_version=SIMULATOR_FIRMWARE_VERSION,
        board_profile=f"sim-{spec.id}",
        sequence=sequence,
        timestamp_ms=sequence * 250,
        gpio={"led_output": led_output, "button_pressed": False},
        analog={
            "led_sense_raw": sense_raw,
            "led_sense_mv": sense_mv,
            "pot_raw": spec.pot_raw,
        },
        derived={"led_current_ma": current_ma},
    )


def list_scenarios() -> list[dict[str, str]]:
    return [
        {"id": spec.id, "label": spec.label, "description": spec.description}
        for spec in SCENARIOS.values()
    ]
