/** The zone a provider prints its reset times in, keyed by provider ID. */
const ZONES: Record<string, string> = {
  "zai-coding-plan": "+08:00",
};

/** Slack for clock skew: a reset up to this far past still counts, and every wait for a reset time includes it. */
const BUFFER = 15_000;

/** The longest wait the plugin takes on. A limit further away stays with OpenCode. */
const MAX = 86_400_000;

/** The longest wait taken on a time in an assumed zone. */
const ASSUMED_MAX = 6 * 3_600_000;

const TOO_MANY_REQUESTS = 429;

/** OpenCode's error types for limits that lift with time. */
export const LIMIT_TYPES: ReadonlySet<string> = new Set([
  "provider.rate-limit",
  "provider.quota",
  "provider.chatgpt-limit",
  "provider.chatgpt-workspace-limit",
  "provider.go-limit",
  "provider.free-limit",
  "provider.budget-limit",
  "provider.model-budget-limit",
]);

/** OpenCode counts the first request as attempt 1. The first retry arrives as attempt 2. */
const FIRST_RETRY = 2;

/** The first gap of the backoff for a 429 that states no time. It doubles each retry. */
const BACKOFF = 2_000;

/** The largest single backoff wait, 15 minutes, for a 429 with no reset time. */
const BACKOFF_MAX = 900_000;

const UNITS: Record<string, number> = {
  day: 86_400_000,
  h: 3_600_000,
  hour: 3_600_000,
  m: 60_000,
  minute: 60_000,
  ms: 1,
  s: 1_000,
  second: 1_000,
  week: 604_800_000,
};

/** A unit from the table with an optional `s`. Longest first keeps `ms` from reading as `m`. */
const UNIT = `(${Object.keys(UNITS)
  .sort((a, b) => b.length - a.length)
  .join("|")})s?`;

/** An optional zone after a time. The look-ahead keeps `GMT+0800` from matching as Greenwich Mean Time (GMT). */
const ZONE = `(?:\\s*(UTC|GMT|[+-]\\d{2}:?\\d{2})(?![+-]))?`;

/** Full date-time stamp with optional zone, such as `2026-12-02 21:08:20 +08:00`. */
const STAMP = new RegExp(`(\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2})${ZONE}`);

/**
 * A clock time after a cue, as in `Try again after 08:42` or `resets at 3:30 PM`.
 * The cue keeps numbers other than times from matching as one.
 */
const CLOCK = new RegExp(
  `\\b(?:try again|retry|resets?)\\D{0,20}?\\b(?:at|after)\\s+(\\d{1,2}:\\d{2}(?::\\d{2})?)(\\s*[ap]\\.?m\\.?)?${ZONE}`,
  "i",
);

/**
 * Marks a message that states a date. A clock time in it can't then mean today's.
 * `may`, a common word, counts next to a day number alone.
 */
const DATED = new RegExp(
  "\\b\\d{4}[-/]\\d|\\d[-/]\\d{4}\\b|\\b(?:jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)" +
    "|\\bmay\\b\\S*\\s*\\d|\\d\\S*\\s+(?:of\\s+)?may\\b" +
    "|\\b(?:tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)",
  "i",
);

/** Grace window before a past clock time rolls over to tomorrow. It covers minute rounding and clock skew. */
const PAST = 5 * 60_000;

/** A number and its unit, parted by an optional space. */
const PIECE = `(\\d+(?:\\.\\d+)?)\\s*${UNIT}`;

const SEGMENT = new RegExp(PIECE, "g");

/** Relative duration after a cue, such as `try again in 20 minutes`. */
const RELATIVE = new RegExp(
  `\\b(?:try again|retry|resets?)\\D{0,20}?\\b(?:in|after)\\s+((?:${PIECE})+)\\b`,
  "i",
);

/** The window a limit states, such as the `5 hour` in `Usage limit reached for 5 hour`. */
const WINDOW = new RegExp(`limit\\D*?(\\d+)\\s*${UNIT}\\b`, "i");

/** The zone as a suffix Date.parse can read: `Z`, or `+08:00` rather than `+0800`. */
function suffix(zone: string): string {
  if (zone === "UTC" || zone === "GMT") return "Z";
  return zone.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
}

/** The instant a clock time, HH:MM[:SS] in 12-hour or 24-hour form, comes next in a zone with a fixed offset. */
function nextClock(
  clock: string,
  half: string | undefined,
  zone: string,
  now: number,
): number {
  const [hour, minute, second = "00"] = clock.split(":");
  // On a 12-hour clock, 12 stands for hour 0 at midnight and for hour 12 at noon.
  const h = half
    ? (Number(hour) % 12) + (/p/i.test(half) ? 12 : 0)
    : Number(hour);
  const utc = suffix(zone);
  // Today's date in the zone, found by shifting `now` by its fixed offset.
  const today = new Date(now - Date.parse(`1970-01-01T00:00:00${utc}`))
    .toISOString()
    .slice(0, 10);
  let at = Date.parse(
    `${today}T${String(h).padStart(2, "0")}:${minute}:${second}${utc}`,
  );
  if (at < now - PAST) at += UNITS.day;
  return Math.max(at, now);
}

