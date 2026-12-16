import assert from "node:assert/strict";
import { test, vi } from "vitest";
import {
  LIMIT_TYPES,
  msUntilReset as msUntilResetOf,
  pickSubagentLimitBehavior,
  takesOver,
} from "./reset";

// An error here counts as a rate limit unless the test says otherwise.
type Error = Parameters<typeof msUntilResetOf>[3];
const msUntilReset = (
  message: string,
  providerID: string,
  now: number,
  error: Partial<Error> = {},
  attempt?: number,
) =>
  msUntilResetOf(
    message,
    providerID,
    now,
    { type: "provider.rate-limit", ...error },
    attempt,
  );

// Parsing could use the machine's zone. To prevent that, the tests pin it to Coordinated Universal Time (UTC).
process.env.TZ = "UTC";

/** Mocks the assumed-zone warning. One test asserts the calls it recorded. */
const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

/** A z.ai usage limit with a 5 hour window, plus a reset time in z.ai's zone of UTC+8. */
const ZAI =
  "Usage limit reached for 5 hour. Your limit will reset at 2026-12-02 21:08:20";

/** The fixed `now` at which every test reads a message. */
const AT = Date.parse("2026-12-02T08:58:09Z");

/** The wait from AT to the reset stated in the z.ai message: 4h10m11s, plus the buffer. */
const RESET = 4 * 3_600_000 + 10 * 60_000 + 11_000 + 15_000;

test("z.ai: the documented zone, checked against the window", () => {
  assert.equal(msUntilReset(ZAI, "zai-coding-plan", AT), RESET);
});

test("the message may state the zone, in either offset form", () => {
  assert.equal(
    msUntilReset("Limit resets at: 2026-12-02 21:08:20 +0800", "other", AT),
    RESET,
  );
  assert.equal(
    msUntilReset("Limit resets at: 2026-12-02 21:08:20 +08:00", "other", AT),
    RESET,
  );
  assert.equal(
    msUntilReset(
      "Too Many Requests. Resets at 2026-12-02 13:08:20 UTC",
      "other",
      AT,
    ),
    RESET,
  );
});

test("a zone the window cannot prove is not guessed", () => {
  // As UTC the reset lies 12h10m away, beyond the 5 hour window.
  assert.equal(msUntilReset(ZAI, "other", AT), undefined);
  assert.equal(
    msUntilReset("Your limit will reset at 2026-12-02 21:08:20", "other", AT),
    undefined,
  );
});

test("a window does prove a zone, in any unit", () => {
  const far = 12 * 3_600_000 + 10 * 60_000 + 11_000 + 15_000;
  assert.equal(msUntilReset(ZAI.replace("5 hour", "1 day"), "other", AT), far);
  assert.equal(msUntilReset(ZAI.replace("5 hour", "1 week"), "other", AT), far);
});

test("just before the reset waits the buffer; a reset long past is not ours", () => {
  assert.equal(
    msUntilReset(ZAI, "zai-coding-plan", Date.parse("2026-12-02T13:08:10Z")),
    25_000,
  );
  assert.equal(
    msUntilReset(ZAI, "zai-coding-plan", Date.parse("2026-12-02T13:09:00Z")),
    undefined,
  );
});

test("a relative expiry needs no zone", () => {
  assert.equal(
    msUntilReset(
      "Rate limit reached. Please try again in 20 minutes",
      "other",
      AT,
    ),
    20 * 60_000,
  );
  // The cue and the units match without regard to case.
  assert.equal(
    msUntilReset(
      "Rate limit reached. Please try again in 20 Minutes",
      "other",
      AT,
    ),
    20 * 60_000,
  );
});

test("a duration or a timestamp that is not a wait is not one", () => {
  assert.equal(
    msUntilReset("Request timed out after 600 seconds", "other", AT),
    undefined,
  );
  assert.equal(
    msUntilReset("Timeout waiting for response after 30 seconds", "other", AT),
    undefined,
  );
  assert.equal(
    msUntilReset(
      "Limit: 1000 requests in 24 hours. Rate limit exceeded, try again later",
      "other",
      AT,
    ),
    undefined,
  );
});

test("anything else is left to OpenCode", () => {
  assert.equal(msUntilReset("Connection error", "other", AT), undefined);
  assert.equal(
    msUntilReset("You have exceeded your quota", "other", AT),
    undefined,
  );
});

test("GMT+0800 is not read as GMT", () => {
  assert.equal(
    msUntilReset(
      "Limit resets at: 2026-12-02 21:08:20 GMT+0800",
      "zai-coding-plan",
      AT,
    ),
    RESET,
  );
});

