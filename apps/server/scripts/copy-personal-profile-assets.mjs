import { cp, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { buildNodeEsmEntry } from "../../../scripts/build-utils.mjs";

const workspaceRoot = resolve(import.meta.dirname, "../../..");
const destination = resolve(
  import.meta.dirname,
  "../dist/personal-profile-assets",
);
await rm(destination, { recursive: true, force: true });
await cp(resolve(workspaceRoot, "distribution/personal-profile"), destination, {
  recursive: true,
});
const helper = resolve(destination, "on-demand-mcp");
await mkdir(helper, { recursive: true });
await buildNodeEsmEntry({
  cleanDist: false,
  entryPoint: resolve(workspaceRoot, "tools/on-demand-mcp/on-demand-mcp.mjs"),
  outfile: resolve(helper, "on-demand-mcp.mjs"),
  executable: true,
  packageRoot: resolve(workspaceRoot, "tools/on-demand-mcp"),
  sourcemap: false,
});
await cp(
  resolve(workspaceRoot, "tools/on-demand-mcp/README.md"),
  resolve(helper, "README.md"),
);

await cp(
  resolve(
    workspaceRoot,
    "tools/on-demand-mcp/node_modules/@modelcontextprotocol/sdk/LICENSE",
  ),
  resolve(helper, "LICENSE-sdk.txt"),
);
