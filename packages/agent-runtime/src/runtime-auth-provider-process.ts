import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  inheritedNodeNetworkArgs,
  sanitizeInheritedChildProcessEnv,
} from "@bb/process-utils";
import {
  providerProfileSignInAdmissionSchema,
  providerProfileSignInContextResultSchema,
  providerProfileSignInViewSchema,
  type ProviderProfileSignInAdmission,
  type ProviderProfileSignInContextResult,
  type ProviderProfileSignInView,
} from "@bb/provider-bridge-protocol";
import {
  parseProviderAuthHost,
  PROVIDER_BRIDGE_RECORD_DIR_ENV,
  type AuthBridgeOperationMethod,
  type ProviderAuthHost,
} from "@bb/provider-bridge-protocol/bridge-kit";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperBindingAckSchema,
  internalProviderAuthKeeperBindingHashInput,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperCurrentAuthoritySchema,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperProofFactHashInput,
  internalProviderAuthKeeperServerRetirementCasSchema,
  internalProviderAuthKeeperRenewalAuthoritySchema,
  internalProviderAuthKeeperRetirementEvidenceSchema,
  internalProviderAuthKeeperRunBindingSchema,
  internalProviderAuthKeeperTimingSchema,
  type InternalProviderAuthKeeperAttemptPin,
  type InternalProviderAuthKeeperBindingAck,
  type InternalProviderAuthKeeperCurrentAuthority,
  type InternalProviderAuthKeeperLeasePin,
  type InternalProviderAuthKeeperRenewalAuthority,
  type InternalProviderAuthKeeperRetirementEvidence,
  type InternalProviderAuthKeeperRunBinding,
  type InternalProviderAuthKeeperServerRetirementCas,
  type InternalProviderAuthKeeperTiming,
} from "@bb/domain/internal-provider-auth-keeper";
import type { z } from "zod";
import { RuntimeAuthKeeperOwnerConnection } from "./runtime-auth-keeper.js";
import {
  resolveRuntimeAuthKeeperAnchorProcessArgs,
  resolveRuntimeAuthKeeperProcessArgs,
} from "./runtime-auth-keeper-paths.js";
import { resolveAuthBridgeWorkerProcessArgs } from "./shared/bridge-path.js";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

type AuthLaunchSnapshot = Omit<
  AgentRuntimeBridgeLaunch,
  "dataDir" | "source"
> & {
  source: { kind: "artifact"; digest: string; byteLength: number };
};
type AuthProcessScope = {
  providerId: "codex";
  profileId: string;
  attemptPin: InternalProviderAuthKeeperAttemptPin;
  timing: InternalProviderAuthKeeperTiming;
  renewalAuthority: InternalProviderAuthKeeperRenewalAuthority | null;
  admittedLaunch: AuthLaunchSnapshot;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
};
type PersistentOwner = {
  inventoryRoot: string;
  socketRoot: string;
  currentAuthority: InternalProviderAuthKeeperCurrentAuthority;
};
type AuthDiagnostic = "stderr" | "invalid_frame" | "exit";
type Prepared = Awaited<
  ReturnType<typeof RuntimeAuthKeeperOwnerConnection.launch>["prepared"]
>;
type CapturedKeeperEvidence = {
  attemptPin: InternalProviderAuthKeeperAttemptPin;
  attemptPinHash: string;
  leasePin: InternalProviderAuthKeeperLeasePin;
  leasePinHash: string;
  bindingAck: InternalProviderAuthKeeperBindingAck | null;
  retirementEvidence: InternalProviderAuthKeeperRetirementEvidence | null;
};
type AuthRecord = {
  key: string;
  scope: AuthProcessScope;
  handle: Readonly<object>;
  owner: RuntimeAuthKeeperOwnerConnection;
  phase: "starting" | "active" | "retiring" | "retired" | "uncertain";
  lease: Pick<
    Prepared["lease"],
    "attemptPin" | "attemptPinHash" | "leasePin" | "leasePinHash"
  > | null;
  context: ProviderProfileSignInContextResult | null;
  binding: InternalProviderAuthKeeperRunBinding | null;
  bindingAck: InternalProviderAuthKeeperBindingAck | null;
  retirementEvidence: InternalProviderAuthKeeperRetirementEvidence | null;
  terminalView: ProviderProfileSignInView | null;
  start: Promise<ProviderProfileSignInView> | null;
  startDispatched: boolean;
  retirement: Promise<void> | null;
};

