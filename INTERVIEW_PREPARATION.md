# Technical Interview Preparation (`INTERVIEW_PREPARATION.md`)

A beginner-friendly walkthrough guide for the 20-minute **Krikbuzz Live** technical evaluation.

---

## 1. Two-Minute Project Summary

Krikbuzz Live is a real-time T20 cricket match centre built with **React + TypeScript + Vite + Tailwind**, **Node.js + Express + native `ws` WebSockets**, **MongoDB (Mongoose)**, and **Google Gemini AI (`@google/genai`)**.

A server-authoritative simulator generates a delivery every ~2.5 seconds for match `demo`, saves it to MongoDB with a monotonically increasing integer `seq`, broadcasts it over WebSocket in under a second, runs AI commentary in a non-blocking background queue, settles over predictions automatically with a live leaderboard, moderates fan chat with Gemini (returning HTTP `422` for abuse), and answers match questions using deterministic MongoDB stats verified against hallucinations.

---

## 2. Important Files and What They Do

| File | Responsibility |
|---|---|
| `shared/src/cricket.ts` | Pure cricket math (`formatOvers`, `calculateRunRate`, `calculateRequiredRunRate`, `getRunsBucket`, `scorePredictionBucket`). Shared between backend and frontend so rules never drift. |
| `shared/src/validation.ts` | Zod request validation schemas for signup, login, predictions, chat, ask, and simulate. |
| `server/src/models/SequenceCounter.ts` | Atomic `$inc` counter ensuring `seq` increases forever across match loops and server restarts. |
| `server/src/services/cricketEngine.service.ts` | Pure state transition function `applyBallOutcome()` handling wides, no-balls, wickets, strike rotation, overs, innings transitions, targets, and results. |
| `server/src/services/simulator.service.ts` | Background loop with MongoDB lease locking (prevents duplicate simulators), persists deliveries *before* broadcasting, triggers async commentary and over settlement. |
| `server/src/ws/hub.ts` | Native `ws` WebSocket hub implementing `/ws?matchId=<id>&since=<seq>`, race-free replay buffering, duplicate suppression, and 25s ping/pong heartbeats. |
| `server/src/services/prediction.service.ts` | Locks overs on first ball (including illegal deliveries), prevents concurrent duplicates with a MongoDB unique index, and performs idempotent scoring. |
| `server/src/services/rateLimit.service.ts` | Rolling-window rate limiter enforcing max 5 chat messages per 10 seconds per user (`429`). |
| `server/src/services/ai.service.ts` | Gemini integration with timeout, retry backoff, single-ball commentary grounding filter, factual fallback tracking, and fail-closed chat moderation. |
| `server/src/services/commentaryQueue.service.ts` | Async background queue with bounded concurrency and deduplication so the scoreboard never waits for Gemini. |
| `server/src/services/matchStats.service.ts` | Computes all match facts deterministically from MongoDB for Ask the Match. |
| `server/src/services/ask.service.ts` | Prompt-injection defense, unsupported-topic refusal, Gemini call, and numeric claim validator. |
| `client/src/hooks/useMatchSocket.ts` | Manages initial REST hydration, WebSocket live updates, `lastSeq` tracking, exponential backoff reconnect, and REST gap catch-up. |

---

## 3. Core Walkthrough Questions & Clear Answers

### Q1: How do reconnecting fans receive every missed ball without gaps or duplicates?
> "Every delivery is assigned an atomic, monotonically increasing integer `seq` and saved to MongoDB **before** it is broadcast. On the client, `useMatchSocket` tracks `lastSeq` and reconnects to `/ws?matchId=demo&since=<lastSeq>` using exponential backoff. On the server (`hub.ts`), the new client is immediately placed in the match room with `isReplaying = true` **before** we query MongoDB. Any live ball emitted while the DB query is in flight is pushed into that client's `ballBuffer`. Once we finish sending missed DB balls (`seq > since`), we sort and drain `ballBuffer`, skipping any ball with `seq <= lastSentSeq`. Only then do we flip `isReplaying = false`. That makes the replay-to-live handoff completely race-free."

