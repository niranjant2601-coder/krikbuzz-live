export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export type ExtraType = 'none' | 'wide' | 'noball';

export type WicketType = 'bowled' | 'caught' | 'lbw' | 'runout' | 'stumped' | null;

export interface BatterStats {
  playerId: string;
  name: string;
  teamId: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  dismissalText?: string;
}

export interface BowlerStats {
  playerId: string;
  name: string;
  teamId: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  wides: number;
  noBalls: number;
  economy: number;
}

export interface TeamInfo {
  id: string;
  name: string;
  shortName: string;
  primaryColor: string;
  accentColor: string;
}

export interface DeliveryPayload {
  id: string;
  matchId: string;
  matchCycleId: string;
  seq: number;
  innings: 1 | 2;
  over: number; // 0-indexed over number completed or in progress (matches display prefix, e.g. over 0 = 0.1..0.6)
  overNumber: number; // 1-indexed over number for humans & predictions (over 1, 2, 3...)
  ballInOver: number; // 1..6 for legal ball count within over after this ball (0 if illegal first ball)
  oversDisplay: string; // e.g. "1.3"
  legalBall: boolean;
  extraType: ExtraType;
  extraRuns: number;
  runsBat: number;
  totalRuns: number;
  isBoundaryFour: boolean;
  isBoundarySix: boolean;
  isWicket: boolean;
  wicketType: WicketType;
  dismissedPlayer?: string;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  inningsRuns: number;
  inningsWickets: number;
  inningsLegalBalls: number;
  runRate: number;
  requiredRunRate: number | null;
  target: number | null;
  commentary: string | null;
  commentarySource: 'gemini' | 'fallback' | 'pending';
  eventLabel: string; // e.g. "W", "6", "4", "1", "•", "1wd", "1nb"
  matchStatus: 'live' | 'innings_break' | 'completed';
  resultText: string | null;
  timestamp: string;
  serverTimestamp: number;
}

export interface InningsSnapshot {
  inningsNumber: 1 | 2;
  battingTeam: TeamInfo;
  bowlingTeam: TeamInfo;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: {
    wides: number;
    noBalls: number;
    total: number;
  };
  strikerId: string;
  nonStrikerId: string;
  currentBowlerId: string;
  currentOverNumber: number; // 1-indexed over currently underway or next to start
  currentOverStarted: boolean; // true once first delivery (including illegal) of currentOverNumber is bowled
  isCompleted: boolean;
  batters: BatterStats[];
  bowlers: BowlerStats[];
}

export interface MatchSummary {
  matchId: string;
  title: string;
  format: string;
  venue: string;
  oversPerInnings: number;
  matchCycleId: string;
  cycleNumber: number;
  status: 'live' | 'innings_break' | 'completed';
  lastSeq: number;
  currentInnings: 1 | 2;
  target: number | null;
  requiredRuns: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  resultText: string | null;
  teams: [TeamInfo, TeamInfo];
  innings: [InningsSnapshot, InningsSnapshot | null];
  recentBalls: DeliveryPayload[];
  updatedAt: string;
}

export interface PredictionRecord {
  id: string;
  matchId: string;
  matchCycleId: string;
  userId: string;
  userName: string;
  innings: 1 | 2;
  over: number; // 1-indexed
  bucket: PredictionBucket;
  status: 'pending' | 'resolved';
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  pointsAwarded: number | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  userName: string;
  totalPoints: number;
  predictionsCount: number;
  resolvedCount: number;
  exactHits: number;
  adjacentHits: number;
}

export interface ChatMessagePayload {
  id: string;
  matchId: string;
  matchCycleId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
}

export type ServerWsMessage =
  | ({ type: 'ball' } & DeliveryPayload)
  | { type: 'commentary'; matchId: string; seq: number; commentary: string; source: 'gemini' | 'fallback' }
  | { type: 'snapshot'; match: MatchSummary; replayedCount: number; lastSeq: number }
  | { type: 'replay_complete'; matchId: string; replayedCount: number; lastSeq: number }
  | { type: 'chat'; message: ChatMessagePayload }
  | { type: 'leaderboard'; matchId: string; leaderboard: LeaderboardEntry[] }
  | { type: 'match_state'; match: MatchSummary }
  | { type: 'pong'; ts: number }
  | { type: 'error'; message: string };

