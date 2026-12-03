import { homedir } from "node:os";
import { join } from "node:path";
import {
  downloadedInstallerCommand,
  formatCommand,
} from "@bb/provider-bridge-protocol/bridge-kit";
import type { AcpMaintenanceDialect } from "./provider-maintenance.js";
import { checkAcpAuthentication } from "./subscription-auth.js";

function npmInstaller(spec: string) {
  const prefix = join(homedir(), ".local");
  const prefixArgs = process.platform === "win32" ? [] : ["--prefix", prefix];
  const command = process.platform === "win32" ? "npm.cmd" : "npm";
  const args = ["install", "--global", ...prefixArgs, spec];
  return { command, args, displayCommand: formatCommand(command, args) };
}

function subscriptionMaintenance({
  loginCommand,
  args,
  method = "session",
  installer,
}: {
  loginCommand: string;
  args: string[];
  method?: "session" | "kimi-login";
  installer: AcpMaintenanceDialect["installer"];
}): AcpMaintenanceDialect {
  return {
    loginCommand,
    installer,
    readAccount: async () => null,
    checkAuth: ({ command, env }) =>
      checkAcpAuthentication({ command, args, env, method }),
    readUsage: async () => ({ supported: false }),
  };
}

export const QWEN_ACP_MAINTENANCE = subscriptionMaintenance({
  loginCommand: "qwen",
  args: ["--acp", "--experimental-skills"],
  installer: () => npmInstaller("@qwen-code/qwen-code@0.28.4"),
});
export const KIMI_ACP_MAINTENANCE = subscriptionMaintenance({
  loginCommand: "kimi login",
  args: ["acp"],
  method: "kimi-login",
  installer: () => npmInstaller("@moonshot-ai/kimi-code@2.7.3"),
});
export const ANTIGRAVITY_ACP_MAINTENANCE = subscriptionMaintenance({
  loginCommand: "agy acp --login",
  args: ["acp"],
  installer: () =>
    downloadedInstallerCommand("https://antigravity.google/cli/install.sh", {
      powershellUrl: "https://antigravity.google/cli/install.ps1",
    }),
});
