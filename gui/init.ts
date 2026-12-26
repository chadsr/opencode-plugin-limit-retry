import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

type Behavior = "wait" | "fail";

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const I18n = ctx.GetService("I18n");
  const changed = ctx.CreateSignal();
  let state: "loading" | "ready" | "error" = "loading";
  let value: Behavior = "wait";

  async function load() {
    const res = await Server.RpcAsync<{ subagentLimitBehavior: Behavior }>(
      "limit-retry",
      "get",
      {},
    );
    const settings = res.ok ? res.json : undefined;
    state = settings ? "ready" : "error";
    if (settings) value = settings.subagentLimitBehavior;
    changed.Fire();
  }

  task.spawn(load);
  // Retry once the server connection is up.
  Server.Connected.Connect((up) => {
    if (up && state === "error") task.spawn(load);
  });

  const addSetting = () =>
    ctx.AddSetting({
      description: I18n.T("subagentLimitBehavior.description"),
      id: "subagentLimitBehavior",
      render: (view) =>
        view.Memo("setting", changed.Version(), () => {
          if (state === "error") {
            return ui.text(I18n.T("error.unreachable"), {
              color: "status-danger",
            });
          }
          return ui.select({
            disabled: state === "loading",
            label: I18n.T("subagentLimitBehavior"),
            onChange: view.Handler((event) => {
              value = event.value as Behavior;
              changed.Fire();
              task.spawn(async () => {
                const res = await Server.RpcAsync("limit-retry", "set", {
                  subagentLimitBehavior: value,
                });
                // Resync with the server on a failed save.
                if (!res.ok) await load();
              });
            }),
            options: [
              { label: I18n.T("wait"), value: "wait" },
              { label: I18n.T("failFast"), value: "fail" },
            ],
            value: state === "ready" ? value : undefined,
          });
        }),
      title: I18n.T("subagentLimitBehavior"),
    });
  let setting = addSetting();

  // Re-add the row so its title and description follow the language.
  I18n.Changed.Connect(() => {
    changed.Fire();
    setting.Withdraw();
    setting = addSetting();
  });
});
