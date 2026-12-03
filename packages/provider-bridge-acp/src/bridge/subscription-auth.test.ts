import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkAcpAuthentication } from "./subscription-auth.js";
import {
  getAcpProviderHealth,
  getAcpProviderInstallationRun,
  getAcpProviderInstallationStatus,
} from "./provider-maintenance.js";
import {
  QWEN_ACP_MAINTENANCE,
  KIMI_ACP_MAINTENANCE,
  ANTIGRAVITY_ACP_MAINTENANCE,
} from "./subscription-maintenance.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function fixture(error: { code: number; message: string } | null = null) {
  const root = await mkdtemp(join(tmpdir(), "acp-login-test-"));
  roots.push(root);
  const log = join(root, "methods.jsonl");
  const script = `
    const fs = require("node:fs");
    const rl = require("node:readline").createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      const request = JSON.parse(line);
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(request) + "\\n");
      if (request.method === "initialize")
        process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:request.id,result:{protocolVersion:1,agentCapabilities:{}}})+"\\n");
      else if (${JSON.stringify(error)} && request.method !== "session/close")
        process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:request.id,error:${JSON.stringify(error)}})+"\\n");
      else
        process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:request.id,result:request.method==="session/new"?{sessionId:"auth-check"}:{}})+"\\n");
    });
  `;
  return {
    log,
    args: { command: process.execPath, args: ["-e", script], env: process.env },
  };
}

it.each(["session", "kimi-login"] as const)(
  "checks %s authentication without a model prompt and closes the probe",
  async (method) => {
    const f = await fixture();
    expect(await checkAcpAuthentication({ ...f.args, method })).toBe(true);
    const requests = (await readFile(f.log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(requests.map((request) => request.method)).toEqual(
      method === "session"
        ? ["initialize", "session/new", "session/close"]
        : ["initialize", "authenticate"],
    );
    if (method === "kimi-login")
      expect(requests[1].params).toEqual({ methodId: "login" });
  },
);

it.each(["session", "kimi-login"] as const)(
  "reports missing credentials for %s",
  async (method) => {
    const f = await fixture({
      code: -32000,
      message: "Authentication required",
    });
    expect(await checkAcpAuthentication({ ...f.args, method })).toBe(false);
  },
);

it("does not mistake unrelated agent errors for a completed sign-in check", async () => {
  const f = await fixture({ code: -32000, message: "Broken configuration" });
  await expect(
    checkAcpAuthentication({ ...f.args, method: "session" }),
  ).rejects.toThrow("Could not verify");
});

it.each([
  ["qwen", QWEN_ACP_MAINTENANCE, "@qwen-code/qwen-code@0.28.4"],
  ["kimi", KIMI_ACP_MAINTENANCE, "@moonshot-ai/kimi-code@2.7.3"],
  ["agy", ANTIGRAVITY_ACP_MAINTENANCE, "antigravity.google/cli/install.sh"],
] as const)(
  "offers installation for missing %s even with Node installed",
  async (name, maintenance, spec) => {
    const root = await mkdtemp(join(tmpdir(), "acp-install-test-"));
    roots.push(root);
    const args = { command: join(root, name), env: process.env, maintenance };
    expect(await getAcpProviderHealth(args)).toMatchObject({
      health: {
        status: "not_installed",
        canInstall: true,
        loginCommand: maintenance.loginCommand,
      },
    });
    const status = await getAcpProviderInstallationStatus(args);
    expect(status).toMatchObject({
      installed: false,
      installAction: {
        kind: "install",
        command: expect.stringContaining(spec),
      },
    });
    expect(
      await getAcpProviderInstallationRun({ ...args, action: "install" }),
    ).toMatchObject({ available: true });
  },
);

it("does not mark an installed CLI ready when the account check fails", async () => {
  const result = await getAcpProviderHealth({
    command: process.execPath,
    env: process.env,
    maintenance: { ...QWEN_ACP_MAINTENANCE, checkAuth: async () => false },
  });
  expect(result.health).toMatchObject({
    status: "unauthenticated",
    loginCommand: "qwen",
  });
});

it("times out an unresponsive agent and releases the subprocess", async () => {
  await expect(
    checkAcpAuthentication({
      command: process.execPath,
      args: ["-e", "process.stdin.resume()"],
      env: process.env,
      method: "session",
      timeoutMs: 100,
    }),
  ).rejects.toThrow("Could not verify agent sign-in");
});

it("does not expose agent output in account-check errors", async () => {
  const f = await fixture({ code: -32603, message: "private-token" });
  await expect(
    checkAcpAuthentication({ ...f.args, method: "session" }),
  ).rejects.toThrow(
    "Could not verify agent sign-in. Retry the check or sign in again.",
  );
});
