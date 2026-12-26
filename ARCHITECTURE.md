# Architecture — Krikbuzz Live (`ARCHITECTURE.md`)

## 1. High-Level System Architecture

```mermaid
flowchart LR
    subgraph Client["React + Vite + Tailwind Client"]
        UI["Scoreboard / Commentary / Predictions / Chat / Ask"]
        WSClient["useMatchSocket (Reconnect + Backoff + Gap Catch-up)"]
        API["REST API Client (JWT Bearer)"]
    end

    subgraph Server["Node.js + Express + ws Server"]
        REST["Express REST API (/api/*)"]
        Auth["JWT Auth & Role Middleware"]
        WSHub["Native WebSocket Hub (/ws?matchId&since)"]
        Sim["Authoritative Cricket Simulator (Mongo Lease)"]
        Pred["Prediction Settlement & Leaderboard"]
        Rate["Rolling Window Rate Limiter (5 / 10s)"]
        AIQ["Async Commentary Queue (Single-Ball Fallback)"]
        Batch["120-Ball Batch Pre-Generator (Compact IDs)"]
        Stats["Deterministic Match Stats Builder"]
        AISvc["Gemini AI Service (@google/genai · gemini-3.5-flash-lite)"]
    end

    subgraph DB["MongoDB (Mongoose)"]
        Users[(Users)]
        Matches[(Matches & MatchCycles)]
        Seq[(SequenceCounter)]
        Balls[(Deliveries)]
        Preds[(Predictions)]
        Chats[(ChatMessages)]
        Comm[(AiCommentary)]
        Staged[(PrivateStagedDelivery)]
        Quota[(AiQuotaUsage)]
    end

    Gemini["Google Gemini API"]

    UI --> API --> REST
    UI --> WSClient <--> WSHub
    REST --> Auth
    REST --> Pred
    REST --> Rate
    REST --> Stats
    Sim -->|"Private refill"| Batch
    Batch --> AISvc --> Gemini
    Batch --> Quota
    Batch --> Staged
    Sim -->|"Pop on schedule"| Staged
    Sim --> Seq
    Sim --> Balls
    Sim --> Matches
    Sim -->|"1. Broadcast immediately"| WSHub
    Sim -->|"2. Empty-buffer fallback"| AIQ
    Sim -->|"3. Over completed"| Pred
    AIQ --> AISvc
    AIQ --> Comm
    AIQ -->|"Update commentary"| WSHub
    Stats --> Balls
    Stats --> Matches
    REST --> AISvc
    Pred --> Preds
    REST --> Chats
    Auth --> Users
```

---

## 2. Database Relationships & Indexes

