import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  if (!args[index + 1] || args[index + 1].startsWith("--"))
    throw new Error(`Missing ${name} value`);
  return args[index + 1];
}
const dataDir = option("--data-dir", process.env.BB_DATA_DIR);
if (!dataDir) throw new Error("Pass --data-dir or BB_DATA_DIR");
const serverModule = option(
  "--server-module",
  fileURLToPath(new URL("../start-server.js", import.meta.url)),
);
const { runBundledPersonalProfileCommand } = await import(
  pathToFileURL(resolve(serverModule)).href
);
const state = await runBundledPersonalProfileCommand({
  dataDir: resolve(dataDir),
  baseUrl: option(
    "--url",
    process.env.BB_SERVER_URL ?? "http://127.0.0.1:39886",
  ),
  ownerAuth: args.includes("--owner-auth"),
  status: args.includes("--status"),
});
const summary = {
  id: state.id,
  versions: Object.fromEntries(
    Object.entries(state.versions).map(([version, entry]) => [
      version,
      {
        complete: entry.complete,
        applied: Object.values(entry.operations).filter(
          (operation) => operation.status === "applied",
        ).length,
        preserved: Object.values(entry.operations).filter(
          (operation) => operation.status === "preserved",
        ).length,
        pending: Object.values(entry.operations).filter(
          (operation) => operation.status === "pending",
        ).length,
        errors: entry.errors,
      },
    ]),
  ),
};
console.log(JSON.stringify(summary, null, 2));
if (
  !args.includes("--status") &&
  Object.values(state.versions).some((version) => !version.complete)
)
  process.exitCode = 1;
