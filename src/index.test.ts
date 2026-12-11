import assert from "node:assert/strict";
import { test, vi } from "vitest";
import server from "./index";
import terminal from "./tui";

/** No retry: OpenCode's own decision for the fake limit, and the plugin's for a subagent set to fail. */
const NO_RETRY = { retry: false };

/** The plugin's decision for the fake limit, whose message says it lifts in 20 minutes. */
const RETRY_AFTER_20_MINUTES = { delay: 20 * 60_000, retry: true };

/** OpenCode counts the first request as attempt 1, so the first retry arrives as 2. */
const FIRST_RETRY = 2;

interface RetryEvent {
  agent: string;
  attempt: number;
  decision: { delay?: number; retry: boolean };
  error: { message: string; status?: number; type: string };
  model: { id: string; providerID: string };
  sessionID: Session;
}
type Note = { sessionID: Session; text: string };
type Session = "sub" | "top";
type Picker = {
  current: string;
  options: readonly { value: string }[];
};
type Toast = { message: string; variant: string };

/** Starts the server part on a fake OpenCode, with a subagent, its parent and an empty store. */
async function start(
  options: object,
  stored = new Map<string, unknown>(),
  parentGone = false,
) {
  const sessions: Record<Session, object> = {
    sub: { parentID: "top" },
    top: {},
  };
  const notes: Note[] = [];
  let retry!: (event: RetryEvent) => Promise<void>;
  let handlers!: {
    get(input: unknown, context: object): Promise<unknown>;
    set(input: unknown, context: object): Promise<unknown>;
  };
  await server.setup({
    options,
    rpc: {
      register: async (_definition: unknown, registered: typeof handlers) => {
        handlers = registered;
        return { events: { emit: async () => {} } };
      },
    },
    session: {
      get: async ({ sessionID }: { sessionID: Session }) => sessions[sessionID],
      hook: async (_name: string, hook: typeof retry) => {
        retry = hook;
      },
      synthetic: async (note: Note) => {
        if (parentGone) throw new Error("parent unreachable");
        notes.push(note);
      },
    },
    storage: {
      get: async (key: string) => stored.get(key),
      set: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
    },
  } as unknown as Parameters<typeof server.setup>[0]);
  const context = {
    error: (type: string, message: string, data: unknown) => ({
      data,
      message,
      type,
    }),
  };
  return {
    /**
     * Hits the retry hook with an event shaped like OpenCode's for the fake usage limit,
     * with `NO_RETRY` as its decision and `error` overriding the limit itself.
     */
    fire: async (
      sessionID: Session,
      error: Partial<RetryEvent["error"]> = {},
    ) => {
      const event: RetryEvent = {
        agent: "general",
        attempt: FIRST_RETRY,
        decision: NO_RETRY,
        error: {
          message: "Usage limit reached. Please try again in 20 minutes",
          type: "provider.quota",
          ...error,
        },
        model: { id: "model", providerID: "other" },
        sessionID,
      };
      await retry(event);
      return event.decision;
    },
    get: () => handlers.get({}, context),
    notes,
    set: (input: unknown) => handlers.set(input, context),
    stored,
  };
}

/** Runs the terminal command on a fake terminal; `pick` answers its picker. */
async function command(
  pick: (options: Picker) => Promise<string | undefined>,
  read = async () => ({ subagentLimitBehavior: "wait" }),
) {
  const saved: unknown[] = [];
  const toasts: Toast[] = [];
  let run!: () => Promise<void>;
  let slash!: { name: string };
  let palette!: boolean;
  terminal.setup({
    client: {
      rpc: () => ({
        get: read,
        set: async (input: unknown) => {
          saved.push(input);
        },
      }),
    },
    keymap: {
      layer: (
        factory: () => {
          commands: {
            palette: boolean;
            run: typeof run;
            slash: typeof slash;
          }[];
        },
      ) => {
        const [first] = factory().commands;
        palette = first.palette;
        slash = first.slash;
        run = first.run;
      },
    },
    ui: {
      dialog: { select: async (options: Picker) => pick(options) },
      toast: {
        show: (toast: Toast) => {
          toasts.push(toast);
        },
      },
    },
  } as unknown as Parameters<typeof terminal.setup>[0]);
  await run();
  return { palette, saved, slash, toasts };
}

test("with nothing set, every session waits out a limit as before", async () => {
  const { fire } = await start({});
  assert.deepEqual(await fire("sub"), RETRY_AFTER_20_MINUTES);
  assert.deepEqual(await fire("top"), RETRY_AFTER_20_MINUTES);
});