/** An OpenAI rate limit. OpenAI prints the wait as Go does, as a compact duration. */
const OPENAI =
  "Rate limit reached for gpt-5-nano in organization org-X on tokens per min (TPM): " +
  "Limit 2000000, Used 1833491, Requested 271242. Please try again in 3.141s. " +
  "Visit https://platform.openai.com/account/rate-limits to learn more.";

const DAY = 86_400_000;

test("OpenAI: a compact, compound or fractional duration", () => {
  const wait = (duration: string) =>
    msUntilReset(OPENAI.replace("3.141s", duration), "openai", AT);
  assert.equal(wait("3.141s"), 3_141);
  assert.equal(wait("564ms"), 564);
  assert.equal(wait("1m0s"), 60_000);
  assert.equal(wait("1m26.4s"), 86_400);
  assert.equal(wait("5h51m12.96s"), 21_072_960);
  // A number without a unit doesn't make a duration.
  assert.equal(wait("2 something"), undefined);
});

// Each of these messages leaves the lift time unstated. OpenCode puts the Retry-After value on the error.
const FREE =
  "Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.";
const GO =
  "OpenCode Go 5 hour usage limit reached. Switch to a free model, " +
  "or turn on Extra Usage on the Go page in OpenCode Console to keep going.";
const ANTHROPIC =
  "This request would exceed your account's rate limit. Please try again later.";

test("Anthropic and OpenCode Go: the wait is the Retry-After on the error", () => {
  assert.equal(
    msUntilReset(ANTHROPIC, "anthropic", AT, { retryAfterMs: 344_000 }),
    344_000,
  );
  assert.equal(
    msUntilReset(FREE, "opencode-go", AT, { retryAfterMs: 63_717_000 }),
    63_717_000,
  );
  assert.equal(
    msUntilReset(GO, "opencode-go", AT, { retryAfterMs: 120_000 }),
    120_000,
  );
  // Without the header the plugin has nothing to go on.
  assert.equal(msUntilReset(GO, "opencode-go", AT), undefined);
  // A time in the message itself takes precedence over the header.
  assert.equal(
    msUntilReset(ZAI, "zai-coding-plan", AT, { retryAfterMs: 60_000 }),
    RESET,
  );
  // Unless the time omits its zone.
  assert.equal(
    msUntilReset(ZAI, "other", AT, { retryAfterMs: 60_000 }),
    60_000,
  );
});

test("only the type decides what is a limit", () => {
  // A 429 counts whatever its message says.
  assert.equal(msUntilReset("Rate exceeded", "other", AT, LIMITED), 2_000);
  // An error of another type stays with OpenCode, whatever its message says.
  const auth = { type: "provider.auth" };
  assert.equal(
    msUntilReset(ANTHROPIC, "anthropic", AT, { ...auth, retryAfterMs: 5_000 }),
    undefined,
  );
  assert.equal(
    msUntilReset(
      "Request at 2026-12-02 08:58:30 UTC rejected: invalid API key",
      "other",
      AT,
      auth,
    ),
    undefined,
  );
});

test("every type OpenCode gives a limit is read", () => {
  assert.equal(LIMIT_TYPES.size, 8);
  for (const type of LIMIT_TYPES) {
    assert.equal(
      msUntilReset(GO, "opencode-go", AT, { retryAfterMs: 120_000, type }),
      120_000,
    );
  }
});

const CHATGPT = "The usage limit has been reached";
const plan = (seconds: number) => ({
  response: {
    body: `{"error":{"type":"usage_limit_reached","resets_in_seconds":${seconds}}}`,
  },
});

test("ChatGPT plan: resets_in_seconds from the body", () => {
  assert.equal(
    msUntilReset(CHATGPT, "openai-chatgpt", AT, plan(1234)),
    1_234_000,
  );
  assert.equal(msUntilReset(CHATGPT, "openai-chatgpt", AT), undefined);
  // The body takes precedence over a time the message states.
  assert.equal(msUntilReset(ZAI, "zai-coding-plan", AT, plan(1234)), 1_234_000);
});

