import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    silent: "passed-only",
    name: "bb-plugin-provider-openrouter",
    include: ["*.test.ts", "*.test.tsx", "src/**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**"],
  },
});