export class ProviderAuthProcessError extends Error {
  constructor(
    readonly code:
      | "not_running"
      | "startup_failed"
      | "request_failed"
      | "process_stopped"
      | "quiescence_unknown",
  ) {
    super(`Provider auth process: ${code}`);
    this.name = "ProviderAuthProcessError";
  }
}
function digest(domain: string, value: object): string {
  return createHash("sha256")
    .update(internalProviderAuthKeeperHashInput(domain, value))
    .digest("hex");
}
function attemptHash(pin: InternalProviderAuthKeeperAttemptPin): string {
  return digest(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt, pin);
}
export function internal_DO_NOT_USE_authProviderProcessKey(
  scope: AuthProcessScope,
  authHost: ProviderAuthHost | null = null,
): string {
  return JSON.stringify([
    "provider-auth-keeper-v2",
    scope.providerId,
    scope.profileId,
    attemptHash(scope.attemptPin),
    authHost,
  ]);
}
function launchMatches(scope: AuthProcessScope): boolean {
  const admitted = scope.admittedLaunch;
  const resolved = scope.bridgeLaunch;
  return (
    Number.isSafeInteger(admitted.source.byteLength) &&
    admitted.source.byteLength > 0 &&
    admitted.source.kind === "artifact" &&
    resolved.source.kind === "artifact" &&
    admitted.source.digest === resolved.source.digest &&
    admitted.pluginId === resolved.pluginId &&
    isDeepStrictEqual(admitted.providerOptions, resolved.providerOptions) &&
    isDeepStrictEqual(admitted.capabilities, resolved.capabilities) &&
    isDeepStrictEqual(admitted.envPassthrough, resolved.envPassthrough) &&
    isDeepStrictEqual(admitted.privateEnvNames, resolved.privateEnvNames) &&
    createHash("sha256")
      .update(internalProviderAuthKeeperCanonicalJson(admitted))
      .digest("hex") === scope.attemptPin.launchDigest
  );
}

export class RuntimeAuthProviderProcessManager {
  private readonly records = new Map<string, AuthRecord>();
  private readonly handles = new WeakMap<object, AuthRecord>();
  private readonly starting = new Map<string, Promise<void>>();
  private readonly uncertainProfiles = new Set<string>();
  private readonly authHost: ProviderAuthHost | null;
  private readonly persistentOwner: PersistentOwner | null;
  private stopped = false;

  constructor(
    private readonly options: {
      workspacePath: string;
      authScope?: ProviderAuthHost;
      persistentOwner?: PersistentOwner;
      bridgeBundleDir?: string;
      bridgeNodeExecutablePath?: string;
      bridgeNodeEnv?: Record<string, string>;
      onDiagnostic?: (category: AuthDiagnostic) => void;
    },
  ) {
    this.authHost = parseProviderAuthHost(options.authScope);
    const supplied = options.persistentOwner;
    this.persistentOwner =
      supplied === undefined
        ? null
        : {
            inventoryRoot: supplied.inventoryRoot,
            socketRoot: supplied.socketRoot,
            currentAuthority:
              internalProviderAuthKeeperCurrentAuthoritySchema.parse(
                supplied.currentAuthority,
              ),
          };
  }

  private profileKey(scope: AuthProcessScope): string {
    return JSON.stringify([
      scope.attemptPin.hostId,
      scope.providerId,
      scope.profileId,
    ]);
  }
  private requireScope(input: AuthProcessScope): AuthProcessScope {
    try {
      const scope = structuredClone({
        providerId: input.providerId,
        profileId: input.profileId,
        attemptPin: input.attemptPin,
        timing: input.timing,
        renewalAuthority: input.renewalAuthority,
        admittedLaunch: input.admittedLaunch,
        bridgeLaunch: input.bridgeLaunch,
      });
      scope.attemptPin = internalProviderAuthKeeperAttemptPinSchema.parse(
        scope.attemptPin,
      );
      scope.timing = internalProviderAuthKeeperTimingSchema.parse(scope.timing);
      scope.renewalAuthority = internalProviderAuthKeeperRenewalAuthoritySchema
        .nullable()
        .parse(scope.renewalAuthority);
      const owner = this.persistentOwner;
      if (
        owner === null ||
        this.authHost === null ||
        !isAbsolute(owner.inventoryRoot) ||
        !isAbsolute(owner.socketRoot) ||
        scope.providerId !== "codex" ||
        scope.profileId !== scope.attemptPin.profileId ||
        scope.attemptPin.hostId !== this.authHost.hostId ||
        scope.attemptPin.originalHostSessionId !==
          this.authHost.hostSessionId ||
        owner.currentAuthority.hostId !== this.authHost.hostId ||
        owner.currentAuthority.currentHostSessionId !==
          this.authHost.hostSessionId ||
        scope.attemptPin.originalEnrollmentId !==
          owner.currentAuthority.currentEnrollmentId ||
        scope.attemptPin.originalDaemonIncarnation !==
          owner.currentAuthority.currentDaemonIncarnation ||
        !launchMatches(scope) ||
        (this.options.bridgeNodeExecutablePath !== undefined &&
          this.options.bridgeNodeExecutablePath !== process.execPath)
      )
        throw new ProviderAuthProcessError("startup_failed");
      if (scope.renewalAuthority !== null) {
        const grant = scope.renewalAuthority.grant;
        if (
          grant.hostId !== scope.attemptPin.hostId ||
          grant.providerId !== scope.providerId ||
          grant.profileId !== scope.profileId ||
          grant.nextAttemptPinHash !== attemptHash(scope.attemptPin) ||
          grant.currentEnrollmentId !==
            owner.currentAuthority.currentEnrollmentId ||
          grant.currentHostSessionId !==
            owner.currentAuthority.currentHostSessionId ||
          grant.currentDaemonIncarnation !==
            owner.currentAuthority.currentDaemonIncarnation
        )
          throw new ProviderAuthProcessError("startup_failed");
      }
      return scope;
    } catch {
      throw new ProviderAuthProcessError("startup_failed");
    }
  }

