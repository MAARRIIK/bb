import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { experimental_providerAccountProfileIdSchema as profileIdSchema } from "@get-bb/plugin-sdk/provider-bridge";
import {
  CodexAccountProfileError,
  type CodexAccountProfileRegistry,
  type ResolvedCodexAccountProfile,
} from "./account-profiles.js";
import {
  createCodexAuthAppServerConnection,
  type CodexAuthProcessMetadata,
} from "./app-server-connection.js";

const BASE = "https://chatgpt.com/backend-api";
const ENDPOINT = BASE + "/codex";
const MAX_DURATION_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const CLOSE_TIMEOUT_MS = 7_000;
const admissionSchema = z.strictObject({
  operation: z.literal("logout").optional(),
  hostId: z.string().min(1).max(256),
  hostSessionId: z.string().min(1).max(256),
  providerId: z.literal("codex"),
  profileId: profileIdSchema,
  profileFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  runId: z.string().min(1).max(256),
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  bridgeEpoch: z.string().uuid(),
  deadlineAt: z.number().int().nonnegative(),
});
export type CodexProfileSignInAdmission = z.infer<typeof admissionSchema>;
type Reason =
  | "invalid"
  | "conflict"
  | "interrupted"
  | "profile_busy"
  | "profile_unavailable"
  | "unsupported"
  | "expired"
  | "cancelled"
  | "native_failed"
  | "quiescence_unknown";
