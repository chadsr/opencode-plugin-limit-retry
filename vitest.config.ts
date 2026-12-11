import { defineConfig } from "vitest/config";

// Kept apart from `vite.config.ts`, whose Desktop build plugin rejects the test imports.
export default defineConfig({
  test: {
    coverage: { provider: "v8", reporter: ["text", "json"] },
  },
});