  async ensureProvider(input: AuthProcessScope): Promise<void> {
    if (this.stopped) throw new ProviderAuthProcessError("process_stopped");
    const scope = this.requireScope(input);
    if (this.uncertainProfiles.has(this.profileKey(scope)))
      throw new ProviderAuthProcessError("quiescence_unknown");
    const key = internal_DO_NOT_USE_authProviderProcessKey(
      scope,
      this.authHost,
    );
    const pending = this.starting.get(key);
    const previous = this.records.get(key);
    if (pending !== undefined) {
      if (previous === undefined || !isDeepStrictEqual(previous.scope, scope))
        throw new ProviderAuthProcessError("startup_failed");
      return pending;
    }
    if (previous !== undefined) {
      if (
        !isDeepStrictEqual(previous.scope, scope) ||
        previous.phase !== "active"
      )
        throw new ProviderAuthProcessError("process_stopped");
      return;
    }
    const start = this.start(scope, key);
    this.starting.set(key, start);
    try {
      await start;
    } finally {
      if (this.starting.get(key) === start) this.starting.delete(key);
    }
  }

  captureProviderHandle(input: AuthProcessScope): Readonly<object> | null {
    try {
      const scope = this.requireScope(input);
      const record = this.records.get(
        internal_DO_NOT_USE_authProviderProcessKey(scope, this.authHost),
      );
      if (
        this.stopped ||
        record?.phase !== "active" ||
        this.starting.has(record.key) ||
        !isDeepStrictEqual(record.scope, scope)
      )
        return null;
      return record.handle;
    } catch {
      return null;
    }
  }

  capturedKeeperEvidence(
    handle: Readonly<object>,
  ): CapturedKeeperEvidence | null {
    const record = this.handles.get(handle);
    if (record?.lease === null || record?.lease === undefined) return null;
    return structuredClone({
      attemptPin: record.scope.attemptPin,
      attemptPinHash: record.lease.attemptPinHash,
      leasePin: record.lease.leasePin,
      leasePinHash: record.lease.leasePinHash,
      bindingAck: record.bindingAck,
      retirementEvidence: record.retirementEvidence,
    });
  }

  retirementEvidenceForAttempt(
    attemptPinHash: string,
  ): CapturedKeeperEvidence | null {
    const record = [...this.records.values()].find(
      (record) => attemptHash(record.scope.attemptPin) === attemptPinHash,
    );
    if (
      record === undefined ||
      record.phase !== "retired" ||
      record.retirementEvidence === null
    )
      return null;
    return this.capturedKeeperEvidence(record.handle);
  }

  confirmProviderHandleResponse(
    input: AuthProcessScope,
    handle: Readonly<object>,
    admission: ProviderProfileSignInAdmission,
    view: ProviderProfileSignInView | null,
  ): boolean {
    try {
      const scope = this.requireScope(input);
      const record = this.handles.get(handle);
      if (
        this.stopped ||
        record === undefined ||
        !isDeepStrictEqual(record.scope, scope) ||
        !this.admissionMatches(record, admission)
      )
        return false;
      if (view === null)
        return record.phase === "retired" && record.retirementEvidence !== null;
      if (
        view.runId !== admission.runId ||
        view.generation !== admission.generation ||
        view.profileId !== admission.profileId ||
        view.bridgeEpoch !== admission.bridgeEpoch ||
        view.deadlineAt !== admission.deadlineAt ||
        view.operation !== admission.operation
      )
        return false;
      if (record.phase === "active") return !view.quiescent;
      return (
        record.phase === "retired" &&
        record.retirementEvidence !== null &&
        record.terminalView !== null &&
        isDeepStrictEqual(record.terminalView, view)
      );
    } catch {
      return false;
    }
  }

