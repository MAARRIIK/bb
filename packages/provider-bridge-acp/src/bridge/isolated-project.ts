import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import type { AcpSessionParams } from "../session-params.js";

export function isIsolatedSubscription(agent: AcpSessionParams["agent"]) {
  return (
    agent.command === "docker" &&
    [
      "bb-agy-isolated:1.5.29-arm64",
      "bb-kimi-isolated:2.7.3",
      "bb-qwen-isolated:0.28.4",
    ].includes(agent.args.at(-2) ?? "") &&
    agent.args.at(-1) === "acp"
  );
}

export async function projectLaunchArgs(
  params: AcpSessionParams,
  args: string[],
) {
  const approved = params.readOnlyAntigravityProject;
  if (
    !approved ||
    !isIsolatedSubscription(params.agent) ||
    approved !== params.cwd
  )
    return args;
  if (
    args.at(-2) !== params.agent.args.at(-2) ||
    args.at(-1) !== "acp" ||
    !approved.startsWith("/") ||
    approved !== resolve(approved) ||
    approved.split("/").length < 4 ||
    approved.split("/").some((part) => part.startsWith(".")) ||
    /[,"\\\r\n]/u.test(approved) ||
    approved === homedir() ||
    dirname(homedir()) === approved ||
    (await realpath(approved)) !== approved ||
    !(await stat(approved)).isDirectory()
  ) {
    throw new Error(
      "Select the absolute project directory without symbolic links for read-only access.",
    );
  }
  return [
    ...args.slice(0, -2),
    "--mount",
    "type=bind,source=" +
      approved +
      ",target=/workspace,readonly,bind-recursive=disabled",
    ...args.slice(-2),
  ];
}
