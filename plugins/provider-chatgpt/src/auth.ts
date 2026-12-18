import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { chmod, lstat, mkdir, open, readFile, rename } from "node:fs/promises";
import lockfile from "proper-lockfile";
import {
  createRemoteJWKSet,
  decodeJwt,
  jwtVerify,
  type JWTVerifyGetKey,
} from "jose";
import { z } from "zod";

export const issuer = "https://auth.openai.com",
  resource = "https://api.openai.com/v1";
const planScope = "chatgpt.tokens.use.direct";
const keySet = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks.json"));
const random = () => randomBytes(32).toString("base64url");
const clientId = z
  .string()
  .regex(/^[A-Za-z0-9._-]{3,256}$/)
  .refine((v) => v !== "dynamic_agent_client");
const creds = z.object({
  client: z.string().pipe(clientId),
  subject: z.string().min(1),
  access: z.string().min(1),
  refresh: z.string().min(1),
  expires: z.number(),
  scope: z.string(),
  idToken: z.string().min(1),
});
const token = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  token_type: z.literal("Bearer").or(z.literal("bearer")),
  expires_in: z.number().int().positive(),
  scope: z.string().optional(),
  id_token: z.string().optional(),
});
const storeSchema = z.object({
  host: z.uuid(),
  registration: z
    .object({ client: clientId, subject: z.string().min(1) })
    .optional(),
  session: creds.optional(),
});
type Store = z.infer<typeof storeSchema>;
export type Phase =
  | "idle"
  | "waiting"
  | "exchanging"
  | "connected"
  | "denied"
  | "expired"
  | "cancelled"
  | "no_plan"
  | "invalid_identity"
  | "failed"
  | "revocation_unconfirmed";
export const defaultDir = () =>
  join(homedir(), ".config", "ai-ide", "provider-chatgpt");
export class LoginError extends Error {
  constructor(readonly phase: Phase) {
    super(phase);
  }
}
export function accountKey(a: { client: string; subject: string }) {
  return createHash("sha256")
    .update(JSON.stringify([a.client, a.subject]))
    .digest("hex");
}
export async function verifyIdentity(
  idToken: string,
  client: string,
  nonce: string,
  jwks: JWTVerifyGetKey = keySet,
) {
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer,
    audience: client,
    algorithms: ["RS256"],
    requiredClaims: ["sub", "exp", "iat", "nonce"],
    clockTolerance: 5,
  });
  if (
    payload.nonce !== nonce ||
    !payload.sub ||
    (payload.azp !== undefined && payload.azp !== client) ||
    (Array.isArray(payload.aud) &&
      payload.aud.length > 1 &&
      payload.azp !== client)
  )
    throw new LoginError("invalid_identity");
  return payload.sub;
}
async function post(fields: Record<string, string>) {
  const response = await fetch(issuer + "/api/accounts/oauth/token", {
    method: "POST",
    body: new URLSearchParams({ ...fields, resource }),
    signal: AbortSignal.timeout(16000),
    redirect: "error",
  });
  if (!response.ok)
    throw new LoginError(
      response.status === 401 || response.status === 400 ? "denied" : "failed",
    );
  return token.parse(await response.json());
}
export class Account {
  constructor(
    readonly dir = defaultDir(),
    private readonly jwks: JWTVerifyGetKey = keySet,
  ) {}
  private async guarded<T>(
    work: (store: Store, save: () => Promise<void>) => Promise<T>,
  ) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const stat = await lstat(this.dir);
    if (
      !stat.isDirectory() ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw new LoginError("failed");
    if (process.platform !== "win32") await chmod(this.dir, 0o700);
    const path = join(this.dir, "account.json");
    let compromised = false;
    const release = await lockfile.lock(this.dir, {
      lockfilePath: path + ".lock",
      stale: 30000,
      retries: { retries: 120, minTimeout: 200, maxTimeout: 300 },
      onCompromised: () => {
        compromised = true;
      },
    });
    try {
      const raw = await readFile(path, "utf8").catch(
        (e: NodeJS.ErrnoException) => {
          if (e.code !== "ENOENT") throw e;
          return null;
        },
      );
      const store: Store =
        raw === null
          ? { host: randomUUID() }
          : storeSchema.parse(JSON.parse(raw));
      const save = async () => {
        const temp = path + "." + randomUUID();
        const file = await open(temp, "wx", 0o600);
        try {
          await file.writeFile(JSON.stringify(storeSchema.parse(store)));
          await file.sync();
        } finally {
          await file.close();
        }
        if (compromised) throw new LoginError("failed");
        await rename(temp, path);
      };
      if (raw === null) await save();
      return await work(store, save);
    } finally {
      await release();
    }
  }
  async email() {
    return this.guarded(async ({ session, registration }) => {
      if (
        !session ||
        !registration ||
        accountKey(session) !== accountKey(registration)
      )
        return undefined;
      const claims = decodeJwt(session.idToken);
      const email = z.email().safeParse(claims.email);
      return claims.iss === issuer &&
        claims.sub === session.subject &&
        claims.email_verified === true &&
        email.success
        ? email.data
        : undefined;
    });
  }
  async snapshot() {
    return this.guarded(async (s) => ({
      connected: !!s.session,
      host: s.host,
      registration: s.registration,
    }));
  }
  async authorize(
    code: string,
    client: string,
    verifier: string,
    uri: string,
    nonce: string,
    stillValid: () => boolean,
  ) {
    const t = await post({
      grant_type: "authorization_code",
      code,
      client_id: client,
      code_verifier: verifier,
      redirect_uri: uri,
    });
    if (!t.id_token) throw new LoginError("invalid_identity");
    const subject = await verifyIdentity(
      t.id_token,
      client,
      nonce,
      this.jwks,
    ).catch(() => {
      throw new LoginError("invalid_identity");
    });
    if (!t.scope?.split(/\s+/).includes(planScope) || !t.refresh_token)
      throw new LoginError("no_plan");
    const session = creds.parse({
      client,
      subject,
      access: t.access_token,
      refresh: t.refresh_token,
      expires: Date.now() + 1000 * t.expires_in,
      scope: t.scope,
      idToken: t.id_token,
    });
    await this.guarded(async (s, save) => {
      if (!stillValid() || s.session) throw new LoginError("cancelled");
      if (
        s.registration &&
        (s.registration.client !== client || s.registration.subject !== subject)
      )
        throw new LoginError("invalid_identity");
      s.registration = { client, subject };
      s.session = session;
      await save();
    });
  }
  async access(expected?: string) {
    return this.guarded(async (s, save) => {
      const a = s.session;
      if (
        !a ||
        !s.registration ||
        accountKey(a) !== accountKey(s.registration) ||
        (expected && accountKey(a) !== expected)
      )
        throw new LoginError("denied");
      if (a.expires < Date.now() + 90000) {
        const t = await post({
          grant_type: "refresh_token",
          client_id: a.client,
          refresh_token: a.refresh,
        });
        a.refresh = t.refresh_token ?? a.refresh;
        a.access = t.access_token;
        a.expires = Date.now() + 1000 * t.expires_in;
        a.scope = t.scope ?? a.scope;
        await save();
      }
      if (!a.scope.split(/\s+/).includes(planScope))
        throw new LoginError("no_plan");
      return { bearer: a.access, key: accountKey(a) };
    });
  }
  async logout() {
    return this.guarded(async (s, save) => {
      const a = s.session;
      let revoked = true;
      if (a)
        revoked = await fetch(issuer + "/api/accounts/oauth/revoke", {
          method: "POST",
          body: new URLSearchParams({
            token: a.refresh,
            token_type_hint: "refresh_token",
            client_id: a.client,
          }),
          redirect: "error",
          signal: AbortSignal.timeout(12000),
        }).then(
          (r) => r.status === 200,
          () => false,
        );
      delete s.session;
      await save();
      return revoked;
    });
  }
}

