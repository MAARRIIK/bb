import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { CodexAccountProfileRegistry } from "./account-profiles.js";
import { CodexProfileSignInBridge } from "./account-profile-sign-in-bridge.js";
import { CodexProfileSignInManager } from "./account-profile-sign-in.js";

const protocolRoot = new URL(
  "../../../../packages/provider-bridge-protocol/",
  import.meta.url,
);
const tsx = createRequire(new URL("package.json", protocolRoot)).resolve("tsx");
const bridgeModule = fileURLToPath(new URL("./bridge.ts", import.meta.url));
const CODE = "BRIDGE-DEVICE-CODE-SENTINEL";
const SECRET = "BRIDGE-RAW-SECRET-SENTINEL";
const PREFIX = "provider/account/profiles/sign-in/";
const responseSchema = z.object({
  id: z.number(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
let root: string;
let dataDir: string;
let scriptPath: string;
let fakePath: string;
let nativeLog: string;
const workers: Worker[] = [];
let seedRegistry: Promise<CodexAccountProfileRegistry> | null = null;
const fake = String.raw`
const fs=require('node:fs'),path=require('node:path'),rl=require('node:readline');
const cfg=()=>JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
const log=value=>fs.appendFileSync(cfg().log,JSON.stringify(value)+'\n');
const result=(id,value)=>send({id,result:value});
let started=false,done=false;
log({kind:'launch',pid:process.pid,home:process.env.CODEX_HOME});
const interval=setInterval(()=>{if(started&&cfg().exit)process.exit(7);if(started&&cfg().complete&&!done){done=true;fs.writeFileSync(path.join(process.env.CODEX_HOME,'auth.json'),'FAKE-NATIVE-AUTH');send({method:'account/login/completed',params:{loginId:'login',success:true}});}},10);
rl.createInterface({input:process.stdin}).on('line',line=>{
 const {id,method}=JSON.parse(line);log({kind:'request',method});if(id===undefined)return;
 if(method==='initialize')return result(id,{userAgent:'bb-profile-sign-in/0.178.0 (Linux; x86_64) unknown (bb-profile-sign-in; 1)'});
 if(method==='config/read')return result(id,{config:{cli_auth_credentials_store:'file',forced_login_method:'chatgpt',model_provider:'openai',chatgpt_base_url:'https://chatgpt.com/backend-api',openai_base_url:'https://chatgpt.com/backend-api/codex',model_providers:{}}});
 if(method==='configRequirements/read')return result(id,{requirements:null});
 if(method==='account/login/start'){
  started=true;
  if(cfg().noise){process.stderr.write(cfg().secret+'\n');process.stdout.write(cfg().secret+' fragment\n');send({id:900000,result:{userCode:cfg().code}});}
  if(cfg().error)return send({id,error:{message:cfg().secret,data:{verificationUrl:'https://secret.invalid/'+cfg().secret}}});
  const reply=()=>result(id,{type:'chatgpt',loginId:'login',authUrl:'https://auth.openai.com/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann&response_type=code&code_challenge_method=S256&state=state_for_testing_123&code_challenge=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback'});
  if(cfg().holdStart){const timer=setInterval(()=>{if(!cfg().holdStart){clearInterval(timer);reply();}},10);}else reply();return;
 }
 if(method==='account/login/cancel')return result(id,{status:'canceled'});
 result(id,{});
}).on('close',()=>{clearInterval(interval);process.exit(0);});
`;
async function settings(extra: Record<string, unknown> = {}) {
  await writeFile(
    scriptPath,
    JSON.stringify({ log: nativeLog, code: CODE, secret: SECRET, ...extra }),
  );
}
async function logs() {
  try {
    return (await readFile(nativeLog, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) =>
        z
          .object({
            kind: z.string(),
            method: z.string().optional(),
            home: z.string().optional(),
            pid: z.number().optional(),
          })
          .parse(JSON.parse(line)),
      );
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return [];
    throw error;
  }
}
class Worker {
  readonly child: ChildProcessWithoutNullStreams;
  readonly responses = new Map<number, z.infer<typeof responseSchema>>();
  stdout = "";
  stderr = "";
  private next = 1;
  readonly closed: Promise<number | null>;
  constructor(
    auth: boolean,
    readonly record: string,
    scope: { hostId: string; hostSessionId: string } | null = {
      hostId: "host-a",
      hostSessionId: "enrollment-a",
    },
  ) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      BB_CODEX_BRIDGE_APP_SERVER_COMMAND: process.execPath,
      BB_CODEX_BRIDGE_APP_SERVER_ARGS: JSON.stringify([fakePath, scriptPath]),
      BB_PROVIDER_BRIDGE_RECORD_DIR: record,
      CODEX_HOME: join(root, "ambient-home-never-used"),
    };
    for (const key of [
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
      "CODEX_ACCESS_TOKEN",
      "OPENAI_BASE_URL",
      "CODEX_OPENAI_BASE_URL",
      "CODEX_POOL_AUTH_TOKEN",
      "BB_ACCOUNT_POOL_PARENT_URL",
      "BB_ACCOUNT_POOL_PARENT_TOKEN",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "http_proxy",
      "https_proxy",
      "all_proxy",
      "NODE_EXTRA_CA_CERTS",
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
    ])
      env[key] = "";
    const args = [
      "--conditions=source",
      "--import",
      tsx,
      fileURLToPath(
        new URL(
          auth
            ? "src/auth-bridge-worker-entry.ts"
            : "src/bridge-worker-entry.ts",
          protocolRoot,
        ),
      ),
      bridgeModule,
      "provider-codex",
      dataDir,
    ];
    if (auth && scope !== null) args.push(JSON.stringify(scope));
    this.child = spawn(process.execPath, args, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let pending = "";
    this.child.stdout.on("data", (chunk) => {
      this.stdout += String(chunk);
      pending += String(chunk);
      for (;;) {
        const index = pending.indexOf("\n");
        if (index < 0) break;
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        const parsed = responseSchema.safeParse(JSON.parse(line));
        if (parsed.success) this.responses.set(parsed.data.id, parsed.data);
      }
    });
    this.child.stderr.on("data", (chunk) => {
      this.stderr += String(chunk);
    });
    this.closed = new Promise((resolve) => this.child.once("close", resolve));
    workers.push(this);
  }
  send(method: string, params: object) {
    const id = this.next++;
    this.child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
    );
    return id;
  }
  async reply(id: number) {
    await vi.waitFor(
      () => expect(this.responses.has(id), this.stderr).toBe(true),
      { timeout: 10000 },
    );
    const value = this.responses.get(id);
    if (value === undefined) throw new Error("Missing fake worker response");
    return value;
  }
  request(method: string, params: object) {
    return this.reply(this.send(method, params));
  }
  async close() {
    if (this.child.exitCode !== null) return;
    this.child.stdin.end();
    await this.closed;
  }
}
async function records(path: string): Promise<string> {
  let out = "";
  try {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const p = join(path, entry.name);
      out += entry.isDirectory() ? await records(p) : await readFile(p, "utf8");
    }
  } catch (error) {
    if (
      !(
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      )
    )
      throw error;
  }
  return out;
}
async function seed() {
  seedRegistry ??= CodexAccountProfileRegistry.open(dataDir);
  return (await seedRegistry).createProfile();
}
async function admission(worker: Worker, profileId: string) {
  const context = await worker.request(PREFIX + "context", {
    providerId: "codex",
    profileId,
  });
  expect(context.error).toBeUndefined();
  const data = z
    .object({ bridgeEpoch: z.string().uuid(), profileFingerprint: z.string() })
    .parse(context.result);
  return {
    hostId: "host-a",
    hostSessionId: "enrollment-a",
    providerId: "codex" as const,
    profileId,
    ...data,
    runId: "signin_" + randomUUID(),
    generation: 1,
    deadlineAt: Date.now() + 300000,
  };
}
beforeEach(async () => {
  seedRegistry = null;
  root = await realpath(await mkdtemp(join(tmpdir(), "bb-auth-codex-bridge-")));
  dataDir = join(root, "data");
  await mkdir(dataDir);
  scriptPath = join(root, "script.json");
  fakePath = join(root, "fake-auth.cjs");
  nativeLog = join(root, "native.jsonl");
  await writeFile(fakePath, fake);
  await settings();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(workers.splice(0).map((worker) => worker.close()));
  await rm(root, { recursive: true, force: true });
});

