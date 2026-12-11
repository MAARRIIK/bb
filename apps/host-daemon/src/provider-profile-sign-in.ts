import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  internal_DO_NOT_USE_RuntimeAuthProviderProcessManager as AuthManager,
  type AgentRuntimeBridgeLaunch,
} from "@bb/agent-runtime";
import {
  parseHostDaemonOnlineRpcResultForCommand,
  type HostDaemonBridgeLaunch,
  type HostDaemonOnlineRpcCommand,
  type HostDaemonOnlineRpcResult,
} from "@bb/host-daemon-contract";
import {
  providerProfileSignInAdmissionSchema,
  providerProfileSignInContextResultSchema,
  providerProfileSignInViewSchema,
  type ProviderProfileSignInAdmission,
  type ProviderProfileSignInContextResult,
  type ProviderProfileSignInView,
} from "@bb/provider-bridge-protocol";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperCurrentAuthoritySchema,
  internalProviderAuthKeeperCleanupPreparationResultSchema,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperProofFactHashInput,
  internalProviderAuthKeeperRetirementEvidenceSchema,
  internalProviderAuthKeeperRenewalAuthoritySchema,
  internalProviderAuthKeeperServerRetirementCasSchema,
  internalProviderAuthKeeperTimingSchema,
  type InternalProviderAuthKeeperAttemptPin,
  type InternalProviderAuthKeeperLeasePin,
  type InternalProviderAuthKeeperRetirementEvidence,
  type InternalProviderAuthKeeperServerRetirementCas,
  type InternalProviderAuthKeeperCurrentAuthority,
  type InternalProviderAuthKeeperRunBinding,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  createRuntimeAuthKeeperCleanupPreparationAuthority,
  RuntimeAuthKeeperInventory,
  RuntimeAuthKeeperPrivateRecoveryClient,
} from "@bb/agent-runtime/internal-auth-keeper-recovery";
import { ExpectedCommandDispatchError } from "./command-dispatch-support.js";
import { resolveProviderProfileSignInSocketRoot } from "./provider-profile-sign-in-socket-root.js";

const commandTypes = [
  "provider.profile.signin.context",
  "provider.profile.signin.start",
  "provider.profile.signin.status",
  "provider.profile.signin.cancel",
  "provider.profile.signin.discover",
  "provider.profile.signin.cleanup",
  "provider.profile.signin.retirement_ack",
  "provider.profile.signin.prepare_cleanup",
] as const;
type SignInCommandType = (typeof commandTypes)[number];
type SignInCommand<T extends SignInCommandType = SignInCommandType> = Extract<
  HostDaemonOnlineRpcCommand,
  { type: T }
>;
type NativeOperationCommand = SignInCommand<
  | "provider.profile.signin.start"
  | "provider.profile.signin.status"
  | "provider.profile.signin.cancel"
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

export function isProviderProfileSignInRecoveryCommandType(
  value: string,
): boolean {
  return (
    value === "provider.profile.signin.discover" ||
    value === "provider.profile.signin.cleanup" ||
    value === "provider.profile.signin.retirement_ack" ||
    value === "provider.profile.signin.prepare_cleanup"
  );
}

type ManagerScope = Parameters<AuthManager["ensureProvider"]>[0];
type ManagerOptions = ConstructorParameters<typeof AuthManager>[0];
type KeeperMetadata = NonNullable<
  ReturnType<AuthManager["capturedKeeperEvidence"]>
