# Free Live Deployment Guide (Vercel + Render — \$0)

Deploy BenchMate AI on HTTPS for free (no credit card required). HTTPS keeps browser Web Serial working for real ESP32 connections in desktop Chrome/Edge.

## 1. Backend on Render (Free Web Service)

1. Push your latest commits to GitHub (confirm `.env` is NOT committed).
2. Sign in at https://render.com → **New +** → **Blueprint** (auto-reads `render.yaml`) **OR** **Web Service** manually:
   - **Root Directory:** `services/api`
   - **Runtime:** Python 3.12
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   - **Health Check Path:** `/api/v1/health`
   - **Plan:** Free
3. Set the two secret/origin environment variables in Render Dashboard:
   - `SARVAM_API_KEY` = your real Sarvam key (backend-only!)
   - `FRONTEND_ORIGIN` = your Vercel URL after Step 2 (e.g. `https://benchmate-ai.vercel.app`, no trailing slash)
4. Verify `https://<your-render-url>/api/v1/health` returns `"status": "ok"`.

## 2. Frontend on Vercel (Free Hobby)

1. Sign in at https://vercel.com → **Add New…** → **Project** → import your GitHub repo.
2. Settings (auto-detected from `apps/web/vercel.json`):
   - **Root Directory:** `apps/web`
   - **Framework Preset:** Vite
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Add **one non-secret** environment variable in Vercel:
   - `VITE_API_BASE_URL` = `https://<your-render-url>` (no trailing slash)
   - Never add `SARVAM_API_KEY` to Vercel!
4. Click **Deploy**, copy the live `https://...vercel.app` URL, and paste it into `FRONTEND_ORIGIN` on Render. Redeploy Render once.

## Free-tier notes

- **Cold start:** Render Free sleeps after ~15 min idle (~30–50 s wake-up). Open `/api/v1/health` 1 minute before a demo.
- **Database:** `/tmp/benchmate.db` is ephemeral on Render Free (fresh sessions reseed the LED experiment automatically on startup).
