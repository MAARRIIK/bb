import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture(source: string) {
  const root = await mkdtemp(join(tmpdir(), "bb-auth-worker-"));
  roots.push(root);
  const artifact = join(root, "artifact.mjs");
  await writeFile(artifact, source);
  return { root, artifact, record: join(root, "record") };
}
async function run(
  auth: boolean,
  source: string,
  lines: object[],
  recordingEnabled = true,
  scopeOptions: {
    authHost?: unknown;
    omitAuthHost?: boolean;
    extraNormalHost?: unknown;
  } = {},
) {
  const f = await fixture(source);
  const authHost = { hostId: randomUUID(), hostSessionId: randomUUID() };
  const authArgs = auth
    ? scopeOptions.omitAuthHost
      ? []
      : [
          JSON.stringify(
            Object.hasOwn(scopeOptions, "authHost")
              ? scopeOptions.authHost
              : authHost,
          ) ?? "null",
        ]
    : Object.hasOwn(scopeOptions, "extraNormalHost")
      ? [JSON.stringify(scopeOptions.extraNormalHost) ?? "null"]
      : [];
  const result = await new Promise<{
    stdout: string;
    stderr: string;
    code: number | null;
  }>((resolve) => {
    const child = spawn(
      process.execPath,
      [
        "--conditions=source",
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(
          new URL(
            auth ? "./auth-bridge-worker-entry.ts" : "./bridge-worker-entry.ts",
            import.meta.url,
          ),
        ),
        f.artifact,
        "auth-test",
        f.root,
        ...authArgs,
      ],
      {
        env: {
          ...process.env,
          BB_PROVIDER_BRIDGE_RECORD_DIR: recordingEnabled ? f.record : "",
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.stdin.end(
      lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
    );
    child.on("close", (code) => resolve({ stdout, stderr, code }));
  });
  let recording = "";
  if (existsSync(f.record))
    for (const scope of await readdir(f.record))
      for (const file of await readdir(join(f.record, scope)))
        recording += await readFile(join(f.record, scope, file), "utf8");
  return { ...result, ...f, recording, authHost };
}
const recorderModule = new URL(
  "./bridge-kit/bridge-recorder.ts",
  import.meta.url,
).href;

it.each([true, false])(
  "locks auth privacy with recording=%s before import for the whole worker lifetime",
  async (recording) => {
    const sentinel = randomUUID();
    const host = { hostId: randomUUID(), hostSessionId: randomUUID() };
    const source = `
    import { spawn } from 'node:child_process';
    import { internal_DO_NOT_USE_recordProviderAuthMetadata, getBridgeRecorder } from ${JSON.stringify(recorderModule)};
    const secret = ${JSON.stringify(sentinel)};
    process.stderr.write(secret.slice(0, 5)); process.stderr.write(secret.slice(5));
    process.stdout.write(secret + '\\n');
    try { Object.defineProperty(globalThis, Symbol.for('bb.providerAuthMetadataOnly'), { value: false }); } catch {}
    export const experimental_providerBridge = {
      experimental_apiVersion: 1,
      handleLine(line) {
        const request = JSON.parse(line);
        process.stdout.write(JSON.stringify({id: secret, result: secret}) + '\\n');
        process.stdout.write(JSON.stringify({id: 999999, result: secret}) + '\\n');
        process.stdout.write(JSON.stringify({method: secret, params: secret}) + '\\n');
        const response = JSON.stringify({jsonrpc:'2.0', id:request.id, result:{ok:true}}) + '\\n';
        process.stdout.write(response.slice(0, 7)); process.stdout.write(response.slice(7));
        process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:request.id, result:secret}) + '\\n');
        const child = spawn(process.execPath, ['-e', 'process.stdin.on("data", data => { process.stdout.write(data); process.stderr.write(data); });'], {stdio:['pipe','pipe','pipe']});
        getBridgeRecorder()?.recordChildIo(child, {threadId:secret});
        child.stderr.on('data', () => internal_DO_NOT_USE_recordProviderAuthMetadata({direction:'provider→bridge',category:'stderr'}));
        child.stdin.write(JSON.stringify({id: 1, method:'account/login/start', params:{userCode:secret, verificationUrl:'https://example.invalid/'+secret, accessToken:secret}})+'\\n');
        child.stdin.end();
        child.on('close', () => { process.stdout.write(secret); });
      }
    };
  `;
    const result = await run(
      true,
      source,
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "provider/account/profiles/sign-in/start",
          params: admission(host, Date.now() + 60_000, sentinel),
        },
      ],
      recording,
      { authHost: host },
    );
    expect(result.code).toBe(0);
    expect(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([{ jsonrpc: "2.0", id: 1, result: { ok: true } }]);
    expect(result.stderr).toContain("Provider auth diagnostic");
    for (const output of [result.stdout, result.stderr, result.recording])
      expect(output).not.toContain(sentinel);
    if (recording) {
      for (const direction of [
        "runtime→bridge",
        "bridge→runtime",
        "bridge→provider",
        "provider→bridge",
      ])
        expect(result.recording).toContain(direction);
      expect(result.recording).toContain("account/login/start");
    } else expect(result.recording).toBe("");
  },
);

it("rejects thread and turn requests before any artifact side effect", async () => {
  const source = `import {writeFileSync} from 'node:fs'; import {join} from 'node:path'; let root; export const experimental_providerBridge={experimental_apiVersion:1,start(c){root=c.dataDir;},handleLine(line){writeFileSync(join(root,'effect'),line);},};`;
  const result = await run(true, source, [
    { jsonrpc: "2.0", id: 1, method: "thread/start", params: {} },
    { jsonrpc: "2.0", id: 2, method: "turn/start", params: {} },
  ]);
  expect(result.code).toBe(0);
  expect(existsSync(join(result.root, "effect"))).toBe(false);
  expect(
    result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).error.message),
  ).toEqual([
    "Provider auth request rejected",
    "Provider auth request rejected",
  ]);
});