export class CodexProfileSignInError extends Error {
  constructor(readonly code: Reason) {
    super("Codex profile sign-in: " + code);
    this.name = "CodexProfileSignInError";
  }
}
const startResponse = z.object({
  type: z.literal("chatgptDeviceCode"),
  loginId: z.string().min(1).max(256),
  verificationUrl: z.string().min(1).max(2048),
  userCode: z.string().min(1).max(128),
});
const completion = z.object({
  loginId: z.string().min(1).max(256),
  success: z.boolean(),
});
const benignProviderFields = new Set([
  "name",
  "wire_api",
  "requires_openai_auth",
  "request_max_retries",
  "stream_max_retries",
  "stream_idle_timeout_ms",
  "websocket_connect_timeout_ms",
  "supports_websockets",
  "supports_standalone_web_search",
  "capabilities",
]);
const absentProviderFields = new Set([
  "model_catalog_url",
  "env_key",
  "env_key_instructions",
  "experimental_bearer_token",
  "auth",
  "gateway_oauth",
  "aws",
  "project_id",
  "location",
  "credential_file",
  "query_params",
  "http_headers",
  "env_http_headers",
]);
const providerConfig = z
  .object({
    base_url: z.literal(ENDPOINT),
    wire_api: z.literal("responses"),
    requires_openai_auth: z.literal(true),
    env_key: z.null().optional(),
    model_catalog_url: z.null().optional(),
    http_headers: z.record(z.string(), z.unknown()).nullable().optional(),
    env_http_headers: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .passthrough();
const effectiveConfig = z.object({
  config: z.object({
    cli_auth_credentials_store: z.literal("file"),
    forced_login_method: z.literal("chatgpt"),
    model_provider: z.literal("openai"),
    chatgpt_base_url: z.literal(BASE),
    model_providers: z.object({ openai: providerConfig }),
  }),
});
const requirements = z.object({
  requirements: z
    .object({
      allowedLoginMethods: z.array(z.enum(["chatgpt", "api"])).nullable(),
      cliAuthCredentialsStore: z
        .enum(["file", "keyring", "auto", "ephemeral"])
        .nullable(),
      modelProvider: z.string().nullable(),
      modelProviders: z.record(z.string(), z.unknown()).nullable(),
      chatgptBaseUrl: z.string().nullable(),
    })
    .nullable(),
});

type NativeConnection = ReturnType<typeof createCodexAuthAppServerConnection>;
export interface CodexProfileSignInNativeFactory {
  create(args: {
    home: string;
    onNotification(method: string, value: unknown): void;
    onExit(): void;
    onUnsupportedRequest(): void;
  }): NativeConnection;
}
export function createCodexProfileSignInNativeFactory(trusted: {
  command: string;
  args: readonly string[];
  maintenanceCwd: string;
  env: Readonly<NodeJS.ProcessEnv>;
  recordMetadata(event: CodexAuthProcessMetadata): void | Promise<void>;
}): CodexProfileSignInNativeFactory {
  if (!isAbsolute(trusted.maintenanceCwd))
    throw new CodexProfileSignInError("invalid");
  const forbidden =
    /^(?:OPENAI_API_KEY|CODEX_API_KEY|CODEX_ACCESS_TOKEN|OPENAI_BASE_URL|CODEX_OPENAI_BASE_URL|CODEX_POOL_AUTH_TOKEN|BB_ACCOUNT_POOL_PARENT_URL|BB_ACCOUNT_POOL_PARENT_TOKEN|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|http_proxy|https_proxy|all_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR)$/u;
  for (const [key, value] of Object.entries(trusted.env))
    if (forbidden.test(key) && value?.trim())
      throw new CodexProfileSignInError("unsupported");
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
  ])
    env[key] = "";
  for (const key of [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SYSTEMROOT",
    "SystemRoot",
    "TMPDIR",
    "TEMP",
    "TMP",
    "LANG",
    "LC_ALL",
  ])
    if (trusted.env[key] !== undefined) env[key] = trusted.env[key];
  const command = trusted.command;
  const cwd = trusted.maintenanceCwd;
  const recordMetadata = trusted.recordMetadata;
  const args = [
    ...trusted.args,
    "-c",
    'cli_auth_credentials_store="file"',
    "-c",
    'forced_login_method="chatgpt"',
    "-c",
    'model_provider="openai"',
    "-c",
    'chatgpt_base_url="' + BASE + '"',
    "-c",
    'model_providers.openai={name="OpenAI",base_url="' +
      ENDPOINT +
      '",wire_api="responses",requires_openai_auth=true}',
  ];
  return Object.freeze({
    create(
      callbacks: Parameters<CodexProfileSignInNativeFactory["create"]>[0],
    ) {
      return createCodexAuthAppServerConnection({
        command,
        args: [...args],
        cwd,
        env: { ...env, CODEX_HOME: callbacks.home },
        recordMetadata,
        onNotification: callbacks.onNotification,
        onExit: callbacks.onExit,
        onUnsupportedRequest: callbacks.onUnsupportedRequest,
      });
    },
  });
}

type State =
  | "starting"
  | "waiting"
  | "closing"
  | "awaiting_capture"
  | "logged_out"
  | "cancelled"
  | "expired"
  | "failed"
  | "interrupted";