  async request<T>(
    args: AuthProcessScope & {
      method: AuthBridgeOperationMethod;
      params: object;
      resultSchema: z.ZodType<T>;
      timeoutMs?: number;
      expectedHandle?: Readonly<object>;
    },
  ): Promise<T> {
    if (
      args.timeoutMs !== undefined &&
      (!Number.isSafeInteger(args.timeoutMs) ||
        args.timeoutMs <= 0 ||
        args.timeoutMs > 35_000)
    )
      throw new ProviderAuthProcessError("request_failed");
    const scope = this.requireScope(args);
    const record = this.records.get(
      internal_DO_NOT_USE_authProviderProcessKey(scope, this.authHost),
    );
    if (
      record === undefined ||
      !isDeepStrictEqual(record.scope, scope) ||
      this.stopped ||
      (args.expectedHandle !== undefined &&
        this.handles.get(args.expectedHandle) !== record)
    )
      throw new ProviderAuthProcessError("not_running");
    let value: ProviderProfileSignInContextResult | ProviderProfileSignInView;
    if (args.method === "provider/account/profiles/sign-in/context") {
      if (
        record.phase !== "active" ||
        record.context === null ||
        !isDeepStrictEqual(args.params, {
          ...(scope.attemptPin.operation
            ? { operation: scope.attemptPin.operation }
            : {}),
          providerId: scope.providerId,
          profileId: scope.profileId,
        })
      )
        throw new ProviderAuthProcessError("not_running");
      value = { ...record.context };
    } else {
      const admission = providerProfileSignInAdmissionSchema.safeParse(
        args.params,
      );
      if (!admission.success || !this.admissionMatches(record, admission.data))
        throw new ProviderAuthProcessError("request_failed");
      const operation =
        args.method === "provider/account/profiles/sign-in/start"
          ? "start"
          : args.method === "provider/account/profiles/sign-in/status"
            ? "status"
            : args.method === "provider/account/profiles/sign-in/cancel"
              ? "cancel"
              : null;
      if (operation === null)
        throw new ProviderAuthProcessError("request_failed");
      if (
        record.phase === "retired" &&
        record.terminalView !== null &&
        operation !== "start"
      )
        value = { ...record.terminalView };
      else {
        if (record.phase !== "active")
          throw new ProviderAuthProcessError("not_running");
        if (operation === "cancel" && !record.startDispatched) {
          this.fence(record);
          await this.retire(record);
          throw new ProviderAuthProcessError("process_stopped");
        }
        const work =
          operation === "start"
            ? this.startNative(record, admission.data)
            : record.startDispatched
              ? this.operate(record, operation)
              : Promise.reject(new ProviderAuthProcessError("request_failed"));
        value = await this.waitBounded(record, work, args.timeoutMs ?? 35_000);
      }
    }
    const result = args.resultSchema.safeParse(value);
    if (!result.success) throw new ProviderAuthProcessError("request_failed");
    return result.data;
  }

  private admissionMatches(
    record: AuthRecord,
    admission: ProviderProfileSignInAdmission,
  ): boolean {
    const pin = record.scope.attemptPin;
    const context = record.context;
    return (
      context !== null &&
      isDeepStrictEqual(admission, {
        ...(pin.operation ? { operation: pin.operation } : {}),
        hostId: pin.hostId,
        hostSessionId: pin.originalHostSessionId,
        providerId: pin.providerId,
        profileId: pin.profileId,
        profileFingerprint: context.profileFingerprint,
        bridgeEpoch: context.bridgeEpoch,
        runId: pin.runId,
        generation: pin.generation,
        deadlineAt: pin.deadlineAt,
      })
    );
  }

