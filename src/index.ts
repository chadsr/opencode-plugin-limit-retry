import { Plugin } from "@opencode/plugin";
import {
  isSubagentLimitBehavior,
  LIMIT_TYPES,
  msUntilReset,
  pickSubagentLimitBehavior,
  takesOver,
} from "./reset";
import { LimitRetry, type Settings } from "./rpc";

/** Setting saved in the terminal or Desktop app. Takes priority over `options.subagentLimitBehavior`. */
const SAVED = "subagentLimitBehavior";

const clock = (at: number) =>
  new Date(at).toISOString().slice(0, 16).replace("T", " ");

/** The note to the parent about a subagent that stopped at a limit. */
function note(
  agent: string,
  sessionID: string,
  model: string,
  wait: number | undefined,
  now: number,
): string {
  const lifts =
    wait === undefined
      ? "The plugin could not tell when the limit lifts."
      : `The limit lifts in about ${Math.max(1, Math.round(wait / 60_000))} min, at ${clock(now + wait)} UTC.`;
  return [
    `Subagent ${agent} (session ${sessionID}) stopped at a limit instead of waiting, on ${model}.`,
    lifts,
    "Send the work to another model, or continue that session later.",
  ].join("\n");
}

export default Plugin.define({
  id: "limit-retry",
  async setup(ctx) {
    let subagentLimitBehavior = pickSubagentLimitBehavior(
      await ctx.storage.get(SAVED),
      ctx.options.subagentLimitBehavior,
    );
    await ctx.rpc.register(LimitRetry, {
      get: async () => ({ subagentLimitBehavior }),
      set: async (input, context) => {
        const { subagentLimitBehavior: value } = (input ??
          {}) as Partial<Settings>;
        if (!isSubagentLimitBehavior(value))
          return context.error(
            "invalid",
            "subagentLimitBehavior must be wait or fail",
            input,
          );
        subagentLimitBehavior = value;
        await ctx.storage.set(SAVED, value);
        return { subagentLimitBehavior };
      },
    });
    await ctx.session.hook("retry", async (event) => {
      // With the setting on fail, a subagent stops at its first limit so its parent can reroute the work.
      if (
        subagentLimitBehavior === "fail" &&
        LIMIT_TYPES.has(event.error.type)
      ) {
        const { parentID } = await ctx.session.get({
          sessionID: event.sessionID,
        });
        if (parentID) {
          event.decision = { retry: false };
          const { agent, error, model, sessionID } = event;
          const now = Date.now();
          // Without the status, the wait comes from a time the provider stated and from nothing else.
          const wait = msUntilReset(error.message, model.providerID, now, {
            ...error,
            status: undefined,
          });
          await ctx.session
            .synthetic({
              sessionID: parentID,
              text: note(
                agent,
                sessionID,
                `${model.providerID}/${model.id}`,
                wait,
                now,
              ),
            })
            .catch(() => undefined);
          return;
        }
      }
      const delay = msUntilReset(
        event.error.message,
        event.model.providerID,
        Date.now(),
        event.error,
        event.attempt,
      );
      if (takesOver(delay, event.decision))
        event.decision = { delay, retry: true };
    });
  },
});
