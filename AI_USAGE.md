# Honest AI Usage Log (`AI_USAGE.md`)

This file documents where AI is used at runtime inside **Krikbuzz Live** and where AI coding tools were used during development.

## 1. Runtime AI Inside the Application

Provider: **Google Gemini API** via the official `@google/genai` SDK.
Model: **`gemini-3.5-flash-lite`** (configurable via `GEMINI_MODEL`; updated from deprecated `gemini-2.5-flash` after live API verification returned `404` for new accounts).
Verified Free-Tier Quota (Google AI Studio): **15 RPM / 250,000 TPM / 500 RPD**.

| Feature | Purpose | Grounding, Validation & Quota Mechanism | Fallback Behavior |
|---|---|---|---|
| **Batched Commentary (`M6.1`)** | Generate one short factual sentence per delivery using only that ball's data | Private pre-generation into `PrivateStagedDelivery` (**120 deliveries per Gemini call** using compact `"1".."120"` IDs + `responseSchema`, `maxOutputTokens: 16384`, `timeout: 45s`, bounded retries). Every line is validated independently: exact ID match, no duplicates, single line `<= 180` chars, no invented shot/fielding terms, both bowler & striker names present, all numbers present in that delivery's own data, no false wicket claims. Daily quota tracked persistently in MongoDB (`AiQuotaUsage`, counting all attempts/retries/failures), capped at `GEMINI_COMMENTARY_DAILY_BUDGET=300` (**288 RPD** projected, reserving **212 RPD** for Chat & Ask). | Clearly flagged `commentarySource: "fallback"` factual text (never counted as Gemini success) |
| **Ask the Match (`M6.2`)** | Answer fan questions about the live match | Deterministic MongoDB stats computation (`matchStats.service.ts`), `<question>` delimiter tags, prompt-injection pattern check, unsupported-topic refusal, and `validateNumericalClaims()` verifying every number against the facts JSON. | Verified deterministic DB stats answer if Gemini hallucinates numbers or times out |
| **Fan Chat Moderation (`M5.3`)** | Block abusive, hateful, explicit, or threatening messages while allowing cricket criticism | `<message>` delimiter tags, strict JSON verdict parser (`{"allowed": boolean, "reason": string}`), returns HTTP `422` on rejection (never persisted or broadcast). | **Fail-closed:** returns HTTP `503` and blocks posting if Gemini is missing/unavailable (never silently approves) |

## 2. AI-Assisted Development Log

