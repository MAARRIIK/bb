import { createInterface } from "node:readline";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const scriptPath = process.argv[2];
const script = JSON.parse(readFileSync(scriptPath, "utf8"));
const args = process.argv.slice(3);
const overrides = new Map();
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "-c") {
    const value = args[++index];
    const equals = value.indexOf("=");
    overrides.set(value.slice(0, equals), value.slice(equals + 1));
  }
}
const pinned = overrides.has("forced_chatgpt_workspace_id");
const config = {
  model_provider: "openai",
  model: "bound-model",
  ...(script.baselineConfig ?? {}),
  cli_auth_credentials_store: "ephemeral",
  forced_login_method: "chatgpt",
  ...(pinned
    ? {
        model_provider: "openai",
        chatgpt_base_url: "https://chatgpt.com/backend-api",
        forced_chatgpt_workspace_id: JSON.parse(
          overrides.get("forced_chatgpt_workspace_id"),
        ),
        model_providers: {
          openai: {
            name: "OpenAI",
            base_url: "https://chatgpt.com/backend-api/codex",
            wire_api: "responses",
            requires_openai_auth: true,
            env_key: null,
            model_catalog_url: null,
            http_headers: null,
            env_http_headers: {},
            request_max_retries: null,
            stream_max_retries: null,
            supports_websockets: false,
          },
        },
        ...(script.pinnedConfig ?? {}),
      }
    : {}),
};
let auth = null;
const bankedKeys = new Set();
let bankedCount = 2;
let providerThreadId = "provider-bound";
let turn = 0;
let pendingTurn = null;
let goalStatus = script.activeGoal ? "active" : null;
function goal() {
  return {
    objective: "Synthetic registered-profile goal",
    status: goalStatus,
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
  };
}
let callback = 1000;
function log(value) {
  if (script.logPath)
    appendFileSync(script.logPath, JSON.stringify(value) + "\n");
}
log({
  kind: "launch",
  pid: process.pid,
  args,
  home: process.env.CODEX_HOME,
  cwd: process.cwd(),
  pool: Boolean(
    process.env.CODEX_OPENAI_BASE_URL ||
    process.env.CODEX_POOL_AUTH_TOKEN ||
    process.env.BB_ACCOUNT_POOL_PARENT_URL ||
    process.env.BB_ACCOUNT_POOL_PARENT_TOKEN,
  ),
  proxy: Boolean(
    process.env.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.ALL_PROXY,
  ),
});
function send(value) {
  process.stdout.write(JSON.stringify(value) + "\n");
}
function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}
function error(id, message) {
  send({ jsonrpc: "2.0", id, error: { code: -32603, message } });
}
function tokenIdentity(token) {
  const claims = JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString("utf8"),
  );
  const account = claims["https://api.openai.com/auth"];
  return { id: account.chatgpt_account_id, userId: account.chatgpt_user_id };
}
function acceptTurn(id) {
  turn += 1;
  log({ kind: "dispatch", method: "turn/start", pid: process.pid, auth });
  result(id, { turn: { id: "turn-bound-" + turn, status: "inProgress" } });
  send({
    method: "turn/started",
    params: {
      threadId: providerThreadId,
      turn: { id: "turn-bound-" + turn, status: "inProgress" },
    },
  });
}
createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.method === undefined) {
    if (pendingTurn === null) return;
    if (message.error) {
      error(pendingTurn, "Bound refresh failed");
      pendingTurn = null;
      return;
    }
    auth = tokenIdentity(message.result.accessToken);
    acceptTurn(pendingTurn);
    pendingTurn = null;
    return;
  }
  const { id, method, params = {} } = message;
  log({
    kind: "request",
    method,
    pid: process.pid,
    auth,
    cwd: params.cwd ?? null,
    ...(method === "thread/goal/set" ? { status: params.status } : {}),
  });
  switch (method) {
    case "initialize":
      result(id, { userAgent: "codex/" + (script.version ?? "0.174.0") });
      break;
    case "skills/extraRoots/set":
      result(id, {});
      break;
    case "config/read":
      if (
        (script.holdConfiguration && !pinned) ||
        (script.holdPinnedConfiguration && pinned)
      ) {
        log({ kind: "held" });
        const interval = setInterval(() => {
          const latest = JSON.parse(readFileSync(scriptPath, "utf8"));
          if (
            pinned ? latest.holdPinnedConfiguration : latest.holdConfiguration
          )
            return;
          clearInterval(interval);
          result(id, { config });
        }, 10);
      } else result(id, { config });
      break;
    case "account/login/start": {
      if (!pinned || params.type !== "chatgptAuthTokens") {
        error(id, "Bad authentication path");
        break;
      }
      if (script.loginError) {
        error(
          id,
          "Synthetic login failure " + (script.loginErrorMessage ?? ""),
        );
        break;
      }
      auth = tokenIdentity(params.accessToken);
      result(id, { type: "chatgptAuthTokens" });
      if (script.swapOnLogin && !script.didSwap) {
        writeFileSync(
          join(process.env.CODEX_HOME, "auth.json"),
          JSON.stringify(script.swapOnLogin),
        );
      }
      break;
    }
    case "getAuthStatus":
      result(id, {
        authMethod: "chatgptAuthTokens",
        authToken: null,
        requiresOpenaiAuth: true,
      });
      break;
    case "account/read":
      if (JSON.parse(readFileSync(scriptPath, "utf8")).hangAccountRead) break;
      result(id, {
        account: { type: "chatgpt", email: null, planType: "pro" },
        userId: (
          JSON.parse(readFileSync(scriptPath, "utf8")).backendIdentity ?? auth
        )?.userId,
        requiresOpenaiAuth: true,
      });
      break;
    case "account/rateLimitResetCredit/consume":
      if (!script.bankedReset) {
        error(id, "Banked reset fixture disabled");
        break;
      }
      if (!bankedKeys.has(params.idempotencyKey)) {
        bankedKeys.add(params.idempotencyKey);
        bankedCount--;
        result(id, { outcome: "reset" });
      } else result(id, { outcome: "alreadyRedeemed" });
      break;
    case "account/rateLimits/read":
      if (script.bankedReset) {
        result(id, {
          accountId: auth?.id,
          ordinaryUsageAllowed: bankedCount < 2,
          rateLimits: {
            primary: {
              usedPercent: bankedCount === 2 ? 100 : 0,
              windowDurationMins: 300,
              resetsAt: Math.floor(Date.now() / 1000) + 3600,
            },
            secondary: {
              usedPercent: 27,
              windowDurationMins: 10080,
              resetsAt: Math.floor(Date.now() / 1000) + 604800,
            },
          },
          rateLimitResetCredits: {
            availableCount: bankedCount,
            credits: [
              {
                id: "fixture-credit",
                resetType: "codexRateLimits",
                status: bankedCount === 2 ? "available" : "redeemed",
                grantedAt: Math.floor(Date.now() / 1000) - 10,
                expiresAt: null,
                title: null,
                description: null,
              },
            ],
          },
        });
        break;
      }
      log({
        kind: "quota-read",
        pid: process.pid,
        auth,
        allowed: script.usageAllowed ?? true,
      });
      result(id, {
        accountId: (
          JSON.parse(readFileSync(scriptPath, "utf8")).backendIdentity ?? auth
        )?.id,
        ordinaryUsageAllowed: script.usageAllowed ?? true,
        rateLimits: {},
      });
      break;
    case "model/list":
      if (script.holdModels) {
        log({ kind: "held-models", pid: process.pid, auth });
        await new Promise((resolve) => {
          const interval = setInterval(() => {
            if (JSON.parse(readFileSync(scriptPath, "utf8")).holdModels) return;
            clearInterval(interval);
            resolve();
          }, 10);
        });
      }
      if (!auth) {
        error(id, "Authentication missing");
        break;
      }
      log({ kind: "dispatch", method, pid: process.pid, auth });
      result(id, {
        data: [
          {
            id: "bound-model",
            model: "bound-model",
            displayName: "Bound model",
            description: "Hermetic",
            supportedReasoningEfforts: [
              { reasoningEffort: "medium", description: "Medium" },
            ],
            defaultReasoningEffort: "medium",
            isDefault: true,
          },
        ],
      });
      break;
    case "thread/start":
    case "thread/resume":
    case "thread/fork":
      if (!auth) {
        error(id, "Authentication missing");
        break;
      }
      if (script.resumeMismatch && method === "thread/resume") {
        error(id, "Provider mismatch");
        break;
      }
      providerThreadId =
        method === "thread/resume" && script.resumeProviderThreadId
          ? script.resumeProviderThreadId
          : (params.threadId ?? "provider-bound");
      log({ kind: "dispatch", method, pid: process.pid, auth });
      result(id, {
        modelProvider: script.threadProvider ?? "openai",
        thread: {
          id: providerThreadId,
          modelProvider: script.threadProvider ?? "openai",
        },
      });
      if (script.activeGoal)
        send({
          method: "thread/goal/updated",
          params: { threadId: providerThreadId, goal: goal() },
        });
      if (script.exitAfterConstruction)
        setTimeout(() => {
          log({ kind: "exited" });
          process.exit(0);
        }, 10);
      break;
    case "thread/read":
      result(id, { thread: { id: providerThreadId } });
      break;
    case "thread/metadata/update":
      result(id, {});
      break;
    case "turn/start":
      if (script.refreshOnTurn) {
        pendingTurn = id;
        send({
          jsonrpc: "2.0",
          id: callback++,
          method: "account/chatgptAuthTokens/refresh",
          params: {
            reason: "unauthorized",
            previousAccountId: auth?.id ?? null,
          },
        });
      } else acceptTurn(id);
      break;
    case "turn/steer":
      log({ kind: "dispatch", method, pid: process.pid, auth });
      result(id, {});
      break;
    case "turn/interrupt":
      result(id, {});
      if (script.completeOnInterrupt)
        send({
          method: "turn/completed",
          params: {
            threadId: params.threadId,
            turn: { id: params.turnId, status: "interrupted" },
          },
        });
      break;
    case "thread/archive":
    case "thread/unarchive": {
      if (!script.maintenanceStateErrors) {
        result(id, {});
        break;
      }
      const message =
        method === "thread/archive"
          ? "no rollout found for thread id provider-bound"
          : "no archived rollout found for thread id provider-bound";
      if (script.holdMaintenance) {
        log({ kind: "held-maintenance", method, pid: process.pid });
        const interval = setInterval(() => {
          if (JSON.parse(readFileSync(scriptPath, "utf8")).holdMaintenance)
            return;
          clearInterval(interval);
          error(id, message);
        }, 10);
      } else error(id, message);
      break;
    }
    case "thread/goal/clear":
      result(id, script.registeredMaintenance ? { cleared: true } : {});
      break;
    case "thread/goal/set":
      if (!script.activeGoal) {
        result(id, {});
        break;
      }
      goalStatus = params.status;
      result(id, { goal: goal() });
      send({
        method: "thread/goal/updated",
        params: { threadId: params.threadId, goal: goal() },
      });
      break;
    default:
      result(id, {});
  }
});

if (script.slowTerminationMs)
  process.on("SIGTERM", () => {
    setTimeout(() => {
      log({ kind: "terminated" });
      process.exit(0);
    }, script.slowTerminationMs);
  });
