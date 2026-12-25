from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

LED_EXPERIMENT_ID = "led-current-path"

SEED_EXPERIMENTS: tuple[dict[str, Any], ...] = (
    {
        "id": LED_EXPERIMENT_ID,
        "code": "LED_CURRENT_PATH",
        "version": "1.0",
        "definition": {
            "title": "LED Current-Path Investigation",
            "summary": (
                "Measure current indirectly across a 100-ohm low-side shunt resistor "
                "with a mandatory 470-ohm series current-limiting resistor."
            ),
            "default_board_profile": "esp32-wroom32-devkit-v1",
            "serial_baud": 115200,
            "shunt_ohms": 100.0,
            "series_limiter_ohms": 470.0,
            "logic_voltage": 3.3,
            "pins": {
                "led_output": "GPIO18",
                "current_sense_adc": "GPIO34",
                "button": "GPIO27",
                "pot_adc": "GPIO35",
            },
            "safety_notes": [
                "Use 3.3 V logic only. Never connect 5 V to an ESP32 GPIO or ADC input.",
                "Keep the 470-ohm current-limiting resistor installed at all times.",
                "Keep LED output OFF while inspecting or changing breadboard wiring.",
                "Confirm the board marking and pinout before wiring.",
            ],
        },
    },
)

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    board_profile TEXT NOT NULL,
    firmware_version TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS experiments (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    version TEXT NOT NULL,
    definition_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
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

CREATE INDEX IF NOT EXISTS idx_sessions_started_at ON sessions(started_at DESC);
"""


def connect_sqlite(sqlite_path: str) -> sqlite3.Connection:
    if sqlite_path != ":memory:":
        Path(sqlite_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(sqlite_path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    if sqlite_path != ":memory:":
        conn.execute("PRAGMA journal_mode = WAL;")
    return conn


def init_db(sqlite_path: str) -> None:
    conn = connect_sqlite(sqlite_path)
    try:
        conn.executescript(SCHEMA_SQL)
        for exp in SEED_EXPERIMENTS:
            conn.execute(
                """
                INSERT OR IGNORE INTO experiments (id, code, version, definition_json)
                VALUES (?, ?, ?, ?)
                """,
                (exp["id"], exp["code"], exp["version"], json.dumps(exp["definition"])),
            )
        conn.commit()
    finally:
        conn.close()