  private startNative(
    record: AuthRecord,
    admission: ProviderProfileSignInAdmission,
  ): Promise<ProviderProfileSignInView> {
    if (record.start !== null) return record.start;
    const binding = internalProviderAuthKeeperRunBindingSchema.parse({
      ownerServerEpoch: record.scope.attemptPin.originalOwnerServerEpoch,
      runId: admission.runId,
      generation: admission.generation,
      bridgeEpoch: admission.bridgeEpoch,
      deadlineAt: admission.deadlineAt,
    });
    record.binding = binding;
    record.start = Promise.resolve().then(async () => {
      try {
        if (record.phase !== "active" || this.stopped)
          throw new ProviderAuthProcessError("process_stopped");
        const bound = await record.owner.bind(binding);
        if (bound.bound !== true)
          throw new ProviderAuthProcessError("request_failed");
        const ack = internalProviderAuthKeeperBindingAckSchema.parse(
          bound.bindingAck,
        );
        if (
          record.phase !== "active" ||
          this.stopped ||
          record.lease === null ||
          ack.attemptPinHash !== record.lease.attemptPinHash ||
          ack.leasePinHash !== record.lease.leasePinHash ||
          ack.ack.leaseId !== record.lease.leasePin.leaseId ||
          ack.ack.anchorIncarnation !==
            record.lease.leasePin.anchorIncarnation ||
          ack.ack.workerIncarnation !==
            record.lease.leasePin.workerIncarnation ||
          ack.ack.deadlineAt !== binding.deadlineAt ||
          ack.ack.digest !==
            createHash("sha256")
              .update(
                internalProviderAuthKeeperBindingHashInput(binding, admission),
              )
              .digest("hex")
        )
          throw new ProviderAuthProcessError("request_failed");
        record.bindingAck = ack;
        record.startDispatched = true;
        return await this.operate(record, "start");
      } catch {
        this.fence(record);
        void this.retire(record).catch(() => undefined);
        throw new ProviderAuthProcessError("request_failed");
      }
    });
    return record.start;
  }

  private async operate(
    record: AuthRecord,
    operation: "start" | "status" | "cancel",
  ): Promise<ProviderProfileSignInView> {
    const response = await record.owner.operate(operation);
    const view = providerProfileSignInViewSchema.parse(response.view);
    const pin = record.scope.attemptPin;
    if (
      this.stopped ||
      record.phase !== "active" ||
      view.runId !== pin.runId ||
      view.generation !== pin.generation ||
      view.profileId !== pin.profileId ||
      view.bridgeEpoch !== record.context?.bridgeEpoch ||
      view.deadlineAt !== pin.deadlineAt ||
      view.operation !== pin.operation ||
      (view.state === "logged_out" && pin.operation !== "logout")
    )
      throw new ProviderAuthProcessError("request_failed");
    if (view.quiescent) {
      if (response.retirementEvidence === null)
        throw new ProviderAuthProcessError("quiescence_unknown");
      this.acceptEvidence(record, response.retirementEvidence);
      record.terminalView = view;
      record.start = null;
      record.phase = "retired";
    } else if (response.retirementEvidence !== null)
      throw new ProviderAuthProcessError("request_failed");
    return view;
  }

  private acceptEvidence(
    record: AuthRecord,
    input: InternalProviderAuthKeeperRetirementEvidence,
  ): void {
    const evidence =
      internalProviderAuthKeeperRetirementEvidenceSchema.parse(input);
    const lease = record.lease;
    if (lease === null)
      throw new ProviderAuthProcessError("quiescence_unknown");
    if (evidence.kind === "native-retired") {
      if (
        evidence.leaseId !== lease.leasePin.leaseId ||
        evidence.keeperIncarnation !== lease.leasePin.keeperIncarnation ||
        evidence.anchorIncarnation !== lease.leasePin.anchorIncarnation ||
        evidence.workerIncarnation !== lease.leasePin.workerIncarnation ||
        evidence.attemptPinHash !== lease.attemptPinHash ||
        (!isDeepStrictEqual(evidence.binding, record.binding) &&
          !(
            evidence.binding === null &&
            record.bindingAck === null &&
            !record.startDispatched
          ))
      )
        throw new ProviderAuthProcessError("quiescence_unknown");
    } else if (
      record.context !== null ||
      evidence.decision.attemptPinHash !== lease.attemptPinHash ||
      evidence.decision.leasePinHash !== lease.leasePinHash
    )
      throw new ProviderAuthProcessError("quiescence_unknown");
    if (
      record.retirementEvidence !== null &&
      internalProviderAuthKeeperProofFactHashInput(
        record.retirementEvidence,
      ) !== internalProviderAuthKeeperProofFactHashInput(evidence)
    )
      throw new ProviderAuthProcessError("quiescence_unknown");
    record.retirementEvidence = evidence;
  }

  private acceptOriginalOwnerEvidence(
    record: AuthRecord,
    input: InternalProviderAuthKeeperRetirementEvidence,
  ): void {
    const evidence =
      internalProviderAuthKeeperRetirementEvidenceSchema.parse(input);
    if (record.lease === null) {
      if (
        this.records.get(record.key) !== record ||
        this.handles.get(record.handle) !== record ||
        !isDeepStrictEqual(this.requireScope(record.scope), record.scope) ||
        evidence.kind !== "native-retired" ||
        evidence.source !== "owner-ipc" ||
        evidence.attemptPinHash !== attemptHash(record.scope.attemptPin)
      )
        throw new ProviderAuthProcessError("quiescence_unknown");
      const leasePin = internalProviderAuthKeeperLeasePinSchema.parse({
        version: 1,
        attemptPinHash: evidence.attemptPinHash,
        leaseId: evidence.leaseId,
        keeperIncarnation: evidence.keeperIncarnation,
        anchorIncarnation: evidence.anchorIncarnation,
        workerIncarnation: evidence.workerIncarnation,
      });
      const projected = {
        attemptPin: record.scope.attemptPin,
        attemptPinHash: evidence.attemptPinHash,
        leasePin,
        leasePinHash: digest(
          INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
          leasePin,
        ),
      };
      record.lease = projected;
      try {
        this.acceptEvidence(record, evidence);
      } catch (error) {
        record.lease = null;
        throw error;
      }
      return;
    }
    this.acceptEvidence(record, evidence);
  }