it("rejects every auth method in the real normal worker before registry or native effects", async () => {
  const worker = new Worker(false, join(root, "record"));
  for (const method of ["context", "start", "status", "cancel"])
    expect(
      (
        await worker.request(PREFIX + method, {
          providerId: "codex",
          profileId: "profile_" + randomUUID(),
          authWorker: true,
          home: SECRET,
          env: { CODEX_HOME: SECRET },
        })
      ).error,
    ).toBeDefined();
  expect(await readdir(dataDir)).toEqual([]);
  expect(await logs()).toEqual([]);
  await worker.close();
});

it("rejects missing trusted startup scope before invoking helper effects", async () => {
  let effects = 0;
  const helper = new CodexProfileSignInBridge({
    isAuthWorker: () => true,
    startup: () => ({ dataDir, tempDir: root, env: {}, host: undefined }),
    resolveLaunch: () => {
      effects += 1;
      throw new Error(SECRET);
    },
    recordMetadata: () => {},
  });
  await expect(
    helper.request("provider/account/profiles/sign-in/context", {
      providerId: "codex",
      profileId: "profile_" + randomUUID(),
    }),
  ).rejects.toThrow("unavailable");
  expect(effects).toBe(0);
  expect(await readdir(dataDir)).toEqual([]);
  await helper.close();
});

