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
    locale TEXT NOT NULL CHECK (locale IN (
        'en-IN', 'hi-IN', 'bn-IN', 'gu-IN', 'kn-IN',
        'ml-IN', 'mr-IN', 'od-IN', 'pa-IN', 'ta-IN', 'te-IN'
    )),
    status TEXT NOT NULL,
    calibration_json TEXT NULL,
    safety_latch_json TEXT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NULL,
    FOREIGN KEY (experiment_id) REFERENCES experiments(id)
);

CREATE TABLE IF NOT EXISTS telemetry_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('physical', 'simulation')),
    device_id TEXT NOT NULL,
    led_output INTEGER NOT NULL,
    led_sense_mv REAL NOT NULL,
    computed_current_ma REAL NOT NULL,
    payload_json TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE TABLE IF NOT EXISTS diagnostic_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    state TEXT NOT NULL,
    rule_code TEXT NOT NULL,
    severity TEXT NOT NULL,
    evidence_json TEXT NOT NULL,
    certainty TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE TABLE IF NOT EXISTS test_runs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    test_code TEXT NOT NULL,
    reason TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'cancelled', 'blocked')),
    command_json TEXT NULL,
    created_at TEXT NOT NULL,
    approved_at TEXT NULL,
    result_json TEXT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE TABLE IF NOT EXISTS chat_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    text TEXT NOT NULL,
    language_code TEXT NOT NULL,
    sarvam_request_id TEXT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_started_at ON sessions(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_telemetry_session_observed ON telemetry_samples(session_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_telemetry_session_seq ON telemetry_samples(session_id, sequence DESC);
CREATE INDEX IF NOT EXISTS idx_diagnostics_session_created ON diagnostic_events(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_runs_session_created ON test_runs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_turns_session_created ON chat_turns(session_id, created_at ASC);
"""


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def _migrate_sessions_locale_check(conn: sqlite3.Connection) -> None:
    """Upgrade legacy 2-locale ('en-IN','te-IN') CHECK constraint to all 11 Sarvam languages."""
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sessions'"
    ).fetchone()
    if row is None or not row["sql"]:
        return
    if "'hi-IN'" in row["sql"] and "'od-IN'" in row["sql"]:
        return
    # PRAGMA foreign_keys = OFF only takes effect outside an open transaction in SQLite.
    conn.commit()
    conn.execute("PRAGMA foreign_keys = OFF;")
    try:
        conn.execute(
            """
            CREATE TABLE sessions_new (
                id TEXT PRIMARY KEY,
                experiment_id TEXT NOT NULL,
                device_id TEXT NULL,
                mode TEXT NOT NULL CHECK (mode IN ('physical', 'simulation')),
                locale TEXT NOT NULL CHECK (locale IN (
                    'en-IN', 'hi-IN', 'bn-IN', 'gu-IN', 'kn-IN',
                    'ml-IN', 'mr-IN', 'od-IN', 'pa-IN', 'ta-IN', 'te-IN'
                )),
                status TEXT NOT NULL,
                calibration_json TEXT NULL,
                safety_latch_json TEXT NULL,
                started_at TEXT NOT NULL,
                ended_at TEXT NULL,
                FOREIGN KEY (experiment_id) REFERENCES experiments(id)
            )
            """
        )
        conn.execute(
            """
            INSERT INTO sessions_new (
                id, experiment_id, device_id, mode, locale, status,
                calibration_json, safety_latch_json, started_at, ended_at
            )
            SELECT
                id, experiment_id, device_id, mode, locale, status,
                calibration_json, safety_latch_json, started_at, ended_at
            FROM sessions
            """
        )
        conn.execute("DROP TABLE sessions;")
        conn.execute("ALTER TABLE sessions_new RENAME TO sessions;")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_sessions_started_at ON sessions(started_at DESC);")
    finally:
        conn.execute("PRAGMA foreign_keys = ON;")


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
        # Lightweight forward migrations for earlier SQLite files.
        _ensure_column(conn, "sessions", "safety_latch_json", "TEXT NULL")
        _migrate_sessions_locale_check(conn)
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
