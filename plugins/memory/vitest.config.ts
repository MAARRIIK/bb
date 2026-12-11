// oxlint-disable-next-line bb/forkable-plugin-imports
import { defineWorkspaceTestConfig, sharedWorkerProjects } from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  resolve: { tsconfigPaths: true, dedupe: ["react", "react-dom"] },
  test: { silent: "passed-only", projects: sharedWorkerProjects({
    pkgDir: __dirname, name: "bb-plugin-memory", include: ["**/*.test.ts", "**/*.test.tsx"],
  }) },
});