it("runs the actual auth worker/provider bridge for three private profiles and replays without respawn", async () => {
  const profiles = await Promise.all([seed(), seed(), seed()]);
  const worker = new Worker(true, join(root, "record"));
  for (const { profileId } of profiles) {
    const a = await admission(worker, profileId);
    const first = await worker.request(PREFIX + "start", a);
    expect(first.error).toBeUndefined();
    expect(
      z
        .object({
          state: z.literal("waiting"),
          prompt: z.object({
            kind: z.literal("browser"),
            verificationUrl: z.literal(
              "https://auth.openai.com/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann&response_type=code&code_challenge_method=S256&state=state_for_testing_123&code_challenge=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback",
            ),
          }),
        })
        .parse(first.result).state,
    ).toBe("waiting");
    expect((await worker.request(PREFIX + "start", a)).result).toEqual(
      first.result,
    );
    await settings({ complete: true });
    await vi.waitFor(async () =>
      expect(
        z
          .object({ state: z.string() })
          .parse((await worker.request(PREFIX + "status", a)).result).state,
      ).toBe("awaiting_capture"),
    );
    await settings();
  }
  const native = await logs();
  expect(native.filter((v) => v.method === "account/login/start")).toHaveLength(
    3,
  );
  expect(
    new Set(native.filter((v) => v.kind === "launch").map((v) => v.home)).size,
  ).toBe(3);
  await worker.close();
  const recording = await records(worker.record);
  expect(recording).not.toContain(CODE);
  expect(recording).not.toContain(SECRET);
  for (const direction of [
    "runtime→bridge",
    "bridge→runtime",
    "bridge→provider",
    "provider→bridge",
  ])
    expect(recording).toContain(direction);
}, 30000);

it("rejects forged scope/epoch/fingerprint and caller path/env before native login", async () => {
  const { profileId } = await seed();
  const worker = new Worker(true, join(root, "record"));
  const a = await admission(worker, profileId);
  for (const fields of [
    { hostId: "other-host" },
    { hostSessionId: "other-enrollment" },
    { bridgeEpoch: randomUUID() },
    { env: { CODEX_HOME: SECRET } },
    { cwd: SECRET },
  ])
    expect(
      (await worker.request(PREFIX + "start", { ...a, ...fields })).error,
    ).toBeDefined();
  const wrongFingerprint = await worker.request(PREFIX + "start", {
    ...a,
    profileFingerprint: createHash("sha256").update("wrong").digest("hex"),
  });
  expect(
    z.object({ state: z.literal("failed") }).parse(wrongFingerprint.result)
      .state,
  ).toBe("failed");
  expect(await logs()).toEqual([]);
  await worker.close();
});

