/**
 * DST-aware quota window helpers for Google Gemini API daily (RPD) limits.
 *
 * Google's official Gemini API rate-limit documentation states that
 * requests-per-day quotas reset at midnight Pacific Time (`America/Los_Angeles`),
 * NOT midnight UTC:
 * https://ai.google.dev/gemini-api/docs/rate-limits
 *
 * All calculations rely on IANA timezone rules via Intl.DateTimeFormat with
 * zero hardcoded UTC offsets so PST (UTC-8), PDT (UTC-7), spring-forward
 * (23h day), and fall-back (25h day) transitions are handled automatically.
 *
 * Note: CricketData.org (`ExternalApiQuota`) stays strictly on UTC in
 * `cricketDataCache.service.ts` and must NOT use this helper.
 */
export const GEMINI_QUOTA_TIMEZONE = 'America/Los_Angeles';

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const pacificFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: GEMINI_QUOTA_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23'
});

function getPacificParts(date: Date): ZonedParts {
  const parts = pacificFormatter.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes): number => {
    const val = parts.find((p) => p.type === type)?.value;
    return val ? Number.parseInt(val, 10) : 0;
  };
  const rawHour = pick('hour');
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: pick('minute'),
    second: pick('second')
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Returns `YYYY-MM-DD` for the given instant in `America/Los_Angeles`.
 */
export function getPacificDateKey(now: Date = new Date()): string {
  const p = getPacificParts(now);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/**
 * Converts a Pacific wall-clock date/time into the exact UTC Date instant,
 * iterating to converge accurately across PST/PDT DST transitions.
 */
export function pacificWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): Date {
  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let guessMs = targetUtcMs;

  for (let i = 0; i < 4; i++) {
    const p = getPacificParts(new Date(guessMs));
    const observedAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diffMs = targetUtcMs - observedAsUtcMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }

  return new Date(guessMs);
}

/**
 * Computes the UTC instant of the next midnight in `America/Los_Angeles`
 * (plus a small safety buffer, default 15s, to avoid boundary races).
 */
export function getNextPacificMidnight(now: Date = new Date(), bufferSeconds = 15): Date {
  const p = getPacificParts(now);
  const nextCalendarDay = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return pacificWallTimeToUtc(
    nextCalendarDay.getUTCFullYear(),
    nextCalendarDay.getUTCMonth() + 1,
    nextCalendarDay.getUTCDate(),
    0,
    0,
    bufferSeconds
  );
}

export interface GeminiQuotaDocMeta {
  quotaDate: string;
  quotaTimezone: typeof GEMINI_QUOTA_TIMEZONE;
  docId: string;
  legacyUtcDate: string;
  legacyCandidateIds: string[];
}

/**
 * Returns the persistent MongoDB quota document identifier for the current
 * Pacific Time window along with legacy UTC document IDs used solely for
 * safe, non-destructive migration when transitioning from UTC keys.
 */
export function getGeminiQuotaDocMeta(now: Date = new Date()): GeminiQuotaDocMeta {
  const quotaDate = getPacificDateKey(now);
  const legacyUtcDate = now.toISOString().slice(0, 10);
  const legacyIds = [`commentary:${quotaDate}`];
  if (legacyUtcDate !== quotaDate) {
    legacyIds.push(`commentary:${legacyUtcDate}`);
  }
  return {
    quotaDate,
    quotaTimezone: GEMINI_QUOTA_TIMEZONE,
    docId: `gemini:pt:${quotaDate}`,
    legacyUtcDate,
    legacyCandidateIds: legacyIds
  };
}
