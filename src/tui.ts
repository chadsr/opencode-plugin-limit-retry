import { Plugin } from "@opencode/plugin/tui";
import type { SubagentLimitBehavior } from "./reset";
import { LimitRetry, type Settings } from "./rpc";

const TITLE = "When a subagent hits a limit";
const LABEL: Record<SubagentLimitBehavior, string> = {
  fail: "Fail fast",
  wait: "Wait",
};
const CHOICES = [
  {
    description: "Wait for the limit to lift, then retry",
    title: LABEL.wait,
    value: "wait",
  },
  {
    description: "Stop at once so the parent session can reroute the work",
    title: LABEL.fail,
    value: "fail",
  },
] as const;

const reason = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export default Plugin.define({
  id: "limit-retry.cli",
  setup(context) {
    context.keymap.layer(() => ({
      commands: [
        {
          group: "Limit retry",
          id: "limit-retry.subagentLimitBehavior",
          palette: true,
          run: async () => {
            try {
              // The client is replaced when the server restarts, so it is fetched on each run.
              const api = context.client.rpc(LimitRetry);
              const next = await context.ui.dialog.select({
                current: ((await api.get({})) as Settings)
                  .subagentLimitBehavior,
                options: CHOICES,
                title: TITLE,
              });
              // Escape leaves the setting as it is.
              if (!next) return;
              await api.set({ subagentLimitBehavior: next });
              context.ui.toast.show({
                message: `${TITLE}: ${LABEL[next]}`,
                variant: "success",
              });
            } catch (error) {
              context.ui.toast.show({
                message: reason(error),
                variant: "error",
              });
            }
          },
          slash: { name: "limit-retry" },
          title: "Limit retry: subagent behavior at a limit",
        },
      ],
      mode: "global",
    }));
  },
});
