# Krikbuzz Live: A Live Cricket Match Centre with AI

## Challenge
India AI Open – AccioJob Round 2
Track: Full Stack Developer – Build

## Overview
Build Krikbuzz Live, a real-time cricket match centre with AI. Scores must update within one second for all connected fans. Users who lose their network connection must recover every missed delivery.

## Architecture Expected
- Mobile-first web client with live scoreboard, ball-by-ball feed, predictions, leaderboard, fan chat and Ask the Match.
- REST API and WebSocket hub.
- Always-live demo match with ID `demo`.
- Generate at least one ball every 3 seconds and loop forever.
- Persistent storage for users, balls, predictions and chat.
- LLM for commentary, Q&A and moderation.

## Tech Stack
Any stack is allowed.

## Required API Contract

- `GET /api/health`
  Response: `{"status":"ok"}`

- `POST /api/auth/signup`
  Body: `{email,password,name}`

- `POST /api/auth/login`
  Body: `{email,password}`

- Authentication response:
  `{"token":"...","user":{...}}`
  Use Bearer token authentication.

- `GET /api/matches`

- `GET /api/matches/:id/balls?since=<seq>`
  Response: `{"balls":[...]}`
  Return every ball after seq.

- WebSocket: `/ws?matchId=<id>&since=<seq>`
  Every ball must be a JSON message with `"type":"ball"` and an increasing integer `"seq"`.

- `POST /api/matches/:id/predictions`
  Body: `{innings,over,bucket}`
  Buckets: `0-5`, `6-10`, `11+`

- `GET /api/matches/:id/leaderboard`

- `POST /api/matches/:id/chat`
  Body: `{text}`

- `POST /api/matches/:id/ask`
  Body: `{question}`
  Response: `{"answer":"..."}`

- `POST /api/matches/:id/simulate`
  Admin only.

## Mandatory Requirements

### M1 – Auth and Roles
Sign up and log in. Enforce fan and admin roles on the server.

### M2 – Live Feed
Store every delivery with a sequence number.
Display accurate runs, wickets, overs using legal balls only, and run rate.

### M3 – Realtime
Broadcast every delivery to all connected fans within one second.
Reconnecting clients send their last sequence number and receive every missed ball in order before receiving live deliveries.

### M4 – Predictions
Fans predict the runs bucket for the upcoming over before it begins.

- Buckets: `0-5`, `6-10`, `11+`
- Lock predictions when the over starts.
- One prediction per fan per over.
- Score predictions after the over.
- 10 points for the correct bucket.
- 3 points for the adjacent bucket.
- Live leaderboard.

### M5 – Fan Chat
- Real-time chat per match.
- Rate limit: 5 messages per 10 seconds.
- AI moderation must block abuse.
- Return HTTP 422 for abusive messages.

### M6 – AI
- Generate one line of AI commentary for every ball using only that ball's data.
- AI commentary must never block the live feed.
- Ask the Match must answer questions using stored match data.
- Never invent statistics.
- Refuse questions that cannot be answered using available data.

### M7 – Product Quality
- Responsive mobile-first UI.
- Loading states.
- Empty states.
- Error states.
- Keyboard accessibility.
- Screen-reader accessibility.

## Good-to-Have Features

G1: Scale WebSocket hub across two instances using Redis Pub/Sub.

G2: AI innings summary with three highlights when an innings ends.

## Bonus Features

- Push notifications for wickets.
- PWA with offline scorecard.
- Voice Ask the Match.

## Evaluation

| Area | Points |
|---|---:|
| Auth and roles | 10 |
| Live feed and data model | 12 |
| Realtime | 20 |
| Predictions and leaderboard | 15 |
| Fan chat | 10 |
| AI features | 18 |
| Engineering | 15 |
| Total | 100 |
| Bonus | +30 |

Realtime testing includes 50 simultaneous clients receiving every ball within one second and reconnect replay.

Engineering evaluation includes contract tests, unit tests, documentation, commits and UX.

## AI Walkthrough

Project evaluation: 50%
AI walkthrough: 50%

Walkthrough duration: 20 minutes.

Expected discussion topics:

- How reconnecting fans receive missed balls.
- How AI hallucinations are prevented.
- What breaks first at 100,000 concurrent fans.

## Competition Rules

- Solo participation.
- Any technology stack and AI development tools are allowed.
- Participant must understand every line shipped.
- Mandatory features count only if they work on the deployed application.

## Submission Requirements

Deadline: December 27, 2026, 11:59 PM IST.

- Public GitHub repository created after December 21, 12 AM.
- Genuine development commits across five days.
- Publicly accessible working application.
- Application must remain available until January 31, 2027.
- Live link must work in an incognito window.
- No secrets in the repository or Git history.
- Three-line project description within 600 characters.
- Repository and live links lock after submission.

## Required Documentation

README.md:
- Setup instructions.
- .env.example.
- Test login credentials.
- Feature implementation status.
- AI usage log.

ARCHITECTURE.md:
- Architecture diagram.
- Data model.
- Engineering trade-offs.

Preserve all required endpoint names and tool names exactly.