  observeRecoveredRetirement(input: {
    attemptPin: InternalProviderAuthKeeperAttemptPin;
    attemptPinHash: string;
    leasePin: InternalProviderAuthKeeperLeasePin;
    leasePinHash: string;
    retirementEvidence: InternalProviderAuthKeeperRetirementEvidence;
    retirementCas: InternalProviderAuthKeeperServerRetirementCas;
  }): void {
    const pin = internalProviderAuthKeeperAttemptPinSchema.parse(
      input.attemptPin,
    );
    const leasePin = internalProviderAuthKeeperLeasePinSchema.parse(
      input.leasePin,
    );
    const cas = internalProviderAuthKeeperServerRetirementCasSchema.parse(
      input.retirementCas,
    );
    if (
      input.attemptPinHash !== attemptHash(pin) ||
      leasePin.attemptPinHash !== input.attemptPinHash ||
      input.leasePinHash !==
        digest(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin, leasePin)
    )
      throw new ProviderAuthProcessError("request_failed");
    const evidence = internalProviderAuthKeeperRetirementEvidenceSchema.parse(
      input.retirementEvidence,
    );
    const proofRef =
      evidence.kind === "native-retired"
        ? { kind: evidence.kind, id: evidence.terminalProofId }
        : { kind: evidence.kind, id: evidence.decision.fenceDecisionId };
    if (
      cas.attemptPinHash !== input.attemptPinHash ||
      cas.leasePinHash !== input.leasePinHash ||
      !isDeepStrictEqual(cas.proofRef, proofRef) ||
      cas.evidenceDigest !==
        createHash("sha256")
          .update(internalProviderAuthKeeperProofFactHashInput(evidence))
          .digest("hex")
    )
      throw new ProviderAuthProcessError("request_failed");
    const record = [...this.records.values()].find(
      (record) => attemptHash(record.scope.attemptPin) === input.attemptPinHash,
    );
    if (record === undefined) return;
    if (
      !isDeepStrictEqual(record.scope.attemptPin, pin) ||
      (record.lease !== null &&
        !isDeepStrictEqual(record.lease.leasePin, leasePin))
    )
      throw new ProviderAuthProcessError("request_failed");
    const previousLease = record.lease;
    record.lease = {
      attemptPin: pin,
      attemptPinHash: input.attemptPinHash,
      leasePin,
      leasePinHash: input.leasePinHash,
    };
    try {
      this.acceptEvidence(record, evidence);
    } catch (error) {
      record.lease = previousLease;
      throw error;
    }
    record.phase = "retired";
    record.start = null;
    if (
      ![...this.records.values()].some(
        (other) =>
          other !== record &&
          this.profileKey(other.scope) === this.profileKey(record.scope) &&
          other.phase === "uncertain",
      )
    )
      this.uncertainProfiles.delete(this.profileKey(record.scope));
  }

  async acknowledgeProviderRetirement(
    input: AuthProcessScope & {
      expectedHandle: Readonly<object>;
      retirementCas: InternalProviderAuthKeeperServerRetirementCas;
    },
  ): Promise<void> {
    const scope = this.requireScope(input);
    const record = this.handles.get(input.expectedHandle);
    const cas = internalProviderAuthKeeperServerRetirementCasSchema.parse(
      input.retirementCas,
    );
    if (
      record === undefined ||
      !isDeepStrictEqual(record.scope, scope) ||
      record.phase !== "retired" ||
      record.lease === null ||
      record.retirementEvidence === null
    )
      throw new ProviderAuthProcessError("not_running");
    const evidence = record.retirementEvidence;
    const proofRef =
      evidence.kind === "native-retired"
        ? { kind: evidence.kind, id: evidence.terminalProofId }
        : { kind: evidence.kind, id: evidence.decision.fenceDecisionId };
    if (
      cas.attemptPinHash !== record.lease.attemptPinHash ||
      cas.leasePinHash !== record.lease.leasePinHash ||
      !isDeepStrictEqual(cas.proofRef, proofRef) ||
      cas.evidenceDigest !==
        createHash("sha256")
          .update(internalProviderAuthKeeperProofFactHashInput(evidence))
          .digest("hex")
    )
      throw new ProviderAuthProcessError("request_failed");
    const acknowledged = await record.owner.acknowledgeRetirement(cas);
    if (acknowledged.acknowledged !== true)
      throw new ProviderAuthProcessError("request_failed");
    record.owner.disconnect();
  }