test("a limit that lifts within a day is waited for; a longer one is not", () => {
  // A daily limit, as Azure states it.
  assert.equal(
    msUntilReset(
      "Rate limit is exceeded. Try again in 86400 seconds",
      "other",
      AT,
    ),
    DAY,
  );
  for (const duration of ["25h", "2 days", "1 week"]) {
    assert.equal(
      msUntilReset(
        `Rate limit reached. Please try again in ${duration}`,
        "other",
        AT,
      ),
      undefined,
    );
  }
  assert.equal(msUntilReset(GO, "opencode-go", AT, { retryAfterMs: DAY }), DAY);
  assert.equal(
    msUntilReset(GO, "opencode-go", AT, { retryAfterMs: DAY + 1 }),
    undefined,
  );
  assert.equal(
    msUntilReset(CHATGPT, "openai-chatgpt", AT, plan(86_401)),
    undefined,
  );
  // Read two days before the reset, further than the plugin waits.
  assert.equal(
    msUntilReset(
      "Usage limit reached for 1 week. Your limit will reset at 2026-12-02 21:08:20",
      "zai-coding-plan",
      AT - 2 * DAY,
    ),
    undefined,
  );
  // A day away to the second still gets its wait, plus the buffer. A second more doesn't.
  const daily = (reset: string) =>
    msUntilReset(
      `Usage limit reached for 1 day. Your limit will reset at ${reset}`,
      "zai-coding-plan",
      Date.parse("2026-12-02T13:08:20Z"),
    );
  assert.equal(daily("2026-12-03 21:08:20"), DAY + 15_000);
  assert.equal(daily("2026-12-03 21:08:21"), undefined);
});

test("a limit that says when it lifts in a form the plugin does not read is left to OpenCode", () => {
  // z.ai's short-term limit and Ollama's plan limit: neither states a time, and neither comes with a 429.
  assert.equal(
    msUntilReset("Rate limit reached for requests", "zai-coding-plan", AT),
    undefined,
  );
  assert.equal(
    msUntilReset(
      "you (ae2055838) have reached your session usage limit, upgrade for higher limits: https://ollama.com/upgrade",
      "ollama-cloud",
      AT,
    ),
    undefined,
  );
  // Anthropic's monthly spend cap states a date rather than a time of day.
  assert.equal(
    msUntilReset(
      "You have reached your API usage limits: your organization has crossed its " +
        "monthly API usage threshold, set based on your organization's API tier. " +
        "You will regain access on 2026-09-01 at 00:00 UTC.",
      "anthropic",
      Date.parse("2026-08-15T00:00:00Z"),
    ),
    undefined,
  );
});

/** OpenCode counts the first request as attempt 1. The first retry arrives as attempt 2. */
const FIRST_RETRY = 2;

/** The retries OpenCode allows before it gives up on a failure. */
const RETRIES = 10;

const LAST_RETRY = FIRST_RETRY + RETRIES - 1;

const QUARTER_HOUR = 15 * 60_000;

/** A bare 429, which the plugin backs off on when the error says nothing else. */
const LIMITED = { status: 429 };

test("a 429 that says not when it lifts doubles the wait each retry", () => {
  // z.ai's short-term limit says nothing about time.
  const wait = (attempt: number) =>
    msUntilReset(
      "Rate limit reached for requests",
      "zai-coding-plan",
      AT,
      LIMITED,
      attempt,
    );
  // OpenCode's own backoff covers the first three gaps. It caps the next at 10 seconds, where the plugin
  // keeps doubling.
  assert.deepEqual(
    Array.from({ length: RETRIES }, (_, retry) => wait(FIRST_RETRY + retry)),
    [
      2_000,
      4_000,
      8_000,
      16_000,
      32_000,
      64_000,
      128_000,
      256_000,
      512_000,
      QUARTER_HOUR,
    ],
  );
  // Past OpenCode's last retry, the wait never exceeds a quarter of an hour.
  assert.equal(wait(LAST_RETRY + 1), QUARTER_HOUR);
  // A time the provider gives still takes precedence over the backoff. Two days away still exceeds the limit of a day.
  assert.equal(
    msUntilReset(
      "Rate limit reached. Please try again in 20 minutes",
      "other",
      AT,
      LIMITED,
      LAST_RETRY,
    ),
    20 * 60_000,
  );
  assert.equal(
    msUntilReset(
      "Rate limit reached. Please try again in 2 days",
      "other",
      AT,
      LIMITED,
      LAST_RETRY,
    ),
    undefined,
  );
  assert.equal(
    msUntilReset(
      "Rate limit reached for requests",
      "other",
      AT,
      {
        ...LIMITED,
        retryAfterMs: 5 * 60_000,
      },
      LAST_RETRY,
    ),
    5 * 60_000,
  );
  // For a stated reset time two days away, the plugin neither waits nor backs off.
  assert.equal(
    msUntilReset(
      "Usage limit reached for 1 week. Your limit will reset at 2026-12-02 21:08:20",
      "zai-coding-plan",
      AT - 2 * DAY,
      LIMITED,
      LAST_RETRY,
    ),
    undefined,
  );
  // Without the 429, the same message goes back to OpenCode.
  assert.equal(
    msUntilReset("Rate limit reached for requests", "zai-coding-plan", AT),
    undefined,
  );
});