| Collection | Key Fields | Indexes & Constraints | Purpose |
|---|---|---|---|
| `Users` | `name`, `email`, `passwordHash`, `role` (`fan` \| `admin`) | Unique index on lowercase `email` | Authentication & server-side RBAC |
| `SequenceCounter` | `_id` (`match:<matchId>`), `seq` | Primary `_id` with atomic `$inc` | Guarantees monotonically increasing `seq` across restarts & match cycles |
| `Matches` | `matchId`, `currentCycleId`, `cycleNumber`, `status`, `currentInnings`, `target`, `innings`, `lockOwner`, `lockExpiresAt` | Unique `matchId`, index on `currentCycleId` | Authoritative match snapshot + atomic simulator lease |
| `MatchCycles` | `matchCycleId`, `matchId`, `cycleNumber`, `status`, `teams`, `target`, `resultText` | Unique `matchCycleId`, compound `(matchId, cycleNumber desc)` | Historical archive & isolation across auto-restarts |
| `Players` | `playerId`, `teamId`, `name`, `role` | Unique `playerId`, index on `teamId` | Squad rosters for simulated teams |
| `Deliveries` | `matchId`, `matchCycleId`, `seq`, `innings`, `over`, `overNumber`, `legalBall`, `extraType`, `runsBat`, `totalRuns`, `isWicket`, `commentary`, `commentarySource` | **Unique `(matchId, seq)`**; compound **`(matchId, matchCycleId, seq)`** (history & detail `IXSCAN` — deploy on production Atlas before scaling history!); compound `(matchId, matchCycleId, innings, overNumber)` | Persistent event log powering replay, stats, over scoring, and bounded match history |
| `Predictions` | `matchId`, `matchCycleId`, `userId`, `innings`, `over`, `bucket`, `status`, `actualRuns`, `actualBucket`, `pointsAwarded` | **Unique `(matchId, matchCycleId, userId, innings, over)`** | Race-free one-prediction-per-fan-per-over enforcement |
| `ChatMessages` | `matchId`, `matchCycleId`, `userId`, `userName`, `userRole`, `text`, `createdAt` | Compound `(matchId, createdAt desc)` & `(matchId, userId, createdAt desc)` | Persistent approved chat history |
| `AiCommentary` | `matchId`, `matchCycleId`, `seq`, `commentary`, `source`, `model`, `attempts`, `latencyMs`, `errorMessage` | **Unique `(matchId, seq)`** | Deduplicated AI commentary audit log & failure tracking |
| `PrivateStagedDelivery` | `matchId`, `draftId`, `draftOrder`, `matchCycleId`, `cycleNumber`, `outcome`, `deliveryData`, `nextState`, `commentary`, `commentarySource` | **Unique `draftId`**, **Unique `(matchId, draftOrder)`** | **Private internal-only** buffer of pre-generated upcoming deliveries & validated commentary; never queried by public APIs, WS, Ask, or Predictions |
| `AiQuotaUsage` | `_id` (`gemini:pt:YYYY-MM-DD`), `utcDate`, `quotaDate`, `quotaTimezone` (`America/Los_Angeles`), `migratedFrom`, `callsUsed`, `askCallsUsed`, `moderationCallsUsed`, `commentaryFallbackCalls`, `geminiLinesGenerated`, `fallbackLinesGenerated`, `cooldownUntil`, `dailyExhaustedUntil`, `cooldownReason`, `lastCallAt`, `lastError` | Primary `_id` with atomic conditional `findOneAndUpdate` (`callsUsed < 300` & combined `callsUsed+askCallsUsed+moderationCallsUsed < 500`) | Persistent daily Gemini quota & cooldown tracking across restarts aligned to **midnight Pacific Time** (`America/Los_Angeles`, DST-aware; legacy `commentary:YYYY-MM-DD` UTC docs migrated read-only via `$setOnInsert`, never deleted). Fails closed (`quota_unavailable`) if MongoDB is disconnected; honors `RetryInfo` longer than local reset; CricketData.org `ExternalApiQuota` stays strictly UTC |

---

## 3. WebSocket Event Flow & Race-Free Reconnection Recovery

Endpoint: `/ws?matchId=<id>&since=<seq>`

```mermaid
sequenceDiagram
    participant C as Reconnecting Client
    participant WS as MatchWebSocketHub
    participant DB as MongoDB (Deliveries)
    participant Sim as Simulator

    C->>WS: Connect /ws?matchId=demo&since=42
    Note over WS: Add client to room with isReplaying = true
    WS->>DB: Query { matchId: "demo", seq: { $gt: 42 } } sorted asc
    Sim->>WS: Live ball seq=46 arrives during DB read
    Note over WS: Client isReplaying=true -> buffer seq=46 in ballBuffer
    DB-->>WS: Returns balls [43, 44, 45]
    WS-->>C: Send ball 43, 44, 45 (update lastSentSeq = 45)
    Note over WS: Drain ballBuffer sorted asc, skip seq <= lastSentSeq
    WS-->>C: Send ball 46 (update lastSentSeq = 46)
    Note over WS: Flip isReplaying = false
    WS-->>C: Send replay_complete { replayedCount: 3, lastSeq: 46 }
    WS-->>C: Send latest snapshot
    Sim->>WS: Live ball seq=47 arrives
    WS-->>C: Send ball 47 immediately
```