it.each(["import", "handler", "async"] as const)(
  "sanitizes %s failures without recording raw exception text",
  async (failure) => {
    const sentinel = randomUUID();
    const source =
      failure === "import"
        ? `process.stderr.write(${JSON.stringify(sentinel)}); throw new Error(${JSON.stringify(sentinel)});`
        : `export const experimental_providerBridge={experimental_apiVersion:1,handleLine(){${failure === "async" ? "void Promise.reject" : "throw new Error"}(${JSON.stringify(sentinel)});}};`;
    const result = await run(true, source, [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    ]);
    for (const output of [result.stdout, result.stderr, result.recording])
      expect(output).not.toContain(sentinel);
  },
);

it("preserves ordinary worker output and recording", async () => {
  const sentinel = randomUUID();
  const result = await run(
    false,
    `process.stderr.write(${JSON.stringify(sentinel)}); export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){process.stdout.write(line+'\\n');}};`,
    [{ id: sentinel, text: sentinel }],
  );
  expect(result.stdout).toContain(sentinel);
  expect(result.stderr).toContain(sentinel);
  expect(result.recording).toContain(sentinel);
});

it("reserves cancellation when ordinary auth requests saturate the worker", async () => {
  const source = `let seen=0;export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);if(r.method==='provider/account/profiles/sign-in/cancel')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{seen}})+'\\n');else seen++;}};`;
  const requests = Array.from({ length: 256 }, (_, index) => ({
    jsonrpc: "2.0",
    id: index + 1,
    method: "provider/account/profiles/sign-in/status",
    params: {},
  }));
  const result = await run(true, source, [
    ...requests,
    {
      jsonrpc: "2.0",
      id: 257,
      method: "provider/account/profiles/sign-in/cancel",
      params: {},
    },
  ]);
  expect(JSON.parse(result.stdout.trim())).toEqual({
    jsonrpc: "2.0",
    id: 257,
    result: { seen: 256 },
  });
});

it.each([true, false])(
  "exposes immutable bootstrap purpose auth=%s and honors only validated auth startup scope",
  async (auth) => {
    const source = `import {internal_DO_NOT_USE_isProviderAuthWorker as purpose} from ${JSON.stringify(recorderModule)};let context;try{Object.defineProperty(globalThis,Symbol.for('bb.providerAuthMetadataOnly'),{value:${!auth}});}catch{}export const experimental_providerBridge={experimental_apiVersion:1,start(c){context=c;},handleLine(line){const r=JSON.parse(line);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{auth:purpose(),host:context.internal_DO_NOT_USE_authHost??null,frozen:Object.isFrozen(context)&&Object.isFrozen(context.internal_DO_NOT_USE_authHost)}})+'\\n');}};`;
    const f = await run(
      auth,
      source,
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { authScope: { hostId: "forged", hostSessionId: "forged" } },
        },
      ],
      true,
      { extraNormalHost: { hostId: "forged", hostSessionId: "forged" } },
    );
    expect(JSON.parse(f.stdout.trim()).result).toEqual({
      auth,
      host: auth ? f.authHost : null,
      frozen: auth,
    });
  },
);

it.each([
  {},
  null,
  { hostId: "host", hostSessionId: "session", cwd: "/ignored" },
  { hostId: "https://example.invalid", hostSessionId: "session" },
])(
  "rejects invalid private startup scope before provider import",
  async (authHost) => {
    const marker = randomUUID();
    const source = `import {writeFileSync} from 'node:fs';import {join} from 'node:path';writeFileSync(join(process.argv[4],${JSON.stringify(marker)}),'effect');export const experimental_providerBridge={experimental_apiVersion:1,handleLine(){}};`;
    const f = await run(
      true,
      source,
      [{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }],
      true,
      { authHost },
    );
    expect(f.code).toBe(1);
    expect(f.stdout).toBe("");
    expect(existsSync(join(f.root, marker))).toBe(false);
  },
);

