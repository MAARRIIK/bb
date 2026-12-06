import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  internal_DO_NOT_USE_RuntimeAuthProviderProcessManager as AuthManager,
  type AgentRuntimeBridgeLaunch,
} from "@bb/agent-runtime";
import type {
  HostDaemonBridgeLaunch,
  HostDaemonOnlineRpcCommand,
} from "@bb/host-daemon-contract";
import {
  providerProfileSignInAdmissionSchema,
  providerProfileSignInContextResultSchema,
  providerProfileSignInViewSchema,
  type ProviderProfileSignInAdmission,
  type ProviderProfileSignInContextResult,
  type ProviderProfileSignInView,
} from "@bb/provider-bridge-protocol";
import { ExpectedCommandDispatchError } from "./command-dispatch-support.js";

const commandTypes = [
  "provider.profile.signin.context",
  "provider.profile.signin.start",
  "provider.profile.signin.status",
  "provider.profile.signin.cancel",
] as const;
type SignInCommandType = (typeof commandTypes)[number];
type SignInCommand<T extends SignInCommandType = SignInCommandType> = Extract<
  HostDaemonOnlineRpcCommand,
  { type: T }
>;
type AdmissionCommand = Exclude<
  SignInCommand,
  SignInCommand<"provider.profile.signin.context">
>;
const MAX_CONTEXTS = 32;
const MAX_ADMISSIONS = 256;

export function isProviderProfileSignInCommandType(
  value: string,
): value is SignInCommandType {
  return commandTypes.some((type) => value === type);
}

type FailureCode =
  | "provider_profile_signin_unavailable"
  | "provider_profile_signin_scope_changed"
  | "provider_profile_signin_conflict"
  | "provider_profile_signin_failed"
  | "provider_profile_signin_quiescence_unknown";
const failures: Record<FailureCode, string> = {
  provider_profile_signin_unavailable: "Profile sign-in is unavailable",
  provider_profile_signin_scope_changed: "Profile sign-in scope changed",
  provider_profile_signin_conflict: "Profile sign-in admission conflicts",
  provider_profile_signin_failed: "Profile sign-in failed",
  provider_profile_signin_quiescence_unknown:
    "Profile sign-in cleanup is unconfirmed",
};
class SignInFailure extends ExpectedCommandDispatchError {
  constructor(readonly authCode: FailureCode) {
    super(authCode, failures[authCode]);
  }
}
export function sanitizeProviderProfileSignInError(
  error: unknown,
): ExpectedCommandDispatchError {
  return new SignInFailure(
    error instanceof SignInFailure
      ? error.authCode
      : "provider_profile_signin_failed",
  );
}

type ContextHandle = {
  profileId: string;
  launch: HostDaemonBridgeLaunch;
  runtimeLaunch: AgentRuntimeBridgeLaunch;
  processHandle: Readonly<object>;
  context: ProviderProfileSignInContextResult;
};
type StartedAdmission = {
  handle: ContextHandle;
  admission: ProviderProfileSignInAdmission;
};
type AuthSession = {
  sessionId: string;
  manager: AuthManager | null;
  handles: ContextHandle[];
  admissions: Map<string, StartedAdmission>;
  pendingContexts: number;
};
type ManagerOptions = ConstructorParameters<typeof AuthManager>[0];
type SignInOptions = {
  hostId: string;
  dataDir: string;
  bridgeBundleDir?: string;
  resolveBridgeLaunch(
    launch: HostDaemonBridgeLaunch,
  ): Promise<AgentRuntimeBridgeLaunch>;
  createManager?(options: ManagerOptions): AuthManager;
};

export class ProviderProfileSignIn {
  private session: AuthSession | null = null;
  private retirement: Promise<void> = Promise.resolve();
  private poisoned = false;
  private stopped = false;
  private readonly options: SignInOptions;
  constructor(options: SignInOptions) {
    this.options = Object.freeze({ ...options });
  }

  setSession(sessionId: string | null): void {
    if (
      this.session?.sessionId === sessionId ||
      (sessionId === null && this.session === null)
    )
      return;
    const previous = this.session;
    this.session =
      this.stopped || sessionId === null
        ? null
        : {
            sessionId,
            manager: null,
            handles: [],
            admissions: new Map(),
            pendingContexts: 0,
          };
    if (previous?.manager !== null && previous?.manager !== undefined) {
      const cleanup = previous.manager.shutdown();
      this.retirement = Promise.all([this.retirement, cleanup]).then(
        () => undefined,
        () => {
          this.poisoned = true;
        },
      );
    }
  }

  captureSessionFence(): () => boolean {
    const session = this.session;
    return () =>
      session !== null &&
      this.session === session &&
      !this.stopped &&
      !this.poisoned;
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    this.setSession(null);
    await this.retirement;
    if (this.poisoned)
      throw new SignInFailure("provider_profile_signin_quiescence_unknown");
  }