it("cancels a pending actual worker start before loginId and closes its exact native child", async () => {
  await settings({ holdStart: true });
  const { profileId } = await seed();
  const worker = new Worker(true, join(root, "record"));
  const a = await admission(worker, profileId);
  const start = worker.send(PREFIX + "start", a);
  await vi.waitFor(async () =>
    expect((await logs()).some((v) => v.method === "account/login/start")).toBe(
      true,
    ),
  );
  const result = await worker.request(PREFIX + "cancel", a);
  expect(
    z
      .object({ state: z.literal("cancelled"), quiescent: z.literal(true) })
      .parse(result.result).state,
  ).toBe("cancelled");
  expect(
    z
      .object({ state: z.literal("cancelled") })
      .parse((await worker.reply(start)).result).state,
  ).toBe("cancelled");
  await worker.close();
  for (const launch of (await logs()).filter((v) => v.kind === "launch")) {
    const pid = launch.pid;
    if (pid === undefined) throw new Error("Missing fake pid");
    expect(() => process.kill(pid, 0)).toThrow();
  }
});

it("rejects an old epoch after actual auth worker restart without another native login", async () => {
  const { profileId } = await seed();
  const first = new Worker(true, join(root, "record-a"));
  const a = await admission(first, profileId);
  await first.request(PREFIX + "start", a);
  await first.close();
  const second = new Worker(true, join(root, "record-b"));
  expect((await second.request(PREFIX + "start", a)).error).toBeDefined();
  expect(
    (await logs()).filter((v) => v.method === "account/login/start"),
  ).toHaveLength(1);
  await second.close();
});

it.each([true, false])(
  "keeps native errors/stderr/fragments secret through actual auth worker recording=%s",
  async (recording) => {
    await settings({ error: true, noise: true });
    const { profileId } = await seed();
    const worker = new Worker(true, recording ? join(root, "record") : "");
    const a = await admission(worker, profileId);
    const failed = await worker.request(PREFIX + "start", a);
    expect(
      z.object({ state: z.literal("failed") }).parse(failed.result).state,
    ).toBe("failed");
    await worker.close();
    for (const output of [
      worker.stdout,
      worker.stderr,
      recording ? await records(worker.record) : "",
    ]) {
      expect(output).not.toContain(CODE);
      expect(output).not.toContain(SECRET);
      expect(output).not.toContain("secret.invalid");
    }
  },
);

it("refuses an actual auth worker missing bootstrap host scope before module/registry/native effects", async () => {
  const worker = new Worker(true, join(root, "record"), null);
  expect(await worker.closed).not.toBe(0);
  expect(await readdir(dataDir)).toEqual([]);
  expect(await logs()).toEqual([]);
});

it.each(["expired", "interrupted"])(
  "validates actual manager %s view through the core-owned raw view schema",
  async (state) => {
    const { profileId } = await seed();
    const worker = new Worker(true, join(root, "record"));
    const a = await admission(worker, profileId);
    if (state === "expired") a.deadlineAt = Date.now() + 250;
    expect((await worker.request(PREFIX + "start", a)).error).toBeUndefined();
    if (state === "interrupted") await settings({ exit: true });
    await vi.waitFor(
      async () =>
        expect(
          z
            .object({ state: z.string() })
            .parse((await worker.request(PREFIX + "status", a)).result).state,
        ).toBe(state),
      { timeout: 5000 },
    );
    await worker.close();
  },
);

it("rejects a producer view with an unknown secret field before the private response boundary", async () => {
  const { profileId } = await seed();
  const leaky = {
    runId: "run",
    generation: 1,
    bridgeEpoch: "12345678-1234-4123-8123-123456789abc",
    profileId,
    deadlineAt: Date.now() + 300000,
    state: "cancelled" as const,
    quiescent: true,
    token: SECRET,
  };
  const patched = vi
    .spyOn(CodexProfileSignInManager.prototype, "status")
    .mockResolvedValue(leaky);
  const helper = new CodexProfileSignInBridge({
    isAuthWorker: () => true,
    startup: () => ({
      dataDir,
      tempDir: root,
      host: { hostId: "host-a", hostSessionId: "enrollment-a" },
      env: {},
    }),
    resolveLaunch: () => ({ command: process.execPath, args: [] }),
    recordMetadata: () => {},
  });
  const request = helper.request("provider/account/profiles/sign-in/status", {
    hostId: "host-a",
    hostSessionId: "enrollment-a",
    providerId: "codex",
    profileId,
    profileFingerprint: "a".repeat(64),
    runId: "run",
    generation: 1,
    bridgeEpoch: leaky.bridgeEpoch,
    deadlineAt: leaky.deadlineAt,
  });
  await expect(request).rejects.toThrow("Codex profile sign-in unavailable");
  await helper.close();
  patched.mockRestore();
});
