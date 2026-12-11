import { Rpc } from "@opencode/plugin/rpc";
import { SUBAGENT_LIMIT_BEHAVIORS, type SubagentLimitBehavior } from "./reset";

export interface Settings {
  subagentLimitBehavior: SubagentLimitBehavior;
}

const settings = {
  additionalProperties: false,
  properties: {
    subagentLimitBehavior: { enum: SUBAGENT_LIMIT_BEHAVIORS, type: "string" },
  },
  required: ["subagentLimitBehavior"],
  type: "object",
};

export const LimitRetry = Rpc.define({
  events: {},
  id: "limit-retry",
  methods: {
    get: { input: { type: "object" }, output: settings },
    set: {
      errors: { invalid: { type: "object" } },
      input: settings,
      output: settings,
    },
  },
});