  private requireSession(
    command: SignInCommand,
    signal: AbortSignal,
  ): AuthSession {
    const session = this.session;
    if (session === null || this.stopped)
      throw new SignInFailure("provider_profile_signin_unavailable");
    this.guard(session, command, signal);
    return session;
  }

  private guard(
    session: AuthSession,
    command: SignInCommand,
    signal: AbortSignal,
  ): void {
    if (this.poisoned)
      throw new SignInFailure("provider_profile_signin_quiescence_unknown");
    if (
      this.stopped ||
      this.session !== session ||
      command.hostId !== this.options.hostId ||
      command.hostSessionId !== session.sessionId ||
      signal.aborted
    )
      throw new SignInFailure("provider_profile_signin_scope_changed");
  }

  private async manager(
    session: AuthSession,
    command: SignInCommand,
    signal: AbortSignal,
  ): Promise<AuthManager> {
    await this.retirement;
    this.guard(session, command, signal);
    if (session.manager !== null) return session.manager;
    const workspacePath = join(
      this.options.dataDir,
      "provider-maintenance-workspace",
    );
    await mkdir(workspacePath, { recursive: true });
    this.guard(session, command, signal);
    if (session.manager !== null) return session.manager;
    const managerOptions: ManagerOptions = {
      workspacePath,
      authScope: {
        hostId: this.options.hostId,
        hostSessionId: session.sessionId,
      },
      ...(this.options.bridgeBundleDir === undefined
        ? {}
        : { bridgeBundleDir: this.options.bridgeBundleDir }),
    };
    const manager =
      this.options.createManager?.(managerOptions) ??
      new AuthManager(managerOptions);
    session.manager = manager;
    if (this.session !== session) {
      this.retirement = Promise.all([this.retirement, manager.shutdown()]).then(
        () => undefined,
        () => {
          this.poisoned = true;
        },
      );
    }
    this.guard(session, command, signal);
    return manager;
  }

  private async withAbort<T>(
    session: AuthSession,
    scope: { providerId: string; bridgeLaunch: AgentRuntimeBridgeLaunch },
    signal: AbortSignal,
    lease: () => Readonly<object> | null,
    work: () => Promise<T>,
  ): Promise<T> {
    const cleanup: { pending: Promise<void> | null } = { pending: null };
    const abort = (): void => {
      if (cleanup.pending !== null || session.manager === null) return;
      const expectedHandle = lease();
      if (
        expectedHandle === null ||
        session.manager.captureProviderHandle(scope) !== expectedHandle
      )
        return;
      cleanup.pending = session.manager
        .shutdownProvider({ ...scope, expectedHandle })
        .catch(() => {
          this.poisoned = true;
        });
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    try {
      if (signal.aborted)
        throw new SignInFailure("provider_profile_signin_scope_changed");
      return await work();
    } finally {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) abort();
      if (cleanup.pending !== null) await cleanup.pending;
    }
  }

  async context(
    input: SignInCommand<"provider.profile.signin.context">,
    signal: AbortSignal,
  ): Promise<ProviderProfileSignInContextResult> {
    try {
      const command = structuredClone(input);
      const session = this.requireSession(command, signal);
      const existing = session.handles.find(
        (handle) =>
          handle.profileId === command.profileId &&
          isDeepStrictEqual(handle.launch, command.bridgeLaunch),
      );
      if (
        session.pendingContexts >= MAX_CONTEXTS ||
        (existing === undefined &&
          session.handles.length + session.pendingContexts >= MAX_CONTEXTS)
      )
        throw new SignInFailure("provider_profile_signin_unavailable");
      session.pendingContexts += 1;
      try {
        const runtimeLaunch = await this.options.resolveBridgeLaunch(
          command.bridgeLaunch,
        );
        this.guard(session, command, signal);
        const manager = await this.manager(session, command, signal);
        this.guard(session, command, signal);
        const scope = {
          providerId: command.providerId,
          bridgeLaunch: runtimeLaunch,
        };
        let processHandle: Readonly<object> | null = null;
        const context = await this.withAbort(
          session,
          scope,
          signal,
          () => processHandle,
          async () => {
            await manager.ensureProvider(scope);
            processHandle = manager.captureProviderHandle(scope);
            this.guard(session, command, signal);
            if (processHandle === null)
              throw new SignInFailure("provider_profile_signin_scope_changed");
            return manager.request({
              ...scope,
              expectedHandle: processHandle,
              method: "provider/account/profiles/sign-in/context",
              params: {
                providerId: command.providerId,
                profileId: command.profileId,
              },
              resultSchema: providerProfileSignInContextResultSchema,
            });
          },
        );
        if (
          processHandle === null ||
          manager.captureProviderHandle(scope) !== processHandle
        )
          throw new SignInFailure("provider_profile_signin_scope_changed");
        this.guard(session, command, signal);
        const current = session.handles.find(
          (handle) =>
            handle.profileId === command.profileId &&
            isDeepStrictEqual(handle.launch, command.bridgeLaunch) &&
            isDeepStrictEqual(handle.context, context) &&
            handle.processHandle === processHandle,
        );
        if (current === undefined) {
          if (session.handles.length >= MAX_CONTEXTS)
            throw new SignInFailure("provider_profile_signin_unavailable");
          session.handles.push({
            profileId: command.profileId,
            launch: command.bridgeLaunch,
            runtimeLaunch,
            processHandle,
            context,
          });
        }
        return { ...context };
      } finally {
        session.pendingContexts -= 1;
      }
    } catch (error) {
      throw sanitizeProviderProfileSignInError(error);
    }
  }