  async shutdownProvider(
    input: AuthProcessScope & {
      expectedHandle?: Readonly<object>;
      startupOnly?: true;
    },
  ): Promise<void> {
    const scope = this.requireScope(input);
    const record = this.records.get(
      internal_DO_NOT_USE_authProviderProcessKey(scope, this.authHost),
    );
    if (record !== undefined && !isDeepStrictEqual(record.scope, scope))
      throw new ProviderAuthProcessError("not_running");
    if (input.startupOnly === true) {
      if (input.expectedHandle !== undefined)
        throw new ProviderAuthProcessError("not_running");
      if (record?.phase !== "starting") return;
    }
    if (
      input.expectedHandle !== undefined &&
      (record === undefined ||
        this.handles.get(input.expectedHandle) !== record)
    )
      throw new ProviderAuthProcessError("not_running");
    if (record !== undefined) await this.retire(record);
  }
  async shutdown(): Promise<void> {
    this.stopped = true;
    const results = await Promise.allSettled(
      [...this.records.values()].map((record) => this.retire(record)),
    );
    for (const record of this.records.values()) record.owner.disconnect();
    if (results.some((result) => result.status === "rejected"))
      throw new ProviderAuthProcessError("quiescence_unknown");
  }
  private fence(record: AuthRecord): void {
    if (record.phase === "retired") return;
    record.phase = "retiring";
  }
  private retire(record: AuthRecord): Promise<void> {
    if (record.phase === "retired" && record.retirementEvidence !== null)
      return Promise.resolve();
    if (record.retirement !== null) return record.retirement;
    this.fence(record);
    const retirement = Promise.resolve().then(async () => {
      try {
        const result = await record.owner.retire();
        if (result.kind !== "confirmed")
          throw new ProviderAuthProcessError("quiescence_unknown");
        this.acceptOriginalOwnerEvidence(record, result.evidence);
        record.start = null;
        record.phase = "retired";
        if (
          ![...this.records.values()].some(
            (other) =>
              other !== record &&
              this.profileKey(other.scope) === this.profileKey(record.scope) &&
              other.phase === "uncertain",
          )
        )
          this.uncertainProfiles.delete(this.profileKey(record.scope));
      } catch {
        if (record.phase === "retired" && record.retirementEvidence !== null)
          return;
        record.phase = "uncertain";
        this.uncertainProfiles.add(this.profileKey(record.scope));
        throw new ProviderAuthProcessError("quiescence_unknown");
      }
    });
    record.retirement = retirement;
    void retirement
      .finally(() => {
        if (record.retirement === retirement) record.retirement = null;
      })
      .catch(() => undefined);
    return retirement;
  }

