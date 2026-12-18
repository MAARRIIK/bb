import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generateKeyPair, SignJWT } from "jose";
import { Account, issuer, resource, beginLogin, type Phase } from "./auth.js";
import { listModels, streamText } from "./api.js";

const realFetch = globalThis.fetch;
const keys = await generateKeyPair("RS256");
const client = "oaiapp_test";
let dir: string, account: Account;
const attempts: Awaited<ReturnType<typeof beginLogin>>[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chatgpt-test-"));
  account = new Account(dir, async () => keys.publicKey);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const a of attempts.splice(0)) a.cancel();
  await rm(dir, { recursive: true, force: true });
});
async function start() {
  const phases: Phase[] = [];
  const a = await beginLogin(account, (p) => phases.push(p));
  attempts.push(a);
  const response = await realFetch(a.url, { redirect: "manual" });
  const authorization = new URL(response.headers.get("location")!);
  expect(authorization.origin + authorization.pathname).toBe(
    issuer + "/api/accounts/authorize",
  );
  const q = authorization.searchParams;
  const callback = new URL(q.get("redirect_uri")!);
  callback.searchParams.set("state", q.get("state")!);
  callback.searchParams.set("code", "auth-code");
  callback.searchParams.set("client_id", client);
  return { a, phases, callback, q };
}
async function token(
  nonce: string,
  sub = "user",
  scope = "chatgpt.tokens.use.direct",
  expires_in = 3600,
) {
  const id_token = await new SignJWT({
    nonce,
    email: "account@example.org",
    email_verified: true,
  })
    .setProtectedHeader({ alg: "RS256" })
    .setAudience(client)
    .setIssuer(issuer)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(keys.privateKey);
  return Response.json({
    access_token: "test-access",
    refresh_token: "test-refresh",
    token_type: "Bearer",
    id_token,
    scope,
    expires_in,
  });
}
it("binds browser sign-in to state, nonce, issued client and PKCE, then isolates the registration", async () => {
  const { q, callback, phases } = await start();
  expect(q.get("resource")).toBe(resource);
  expect(q.get("client_id")).toBe("dynamic_agent_client");
  expect(q.get("code_challenge_method")).toBe("S256");
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    token(q.get("nonce")!),
  );
  vi.stubGlobal("fetch", request);
  const bad = new URL(callback);
  bad.searchParams.append("state", "wrong");
  expect((await realFetch(bad)).status).toBe(400);
  expect(request).not.toHaveBeenCalled();
  expect((await realFetch(callback)).status).toBe(200);
  expect(phases).toEqual(["waiting", "exchanging", "connected"]);
  const [url, init] = request.mock.calls[0];
  expect(url).toBe(issuer + "/api/accounts/oauth/token");
  const form = new URLSearchParams(String(init.body));
  expect(form.get("client_id")).toBe(client);
  expect(form.get("redirect_uri")).toBe(q.get("redirect_uri"));
  expect(
    createHash("sha256").update(form.get("code_verifier")!).digest("base64url"),
  ).toBe(q.get("code_challenge"));
  expect((await stat(join(dir, "account.json"))).mode & 0o777).toBe(0o600);
  const restored = new Account(dir, async () => keys.publicKey);
  await expect(restored.access("other")).rejects.toMatchObject({
    phase: "denied",
  });
  expect(await restored.email()).toBe("account@example.org");
  expect((await restored.access()).bearer).toBe("test-access");
  request.mockResolvedValueOnce(new Response(null, { status: 200 }));
  expect(await restored.logout()).toBe(true);
  expect(await restored.email()).toBeUndefined();
  expect(await readFile(join(dir, "account.json"), "utf8")).not.toContain(
    "test-refresh",
  );
  const next = await start();
  expect(next.q.get("client_id")).toBe(client);
  expect(next.q.get("ext_agent_host_id")).toBe(q.get("ext_agent_host_id"));
  expect(next.q.has("agent_name_hint")).toBe(false);
  request.mockResolvedValueOnce(
    await token(next.q.get("nonce")!, "someone-else"),
  );
  expect((await realFetch(next.callback)).status).toBe(400);
  expect(next.phases.at(-1)).toBe("invalid_identity");
  expect((await account.snapshot()).connected).toBe(false);
});
it.each(["denied", "invalid_identity", "no_plan", "cancelled"])(
  "keeps no session after %s",
  async (reason) => {
    const { q, callback, phases, a } = await start();
    const mock = vi.fn(async () =>
      token(
        reason === "invalid_identity" ? "wrong" : q.get("nonce")!,
        "user",
        reason === "no_plan" ? "openid" : "chatgpt.tokens.use.direct",
      ),
    );
    vi.stubGlobal("fetch", mock);
    if (reason === "denied")
      callback.searchParams.set("error", "access_denied");
    if (reason === "cancelled") a.cancel();
    else expect((await realFetch(callback)).status).toBeGreaterThanOrEqual(400);
    if (reason === "denied" || reason === "cancelled")
      expect(mock).not.toHaveBeenCalled();
    expect(phases.at(-1)).toBe(reason);
    expect((await account.snapshot()).connected).toBe(false);
  },
);
it("rotates once when two workers need fresh credentials and only returns listed models", async () => {
  const { q, callback } = await start();
  const mock = vi.fn(async () =>
    Response.json({
      models: [
        { slug: "private", display_name: "Hidden", visibility: "hide" },
        { slug: "model", display_name: "Model", visibility: "list" },
      ],
    }),
  );
  mock.mockResolvedValueOnce(
    await token(q.get("nonce")!, "user", "chatgpt.tokens.use.direct", 1),
  );
  mock.mockResolvedValueOnce(
    Response.json({
      access_token: "next",
      refresh_token: "rotated",
      expires_in: 3600,
      token_type: "Bearer",
    }),
  );
  vi.stubGlobal("fetch", mock);
  await realFetch(callback);
  const results = await Promise.all([
    account.access(),
    new Account(dir).access(),
  ]);
  expect(results.map((a) => a.bearer)).toEqual(["next", "next"]);
  expect(mock).toHaveBeenCalledTimes(2);
  expect((await listModels(account)).map((m) => m.id)).toEqual(["model"]);
});
it("requires a complete stream and preserves split UTF-8 characters", async () => {
  const data =
    'data: {"type":"response.output_text.delta","delta":"Да"}\r\n\r\n';
  const bytes = new TextEncoder().encode(
    data +
      'data: {"type":"response.completed","response":{"status":"completed"}}\n\n',
  );
  const mock = vi.fn(
    async (_url: string, _init: RequestInit) => new Response(data),
  );
  mock.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(c) {
          for (const b of bytes) c.enqueue(Uint8Array.of(b));
          c.close();
        },
      }),
    ),
  );
  vi.stubGlobal("fetch", mock);
  const ask = () =>
    streamText(
      "fake",
      "model",
      [{ role: "user", content: "test" }],
      "",
      new AbortController().signal,
      () => {},
    );
  await expect(ask()).resolves.toBe("Да");
  expect(JSON.parse(String(mock.mock.calls[0][1].body))).toMatchObject({
    stream: true,
    store: false,
    model: "model",
  });
  await expect(ask()).rejects.toMatchObject({ status: 502 });
});