export async function beginLogin(
  account: Account,
  update: (phase: Phase) => void,
) {
  const { registration, host, connected } = await account.snapshot();
  if (connected) throw new LoginError("connected");
  const state = random(),
    nonce = random(),
    verifier = random(),
    launch = "/open/" + random();
  let phase: Phase = "waiting";
  let origin = "",
    authorize = "";
  const finish = (result: Phase) => {
    if (phase !== "waiting" && phase !== "exchanging") return;
    phase = result;
    clearTimeout(timer);
    server.close();
    update(result);
  };
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    const reply = (status: number, message = "Ссылка недействительна.") => {
      res.writeHead(status);
      res.end(message);
    };
    if (
      req.method !== "GET" ||
      !origin ||
      "http://" + req.headers.host !== origin ||
      phase !== "waiting"
    )
      return reply(400);
    if (req.url === launch) {
      res.writeHead(302, { Location: authorize });
      res.end();
      return;
    }
    if (!req.url?.startsWith("/auth/callback?")) return reply(404);
    const q = new URL(req.url, origin).searchParams;
    if (q.getAll("state").length !== 1 || q.get("state") !== state)
      return reply(400);
    if (q.has("error")) {
      reply(403, "Доступ не предоставлен. Вернитесь в IDE.");
      finish(q.get("error") === "access_denied" ? "denied" : "failed");
      return;
    }
    const client = clientId.safeParse(
      q.get("client_id") ?? registration?.client,
    );
    const code = q.get("code");
    if (
      !client.success ||
      q.getAll("client_id").length > 1 ||
      (registration && client.data !== registration.client) ||
      !code ||
      q.getAll("code").length !== 1
    ) {
      reply(400);
      finish("invalid_identity");
      return;
    }
    phase = "exchanging";
    update(phase);
    try {
      await account.authorize(
        code,
        client.data,
        verifier,
        origin + "/auth/callback",
        nonce,
        () => phase === "exchanging",
      );
      reply(200, "ChatGPT подключён. Можно закрыть вкладку и вернуться в IDE.");
      finish("connected");
    } catch (e) {
      reply(400, "Не удалось подключить ChatGPT. Проверьте статус в IDE.");
      finish(e instanceof LoginError ? e.phase : "failed");
    }
  });
  server.on("clientError", (_, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new LoginError("failed");
  }
  origin = "http://127.0.0.1:" + address.port;
  const params = new URLSearchParams({
    client_id: registration?.client ?? "dynamic_agent_client",
    ...(!registration ? { agent_name_hint: "AI IDE" } : {}),
    ext_agent_host_id: "urn:uuid:" + host,
    response_type: "code",
    redirect_uri: origin + "/auth/callback",
    scope: "openid profile email offline_access resource.invoke " + planScope,
    resource,
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  authorize = issuer + "/api/accounts/authorize?" + params.toString();
  const timer = setTimeout(() => finish("expired"), 600000);
  update("waiting");
  return { url: origin + launch, cancel: () => finish("cancelled") };
}
