import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  experimental_providerCurrentAccountIdentitySchema as currentIdentitySchema,
  experimental_resolveProviderAccountProfileSelector as resolveAccountProfile,
  type ExperimentalProviderAccountCurrentParams,
  type ExperimentalProviderCurrentAccountIdentity as CurrentIdentity,
  type ExperimentalProviderAccountBindingSnapshot as AccountBinding,
  experimental_compareVersions as compareVersions,
} from "@get-bb/plugin-sdk/provider-bridge";
import { resolveCodexHome } from "../codex-home.js";
import {
  readCodexAuthCredentials,
  readUnverifiedCodexAccessTokenUserId,
} from "../ai/codex-auth.js";
import type { CodexChatGptAuthCredentials } from "../ai/codex-auth.js";
import type {
  CodexAppServerConnection,
  CodexAppServerRequestResponder,
} from "./app-server-connection.js";
import { readObservedCodexAccountIdentity } from "./account-identity.js";

import {
  CodexAccountProfileError,
  type CodexAccountProfileRegistry,
  type ResolvedCodexAccountProfile,
} from "./account-profiles.js";

type AccountProfileSelector = NonNullable<
  ExperimentalProviderAccountCurrentParams["accountProfile"]
>;

const BACKEND = "https://chatgpt.com/backend-api";
const ENDPOINT = BACKEND + "/codex";
const TIMEOUT_MS = 5000;
const POOL_ENV = [
  "CODEX_OPENAI_BASE_URL",
  "CODEX_POOL_AUTH_TOKEN",
  "BB_ACCOUNT_POOL_PARENT_URL",
  "BB_ACCOUNT_POOL_PARENT_TOKEN",
];
const FORBIDDEN_ENV = [
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "CODEX_ACCESS_TOKEN",
  "OPENAI_BASE_URL",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
];
const loginResponse = z.object({ type: z.literal("chatgptAuthTokens") });
const configResponse = z.object({ config: z.record(z.string(), z.unknown()) });
const externalAuthStatus = z.object({
  authMethod: z.literal("chatgptAuthTokens"),
  authToken: z.null(),
  requiresOpenaiAuth: z.literal(true),
});
const refreshParams = z.object({
  reason: z.literal("unauthorized"),
  previousAccountId: z.string().nullable().optional(),
});

type ErrorCode =
  | "unsupported_version"
  | "unsupported_transport"
  | "profile_unavailable"
  | "identity_unavailable"
  | "identity_mismatch"
  | "expired_credentials"
  | "request_failed"
  | "not_current"
  | "refresh_unavailable";

export class CodexBoundAccountError extends Error {
  constructor(readonly code: ErrorCode) {
    super(`Codex bound account: ${code}`);
    this.name = "CodexBoundAccountError";
  }
}

export interface PreparedCodexAccountEnvironment {
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly fingerprint: string;
  readonly cwd: string;
  readonly profile: CurrentIdentity["profile"];
  readonly registeredProfile: ResolvedCodexAccountProfile | null;
  readonly acceptedOwner: CurrentIdentity["account"] | null;
}

export async function prepareCodexAccountEnvironment(
  env: NodeJS.ProcessEnv,
  cwd: string,
  options: {
    accountProfile?: AccountProfileSelector;
    accountBinding?: AccountBinding | null;
    registry?: CodexAccountProfileRegistry;
  } = {},
): Promise<PreparedCodexAccountEnvironment> {
  if (
    options.accountBinding != null &&
    options.accountBinding.providerId !== "codex"
  )
    throw new CodexBoundAccountError("identity_mismatch");
  let selected: AccountProfileSelector;
  try {
    selected = resolveAccountProfile({
      accountProfile: options.accountProfile,
      accountBinding: options.accountBinding,
    });
  } catch {
    throw new CodexBoundAccountError("identity_mismatch");
  }
  if (FORBIDDEN_ENV.some((name) => Boolean(env[name]?.trim())))
    throw new CodexBoundAccountError("unsupported_transport");
  const isolated = { ...env };
  for (const name of POOL_ENV) delete isolated[name];
  let home: string;
  let registeredProfile: ResolvedCodexAccountProfile | null = null;
  let profile: CurrentIdentity["profile"];
  if (selected.kind === "registered") {
    if (options.registry === undefined)
      throw new CodexBoundAccountError("profile_unavailable");
    registeredProfile = await profileOperation(() =>
      options.registry!.resolve(selected.profileId),
    );
    home = registeredProfile.canonicalHome;
    profile = registeredProfile.profile;
  } else {
    try {
      home = await realpath(resolveCodexHome(homedir(), isolated));
    } catch {
      throw new CodexBoundAccountError("profile_unavailable");
    }
    profile = {
      kind: "current",
      fingerprint: createHash("sha256")
        .update(JSON.stringify(["codex-current-home-v1", home]))
        .digest("hex"),
    };
  }
  if (
    options.accountBinding != null &&
    !isDeepStrictEqual(options.accountBinding.identity.profile, profile)
  )
    throw new CodexBoundAccountError("identity_mismatch");
  isolated.CODEX_HOME = home;
  const prepared = Object.freeze({
    env: Object.freeze(isolated),
    cwd,
    fingerprint: profile.fingerprint,
    profile: Object.freeze(profile),
    registeredProfile,
    acceptedOwner:
      options.accountBinding == null
        ? null
        : Object.freeze({ ...options.accountBinding.identity.account }),
  });
  await assertRegisteredProfile(prepared, prepared.acceptedOwner);
  return prepared;
}