  start(
    command: SignInCommand<"provider.profile.signin.start">,
    signal: AbortSignal,
  ): Promise<ProviderProfileSignInView> {
    return this.operate(command, signal);
  }
  status(
    command: SignInCommand<"provider.profile.signin.status">,
    signal: AbortSignal,
  ): Promise<ProviderProfileSignInView> {
    return this.operate(command, signal);
  }
  cancel(
    command: SignInCommand<"provider.profile.signin.cancel">,
    signal: AbortSignal,
  ): Promise<ProviderProfileSignInView> {
    return this.operate(command, signal);
  }

  private async operate(
    input: AdmissionCommand,
    signal: AbortSignal,
  ): Promise<ProviderProfileSignInView> {
    try {
      const command = structuredClone(input);
      const session = this.requireSession(command, signal);
      const handle = session.handles.find(
        (handle) =>
          handle.profileId === command.profileId &&
          isDeepStrictEqual(handle.launch, command.bridgeLaunch) &&
          handle.context.bridgeEpoch === command.bridgeEpoch &&
          handle.context.profileFingerprint === command.profileFingerprint,
      );
      if (handle === undefined || session.manager === null)
        throw new SignInFailure("provider_profile_signin_scope_changed");
      const { type } = command;
      const admission = providerProfileSignInAdmissionSchema.parse({
        hostId: command.hostId,
        hostSessionId: command.hostSessionId,
        providerId: command.providerId,
        profileId: command.profileId,
        profileFingerprint: command.profileFingerprint,
        runId: command.runId,
        generation: command.generation,
        bridgeEpoch: command.bridgeEpoch,
        deadlineAt: command.deadlineAt,
      });
      const key = JSON.stringify([admission.runId, admission.generation]);
      const previous = session.admissions.get(key);
      if (
        previous !== undefined &&
        (previous.handle !== handle ||
          !isDeepStrictEqual(previous.admission, admission))
      )
        throw new SignInFailure("provider_profile_signin_conflict");
      if (previous === undefined) {
        if (
          type !== "provider.profile.signin.start" ||
          session.admissions.size >= MAX_ADMISSIONS
        )
          throw new SignInFailure("provider_profile_signin_conflict");
        session.admissions.set(key, { handle, admission });
      }
      this.guard(session, command, signal);
      const scope = {
        providerId: command.providerId,
        bridgeLaunch: handle.runtimeLaunch,
      };
      const manager = session.manager;
      if (manager.captureProviderHandle(scope) !== handle.processHandle)
        throw new SignInFailure("provider_profile_signin_scope_changed");
      const method =
        type === "provider.profile.signin.start"
          ? "provider/account/profiles/sign-in/start"
          : type === "provider.profile.signin.status"
            ? "provider/account/profiles/sign-in/status"
            : "provider/account/profiles/sign-in/cancel";
      const result = await this.withAbort(
        session,
        scope,
        signal,
        () => handle.processHandle,
        () =>
          manager.request({
            expectedHandle: handle.processHandle,
            ...scope,
            method,
            params: admission,
            resultSchema: providerProfileSignInViewSchema,
          }),
      );
      this.guard(session, command, signal);
      if (
        manager.captureProviderHandle(scope) !== handle.processHandle ||
        !session.handles.includes(handle) ||
        result.runId !== admission.runId ||
        result.generation !== admission.generation ||
        result.bridgeEpoch !== admission.bridgeEpoch ||
        result.profileId !== admission.profileId ||
        result.deadlineAt !== admission.deadlineAt
      )
        throw new SignInFailure("provider_profile_signin_scope_changed");
      return result;
    } catch (error) {
      throw sanitizeProviderProfileSignInError(error);
    }
  }
}
