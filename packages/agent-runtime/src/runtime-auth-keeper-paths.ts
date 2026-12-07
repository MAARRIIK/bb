import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function resolveRuntimeAuthKeeperProcessArgs(args: {
  bridgeBundleDir?: string;
}): string[] {
  if (args.bridgeBundleDir !== undefined)
    return [resolve(args.bridgeBundleDir, "bb-runtime-auth-keeper.mjs")];
  return [
    "--conditions=source",
    "--import",
    import.meta.resolve("tsx"),
    fileURLToPath(new URL("./runtime-auth-keeper-entry.ts", import.meta.url)),
  ];
}
export function resolveRuntimeAuthKeeperAnchorProcessArgs(args: {
  bridgeBundleDir?: string;
}): string[] {
  if (args.bridgeBundleDir !== undefined)
    return [resolve(args.bridgeBundleDir, "bb-runtime-auth-keeper-anchor.mjs")];
  return [
    "--conditions=source",
    "--import",
    import.meta.resolve("tsx"),
    fileURLToPath(
      new URL("./runtime-auth-keeper-anchor-entry.ts", import.meta.url),
    ),
  ];
}
