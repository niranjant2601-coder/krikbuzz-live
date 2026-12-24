# Krikbuzz Live — Real-Time Cricket Match Centre with AI

Built for the **India AI Open – AccioJob Round 2 (Full Stack Developer)** challenge.

Krikbuzz Live is a production-quality, real-time T20 cricket match centre featuring a continuous server-authoritative demo match, sub-second native WebSocket broadcasting with race-free reconnection replay, over-based predictions with a live leaderboard, AI-moderated fan chat with rolling rate limiting, non-blocking Gemini single-ball commentary, and a grounded **Ask the Match** assistant.

---

## Features (Mandatory M1–M7)

- **M1 — Authentication & Roles:** JWT Bearer signup/login, bcrypt password hashing, duplicate email prevention (`409`), hardcoded `fan` public signup, server-side RBAC (`401`/`403`), and secure CLI admin provisioning (`npm run seed:admin`).
- **M2 — Live Simulation Engine:** Always-running `demo` match (~2.5s interval), runs/4s/6s/wickets/wides/no-balls, legal-ball overs & run-rate math, strike & bowler rotation, innings transitions, targets, match results, automatic loop restart with `matchCycleId` isolation, atomic MongoDB simulator lease, and persistent monotonic `seq`.
- **M3 — Real-Time WebSockets:** Native `/ws?matchId=<id>&since=<seq>` hub, race-free replay-to-live buffering, duplicate suppression, 25s ping/pong heartbeats, exponential backoff reconnection, and client-side gap catch-up.
- **M4 — Predictions & Leaderboard:** Upcoming over buckets (`0-5`, `6-10`, `11+`), locks on the first delivery (including illegal wides/no-balls), compound unique index preventing concurrent duplicates, idempotent scoring (10 exact / 3 adjacent / 0 non-adjacent, extras included), and live cycle-scoped leaderboard.
- **M5 — Fan Chat & Moderation:** Persistent match-specific chat, WebSocket broadcast, rolling **5 messages / 10 seconds** rate limit (`429` + `Retry-After`), duplicate spam guard (`409`), genuine Gemini AI moderation (`422` for abuse, never stored/broadcast), and **fail-closed** `503` on AI outage.
- **M6 — Grounded AI:**
  - **Single-ball commentary:** Async non-blocking background queue (scoreboard never waits for AI), deduplicated per `(matchId, seq)`, single-ball JSON prompt, shot-hallucination filter, retries/timeouts, honest `fallback` labeling.
  - **Ask the Match:** Deterministic MongoDB stats builder, prompt-injection defense, unsupported-topic refusal, and numeric claim verification against verified facts JSON.
- **M7 — Product Quality:** Mobile-first deep-navy & emerald UI, responsive 375px–1440px layout, loading skeletons, empty states, error/reconnect feedback, keyboard skip link, focus indicators, and ARIA live regions.

---

## Tech Stack

| Layer | Technologies |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, Lucide React |
| Backend | Node.js, Express 4, TypeScript, native `ws`, JWT, `bcryptjs`, Zod, Helmet, CORS |
| Database | MongoDB + Mongoose (unique constraints & compound indexes) |
| AI | Google Gemini API via official `@google/genai` SDK (`GEMINI_MODEL` configurable) |
| Testing | Vitest, Supertest, `mongodb-memory-server`, WebSocket load test (50 clients) |

---

## Project Structure

```text
Krikbuzz-Live/
├── shared/          # Shared types, cricket math, prediction scoring, Zod schemas
├── server/          # Express API, Mongoose models, simulator, WS hub, AI services
├── client/          # React + Vite + Tailwind mobile-first match centre
├── tests/           # Unit, API contract, integration, and 50-client WS load tests
├── docs/            # Deployment guide
├── BRIEF.md         # Authoritative challenge specification
├── REQUIREMENTS.md  # Requirement-to-test traceability matrix
├── ARCHITECTURE.md  # System diagrams, DB schema, scaling to 100k fans
├── TEST_REPORT.md   # Actual executed test results & latency measurements
├── AI_USAGE.md      # Honest runtime & development AI usage log
├── INTERVIEW_PREPARATION.md  # 20-min walkthrough guide
├── .env.example     # Safe placeholder configuration
├── Dockerfile       # Single-host production container
└── render.yaml      # Render deployment blueprint
```

---

## Local Setup & Execution

### 1. Prerequisites
- **Node.js >= 20** (tested on Node 24)
- **MongoDB** (local instance or MongoDB Atlas URI)
- **Google Gemini API key** (optional for offline unit tests; required for live Gemini commentary & chat moderation)

### 2. Install Dependencies
```bash
npm install
```

