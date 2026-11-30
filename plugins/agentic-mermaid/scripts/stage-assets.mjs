import { cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const packageRoot = dirname(createRequire(import.meta.url).resolve("agentic-mermaid/package.json"));
const target = ".bundled-runtime/dist/agentic-mermaid";
await mkdir(target, { recursive: true });
await cp(join(packageRoot, "dist/browser-lazy"), join(target, "browser-lazy"), { recursive: true });
for (const name of ["LICENSE", "LICENSES", "THIRD_PARTY_NOTICES.md"]) {
  await cp(join(packageRoot, name), join(target, name), { recursive: true });
}