/* ============================================================================
 * External Real Cricket Match Architecture (Additive — does not alter demo API)
 * ========================================================================== */

export type MatchSource = 'demo' | 'external';
export type ExternalMatchCategory = 'live' | 'upcoming' | 'completed';
export type ExternalMatchStatus =
  | 'Scheduled'
  | 'Live'
  | 'Stumps'
  | 'Lunch'
  | 'Tea'
  | 'Innings Break'
  | 'Rain Delay'
  | 'Interrupted'
  | 'Completed'
  | 'Cancelled'
  | 'Abandoned'
  | 'Delayed'
  | 'Data Unavailable';

export interface ExternalTeamMeta {
  name: string;
  shortName: string;
}

export interface ExternalInningsScore {
  inning: string;
  runs: number;
  wickets: number;
  overs: number;
}

export interface ExternalMatchSummary {
  id: string;
  source: 'external';
  externalId: string;
  name: string;
  tournament: string | null;
  matchType: string;
  category: ExternalMatchCategory;
  status: ExternalMatchStatus;
  statusText: string;
  venue: string | null;
  dateTimeGMT: string | null;
  teams: [ExternalTeamMeta, ExternalTeamMeta] | ExternalTeamMeta[];
  score: ExternalInningsScore[];
  target: number | null;
  resultText: string | null;
  matchStarted: boolean;
  matchEnded: boolean;
  bbbSupported: boolean;
  lastUpdatedAt: string;
  isStale: boolean;
  disclaimer: string;
}

export interface ExternalBattingRow {
  name: string;
  dismissal: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number | null;
}

export interface ExternalBowlingRow {
  name: string;
  overs: string;
  maidens: number | null;
  runs: number;
  wickets: number;
  economy: number | null;
}

export interface ExternalScorecardInnings {
  label: string;
  batting: ExternalBattingRow[];
  bowling: ExternalBowlingRow[];
  extrasText: string | null;
  totalText: string | null;
  fallOfWickets: string[];
  yetToBat: string[];
}

export interface ExternalScorecard {
  matchId: string;
  externalId: string;
  source: 'external';
  innings: ExternalScorecardInnings[];
  lastUpdatedAt: string;
  isStale: boolean;
  dataUnavailableReason: string | null;
}

export interface ExternalQuotaInfo {
  dailyBudget: number;
  callsUsed: number;
  callsRemaining: number;
  cacheTtlMs: number;
  utcDate: string;
  providerHitsToday?: number | null;
  providerHitsLimit?: number | null;
  persistent?: boolean;
}

export interface ExternalMatchesResponse {
  configured: boolean;
  provider: string;
  status: 'ok' | 'unconfigured' | 'quota_exhausted' | 'unavailable' | 'stale';
  message: string | null;
  matches: ExternalMatchSummary[];
  cachedAt: string | null;
  stale: boolean;
  quota: ExternalQuotaInfo;
}

/* ============================================================================
 * Previous Demo Match History (Additive read-only — distinct from real matches)
 * ========================================================================== */

export interface DemoHistoryInningsSummary {
  inningsNumber: 1 | 2;
  battingTeamName: string;
  battingTeamShortName: string;
  runs: number;
  wickets: number;
  overs: string;
  legalBalls: number;
  extrasTotal: number;
  wides: number;
  noBalls: number;
}

export interface DemoMatchHistorySummary {
  matchId: string;
  matchCycleId: string;
  cycleNumber: number;
  teams: [TeamInfo, TeamInfo];
  target: number | null;
  resultText: string | null;
  winnerName: string | null;
  endedAt: string | null;
  innings: DemoHistoryInningsSummary[];
}

export interface DemoHistoryBatterRow {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  dismissalText: string | null;
}

export interface DemoHistoryBowlerRow {
  name: string;
  overs: string;
  runsConceded: number;
  wickets: number;
  wides: number;
  noBalls: number;
  economy: number;
}

export interface DemoHistoryInningsDetail extends DemoHistoryInningsSummary {
  batters: DemoHistoryBatterRow[];
  bowlers: DemoHistoryBowlerRow[];
}

export interface DemoMatchHistoryDetail extends DemoMatchHistorySummary {
  inningsDetails: DemoHistoryInningsDetail[];
  commentary: DeliveryPayload[];
  truncated: boolean;
}
