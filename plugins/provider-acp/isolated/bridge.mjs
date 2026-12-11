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

if (import.meta.main) {
  const args = process.argv.slice(2);
  const interactive =
    args.includes("--login") ||
    args.includes("--help") ||
    args.includes("--version");
  const child = spawn("/usr/local/bin/antigravity", args, {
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
