import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  internalProviderAuthKeeperBindingAckSchema,
  internalProviderAuthKeeperBindingHashInput,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperNativeAdmissionSchema,
  internalProviderAuthKeeperNativeRetirementEvidenceSchema,
  internalProviderAuthKeeperNoCreatedEvidenceSchema,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  type InternalProviderAuthKeeperAttemptPin,
  type InternalProviderAuthKeeperLeasePin,
  type InternalProviderAuthKeeperNativeRetirementEvidence,
  type InternalProviderAuthKeeperNoCreateDecision,
  type InternalProviderAuthKeeperRunBinding,
} from "@bb/domain/internal-provider-auth-keeper";
import type {
  HostDaemonRpcCommand,
  HostDaemonRpcResultForCommand,
} from "@bb/host-daemon-contract";
import type { HostRpcHandlerResult } from "./host-rpc.js";

type ContextCommand = Extract<
  HostDaemonRpcCommand,
  { type: "provider.profile.signin.context" }
>;
type OperationCommand = Extract<
  HostDaemonRpcCommand,
  {
    type:
      | "provider.profile.signin.start"
      | "provider.profile.signin.status"
      | "provider.profile.signin.cancel";
  }
>;
type NativeContext = HostDaemonRpcResultForCommand<ContextCommand>["context"];
type NativeView = Extract<
  HostDaemonRpcResultForCommand<OperationCommand>,
  { kind: "view" }
