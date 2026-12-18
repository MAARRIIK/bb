import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { CodexAccountProfileRegistry } from "./account-profiles.js";
import {
  CodexProfileSignInManager,
  createCodexProfileSignInNativeFactory,
  type CodexProfileSignInAdmission,
} from "./account-profile-sign-in.js";
import {
  createCodexAuthAppServerConnection,
  type CodexAuthProcessMetadata,
} from "./app-server-connection.js";

let root: string;
let dataDir: string;
let scriptPath: string;
let fixturePath: string;
let logPath: string;
let currentHome: string;
let registry: CodexAccountProfileRegistry;
let manager: CodexProfileSignInManager;
let metadata: CodexAuthProcessMetadata[];
const children: ReturnType<typeof createCodexAuthAppServerConnection>[] = [];
const managers: CodexProfileSignInManager[] = [];
const CODE = "SIGNIN-CODE-SENTINEL";
const URL_VALUE =
  "https://auth.example.invalid/device?sentinel=SIGNIN-URL-SENTINEL";
const SECRET = "SIGNIN-ERROR-TOKEN-SENTINEL";
const fixture = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const scriptPath = process.argv[2];
const cfg = () => JSON.parse(fs.readFileSync(scriptPath, 'utf8'));
const log = (value) => fs.appendFileSync(cfg().logPath, JSON.stringify(value)+'\n');
const send = (value) => process.stdout.write(JSON.stringify(value)+'\n');
const result = (id, value) => send({id, result:value});
const home = process.env.CODEX_HOME;
let requested = false;
let completed = false;
log({kind:'launch', home, args:process.argv.slice(3), pid:process.pid,blankProxy:process.env.HTTPS_PROXY===''&&process.env.HTTP_PROXY===''&&process.env.ALL_PROXY==='',blankCa:process.env.NODE_EXTRA_CA_CERTS===''&&process.env.SSL_CERT_FILE===''&&process.env.SSL_CERT_DIR===''});
function complete(loginId, success=true) {
  if(success && cfg().writeAuth !== false) fs.writeFileSync(path.join(home,'auth.json'), JSON.stringify({testProfile:home, nativeToken:'PRIVATE-AUTH-SENTINEL'}));
  send({method:'account/login/completed',params:{loginId,success,error:success?null:cfg().secret}});log({kind:'completed'});
}
function release(flag, action) {
  if(!cfg()[flag]) return action();
  log({kind:'held',flag});
  const interval=setInterval(()=>{if(!cfg()[flag]) {clearInterval(interval);action();}},10);
}
function noise() {
  process.stderr.write(cfg().secret+' stderr\n');
  process.stdout.write(cfg().secret+' malformed fragment\n');
  send({id:999999,result:{userCode:cfg().code,verificationUrl:cfg().url,error:cfg().secret}});
  send({method:cfg().secret,params:{userCode:cfg().code,verificationUrl:cfg().url}});
}
const interval=setInterval(()=>{
  if(requested && cfg().complete && !completed) {completed=true;complete(cfg().loginId??'native-login');}
},10);
readline.createInterface({input:process.stdin}).on('line',(line)=>{
  const request=JSON.parse(line);const {id,method,params}=request;
  log({kind:'request',method,...(method==='account/login/cancel'?{loginId:params.loginId}:{})});
  if(id===undefined) return;
  if(method==='initialize') return result(id,{userAgent:cfg().agent??'codex/'+(cfg().version??'0.174.0')});
  if(method==='config/read') {if(cfg().preAuthComplete) send({method:'account/login/completed',params:{loginId:'native-login',success:true}});return release('holdConfig',()=>result(id,{config:{
    cli_auth_credentials_store:cfg().store??'file',forced_login_method:'chatgpt',model_provider:'openai',chatgpt_base_url:'https://chatgpt.com/backend-api',
    openai_base_url:cfg().endpoint??'https://chatgpt.com/backend-api/codex',model_providers:cfg().providers??{}
  }}));}
  if(method==='configRequirements/read') return result(id,{requirements:cfg().policy??null});
  if(method==='account/logout') {
    if(!cfg().keepAuth) fs.rmSync(path.join(home,'auth.json'),{force:true});
    return release('holdLogout',()=>result(id,{}));
  }
  if(method==='account/read') return result(id,{account:cfg().stillAuthenticated?{type:'chatgpt'}:null,userId:null});
  if(method==='account/login/start') {
    requested=true;
    if(cfg().noise) noise();
    if(cfg().foreign) {send({method:'account/login/completed',params:{loginId:'foreign-login',success:true}});send({method:'account/login/completed',params:{loginId:null,success:true}});send({method:'account/updated',params:{authMode:'chatgpt'}});}
    if(cfg().early) {completed=true;complete(cfg().loginId??'native-login');}
    if(cfg().unsafeRequest) send({id:cfg().secret,method:'item/commandExecution/requestApproval',params:{command:cfg().secret}});
    if(cfg().startError) return send({id,error:{code:cfg().secret,message:cfg().secret,data:{authUrl:cfg().url,userCode:cfg().code}}});
    return release('holdStart',()=>result(id,{type:cfg().responseType??'chatgpt',loginId:cfg().loginId??'native-login',authUrl:cfg().url}));
  }
  if(method==='account/login/cancel') return release('holdCancel',()=>{if(cfg().noise) noise();result(id,{status:cfg().notFound?'notFound':'canceled'});});
  result(id,{});
}).on('close',()=>{clearInterval(interval);process.exit(0);});
`;
async function settings(extra: Record<string, unknown> = {}) {
  await writeFile(
    scriptPath,
    JSON.stringify({
      logPath,
      code: CODE,
      url: URL_VALUE,
      secret: SECRET,
      ...extra,
    }),
  );
}
async function logs() {
  try {
    return (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) =>
        z
          .object({
            kind: z.string(),
            method: z.string().optional(),
            home: z.string().optional(),
            loginId: z.string().optional(),
            flag: z.string().optional(),
            args: z.array(z.string()).optional(),
            blankProxy: z.boolean().optional(),
            blankCa: z.boolean().optional(),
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
function makeManager(
  now: () => number = () => Date.now(),
  recordMetadata: (event: CodexAuthProcessMetadata) => void | Promise<void> = (
    event,
  ) => {
    metadata.push(event);
  },
) {
  const native = createCodexProfileSignInNativeFactory({
    command: process.execPath,
    args: [fixturePath, scriptPath],
    maintenanceCwd: root,
    env: { PATH: process.env.PATH, HOME: currentHome },
    recordMetadata,
  });
  const value = new CodexProfileSignInManager({
    registry,
    hostId: "host-a",
    hostSessionId: "enrollment-a",
    now,
    verifyVerificationUrl: (url) =>
      url.origin === "https://auth.example.invalid" &&
      url.pathname === "/device",
    factory: {
      create(args) {
        const child = native.create(args);
        children.push(child);
        return child;
      },
    },
  });
  managers.push(value);
  return value;
}
async function admission(
  profileId: string,
  generation = 1,
  operation?: "logout",
): Promise<CodexProfileSignInAdmission> {
  const context = await manager.context(profileId, operation);
  return {
    ...(operation ? { operation } : {}),
    hostId: "host-a",
    hostSessionId: "enrollment-a",
    providerId: "codex",
    profileId,
    ...context,
    runId: "signin_" + randomUUID(),
    generation,
    deadlineAt: Date.now() + 300_000,
  };
}
async function profile() {
  return registry.createProfile();
}
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bb-profile-sign-in-")));
  dataDir = join(root, "data");
  await mkdir(dataDir);
  currentHome = join(root, "current");
  await mkdir(currentHome);
  await writeFile(join(currentHome, "auth.json"), "CURRENT-UNTOUCHED");
  scriptPath = join(root, "script.json");
  logPath = join(root, "native-metadata.jsonl");
  fixturePath = join(root, "fake-auth.cjs");
  await writeFile(fixturePath, fixture);
  await settings();
  registry = await CodexAccountProfileRegistry.open(dataDir);
  metadata = [];
  manager = makeManager();
});
afterEach(async () => {
  await Promise.all(managers.splice(0).map((value) => value.close()));
  await Promise.all(children.splice(0).map((child) => child.kill()));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("writes native auth only into each of exactly three registered homes and leaves owner capture separate", async () => {
  const profiles = await Promise.all([profile(), profile(), profile()]);
  for (const entry of profiles) {
    const a = await admission(entry.profileId);
    const view = await manager.start(a);
    expect(view.state).toBe("waiting");
    expect(view.prompt).toEqual({
      kind: "browser",
      verificationUrl: URL_VALUE,
    });
    await settings({ complete: true });
    await vi.waitFor(async () =>
      expect((await manager.status(a)).state).toBe("awaiting_capture"),
    );
    const home = await registry.resolve(entry.profileId);
    expect(
      JSON.parse(await readFile(join(home.canonicalHome, "auth.json"), "utf8")),
    ).toMatchObject({ testProfile: home.canonicalHome });
    await home.assertUnclaimed();
    await settings();
  }
  expect(
    new Set(
      (await logs())
        .filter((value) => value.kind === "launch")
        .map((value) => value.home),
    ).size,
  ).toBe(3);
  for (const launch of (await logs()).filter(
    (value) => value.kind === "launch",
  )) {
    expect(launch.blankProxy).toBe(true);
    expect(launch.blankCa).toBe(true);
    expect(launch.args).toContain('cli_auth_credentials_store="file"');
    expect(launch.args).toContain('forced_login_method="chatgpt"');
    expect(launch.args).toContain(
      'openai_base_url="https://chatgpt.com/backend-api/codex"',
    );
  }
  expect(await readFile(join(currentHome, "auth.json"), "utf8")).toBe(
    "CURRENT-UNTOUCHED",
  );
  expect(
    await readdir(join(dataDir, "account-profiles", "v1", "owners")),
  ).toEqual([]);
});

it("reserves one run synchronously, replays its exact tuple, and fences old generations and changed tuples", async () => {
  const entry = await profile();
  const a = await admission(entry.profileId);
  const [first, replay] = await Promise.all([
    manager.start(a),
    manager.start(a),
  ]);
  expect(first).toEqual(replay);
  expect(
    (await logs()).filter((v) => v.method === "account/login/start"),
  ).toHaveLength(1);
  expect(() => manager.start({ ...a, deadlineAt: a.deadlineAt + 1 })).toThrow(
    "conflict",
  );
  await manager.cancel(a);
  const b = { ...a, runId: "signin_" + randomUUID(), generation: 2 };
  expect((await manager.start(b)).state).toBe("waiting");
  expect((await manager.cancel(a)).state).toBe("cancelled");
  expect((await manager.status(b)).state).toBe("waiting");
  expect(() => manager.start({ ...a, runId: "different-old-run" })).toThrow(
    "conflict",
  );
});

it("rejects a lost bridge epoch, host/enrollment mismatch and extra caller path/env without creating a child", async () => {
  const entry = await profile();
  const a = await admission(entry.profileId);
  const replacement = makeManager();
  expect(() => replacement.start(a)).toThrow("interrupted");
  expect(() => manager.start({ ...a, hostId: "other-host" })).toThrow(
    "interrupted",
  );
  expect(() =>
    manager.start({ ...a, hostSessionId: "other-enrollment" }),
  ).toThrow("interrupted");
  const forged = { ...a, home: currentHome, env: { CODEX_HOME: currentHome } };
  expect(() => manager.start(forged)).toThrow("invalid");
  expect(await logs()).toEqual([]);
});

it.each(["auth", "symlink"])(
  "refuses an already %s profile before any native process",
  async (kind) => {
    const entry = await profile();
    const home = await registry.resolve(entry.profileId);
    if (kind === "auth")
      await writeFile(join(home.canonicalHome, "auth.json"), "existing");
    else
      await symlink(
        join(root, "missing-auth"),
        join(home.canonicalHome, "auth.json"),
      );
    await expect(manager.context(entry.profileId)).rejects.toThrow(
      "profile_unavailable",
    );
    expect(await logs()).toEqual([]);
  },
);

it.each(["revoke", "owner", "inode", "auth"])(
  "rechecks %s after held configuration and never begins login",
  async (kind) => {
    await settings({ holdConfig: true });
    const entry = await profile();
    const a = await admission(entry.profileId);
    const pending = manager.start(a);
    await vi.waitFor(async () =>
      expect((await logs()).some((v) => v.flag === "holdConfig")).toBe(true),
    );
    const resolved = await registry.resolve(entry.profileId);
    if (kind === "revoke") await registry.revoke(entry.profileId);
    else if (kind === "owner")
      await resolved.bindProvedOwner({ accountId: "account", userId: "owner" });
    else if (kind === "auth")
      await writeFile(
        join(resolved.canonicalHome, "auth.json"),
        "unexpected-native-auth",
      );
    else {
      await rename(resolved.canonicalHome, resolved.canonicalHome + "-old");
      await mkdir(resolved.canonicalHome);
    }
    await settings();
    expect((await pending).state).toBe("failed");
    expect(
      (await logs()).filter((v) => v.method === "account/login/start"),
    ).toEqual([]);
  },
);

it("correlates early exact completion and ignores foreign/null completion and account-updated", async () => {
  await settings({ early: true });
  const first = await profile();
  const a = await admission(first.profileId);
  expect((await manager.start(a)).state).toBe("awaiting_capture");
  await settings({ foreign: true });
  const second = await profile();
  const b = await admission(second.profileId);
  expect((await manager.start(b)).state).toBe("waiting");
  expect((await manager.status(b)).state).toBe("waiting");
});

it("cancels before native loginId without publishing a late prompt and awaits actual child closure", async () => {
  await settings({ holdStart: true });
  const entry = await profile();
  const a = await admission(entry.profileId);
  const pending = manager.start(a);
  await vi.waitFor(async () =>
    expect((await logs()).some((v) => v.flag === "holdStart")).toBe(true),
  );
  const cancelled = await manager.cancel(a);
  expect(cancelled.state).toBe("cancelled");
  expect(cancelled.quiescent).toBe(true);
  expect(cancelled.prompt).toBeUndefined();
  expect((await pending).state).toBe("cancelled");
  expect((await logs()).some((v) => v.method === "account/login/cancel")).toBe(
    false,
  );
});

it("sends exact native cancel, treats notFound only as a reply and still awaits close", async () => {
  await settings({ notFound: true });
  const entry = await profile();
  const a = await admission(entry.profileId);
  await manager.start(a);
  expect((await manager.cancel(a)).quiescent).toBe(true);
  expect(
    (await logs()).filter((v) => v.method === "account/login/cancel"),
  ).toMatchObject([{ loginId: "native-login" }]);
});

it.each(["0.174.0", "0.175.0", "0.178.0", "0.179.0", "0.180.1", "1.0.0"])(
  "accepts compatible CLI %s after checking the effective configuration",
  async (version) => {
    await settings({
      agent: "bb-profile-sign-in/" + version + " (Linux; x86_64)",
      policy: {
        allowedLoginMethods: ["chatgpt", "future-method"],
        cliAuthCredentialsStore: "file",
        modelProvider: "openai",
        modelProviders: null,
        chatgptBaseUrl: null,
      },
    });
    const entry = await profile(),
      a = await admission(entry.profileId);
    expect(await manager.start(a)).toMatchObject({
      state: "waiting",
      prompt: { kind: "browser", verificationUrl: URL_VALUE },
    });
    await manager.cancel(a);
  },
);

it.each([
  { version: "0.173.99" },
  { version: "0.179.0-beta.1" },
  { version: "0.180.1", store: "keyring" },
  {
    version: "0.180.1",
    policy: {
      allowedLoginMethods: ["api", "future-method"],
      cliAuthCredentialsStore: "file",
      modelProvider: "openai",
      modelProviders: null,
      chatgptBaseUrl: null,
    },
  },
  { agent: "bb-profile-sign-in/0.178.01" },
  { agent: "other/0.178.0" },
  { endpoint: "https://untrusted.invalid" },
  { providers: { openai: { base_url: "https://untrusted.invalid" } } },
  { store: "keyring" },
  {
    policy: {
      allowedLoginMethods: ["chatgpt"],
      cliAuthCredentialsStore: "file",
      modelProvider: "openai",
      modelProviders: {
        openai: { base_url: "https://required-route.invalid" },
      },
      chatgptBaseUrl: null,
    },
  },
  { responseType: "chatgptDeviceCode" },
  { url: "http://auth.example.invalid/device" },
])("fails closed for unsupported native contract %j", async (config) => {
  await settings(config);
  const entry = await profile();
  const a = await admission(entry.profileId);
  const view = await manager.start(a);
  expect(view.state).toBe("failed");
  expect(view.reason).toBe("unsupported");
  expect(view.prompt).toBeUndefined();
});

it("requires an actual auth file after native success and never fabricates an accepted owner", async () => {
  await settings({ early: true, writeAuth: false });
  const entry = await profile();
  const a = await admission(entry.profileId);
  expect((await manager.start(a)).state).toBe("failed");
  expect(
    await readdir(join(dataDir, "account-profiles", "v1", "owners")),
  ).toEqual([]);
});

it("keeps native prompt/error/stderr/unknown frames private throughout cancellation with recording enabled", async () => {
  vi.stubEnv("BB_PROVIDER_BRIDGE_RECORD_DIR", join(root, "raw-recordings"));
  await settings({ noise: true });
  const entry = await profile();
  const a = await admission(entry.profileId);
  expect((await manager.start(a)).prompt?.verificationUrl).toBe(URL_VALUE);
  await manager.cancel(a);
  expect(JSON.stringify(metadata)).not.toContain(CODE);
  expect(JSON.stringify(metadata)).not.toContain(URL_VALUE);
  expect(JSON.stringify(metadata)).not.toContain(SECRET);
  expect(metadata.some((v) => v.category === "stderr")).toBe(true);
  expect(metadata.some((v) => v.category === "unknown")).toBe(true);
  expect(
    metadata.every((v) =>
      Object.keys(v).every((key) =>
        ["direction", "category", "method"].includes(key),
      ),
    ),
  ).toBe(true);
  await expect(readdir(join(root, "raw-recordings"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await settings({ noise: true, startError: true });
  const another = await profile();
  const b = await admission(another.profileId);
  const failed = await manager.start(b);
  expect(failed.state).toBe("failed");
  expect(JSON.stringify(failed)).not.toContain(SECRET);
  expect(JSON.stringify(metadata)).not.toContain(SECRET);
});

it("denies native tool callbacks without forwarding their raw payload or starting inference", async () => {
  await settings({ unsafeRequest: true });
  const entry = await profile();
  const a = await admission(entry.profileId);
  const view = await manager.start(a);
  expect(view.state).toBe("failed");
  expect(view.reason).toBe("unsupported");
  expect(JSON.stringify(view)).not.toContain(SECRET);
  expect(
    (await logs()).some(
      (v) => v.method?.startsWith("thread/") || v.method?.startsWith("turn/"),
    ),
  ).toBe(false);
});

it("rejects pool, API and proxy transport in the trusted native constructor", () => {
  for (const env of [
    { OPENAI_API_KEY: SECRET },
    { CODEX_POOL_AUTH_TOKEN: SECRET },
    { HTTPS_PROXY: "http://proxy.invalid" },
  ])
    expect(() =>
      createCodexProfileSignInNativeFactory({
        command: process.execPath,
        args: [],
        maintenanceCwd: root,
        env,
        recordMetadata: () => {},
      }),
    ).toThrow("unsupported");
});

it("ignores exact completion before login was requested", async () => {
  await settings({ preAuthComplete: true });
  const entry = await profile();
  const a = await admission(entry.profileId);
  expect((await manager.start(a)).state).toBe("waiting");
});

it("expires an exact completion after the logical deadline even before the physical timer callback", async () => {
  let clock = Date.now();
  manager = makeManager(() => clock);
  const entry = await profile();
  const a = await admission(entry.profileId);
  await manager.start(a);
  clock = a.deadlineAt + 1;
  await settings({ complete: true });
  await vi.waitFor(async () =>
    expect((await logs()).some((event) => event.kind === "completed")).toBe(
      true,
    ),
  );
  await vi.waitFor(() => expect(children.at(-1)?.exited).toBe(true));
  const result = await manager.status(a);
  expect(result.state).toBe("expired");
  expect(result.prompt).toBeUndefined();
});

it("consumes rejected metadata sink promises without an unhandled secret error or auth lifecycle failure", async () => {
  manager = makeManager(undefined, async () => {
    throw new Error(SECRET);
  });
  const entry = await profile();
  const a = await admission(entry.profileId);
  expect((await manager.start(a)).state).toBe("waiting");
  expect((await manager.cancel(a)).state).toBe("cancelled");
});

it("logs out only the selected registered home, retains its immutable owner and permits same-profile reauthentication", async () => {
  const a = await profile();
  const b = await profile();
  const selected = await registry.resolve(a.profileId);
  const other = await registry.resolve(b.profileId);
  const owner = { accountId: "account-a", userId: "user-a" };
  await selected.bindProvedOwner(owner);
  await writeFile(join(selected.canonicalHome, "auth.json"), "AUTH-A");
  await writeFile(join(other.canonicalHome, "auth.json"), "AUTH-B");
  const request = await admission(a.profileId, 1, "logout");
  const result = await manager.start(request);
  expect(result.state, JSON.stringify({ result, requests: await logs() })).toBe(
    "logged_out",
  );
  expect(result).toMatchObject({
    operation: "logout",
    state: "logged_out",
    quiescent: true,
  });
  expect(result.prompt).toBeUndefined();
  await selected.assertAuthAbsent();
  await selected.assertProvedOwner(owner);
  expect(await readFile(join(other.canonicalHome, "auth.json"), "utf8")).toBe(
    "AUTH-B",
  );
  expect(await readFile(join(currentHome, "auth.json"), "utf8")).toBe(
    "CURRENT-UNTOUCHED",
  );
  const count = (await logs()).length;
  expect(await manager.start(request)).toEqual(result);
  expect(await manager.status(request)).toEqual(result);
  expect((await logs()).length).toBe(count);
  expect(
    (await logs()).filter((entry) => entry.method === "account/logout"),
  ).toHaveLength(1);
  expect(children.every((child) => child.exited)).toBe(true);
  await settings({ early: true });
  const login = await admission(a.profileId, 2);
  expect((await manager.start(login)).state).toBe("awaiting_capture");
  await selected.assertProvedOwner(owner);
  await expect(
    selected.bindProvedOwner({ accountId: "account-b", userId: "user-b" }),
  ).rejects.toThrow("profile_owner_changed");
});

it.each([{ keepAuth: true }, { stillAuthenticated: true }])(
  "does not report logout success when native auth is still present: %j",
  async (settingsValue) => {
    const selected = await profile();
    const home = await registry.resolve(selected.profileId);
    await writeFile(join(home.canonicalHome, "auth.json"), "AUTH-A");
    await settings(settingsValue);
    const request = await admission(selected.profileId, 1, "logout");
    expect(await manager.start(request)).toMatchObject({
      operation: "logout",
      state: "failed",
      quiescent: true,
    });
    expect(children.every((child) => child.exited)).toBe(true);
  },
);
it("rejects a logout auth symlink before native launch and preserves the other home", async () => {
  const selected = await profile();
  const home = await registry.resolve(selected.profileId);
  await symlink(
    join(currentHome, "auth.json"),
    join(home.canonicalHome, "auth.json"),
  );
  await expect(manager.context(selected.profileId, "logout")).rejects.toThrow(
    "profile_unavailable",
  );
  expect(await logs()).toEqual([]);
  expect(await readFile(join(currentHome, "auth.json"), "utf8")).toBe(
    "CURRENT-UNTOUCHED",
  );
});
