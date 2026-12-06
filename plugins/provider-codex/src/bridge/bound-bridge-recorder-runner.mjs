import { createInterface } from "node:readline";
import { tsImport } from "tsx/esm/api";
const bridge = await tsImport(process.argv[2], import.meta.url);
createInterface({ input: process.stdin })
  .on("line", bridge.handleLine)
  .on("close", () => {
    bridge.experimental_killAllChildrenForTests();
    setTimeout(() => process.exit(0), 50);
  });