>["view"];
interface Held {
  attempt: InternalProviderAuthKeeperAttemptPin;
  lease: InternalProviderAuthKeeperLeasePin;
  leaseHash: string;
  binding: InternalProviderAuthKeeperRunBinding | null;
  native: InternalProviderAuthKeeperNativeRetirementEvidence | null;
  decision: InternalProviderAuthKeeperNoCreateDecision | null;
  contextCreated: boolean;
}
function hash(domain: string, value: unknown) {
  return createHash("sha256")
    .update(internalProviderAuthKeeperHashInput(domain, value))
    .digest("hex");
}
export function createProviderProfileSignInKeeperRpcFixture() {
  const held = new Map<string, Held>();
  const pins = (entry: Held) => ({
    attemptPinHash: entry.lease.attemptPinHash,
    leasePin: entry.lease,
    leasePinHash: entry.leaseHash,
  });
  const allocate = (
    attempt: InternalProviderAuthKeeperAttemptPin,
    attemptHash: string,
    contextCreated: boolean,
  ) => {
    const existing = held.get(attemptHash);
    if (existing !== undefined) {
      if (!isDeepStrictEqual(existing.attempt, attempt))
        throw new Error("Synthetic keeper attempt changed");
      return existing;
    }
    const lease = internalProviderAuthKeeperLeasePinSchema.parse({
      version: 1,
      attemptPinHash: attemptHash,
      leaseId: randomUUID(),
      keeperIncarnation: randomUUID(),
      anchorIncarnation: randomUUID(),
      workerIncarnation: randomUUID(),
    });
    const entry: Held = {
      attempt,
      lease,
      leaseHash: hash(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
        lease,
      ),
      binding: null,
      native: null,
      decision: null,
      contextCreated,
    };
    held.set(attemptHash, entry);
    return entry;
  };
  const prepareBinding = (command: OperationCommand) => {
    const entry = held.get(command.attemptPinHash);
    if (entry === undefined || entry.leaseHash !== command.leasePinHash)
      throw new Error("Synthetic keeper absent");
    if (command.type === "provider.profile.signin.start") {
      const binding = {
        ownerServerEpoch: entry.attempt.originalOwnerServerEpoch,
        runId: command.runId,
        generation: command.generation,
        bridgeEpoch: command.bridgeEpoch,
        deadlineAt: command.deadlineAt,
      };
      if (entry.binding !== null && !isDeepStrictEqual(entry.binding, binding))
        throw new Error("Synthetic binding changed");
      entry.binding = binding;
    }
    return entry;
  };
  const nativeEvidence = (
    entry: Held,
    source: "owner-ipc" | "cleanup-uds",
    grantId: string | null,
    authority: string | null,
  ) => {
    if (entry.native === null)
      entry.native =
        internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse({
          kind: "native-retired",
          leaseId: entry.lease.leaseId,
          keeperIncarnation: entry.lease.keeperIncarnation,
          anchorIncarnation: entry.lease.anchorIncarnation,
          workerIncarnation: entry.lease.workerIncarnation,
          attemptPinHash: entry.lease.attemptPinHash,
          binding: entry.binding,
          terminalProofId: randomUUID(),
          retiredAt: Date.now(),
          source: "owner-ipc",
          cleanupGrantId: null,
          cleanupAuthorityDigest: null,
        });
    return internalProviderAuthKeeperNativeRetirementEvidenceSchema.parse({
      ...entry.native,
      source,
      cleanupGrantId: grantId,
      cleanupAuthorityDigest: authority,
    });
  };
  return {
    reset() {
      held.clear();
    },
    context(
      command: ContextCommand,
      result: NativeContext,
    ): HostRpcHandlerResult {
      const entry = allocate(command.attemptPin, command.attemptPinHash, true);
      if (!entry.contextCreated)
        throw new Error("Synthetic cleanup-only entry cannot create context");
      return { ok: true, result: { context: result, keeper: pins(entry) } };
    },
    prepareBinding(
      command: Extract<
        OperationCommand,
        { type: "provider.profile.signin.start" }
      >,
    ) {
      prepareBinding(command);
    },
    operation(
      command: OperationCommand,
      view: NativeView,
    ): {
      ok: true;
      result: Extract<
        HostDaemonRpcResultForCommand<OperationCommand>,
        { kind: "view" }
      >;
    } {
      const entry = prepareBinding(command);
      const admission = internalProviderAuthKeeperNativeAdmissionSchema.parse({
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
      const bindingAck =
        entry.binding === null
          ? null
          : internalProviderAuthKeeperBindingAckSchema.parse({
              attemptPinHash: command.attemptPinHash,
              leasePinHash: command.leasePinHash,
              ack: {
                kind: "bound-deadline",
                leaseId: entry.lease.leaseId,
                anchorIncarnation: entry.lease.anchorIncarnation,
                workerIncarnation: entry.lease.workerIncarnation,
                deadlineAt: entry.binding.deadlineAt,
                digest: createHash("sha256")
                  .update(
                    internalProviderAuthKeeperBindingHashInput(
                      entry.binding,
                      admission,
                    ),
                  )
                  .digest("hex"),
              },
            });
      const retirementEvidence = view.quiescent
        ? nativeEvidence(entry, "owner-ipc", null, null)
        : null;
      return {
        ok: true,
        result: {
          kind: "view",
          view,
          keeper: { ...pins(entry), bindingAck, retirementEvidence },
        },
      };
    },
    recovery(command: HostDaemonRpcCommand): HostRpcHandlerResult | null {
      if (command.type === "provider.profile.signin.prepare_cleanup") {
        const entry = allocate(
          command.attemptPin,
          command.attemptPinHash,
          false,
        );
        return {
          ok: true,
          result: {
            kind: "prepared-cleanup",
            ...pins(entry),
            bindingObservation: { kind: "observed", binding: entry.binding },
          },
        };
      }
      if (command.type === "provider.profile.signin.discover") {
        const entry = held.get(command.attemptPinHash);
        return entry === undefined
          ? { ok: true, result: { kind: "none" } }
          : {
              ok: true,
              result: {
                kind: "found",
                keeper: {
                  ...pins(entry),
                  bindingObservation: {
                    kind: "observed",
                    binding: entry.binding,
                  },
                },
              },
            };
      }
      if (command.type === "provider.profile.signin.retirement_ack") {
        const entry = held.get(command.attemptPinHash);
        if (entry === undefined || entry.leaseHash !== command.leasePinHash)
          return { ok: true, result: { kind: "uncertain" } };
        return {
          ok: true,
          result: {
            acknowledged: true,
            attemptPinHash: command.attemptPinHash,
            leasePinHash: command.leasePinHash,
            retirementCasId: command.retirementCas.retirementCasId,
          },
        };
      }
      if (command.type !== "provider.profile.signin.cleanup") return null;
      const entry = held.get(command.attemptPinHash);
      if (
        entry === undefined ||
        entry.leaseHash !== command.leasePinHash ||
        !isDeepStrictEqual(entry.binding, command.cleanupGrant.binding)
      )
        return { ok: true, result: { kind: "uncertain" } };
      const grant = command.cleanupGrant;
      const digest = hash(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.cleanupAuthority,
        grant,
      );
      if (entry.contextCreated)
        return {
          ok: true,
          result: {
            kind: "retirement",
            view: null,
            keeper: {
              ...pins(entry),
              bindingAck: null,
              retirementEvidence: nativeEvidence(
                entry,
                "cleanup-uds",
                grant.grantId,
                digest,
              ),
            },
          },
        };
      const admittedAt = Date.now();
      if (entry.decision === null) {
        const payload = {
          version: 2,
          kind: "no-create",
          attemptPinHash: command.attemptPinHash,
          leasePinHash: command.leasePinHash,
          fenceDecisionId: randomUUID(),
          winnerGrant: grant,
          operationAdmittedAt: admittedAt,
        };
        entry.decision = {
          version: 2,
          kind: "no-create-decision",
          attemptPinHash: command.attemptPinHash,
          leasePinHash: command.leasePinHash,
          fenceDecisionId: payload.fenceDecisionId,
          winnerGrant: grant,
          operationAdmittedAt: admittedAt,
          winnerCommitDigest: hash(
            INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.noCreateFence,
            payload,
          ),
          mac: "a".repeat(64),
        };
      }
      const evidence = internalProviderAuthKeeperNoCreatedEvidenceSchema.parse({
        version: 2,
        kind: "no-created",
        decision: entry.decision,
        grantId: grant.grantId,
        currentEnrollmentId: grant.currentEnrollmentId,
        currentHostSessionId: grant.currentHostSessionId,
        currentDaemonIncarnation: grant.currentDaemonIncarnation,
        cleanupAuthorityDigest: digest,
        operationAdmittedAt: admittedAt,
        attestedAt: Date.now(),
        mac: "b".repeat(64),
      });
      return {
        ok: true,
        result: {
          kind: "retirement",
          view: null,
          keeper: {
            ...pins(entry),
            bindingAck: null,
            retirementEvidence: evidence,
          },
        },
      };
    },
  };
}