Why this guarantees **zero missed balls** and **zero duplicates**:
1. Deliveries are **persisted to MongoDB before broadcasting**.
2. Joining the room with `isReplaying = true` happens **synchronously before** awaiting MongoDB.
3. Any live delivery emitted during the replay query is buffered in `ballBuffer` rather than dropped or sent out of order.
4. Both replay and buffer flush enforce `seq > lastSentSeq`.
5. Client-side (`useMatchSocket.ts`) also tracks `seenSeqRef`, reconnects with exponential backoff (`1s → 2s → 4s → ... max 15s + jitter`), sends `since=lastSeqRef.current`, and performs REST gap catch-up if a gap is ever detected.
6. Dead connections are reaped by a 25-second WebSocket `ping`/`pong` heartbeat.

---

## 4. Prediction Scoring & Assumptions

- **Buckets:** `0-5`, `6-10`, `11+`
- **Scoring:**
  - Exact bucket: **10 points**
  - Adjacent bucket (`0-5` ↔ `6-10`, or `6-10` ↔ `11+`): **3 points**
  - Non-adjacent (`0-5` ↔ `11+`): **0 points**
- **Documented Assumptions:**
  - `over` is **1-indexed** (`over: 1` = balls `0.1`–`0.6`, `over: 2` = balls `1.1`–`1.6`).
  - An over **locks as soon as its very first delivery is bowled — including illegal deliveries** (wides or no-balls).
  - Actual over runs **include all extras** (wides & no-balls) bowled during that over.
  - One prediction per fan per `(matchCycleId, innings, over)` is guaranteed at the database layer via a compound unique index, eliminating race conditions under concurrent requests.
  - Settlement uses an atomic conditional update (`{ _id, status: 'pending' }`), making scoring strictly **idempotent**.
  - `matchCycleId` scopes predictions and leaderboards so restarted demo cycles never mix points from prior matches.

---

## 5. AI Architecture & Hallucination Prevention

### Quota-Efficient 120-Delivery Batched Pre-Generation (`batchCommentary.service.ts`)
- At 1 ball / `2.5s` (`34,560` balls/day), single-ball commentary exceeds the verified `500` RPD free tier on `gemini-3.5-flash-lite`.
- The simulator privately simulates up to **120 upcoming deliveries** into `PrivateStagedDelivery` (no public `seq` assigned!) and generates all 120 commentary lines in **one structured JSON Gemini request** using compact IDs (`"1".."120"`) instead of 42-char UUIDs to prevent `maxOutputTokens` truncation (`~2,782–3,216` output tokens vs `16,384` cap).
- **Daily budget:** `34,560 ÷ 120 = 288` RPD (**<= `300` cap** enforced persistently via `AiQuotaUsage`), reserving **`212` RPD** for Chat Moderation & Ask the Match.
- **Future-data protection & prediction integrity:** No public REST route, WebSocket event, Ask the Match query, or prediction endpoint ever reads `PrivateStagedDelivery`. Predictions remain open until a delivery is popped, assigned its public `seq`, persisted to `DeliveryModel`, and broadcast at its scheduled time (drift-compensated `setTimeout` scheduler).
- **Independent per-line validation:** Exact ID match, no duplicates, single line `<= 180` chars, no invented shot/fielding terms, both bowler & striker names present, all numeric tokens strictly present in that ball's data, and no false wicket claims. Any invalid/missing line falls back honestly to labeled `factual-fallback`.

### Single-Ball Commentary (Empty-Buffer Async Fallback Queue)
- Scoreboard delivery broadcasts **never wait** for Gemini.
- `commentaryQueue.enqueue(delivery)` runs asynchronously with bounded concurrency (`GEMINI_CONCURRENCY`, default 2) and deduplication by `${matchId}:${seq}` + DB unique index.
- Prompt receives **only** that single ball's JSON facts.
- A sanitizer enforces a single concise line, and a filter rejects invented shot/fielding terms (`cover drive`, `yorker`, `long-off`, etc.).
- Timeouts (`8s`) and bounded retries (`2` with backoff) handle transient `429`/`503` errors.
- On failure or unconfigured key, a clearly flagged factual fallback (`commentarySource: "fallback"`) is stored and broadcast — **never counted as Gemini success**.

