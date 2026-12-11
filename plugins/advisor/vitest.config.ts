// oxlint-disable-next-line bb/forkable-plugin-imports
import { defineWorkspaceTestConfig, sharedWorkerProjects } from "../../vitest.shared.js";
import {resolve} from "node:path";

export default defineWorkspaceTestConfig({
  resolve: { tsconfigPaths: true, dedupe: ["react", "react-dom"],alias:{"react":resolve(__dirname,"../../apps/app/node_modules/react"),"react-dom":resolve(__dirname,"../../apps/app/node_modules/react-dom")} },
  test: { silent: "passed-only", projects: sharedWorkerProjects({
    pkgDir: __dirname, name: "bb-plugin-advisor", include: ["**/*.test.ts", "**/*.test.tsx"],
  }) },
});
