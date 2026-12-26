# Krikbuzz Live — Real-Time Cricket Match Centre with AI

Built for the **India AI Open – AccioJob Round 2 (Full Stack Developer)** challenge.

- **Live Website:** https://krikbuzz-live-tbc2.onrender.com
- **GitHub Repository:** https://github.com/niranjant2601-coder/krikbuzz-live
- **Docs:** [ARCHITECTURE.md](./ARCHITECTURE.md) · [REQUIREMENTS.md](./REQUIREMENTS.md) · [TEST_REPORT.md](./TEST_REPORT.md) · [AI_USAGE.md](./AI_USAGE.md) · [Deployment Guide](./docs/DEPLOYMENT.md) · [Interview Prep](./INTERVIEW_PREPARATION.md)

Krikbuzz Live is a production-quality, real-time T20 cricket match centre featuring a continuous server-authoritative demo match, sub-second native WebSocket broadcasting with race-free reconnection replay, over-based predictions with a live leaderboard, AI-moderated fan chat with rolling rate limiting, non-blocking Gemini single-ball commentary, and a grounded **Ask the Match** assistant.

---

## Features (Mandatory M1–M7)

- **M1 — Authentication & Roles:** JWT Bearer signup/login, bcrypt password hashing, duplicate email prevention (`409`), hardcoded `fan` public signup, server-side RBAC (`401`/`403`), and secure CLI admin provisioning (`npm run seed:admin`).
- **M2 — Live Simulation Engine:** Always-running `demo` match (2.5s drift-compensated `setTimeout` scheduler), runs/4s/6s/wickets/wides/no-balls, legal-ball overs & run-rate math, strike & bowler rotation, innings transitions, targets, match results, automatic loop restart with `matchCycleId` isolation, atomic MongoDB simulator lease, and persistent monotonic `seq`.
- **M3 — Real-Time WebSockets:** Native `/ws?matchId=<id>&since=<seq>` hub, race-free replay-to-live buffering, duplicate suppression, 25s ping/pong heartbeats, exponential backoff reconnection, and client-side gap catch-up.
- **M4 — Predictions & Leaderboard:** Upcoming over buckets (`0-5`, `6-10`, `11+`), locks on the first delivery (including illegal wides/no-balls), compound unique index preventing concurrent duplicates, idempotent scoring (10 exact / 3 adjacent / 0 non-adjacent, extras included), and live cycle-scoped leaderboard.
- **M5 — Fan Chat & Moderation:** Persistent match-specific chat, WebSocket broadcast, rolling **5 messages / 10 seconds** rate limit (`429` + `Retry-After`), duplicate spam guard (`409`), genuine Gemini AI moderation (`422` for abuse, never stored/broadcast), and **fail-closed** `503` on AI outage.
- **M6 — Grounded AI (`gemini-3.5-flash-lite`):**
  - **Batched AI commentary:** Privately pre-generates upcoming simulated deliveries into an internal-only `PrivateStagedDelivery` collection (never exposed to public APIs, WebSockets, Ask the Match, or Predictions until release time) and generates **120 grounded commentary lines per Gemini API call** using compact `"1".."120"` IDs (`288` RPD projection, reserving **`212` RPD** for Chat & Ask on a 500 RPD free tier). Persistent daily quota accounting lives in MongoDB (`AiQuotaUsage`, keyed by **Pacific Time `America/Los_Angeles`** `gemini:pt:YYYY-MM-DD` matching Google's official midnight Pacific RPD reset schedule, with non-destructive read-only migration from legacy `commentary:YYYY-MM-DD` UTC records), enforces both `GEMINI_COMMENTARY_DAILY_BUDGET=300` and unified `GEMINI_TOTAL_DAILY_BUDGET=500`, **fails closed** (`quota_unavailable`) if MongoDB is disconnected, and skips single-ball Gemini calls when the staging buffer is empty. Auto-refills in the background when buffer drops below `30` balls. Scoreboard never waits for AI. Honest `fallback` labeling is preserved.
  - **Ask the Match:** Deterministic MongoDB stats builder, prompt-injection defense, unsupported-topic refusal, and numeric claim verification against verified facts JSON.
- **M7 — Product Quality:** Mobile-first deep-navy & emerald UI, responsive `320×568`–`1920×1080` layout, loading skeletons, empty states, error/reconnect feedback, keyboard skip link, focus indicators, and ARIA live regions.
- **Bonus — Installable PWA & Offline Scorecard:** Web app manifest (`Krikbuzz Live`, standalone, original SVG/PNG icons), build-time content-hashed service worker caching only static shell assets (never `/api/*`, `/ws`, `POST`, or auth tokens), public-only IndexedDB snapshot (`matchCycleId`, `lastSeq`, `savedAt`, teams, score, overs, CRR/target/RRR, batters/bowler, up to 18 recent deliveries), clear `"You're offline. Showing the last saved scorecard."` banner, disabled offline mutations/AI controls, empty-offline fallback state, and automatic WS reconnect sync on return online.
- **Branch `feature/real-cricket-and-dual-theme` (Local, Uncommitted — Not Yet Deployed to `main`):**
  - **Dual-Match Architecture:** Keeps `demo` (`Live Simulation` badge) as the default experience with zero changes to `/api/matches/*` or `/ws`. Adds an authorized **CricketData.org / CricAPI v1** backend adapter behind additive endpoints (`GET /api/cricket/matches`, `GET /api/cricket/matches/:externalId/scorecard`). Uses **`/v1/cricScore`** as the **single-hit primary match-list feed** (~150 matches spanning live, upcoming, and results in `1` API request per `15m` cache refresh — `3×` more quota-efficient than paginated `currentMatches`, which stays as a bounded fallback on provider/empty-response errors). Includes **persistent MongoDB `ExternalApiQuota` atomic UTC reservations** (`90`/`100` free-tier hits/day, fail-closed on DB outage, `$max` reconciliation of `hitsToday`, persisted `Retry-After` cooldowns), conservative status classification (`Scheduled`, `Live`, `Stumps`, `Lunch`, `Tea`, `Innings Break`, `Rain Delay`, `Interrupted`, `Delayed`, `Completed`, `Cancelled`, `Abandoned`, `Data Unavailable`), multi-day Test detection even when `matchType` is blank, UTC→IST timestamp normalization, zero scraping, and zero synthetic fixtures. External matches run read-only (`ExternalMatchView`) strictly isolated from demo predictions, chat, and AI.
  - **Detailed Scorecard:** Dedicated `Scorecard` tab (`DetailedScorecard.tsx`) showing innings batting/bowling tables, extras, and totals with honest `—` for untracked maidens (does not reconstruct FoW/partnerships/yet-to-bat from bounded delivery history).
  - **Dark / Light / System Theme System:** Accessible `ThemeSwitcher` cycling `light`, `dark`, and `system` with OS `prefers-color-scheme` sync, `localStorage` persistence (`krikbuzz_theme`), zero-FOUC inline script, dynamic `<meta name="theme-color">`, offline theme switching, `prefers-reduced-motion: reduce`, and WCAG AA contrast tokens.
  - **Match Selector Strip:** Responsive category tabs (`Demo`, `Live Matches`, `Upcoming`, `Results`), on-demand refresh (zero background polling), honest empty state (`"No live matches right now. You can explore our live cricket simulation."` + `"Watch Demo Match"`).
- **Supporting Product Enhancements (Zero AI / Zero Backend Changes):**
  - **What You Missed** incremental reconnect summary (`client/src/lib/matchInsights.ts`, `WhatYouMissedBanner.tsx`): summarizes deliveries, runs, wickets, fours, sixes, wides/no-balls, legal balls, before/after scores, chase status, and up to 5 highlights after genuine reconnects (supports `800+` missed balls in O(1) memory, never mixes innings or match cycles, dismissible).
  - **Match Insights** (single compact collapsible section, collapsed by default, rule-based — no AI): **Explain Score** (simple English + 10-term cricket glossary, works offline), **Chase Situation** (legal-ball math + transparent pressure indicator: `On pace`, `Needs to accelerate`, `High scoring pressure`), and **Recent Momentum** (compares the latest two completed 6-legal-ball overs from loaded data only, extras included).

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
- `MONGODB_URI` — MongoDB connection string (local or MongoDB Atlas)
- `JWT_SECRET` — Strong random secret (`>= 32` chars; generate with `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"`)
- `GEMINI_API_KEY` — Google AI Studio API key
- `GEMINI_MODEL` — Defaults to `gemini-3.5-flash-lite`
- `GEMINI_COMMENTARY_ENABLED` — Enable batched AI commentary (`true` / `false`)
- `GEMINI_COMMENTARY_BATCH_SIZE` — Deliveries per structured JSON Gemini call (default `120`)
- `GEMINI_COMMENTARY_BATCH_REFILL_AT` — Background refill threshold (default `30` balls ≈ 75s runway)
- `GEMINI_COMMENTARY_DAILY_BUDGET` — Persistent daily commentary cap in MongoDB on **Pacific Time (`America/Los_Angeles`)** quota window (default `300`, reserving `200` RPD for Chat & Ask)
- `GEMINI_TOTAL_DAILY_BUDGET` — Unified combined daily Gemini provider cap across commentary + Ask + moderation (default `500`, fails closed when DB unavailable)
- `GEMINI_BATCH_TIMEOUT_MS` — Timeout per batch call (default `45000` ms)
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` — Used **only** by `npm run seed:admin`
- `DEMO_FAN_EMAIL` / `DEMO_FAN_PASSWORD` — Optional demo fan provisioned by `npm run seed:admin`
- `CRICKET_API_KEY` — Optional free-tier CricketData.org API key (backend-only; leave empty to run simulation-only with honest empty state on real cricket tabs)
- `CRICKET_DATA_PROVIDER` / `EXTERNAL_CRICKET_BASE_URL` — Defaults to `cricketdata` / `https://api.cricapi.com/v1`
- `EXTERNAL_CRICKET_DAILY_BUDGET` — UTC daily call cap (default `90`, reserving headroom on CricketData.org's `100 hits/day` free plan)
- `EXTERNAL_CRICKET_CACHE_TTL_MS` / `EXTERNAL_CRICKET_SCORECARD_TTL_MS` / `EXTERNAL_CRICKET_TIMEOUT_MS` — Defaults `900000` (15m), `300000` (5m), `8000` (8s)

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

### 7. Docker Build & Run
```bash
docker build -t krikbuzz-live .
docker run -p 5000:5000 --env-file .env krikbuzz-live
```
Open `http://localhost:5000` (single container serves the REST API, WebSocket hub, and built React app).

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
| `npm run test:e2e` | Run Playwright end-to-end browser tests |

---

## Evaluator Access & Test Account Setup

- **On the live site (https://krikbuzz-live-tbc2.onrender.com):** Click **Join free** to register your own **fan** account (email, password >= 8 chars, display name). You can immediately place predictions, view the leaderboard, send moderated fan chat messages, and query **Ask the Match**. Public registration always assigns `role: "fan"` (never `admin`). No pre-seeded shared evaluator password is published in this repository.
- **For local / self-hosted admin testing:** No hardcoded credentials are stored in source code. Configure `ADMIN_EMAIL` / `ADMIN_PASSWORD` (and optional `DEMO_FAN_EMAIL` / `DEMO_FAN_PASSWORD`) in your local `.env` and run `npm run seed:admin`.
  - Admin: `ADMIN_EMAIL` / `ADMIN_PASSWORD` (`role: "admin"`, required for `POST /api/matches/:id/simulate`)
  - Optional demo fan: `DEMO_FAN_EMAIL` / `DEMO_FAN_PASSWORD` (`role: "fan"`)

---

## Required API Contracts

| Method | Endpoint | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/health` | Public | Returns `{"status":"ok"}` |
| `POST` | `/api/auth/signup` | Public | Body `{email,password,name}` → `{"token","user"}` (`fan` only) |
| `POST` | `/api/auth/login` | Public | Body `{email,password}` → `{"token","user"}` |
| `GET` | `/api/matches` | Public | Returns live match list including `demo` |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | Returns `{"balls":[...]}` with `seq > since` asc. Optional backward-compatible `?recent=<1..200>` (latest `n` balls asc, used by initial UI load) and `?limit=<1..500>` (bounded replay pagination). |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | Emits `{"type":"ball","seq":<int>,...}` + ordered replay |
| `POST` | `/api/matches/:id/predictions` | Fan/Admin | Body `{innings,over,bucket}` (`0-5`, `6-10`, `11+`) |
| `GET` | `/api/matches/:id/leaderboard` | Public | Ranked leaderboard for current match cycle |
| `POST` | `/api/matches/:id/chat` | Fan/Admin | Body `{text}`; `429` over 5/10s; `422` AI-blocked; `503` AI down |
| `POST` | `/api/matches/:id/ask` | Public | Body `{question}` → `{"answer":"..."}` |
| `POST` | `/api/matches/:id/simulate` | **Admin only** | `401` unauth, `403` fan, `200` admin |

Supporting endpoints: `GET /api/auth/me`, `GET /api/matches/:id`, `GET /api/matches/:id/predictions/me`, `GET /api/matches/:id/chat`, `GET /api/ai/status`.

Additive real-cricket endpoints (branch `feature/real-cricket-and-dual-theme`, backend-only API key, zero changes to `/api/matches/*` or `/ws`):

| Method | Endpoint | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/cricket/matches?category=live\|upcoming\|completed` | Public | Returns cached normalized external matches (`configured: false, status: "unconfigured"` when `CRICKET_API_KEY` unset; `400` bad category) |
| `GET` | `/api/cricket/matches/:externalId/scorecard` | Public | Returns cached normalized external scorecard (`400` bad ID, `429` quota/rate limit, `504` timeout, `503` unconfigured/unavailable) |

---

## Feature Completion Status

See [REQUIREMENTS.md](./REQUIREMENTS.md) and [TEST_REPORT.md](./TEST_REPORT.md) for full evidence:
- **M1, M4, M5, M6.1, M6.2, M7 (automated/Playwright):** Implemented and verified against MongoDB Atlas & `gemini-3.5-flash-lite` (plus live Render deployment audit). Local hardening updates include bounded initial ball loading (`?recent=120`), streaming WS cursor replay, per-cycle `AskMatchPanel` reset with snapshot labels, and `AuthModal` keyboard focus trapping.
- **M2.1 & M3.4 Timing SLAs:** **PARTIAL** — local 50-client WS load tests pass well under limits (`0` missing/dup/ooo, `0` violations), and a live Render sample showed max interval `2,662 ms` (`0 > 3s`), while the earlier home-laptop → remote Atlas 260-ball run saw `1/259` tick interval at `3,143 ms` and `3/260` WS frames `> 1,000 ms` (`max 2,418 ms`). Live Render one-way WS latency could not be NTP-verified from the local clock (`+7.9s` skew).
- **M7.3 Manual Screen Reader:** Automated keyboard/focus/ARIA checks pass; manual NVDA/VoiceOver pass is `NOT VERIFIED`.
- **Bonus — PWA with Offline Scorecard + Supporting UX Enhancements (`What You Missed` & `Match Insights`):** Committed (`0defcd8`), deployed live on Render, and verified in production (manifest, SW, icons, offline reload, read-only UI checks) plus locally. Targeted wording and status fixes committed on `main` (`023880c`).
- **Dual-Match Real Cricket Integration, Detailed Scorecard & Dark/Light/System Themes (`feature/real-cricket-and-dual-theme`):** Implemented and verified locally with mocked tests (`15/15` Vitest `77/77`, `15/15` Playwright) plus a limited 5-hit genuine CricketData.org smoke check (**not yet committed, merged, or deployed**). Live CricketData.org calls require setting `CRICKET_API_KEY` on the backend.
- **Branch `feat/production-polish-and-ai-reliability` (Local, Uncommitted — Not Yet Merged or Deployed):**
  - **AI Reliability, Pacific Quota Reset & Cooldown Hardening:** Unified persistent MongoDB quota accounting (`AiQuotaUsage`) across `batch_commentary`, `fallback_commentary`, `ask`, and `moderation` using **DST-aware `America/Los_Angeles` midnight reset** (`gemini:pt:YYYY-MM-DD`, non-destructive migration from legacy `commentary:YYYY-MM-DD` UTC records; CricketData.org stays strictly on UTC); unified `GEMINI_TOTAL_DAILY_BUDGET=500` combined cap; **fail-closed** `quota_unavailable` guard when MongoDB is disconnected; classifies `RESOURCE_EXHAUSTED` daily exhaustion vs short-term RPM `429` (`RetryInfo` / `Retry-After`, honoring provider cooldowns even when longer than local Pacific midnight); persists cooldowns across restarts; omits `@google/genai` `httpOptions.retryOptions` so `v1.52.0` performs `0` SDK retries while preserving HTTP `429` error bodies; skips per-ball Gemini calls on empty staging buffers; skips `.env` loading when `NODE_ENV=test`/`VITEST=true`; sanitizes `/api/ai/status`.
  - **Commentary & Demo History:** Varied strictly grounded factual fallbacks (retaining `FOUR`/`SIX`), compact end-of-over summaries (`End of Over X` with extras/wides/no-balls), `All` / `Boundaries` / `Wickets` / `Overs` filters, smart scroll preservation with `"New deliveries"` pill, dismissible previous-cycle rollover banner (zero page reloads; preserves active real/archived match views & forms), and additive indexed `GET /api/matches/:id/history` & `/:cycleId` endpoints powering **Recent Demo Results**.
  - **Real Cricket UX Polish:** IST date grouping (`Today`, `Tomorrow`, dates) for `Upcoming`, local team/series search and format filters (`All` / `T20` / `ODI` / `TEST`) with zero extra upstream API calls, and honest free-tier recent-only results disclosure.
  - **Optional G2 AI Innings Summary:** Evaluated and **skipped** — at `~1,080` completed innings/day (`5` overs/innings at `2.5s`/ball), AI summaries exceed Google's `500` RPD free-tier quota by `> 2×`.
- **G1, Push Notifications & Voice Ask:** Intentionally not implemented.

### How Evaluators Can Test PWA & Match Insights
1. **Offline Scorecard:** Build and run locally (`npm run build && npm start`) or open the deployed site once online so the service worker caches the shell and IndexedDB saves the public scorecard. In Chrome DevTools → **Network → Offline**, reload the page: `"You're offline. Showing the last saved scorecard."` appears with `Saved (Offline)`, `Last updated`, `matchCycleId`, batters/bowler, and disabled network actions.
2. **What You Missed:** Go offline for ~10–15 seconds, then return online. After WS reconnect replays missed balls, the emerald **What You Missed** banner displays verified counts (click **Show details** for legal balls/wides/no-balls/highlights, or **×** to dismiss).
3. **Match Insights:** Click the collapsed **Match Insights** bar directly beneath the scoreboard to inspect **Explain Score** (+ **Explain cricket terms** glossary), **Chase Situation** (2nd innings), and **Recent Momentum** (after 2 completed overs).

---

## Deployment & Known Limitations

Full instructions: [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md).

**Honest Limitations:**
1. **Free-tier Gemini quota ceiling:** At 120 deliveries/call, continuous commentary uses ~`288` RPD out of `500` RPD, leaving ~`212` RPD for Chat Moderation & Ask the Match. Heavy concurrent evaluation traffic can still exhaust free-tier RPD; `AiQuotaUsage` enforces a hard `300` RPD cap and falls back honestly to labeled `factual-fallback`.
2. **Real cricket (CricketData.org) free-tier terms & latency:** Demo mode (`Live Simulation`) is always active and independent; Real Cricket mode uses CricketData.org's `100 hits/day` Lifetime Free tier (`90` daily app cap persisted atomically in MongoDB `ExternalApiQuota`, **fail-closed** if DB is unavailable). Registered free-tier responses carry ~30s+ lag (delayed summary data, no sub-second ball-by-ball push), are intended for personal/non-commercial/prototype use with visible attribution to CricketData.org, and prohibit key sharing, multi-account credit farming, or heavy commercial scraping/redistribution. Upgrading to a paid CricketData.org plan is required for commercial or high-volume real-cricket usage.
3. **Fail-closed chat moderation:** When `GEMINI_API_KEY` is missing or unreachable, chat safely returns HTTP `503` rather than letting unmoderated text through.
4. **Single-node WebSocket state & rate limiter:** Designed cleanly for a single always-on Node instance (handles 50+ concurrent clients in milliseconds). Multi-instance scaling requires Redis Pub/Sub and distributed rate limiting (see [ARCHITECTURE.md](./ARCHITECTURE.md)).
5. **Render free-tier sleep:** Render's `free` plan sleeps after 15 minutes idle, which pauses continuous simulation until woken (30–60s cold start). An always-on plan or keep-alive ping is required for continuous 24/7 operation through January 31, 2027.
6. **MongoDB Atlas M0 (512 MB) storage growth:** At 24/7 continuous play (`34,560` balls/day, zero automatic deletion), projected data + index storage exceeds `512 MB` in **~15–30 days** (~`1.0 GB` compressed / `1.77 GB` logical over 37 days through Jan 31, 2027). See the storage sustainability assessment in [TEST_REPORT.md](./TEST_REPORT.md).
7. **24-hour soak & manual screen-reader test:** An ~11.2-minute continuous run (`260/260` genuine Gemini) and live Render spot-checks passed, but a 24-hour unattended soak and manual NVDA/VoiceOver session have not been run.