### Ask the Match (Grounded Q&A)
1. **Prompt-injection filter** blocks override/jailbreak attempts before calling Gemini.
2. **Topic scope filter** immediately refuses unsupported topics (weather, player salaries, IPL history, betting odds).
3. **Deterministic stats engine** (`matchStats.service.ts`) computes all counts, run rates, top scorer, best bowler, boundaries, extras, and last over directly from MongoDB.
4. **Numeric claim verification** (`validateNumericalClaims`) extracts every number in Gemini's output and verifies it exists in the verified facts JSON. If Gemini hallucinates any unsupported number, its output is discarded and a deterministic answer is returned instead.

### Fan Chat Moderation (Fail-Closed)
1. Rolling window rate limiter enforces max **5 messages per 10 seconds per user** (`429` + `Retry-After`).
2. Duplicate message spam within 5 seconds returns `409`.
3. Gemini classifies only text wrapped in `<message>` tags and must return strict JSON `{ "allowed": boolean, "reason": string }`.
4. Rejected messages return **HTTP `422`**, are never saved, and are never broadcast.
5. If Gemini fails, times out, or is unconfigured, the server **fails closed with HTTP `503`** — unmoderated messages are never silently approved.

---

## 6. Security Decisions

- Public `POST /api/auth/signup` **hardcodes** `role: 'fan'` and ignores any client-supplied role.
- Admin accounts are provisioned solely through `npm run seed:admin` reading environment variables.
- Passwords are hashed with `bcryptjs` (salt rounds 10); `passwordHash` is never returned in API responses.
- `requireAuth` verifies JWT signature **and** checks the user in MongoDB so role changes/deletions take effect immediately.
- `helmet`, explicit `CORS_ORIGIN`, Zod input validation on every endpoint, and `128kb` JSON body limit.
- Zero credentials in frontend bundle (`VITE_*` variables contain only optional public base URLs).

---

## 7. Performance Trade-offs & Scaling to 100,000 Concurrent Fans

### What Breaks First at 100,000 Concurrent Fans?
1. **Single Node.js Process Memory & Event Loop (Fan-out bottleneck):**
   - Holding 100k open TCP/WebSocket sockets on one process consumes ~2–5 GB RAM just for socket buffers and TLS state.
   - Serializing and writing 100k JSON frames sequentially in a single `for` loop introduces head-of-line blocking and pushes tail latency past 1 second.
2. **MongoDB Reconnect Replay Stampede:**
   - If a brief blip disconnects 100k fans at once, 100k simultaneous `DeliveryModel.find({ seq: { $gt: since } })` queries will saturate MongoDB CPU and connection pools.
3. **In-Memory Chat Rate Limiter:**
   - `RollingWindowRateLimiter` stores timestamps in process RAM — across multiple Node instances, a user could bypass the 5/10s limit by hitting different pods.
4. **LLM Quota & Cost:**
   - If 100k users call Ask the Match or Chat simultaneously, Gemini RPM/TPM limits are hit immediately without caching and queueing.

### How We Would Scale Beyond One Instance
1. **Horizontal WebSocket Gateway Tier + Redis Pub/Sub:**
   - Run multiple stateless WS gateway nodes (behind an L4/L7 load balancer with WebSocket upgrade support).
   - Keep **one** singleton simulator (already protected by our MongoDB lease) publishing each delivery once to a Redis Pub/Sub channel (or Redis Streams). Each gateway fans out only to its locally connected sockets (~2k–5k per pod).
2. **Shared Hot Replay Cache (Redis Sorted Set / Ring Buffer):**
   - Cache the last ~200 deliveries per match in Redis so 99% of reconnecting clients replay from RAM in sub-millisecond time without touching MongoDB.
   - Add client reconnect jitter (already implemented) to spread reconnection bursts.
