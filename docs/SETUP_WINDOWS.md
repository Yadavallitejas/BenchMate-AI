# BenchMate AI — Windows PowerShell Setup & Run (Phase 1 Skeleton)

These instructions run the minimal Phase 1 FastAPI backend and React/Vite frontend locally on Windows PowerShell. No ESP32 serial, diagnostic engine, simulator, or Sarvam API calls are active in Phase 1.

## Prerequisites

- Python 3.12 (verified locally: `3.12.10`)
- Node.js + npm (verified locally: Node `26.13.0`, npm `11.20.0`)
- Chrome or Edge desktop (required starting in the Web Serial phase)

## 1. Environment file (backend-only secret)

Keep `.env.example` placeholder-only and never commit `.env`.

```powershell
Copy-Item .env.example .env
```

Edit `.env` locally to add your `SARVAM_API_KEY` (only used in later backend Sarvam phases). Do **not** put `SARVAM_API_KEY` in `apps/web/.env` or any `VITE_*` variable.

Optional frontend config (non-secret):

```powershell
Copy-Item apps/web/.env.example apps/web/.env
```

## 2. Backend setup & run (`services/api`)

```powershell
cd services/api
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Verify health in another PowerShell window:

```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/v1/health
Invoke-RestMethod http://127.0.0.1:8000/api/v1/experiments
```

Run backend tests:

```powershell
cd services/api
.\.venv\Scripts\python.exe -m pytest -v
```

Note: SQLite database file defaults to `services/api/benchmate.db` (ignored by `.gitignore`).

## 3. Frontend setup & run (`apps/web`)

In a separate PowerShell window:

```powershell
cd apps/web
npm install
npm run dev
```

Open `http://localhost:5173` in Chrome or Edge.

Typecheck and production build:

```powershell
cd apps/web
npm run typecheck
npm run build
```

## 4. Phase 1 API smoke test (PowerShell)

```powershell
$session = Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/v1/sessions `
  -ContentType "application/json" `
  -Body '{"experiment_id":"led-current-path","mode":"physical","locale":"en-IN"}'
$session
Invoke-RestMethod "http://127.0.0.1:8000/api/v1/sessions/$($session.id)"
```
