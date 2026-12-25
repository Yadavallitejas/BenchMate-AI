from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from app.db import connect_sqlite


class LabRepository:
    """Thin SQLite repository for experiments and lab sessions."""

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
                    id, experiment_id, device_id, mode, locale, status, calibration_json, started_at, ended_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    str(session_id),
                    experiment_id,
                    device_id,
                    mode,
                    locale,
                    "created",
                    None,
                    started_at,
                    None,
                ),
            )
            conn.commit()
            row = conn.execute(
                """
                SELECT id, experiment_id, device_id, mode, locale, status,
                       calibration_json, started_at, ended_at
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
                       calibration_json, started_at, ended_at
                FROM sessions
                WHERE id = ?
                """,
                (str(session_id),),
            ).fetchone()
            return self._decode_session(row) if row else None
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
        return {
            "id": UUID(row["id"]),
            "experiment_id": row["experiment_id"],
            "device_id": row["device_id"],
            "mode": row["mode"],
            "locale": row["locale"],
            "status": row["status"],
            "calibration": json.loads(calibration_raw) if calibration_raw else None,
            "started_at": datetime.fromisoformat(row["started_at"]),
            "ended_at": datetime.fromisoformat(row["ended_at"]) if row["ended_at"] else None,
        }