3. **Distributed Rate Limiting:**
   - Move the rolling-window rate limiter to Redis (`ZREMRANGEBYSCORE` + `ZCARD` + `ZADD` via Lua script).
4. **Pre-serialized Payloads & Backpressure:**
   - We already call `JSON.stringify(msg)` once per broadcast instead of once per client. At 100k scale, also drop/close slow consumers whose `ws.bufferedAmount` exceeds a threshold.
5. **Read-Through Cache for Ask the Match:**
   - Cache common questions ("current score", "top scorer") keyed by `(matchId, lastSeq)` in Redis for instant zero-LLM-cost responses.

---

## 8. Bonus Feature — Progressive Web App (PWA) & Offline Scorecard

- **Manifest & Original Icons:** `client/public/manifest.webmanifest` (`name: "Krikbuzz Live"`, `short_name: "Krikbuzz"`, `display: "standalone"`, `theme_color`/`background_color: "#050b18"`) with original SVG + PNG icons (`192×192`, `512×512`, `512×512` maskable, `180×180` Apple touch icon).
- **Build-Time Versioned Service Worker:** `client/sw.template.js` + Vite `pwaServiceWorkerPlugin` (`client/vite.config.ts`) inject a SHA-256 content-hashed `CACHE_VERSION` and the exact generated static asset list into `client/dist/sw.js`.
  - **HTML navigations:** Network-First with offline fallback to cached `/index.html`.
  - **Hashed `/assets/*`:** Cache-First with `{ ignoreVary: true }` (prevents `Vary: Origin` CORS mismatch between install precache and `<script type="module" crossorigin>`).
  - **Strict bypass rules:** Never intercepts or caches non-`GET` requests, cross-origin requests, `/api/*`, `/ws`, `/sw.js`, or requests with `Authorization` headers.
  - **Safe upgrades:** Old `krikbuzz-shell-*` caches are purged on `activate`, `sw.js` is served with `Cache-Control: no-cache, no-store, must-revalidate`, and `usePwa` triggers `registration.update()` when returning online.
- **Public-Only IndexedDB Store (`client/src/lib/offlineStore.ts`):** Database `krikbuzz-offline` (v1), object store `scorecards` keyed by `matchId`. Explicitly whitelists public `MatchSummary` and up to `18` recent public `DeliveryPayload` items (with `matchCycleId`, `lastSeq`, and `savedAt`). Never stores tokens, passwords, emails, predictions, chat messages, admin data, or API keys.
- **Honest Offline UX & Sync Recovery:**
  - Offline mode displays `"You're offline. Showing the last saved scorecard."` (or a clear empty-offline message if no snapshot exists yet), replaces `Live` with `Saved (Offline)`, shows `matchCycleId` and `Last updated`, and disables Chat, Predictions, Ask the Match, Admin controls, and Auth submit.
  - On reconnect, `useMatchSocket` reconnects via the existing WS hub with `since = lastSeqRef.current`, recovers missed balls (including across match cycle changes) with zero duplicates, refreshes REST state, updates IndexedDB, and removes the offline banner only after sync succeeds.
  - `useAuth` clears stored JWTs only on `401`/`403` auth errors (never on offline network failures).

---

## 9. Supporting Product Enhancements — `What You Missed` & `Match Insights`

All four enhancements live strictly on the frontend in pure TypeScript (`client/src/lib/matchInsights.ts`) with **zero** backend API changes, **zero** extra WebSocket connections, **zero** new DB collections/writes, **zero** Gemini API calls, and **zero** new npm dependencies:

