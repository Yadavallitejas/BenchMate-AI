from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from app.db import connect_sqlite


class LabRepository:
    """Thin SQLite repository for experiments, devices, sessions, telemetry, diagnostics, and tests."""

    def __init__(self, sqlite_path: str) -> None:
        self._sqlite_path = sqlite_path

    def _connect(self) -> sqlite3.Connection:
        return connect_sqlite(self._sqlite_path)

    def ping(self) -> bool:
        conn = self._connect()
        try:
            row = conn.execute("SELECT 1 AS ok").fetchone()
            return bool(row and row["ok"] == 1)
        except sqlite3.Error:
            return False
        finally:
            conn.close()

    def list_experiments(self) -> list[dict[str, Any]]:
        conn = self._connect()
        try:
            rows = conn.execute(
                "SELECT id, code, version, definition_json FROM experiments ORDER BY id ASC"
            ).fetchall()
            return [self._decode_experiment(row) for row in rows]
        finally:
            conn.close()

    def get_experiment(self, experiment_id: str) -> dict[str, Any] | None:
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT id, code, version, definition_json FROM experiments WHERE id = ?",
                (experiment_id,),
            ).fetchone()
            return self._decode_experiment(row) if row else None
        finally:
            conn.close()

    def create_session(
        self,
        *,
        session_id: UUID,
        experiment_id: str,
        mode: str,
        locale: str,
        device_id: str | None,
    ) -> dict[str, Any]:
        started_at = datetime.now(timezone.utc).isoformat()
        conn = self._connect()
        try:
            conn.execute(
                """
                INSERT INTO sessions (
                    id, experiment_id, device_id, mode, locale, status,
                    calibration_json, safety_latch_json, started_at, ended_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    str(session_id),
                    experiment_id,
                    device_id,
                    mode,
                    locale,
                    "created",
                    None,
                    None,
                    started_at,
                    None,
                ),
            )
            conn.commit()
            row = conn.execute(
                """
                SELECT id, experiment_id, device_id, mode, locale, status,
                       calibration_json, safety_latch_json, started_at, ended_at
                FROM sessions
                WHERE id = ?
                """,
                (str(session_id),),
            ).fetchone()
            assert row is not None
            return self._decode_session(row)
        finally:
            conn.close()

    def get_session(self, session_id: UUID) -> dict[str, Any] | None:
        conn = self._connect()
        try:
            row = conn.execute(
                """
                SELECT id, experiment_id, device_id, mode, locale, status,
                       calibration_json, safety_latch_json, started_at, ended_at
                FROM sessions
                WHERE id = ?
                """,
                (str(session_id),),
            ).fetchone()
            return self._decode_session(row) if row else None
        finally:
            conn.close()

    def bind_session_device_and_activate(
        self,
        *,
        session_id: UUID,
        device_id: str,
        board_profile: str,
        firmware_version: str,
        seen_at: datetime,
    ) -> None:
        conn = self._connect()
        try:
            conn.execute(
                """
                INSERT INTO devices (device_id, board_profile, firmware_version, last_seen_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(device_id) DO UPDATE SET
                    board_profile = excluded.board_profile,
                    firmware_version = excluded.firmware_version,
                    last_seen_at = excluded.last_seen_at
                """,
                (device_id, board_profile, firmware_version, seen_at.isoformat()),
            )
            conn.execute(
                """
                UPDATE sessions
                SET device_id = COALESCE(device_id, ?),
                    status = CASE WHEN status = 'created' THEN 'active' ELSE status END
                WHERE id = ?
                """,
                (device_id, str(session_id)),
            )
            conn.commit()
        finally:
            conn.close()

    def save_calibration(self, session_id: UUID, calibration: dict[str, Any] | None) -> None:
        conn = self._connect()
        try:
            conn.execute(
                "UPDATE sessions SET calibration_json = ? WHERE id = ?",
                (json.dumps(calibration, default=str) if calibration is not None else None, str(session_id)),
            )
            conn.commit()
        finally:
            conn.close()

    def end_session(self, session_id: UUID, ended_at: datetime) -> None:
        conn = self._connect()
        try:
            conn.execute(
                "UPDATE sessions SET status = 'completed', ended_at = ? WHERE id = ?",
                (ended_at.isoformat(), str(session_id)),
            )
            conn.commit()
        finally:
            conn.close()

    def save_safety_latch(self, session_id: UUID, latch: dict[str, Any] | None) -> None:
        conn = self._connect()
        try:
            conn.execute(
                "UPDATE sessions SET safety_latch_json = ? WHERE id = ?",
                (json.dumps(latch, default=str) if latch is not None else None, str(session_id)),
            )
            conn.commit()
        finally:
            conn.close()

    def get_last_sequence(self, session_id: UUID) -> int | None:
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT MAX(sequence) AS max_seq FROM telemetry_samples WHERE session_id = ?",
                (str(session_id),),
            ).fetchone()
            if row is None or row["max_seq"] is None:
                return None
            return int(row["max_seq"])
        finally:
            conn.close()

    def insert_telemetry_sample(
        self,
        *,
        session_id: UUID,
        sequence: int,
        source: str,
        device_id: str,
        led_output: bool,
        led_sense_mv: float,
        computed_current_ma: float,
        payload: dict[str, Any],
        observed_at: datetime,
    ) -> None:
        conn = self._connect()
        try:
            conn.execute(
                """
                INSERT INTO telemetry_samples (
                    session_id, sequence, source, device_id, led_output,
                    led_sense_mv, computed_current_ma, payload_json, observed_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    str(session_id),
                    sequence,
                    source,
                    device_id,
                    1 if led_output else 0,
                    led_sense_mv,
                    computed_current_ma,
                    json.dumps(payload),
                    observed_at.isoformat(),
                ),
            )
            conn.commit()
        finally:
            conn.close()

    def get_recent_telemetry(self, session_id: UUID, limit: int = 20) -> list[dict[str, Any]]:
        conn = self._connect()
        try:
            rows = conn.execute(
                """
                SELECT sequence, source, device_id, led_output, led_sense_mv,
                       computed_current_ma, payload_json, observed_at
                FROM telemetry_samples
                WHERE session_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (str(session_id), limit),
            ).fetchall()
            decoded = [self._decode_telemetry(row) for row in rows]
            decoded.reverse()
            return decoded
        finally:
            conn.close()

    def get_recent_on_currents(self, session_id: UUID, limit: int = 200) -> list[float]:
        conn = self._connect()
        try:
            rows = conn.execute(
                """
                SELECT computed_current_ma
                FROM telemetry_samples
                WHERE session_id = ? AND led_output = 1
                ORDER BY id DESC
                LIMIT ?
                """,
                (str(session_id), limit),
            ).fetchall()
            values = [float(row["computed_current_ma"]) for row in rows]
            values.reverse()
            return values
        finally:
            conn.close()

    def count_on_samples(self, session_id: UUID) -> int:
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM telemetry_samples WHERE session_id = ? AND led_output = 1",
                (str(session_id),),
            ).fetchone()
            return int(row["cnt"]) if row else 0
        finally:
            conn.close()

    def count_telemetry_samples(self, session_id: UUID) -> int:
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM telemetry_samples WHERE session_id = ?",
                (str(session_id),),
            ).fetchone()
            return int(row["cnt"]) if row else 0
        finally:
            conn.close()

    def insert_diagnostic_event(
        self,
        *,
        session_id: UUID,
        state: str,
        rule_code: str,
        severity: str,
        evidence: dict[str, Any],
        certainty: str,
        message: str,
        created_at: datetime,
    ) -> None:
        conn = self._connect()
        try:
            conn.execute(
                """
                INSERT INTO diagnostic_events (
                    session_id, state, rule_code, severity, evidence_json,
                    certainty, message, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    str(session_id),
                    state,
                    rule_code,
                    severity,
                    json.dumps(evidence),
                    certainty,
                    message,
                    created_at.isoformat(),
                ),
            )
            conn.commit()
        finally:
            conn.close()

    def get_diagnostic_history(self, session_id: UUID, limit: int = 30) -> list[dict[str, Any]]:
        conn = self._connect()
        try:
            rows = conn.execute(
                """
                SELECT state, rule_code, severity, evidence_json, certainty, message, created_at
                FROM diagnostic_events
                WHERE session_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (str(session_id), limit),
            ).fetchall()
            return [
                {
                    "state": row["state"],
                    "rule_code": row["rule_code"],
                    "severity": row["severity"],
                    "evidence": json.loads(row["evidence_json"]),
                    "certainty": row["certainty"],
                    "message": row["message"],
                    "created_at": row["created_at"],
                }
                for row in rows
            ]
        finally:
            conn.close()

    def get_latest_diagnostic_rule(self, session_id: UUID) -> tuple[str, str] | None:
        conn = self._connect()
        try:
            row = conn.execute(
                """
                SELECT state, rule_code
                FROM diagnostic_events
                WHERE session_id = ?
                ORDER BY id DESC
                LIMIT 1
                """,
                (str(session_id),),
            ).fetchone()
            return (row["state"], row["rule_code"]) if row else None
        finally:
            conn.close()

    def create_test_run(
        self,
        *,
        test_id: UUID,
        session_id: UUID,
        test_code: str,
        reason: str,
        requested_by: str,
    ) -> dict[str, Any]:
        created_at = datetime.now(timezone.utc).isoformat()
        conn = self._connect()
        try:
            conn.execute(
                """
                INSERT INTO test_runs (
                    id, session_id, test_code, reason, requested_by, status,
                    command_json, created_at, approved_at, result_json
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    str(test_id),
                    str(session_id),
                    test_code,
                    reason,
                    requested_by,
                    "pending",
                    None,
                    created_at,
                    None,
                    None,
                ),
            )
            conn.commit()
            row = conn.execute(
                """
                SELECT id, session_id, test_code, reason, requested_by, status,
                       command_json, created_at, approved_at
                FROM test_runs
                WHERE id = ?
                """,
                (str(test_id),),
            ).fetchone()
            assert row is not None
            return self._decode_test_run(row)
        finally:
            conn.close()

    def get_test_run(self, session_id: UUID, test_id: UUID) -> dict[str, Any] | None:
        conn = self._connect()
        try:
            row = conn.execute(
                """
                SELECT id, session_id, test_code, reason, requested_by, status,
                       command_json, created_at, approved_at
                FROM test_runs
                WHERE session_id = ? AND id = ?
                """,
                (str(session_id), str(test_id)),
            ).fetchone()
            return self._decode_test_run(row) if row else None
        finally:
            conn.close()

    def list_test_runs(self, session_id: UUID, limit: int = 25) -> list[dict[str, Any]]:
        conn = self._connect()
        try:
            rows = conn.execute(
                """
                SELECT id, session_id, test_code, reason, requested_by, status,
                       command_json, created_at, approved_at
                FROM test_runs
                WHERE session_id = ?
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (str(session_id), limit),
            ).fetchall()
            return [self._decode_test_run(row) for row in rows]
        finally:
            conn.close()

    def update_test_run_status(
        self,
        *,
        session_id: UUID,
        test_id: UUID,
        status: str,
        command: dict[str, Any] | None = None,
        approved_at: datetime | None = None,
    ) -> dict[str, Any] | None:
        conn = self._connect()
        try:
            conn.execute(
                """
                UPDATE test_runs
                SET status = ?,
                    command_json = ?,
                    approved_at = ?
                WHERE session_id = ? AND id = ?
                """,
                (
                    status,
                    json.dumps(command) if command is not None else None,
                    approved_at.isoformat() if approved_at is not None else None,
                    str(session_id),
                    str(test_id),
                ),
            )
            conn.commit()
            row = conn.execute(
                """
                SELECT id, session_id, test_code, reason, requested_by, status,
                       command_json, created_at, approved_at
                FROM test_runs
                WHERE session_id = ? AND id = ?
                """,
                (str(session_id), str(test_id)),
            ).fetchone()
            return self._decode_test_run(row) if row else None
        finally:
            conn.close()

    def insert_chat_turn(
        self,
        *,
        session_id: UUID,
        role: str,
        text: str,
        language_code: str,
        sarvam_request_id: str | None,
    ) -> dict[str, Any]:
        created_at = datetime.now(timezone.utc).isoformat()
        conn = self._connect()
        try:
            cursor = conn.execute(
                """
                INSERT INTO chat_turns (session_id, role, text, language_code, sarvam_request_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (str(session_id), role, text, language_code, sarvam_request_id, created_at),
            )
            conn.commit()
            turn_id = cursor.lastrowid
            row = conn.execute(
                """
                SELECT id, session_id, role, text, language_code, sarvam_request_id, created_at
                FROM chat_turns
                WHERE id = ?
                """,
                (turn_id,),
            ).fetchone()
            assert row is not None
            return {
                "id": int(row["id"]),
                "session_id": UUID(row["session_id"]),
                "role": row["role"],
                "text": row["text"],
                "language_code": row["language_code"],
                "sarvam_request_id": row["sarvam_request_id"],
                "created_at": datetime.fromisoformat(row["created_at"]),
            }
        finally:
            conn.close()

    def list_chat_turns(self, session_id: UUID, limit: int = 20) -> list[dict[str, Any]]:
        conn = self._connect()
        try:
            rows = conn.execute(
                """
                SELECT id, session_id, role, text, language_code, sarvam_request_id, created_at
                FROM chat_turns
                WHERE session_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (str(session_id), limit),
            ).fetchall()
            decoded = [
                {
                    "id": int(row["id"]),
                    "session_id": UUID(row["session_id"]),
                    "role": row["role"],
                    "text": row["text"],
                    "language_code": row["language_code"],
                    "sarvam_request_id": row["sarvam_request_id"],
                    "created_at": datetime.fromisoformat(row["created_at"]),
                }
                for row in rows
            ]
            decoded.reverse()
            return decoded
        finally:
            conn.close()

    @staticmethod
    def _decode_experiment(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "code": row["code"],
            "version": row["version"],
            "definition": json.loads(row["definition_json"]),
        }

    @staticmethod
    def _decode_session(row: sqlite3.Row) -> dict[str, Any]:
        calibration_raw = row["calibration_json"]
        latch_raw = row["safety_latch_json"]
        return {
            "id": UUID(row["id"]),
            "experiment_id": row["experiment_id"],
            "device_id": row["device_id"],
            "mode": row["mode"],
            "locale": row["locale"],
            "status": row["status"],
            "calibration": json.loads(calibration_raw) if calibration_raw else None,
            "safety_latch": json.loads(latch_raw) if latch_raw else None,
            "started_at": datetime.fromisoformat(row["started_at"]),
            "ended_at": datetime.fromisoformat(row["ended_at"]) if row["ended_at"] else None,
        }

    @staticmethod
    def _decode_telemetry(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "sequence": int(row["sequence"]),
            "source": row["source"],
            "device_id": row["device_id"],
            "led_output": bool(row["led_output"]),
            "led_sense_mv": float(row["led_sense_mv"]),
            "computed_current_ma": float(row["computed_current_ma"]),
            "payload": json.loads(row["payload_json"]),
            "observed_at": datetime.fromisoformat(row["observed_at"]),
        }

    @staticmethod
    def _decode_test_run(row: sqlite3.Row) -> dict[str, Any]:
        command_raw = row["command_json"]
        return {
            "id": UUID(row["id"]),
            "session_id": UUID(row["session_id"]),
            "test_code": row["test_code"],
            "reason": row["reason"],
            "requested_by": row["requested_by"],
            "status": row["status"],
            "command": json.loads(command_raw) if command_raw else None,
            "created_at": datetime.fromisoformat(row["created_at"]),
            "approved_at": datetime.fromisoformat(row["approved_at"]) if row["approved_at"] else None,
        }