test("with fail, a subagent stops at its first limit and nothing else changes", async () => {
  const { fire } = await start({ subagentLimitBehavior: "fail" });
  assert.deepEqual(await fire("sub"), NO_RETRY);
  assert.deepEqual(await fire("top"), RETRY_AFTER_20_MINUTES);
  // An error of another type is left as OpenCode decided it.
  assert.deepEqual(await fire("sub", { type: "provider.auth" }), NO_RETRY);
});

/** The note to the parent, around the line that says when the limit lifts. */
const note = (lifts: string) =>
  [
    "Subagent general (session sub) stopped at a limit instead of waiting, on other/model.",
    lifts,
    "Send the work to another model, or continue that session later.",
  ].join("\n");

test("with fail, the parent is told which subagent stopped, on which model, and when the limit lifts", async () => {
  vi.setSystemTime("2026-12-02T08:58:09Z");
  try {
    const { fire, notes } = await start({ subagentLimitBehavior: "fail" });
    assert.deepEqual(await fire("sub"), NO_RETRY);
    assert.deepEqual(notes, [
      {
        sessionID: "top",
        text: note("The limit lifts in about 20 min, at 2026-12-02 09:18 UTC."),
      },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("no note for a top-level session, an error of another type, or under wait", async () => {
  const failing = await start({ subagentLimitBehavior: "fail" });
  assert.deepEqual(await failing.fire("top"), RETRY_AFTER_20_MINUTES);
  assert.deepEqual(
    await failing.fire("sub", { type: "provider.auth" }),
    NO_RETRY,
  );
  const waiting = await start({ subagentLimitBehavior: "wait" });
  assert.deepEqual(await waiting.fire("sub"), RETRY_AFTER_20_MINUTES);
  assert.deepEqual([...failing.notes, ...waiting.notes], []);
});

test("the note never passes a 429's backoff off as the time the limit lifts", async () => {
  const { fire, notes } = await start({ subagentLimitBehavior: "fail" });
  assert.deepEqual(
    await fire("sub", {
      message: "Rate limit reached for requests",
      status: 429,
      type: "provider.rate-limit",
    }),
    NO_RETRY,
  );
  assert.deepEqual(notes, [
    {
      sessionID: "top",
      text: note("The plugin could not tell when the limit lifts."),
    },
  ]);
});

test("the subagent still stops when the note cannot be delivered", async () => {
  const { fire, notes } = await start(
    { subagentLimitBehavior: "fail" },
    undefined,
    true,
  );
  assert.deepEqual(await fire("sub"), NO_RETRY);
  assert.deepEqual(notes, []);
});

test("a value saved in the app beats the option", async () => {
  const { fire, get, set, stored } = await start({
    subagentLimitBehavior: "fail",
  });
  // Nothing is stored until something is saved.
  assert.equal(stored.size, 0);
  assert.deepEqual(await get(), { subagentLimitBehavior: "fail" });
  assert.deepEqual(await set({ subagentLimitBehavior: "wait" }), {
    subagentLimitBehavior: "wait",
  });
  assert.deepEqual([...stored], [["subagentLimitBehavior", "wait"]]);
  assert.deepEqual(await get(), { subagentLimitBehavior: "wait" });
  assert.deepEqual(await fire("sub"), RETRY_AFTER_20_MINUTES);
  await set({ subagentLimitBehavior: "fail" });
  assert.deepEqual(await fire("sub"), NO_RETRY);
});

test("a value other than wait or fail is refused, and nothing is stored", async () => {
  for (const input of [
    { subagentLimitBehavior: "nope" },
    {},
    undefined,
    "fail",
  ]) {
    const { get, set, stored } = await start({});
    const refused = (await set(input)) as { type: string };
    assert.equal(refused.type, "invalid");
    assert.equal(stored.size, 0);
    assert.deepEqual(await get(), { subagentLimitBehavior: "wait" });
  }
});

test("the terminal command is a slash and palette command that saves and confirms a choice", async () => {
  const { slash, palette, saved, toasts } = await command(async (options) => {
    // The value in effect is offered as the current one.
    assert.equal(options.current, "wait");
    return options.options[1]?.value;
  });
  assert.equal(slash.name, "limit-retry");
  assert.equal(palette, true);
  assert.deepEqual(saved, [{ subagentLimitBehavior: "fail" }]);
  assert.deepEqual(toasts, [
    { message: "When a subagent hits a limit: Fail fast", variant: "success" },
  ]);
});

test("escaping the picker changes nothing", async () => {
  const { saved, toasts } = await command(async () => undefined);
  assert.deepEqual(saved, []);
  assert.deepEqual(toasts, []);
});

test("an unreachable server is reported, and nothing is saved", async () => {
  const { saved, toasts } = await command(
    async () => assert.fail("the picker must not open"),
    async () => {
      throw new Error("server unreachable");
    },
  );
  assert.deepEqual(saved, []);
  assert.deepEqual(toasts, [
    { message: "server unreachable", variant: "error" },
  ]);
});
