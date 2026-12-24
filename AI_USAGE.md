# Honest AI Usage Log (`AI_USAGE.md`)

This file documents where AI tools were used during the development of **Krikbuzz Live** and where AI is used at runtime inside the application.

## 1. Runtime AI Inside the Application

Provider: **Google Gemini API** via the official `@google/genai` SDK (configurable via `GEMINI_MODEL`, defaulting to `gemini-2.5-flash`).

| Feature | Purpose | Grounding / Safety Mechanism | Fallback Behavior |
|---|---|---|---|
| Single-ball commentary (`M6`) | Generate one short factual sentence per delivery using only that ball's data | JSON-only single-ball prompt, forbidden shot/fielding term filter, max 180-char single-line sanitizer, async non-blocking queue | Clearly flagged `commentarySource: "fallback"` factual text (never counted as Gemini success) |
| Ask the Match (`M6`) | Answer fan questions about the live match | Deterministic MongoDB stats computation (`matchStats.service.ts`), `<question>` delimiter tags, prompt-injection pattern check, unsupported-topic refusal, numeric claim verification against facts JSON | Verified deterministic stats answer if Gemini hallucinates numbers or times out |
| Fan Chat Moderation (`M5`) | Block abusive, hateful, explicit, or threatening messages | `<message>` delimiter tags, strict JSON verdict parser (`{"allowed": boolean, "reason": string}`), returns HTTP `422` on rejection | **Fail-closed:** returns HTTP `503` and blocks posting if Gemini is missing/unavailable (never silently approves) |

## 2. AI Development Tool Usage

AI coding assistance was used during development for:
- Scaffolding the monorepo structure (`shared/`, `server/`, `client/`, `tests/`).
- Generating initial implementations for Mongoose schemas, Express routes, WebSocket hub, React components, Tailwind styling, and automated Vitest tests.
- Debugging test/lint/typecheck issues and drafting documentation (`README.md`, `ARCHITECTURE.md`, `INTERVIEW_PREPARATION.md`, `TEST_REPORT.md`).

All code, cricket scoring rules, security boundaries (server-side role checks, unique DB constraints, fail-closed moderation, monotonic sequence counters), API contracts, and test results are reviewed and verified so the developer can explain every file in the 20-minute technical AI walkthrough.
