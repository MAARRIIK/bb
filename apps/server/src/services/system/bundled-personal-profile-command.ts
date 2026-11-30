import { join } from "node:path";
import {
  createServerOwnerSession,
  readLocalServerOwnerCredentials,
  SERVER_OWNER_COOKIE_NAME,
} from "@bb/config/server-owner-auth";
import { createNodeBbSdk } from "@bb/sdk";
import {
  applyBundledPersonalProfile,
  loadBundledPersonalProfile,
  readPersonalProfileStatus,
} from "./bundled-personal-profile.js";
import { installPersonalProfileAssets } from "./personal-profile-assets.js";

export async function runBundledPersonalProfileCommand(args: {
  dataDir: string;
  baseUrl: string;
  ownerAuth: boolean;
  status: boolean;
}) {
  const profile = loadBundledPersonalProfile();
  if (args.status)
    return readPersonalProfileStatus({ dataDir: args.dataDir, profile });
  await installPersonalProfileAssets({ dataDir: args.dataDir });
  const helper = join(
    args.dataDir,
    "tools",
    "on-demand-mcp",
    "on-demand-mcp.mjs",
  );
  const quotedHelper = "'" + helper.replaceAll("'", `'"'"'`) + "'";
  for (const plugin of profile.plugins) {
    if (plugin.id !== "custom-instructions") continue;
    const instructions = plugin.settings.instructions;
    if (typeof instructions === "string") {
      plugin.settings.instructions = instructions.replaceAll(
        "~/.ai-ide/tools/on-demand-mcp/on-demand-mcp.mjs",
        quotedHelper,
      );
    }
  }
  let deadline: AbortSignal | undefined;
  const sdk = createNodeBbSdk({
    fetch: (input, init) => {
      deadline ??= AbortSignal.timeout(120_000);
      return fetch(input, {
        ...init,
        signal: init?.signal
          ? AbortSignal.any([deadline, init.signal])
          : deadline,
      });
    },
    baseUrl: args.baseUrl,
    ...(args.ownerAuth
      ? {
          ownerSession: {
            origin: new URL(args.baseUrl).origin,
            cookie: `${SERVER_OWNER_COOKIE_NAME}=${createServerOwnerSession(readLocalServerOwnerCredentials(args.dataDir))}`,
          },
        }
      : {}),
  });
  return applyBundledPersonalProfile({ dataDir: args.dataDir, sdk, profile });
}

export function startBundledPersonalProfile(args: {
  dataDir: string;
  baseUrl: string;
  ownerAuth: boolean;
  logger: Pick<
    import("../../types.js").ServerLogger,
    "info" | "warn" | "error"
  >;
}): () => void {
  let stopped = false;
  let attempts = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  async function apply(): Promise<void> {
    attempts += 1;
    let complete = false;
    try {
      const state = await runBundledPersonalProfileCommand({
        ...args,
        status: false,
      });
      const version = state.versions[loadBundledPersonalProfile().version];
      complete = version?.complete ?? false;
      args.logger.info(
        { profileId: state.id, complete, errors: version?.errors },
        "Bundled personal profile checked",
      );
    } catch (error) {
      args.logger.error(
        { err: error },
        "Bundled personal profile application failed",
      );
    }
    if (!stopped && !complete && attempts < 3) {
      retry = setTimeout(() => {
        void apply();
      }, attempts * 30_000);
      retry.unref();
    } else if (!complete && !stopped) {
      args.logger.warn(
        { attempts },
        "Bundled personal profile remains incomplete; inspect personal-profile/personal-mac.json and retry with apply.mjs",
      );
    }
  }
  void apply();
  return () => {
    stopped = true;
    if (retry !== null) clearTimeout(retry);
  };
}