### 3. Configure Environment
Copy `.env.example` to `.env` and fill in your values:
```bash
cp .env.example .env
```
Key variables:
- `MONGODB_URI` — MongoDB connection string
- `JWT_SECRET` — Strong random secret (>= 32 chars)
- `GEMINI_API_KEY` — Google AI Studio API key
- `GEMINI_MODEL` — Defaults to `gemini-2.5-flash`
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` — Used **only** by `npm run seed:admin`

### 4. Provision Admin & Demo Match
```bash
npm run seed:demo
npm run seed:admin
```

### 5. Run Locally (Frontend + Backend Together)
```bash
npm run dev
```
- Frontend: `http://localhost:5173`
- Backend API: `http://localhost:5000/api/health`
- WebSocket: `ws://localhost:5000/ws?matchId=demo&since=0`

### 6. Production Build & Start
```bash
npm run build
npm start
```

---

## Root Scripts

| Command | Action |
|---|---|
| `npm run dev` | Build shared & run backend + frontend together with hot reload |
| `npm run build` | Build `shared`, `server`, and `client` for production |
| `npm start` | Start production server (serves API, WS, and built `client/dist/`) |
| `npm run seed:admin` | Provision admin (and optional demo fan) account from `.env` |
| `npm run seed:demo` | Ensure `demo` match and players exist in MongoDB |
| `npm run typecheck` | TypeScript check across all workspaces |
| `npm run lint` | ESLint across `shared`, `server`, `client`, and `tests` |
| `npm test` | Run full Vitest suite (unit, API, WS integration, 50-client load test) |

---

## Test Account Setup

No hardcoded credentials are stored in source code. Configure your local/deployed test accounts in `.env` and run `npm run seed:admin`:
- Admin: `ADMIN_EMAIL` / `ADMIN_PASSWORD` (created with `role: "admin"`)
- Optional demo fan: `DEMO_FAN_EMAIL` / `DEMO_FAN_PASSWORD` (created with `role: "fan"`)
- Any visitor can also register a `fan` account directly via the UI or `POST /api/auth/signup`.

---

## Required API Contracts

| Method | Endpoint | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/health` | Public | Returns `{"status":"ok"}` |
| `POST` | `/api/auth/signup` | Public | Body `{email,password,name}` → `{"token","user"}` (`fan` only) |
| `POST` | `/api/auth/login` | Public | Body `{email,password}` → `{"token","user"}` |
| `GET` | `/api/matches` | Public | Returns live match list including `demo` |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | Returns `{"balls":[...]}` with `seq > since` asc |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | Emits `{"type":"ball","seq":<int>,...}` + ordered replay |
| `POST` | `/api/matches/:id/predictions` | Fan/Admin | Body `{innings,over,bucket}` (`0-5`, `6-10`, `11+`) |
| `GET` | `/api/matches/:id/leaderboard` | Public | Ranked leaderboard for current match cycle |
| `POST` | `/api/matches/:id/chat` | Fan/Admin | Body `{text}`; `429` over 5/10s; `422` AI-blocked; `503` AI down |
| `POST` | `/api/matches/:id/ask` | Public | Body `{question}` → `{"answer":"..."}` |
| `POST` | `/api/matches/:id/simulate` | **Admin only** | `401` unauth, `403` fan, `200` admin |

Supporting endpoints: `GET /api/auth/me`, `GET /api/matches/:id`, `GET /api/matches/:id/predictions/me`, `GET /api/matches/:id/chat`, `GET /api/ai/status`.

---

## Feature Completion Status

See [REQUIREMENTS.md](file:///c:/Users/NIRANJAN/Downloads/Krikbuzz-Live/REQUIREMENTS.md) for full traceability.
- **M1–M7 (Mandatory):** Implemented & verified locally (see `TEST_REPORT.md` for exact results).
- **G1, G2 & Bonus:** Intentionally deferred pending approval after mandatory requirements verification.

---

## Deployment & Known Limitations

Full instructions: [docs/DEPLOYMENT.md](file:///c:/Users/NIRANJAN/Downloads/Krikbuzz-Live/docs/DEPLOYMENT.md).

**Honest Limitations:**
1. **Free-tier Gemini quotas:** A ball every 2.5s equals ~34,560 deliveries/day. Unattended 24/7 AI commentary will hit free-tier RPD quotas; Krikbuzz Live degrades honestly to labeled factual fallback (`commentarySource: "fallback"`).
2. **Fail-closed chat moderation:** When `GEMINI_API_KEY` is missing or unreachable, chat safely returns HTTP `503` rather than letting unmoderated text through.
3. **Single-node WebSocket state & rate limiter:** Designed cleanly for a single always-on Node instance (handles 50+ concurrent clients in milliseconds). Multi-instance scaling requires Redis Pub/Sub and distributed rate limiting (see `ARCHITECTURE.md`).
4. **Live environment pending user credentials:** External MongoDB Atlas URI, Gemini API key, and cloud hosting deployment require user approval and credentials.