### Q2: How do you prevent AI hallucinations in commentary and Ask the Match?
> "We use three separate defenses:
> 1. **Single-ball commentary:** We pass *only* that single delivery's JSON facts (bowler, striker, runs, extra type, wicket, score). After Gemini responds, we strip newlines and check against a list of forbidden invented shot/fielding terms like `cover drive`, `yorker`, or `mid-wicket`. If rejected or if Gemini fails, we return a clearly labeled `fallback` string instead of making things up.
> 2. **Ask the Match:** The LLM never computes stats itself. `matchStats.service.ts` calculates runs, wickets, run rate, boundaries, top scorer, best bowler, and last over deterministically from MongoDB. We pass that JSON to Gemini inside strict boundaries, defend against prompt injection, refuse off-topic questions like weather or player salaries, and run `validateNumericalClaims()` to ensure every number in Gemini's reply actually exists in our verified facts JSON. If Gemini invents a number, we discard it and return our deterministic answer.
> 3. **Chat Moderation (Fail-Closed):** If Gemini moderation fails or is unconfigured, we return HTTP `503` instead of silently approving unmoderated messages."

### Q3: What breaks first at 100,000 concurrent fans, and how do you fix it?
> "Three things break first:
> 1. **Single-node WebSocket fan-out:** 100k sockets consume gigabytes of RAM and block the event loop during broadcast loops. Fix: run multiple horizontal WS gateway instances behind a load balancer and publish balls from the singleton simulator through **Redis Pub/Sub**.
> 2. **MongoDB replay stampede:** If 100k users disconnect briefly and reconnect together, 100k MongoDB queries hit at once. Fix: keep the last ~200 balls per match in a **Redis ring buffer** so replays hit RAM, and add reconnect jitter on clients.
> 3. **In-memory rate limiter:** Across multiple server instances, per-process Maps don't share state. Fix: move chat rate limiting to **Redis** sorted sets. Also cache common Ask the Match answers by `(matchId, lastSeq)` to avoid hitting Gemini quotas."

### Q4: How do you calculate overs and run rate correctly?
> "Illegal deliveries (wides and no-balls) add runs to the team total and bowler's runs conceded, **but never increment `legalBalls`**. Overs are computed as `Math.floor(legalBalls / 6) + '.' + (legalBalls % 6)`. Run rate uses **legal balls directly**: `(runs / legalBalls) * 6` — never dividing by decimal over notation like `1.3` (which would wrongly treat 9 balls as 1.3 instead of 1.5 overs)."

### Q5: How do you prevent race conditions in predictions?
> "Two ways: first, a MongoDB **compound unique index** on `{ matchId, matchCycleId, userId, innings, over }`. Even if a user fires 3 concurrent requests in the same millisecond, MongoDB lets only 1 insert succeed and rejects the others with duplicate key error `11000`, which we map to HTTP `409`. Second, prediction locking checks both `DeliveryModel.exists({ matchId, matchCycleId, innings, overNumber })` (catching even an illegal wide bowled as the first ball) and the match snapshot flag. Settlement uses `findOneAndUpdate({ _id, status: 'pending' }, ...)` so double-settlement never awards points twice."

### Q6: How do you stop users from signing up as admin?
> "Public `POST /api/auth/signup` validates only `{ name, email, password }` with Zod and **hardcodes `role: 'fan'`** on insert — any extra `role: 'admin'` field is ignored. Admins can only be created via the CLI script `npm run seed:admin` using environment variables. Every protected admin endpoint runs both `requireAuth` (verifying JWT + DB lookup) and `requireAdmin`."

### Q7: Why does `matchCycleId` exist alongside `matchId: 'demo'`?
> "The demo match loops forever while keeping `seq` increasing forever (so reconnecting clients never get confused by sequence resets). Without `matchCycleId`, predictions and leaderboard points from Match #1 would mix with Match #2! Scoping deliveries, predictions, and leaderboards by `matchCycleId` keeps every match loop clean while keeping `seq` strictly monotonic."

---

## 4. Real Bugs / Edge Cases Caught During Engineering

1. **Duplicate `lastDelivery.innings` comparison in `matchStats.service.ts`:** During initial drafting, the `lastOverSummary` check accidentally compared `lastDelivery.innings === lastDelivery.innings` (always true) and repeated a filter three times. Refactored into clean `currentOverLegalCount` and `priorDeliveries` checks.
2. **Missing HTTP `Retry-After` header on `429` rate-limit responses:** `errorHandler` returned `retryAfterSeconds` in JSON body but omitted the standard `Retry-After` header. Fixed in `server/src/utils/errors.ts`.
3. **Express types version mismatch (`@types/express@^5` with `express@^4`):** Fixed `server/package.json` to `@types/express@^4.17.21` to match Express 4 runtime cleanly.
4. **Wide/no-ball locking edge case:** Checked that `currentOverStarted = true` is set even when the very first ball is an illegal wide or no-ball, locking predictions immediately while keeping `legalBalls === 0`.