AI coding assistance was used during development (December 24, 2026) for:
- Scaffolding the monorepo structure (`shared/`, `server/`, `client/`, `tests/`).
- Generating initial implementations for Mongoose schemas, Express routes, WebSocket hub, React/Tailwind components, Dockerfile/Render blueprint, and automated Vitest + Playwright tests.
- Diagnosing and fixing real defects encountered during testing:
  - `AiCommentaryDocument` Mongoose `model` property collision (TS2430).
  - Missing Vite `ImportMeta` types (`client/src/vite-env.d.ts`).
  - Regex word-boundary mismatch for `"boundaries"` in `ask.service.ts`.
  - `structuredClone` `DataCloneError` on Mongoose `DocumentArray` proxies in `cricketEngine.service.ts` / `simulator.service.ts`.
  - Stale `commentaryQueue.clear()` deduplication set.
  - Cross-cycle delivery pills & excessive `aria-live` chatter in `ScoreboardCard.tsx`.
  - Simulator `setInterval` tick-skipping replaced with drift-compensated `setTimeout`.
  - 120-delivery batch JSON truncation (`maxOutputTokens: 8192` with 42-char UUIDs) resolved via compact `"1".."120"` IDs + `maxOutputTokens: 16384`.
  - Pre-submission fixes (December 25, 2026): bounded initial ball loading (`?recent=120`) with streaming WS cursor replay, `AskMatchPanel` per-cycle reset and delayed-response rejection, `AuthModal` focus trap and restore, relative doc links, and Atlas M0 storage projection assessment.
  - Bonus PWA Offline Scorecard (December 26, 2026): web app manifest, original SVG/PNG icons, build-versioned service worker (`client/sw.template.js` + Vite plugin with `{ ignoreVary: true }` fix for `Vary: Origin` CORS mismatch caught in Playwright), public-only IndexedDB scorecard cache, honest offline UI/disabled network actions, and `useAuth` offline-safe token handling.
  - Supporting UX Enhancements (December 26, 2026): pure rule-based `client/src/lib/matchInsights.ts` (zero AI API calls) powering incremental **What You Missed** reconnect summaries, **Explain Score** + 10-term cricket glossary, **Smart Chase Assistant**, and **Recent Momentum** inside one compact collapsible **Match Insights** card.
  - Final Audit Corrections (December 26, 2026): cricket phrasing (`"faced"` vs `"bowled"` for batting team), reusable `pluralize()` grammar fixes, sentence capitalization, clearing stale `lastBatchError` on successful Gemini batch recovery, and counting buffered live balls inside `replay_complete.replayedCount`.
  - Branch `feature/real-cricket-and-dual-theme` (December 26, 2026, uncommitted): added authorized CricketData.org v1 provider abstraction (zero AI calls, zero scraping, backend-only `CRICKET_API_KEY`, `15m`/`5m`/permanent cache, `singleflight`, UTC `90`/day budget), `MatchSelectorStrip`, `ExternalMatchView`, `DetailedScorecard`, complete Dark/Light/System theme system (anti-FOUC script, `localStorage`, offline theme switching, WCAG AA contrast overrides), and mocked Vitest/Playwright suites with visual screenshot QA. No live Gemini or CricketData.org API quota was consumed for these tests.
  - Production Polish & AI Reliability Branch (`feat/production-polish-and-ai-reliability`, December 26, 2026, uncommitted): audited all Gemini call paths and identified the uncounted per-ball fallback storm (`simulator` -> `commentaryQueue` when batch buffer empty), `429` daily-quota retry storms, and missing persistent cooldowns. Hardened `AiQuotaUsage` + unified `reserveGeminiCall()`, `parseGeminiErrorDetails()` (`RetryInfo`/`RESOURCE_EXHAUSTED`), sanitized `/api/ai/status`, varied factual fallbacks (retaining `FOUR`/`SIX`), commentary filters/end-of-over summaries/smart scroll, additive Demo history archive (`/api/matches/:id/history`), smooth cycle rollover banner, and IST-grouped `Upcoming` + local search/format filters. Evaluated optional G2 AI innings summary (`~1,080` innings/day vs `500` RPD limit) and skipped honestly to protect mandatory AI quota. Zero live Gemini or CricketData.org quota consumed.
  - Final Quota Timezone, SDK Retry & Security Audit (`feat/production-polish-and-ai-reliability`, December 26, 2026, uncommitted): corrected Gemini daily RPD reset window from UTC midnight to DST-aware **Pacific Time (`America/Los_Angeles`)** (`server/src/utils/geminiQuotaTime.ts`, matching https://ai.google.dev/gemini-api/docs/rate-limits) with non-destructive `$setOnInsert` migration from legacy `commentary:YYYY-MM-DD` UTC records while keeping CricketData.org strictly on UTC. Added unified `GEMINI_TOTAL_DAILY_BUDGET=500` combined cap (`300` commentary + `200` reserved), fail-closed `quota_unavailable` guard when MongoDB is disconnected, empty-buffer fallback guard (zero per-ball Gemini storm), `RetryInfo` preservation longer than local Pacific midnight, `server/src/config/env.ts` test-mode `.env` skip (preventing PowerShell empty-env key leaks during `npm test`), and verified `@google/genai v1.52.0` `apiCall` intentionally omits `httpOptions.retryOptions` so `fetch()` runs with `0` SDK retries while preserving HTTP `429` JSON error payloads. Replaced synthetic API-key test literal with runtime-assembled string (`0` secret hits). Added `{ matchId: 1, matchCycleId: 1, seq: 1 }` index on `DeliveryModel` (`IXSCAN`, `60/60/60`).
- Drafting and updating technical documentation (`README.md`, `ARCHITECTURE.md`, `INTERVIEW_PREPARATION.md`, `TEST_REPORT.md`, `REQUIREMENTS.md`, `AI_USAGE.md`).

All code, scoring math, security boundaries, and reported metrics are based on actual files and test executions in this workspace so the developer can explain every line in the 20-minute technical AI walkthrough.