export interface CodexProfileSignInView {
  operation?: "logout";
  runId: string;
  generation: number;
  bridgeEpoch: string;
  profileId: string;
  deadlineAt: number;
  state: State;
  quiescent: boolean;
  reason?: Reason;
  prompt?: { kind: "device-code"; verificationUrl: string; userCode: string };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
interface Run {
  admission: CodexProfileSignInAdmission;
  ownerClaimed: boolean;
  state: State;
  reason?: Reason;
  profile: ResolvedCodexAccountProfile | null;
  child: NativeConnection | null;
  authStarted: boolean;
  loginId: string | null;
  prompt: CodexProfileSignInView["prompt"];
  early: Map<string, boolean>;
  cancelRequested: boolean;
  closeStarted: boolean;
  quiescent: boolean;
  ready: ReturnType<typeof deferred>;
  finished: ReturnType<typeof deferred>;
  timer: ReturnType<typeof setTimeout> | null;
}
export class CodexProfileSignInManager {
  readonly bridgeEpoch = randomUUID();
  private readonly runs = new Map<string, Run>();
  private readonly highwater = new Map<string, number>();
  private readonly contexts = new Map<
    string,
    { operation?: "logout"; ownerClaimed: boolean }
  >();
  private closed = false;
  private readonly scope: {
    hostId: string;
    hostSessionId: string;
    providerId: "codex";
  };
  constructor(
    private readonly trusted: {
      registry: CodexAccountProfileRegistry;
      factory: CodexProfileSignInNativeFactory;
      hostId: string;
      hostSessionId: string;
      now(): number;
      verifyVerificationUrl(url: URL): boolean;
    },
  ) {
    this.trusted = Object.freeze({ ...trusted });
    this.scope = Object.freeze({
      hostId: trusted.hostId,
      hostSessionId: trusted.hostSessionId,
      providerId: "codex",
    });
  }
  async context(profileId: string, operation?: "logout") {
    if (this.closed || !profileIdSchema.safeParse(profileId).success)
      throw new CodexProfileSignInError("invalid");
    this.assertProfileQuiescent(profileId);
    try {
      const profile = await this.trusted.registry.resolve(profileId);
      await profile.assertCurrent();
      let ownerClaimed = false;
      try {
        await profile.assertUnclaimed();
      } catch (error) {
        if (
          !(error instanceof CodexAccountProfileError) ||
          error.code !== "profile_claimed"
        )
          throw error;
        ownerClaimed = true;
      }
      if (operation !== "logout") await profile.assertAuthAbsent();
      else await this.assertLogoutAuthPath(profile);
      if (this.closed) throw new CodexProfileSignInError("interrupted");
      this.assertProfileQuiescent(profileId);
      this.contexts.set(profileId, { operation, ownerClaimed });
      return {
        bridgeEpoch: this.bridgeEpoch,
        profileFingerprint: profile.profile.fingerprint,
      };
    } catch (error) {
      if (error instanceof CodexProfileSignInError) throw error;
      throw new CodexProfileSignInError("profile_unavailable");
    }
  }
  assertProfileQuiescent(profileId: string): void {
    if (
      [...this.runs.values()].some(
        (run) =>
          run.admission.profileId === profileId &&
          (!run.quiescent || run.state === "closing"),
      )
    )
      throw new CodexProfileSignInError("profile_busy");
  }
  private admission(value: CodexProfileSignInAdmission) {
    const parsed = admissionSchema.safeParse(value);
    if (!parsed.success) throw new CodexProfileSignInError("invalid");
    const a = parsed.data;
    if (
      this.closed ||
      a.bridgeEpoch !== this.bridgeEpoch ||
      a.hostId !== this.scope.hostId ||
      a.hostSessionId !== this.scope.hostSessionId
    )
      throw new CodexProfileSignInError("interrupted");
    return Object.freeze(a);
  }
  start(value: CodexProfileSignInAdmission): Promise<CodexProfileSignInView> {
    const a = this.admission(value);
    const existing = this.runs.get(a.runId);
    if (existing !== undefined) {
      if (!isDeepStrictEqual(existing.admission, a))
        throw new CodexProfileSignInError("conflict");
      return existing.ready.promise.then(() => this.status(a));
    }
    if (
      a.deadlineAt <= this.trusted.now() ||
      a.deadlineAt - this.trusted.now() > MAX_DURATION_MS
    )
      throw new CodexProfileSignInError("expired");
    if (
      this.runs.size >= 256 ||
      a.generation <= (this.highwater.get(a.profileId) ?? 0)
    )
      throw new CodexProfileSignInError("conflict");
    this.assertProfileQuiescent(a.profileId);
    const context = this.contexts.get(a.profileId);
    if (context === undefined || context.operation !== a.operation)
      throw new CodexProfileSignInError("conflict");
    const run: Run = {
      admission: a,
      ownerClaimed: context.ownerClaimed,
      state: "starting",
      profile: null,
      child: null,
      authStarted: false,
      loginId: null,
      prompt: undefined,
      early: new Map(),
      cancelRequested: false,
      closeStarted: false,
      quiescent: false,
      ready: deferred(),
      finished: deferred(),
      timer: null,
    };
    this.highwater.set(a.profileId, a.generation);
    this.runs.set(a.runId, run);
    run.timer = setTimeout(() => {
      void this.finish(run, "expired", "expired", true);
    }, a.deadlineAt - this.trusted.now());
    run.timer.unref?.();
    void this.begin(run);
    return run.ready.promise.then(() => this.status(a));
  }
  private current(run: Run): void {
    if (
      run.closeStarted ||
      run.cancelRequested ||
      this.closed ||
      this.runs.get(run.admission.runId) !== run ||
      this.highwater.get(run.admission.profileId) !== run.admission.generation
    )
      throw new CodexProfileSignInError("interrupted");
    if (this.trusted.now() >= run.admission.deadlineAt)
      throw new CodexProfileSignInError("expired");
  }
  private async guard(run: Run): Promise<void> {
    this.current(run);
    if (run.profile === null)
      throw new CodexProfileSignInError("profile_unavailable");
    if (run.ownerClaimed || run.admission.operation === "logout")
      await run.profile.assertCurrent();
    else await run.profile.assertUnclaimed();
    if (run.admission.operation === "logout")
      await this.assertLogoutAuthPath(run.profile);
    this.current(run);
    if (run.profile.profile.fingerprint !== run.admission.profileFingerprint)
      throw new CodexProfileSignInError("profile_unavailable");
    if (!run.authStarted && run.admission.operation !== "logout") {
      await run.profile.assertAuthAbsent();
      this.current(run);
    }
  }
  private async assertLogoutAuthPath(
    profile: ResolvedCodexAccountProfile,
  ): Promise<void> {
    try {
      const file = await lstat(join(profile.canonicalHome, "auth.json"));
      if (!file.isFile() || file.isSymbolicLink())
        throw new CodexProfileSignInError("profile_unavailable");
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      )
        return;
      throw new CodexProfileSignInError("profile_unavailable");
    }
  }
  private async request<T>(
    run: Run,
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    await this.guard(run);
    if (run.child === null) throw new CodexProfileSignInError("interrupted");
    const value = await run.child.request({
      method,
      params,
      resultSchema: schema,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    await this.guard(run);
    return value;
  }
  private async begin(run: Run): Promise<void> {
    try {
      run.profile = await this.trusted.registry.resolve(
        run.admission.profileId,
      );
      await this.guard(run);
      run.child = this.trusted.factory.create({
        home: run.profile.canonicalHome,
        onNotification: (method, value) =>
          this.notification(run, method, value),
        onExit: () => {
          if (!run.closeStarted)
            void this.finish(run, "interrupted", "interrupted", false);
        },
        onUnsupportedRequest: () => {
          void this.finish(run, "failed", "unsupported", false);
        },
      });
      await this.guard(run);
      const initialized = await this.request(
        run,
        "initialize",
        {
          clientInfo: { name: "bb-profile-sign-in", version: "1" },
          capabilities: { experimentalApi: false, requestAttestation: false },
        },
        z.object({ userAgent: z.string() }),
      );
      if (initialized.userAgent !== "codex/0.174.0")
        throw new CodexProfileSignInError("unsupported");
      await this.guard(run);
      run.child.notify("initialized");
      await this.guard(run);
      const cfg = effectiveConfig.safeParse(
        await this.request(
          run,
          "config/read",
          { includeLayers: false },
          z.unknown(),
        ),
      );
      if (!cfg.success) throw new CodexProfileSignInError("unsupported");
      const headers = cfg.data.config.model_providers.openai;
      for (const [key, value] of Object.entries(headers)) {
        if (key === "base_url" || benignProviderFields.has(key)) continue;
        if (
          !absentProviderFields.has(key) ||
          (value != null &&
            !(
              typeof value === "object" &&
              !Array.isArray(value) &&
              Object.keys(value).length === 0
            ))
        )
          throw new CodexProfileSignInError("unsupported");
      }
      if (
        Object.keys(headers.http_headers ?? {}).length ||
        Object.keys(headers.env_http_headers ?? {}).length
      )
        throw new CodexProfileSignInError("unsupported");
      const parsedPolicy = requirements.safeParse(
        await this.request(run, "configRequirements/read", null, z.unknown()),
      );
      if (!parsedPolicy.success)
        throw new CodexProfileSignInError("unsupported");
      const policy = parsedPolicy.data.requirements;
      if (
        policy !== null &&
        (!policy.allowedLoginMethods?.includes("chatgpt") ||
          (policy.cliAuthCredentialsStore !== null &&
            policy.cliAuthCredentialsStore !== "file") ||
          (policy.modelProvider !== null &&
            policy.modelProvider !== "openai") ||
          (policy.modelProviders !== null &&
            Object.keys(policy.modelProviders).length > 0) ||
          (policy.chatgptBaseUrl !== null && policy.chatgptBaseUrl !== BASE))
      )
        throw new CodexProfileSignInError("unsupported");
      await this.guard(run);
      run.authStarted = true;
      if (run.admission.operation === "logout") {
        await this.request(run, "account/logout", null, z.strictObject({}));
        await this.request(
          run,
          "account/read",
          { refreshToken: false },
          z.object({ account: z.null(), userId: z.null().optional() }),
        );
        await this.finish(run, "logged_out", undefined, false);
        return;
      }
      const parsedResponse = startResponse.safeParse(
        await run.child.request({
          method: "account/login/start",
          params: { type: "chatgptDeviceCode" },
          resultSchema: z.unknown(),
          timeoutMs: REQUEST_TIMEOUT_MS,
        }),
      );
      if (!parsedResponse.success)
        throw new CodexProfileSignInError("unsupported");
      const response = parsedResponse.data;
      run.loginId = response.loginId;
      await this.guard(run);
      const url = new URL(response.verificationUrl);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        !this.trusted.verifyVerificationUrl(url)
      )
        throw new CodexProfileSignInError("unsupported");
      const early = run.early.get(response.loginId);
      run.early.clear();
      if (early !== undefined) {
        await this.finish(
          run,
          early ? "awaiting_capture" : "failed",
          early ? undefined : "native_failed",
          false,
        );
      } else {
        run.prompt = {
          kind: "device-code",
          verificationUrl: response.verificationUrl,
          userCode: response.userCode,
        };
        run.state = "waiting";
        run.ready.resolve();
      }
    } catch (error) {
      const reason =
        error instanceof CodexProfileSignInError
          ? error.code
          : error instanceof CodexAccountProfileError
            ? "profile_unavailable"
            : "native_failed";
      await this.finish(
        run,
        run.cancelRequested
          ? "cancelled"
          : reason === "expired"
            ? "expired"
            : "failed",
        run.cancelRequested ? "cancelled" : reason,
        true,
      );
    }
  }
  private notification(run: Run, method: string, value: unknown): void {
    if (
      method !== "account/login/completed" ||
      run.closeStarted ||
      run.cancelRequested
    )
      return;
    if (!run.authStarted) return;
    try {
      this.current(run);
    } catch (error) {
      const expired =
        error instanceof CodexProfileSignInError && error.code === "expired";
      void this.finish(
        run,
        expired ? "expired" : "interrupted",
        expired ? "expired" : "interrupted",
        true,
      );
      return;
    }
    const parsed = completion.safeParse(value);
    if (!parsed.success) return;
    const event = parsed.data;
    if (run.loginId === null) {
      if (run.early.size < 8 && !run.early.has(event.loginId))
        run.early.set(event.loginId, event.success);
    } else if (run.loginId === event.loginId) {
      void this.finish(
        run,
        event.success ? "awaiting_capture" : "failed",
        event.success ? undefined : "native_failed",
        false,
      );
    }
  }
  private finish(
    run: Run,
    state: State,
    reason: Reason | undefined,
    cancelNative: boolean,
  ): Promise<void> {
    if (run.closeStarted) return run.finished.promise;
    run.closeStarted = true;
    run.state = "closing";
    run.prompt = undefined;
    run.early.clear();
    if (run.timer !== null) clearTimeout(run.timer);
    void (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const cleanup = async () => {
          if (
            cancelNative &&
            run.child !== null &&
            !run.child.exited &&
            run.loginId !== null
          ) {
            try {
              await run.child.request({
                method: "account/login/cancel",
                params: { loginId: run.loginId },
                resultSchema: z.object({
                  status: z.enum(["canceled", "notFound"]),
                }),
                timeoutMs: REQUEST_TIMEOUT_MS,
              });
            } catch {}
          }
          if (run.child !== null) await run.child.kill();
        };
        await Promise.race([
          cleanup(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new CodexProfileSignInError("quiescence_unknown")),
              CLOSE_TIMEOUT_MS,
            );
            timer.unref?.();
          }),
        ]);
        run.quiescent = true;
        if (state === "awaiting_capture") {
          if (run.profile === null)
            throw new CodexProfileSignInError("profile_unavailable");
          if (run.ownerClaimed) await run.profile.assertCurrent();
          else await run.profile.assertUnclaimed();
          const auth = await lstat(
            join(run.profile.canonicalHome, "auth.json"),
          );
          if (!auth.isFile() || auth.isSymbolicLink())
            throw new CodexProfileSignInError("native_failed");
          if (run.ownerClaimed) await run.profile.assertCurrent();
          else await run.profile.assertUnclaimed();
        }
        if (state === "logged_out") {
          if (run.profile === null || run.admission.operation !== "logout")
            throw new CodexProfileSignInError("profile_unavailable");
          await run.profile.assertCurrent();
          await run.profile.assertAuthAbsent();
        }
        run.state = state;
        run.reason = reason;
      } catch {
        run.state = run.quiescent ? "failed" : "interrupted";
        run.reason = run.quiescent
          ? "profile_unavailable"
          : "quiescence_unknown";
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        run.ready.resolve();
        run.finished.resolve();
      }
    })();
    return run.finished.promise;
  }
  private requireRun(value: CodexProfileSignInAdmission): Run {
    const a = this.admission(value);
    const run = this.runs.get(a.runId);
    if (run === undefined || !isDeepStrictEqual(run.admission, a))
      throw new CodexProfileSignInError("conflict");
    return run;
  }
  async status(
    value: CodexProfileSignInAdmission,
  ): Promise<CodexProfileSignInView> {
    const run = this.requireRun(value);
    if (!run.closeStarted) {
      try {
        if (run.profile === null) this.current(run);
        else await this.guard(run);
      } catch {
        await this.finish(run, "failed", "profile_unavailable", true);
      }
    }
    if (run.closeStarted) await run.finished.promise;
    return Object.freeze({
      runId: run.admission.runId,
      generation: run.admission.generation,
      bridgeEpoch: run.admission.bridgeEpoch,
      profileId: run.admission.profileId,
      deadlineAt: run.admission.deadlineAt,
      ...(run.admission.operation
        ? { operation: run.admission.operation }
        : {}),
      state: run.state,
      quiescent: run.quiescent,
      ...(run.reason === undefined ? {} : { reason: run.reason }),
      ...(run.state === "waiting" && run.prompt !== undefined
        ? { prompt: Object.freeze({ ...run.prompt }) }
        : {}),
    });
  }
  async cancel(
    value: CodexProfileSignInAdmission,
  ): Promise<CodexProfileSignInView> {
    const run = this.requireRun(value);
    run.cancelRequested = true;
    await this.finish(run, "cancelled", "cancelled", true);
    return this.status(value);
  }
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all(
      [...this.runs.values()].map((run) =>
        this.finish(run, "interrupted", "interrupted", true),
      ),
    );
  }
}

export { admissionSchema as codexProfileSignInAdmissionSchema };