/** The plugin's slack for clock skew, added to every wait for a reset time. */
const BUFFER = 15_000;

/** The wait from AT to 13:08 UTC: 4h09m51s, plus the buffer. */
const AT_13_08 = 4 * 3_600_000 + 9 * 60_000 + 51_000 + BUFFER;

/** The wait from AT to tomorrow's 08:42 UTC, since today's 08:42 lies 16m09s in the past. */
const TOMORROW_08_42 = DAY - (16 * 60_000 + 9_000) + BUFFER;

test("a clock time without a date means today's, or tomorrow's once past", () => {
  assert.equal(msUntilReset("Resets at 13:08 UTC", "other", AT), AT_13_08);
  assert.equal(
    msUntilReset("Try again after 08:42 UTC", "other", AT),
    TOMORROW_08_42,
  );
  // Nine seconds past counts as clock skew, which leaves the buffer as the whole wait.
  assert.equal(msUntilReset("Try again after 08:58 UTC", "other", AT), BUFFER);
});

test("an undated clock time takes its zone from the table, or a window, like a dated one", () => {
  const message = "Your limit will reset at 21:08:20";
  assert.equal(msUntilReset(message, "zai-coding-plan", AT), RESET);
  // 21:08 UTC lies 12h10m11s away, beyond a 5 hour window but within a day's.
  assert.equal(
    msUntilReset(`Usage limit reached for 5 hour. ${message}`, "other", AT),
    undefined,
  );
  assert.equal(
    msUntilReset(`Usage limit reached for 1 day. ${message}`, "other", AT),
    12 * 3_600_000 + 10 * 60_000 + 11_000 + BUFFER,
  );
  // With neither a table entry nor a window, 12 hours away lies too far to assume.
  assert.equal(msUntilReset(message, "other", AT), undefined);
});

test("a clock time with no zone is left alone beyond 6 hours: a 429 still backs off", () => {
  // 08:42 lies 16 minutes past, which puts the time at tomorrow's in UTC, 23 hours away.
  const message = "You have reached your limit. Try again after 08:42.";
  assert.equal(msUntilReset(message, "other", AT), undefined);
  assert.equal(msUntilReset(message, "other", AT, LIMITED), 2_000);
});

/** The longest wait taken on a time in an assumed zone. */
const SIX_HOURS = 6 * 3_600_000;

/** The wait from AT to 2026-12-03 05:08:20 in z.ai's UTC+8, 12h10m11s away. */
const FAR = 12 * 3_600_000 + 10 * 60_000 + 11_000 + BUFFER;

test("with no zone to go on, a time up to 6 hours away is read as UTC, and no further", () => {
  assert.equal(
    msUntilReset("Your limit will reset at 2026-12-02 13:08:20", "other", AT),
    RESET,
  );
  assert.equal(msUntilReset("Try again after 13:08", "other", AT), AT_13_08);
  // A time 6 hours away to the second still gets its wait. A second more doesn't.
  assert.equal(
    msUntilReset("Your limit will reset at 2026-12-02 14:58:09", "other", AT),
    SIX_HOURS + BUFFER,
  );
  assert.equal(
    msUntilReset("Your limit will reset at 2026-12-02 14:58:10", "other", AT),
    undefined,
  );
  // The table's zone still applies past those 6 hours.
  assert.equal(
    msUntilReset(
      "Your limit will reset at 2026-12-03 05:08:20",
      "zai-coding-plan",
      AT,
    ),
    FAR,
  );
  // A Retry-After takes precedence over a time read in an assumed zone.
  assert.equal(
    msUntilReset("Try again after 09:48", "other", AT, {
      retryAfterMs: 15_011_000,
    }),
    15_011_000,
  );
  // A Retry-After over a day goes back to OpenCode.
  assert.equal(
    msUntilReset("Try again after 09:48", "other", AT, {
      ...LIMITED,
      retryAfterMs: DAY + 1,
    }),
    undefined,
  );
});