>;
type VerifiedFact = KeeperMetadata & {
  retirementEvidence: InternalProviderAuthKeeperRetirementEvidence;
};
type Attempt = {
  attemptPin: InternalProviderAuthKeeperAttemptPin;
  attemptPinHash: string;
  timing: ManagerScope["timing"];
  renewalAuthority: ManagerScope["renewalAuthority"];
  launch: HostDaemonBridgeLaunch;
  manager: AuthManager | null;
  casAccepted: boolean;
};
type ContextHandle = {
  attempt: Attempt;
  scope: ManagerScope;
  processHandle: Readonly<object>;
  context: ProviderProfileSignInContextResult;
};
type AuthSession = {
  sessionId: string;
  credentialEnrollmentId: string;
  manager: AuthManager | null;
  handles: ContextHandle[];
  attempts: Map<string, Attempt>;
  admissions: Map<
    string,
    { handle: ContextHandle; admission: ProviderProfileSignInAdmission }
  >;
  pendingContexts: number;
};
type SignInOptions = {
  hostId: string;
  daemonIncarnation: string;
  dataDir: string;
  bridgeBundleDir?: string;
  resolveBridgeLaunch(
    launch: HostDaemonBridgeLaunch,
  ): Promise<AgentRuntimeBridgeLaunch>;
  createManager?(options: ManagerOptions): AuthManager;
};
function sha(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
function pinHash(pin: InternalProviderAuthKeeperAttemptPin): string {
  return sha(
    internalProviderAuthKeeperHashInput(
      INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
      pin,
    ),
  );
}
function leaseHash(pin: InternalProviderAuthKeeperLeasePin): string {
  return sha(
    internalProviderAuthKeeperHashInput(
      INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
      pin,
    ),
  );
}

export class ProviderProfileSignIn {
  private session: AuthSession | null = null;
  private retirement: Promise<void> = Promise.resolve();
  private readonly blockedAttempts = new Map<string, Attempt>();
  private readonly ownedAttempts = new Map<string, Attempt>();
  private readonly verifiedFacts = new Map<string, VerifiedFact>();
  private unscopedPoison = false;
  private stopped = false;
  private readonly options: SignInOptions;
  constructor(options: SignInOptions) {
    this.options = Object.freeze({ ...options });
  }

  setSession(
    identity: { sessionId: string; credentialEnrollmentId: string } | null,
  ): void {
    const parsed =
      identity === null
        ? null
        : internalProviderAuthKeeperCurrentAuthoritySchema.safeParse({
            hostId: this.options.hostId,
            currentHostSessionId: identity.sessionId,
            currentEnrollmentId: identity.credentialEnrollmentId,
            currentDaemonIncarnation: this.options.daemonIncarnation,
          });
    const next = parsed !== null && parsed.success ? parsed.data : null;
    if (
      this.session !== null &&
      next !== null &&
      this.session.sessionId === next.currentHostSessionId &&
      this.session.credentialEnrollmentId === next.currentEnrollmentId
    )
      return;
    if (this.session === null && next === null) return;
    const previous = this.session;
    this.session =
      this.stopped || next === null
        ? null
        : {
            sessionId: next.currentHostSessionId,
            credentialEnrollmentId: next.currentEnrollmentId,
            manager: null,
            handles: [],
            attempts: new Map(),
            admissions: new Map(),
            pendingContexts: 0,
          };
    if (previous?.manager !== null && previous?.manager !== undefined)
      this.trackRetirement(previous, previous.manager.shutdown());
  }
  private trackRetirement(previous: AuthSession, work: Promise<void>): void {
    this.retirement = Promise.all([this.retirement, work]).then(
      () => undefined,
      () => {
        if (previous.attempts.size === 0) this.unscopedPoison = true;
        for (const [hash, attempt] of previous.attempts)
          if (!attempt.casAccepted) this.blockedAttempts.set(hash, attempt);
      },
    );
  }
  private poisoned(): boolean {
    return this.unscopedPoison || this.blockedAttempts.size > 0;
  }
  captureSessionFence(options: { recovery?: boolean } = {}): () => boolean {
    const session = this.session;
    const recovery = options.recovery === true;
    return () =>
      session !== null &&
      this.session === session &&
      !this.stopped &&
      (recovery || !this.poisoned());
  }
  async shutdown(): Promise<void> {
    this.stopped = true;
    this.setSession(null);
    await this.retirement;
    if (this.poisoned())
      throw new SignInFailure("provider_profile_signin_quiescence_unknown");
  }
  private authority(
    session: AuthSession,
  ): InternalProviderAuthKeeperCurrentAuthority {
    return internalProviderAuthKeeperCurrentAuthoritySchema.parse({
      hostId: this.options.hostId,
      currentEnrollmentId: session.credentialEnrollmentId,
      currentHostSessionId: session.sessionId,
      currentDaemonIncarnation: this.options.daemonIncarnation,
    });
  }
  private guard(
    session: AuthSession,
    signal: AbortSignal,
    cleanup = false,
  ): void {
    if (this.stopped || this.session !== session || signal.aborted)
      throw new SignInFailure("provider_profile_signin_scope_changed");
    if (!cleanup && this.poisoned())
      throw new SignInFailure("provider_profile_signin_quiescence_unknown");
  }
  private nativeSession(
    command:
      | SignInCommand<"provider.profile.signin.context">
      | NativeOperationCommand,
    signal: AbortSignal,
  ): AuthSession {
    const session = this.session;
    if (session === null)
      throw new SignInFailure("provider_profile_signin_unavailable");
    this.guard(session, signal);
    if (
      command.hostId !== this.options.hostId ||
      command.hostSessionId !== session.sessionId
    )
      throw new SignInFailure("provider_profile_signin_scope_changed");
    return session;
  }
  private recoverySession(
    expected: InternalProviderAuthKeeperCurrentAuthority,
    signal: AbortSignal,
  ): AuthSession {
    const session = this.session;
    if (session === null)
      throw new SignInFailure("provider_profile_signin_unavailable");
    this.guard(session, signal, true);
    if (
      !isDeepStrictEqual(
        internalProviderAuthKeeperCurrentAuthoritySchema.parse(expected),
        this.authority(session),
      )
    )
      throw new SignInFailure("provider_profile_signin_scope_changed");
    return session;
  }
  private async manager(
    session: AuthSession,
    signal: AbortSignal,
  ): Promise<AuthManager> {
    await this.retirement;
    this.guard(session, signal);
    if (session.manager !== null) return session.manager;
    const workspacePath = join(
      this.options.dataDir,
      "provider-maintenance-workspace",
    );
    await mkdir(workspacePath, { recursive: true });
    this.guard(session, signal);
    if (session.manager !== null) return session.manager;
    const socketRoot = await resolveProviderProfileSignInSocketRoot(() =>
      this.guard(session, signal),
    );
    this.guard(session, signal);
    if (session.manager !== null) return session.manager;
    const options: ManagerOptions = {
      workspacePath,
      authScope: {
        hostId: this.options.hostId,
        hostSessionId: session.sessionId,
      },
      persistentOwner: {
        inventoryRoot: join(this.options.dataDir, "provider-auth-keepers"),
        socketRoot,
        currentAuthority: this.authority(session),
      },
      ...(this.options.bridgeBundleDir === undefined
        ? {}
        : { bridgeBundleDir: this.options.bridgeBundleDir }),
    };
    const manager =
      this.options.createManager?.(options) ?? new AuthManager(options);
    session.manager = manager;
    if (this.session !== session)
      this.trackRetirement(session, manager.shutdown());
    this.guard(session, signal);
    return manager;
  }
  private async withAbort<T>(
    session: AuthSession,
    scope: ManagerScope,
    signal: AbortSignal,
    lease: () => Readonly<object> | null,
    work: () => Promise<T>,
  ): Promise<T> {
    const cleanup: { pending: Promise<void> | null } = { pending: null };
    const abort = () => {
      if (cleanup.pending !== null || session.manager === null) return;
      const handle = lease() ?? session.manager.captureProviderHandle(scope);
      if (
        handle !== null &&
        session.manager.captureProviderHandle(scope) !== handle
      )
        return;
      cleanup.pending = session.manager
        .shutdownProvider({
          ...scope,
          ...(handle === null
            ? { startupOnly: true as const }
            : { expectedHandle: handle }),
        })
        .catch(() => {
          const attempt = session.attempts.get(pinHash(scope.attemptPin));
          if (attempt !== undefined)
            this.blockedAttempts.set(attempt.attemptPinHash, attempt);
          else this.unscopedPoison = true;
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
  private keeperPins(metadata: KeeperMetadata) {
    return {
      attemptPinHash: metadata.attemptPinHash,
      leasePin: metadata.leasePin,
      leasePinHash: metadata.leasePinHash,
    };
  }
  private keeperOperation(metadata: KeeperMetadata) {
    return {
      ...this.keeperPins(metadata),
      bindingAck: metadata.bindingAck,
      retirementEvidence: metadata.retirementEvidence,
    };
  }
  private remember(metadata: KeeperMetadata): void {
    const pins = this.resource(metadata);
    if (metadata.retirementEvidence !== null) {
      const evidence = internalProviderAuthKeeperRetirementEvidenceSchema.parse(
        metadata.retirementEvidence,
      );
      if (evidence.kind === "native-retired") {
        const binding = evidence.binding;
        if (
          evidence.attemptPinHash !== pins.attemptPinHash ||
          evidence.leaseId !== pins.leasePin.leaseId ||
          evidence.keeperIncarnation !== pins.leasePin.keeperIncarnation ||
          evidence.anchorIncarnation !== pins.leasePin.anchorIncarnation ||
          evidence.workerIncarnation !== pins.leasePin.workerIncarnation ||
          (binding !== null &&
            (binding.ownerServerEpoch !==
              pins.attemptPin.originalOwnerServerEpoch ||
              binding.runId !== pins.attemptPin.runId ||
              binding.generation !== pins.attemptPin.generation ||
              binding.deadlineAt !== pins.attemptPin.deadlineAt))
        )
          throw new SignInFailure("provider_profile_signin_conflict");
      } else if (
        evidence.decision.attemptPinHash !== pins.attemptPinHash ||
        evidence.decision.leasePinHash !== pins.leasePinHash ||
        evidence.decision.winnerGrant.leaseId !== pins.leasePin.leaseId ||
        metadata.bindingAck !== null
      )
        throw new SignInFailure("provider_profile_signin_conflict");
    }
    const previous = this.verifiedFacts.get(metadata.attemptPinHash);
    if (
      previous !== undefined &&
      (!isDeepStrictEqual(previous.attemptPin, metadata.attemptPin) ||
        !isDeepStrictEqual(previous.leasePin, metadata.leasePin) ||
        previous.leasePinHash !== metadata.leasePinHash ||
        (metadata.retirementEvidence !== null &&
          internalProviderAuthKeeperProofFactHashInput(
            previous.retirementEvidence,
          ) !==
            internalProviderAuthKeeperProofFactHashInput(
              metadata.retirementEvidence,
            )))
    )
      throw new SignInFailure("provider_profile_signin_conflict");
    if (metadata.retirementEvidence !== null)
      this.verifiedFacts.set(metadata.attemptPinHash, {
        ...metadata,
        retirementEvidence: metadata.retirementEvidence,
      });
  }
  async context(
    input: SignInCommand<"provider.profile.signin.context">,
    signal: AbortSignal,
  ): Promise<HostDaemonOnlineRpcResult<"provider.profile.signin.context">> {
    try {
      const command = structuredClone(input);
      const session = this.nativeSession(command, signal);
      const attemptPin = internalProviderAuthKeeperAttemptPinSchema.parse(
        command.attemptPin,
      );
      const attemptPinHash = pinHash(attemptPin);
      const authority = this.authority(session);
      const timing = internalProviderAuthKeeperTimingSchema.parse(
        command.timing,
      );
      const renewalAuthority = internalProviderAuthKeeperRenewalAuthoritySchema
        .nullable()
        .parse(command.renewalAuthority);
      if (
        attemptPinHash !== command.attemptPinHash ||
        attemptPin.hostId !== authority.hostId ||
        attemptPin.originalHostSessionId !== authority.currentHostSessionId ||
        attemptPin.originalEnrollmentId !== authority.currentEnrollmentId ||
        attemptPin.originalDaemonIncarnation !==
          authority.currentDaemonIncarnation ||
        attemptPin.providerId !== command.providerId ||
        attemptPin.profileId !== command.profileId ||
        attemptPin.deadlineAt <= Date.now() ||
        sha(internalProviderAuthKeeperCanonicalJson(command.bridgeLaunch)) !==
          attemptPin.launchDigest
      )
        throw new SignInFailure("provider_profile_signin_scope_changed");
      const previous = session.attempts.get(attemptPinHash);
      if (
        previous !== undefined &&
        (!isDeepStrictEqual(previous.attemptPin, attemptPin) ||
          !isDeepStrictEqual(previous.timing, timing) ||
          !isDeepStrictEqual(previous.renewalAuthority, renewalAuthority) ||
          !isDeepStrictEqual(previous.launch, command.bridgeLaunch))
      )
        throw new SignInFailure("provider_profile_signin_conflict");
      const attempt = previous ?? {
        attemptPin,
        attemptPinHash,
        timing,
        renewalAuthority,
        launch: command.bridgeLaunch,
        manager: null,
        casAccepted: false,
      };
      if (
        session.pendingContexts >= MAX_CONTEXTS ||
        (previous === undefined && session.attempts.size >= MAX_CONTEXTS)
      )
        throw new SignInFailure("provider_profile_signin_unavailable");
      session.attempts.set(attemptPinHash, attempt);
      this.ownedAttempts.set(attemptPinHash, attempt);
      session.pendingContexts++;
      try {
        const runtimeLaunch = await this.options.resolveBridgeLaunch(
          command.bridgeLaunch,
        );
        this.guard(session, signal);
        const manager = await this.manager(session, signal);
        attempt.manager = manager;
        const scope: ManagerScope = {
          providerId: "codex",
          profileId: command.profileId,
          attemptPin,
          timing,
          renewalAuthority,
          admittedLaunch: command.bridgeLaunch,
          bridgeLaunch: runtimeLaunch,
        };
        let handle: Readonly<object> | null = null;
        const context = await this.withAbort(
          session,
          scope,
          signal,
          () => handle,
          async () => {
            await manager.ensureProvider(scope);
            handle = manager.captureProviderHandle(scope);
            this.guard(session, signal);
            if (handle === null)
              throw new SignInFailure("provider_profile_signin_scope_changed");
            return manager.request({
              ...scope,
              expectedHandle: handle,
              method: "provider/account/profiles/sign-in/context",
              params: {
                ...(attemptPin.operation
                  ? { operation: attemptPin.operation }
                  : {}),
                providerId: command.providerId,
                profileId: command.profileId,
              },
              resultSchema: providerProfileSignInContextResultSchema,
            });
          },
        );
        if (handle === null || manager.captureProviderHandle(scope) !== handle)
          throw new SignInFailure("provider_profile_signin_scope_changed");
        this.guard(session, signal);
        const metadata = manager.capturedKeeperEvidence(handle);
        if (
          metadata === null ||
          !isDeepStrictEqual(metadata.attemptPin, attemptPin) ||
          metadata.attemptPinHash !== attemptPinHash ||
          metadata.leasePinHash !== leaseHash(metadata.leasePin)
        )
          throw new SignInFailure("provider_profile_signin_scope_changed");
        const existing = session.handles.find(
          (value) =>
            value.attempt.attemptPinHash === attemptPinHash &&
            value.processHandle === handle,
        );
        if (existing === undefined)
          session.handles.push({
            attempt,
            scope,
            processHandle: handle,
            context,
          });
        return parseHostDaemonOnlineRpcResultForCommand(command, {
          context,
          keeper: this.keeperPins(metadata),
        });
      } finally {
        session.pendingContexts--;
      }
    } catch (error) {
      throw sanitizeProviderProfileSignInError(error);
    }
  }
  start(
    command: SignInCommand<"provider.profile.signin.start">,
    signal: AbortSignal,
  ) {
    return this.operate(command, signal);
  }
  status(
    command: SignInCommand<"provider.profile.signin.status">,
    signal: AbortSignal,
  ) {
    return this.operate(command, signal);
  }
  cancel(
    command: SignInCommand<"provider.profile.signin.cancel">,
    signal: AbortSignal,
  ) {
    return this.operate(command, signal);
  }
  private async operate(
    input: NativeOperationCommand,
    signal: AbortSignal,
  ): Promise<HostDaemonOnlineRpcResult<"provider.profile.signin.start">> {
    try {
      const command = structuredClone(input);
      const session = this.nativeSession(command, signal);
      const handle = session.handles.find(
        (value) =>
          value.attempt.attemptPinHash === command.attemptPinHash &&
          value.attempt.attemptPin.profileId === command.profileId &&
          isDeepStrictEqual(value.attempt.launch, command.bridgeLaunch) &&
          value.context.bridgeEpoch === command.bridgeEpoch &&
          value.context.profileFingerprint === command.profileFingerprint,
      );
      if (handle === undefined || session.manager === null)
        throw new SignInFailure("provider_profile_signin_scope_changed");
      const manager = session.manager;
      const metadata = manager.capturedKeeperEvidence(handle.processHandle);
      if (
        metadata === null ||
        metadata.attemptPinHash !== command.attemptPinHash ||
        metadata.leasePinHash !== command.leasePinHash ||
        metadata.leasePinHash !== leaseHash(metadata.leasePin)
      )
        throw new SignInFailure("provider_profile_signin_scope_changed");
      const pin = handle.attempt.attemptPin;
      const admission = providerProfileSignInAdmissionSchema.parse({
        ...(command.operation ? { operation: command.operation } : {}),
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
      if (
        admission.runId !== pin.runId ||
        admission.generation !== pin.generation ||
        admission.deadlineAt !== pin.deadlineAt ||
        admission.operation !== pin.operation
      )
        throw new SignInFailure("provider_profile_signin_conflict");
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
          command.type === "provider.profile.signin.status" ||
          session.admissions.size >= MAX_ADMISSIONS
        )
          throw new SignInFailure("provider_profile_signin_conflict");
        session.admissions.set(key, { handle, admission });
      }
      this.guard(session, signal);
      const method =
        command.type === "provider.profile.signin.start"
          ? "provider/account/profiles/sign-in/start"
          : command.type === "provider.profile.signin.status"
            ? "provider/account/profiles/sign-in/status"
            : "provider/account/profiles/sign-in/cancel";
      let view: ProviderProfileSignInView | null;
      try {
        view = await this.withAbort(
          session,
          handle.scope,
          signal,
          () => handle.processHandle,
          () =>
            manager.request({
              ...handle.scope,
              expectedHandle: handle.processHandle,
              method,
              params: admission,
              resultSchema: providerProfileSignInViewSchema,
            }),
        );
      } catch (error) {
        const retired = manager.capturedKeeperEvidence(handle.processHandle);
        if (
          command.type !== "provider.profile.signin.cancel" ||
          retired?.retirementEvidence == null ||
          !manager.confirmProviderHandleResponse(
            handle.scope,
            handle.processHandle,
            admission,
            null,
          )
        )
          throw error;
        view = null;
      }
      const result = manager.capturedKeeperEvidence(handle.processHandle);
      if (
        result === null ||
        !manager.confirmProviderHandleResponse(
          handle.scope,
          handle.processHandle,
          admission,
          view,
        )
      )
        throw new SignInFailure("provider_profile_signin_scope_changed");
      this.remember(result);
      this.guard(session, signal);
      return parseHostDaemonOnlineRpcResultForCommand(command, {
        kind: view === null ? "retirement" : "view",
        view,
        keeper: this.keeperOperation(result),
      });
    } catch (error) {
      throw sanitizeProviderProfileSignInError(error);
    }
  }
  private resource(input: {
    attemptPin: InternalProviderAuthKeeperAttemptPin;
    attemptPinHash: string;
    leasePin: InternalProviderAuthKeeperLeasePin;
    leasePinHash: string;
  }) {
    const attemptPin = internalProviderAuthKeeperAttemptPinSchema.parse(
      input.attemptPin,
    );
    const leasePin = internalProviderAuthKeeperLeasePinSchema.parse(
      input.leasePin,
    );
    if (
      pinHash(attemptPin) !== input.attemptPinHash ||
      leasePin.attemptPinHash !== input.attemptPinHash ||
      leaseHash(leasePin) !== input.leasePinHash ||
      attemptPin.hostId !== this.options.hostId
    )
      throw new SignInFailure("provider_profile_signin_scope_changed");
    return {
      attemptPin,
      attemptPinHash: input.attemptPinHash,
      leasePin,
      leasePinHash: input.leasePinHash,
    };
  }
  private async recoveryClient(
    session: AuthSession,
    pins: ReturnType<ProviderProfileSignIn["resource"]>,
    signal: AbortSignal,
  ) {
    const socketRoot = await resolveProviderProfileSignInSocketRoot(() =>
      this.guard(session, signal, true),
    );
    this.guard(session, signal, true);
    const client = await RuntimeAuthKeeperPrivateRecoveryClient.open({
      inventoryRoot: join(this.options.dataDir, "provider-auth-keepers"),
      socketRoot,
      ...pins,
      currentAuthority: this.authority(session),
    });
    this.guard(session, signal, true);
    return client;
  }
  async prepareCleanup(
    input: SignInCommand<"provider.profile.signin.prepare_cleanup">,
    signal: AbortSignal,
  ): Promise<
    HostDaemonOnlineRpcResult<"provider.profile.signin.prepare_cleanup">
  > {
    try {
      const command = structuredClone(input);
      const session = this.recoverySession(command.currentAuthority, signal);
      const attemptPin = internalProviderAuthKeeperAttemptPinSchema.parse(
        command.attemptPin,
      );
      const renewalAuthority = internalProviderAuthKeeperRenewalAuthoritySchema
        .nullable()
        .parse(command.renewalAuthority);
      if (
        pinHash(attemptPin) !== command.attemptPinHash ||
        attemptPin.hostId !== this.options.hostId
      )
        throw new SignInFailure("provider_profile_signin_scope_changed");
      if (renewalAuthority !== null) {
        const grant = renewalAuthority.grant;
        if (
          grant.nextAttemptPinHash !== command.attemptPinHash ||
          grant.hostId !== attemptPin.hostId ||
          grant.providerId !== attemptPin.providerId ||
          grant.profileId !== attemptPin.profileId ||
          grant.currentEnrollmentId !== attemptPin.originalEnrollmentId ||
          grant.currentHostSessionId !== attemptPin.originalHostSessionId ||
          grant.currentDaemonIncarnation !==
            attemptPin.originalDaemonIncarnation ||
          renewalAuthority.retirementCas.evidenceDigest !==
            sha(
              internalProviderAuthKeeperProofFactHashInput(
                renewalAuthority.previousProof,
              ),
            )
        )
          throw new SignInFailure("provider_profile_signin_conflict");
      }
      const authority = createRuntimeAuthKeeperCleanupPreparationAuthority({
        request: {
          attemptPin,
          attemptPinHash: command.attemptPinHash,
          renewalAuthority,
          currentAuthority: command.currentAuthority,
        },
        currentAuthority: this.authority(session),
        signal,
        isCurrent: this.captureSessionFence({ recovery: true }),
      });
      let result;
      try {
        result = await RuntimeAuthKeeperInventory.prepareCleanup(
          join(this.options.dataDir, "provider-auth-keepers"),
          authority,
        );
      } catch {
        this.guard(session, signal, true);
        return parseHostDaemonOnlineRpcResultForCommand(command, {
          kind: "uncertain",
        });
      }
      this.guard(session, signal, true);
      const parsed =
        internalProviderAuthKeeperCleanupPreparationResultSchema.parse(result);
      if (parsed.kind === "prepared-cleanup") {
        const pins = this.resource({ attemptPin, ...parsed });
        if (pins.attemptPinHash !== command.attemptPinHash)
          throw new SignInFailure("provider_profile_signin_conflict");
        const observation = parsed.bindingObservation;
        if (observation.kind === "observed" && observation.binding !== null) {
          const binding = observation.binding;
          if (
            binding.ownerServerEpoch !== attemptPin.originalOwnerServerEpoch ||
            binding.runId !== attemptPin.runId ||
            binding.generation !== attemptPin.generation ||
            binding.deadlineAt !== attemptPin.deadlineAt
          )
            throw new SignInFailure("provider_profile_signin_conflict");
        }
      }
      return parseHostDaemonOnlineRpcResultForCommand(command, parsed);
    } catch (error) {
      throw sanitizeProviderProfileSignInError(error);
    }
  }
  async discover(
    input: SignInCommand<"provider.profile.signin.discover">,
    signal: AbortSignal,
  ): Promise<HostDaemonOnlineRpcResult<"provider.profile.signin.discover">> {
    try {
      const command = structuredClone(input);
      const session = this.recoverySession(command.currentAuthority, signal);
      const attemptPin = internalProviderAuthKeeperAttemptPinSchema.parse(
        command.attemptPin,
      );
      if (
        pinHash(attemptPin) !== command.attemptPinHash ||
        attemptPin.hostId !== this.options.hostId
      )
        throw new SignInFailure("provider_profile_signin_scope_changed");
      const inventory = await RuntimeAuthKeeperInventory.open(
        join(this.options.dataDir, "provider-auth-keepers"),
      );
      this.guard(session, signal, true);
      const matches = await inventory.discoverAttempt(attemptPin);
      this.guard(session, signal, true);
      if (matches.length === 0)
        return parseHostDaemonOnlineRpcResultForCommand(command, {
          kind: "none",
        });
      if (matches.length !== 1)
        return parseHostDaemonOnlineRpcResultForCommand(command, {
          kind: "ambiguous",
        });
      const found = matches[0];
      if (found === undefined)
        throw new SignInFailure("provider_profile_signin_failed");
      const pins = this.resource({
        attemptPin,
        attemptPinHash: found.attemptPinHash,
        leasePin: found.leasePin,
        leasePinHash: found.leasePinHash,
      });
      if (!isDeepStrictEqual(found.attemptPin, attemptPin))
        throw new SignInFailure("provider_profile_signin_scope_changed");
      let bindingObservation:
        | {
            kind: "observed";
            binding: InternalProviderAuthKeeperRunBinding | null;
          }
        | { kind: "uncertain" } = { kind: "uncertain" };
      try {
        const client = await this.recoveryClient(session, pins, signal);
        bindingObservation = await client.readMetadata();
      } catch {
        this.guard(session, signal, true);
      }
      this.guard(session, signal, true);
      return parseHostDaemonOnlineRpcResultForCommand(command, {
        kind: "found",
        keeper: {
          attemptPinHash: pins.attemptPinHash,
          leasePin: pins.leasePin,
          leasePinHash: pins.leasePinHash,
          bindingObservation,
        },
      });
    } catch (error) {
      throw sanitizeProviderProfileSignInError(error);
    }
  }
  async cleanup(
    input: SignInCommand<"provider.profile.signin.cleanup">,
    signal: AbortSignal,
  ): Promise<HostDaemonOnlineRpcResult<"provider.profile.signin.cleanup">> {
    try {
      const command = structuredClone(input);
      const session = this.recoverySession(command.currentAuthority, signal);
      const pins = this.resource(command);
      const client = await this.recoveryClient(session, pins, signal);
      this.guard(session, signal, true);
      const result = await client.retire(command.cleanupGrant);
      if (result.kind !== "confirmed") {
        this.guard(session, signal, true);
        return parseHostDaemonOnlineRpcResultForCommand(command, {
          kind: "uncertain",
        });
      }
      const fact: VerifiedFact = {
        ...pins,
        bindingAck: null,
        retirementEvidence: result.evidence,
      };
      this.remember(fact);
      this.guard(session, signal, true);
      return parseHostDaemonOnlineRpcResultForCommand(command, {
        kind: "retirement",
        view: null,
        keeper: this.keeperOperation(fact),
      });
    } catch (error) {
      throw sanitizeProviderProfileSignInError(error);
    }
  }
  private resolveCas(
    pins: ReturnType<ProviderProfileSignIn["resource"]>,
    cas: InternalProviderAuthKeeperServerRetirementCas,
  ): boolean {
    let fact = this.verifiedFacts.get(pins.attemptPinHash);
    if (fact === undefined) {
      const attempt = this.ownedAttempts.get(pins.attemptPinHash);
      const cached = attempt?.manager?.retirementEvidenceForAttempt(
        pins.attemptPinHash,
      );
      if (
        cached?.retirementEvidence !== null &&
        cached?.retirementEvidence !== undefined
      ) {
        this.remember(cached);
        fact = this.verifiedFacts.get(pins.attemptPinHash);
      }
    }
    if (fact === undefined) return false;
    const evidence = fact.retirementEvidence;
    const ref =
      evidence.kind === "native-retired"
        ? { kind: evidence.kind, id: evidence.terminalProofId }
        : { kind: evidence.kind, id: evidence.decision.fenceDecisionId };
    if (
      !isDeepStrictEqual(fact.attemptPin, pins.attemptPin) ||
      !isDeepStrictEqual(fact.leasePin, pins.leasePin) ||
      fact.leasePinHash !== pins.leasePinHash ||
      cas.attemptPinHash !== pins.attemptPinHash ||
      cas.leasePinHash !== pins.leasePinHash ||
      !isDeepStrictEqual(cas.proofRef, ref) ||
      cas.evidenceDigest !==
        sha(internalProviderAuthKeeperProofFactHashInput(evidence))
    )
      throw new SignInFailure("provider_profile_signin_conflict");
    this.ownedAttempts
      .get(pins.attemptPinHash)
      ?.manager?.observeRecoveredRetirement({
        ...pins,
        retirementEvidence: evidence,
        retirementCas: cas,
      });
    const attempt = this.ownedAttempts.get(pins.attemptPinHash);
    if (attempt !== undefined) attempt.casAccepted = true;
    this.blockedAttempts.delete(pins.attemptPinHash);
    this.ownedAttempts.delete(pins.attemptPinHash);
    this.verifiedFacts.delete(pins.attemptPinHash);
    return true;
  }
  async retirementAck(
    input: SignInCommand<"provider.profile.signin.retirement_ack">,
    signal: AbortSignal,
  ): Promise<
    HostDaemonOnlineRpcResult<"provider.profile.signin.retirement_ack">
  > {
    try {
      const command = structuredClone(input);
      const session = this.recoverySession(command.currentAuthority, signal);
      const pins = this.resource(command);
      const cas = internalProviderAuthKeeperServerRetirementCasSchema.parse(
        command.retirementCas,
      );
      if (
        cas.attemptPinHash !== pins.attemptPinHash ||
        cas.leasePinHash !== pins.leasePinHash
      )
        throw new SignInFailure("provider_profile_signin_conflict");
      this.resolveCas(pins, cas);
      let result;
      try {
        const client = await this.recoveryClient(session, pins, signal);
        result = await client.acknowledgeRetirement(cas);
      } catch {
        this.guard(session, signal, true);
        return parseHostDaemonOnlineRpcResultForCommand(command, {
          kind: "uncertain",
        });
      }
      this.guard(session, signal, true);
      if (!("acknowledged" in result) || result.acknowledged !== true)
        return parseHostDaemonOnlineRpcResultForCommand(command, {
          kind: "uncertain",
        });
      return parseHostDaemonOnlineRpcResultForCommand(command, {
        acknowledged: true,
        attemptPinHash: pins.attemptPinHash,
        leasePinHash: pins.leasePinHash,
        retirementCasId: cas.retirementCasId,
      });
    } catch (error) {
      throw sanitizeProviderProfileSignInError(error);
    }
  }
}
