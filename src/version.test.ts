import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

// release-please bumps both. Fail if it skipped one.
test("gui/plugin.toml version tracks package.json", () => {
  const root = new URL("../", import.meta.url);
  const { version } = JSON.parse(
    readFileSync(new URL("package.json", root), "utf8"),
  );
  const manifest = readFileSync(new URL("gui/plugin.toml", root), "utf8");
  assert.ok(manifest.includes(`\nversion = "${version}"\n`));
});