export function assertPreparedCodexAccountEnvironment(
  prepared: PreparedCodexAccountEnvironment,
): Promise<void> {
  return assertRegisteredProfile(prepared, prepared.acceptedOwner);
}

async function profileOperation<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CodexAccountProfileError)
      throw new CodexBoundAccountError("profile_unavailable");
    throw error;
  }
}

async function assertRegisteredProfile(
  prepared: PreparedCodexAccountEnvironment,
  owner: CurrentIdentity["account"] | null,
): Promise<void> {
  const profile = prepared.registeredProfile;
  if (profile === null) return;
  await profileOperation(() => profile.assertCurrent());
  if (owner !== null)
    await profileOperation(() =>
      profile.assertProvedOwner({ accountId: owner.id, userId: owner.userId }),
    );
}

export function codexBoundLaunchArguments(expected?: { id: string }) {
  return [
    "-c",
    'cli_auth_credentials_store="ephemeral"',
    "-c",
    'forced_login_method="chatgpt"',
    ...(expected
      ? [
          "-c",
          `forced_chatgpt_workspace_id=${JSON.stringify(expected.id)}`,
          "-c",
          'model_provider="openai"',
          "-c",
          `chatgpt_base_url=${JSON.stringify(BACKEND)}`,
          "-c",
          `model_providers={openai={name="OpenAI",base_url=${JSON.stringify(ENDPOINT)},requires_openai_auth=true,wire_api="responses"}}`,
        ]
      : []),
  ];
}

export function requireCodexBoundVersion(version: string | null) {
  if (
    version === null ||
    !/^\d+\.\d+\.\d+$/u.test(version) ||
    compareVersions(version, "0.174.0") < 0
  )
    throw new CodexBoundAccountError("unsupported_version");
}

async function request<T>(
  connection: CodexAppServerConnection,
  method: string,
  params: object,
  schema: z.ZodType<T>,
): Promise<T> {
  try {
    return await connection.request({
      method,
      params,
      resultSchema: schema,
      timeoutMs: TIMEOUT_MS,
    });
  } catch {
    throw new CodexBoundAccountError("request_failed");
  }
}