  private waitBounded<T>(
    record: AuthRecord,
    work: Promise<T>,
    timeoutMs: number,
  ): Promise<T> {
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs <= 0 ||
      timeoutMs > 35_000
    )
      return Promise.reject(new ProviderAuthProcessError("request_failed"));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fence(record);
        void this.retire(record).catch(() => undefined);
        reject(new ProviderAuthProcessError("request_failed"));
      }, timeoutMs);
      work.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          clearTimeout(timer);
          this.fence(record);
          void this.retire(record).catch(() => undefined);
          reject(new ProviderAuthProcessError("request_failed"));
        },
      );
    });
  }

  private async start(scope: AuthProcessScope, key: string): Promise<void> {
    const persistent = this.persistentOwner;
    if (persistent === null || this.authHost === null)
      throw new ProviderAuthProcessError("startup_failed");
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries({
      ...sanitizeInheritedChildProcessEnv({ env: process.env }),
      ...this.options.bridgeNodeEnv,
    }))
      if (value !== undefined && name.toUpperCase() !== "NODE_OPTIONS")
        env[name] = value;
    const recordRoot = env[PROVIDER_BRIDGE_RECORD_DIR_ENV];
    if (recordRoot !== undefined && recordRoot !== "")
      env[PROVIDER_BRIDGE_RECORD_DIR_ENV] = join(
        recordRoot,
        "_auth",
        createHash("sha256").update(key).digest("hex"),
      );
    let launched: ReturnType<typeof RuntimeAuthKeeperOwnerConnection.launch>;
    try {
      launched = RuntimeAuthKeeperOwnerConnection.launch({
        keeperEntryArgs: [
          ...inheritedNodeNetworkArgs(process.execArgv),
          ...resolveRuntimeAuthKeeperProcessArgs({
            bridgeBundleDir: this.options.bridgeBundleDir,
          }),
        ],
        startup: {
          inventoryRoot: persistent.inventoryRoot,
          socketRoot: persistent.socketRoot,
          workspacePath: this.options.workspacePath,
          anchorEntryArgs: [
            ...inheritedNodeNetworkArgs(process.execArgv),
            ...resolveRuntimeAuthKeeperAnchorProcessArgs({
              bridgeBundleDir: this.options.bridgeBundleDir,
            }),
          ],
          workerArtifactDigest: scope.bridgeLaunch.source.digest,
          workerArgs: [
            ...inheritedNodeNetworkArgs(process.execArgv),
            ...resolveAuthBridgeWorkerProcessArgs({
              bridgeBundleDir: this.options.bridgeBundleDir,
            }),
            scope.bridgeLaunch.source.artifactPath,
            scope.bridgeLaunch.pluginId,
            scope.bridgeLaunch.dataDir,
            JSON.stringify(this.authHost),
          ],
          env,
          timing: scope.timing,
          attemptPin: scope.attemptPin,
          attemptPinHash: attemptHash(scope.attemptPin),
          identity: {
            hostId: scope.attemptPin.hostId,
            originalEnrollmentId: scope.attemptPin.originalEnrollmentId,
            originalHostSessionId: scope.attemptPin.originalHostSessionId,
            profileId: scope.profileId,
            profileFingerprint: null,
            providerId: "codex",
            launchDigest: scope.attemptPin.launchDigest,
          },
          renewalAuthority: scope.renewalAuthority,
        },
      });
    } catch {
      throw new ProviderAuthProcessError("startup_failed");
    }
    const record: AuthRecord = {
      key,
      scope,
      handle: Object.freeze({}),
      owner: launched.connection,
      phase: "starting",
      lease: null,
      context: null,
      binding: null,
      bindingAck: null,
      retirementEvidence: null,
      terminalView: null,
      start: null,
      startDispatched: false,
      retirement: null,
    };
    this.records.set(key, record);
    this.handles.set(record.handle, record);
    const exit = () => {
      if (record.phase === "retired") return;
      this.fence(record);
      void this.retire(record).catch(() => undefined);
      try {
        this.options.onDiagnostic?.("exit");
      } catch {}
    };
    launched.child.on("error", exit);
    launched.child.on("exit", exit);
    launched.child.on("disconnect", exit);
    try {
      const prepared = await launched.prepared;
      const pin = internalProviderAuthKeeperLeasePinSchema.parse(
        prepared.lease.leasePin,
      );
      if (
        !isDeepStrictEqual(prepared.lease.attemptPin, scope.attemptPin) ||
        prepared.lease.attemptPinHash !== attemptHash(scope.attemptPin) ||
        pin.attemptPinHash !== prepared.lease.attemptPinHash ||
        prepared.lease.leasePinHash !==
          digest(INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin, pin)
      )
        throw new ProviderAuthProcessError("startup_failed");
      if (
        record.lease !== null &&
        (!isDeepStrictEqual(record.lease.leasePin, pin) ||
          record.lease.leasePinHash !== prepared.lease.leasePinHash)
      )
        throw new ProviderAuthProcessError("startup_failed");
      record.lease = prepared.lease;
      if (this.stopped || record.phase !== "starting")
        throw new ProviderAuthProcessError("startup_failed");
      const context = providerProfileSignInContextResultSchema.parse(
        prepared.context,
      );
      if (
        prepared.lease.phase !== "prepared" ||
        prepared.lease.binding !== null ||
        prepared.lease.leaseId !== pin.leaseId ||
        prepared.lease.keeperIncarnation !== pin.keeperIncarnation ||
        prepared.lease.anchorIncarnation !== pin.anchorIncarnation ||
        prepared.lease.workerIncarnation !== pin.workerIncarnation ||
        !isDeepStrictEqual(prepared.lease.identity, {
          hostId: scope.attemptPin.hostId,
          originalEnrollmentId: scope.attemptPin.originalEnrollmentId,
          originalHostSessionId: scope.attemptPin.originalHostSessionId,
          profileId: scope.profileId,
          profileFingerprint: context.profileFingerprint,
          providerId: "codex",
          launchDigest: scope.attemptPin.launchDigest,
        })
      )
        throw new ProviderAuthProcessError("startup_failed");
      record.context = context;
      record.phase = "active";
    } catch {
      this.fence(record);
      try {
        await this.retire(record);
      } catch {}
      throw new ProviderAuthProcessError("startup_failed");
    }
  }
}