1. **Incremental `What You Missed` Recovery Algorithm:**
   - Captures a `RecoveryBaseline` only after the client has already synced once (online REST load, WS snapshot, or offline IndexedDB snapshot) — never on a first-ever visit.
   - Uses a contiguous `lastSeqSeen` high watermark plus a bounded `recentSeqs` array (max `128`) and bounded `highlights` list (max `5`) so even **800+ missed deliveries** are summarized in O(1) memory while the displayed `balls` list stays capped at `120`.
   - Resets segment counters immediately on `matchCycleId` or `innings` transitions so Cycle 1 / Innings 1 stats are **never** mixed into or compared against Cycle 2 / Innings 2.
   - Marks `partial: true` if a sequence gap occurs; never shows a banner if `0` deliveries were missed; uses polite `role="status"` so active login/signup forms are never interrupted.
2. **Cricket in Simple Words (`buildScoreExplanation` + `CRICKET_GLOSSARY`):**
   - Deterministic plain-English templates covering 1st innings, 2nd innings, zero legal balls, completed, all-out, tied matches, and saved offline scorecards (`"In the last saved scorecard, ..."`).
   - Expandable 10-term glossary (`Runs`, `Wickets`, `Overs`, `CRR`, `RRR`, `Target`, `Strike rate`, `Economy`, `Wide`, `No-ball`). Explicitly labeled rule-based (no AI).
3. **Smart Chase Assistant (`buildChaseSummary`):**
   - Runs strictly during Innings 2 using exact integer `legalBalls` (never decimal cricket notation like `3.5`).
   - Reuses `calculateRequiredRunRate` and `calculateRunRate` from `@krikbuzz/shared`.
   - Compares RRR against CRR only once `legalBallsBowled >= 6` (1 full over). Labels: `On pace` (`RRR <= CRR && RRR < 11`), `Needs to accelerate` (`0 < RRR - CRR <= 3 && RRR < 11`), `High scoring pressure` (`RRR >= 11 || RRR - CRR > 3`), `Target reached`, or `Chase ended`. Early innings (`< 6` balls) uses RRR thresholds only (`< 8`, `8–10.99`, `11+`). Never invents win probabilities.
4. **Match Momentum (`buildMomentumSummary`):**
   - Groups already-loaded `balls` strictly matching active `matchCycleId` and `innings` (deduped by `seq`; zero extra fetches).
   - Counts only genuinely completed overs (`legalBalls === 6`), summing `totalRuns` (including extras), wickets, fours, and sixes, and compares the latest two completed overs. Handles `0` and `1` completed overs honestly.
   - Performance impact: `+20.72 kB` raw (`+4.13 kB` gzip) JS and `+0.91 kB` raw (`+0.13 kB` gzip) CSS.

---

## 10. Dual-Match Real Cricket Architecture & Theme System (`feature/real-cricket-and-dual-theme`)

### Real Cricket Provider Abstraction (`server/src/services/cricketProvider.types.ts`, `cricketDataCache.service.ts`, `externalCricket.service.ts`)
- **Provider selected:** **CricketData.org / CricAPI v1** (`https://api.cricapi.com/v1`) — lifetime `$0/month` free tier (no credit card), **`100 hits/day`**, covering international/IPL/domestic/women's matches, schedules, scores, and scorecards (`currentMatches`, `match_scorecard`). Free-tier data carries a few-minutes lag (near-live/delayed). Rejected alternatives: **Sportmonks Cricket** (14-day trial only; paid plans from `€29/mo`) and **Entity Sport** (dev/test sandbox only; paid plans from `$150/mo`).
- **Quota math vs `100 hits/day` free tier (continuous single-endpoint polling):**

| Poll Interval | Calls / Day | Free Tier Fit |
|---:|---:|---|
| `15s` | `5,760` | Exceeds by 57.6× |
| `30s` | `2,880` | Exceeds by 28.8× |
| `60s` | `1,440` | Exceeds by 14.4× |
| `120s` | `720` | Exceeds by 7.2× |
| `300s` (5 min) | `288` | Exceeds by 2.9× |
| `900s` (15 min) | `96` | Fits (on-demand only: `90` budget cap) |