test("an assumed zone is logged on each attempt; a known or proven one is not", () => {
  warned.mockClear();
  // The plugin reads two of the three as UTC. It still logs the one too far to assume.
  for (const [message, wait] of [
    ["Your limit will reset at 2026-12-02 13:08:20", RESET],
    ["Try again after 13:08", AT_13_08],
    ["Your limit will reset at 2026-12-02 21:08:20", undefined],
  ] as const) {
    assert.equal(msUntilReset(message, "other", AT), wait, message);
  }
  const line =
    "limit-retry: no zone for other, so a time within 6 hours is read as UTC. " +
    "Add it to ZONES if its time is not UTC.";
  assert.deepEqual(
    warned.mock.calls,
    Array.from({ length: 3 }, () => [line]),
  );
  // No warning for a stated zone, a table entry, a window, a Retry-After, or no time at all.
  for (const [message, providerID, error] of [
    ["Too Many Requests. Resets at 2026-12-02 13:08:20 UTC", "other", {}],
    [ZAI, "zai-coding-plan", {}],
    ["Your limit will reset at 21:08:20", "zai-coding-plan", {}],
    [ZAI, "other", {}],
    ["Try again after 09:48", "other", { retryAfterMs: 15_011_000 }],
    ["Rate limit reached for requests", "other", {}],
  ] as const) {
    msUntilReset(message, providerID, AT, error);
    assert.equal(warned.mock.calls.length, 3, message);
  }
});

test("a clock time is read in 12-hour notation too", () => {
  assert.equal(msUntilReset("Try again at 1:08 PM UTC", "other", AT), AT_13_08);
  assert.equal(msUntilReset("Try again at 1:08pm UTC", "other", AT), AT_13_08);
  // Midnight has the hour 0. That puts 00:08 at 8h50m09s past and makes it tomorrow's.
  assert.equal(
    msUntilReset("Try again at 12:08 AM UTC", "other", AT),
    DAY - (8 * 3_600_000 + 50 * 60_000 + 9_000) + BUFFER,
  );
});

test("a message that states a date is not read as an undated time", () => {
  // The stamp pattern matches none of these dates. The dated-message check alone stops each time from
  // reading as today's.
  for (const message of [
    "Resets on 2026-09-01 at 00:00 UTC",
    "Try again after 08:42 UTC on 2026-12-03",
    "Resets at 21:08 UTC on 3 Dec",
    "Resets at 21:08 UTC on May 3",
    "Resets at 21:08 UTC tomorrow",
    "Resets at 21:08 UTC on Tuesday",
  ]) {
    assert.equal(msUntilReset(message, "other", AT), undefined, message);
  }
  // Neither a four-digit count nor the word `may` makes a date.
  assert.equal(
    msUntilReset("Limit 1000 requests. Try again after 08:42 UTC", "other", AT),
    TOMORROW_08_42,
  );
  assert.equal(
    msUntilReset("You may try again at 13:08 UTC", "other", AT),
    AT_13_08,
  );
});

test("a duration with a colon is not a clock time, nor is an impossible time", () => {
  // `1:30` follows `in` rather than `at` or `after`. The plugin doesn't read it as a clock time.
  assert.equal(
    msUntilReset("Please try again in 1:30", "zai-coding-plan", AT, LIMITED),
    2_000,
  );
  assert.equal(
    msUntilReset("Try again after 25:99 UTC", "other", AT, LIMITED),
    undefined,
  );
});

test("steps in only when OpenCode would give up or retry before the reset", () => {
  const giveUp = { retry: false as const };
  // OpenCode's decision for a usage limit, which it doesn't retry.
  assert.equal(takesOver(RESET, giveUp), true);
  // A retry that OpenCode schedules after the reset goes untouched.
  assert.equal(takesOver(344_000, { delay: 344_000, retry: true }), false);
  assert.equal(takesOver(60_000, { delay: 300_000, retry: true }), false);
  // One that it schedules before the reset gets raised to the reset.
  assert.equal(takesOver(1_200_000, { delay: 900_000, retry: true }), true);
  // OpenCode's own first gap goes untouched, unless its jitter drops it below 2 seconds.
  assert.equal(takesOver(2_000, { delay: 2_400, retry: true }), false);
  assert.equal(takesOver(2_000, { delay: 1_600, retry: true }), true);
  // With no time to wait for, never.
  assert.equal(takesOver(undefined, giveUp), false);
});

test("a value saved in the app wins, then the option, then the default", () => {
  assert.equal(pickSubagentLimitBehavior("fail", "wait"), "fail");
  assert.equal(pickSubagentLimitBehavior("wait", "fail"), "wait");
  assert.equal(pickSubagentLimitBehavior(undefined, "fail"), "fail");
  assert.equal(pickSubagentLimitBehavior(undefined, undefined), "wait");
  // A value other than `fail` or `wait` moves on to the next level.
  assert.equal(pickSubagentLimitBehavior("nope", "fail"), "fail");
  assert.equal(pickSubagentLimitBehavior(undefined, "nope"), "wait");
});
