import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const baseUrl = "http://127.0.0.1:3334";
const callerHeader = "x-bb-plugin-caller";
const callerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("client") }),
  z.strictObject({ kind: z.literal("plugin"), pluginId: z.string().min(1) }),
]);
const resultSchema = z.object({
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
});
const payloadSchema = z.strictObject({
  argv: z.array(z.string()),
  ctx: z.strictObject({
    cwd: z.string().optional(),
    threadId: z.string().optional(),
    projectId: z.string().optional(),
    experimental_caller: callerSchema.optional(),
  }),
  signalAborted: z.boolean(),
});

let harness: TestAppHarness;
let calleeId: string;
let callerId: string;
let cliCalls: number;
let observedSdkToken: string | null;

async function installEmptyPlugin(name: string): Promise<string> {
  const dir = join(harness.config.dataDir, "cli-caller-fixtures", name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: `bb-plugin-${name}`,
      version: "0.1.0",
      bb: {
        name,
        description: "CLI caller identity fixture",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(dir, "server.ts"), "export default function plugin() {}\n");
  const installed = await harness.pluginService.installPath(dir);
  expect(installed.status).toBe("running");
  return installed.id;
}

function requireApi(id: string) {
  const api = harness.pluginService.getApi(id);
  if (api === undefined) throw new Error("Fixture plugin is not running");
  return api;
}

async function issuedCallerToken(): Promise<string> {
  observedSdkToken = null;
  await expect(
    requireApi(callerId).sdk.plugins.callRpc({
      pluginId: calleeId,
      method: "probe",
      input: null,
      outputSchema: callerSchema,
    }),
  ).resolves.toEqual({ kind: "plugin", pluginId: callerId });
  return z.string().min(1).parse(observedSdkToken);
}

function requestCli(body: unknown, token?: string) {
  return harness.app.request(`${baseUrl}/api/v1/plugins/${calleeId}/cli`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { [callerHeader]: token }),
    },
    body: JSON.stringify(body),
  });
}

async function successfulPayload(response: Response) {
  expect(response.status).toBe(200);
  const result = resultSchema.parse(await response.json());
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  return payloadSchema.parse(JSON.parse(result.stdout));
}

beforeEach(async () => {
  harness = await createTestAppHarness();
  harness.pluginService.bindSdk({ baseUrl });
  calleeId = await installEmptyPlugin("cli-principal-callee");
  callerId = await installEmptyPlugin("cli-principal-caller");
  cliCalls = 0;
  observedSdkToken = null;
  requireApi(calleeId).cli.register({
    name: "cli-principal-callee",
    summary: "Inspect the actual forwarded CLI context",
    run(argv, ctx) {
      cliCalls++;
      const { signal, ...forwarded } = ctx;
      return {
        exitCode: 0,
        stdout: JSON.stringify({ argv, ctx: forwarded, signalAborted: signal?.aborted }),
      };
    },
  });
  requireApi(calleeId).rpc.register(
    defineRpcContract({ probe: { input: z.null(), output: callerSchema } }),
    { probe: (_input, context) => context.experimental_caller },
  );
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== baseUrl)
      throw new Error("Unexpected external request in caller fixture");
    if (new URL(request.url).pathname.endsWith(`/plugins/${calleeId}/rpc/probe`))
      observedSdkToken = request.headers.get(callerHeader);
    return harness.app.request(request);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await harness.cleanup();
});

it("classifies ordinary CLI requests as client and ignores a body-supplied caller", async () => {
  const input = {
    argv: ["inspect", "--json"],
    cwd: "/tmp/cli-principal-fixture",
    threadId: "fixture-thread",
    projectId: "fixture-project",
  };
  for (const body of [input, { ...input, experimental_caller: { kind: "plugin", pluginId: "body-only" } }]) {
    const payload = await successfulPayload(await requestCli(body));
    expect(payload).toEqual({
      argv: input.argv,
      ctx: {
        cwd: input.cwd,
        threadId: input.threadId,
        projectId: input.projectId,
        experimental_caller: { kind: "client" },
      },
      signalAborted: false,
    });
  }
  expect(cliCalls).toBe(2);
});

it("preserves a real SDK plugin caller through CLI forwarding despite a client body override", async () => {
  const token = await issuedCallerToken();
  const payload = await successfulPayload(await requestCli({
    argv: ["inspect"],
    experimental_caller: { kind: "client" },
  }, token));
  expect(payload).toEqual({
    argv: ["inspect"],
    ctx: { experimental_caller: { kind: "plugin", pluginId: callerId } },
    signalAborted: false,
  });
  expect(cliCalls).toBe(1);
});

it("rejects an invalid caller token before CLI invocation or body handling", async () => {
  const response = await requestCli({ argv: ["inspect"] }, "not-an-issued-caller-token");
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    ok: false,
    error: "the x-bb-plugin-caller token isn't a running plugin's caller token",
  });
  expect(cliCalls).toBe(0);
  const malformed = await harness.app.request(`${baseUrl}/api/v1/plugins/${calleeId}/cli`, {
    method: "POST",
    headers: { "content-type": "application/json", [callerHeader]: "not-an-issued-caller-token" },
    body: "{",
  });
  expect(malformed.status).toBe(403);
  expect(cliCalls).toBe(0);
});

it("rejects a revoked caller token with zero CLI effects and accepts its fresh generation", async () => {
  const token = await issuedCallerToken();
  await harness.pluginService.reload(callerId);
  const stale = await requestCli({ argv: ["inspect"] }, token);
  expect(stale.status).toBe(403);
  expect(cliCalls).toBe(0);
  const freshToken = await issuedCallerToken();
  expect(freshToken).not.toBe(token);
  const fresh = await successfulPayload(await requestCli({ argv: ["inspect"] }, freshToken));
  expect(fresh.ctx.experimental_caller).toEqual({ kind: "plugin", pluginId: callerId });
  expect(cliCalls).toBe(1);
});