function total(duration: string): number {
  let ms = 0;
  // RELATIVE ignores case. The unit table doesn't.
  for (const [, n, unit] of duration.toLowerCase().matchAll(SEGMENT))
    ms += Number(n) * UNITS[unit];
  return Math.round(ms);
}

const withinDay = (wait: number): number | undefined =>
  wait > MAX ? undefined : wait;

interface LimitError {
  retryAfterMs?: number;
  response?: { body?: string };
  status?: number;
  type: string;
}

/**
 * How long to wait for the limit to lift, in ms. The wait comes from a stated time under a day away,
 * or from the backoff for a 429 that states none. Undefined leaves the retry to OpenCode.
 */
export function msUntilReset(
  message: string,
  providerID: string,
  now: number,
  error: LimitError,
  attempt = FIRST_RETRY,
): number | undefined {
  if (!LIMIT_TYPES.has(error.type)) return undefined;
  // OpenCode calls the hook for ten retries, which caps the backoff for a 429 that states no time at
  // about 32 minutes of waiting in all.
  const backoff =
    error.status === TOO_MANY_REQUESTS && error.retryAfterMs === undefined
      ? Math.min(BACKOFF * 2 ** (attempt - FIRST_RETRY), BACKOFF_MAX)
      : undefined;
  const relative = RELATIVE.exec(message);
  if (relative) return withinDay(total(relative[1]));
  // A ChatGPT plan limit states the wait in the response body alone, as `resets_in_seconds`.
  const body = /"resets_in_seconds"\s*:\s*(\d+)/.exec(
    error.response?.body ?? "",
  );
  if (body) return withinDay(Number(body[1]) * 1000);
  // Anthropic and OpenCode Go state the reset in Retry-After alone, which OpenCode parses onto the error.
  const header =
    error.retryAfterMs === undefined
      ? undefined
      : withinDay(error.retryAfterMs);

  const [, stamp, zone] = STAMP.exec(message) ?? [];
  // A clock time applies when the message lacks a date for it.
  const [, clock, half, clockZone] =
    stamp || DATED.test(message) ? [] : (CLOCK.exec(message) ?? []);
  if (!stamp && !clock) return header ?? backoff;

  const window = WINDOW.exec(message);
  const max = window ? Number(window[1]) * UNITS[window[2]] : undefined;
  // The zone counts as known when the message states it, the zone table lists the provider, or a window can confirm it.
  const stated = stamp ? zone : clockZone?.toUpperCase();
  const known = Boolean(stated || ZONES[providerID] || max);
  // With none of those, the plugin reads the time as Coordinated Universal Time (UTC), unless Retry-After
  // already says when.
  const assumed = !known && error.retryAfterMs === undefined;
  if (assumed)
    console.warn(
      `limit-retry: no zone for ${providerID}, so a time within ${ASSUMED_MAX / UNITS.hour} hours is read as UTC.` +
        " Add it to ZONES if its time is not UTC.",
    );
  let zones: string[];
  if (stated) zones = [stated];
  else if (ZONES[providerID]) zones = [ZONES[providerID]];
  else if (max) zones = ["", "Z"];
  else zones = assumed ? ["Z"] : [];
  for (const z of zones) {
    const reset = stamp
      ? Date.parse(stamp.replace(" ", "T") + suffix(z))
      : nextClock(clock, half, z, now);
    const delay = reset - now;
    // A reset up to BUFFER in the past means clock skew rather than a stale message.
    if (
      delay > -BUFFER &&
      delay <= (known ? MAX : ASSUMED_MAX) &&
      (!max || delay <= max)
    )
      return Math.max(delay, 0) + BUFFER;
  }
  // A clock time in an assumed zone that doesn't fit gets dropped.
  if (!stamp && !known) return header ?? backoff;
  // The backoff never replaces a time the provider stated.
  return header;
}

/** Step in when OpenCode would give up, or when it would retry before the limit lifts. */
export function takesOver(
  wait: number | undefined,
  decision: { retry: false } | { retry: true; delay: number },
): wait is number {
  return (
    wait !== undefined && (decision.retry === false || wait > decision.delay)
  );
}

export const SUBAGENT_LIMIT_BEHAVIORS = ["wait", "fail"] as const;

/** The behavior of a subagent at a limit: wait for it to lift, or fail at once. */
export type SubagentLimitBehavior = (typeof SUBAGENT_LIMIT_BEHAVIORS)[number];

export const isSubagentLimitBehavior = (
  value: unknown,
): value is SubagentLimitBehavior =>
  (SUBAGENT_LIMIT_BEHAVIORS as readonly unknown[]).includes(value);

/** The value saved in the app, else the `opencode.json` option, else the default. */
export function pickSubagentLimitBehavior(
  saved: unknown,
  option: unknown,
): SubagentLimitBehavior {
  for (const value of [saved, option])
    if (isSubagentLimitBehavior(value)) return value;
  return "wait";
}
