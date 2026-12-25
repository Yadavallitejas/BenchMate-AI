from __future__ import annotations

import asyncio
from collections import defaultdict
from typing import Any
from uuid import UUID

from fastapi import WebSocket


class SessionEventHub:
    """Tracks WebSocket subscribers per lab session and broadcasts validated events."""

    def __init__(self) -> None:
        self._connections: dict[str, set[WebSocket]] = defaultdict(set)
        self._lock = asyncio.Lock()

    async def connect(self, session_id: UUID, websocket: WebSocket) -> None:
        await websocket.accept()
        async with self._lock:
            self._connections[str(session_id)].add(websocket)

    async def disconnect(self, session_id: UUID, websocket: WebSocket) -> None:
        key = str(session_id)
        async with self._lock:
            peers = self._connections.get(key)
            if peers is not None:
                peers.discard(websocket)
                if not peers:
                    self._connections.pop(key, None)

    async def broadcast(self, session_id: UUID, event: dict[str, Any]) -> None:
        key = str(session_id)
        async with self._lock:
            targets = list(self._connections.get(key, ()))
        if not targets:
            return
        dead: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(event)
            except Exception:
                dead.append(ws)
        if dead:
            async with self._lock:
                peers = self._connections.get(key)
                if peers is not None:
                    for ws in dead:
                        peers.discard(ws)
                    if not peers:
                        self._connections.pop(key, None)
