import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { sharedWorkerProjects } from "../../vitest.shared.js";

export default defineConfig({
  test: {
    projects: sharedWorkerProjects({
      pkgDir: fileURLToPath(new URL(".", import.meta.url)),
      name: "bb-plugin-native-session-folders",
      include: ["*.test.ts"],
    }),
  },
});
