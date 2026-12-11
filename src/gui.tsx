import { type Context, Plugin, SettingsPage } from "@opencode/plugin/gui";
import { createResource } from "solid-js";
import type { SubagentLimitBehavior } from "./reset";
import { LimitRetry, type Settings } from "./rpc";

const CHOICES: readonly { label: string; value: SubagentLimitBehavior }[] = [
  { label: "Wait", value: "wait" },
  { label: "Fail fast", value: "fail" },
];

function Page(props: { ctx: Context }) {
  const ctx = props.ctx;
  const [settings, { mutate, refetch }] = createResource(
    () =>
      ctx.client
        .rpc(LimitRetry)
        .get({}, { signal: ctx.signal }) as Promise<Settings>,
  );
  const save = (subagentLimitBehavior: SubagentLimitBehavior) => {
    mutate({ subagentLimitBehavior });
    // If the save fails, refetch so the page shows the value the server still holds.
    ctx.client
      .rpc(LimitRetry)
      .set({ subagentLimitBehavior }, { signal: ctx.signal })
      .catch(refetch);
  };
  return (
    <ctx.ui.SettingsLayout
      title={ctx.t("title")}
      description={ctx.t("description")}
    >
      <ctx.ui.SettingsSection
        footer={settings.error ? ctx.t("error.unreachable") : undefined}
      >
        <ctx.ui.SettingsRow
          id="subagentLimitBehavior"
          title={ctx.t("subagentLimitBehavior")}
          description={ctx.t("subagentLimitBehavior.description")}
        >
          <ctx.ui.Select
            label={ctx.t("subagentLimitBehavior")}
            options={CHOICES}
            value={settings()?.subagentLimitBehavior}
            onChange={save}
          />
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>
    </ctx.ui.SettingsLayout>
  );
}

export default Plugin.define({
  i18n: {
    en: {
      description: "Waits out usage and rate limits, then retries.",
      "error.unreachable":
        "The OpenCode server is unreachable, so the setting cannot be read or changed.",
      subagentLimitBehavior: "When a subagent hits a limit",
      "subagentLimitBehavior.description":
        "Wait for the limit to lift, or stop at once so the parent session can reroute the work.",
      title: "Limit retry",
    },
  },
  setup(ctx) {
    ctx.add(SettingsPage, {
      get entries() {
        return [
          {
            id: "subagentLimitBehavior",
            title: ctx.t("subagentLimitBehavior"),
          },
        ];
      },
      id: "limit-retry",
      render: () => <Page ctx={ctx} />,
      get title() {
        return ctx.t("title");
      },
    });
  },
});
