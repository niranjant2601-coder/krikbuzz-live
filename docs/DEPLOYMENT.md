# Deployment Guide — Krikbuzz Live

This guide explains how to deploy **Krikbuzz Live** publicly so it supports:
- Always-running Node.js process for continuous cricket simulation (`demo` match)
- Persistent native WebSocket connections (`wss://<your-domain>/ws?matchId=demo&since=<seq>`)
- Persistent MongoDB storage (survives restarts & keeps sequence numbers monotonic)
- HTTPS & WSS termination
- Secure environment variables (zero secrets in Git)
- Availability through **January 31, 2027**

> **Important:** Serverless platforms like Vercel Functions or Netlify Functions do **not** natively support long-lived background simulators or persistent WebSocket hubs on their own. Deploy the backend (or the full single-host app) to a persistent container/Node host such as **Render**, **Railway**, or **Fly.io**.

---

## Option A: Single-Host Deployment on Render (Recommended)

The Express server automatically serves the built React app from `client/dist/` in production, so one service exposes:
- Frontend UI: `https://<your-service>.onrender.com`
- REST API: `https://<your-service>.onrender.com/api/...`
- WebSocket: `wss://<your-service>.onrender.com/ws?matchId=demo&since=0`

### 1. Set up MongoDB Atlas
1. Create a free M0 cluster on [MongoDB Atlas](https://www.mongodb.com/atlas).
2. Create a database user with read/write access.
3. Under **Network Access**, allow access from `0.0.0.0/0` (or Render's outbound IPs).
4. Copy the `mongodb+srv://...` connection string with database name `krikbuzz_live`.

### 2. Get a Google Gemini API Key
1. Open [Google AI Studio](https://aistudio.google.com/).
2. Create an API key and store it safely.
3. Check current free-tier RPM/RPD limits before enabling continuous commentary (see quota note below).

### 3. Deploy to Render
1. Push your repository to a **public GitHub repository** (confirm `.env` is ignored and no secrets are in Git history).
2. In Render, click **New → Blueprint** (or **New → Web Service**) and connect your repository.
3. Configure using `render.yaml` or manually:
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `node server/dist/index.js`
   - **Health Check Path:** `/api/health`
4. Add environment variables in the Render dashboard:
   - `MONGODB_URI` = your Atlas connection string
   - `JWT_SECRET` = strong random secret (e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
   - `CORS_ORIGIN` = `https://<your-service>.onrender.com`
   - `GEMINI_API_KEY` = your Gemini API key
   - `GEMINI_MODEL` = `gemini-3.5-flash-lite`
   - `GEMINI_COMMENTARY_ENABLED` = `true`
   - `GEMINI_COMMENTARY_BATCH_SIZE` = `120`
   - `GEMINI_COMMENTARY_BATCH_REFILL_AT` = `30`
   - `GEMINI_COMMENTARY_DAILY_BUDGET` = `300`
   - `GEMINI_BATCH_TIMEOUT_MS` = `45000`
   - `SIMULATION_ENABLED` = `true`
   - `SIMULATION_INTERVAL_MS` = `2500`
   - `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` (optional, for running `seed:admin`)
5. Provision the admin account once from the Render Shell (or locally pointing at Atlas `MONGODB_URI`):
   ```bash
   npm run seed:admin
   ```

### 4. Hosting Sleep Caveat (Free Tier)
- Render's free web service spins down after **15 minutes of inactivity**. When an evaluator opens it, there can be a 30–60s cold start.
- For zero sleep until January 31, 2027, either:
  - Upgrade to Render Starter (always-on), **or**
  - Use an external uptime monitor (e.g., UptimeRobot) pinging `https://<your-service>.onrender.com/api/health` every 5–10 minutes (note: check provider Terms of Service and free-tier instance hour limits).

---

## Option B: Docker Deployment (Railway / Fly.io / VPS)

```bash
docker build -t krikbuzz-live .
docker run -p 5000:5000 --env-file .env krikbuzz-live
```

---

## Continuous AI Quota Reality Check

At 1 ball every **2.5 seconds**, the simulator generates:
- `24` balls / minute
- `1,440` balls / hour
- `34,560` balls / day

With **120-delivery private batch pre-generation** (`GEMINI_COMMENTARY_BATCH_SIZE=120`):
- Continuous commentary makes **`288` Gemini API calls/day** (`34,560 ÷ 120`), comfortably below the `GEMINI_COMMENTARY_DAILY_BUDGET=300` hard cap persisted in MongoDB (`AiQuotaUsage`).
- That leaves **`212` requests/day** on a 500 RPD free tier for **Chat Moderation** and **Ask the Match**.
- When Gemini returns `429`, times out, or hits the daily commentary budget, Krikbuzz Live:
  1. Never stalls the live scoreboard (async background refill).
  2. Logs the failure and falls back to clearly labeled factual commentary (`commentarySource: "fallback"`).
  3. Never counts fallback lines as Gemini successes (visible at `GET /api/ai/status`).
- If heavy evaluator traffic exceeds free-tier daily quota, either set `GEMINI_COMMENTARY_ENABLED=false` temporarily (Ask the Match and Chat Moderation stay live whenever `GEMINI_API_KEY` is active) or upgrade API tier voluntarily.

## MongoDB Atlas Free Tier (512 MB) Storage Note

Continuous simulation generates ~`34,560` `Delivery` and `AiCommentary` documents per day. Because no automatic TTL deletion is enabled (historical data is preserved), long-term unattended operation through **January 31, 2027** requires monitoring Atlas storage usage (see the Storage Sustainability section in `TEST_REPORT.md`).

---

## Pre-Submission Live Verification Checklist

- [ ] Open live URL in an **incognito window** — scoreboard loads and updates live every ~2.5s.
- [ ] `GET /api/health` returns `{"status":"ok"}`.
- [ ] `GET /api/matches` returns match `demo`.
- [ ] `GET /api/matches/demo/balls?since=0` returns ascending deliveries (and `?recent=120` returns the latest 120).
- [ ] `wss://<domain>/ws?matchId=demo&since=<seq>` connects and replays missed balls.
- [ ] Signup creates a `fan` account (ignores `role: "admin"`).
- [ ] Fan calling `POST /api/matches/demo/simulate` gets `403`.
- [ ] Admin calling `POST /api/matches/demo/simulate` gets `200`.
- [ ] Prediction submission locks on first ball (even wide/no-ball) and scores accurately after over ends.
- [ ] Sending 6 chat messages within 10s returns `429` on the 6th.
- [ ] Sending an abusive chat message returns `422` and does not appear in chat.
- [ ] Ask the Match answers live stats and refuses unsupported questions (e.g. weather).
- [ ] No secrets appear in GitHub repo or commit history.