it("rejects an auth worker without private host scope before import", async () => {
  const marker = randomUUID();
  const source = `import {writeFileSync} from 'node:fs';import {join} from 'node:path';writeFileSync(join(process.argv[4],${JSON.stringify(marker)}),'effect');export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{ok:true}})+'\\n');}};`;
  const f = await run(
    true,
    source,
    [{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }],
    true,
    { omitAuthHost: true },
  );
  expect(f.code).toBe(1);
  expect(f.stdout).toBe("");
  expect(existsSync(join(f.root, marker))).toBe(false);
});

function admission(
  host: { hostId: string; hostSessionId: string },
  deadlineAt: number,
  runId = randomUUID(),
) {
  return {
    ...host,
    providerId: "codex",
    profileId: "profile_" + randomUUID(),
    profileFingerprint: "a".repeat(64),
    runId,
    generation: 1,
    bridgeEpoch: randomUUID(),
    deadlineAt,
  };
}
const syntheticAdmissionArtifact = `
import {appendFileSync} from 'node:fs';
import {join} from 'node:path';
let root;
const actualNow=Date.now.bind(Date);
export const experimental_providerBridge = {
  experimental_apiVersion:1,
  start(context){root=context.dataDir;},
  handleLine(line){
    const request=JSON.parse(line);
    if(request.method==='initialize'){
      const stopAt=request.params.blockUntil;
      if(Number.isSafeInteger(request.params.rollbackWall))Date.now=()=>request.params.rollbackWall;
      if(Number.isFinite(stopAt))while(actualNow()<stopAt){}
    }else appendFileSync(join(root,'handled'),request.method+'\\n');
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result:{ok:true}})+'\\n');
  },
};
`;
it.each([false, true])(
  "rejects a queued first start after the original deadline with artifact wall rollback=%s while preserving cleanup",
  async (rollbackWall) => {
    const host = { hostId: randomUUID(), hostSessionId: randomUUID() };
    const scope = admission(host, Date.now() + 1_000);
    const result = await run(
      true,
      syntheticAdmissionArtifact,
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            blockUntil: scope.deadlineAt + 25,
            ...(rollbackWall ? { rollbackWall: scope.deadlineAt - 1_000 } : {}),
          },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "provider/account/profiles/sign-in/start",
          params: scope,
        },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "provider/account/profiles/sign-in/status",
          params: scope,
        },
        {
          jsonrpc: "2.0",
          id: 4,
          method: "provider/account/profiles/sign-in/cancel",
          params: scope,
        },
      ],
      false,
      { authHost: host },
    );
    expect(result.code).toBe(0);
    const handled = (await readFile(join(result.root, "handled"), "utf8"))
      .trim()
      .split("\n");
    expect(handled).toEqual([
      "provider/account/profiles/sign-in/status",
      "provider/account/profiles/sign-in/cancel",
    ]);
    expect(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([
      { jsonrpc: "2.0", id: 1, result: { ok: true } },
      {
        jsonrpc: "2.0",
        id: 2,
        error: { code: -32601, message: "Provider auth request rejected" },
      },
      { jsonrpc: "2.0", id: 3, result: { ok: true } },
      { jsonrpc: "2.0", id: 4, result: { ok: true } },
    ]);
  },
);
it("forwards distinct future profile admissions and exact replay to the provider without a global start latch", async () => {
  const host = { hostId: randomUUID(), hostSessionId: randomUUID() };
  const first = admission(host, Date.now() + 60_000);
  const second = admission(host, first.deadlineAt);
  const result = await run(
    true,
    syntheticAdmissionArtifact,
    [first, second, first].map((params, index) => ({
      jsonrpc: "2.0",
      id: index + 1,
      method: "provider/account/profiles/sign-in/start",
      params,
    })),
    false,
    { authHost: host },
  );
  expect(result.code).toBe(0);
  expect(
    (await readFile(join(result.root, "handled"), "utf8")).trim().split("\n"),
  ).toEqual(Array(3).fill("provider/account/profiles/sign-in/start"));
  expect(
    result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual(
    [1, 2, 3].map((id) => ({ jsonrpc: "2.0", id, result: { ok: true } })),
  );
});
it.each(["malformed", "wrong-host", "expired"] as const)(
  "denies %s first admission before the actual artifact handler",
  async (kind) => {
    const host = { hostId: randomUUID(), hostSessionId: randomUUID() };
    const scope = admission(
      host,
      kind === "expired" ? Date.now() - 1 : Date.now() + 60_000,
    );
    const params =
      kind === "malformed"
        ? { ...scope, unexpected: true }
        : kind === "wrong-host"
          ? { ...scope, hostId: randomUUID() }
          : scope;
    const result = await run(
      true,
      syntheticAdmissionArtifact,
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "provider/account/profiles/sign-in/start",
          params,
        },
      ],
      false,
      { authHost: host },
    );
    expect(result.code).toBe(0);
    expect(existsSync(join(result.root, "handled"))).toBe(false);
    expect(JSON.parse(result.stdout.trim())).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32601, message: "Provider auth request rejected" },
    });
  },
);
