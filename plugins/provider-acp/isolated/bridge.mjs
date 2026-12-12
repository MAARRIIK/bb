import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";

export function translate(line) {
  const msg = JSON.parse(line);
  if (
    ![
      "session/new",
      "session/load",
      "session/resume",
      "session/fork",
      "session/list",
    ].includes(msg?.method) ||
    !msg.params
  )
    return line;
  msg.params.cwd = "/workspace";
  delete msg.params.additionalDirectories;
  return JSON.stringify(msg);
}

export function launch(family, args) {
  if (!family) return ["/usr/local/bin/antigravity", ...args];
  const login = args.length === 2 && args[0] === "acp" && args[1] === "--login";
  const probe = args.length === 1 && ["--version", "--help"].includes(args[0]);
  if (!login && !probe && !(args.length === 1 && args[0] === "acp"))
    throw Error("Unsupported isolated command");
  if (family === "kimi")
    return [
      process.execPath,
      "/opt/cli/dist/main.mjs",
      ...(login ? ["login"] : args),
    ];
  if (family === "qwen")
    return [
      process.execPath,
      "/opt/cli/cli-entry.js",
      ...(probe ? args : login ? [] : ["--acp", "--experimental-skills"]),
    ];
  throw Error("Unknown isolated provider");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const interactive =
    args.includes("--login") ||
    args.includes("--help") ||
    args.includes("--version");
  const [command, ...params] = launch(process.env.BB_ISOLATED_CLI, args);
  const child = spawn(command, params, {
    stdio: interactive ? "inherit" : ["pipe", "inherit", "inherit"],
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => child.kill(signal));
  child.once("exit", (code) => process.exit(code ?? 1));
  if (!interactive) {
    const lines = createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
    });
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (!child.stdin.write(translate(line) + "\n"))
        await once(child.stdin, "drain");
    }
    child.stdin.end();
  }
}
