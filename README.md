# OpenCode Plugin Limit-Retry

[![CI](https://github.com/chadsr/opencode-plugin-limit-retry/actions/workflows/ci.yml/badge.svg)][ci]
[![codecov](https://codecov.io/gh/chadsr/opencode-plugin-limit-retry/graph/badge.svg?token=BCQ6W1CSI8)][codecov]
[![npm version](https://img.shields.io/npm/v/opencode-plugin-limit-retry)][npm]
![npm downloads](https://img.shields.io/npm/dm/opencode-plugin-limit-retry)
[![License: MIT](https://img.shields.io/npm/l/opencode-plugin-limit-retry)](./LICENSE)

An [OpenCode](https://opencode.ai) plugin that waits out usage and rate limits, then retries.

## Features

- **Waits out a limit** for up to 24 hours, where OpenCode would halt
- **Reads the reset time, clock time or wait** from the error response when available
- **Backs off on a 429** that states no time
- **Intercepts limit errors and leaves everything else to OpenCode's normal retry behavior**
- **Lets a subagent wait or fail fast at a limit**, set from config, the terminal, or Desktop

## Installation

Requires OpenCode V2.

```sh
opencode plugin add opencode-plugin-limit-retry
```

Or add `"opencode-plugin-limit-retry"` to the `plugins` array in your `opencode.json(c)`.

## How it handles limits

| The limit states | What the plugin does |
| --- | --- |
| A reset time, under 24 hours away | Waits until then |
| A duration or `Retry-After`, under 24 hours | Waits it out, overriding the [OpenCode 15m cap][opencode-retry-cap] |
| A clock time alone, like `13:08 UTC` | Waits until the next occurrence, tomorrow if already passed |
| No time, with a 429 | Doubles the wait each retry, for around 30 minutes in total |
| Anything else, or over 24 hours away | OpenCode default behaviour |

> [!NOTE]
> When a time has no known zone and lies under 6 hours away, the plugin reads it as Coordinated Universal Time (UTC).

## Settings

`subagentLimitBehavior` sets what a subagent does when it hits a limit:

- `wait`, the default: waits it out, like any other session
- `fail`: stops the subagent at once.
  The parent session then receives a note that lists the subagent, its model, and when the limit lifts, if known

Set it in `opencode.json(c)`:

```json
{
  "plugins": [
    {
      "package": "opencode-plugin-limit-retry",
      "options": { "subagentLimitBehavior": "fail" }
    }
  ]
}
```

Or from inside OpenCode:

- In the terminal, run `/limit-retry` or pick `Limit retry: subagent behavior at a limit` from the command palette.
- In OpenCode Desktop, open Settings > Extensions > Plugins, then look under Limit retry.

A value saved from inside OpenCode settings takes priority over any set in `opencode.json(c)`.

[ci]: https://github.com/chadsr/opencode-plugin-limit-retry/actions/workflows/ci.yml
[codecov]: https://codecov.io/gh/chadsr/opencode-plugin-limit-retry
[npm]: https://www.npmjs.com/package/opencode-plugin-limit-retry
[opencode-retry-cap]: https://github.com/anomalyco/opencode/blob/dev/packages/core/src/model-retry.ts#L11-L12
