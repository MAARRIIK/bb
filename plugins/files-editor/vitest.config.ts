import { fileURLToPath } from "node:url";
import { defineWorkspaceTestConfig, sharedWorkerProjects } from "../../vitest.shared.js";
const pkgDir = fileURLToPath(new URL(".", import.meta.url));
export default defineWorkspaceTestConfig({
  resolve: { alias: { "@": pkgDir } },
  test: { projects: sharedWorkerProjects({ pkgDir, name: "bb-plugin-files-editor", aliases: { "@": pkgDir }, include: ["lib/**/*.test.ts", "lib/**/*.test.tsx"] }) },
});