export async function validateCodexNativeConfiguration(
  connection: CodexAppServerConnection,
  cwd: string,
  expected?: { id: string },
) {
  const { config } = await request(
    connection,
    "config/read",
    { cwd, includeLayers: false },
    configResponse,
  );
  if (
    (config.model_provider ?? "openai") !== "openai" ||
    (config.chatgpt_base_url ?? BACKEND) !== BACKEND
  )
    throw new CodexBoundAccountError("unsupported_transport");
  const providers = z
    .record(z.string(), z.unknown())
    .optional()
    .safeParse(config.model_providers);
  if (!providers.success)
    throw new CodexBoundAccountError("unsupported_transport");
  const openai = providers.data?.openai;
  if (openai !== undefined) {
    const parsed = z.record(z.string(), z.unknown()).safeParse(openai);
    if (!parsed.success)
      throw new CodexBoundAccountError("unsupported_transport");
    const benign = new Set([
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
    const absentRouting = new Set([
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
    for (const [name, value] of Object.entries(parsed.data)) {
      if (name === "base_url") {
        if (value != null && value !== (expected ? ENDPOINT : undefined))
          throw new CodexBoundAccountError("unsupported_transport");
      } else if (absentRouting.has(name)) {
        if (
          value != null &&
          !(
            typeof value === "object" &&
            !Array.isArray(value) &&
            Object.keys(value).length === 0
          )
        )
          throw new CodexBoundAccountError("unsupported_transport");
      } else if (!benign.has(name))
        throw new CodexBoundAccountError("unsupported_transport");
    }
    if (parsed.data.wire_api != null && parsed.data.wire_api !== "responses")
      throw new CodexBoundAccountError("unsupported_transport");
    if (
      parsed.data.requires_openai_auth != null &&
      parsed.data.requires_openai_auth !== true
    )
      throw new CodexBoundAccountError("unsupported_transport");
  }
  if (expected) {
    const provider = z
      .object({
        base_url: z.literal(ENDPOINT),
        wire_api: z.literal("responses"),
        requires_openai_auth: z.literal(true),
      })
      .safeParse(openai);
    if (
      config.cli_auth_credentials_store !== "ephemeral" ||
      config.forced_login_method !== "chatgpt" ||
      !(
        config.forced_chatgpt_workspace_id === expected.id ||
        isDeepStrictEqual(config.forced_chatgpt_workspace_id, [expected.id])
      ) ||
      !provider.success
    )
      throw new CodexBoundAccountError("unsupported_transport");
  }
}

async function readCandidate(
  prepared: PreparedCodexAccountEnvironment,
  signal?: AbortSignal,
) {
  await assertRegisteredProfile(prepared, prepared.acceptedOwner);
  let candidate;
  try {
    candidate = await readCodexAuthCredentials({ ...prepared.env }, signal);
  } catch {
    throw new CodexBoundAccountError("identity_unavailable");
  }
  await assertRegisteredProfile(prepared, prepared.acceptedOwner);
  if (candidate.type !== "chatgpt" || candidate.isFedrampAccount)
    throw new CodexBoundAccountError("identity_unavailable");
  const userId = readUnverifiedCodexAccessTokenUserId(candidate.accessToken);
  if (userId === null) throw new CodexBoundAccountError("identity_unavailable");
  if (candidate.expired)
    throw new CodexBoundAccountError("expired_credentials");
  return Object.freeze({ ...candidate, userId });
}

type FrozenCandidate = Readonly<
  CodexChatGptAuthCredentials & { userId: string }
>;

export class FrozenCodexAccount {
  #candidate: FrozenCandidate | null;
  #identity: CurrentIdentity;
  #refreshing = false;
  #installed = false;
  #proved = false;
  #refreshAbort: AbortController | null = null;
  readonly prepared: PreparedCodexAccountEnvironment;
  readonly binding: AccountBinding | null;

  private constructor(
    prepared: PreparedCodexAccountEnvironment,
    candidate: FrozenCandidate,
    identity: CurrentIdentity,
    binding: AccountBinding | null,
  ) {
    this.prepared = prepared;
    this.#candidate = candidate;
    this.#identity = identity;
    this.binding = binding;
  }

  static async capture(
    prepared: PreparedCodexAccountEnvironment,
    binding: AccountBinding | null,
  ) {
    if (
      binding &&
      (binding.providerId !== "codex" ||
        !isDeepStrictEqual(binding.identity.profile, prepared.profile))
    )
      throw new CodexBoundAccountError("identity_mismatch");
    const candidate = await readCandidate(prepared);
    const parsedIdentity = currentIdentitySchema.safeParse({
      evidenceVersion: 1,
      routeMode: "nativeDirect",
      assurance: "ephemeral-auth-owner-v1",
      profile: prepared.profile,
      account: { id: candidate.accountId, userId: candidate.userId },
    });
    if (!parsedIdentity.success)
      throw new CodexBoundAccountError("identity_unavailable");
    const identity = parsedIdentity.data;
    if (binding && !isDeepStrictEqual(binding.identity, identity))
      throw new CodexBoundAccountError("identity_mismatch");
    return new FrozenCodexAccount(prepared, candidate, identity, binding);
  }

  async assertProfileCurrent(): Promise<void> {
    this.requireCurrent();
    await assertRegisteredProfile(
      this.prepared,
      this.#proved ? this.#identity.account : this.prepared.acceptedOwner,
    );
    this.requireCurrent();
  }

  get identity(): CurrentIdentity {
    this.requireCurrent();
    if (!this.#proved) throw new CodexBoundAccountError("identity_unavailable");
    return currentIdentitySchema.parse(this.#identity);
  }

  get launchArguments() {
    return codexBoundLaunchArguments(this.#identity.account);
  }

  close() {
    this.#candidate = null;
    this.#refreshAbort?.abort();
  }

  requireCurrent() {
    if (this.#candidate === null)
      throw new CodexBoundAccountError("not_current");
  }

  assertBinding(binding: AccountBinding | null | undefined) {
    this.requireCurrent();
    if (!isDeepStrictEqual(binding ?? null, this.binding))
      throw new CodexBoundAccountError("identity_mismatch");
  }

  async install(
    connection: CodexAppServerConnection,
    cliVersion: string | null,
  ) {
    this.requireCurrent();
    requireCodexBoundVersion(cliVersion);
    await this.assertProfileCurrent();
    await validateCodexNativeConfiguration(
      connection,
      this.prepared.cwd,
      this.#identity.account,
    );
    await this.assertProfileCurrent();
    const candidate = this.#candidate!;
    await request(
      connection,
      "account/login/start",
      {
        type: "chatgptAuthTokens",
        accessToken: candidate.accessToken,
        chatgptAccountId: this.#identity.account.id,
        chatgptPlanType: candidate.planType,
      },
      loginResponse,
    );
    await this.assertProfileCurrent();
    this.#installed = true;
    await this.verify(connection, cliVersion);
  }

  async verify(
    connection: CodexAppServerConnection,
    cliVersion: string | null,
  ) {
    this.requireCurrent();
    if (!this.#installed)
      throw new CodexBoundAccountError("identity_unavailable");
    try {
      await this.assertProfileCurrent();
      await validateCodexNativeConfiguration(
        connection,
        this.prepared.cwd,
        this.#identity.account,
      );
      await this.assertProfileCurrent();
      await request(
        connection,
        "getAuthStatus",
        { includeToken: false, refreshToken: false },
        externalAuthStatus,
      );
      await this.assertProfileCurrent();
      await readObservedCodexAccountIdentity(connection, {
        cliVersion,
        expected: {
          accountId: this.#identity.account.id,
          userId: this.#identity.account.userId,
        },
      });
      await this.assertProfileCurrent();
      if (this.prepared.registeredProfile !== null)
        await profileOperation(() =>
          this.prepared.registeredProfile!.bindProvedOwner({
            accountId: this.#identity.account.id,
            userId: this.#identity.account.userId,
          }),
        );
      await assertRegisteredProfile(this.prepared, this.#identity.account);
      this.requireCurrent();
      this.#proved = true;
    } catch (error) {
      if (error instanceof CodexBoundAccountError) throw error;
      throw new CodexBoundAccountError("identity_mismatch");
    }
  }

  async refresh(
    params: unknown,
    responder: CodexAppServerRequestResponder,
    prove: (
      candidate: FrozenCodexAccount,
      signal: AbortSignal,
    ) => Promise<void>,
    retire: () => void,
  ) {
    const replacement: { owner: FrozenCodexAccount | null } = { owner: null };
    const abort = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | null = null;
    try {
      this.requireCurrent();
      const parsed = refreshParams.safeParse(params);
      if (
        !parsed.success ||
        (parsed.data.previousAccountId != null &&
          parsed.data.previousAccountId !== this.#identity.account.id) ||
        this.#refreshing
      )
        throw new CodexBoundAccountError("refresh_unavailable");
      this.#refreshing = true;
      this.#refreshAbort = abort;
      const interrupted = new Promise<never>((_resolve, reject) => {
        abort.signal.addEventListener(
          "abort",
          () => reject(new CodexBoundAccountError("not_current")),
          { once: true },
        );
        deadline = setTimeout(() => abort.abort(), 7000);
        deadline.unref?.();
      });
      const { candidate, provedOwner } = await Promise.race([
        (async () => {
          await this.assertProfileCurrent();
          const candidate = await readCandidate(this.prepared, abort.signal);
          await this.assertProfileCurrent();
          if (abort.signal.aborted)
            throw new CodexBoundAccountError("not_current");
          if (
            candidate.accountId !== this.#identity.account.id ||
            candidate.userId !== this.#identity.account.userId ||
            candidate.accessToken === this.#candidate?.accessToken
          )
            throw new CodexBoundAccountError("identity_mismatch");
          const next = new FrozenCodexAccount(
            this.prepared,
            candidate,
            this.#identity,
            this.binding,
          );
          replacement.owner = next;
          await prove(next, abort.signal);
          return { candidate, provedOwner: next };
        })(),
        interrupted,
      ]);
      if (!provedOwner.#proved)
        throw new CodexBoundAccountError("identity_unavailable");
      await this.assertProfileCurrent();
      responder.result({
        accessToken: candidate.accessToken,
        chatgptAccountId: this.#identity.account.id,
        chatgptPlanType: candidate.planType,
      });
      this.#candidate = candidate;
    } catch {
      responder.error(-32000, "Codex bound account: refresh_unavailable");
      this.close();
      retire();
    } finally {
      if (deadline !== null) clearTimeout(deadline);
      abort.abort();
      if (this.#refreshAbort === abort) this.#refreshAbort = null;
      this.#refreshing = false;
      replacement.owner?.close();
    }
  }
}
