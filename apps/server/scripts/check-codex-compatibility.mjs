import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  minimumCodexAccountVersion,
  supportsAccountVersion,
} from "../../../plugins/provider-codex/src/bridge/account-version.ts";

async function readJson(root, file) {
  return JSON.parse(await readFile(join(root, file), "utf8"));
}

export function checkCodexCatalog(catalog, skills, inventory) {
  const cli = catalog?.tools?.codex;
  if (cli?.kind !== "npm" || cli.package !== "@openai/codex")
    throw new Error("cli-catalog.json must install @openai/codex from npm");
  if (!supportsAccountVersion(cli.version))
    throw new Error(
      `Unsupported Codex CLI ${cli.version}. Account profiles require a stable version >= ${minimumCodexAccountVersion}`,
    );
  const entry = inventory.cli_readiness.tools.find(
    (tool) => tool.name === "codex",
  );
  if (entry?.catalog_version !== cli.version)
    throw new Error(
      `inventory.json must reference Codex CLI ${cli.version} in cli_readiness`,
    );
  for (const { name, delivery } of skills.entries) {
    if (
      delivery.kind === "native_codex_builtin" &&
      (delivery.package !== cli.package || delivery.version !== cli.version)
    )
      throw new Error(
        `skill-catalog.json must reference @openai/codex@${cli.version} for ${name}`,
      );
  }
  return cli.version;
}

function variant(schema, key, value) {
  const match = schema?.oneOf?.find((item) =>
    item.properties?.[key]?.enum?.includes(value),
  );
  if (!match)
    throw new Error(
      `Codex app-server is missing ${schema?.title ?? key} variant ${value}`,
    );
  return match;
}

function fields(schema, expected) {
  for (const [name, type] of Object.entries(expected)) {
    const field = schema?.properties?.[name];
    if (!field || (type && ![field.type].flat().includes(type)))
      throw new Error(
        `Incompatible Codex app-server field ${schema?.title ?? "schema"}.${name}${type ? " (expected " + type + ")" : ""}`,
      );
  }
}

export function checkCodexProtocol({
  requests,
  notifications,
  login,
  response,
  account,
  limits,
}) {
  for (const method of [
    "initialize",
    "config/read",
    "account/login/start",
    "account/login/cancel",
    "account/logout",
    "account/read",
    "account/rateLimits/read",
    "model/list",
    "thread/start",
    "thread/resume",
    "turn/start",
  ])
    variant(requests, "method", method);
  variant(notifications, "method", "account/login/completed");
  variant(login, "type", "chatgpt");
  fields(variant(response, "type", "chatgpt"), {
    authUrl: "string",
    loginId: "string",
  });
  fields(variant(login, "type", "chatgptAuthTokens"), {
    accessToken: "string",
    chatgptAccountId: "string",
    chatgptPlanType: "string",
  });
  variant(response, "type", "chatgptAuthTokens");
  fields(account, {
    account: null,
    userId: "string",
    requiresOpenaiAuth: "boolean",
  });
  variant(account.definitions?.Account, "type", "chatgpt");
  fields(limits, {
    accountId: "string",
    ordinaryUsageAllowed: "boolean",
    rateLimits: null,
  });
  fields(limits.definitions?.RateLimitSnapshot, {
    primary: null,
    secondary: null,
  });
  fields(limits.definitions?.RateLimitWindow, {
    usedPercent: "integer",
    resetsAt: "integer",
    windowDurationMins: "integer",
  });
}

export async function inspectCodexProtocol(version) {
  const cli = createRequire(import.meta.url).resolve(
    "@openai/codex/bin/codex.js",
  );
  const home = await mkdtemp(join(tmpdir(), "bb-codex-build-"));
  try {
    const run = (...args) =>
      execFileSync(process.execPath, [cli, ...args], {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: home,
          USERPROFILE: home,
          CODEX_HOME: home,
        },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30_000,
      });
    const actual = run("--version").trim();
    if (actual !== `codex-cli ${version}`)
      throw new Error(
        `Expected @openai/codex@${version}, got ${actual}. Update apps/server devDependencies and pnpm-lock.yaml`,
      );
    const out = join(home, "schema");
    run("app-server", "generate-json-schema", "--out", out);
    return {
      requests: await readJson(out, "ClientRequest.json"),
      notifications: await readJson(out, "ServerNotification.json"),
      login: await readJson(out, "v2/LoginAccountParams.json"),
      response: await readJson(out, "v2/LoginAccountResponse.json"),
      account: await readJson(out, "v2/GetAccountResponse.json"),
      limits: await readJson(out, "v2/GetAccountRateLimitsResponse.json"),
    };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export async function checkCodexCompatibility(profile) {
  const version = checkCodexCatalog(
    await readJson(profile, "cli-catalog.json"),
    await readJson(profile, "skill-catalog.json"),
    await readJson(profile, "inventory.json"),
  );
  checkCodexProtocol(await inspectCodexProtocol(version));
  console.log(`Codex CLI ${version} verified for account profiles and chat`);
}