- **Design choices:**
  - Strictly additive routes under `/api/cricket/*`; zero changes to `/api/matches/*` or `/ws`.
  - **On-demand fetching only** (zero background polling) + `CricketDataCache` (`15m` match list TTL, `5m` live scorecard TTL, permanent cache for completed/abandoned/cancelled matches) + `singleflight` concurrent request deduplication so simultaneous users never multiply outbound calls.
  - **Persistent atomic quota (`ExternalApiQuota` MongoDB model + `ProviderQuotaManager`):** Keyed strictly by UTC date (`<provider>:YYYY-MM-DD`, never local midnight) to match CricketData.org's reset schedule. Atomically reserves quota via conditional `findOneAndUpdate` **before** every upstream HTTP request (including `currentMatches`, `/matches` upcoming top-up, scorecards, failures, timeouts, and retries), reconciles provider-reported `hitsToday`/`hitsLimit` using `$max`, persists `Retry-After` cooldowns across restarts, and **fails closed** (`quota_unavailable`) if MongoDB is disconnected or throws so disconnects can never silently reset or bypass the `90`/day budget. Serves permitted stale cached data marked `isStale: true` when quota is exhausted or unavailable without affecting `AiQuotaUsage` or the demo simulator.
  - **Primary feed & bounded fallback:** Calls unpaginated **`/v1/cricScore`** once per `15m` cache window (`1` hit total for ~`150` matches covering Live, Upcoming, and Results — preventing the `currentMatches?offset=0` page-1 blind spot that previously hid active Test matches on `offset=25` and reducing refresh cost from `3` hits to `1`). Falls back to bounded paginated `/v1/currentMatches` (max `4` pages, atomic per-page reservation) **only** when `cricScore` fails with a non-quota/non-rate-limit error or returns zero usable records. `cricScore` omits `venue` (left honestly `null`) while sharing identical UUID `id` values with `match_scorecard?id=<id>`.
  - **Conservative match classification & label normalization:** Terminal states (`Abandoned`, `Cancelled`, `Completed`) always override score arrays; confirmed `Stumps` / `Lunch` / `Tea` / `Innings Break` / `Rain Delay` / `Interrupted` matches with existing scores route to `live` (never `upcoming`); multi-day Test detection checks `matchType`, `name`, and `status` (`Day \d+:`, `stumps`, `lunch`, `tea`) so Test matches omitting `matchType` retain the 6-day staleness window; stale historical fixtures become `Data Unavailable`; inconsistent `matchStarted: true` flags with `"Match starts at..."` become `Scheduled`; ambiguous non-empty score arrays are never assumed `Live`; naive `dateTimeGMT` values append `'Z'` for accurate IST conversion; unambiguous inning labels normalize (`"uzbekistan Inning 1"` → `"Uzbekistan Innings 1"`) while malformed multi-team strings (`"Thailand,Uzbekistan Inning 1"`) stay verbatim without guessing.
  - `ExternalMatchView` strictly isolates real matches from demo Predictions, Fan Chat, AI Commentary, and Ask the Match so real and simulated data never mix.
  - API key (`CRICKET_API_KEY`) lives exclusively on the backend; never bundled into `client/dist/` or exposed in responses.

### Dual Theme System (`client/index.html`, `client/tailwind.config.js`, `client/src/index.css`, `useTheme.ts`, `ThemeSwitcher.tsx`)
- Supports **Dark** (`#060D18 / #0F1B32 / #14233B / #10B981 / #F8FAFC / #94A3B8 / #24334A`), **Light** (`#F5F7FA / #FFFFFF / #F0F4F8 / #047857 / #111827 / #475569 / #E2E8F0`), and **System** (`prefers-color-scheme` listener).
- Tailwind `darkMode: 'class'` mapped to CSS custom properties; synchronous inline script in `client/index.html` applies stored preference before first paint (zero FOUC).
- Persists preference in `localStorage` (`krikbuzz_theme`), updates `<meta name="theme-color">` dynamically (`#060d18` / `#f5f7fa`), switches cleanly offline, respects `prefers-reduced-motion: reduce`, and applies WCAG AA Light Mode overrides (including `#047857` primary, `#0284c7` four pill, `#e11d48` wicket pill with white text).
