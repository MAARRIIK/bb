import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  captureProviderAccountBindingInTransaction,
  acknowledgeProviderAccountProfileAuthKeeperResourceInTransaction,
  settleProviderAccountProfileAuthQuiescentOrphanInTransaction,
  claimProviderAccountProfileAuthCaptureInTransaction,
  claimProviderAccountProfileAuthDispatchInTransaction,
  claimProviderAccountProfileAuthKeeperCleanupInTransaction,
  pinProviderAccountProfileAuthKeeperLeaseInTransaction,
  providerAccountProfileAuthKeeperMetadata,
  recordProviderAccountProfileAuthKeeperBindingAckInTransaction,
  recordProviderAccountProfileAuthKeeperRetirementInTransaction,
  listProviderAccountProfileAuthRecoveryPage,
  freezeProviderAccountProfileAuthContextInTransaction,
  getHost,
  getProviderAccountBinding,
  getProviderAccountProfileRevocation,
  getProviderAccountProfileAuthRun,
  getProviderAccountProfileAuthRunByClientKey,
  getSessionById,
  markProviderAccountProfileAuthUncertainInTransaction,
  publishProviderAccountProfileAuthRun,
  getProviderAccountProfileAuthCleanupPreparationRenewalAuthority,
  providerAccountProfileAuthRunRef,
  quarantineProviderAccountProfileAuthRunsInTransaction,
  recordProviderAccountProfileAuthObservationInTransaction,
  requestProviderAccountProfileAuthCancellationInTransaction,
  type DbTransaction,
  type ProviderAccountProfileAuthRun,
} from "@bb/db";
import { providerAccountProfileIdSchema } from "@bb/domain";
import {
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperCurrentAuthoritySchema,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  isCompatibleHostDaemonProtocolVersion,
  type HostDaemonRpcCommand,
  type HostDaemonRpcResultForCommand,
} from "@bb/host-daemon-contract";
import { ApiError } from "../../errors.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import { withHostCleanup } from "../hosts/cleanup-context.js";
import { requireBridgeLaunchForProviderId } from "../system/provider-bridge-launch.js";
import {
  requireProviderAccountBindingContext,
  requireSameProviderAccountBindingContext,
} from "./provider-account-bindings.js";

const token = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u);
const startSchema = z.strictObject({
  environmentId: token,
  expectedHostId: token,
  providerId: z.literal("codex"),
  profileId: providerAccountProfileIdSchema,
  clientRequestId: token,
  operation: z.literal("logout").optional(),
});
const runSchema = z.strictObject({ runId: token });
type StartArgs = z.infer<typeof startSchema>;
type RunArgs = z.infer<typeof runSchema>;
type SignInCommand = Extract<
  HostDaemonRpcCommand,
  {
    type:
      | "provider.profile.signin.start"
      | "provider.profile.signin.status"
      | "provider.profile.signin.cancel";
  }
>;
type SignInOperation = HostDaemonRpcResultForCommand<SignInCommand>;
type SignInView = Extract<SignInOperation, { kind: "view" }>["view"];
type Prompt = Extract<SignInView, { state: "waiting" }>["prompt"];

const SIGN_IN_TIMING = Object.freeze({
  contextMs: 20_000,
  maxNativeMs: 900_000,
  cleanupMs: 10_000,
});
function hashKeeper(domain: string, value: unknown): string {
  return createHash("sha256")
    .update(internalProviderAuthKeeperHashInput(domain, value))
    .digest("hex");
}
function hashLaunch(value: unknown): string {
  return createHash("sha256")
    .update(internalProviderAuthKeeperCanonicalJson(value))
    .digest("hex");
}
export type ProviderProfileSignInResult = {
  operation?: "logout";
  runId: string;
  hostId: string;
  providerId: "codex";
  profileId: string;
  generation: number;
  state: ProviderAccountProfileAuthRun["phase"];
  deadlineAt: number;
  quiescent: boolean;
  reason: ProviderAccountProfileAuthRun["reason"];
  capturedBindingId: string | null;
  prompt?: Prompt;
};

class SignInFailure extends ApiError {
  constructor(
    code:
      | "invalid_request"
      | "provider_profile_signin_unavailable"
      | "provider_profile_signin_conflict" = "provider_profile_signin_unavailable",
  ) {
    super(
      code === "invalid_request" ? 400 : 409,
      code,
      code === "invalid_request"
        ? "Invalid profile sign-in request"
        : code === "provider_profile_signin_conflict"
          ? "Profile sign-in request conflicts with an existing run"
          : "Profile sign-in is unavailable or requires explicit recovery",
    );
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new SignInFailure("invalid_request");
  return parsed.data;
}

function metadata(
  run: ProviderAccountProfileAuthRun,
): ProviderProfileSignInResult {
  if (run.providerId !== "codex") throw new SignInFailure();
  const keeper = providerAccountProfileAuthKeeperMetadata(run);
  const proofKnown =
    keeper.attempt !== null &&
    keeper.lease !== null &&
    keeper.retirementProof !== null;
  const unsafeCapture =
    !proofKnown &&
    (run.phase === "awaiting_capture" || run.phase === "capturing");
  const neverDispatched =
    keeper.attempt !== null &&
    run.contextDispatchClaimedAt === null &&
    run.releasedAt !== null &&
    run.reason === "not_dispatched";
  return {
    runId: run.runId,
    ...(run.operation === "logout" ? { operation: "logout" as const } : {}),
    hostId: run.hostId,
    providerId: run.providerId,
    profileId: run.profileId,
    generation: run.generation,
    state: unsafeCapture ? "uncertain" : run.phase,
    deadlineAt: run.deadlineAt,
    quiescent: proofKnown || neverDispatched,
    reason: unsafeCapture ? "quiescence_unknown" : run.reason,
    capturedBindingId: run.capturedBindingId,
  };
}

export function createProviderProfileSignInService(
  deps: LoggedWorkSessionDeps,
  options: {
    ownerServerEpoch: string;
    enabled?: boolean;
    allowStart?: boolean;
    requireSupportedPlatform?: boolean;
    isActive?: () => boolean;
  },
) {
  const ownerServerEpoch = parse(z.string().uuid(), options.ownerServerEpoch);
  const enabled = options.enabled === true;
  const allowStart = options.allowStart ?? enabled;
  const isActive = options.isActive ?? (() => true);
  const timing = { ...SIGN_IN_TIMING };
  const transaction = <T>(work: (tx: DbTransaction) => T): T =>
    deps.db.transaction(work, { behavior: "immediate" });
  const ref = (run: ProviderAccountProfileAuthRun) => {
    if (!isActive()) throw new SignInFailure();
    return providerAccountProfileAuthRunRef(run, ownerServerEpoch);
  };
  const boundary = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      if (!enabled || !isActive()) throw new SignInFailure();
      return await work();
    } catch (error) {
      if (error instanceof SignInFailure) throw error;
      throw new SignInFailure();
    }
  };
  const load = (runId: string): ProviderAccountProfileAuthRun => {
    const run = getProviderAccountProfileAuthRun(deps.db, runId);
    if (run === null || run.providerId !== "codex") throw new SignInFailure();
    return run;
  };
  const requireSession = (
    run: ProviderAccountProfileAuthRun,
    cleanup: boolean,
  ): void => {
    const host = getHost(deps.db, run.hostId);
    const session = getSessionById(deps.db, { sessionId: run.hostSessionId });
    const attempt = providerAccountProfileAuthKeeperMetadata(run).attempt;
    if (
      !isActive() ||
      host === null ||
      host.destroyedAt !== null ||
      (host.phase !== "active" && !(cleanup && host.phase === "removing")) ||
      deps.hub.getDaemonSessionIdForHost(run.hostId) !== run.hostSessionId ||
      session === null ||
      attempt === null ||
      session.credentialEnrollmentId !== attempt.originalEnrollmentId ||
      session.instanceId !== attempt.originalDaemonIncarnation ||
      session.hostId !== run.hostId ||
      session.status !== "active" ||
      session.closedAt !== null ||
      session.leaseExpiresAt <= Date.now() ||
      !isCompatibleHostDaemonProtocolVersion(session.protocolVersion)
    )
      throw new SignInFailure();
  };
  const uncertain = (run: ProviderAccountProfileAuthRun): void => {
    try {
      transaction((tx) =>
        markProviderAccountProfileAuthUncertainInTransaction(tx, {
          run: ref(run),
          now: Date.now(),
        }),
      );
    } catch {}
  };
  const admission = (
    run: ProviderAccountProfileAuthRun,
  ): Omit<
    Extract<SignInCommand, { type: "provider.profile.signin.start" }>,
    "type" | "bridgeLaunch" | "attemptPinHash" | "leasePinHash"
  > => {
    if (
      run.providerId !== "codex" ||
      run.bridgeEpoch === null ||
      run.profileFingerprint === null
    )
      throw new SignInFailure();
    return {
      hostId: run.hostId,
      ...(run.operation === "logout" ? { operation: "logout" as const } : {}),
      hostSessionId: run.hostSessionId,
      providerId: run.providerId,
      profileId: run.profileId,
      profileFingerprint: run.profileFingerprint,
      runId: run.runId,
      generation: run.generation,
      bridgeEpoch: run.bridgeEpoch,
      deadlineAt: run.deadlineAt,
    };
  };
  const attempt = (run: ProviderAccountProfileAuthRun) => {
    const keeper = providerAccountProfileAuthKeeperMetadata(run);
    if (keeper.attempt === null) throw new SignInFailure();
    return {
      keeper,
      attemptPin: keeper.attempt,
      attemptPinHash: hashKeeper(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
        keeper.attempt,
      ),
    };
  };
  const resource = (run: ProviderAccountProfileAuthRun) => {
    const selected = attempt(run);
    if (
      selected.keeper.lease === null ||
      selected.keeper.lease.attemptPinHash !== selected.attemptPinHash
    )
      throw new SignInFailure();
    return {
      ...selected,
      leasePin: selected.keeper.lease,
      leasePinHash: hashKeeper(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
        selected.keeper.lease,
      ),
    };
  };
  const currentAuthority = (hostId: string) => {
    const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);
    const host = getHost(deps.db, hostId);
    const session =
      sessionId === null ? null : getSessionById(deps.db, { sessionId });
    if (
      !isActive() ||
      host === null ||
      host.destroyedAt !== null ||
      !["active", "removing"].includes(host.phase) ||
      session === null ||
      session.hostId !== hostId ||
      session.status !== "active" ||
      session.closedAt !== null ||
      session.leaseExpiresAt <= Date.now() ||
      session.credentialEnrollmentId === null ||
      !isCompatibleHostDaemonProtocolVersion(session.protocolVersion)
    )
      throw new SignInFailure();
    return parse(internalProviderAuthKeeperCurrentAuthoritySchema, {
      hostId,
      currentEnrollmentId: session.credentialEnrollmentId,
      currentHostSessionId: session.id,
      currentDaemonIncarnation: session.instanceId,
    });
  };
  const requireSameAuthority = (
    expected: ReturnType<typeof currentAuthority>,
  ): void => {
    if (!isDeepStrictEqual(currentAuthority(expected.hostId), expected))
      throw new SignInFailure();
  };
  const requireKeeperResponse = (
    run: ProviderAccountProfileAuthRun,
    returned: SignInOperation["keeper"],
  ): void => {
    const selected = resource(run);
    if (
      returned.attemptPinHash !== selected.attemptPinHash ||
      returned.leasePinHash !== selected.leasePinHash ||
      !isDeepStrictEqual(returned.leasePin, selected.leasePin)
    )
      throw new SignInFailure();
  };
  const bridgeLaunchFor = (run: ProviderAccountProfileAuthRun) => {
    const selected = attempt(run);
    const launch = structuredClone(
      requireBridgeLaunchForProviderId(deps, run.providerId),
    );
    if (hashLaunch(launch) !== selected.attemptPin.launchDigest)
      throw new SignInFailure();
    return launch;
  };
  const acknowledgeResource = async (
    run: ProviderAccountProfileAuthRun,
  ): Promise<boolean> => {
    try {
      const selected = resource(run);
      const proof = selected.keeper.retirementProof;
      if (proof === null) return false;
      if (run.keeperResourceAckAt !== null) return true;
      const authority = currentAuthority(run.hostId);
      const result = await withHostCleanup(deps, run.hostId, () =>
        callHostOnlineRpc(deps, {
          hostId: run.hostId,
          expectedSessionId: authority.currentHostSessionId,
          timeoutMs: 15_000,
          command: {
            type: "provider.profile.signin.retirement_ack",
            attemptPin: selected.attemptPin,
            attemptPinHash: selected.attemptPinHash,
            leasePin: selected.leasePin,
            leasePinHash: selected.leasePinHash,
            currentAuthority: authority,
            retirementCas: proof.retirementCas,
          },
        }),
      );
      requireSameAuthority(authority);
      if (
        !("acknowledged" in result) ||
        result.attemptPinHash !== selected.attemptPinHash ||
        result.leasePinHash !== selected.leasePinHash ||
        result.retirementCasId !== proof.retirementCas.retirementCasId
      )
        return false;
      transaction((tx) =>
        acknowledgeProviderAccountProfileAuthKeeperResourceInTransaction(tx, {
          runId: run.runId,
          generation: run.generation,
          attemptPinHash: selected.attemptPinHash,
          leasePinHash: selected.leasePinHash,
          retirementCas: proof.retirementCas,
          currentAuthority: authority,
          now: Date.now(),
        }),
      );
      return true;
    } catch {
      return false;
    }
  };
  const observe = async (
    initial: ProviderAccountProfileAuthRun,
    type: SignInCommand["type"],
  ): Promise<ProviderProfileSignInResult> => {
    let run = initial;
    try {
      ref(run);
      requireSession(run, type === "provider.profile.signin.cancel");
      const tuple = admission(run);
      const selected = resource(run);
      const call = () =>
        callHostOnlineRpc(deps, {
          hostId: run.hostId,
          expectedSessionId: run.hostSessionId,
          timeoutMs: 30_000,
          command: {
            type,
            ...tuple,
            attemptPinHash: selected.attemptPinHash,
            leasePinHash: selected.leasePinHash,
            bridgeLaunch: bridgeLaunchFor(run),
          },
        });
      const result =
        type === "provider.profile.signin.cancel"
          ? await withHostCleanup(deps, run.hostId, call)
          : await call();
      requireKeeperResponse(run, result.keeper);
      requireSession(run, type === "provider.profile.signin.cancel");
      if (
        result.kind === "view" &&
        (result.view.runId !== tuple.runId ||
          result.view.generation !== tuple.generation ||
          result.view.bridgeEpoch !== tuple.bridgeEpoch ||
          result.view.profileId !== tuple.profileId ||
          result.view.deadlineAt !== tuple.deadlineAt)
      )
        throw new SignInFailure();
      const bindingAck = result.keeper.bindingAck;
      if (bindingAck !== null)
        run = transaction((tx) =>
          recordProviderAccountProfileAuthKeeperBindingAckInTransaction(tx, {
            run: ref(run),
            bindingAck,
            now: Date.now(),
          }),
        );
      const retirementEvidence = result.keeper.retirementEvidence;
      if (retirementEvidence !== null) {
        const state =
          result.kind === "view" && result.view.state === "logged_out"
            ? "logged_out"
            : result.kind === "view" && result.view.state === "awaiting_capture"
              ? "awaiting_capture"
              : run.cancelRequestedAt !== null ||
                  (result.kind === "view" && result.view.state === "cancelled")
                ? "cancelled"
                : Date.now() >= run.deadlineAt ||
                    (result.kind === "view" && result.view.state === "expired")
                  ? "expired"
                  : "failed";
        run = transaction((tx) =>
          recordProviderAccountProfileAuthKeeperRetirementInTransaction(tx, {
            run: ref(run),
            evidence: retirementEvidence,
            cleanupClaim: null,
            state,
            now: Date.now(),
          }),
        ).run;
        await acknowledgeResource(run);
        return metadata(run);
      }
      if (result.kind !== "view") throw new SignInFailure();
      const view = result.view;
      const observed = transaction((tx) =>
        recordProviderAccountProfileAuthObservationInTransaction(tx, {
          run: ref(run),
          observation: {
            state: view.state,
            quiescent: view.quiescent,
            ...(view.reason === undefined ? {} : { reason: view.reason }),
          },
          now: Date.now(),
        }),
      );
      const response = metadata(observed.run);
      if (
        observed.canReturnPrompt &&
        view.state === "waiting" &&
        view.prompt !== undefined
      )
        response.prompt = {
          kind: "device-code",
          verificationUrl: view.prompt.verificationUrl,
          userCode: view.prompt.userCode,
        };
      return response;
    } catch {
      if (
        providerAccountProfileAuthKeeperMetadata(run).retirementProof === null
      )
        uncertain(run);
      throw new SignInFailure();
    }
  };
  const recover = async (
    initial: ProviderAccountProfileAuthRun,
  ): Promise<ProviderAccountProfileAuthRun> => {
    let run = initial;
    try {
      if (
        providerAccountProfileAuthKeeperMetadata(run).retirementProof !== null
      ) {
        if (
          run.releasedAt === null &&
          ["uncertain", "closing"].includes(run.phase)
        )
          run = transaction((tx) =>
            settleProviderAccountProfileAuthQuiescentOrphanInTransaction(tx, {
              run: ref(run),
              now: Date.now(),
            }),
          );
        await acknowledgeResource(run);
        return run;
      }
      ref(run);
      const selected = attempt(run);
      const authority = currentAuthority(run.hostId);
      const found = await withHostCleanup(deps, run.hostId, () =>
        callHostOnlineRpc(deps, {
          hostId: run.hostId,
          expectedSessionId: authority.currentHostSessionId,
          timeoutMs: 15_000,
          command: {
            type: "provider.profile.signin.discover",
            attemptPin: selected.attemptPin,
            attemptPinHash: selected.attemptPinHash,
            currentAuthority: authority,
          },
        }),
      );
      requireSameAuthority(authority);
      type FoundKeeper = Extract<
        HostDaemonRpcResultForCommand<
          Extract<
            HostDaemonRpcCommand,
            { type: "provider.profile.signin.discover" }
          >
        >,
        { kind: "found" }
      >["keeper"];
      let target: FoundKeeper;
      if (found.kind === "found") target = found.keeper;
      else if (found.kind === "none") {
        const renewalAuthority =
          getProviderAccountProfileAuthCleanupPreparationRenewalAuthority(
            deps.db,
            {
              run: ref(run),
              now: Date.now(),
            },
          );
        const prepared = await withHostCleanup(deps, run.hostId, () =>
          callHostOnlineRpc(deps, {
            hostId: run.hostId,
            expectedSessionId: authority.currentHostSessionId,
            timeoutMs: 15_000,
            command: {
              type: "provider.profile.signin.prepare_cleanup",
              attemptPin: selected.attemptPin,
              attemptPinHash: selected.attemptPinHash,
              renewalAuthority,
              currentAuthority: authority,
            },
          }),
        );
        requireSameAuthority(authority);
        if (prepared.kind !== "prepared-cleanup") return run;
        target = {
          attemptPinHash: prepared.attemptPinHash,
          leasePin: prepared.leasePin,
          leasePinHash: prepared.leasePinHash,
          bindingObservation: prepared.bindingObservation,
        };
      } else return run;
      if (
        target.attemptPinHash !== selected.attemptPinHash ||
        target.leasePinHash !==
          hashKeeper(
            INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
            target.leasePin,
          ) ||
        target.leasePin.attemptPinHash !== selected.attemptPinHash
      )
        return run;
      const bindingObservation = target.bindingObservation;
      if (
        bindingObservation.kind === "uncertain" &&
        (run.dispatchClaimedAt !== null ||
          selected.keeper.bindingIntent !== null)
      )
        return run;
      const targetBinding =
        bindingObservation.kind === "observed"
          ? bindingObservation.binding
          : null;
      if (
        (targetBinding === null && selected.keeper.bindingAck !== null) ||
        (targetBinding !== null &&
          !isDeepStrictEqual(targetBinding, selected.keeper.bindingIntent))
      )
        return run;
      run = transaction((tx) =>
        pinProviderAccountProfileAuthKeeperLeaseInTransaction(tx, {
          run: ref(run),
          leasePin: target.leasePin,
          now: Date.now(),
        }),
      );
      const claim = transaction((tx) => {
        const now = Date.now();
        return claimProviderAccountProfileAuthKeeperCleanupInTransaction(tx, {
          run: ref(run),
          currentHostSessionId: authority.currentHostSessionId,
          bindingObservation,
          now,
          expiresAt: now + 30_000,
        });
      });
      run = claim.run;
      const held = resource(run);
      const result = await withHostCleanup(deps, run.hostId, () =>
        callHostOnlineRpc(deps, {
          hostId: run.hostId,
          expectedSessionId: authority.currentHostSessionId,
          timeoutMs: timing.cleanupMs + 15_000,
          command: {
            type: "provider.profile.signin.cleanup",
            attemptPin: held.attemptPin,
            attemptPinHash: held.attemptPinHash,
            leasePin: held.leasePin,
            leasePinHash: held.leasePinHash,
            currentAuthority: authority,
            cleanupGrant: claim.claim.grant,
          },
        }),
      );
      requireSameAuthority(authority);
      if (result.kind !== "retirement") return run;
      requireKeeperResponse(run, result.keeper);
      const state =
        run.cancelRequestedAt !== null
          ? "cancelled"
          : Date.now() >= run.deadlineAt
            ? "expired"
            : "failed";
      run = transaction((tx) =>
        recordProviderAccountProfileAuthKeeperRetirementInTransaction(tx, {
          run: ref(run),
          evidence: result.keeper.retirementEvidence,
          cleanupClaim: claim.claim,
          state,
          now: Date.now(),
        }),
      ).run;
      await acknowledgeResource(run);
      return run;
    } catch {
      return getProviderAccountProfileAuthRun(deps.db, initial.runId) ?? run;
    }
  };

  const status = (input: RunArgs): Promise<ProviderProfileSignInResult> =>
    boundary(async () => {
      const run = load(parse(runSchema, input).runId);
      const keeper = providerAccountProfileAuthKeeperMetadata(run);
      if (keeper.retirementProof !== null) return metadata(await recover(run));
      if (run.releasedAt === null && run.ownerServerEpoch !== ownerServerEpoch)
        return {
          ...metadata(run),
          state: "uncertain",
          reason: "server_restart",
        };
      if (keeper.attempt === null) return metadata(run);
      if (
        run.releasedAt === null &&
        (run.phase === "uncertain" || run.phase === "closing")
      )
        return metadata(await recover(run));
      if (
        run.releasedAt !== null ||
        run.dispatchClaimedAt === null ||
        run.phase === "capturing"
      )
        return metadata(run);
      return observe(run, "provider.profile.signin.status");
    });
  return {
    status,
    continue: status,
    start: (input: StartArgs): Promise<ProviderProfileSignInResult> =>
      boundary(async () => {
        if (!allowStart) throw new SignInFailure();
        const args = parse(startSchema, input);
        const replay = getProviderAccountProfileAuthRunByClientKey(deps.db, {
          hostId: args.expectedHostId,
          providerId: args.providerId,
          profileId: args.profileId,
          clientRequestId: args.clientRequestId,
        });
        if (replay !== null) {
          if (
            replay.environmentId !== args.environmentId ||
            replay.operation !== (args.operation ?? "sign-in")
          )
            throw new SignInFailure("provider_profile_signin_conflict");
          return metadata(replay);
        }
        const scope = {
          environmentId: args.environmentId,
          providerId: args.providerId,
          threadId: null,
        };
        const context = requireProviderAccountBindingContext(
          deps,
          deps.db,
          scope,
          "profiles",
        );
        if (
          context.hostId !== args.expectedHostId ||
          context.sessionId === null
        )
          throw new SignInFailure("provider_profile_signin_conflict");
        const sessionId = context.sessionId;
        const platform = deps.hub.getDaemonPlatformForHost(context.hostId);
        if (
          options.requireSupportedPlatform &&
          platform !== "darwin" &&
          platform !== "linux" &&
          platform !== "wsl"
        )
          throw new SignInFailure();
        const bridgeLaunch = structuredClone(
          requireBridgeLaunchForProviderId(deps, args.providerId),
        );
        const launchDigest = hashLaunch(bridgeLaunch);
        const authority = currentAuthority(context.hostId);
        if (authority.currentHostSessionId !== sessionId)
          throw new SignInFailure();
        requireSameProviderAccountBindingContext(
          deps,
          deps.db,
          scope,
          context,
          "profiles",
        );
        requireSameAuthority(authority);
        const now = Date.now();
        const prepared = publishProviderAccountProfileAuthRun(deps.db, {
          hostId: context.hostId,
          providerId: args.providerId,
          profileId: args.profileId,
          projectId: context.projectId,
          environmentId: context.environmentId,
          hostSessionId: sessionId,
          clientRequestId: args.clientRequestId,
          ownerServerEpoch,
          deadlineAt: now + 15 * 60_000,
          launchDigest,
          ...(args.operation ? { operation: args.operation } : {}),
          now,
        });
        if (!prepared.created || !prepared.contextClaimed)
          return metadata(prepared.run);
        let run = prepared.run;
        try {
          requireSession(run, false);
          const selected = attempt(run);
          const result = await callHostOnlineRpc(deps, {
            hostId: run.hostId,
            expectedSessionId: run.hostSessionId,
            timeoutMs: timing.contextMs + 15_000,
            command: {
              type: "provider.profile.signin.context",
              hostId: run.hostId,
              hostSessionId: run.hostSessionId,
              providerId: args.providerId,
              profileId: run.profileId,
              bridgeLaunch,
              attemptPin: selected.attemptPin,
              attemptPinHash: selected.attemptPinHash,
              renewalAuthority: prepared.renewalAuthority,
              timing: { ...timing },
            },
          });
          if (
            result.keeper.attemptPinHash !== selected.attemptPinHash ||
            result.keeper.leasePin.attemptPinHash !== selected.attemptPinHash ||
            result.keeper.leasePinHash !==
              hashKeeper(
                INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.leasePin,
                result.keeper.leasePin,
              )
          )
            throw new SignInFailure();
          run = transaction((tx) => {
            requireSameProviderAccountBindingContext(
              deps,
              tx,
              scope,
              context,
              "profiles",
            );
            return freezeProviderAccountProfileAuthContextInTransaction(tx, {
              run: ref(run),
              bridgeEpoch: result.context.bridgeEpoch,
              profileFingerprint: result.context.profileFingerprint,
              leasePin: result.keeper.leasePin,
              now: Date.now(),
            });
          });
          const claimed = transaction((tx) => {
            requireSameProviderAccountBindingContext(
              deps,
              tx,
              scope,
              context,
              "profiles",
            );
            return claimProviderAccountProfileAuthDispatchInTransaction(tx, {
              run: ref(run),
              now: Date.now(),
            });
          });
          run = claimed.run;
          if (!claimed.claimed) return metadata(run);
        } catch {
          uncertain(run);
          throw new SignInFailure();
        }
        return observe(run, "provider.profile.signin.start");
      }),
    cancel: (input: RunArgs): Promise<ProviderProfileSignInResult> =>
      boundary(async () => {
        let run = load(parse(runSchema, input).runId);
        if (run.releasedAt !== null) {
          await acknowledgeResource(run);
          return metadata(run);
        }
        if (run.ownerServerEpoch !== ownerServerEpoch)
          return {
            ...metadata(run),
            state: "uncertain",
            reason: "server_restart",
          };
        run = transaction((tx) =>
          requestProviderAccountProfileAuthCancellationInTransaction(tx, {
            run: ref(run),
            now: Date.now(),
          }),
        );
        if (run.releasedAt !== null) {
          await acknowledgeResource(run);
          return metadata(run);
        }
        if (
          run.dispatchClaimedAt === null ||
          run.bridgeEpoch === null ||
          deps.hub.getDaemonSessionIdForHost(run.hostId) !== run.hostSessionId
        )
          return metadata(await recover(run));
        return observe(run, "provider.profile.signin.cancel");
      }),
    capture: (input: RunArgs) =>
      boundary(async () => {
        let run = load(parse(runSchema, input).runId);
        if (run.phase === "captured") {
          const binding =
            run.capturedBindingId === null
              ? null
              : getProviderAccountBinding(deps.db, run.capturedBindingId);
          if (
            run.releasedAt === null ||
            run.quiescentAt === null ||
            binding === null ||
            binding.revokedAt !== null ||
            binding.hostId !== run.hostId ||
            binding.providerId !== run.providerId ||
            binding.identity.profile.kind !== "registered" ||
            binding.identity.profile.profileId !== run.profileId ||
            binding.identity.profile.fingerprint !== run.profileFingerprint ||
            getProviderAccountProfileRevocation(deps.db, run) !== null
          )
            throw new SignInFailure();
          return { binding, created: false };
        }
        requireSession(run, false);
        const scope = {
          environmentId: run.environmentId,
          providerId: run.providerId,
          threadId: null,
        };
        const context = requireProviderAccountBindingContext(
          deps,
          deps.db,
          scope,
          "identity",
        );
        requireProviderAccountBindingContext(deps, deps.db, scope, "profiles");
        if (
          context.hostId !== run.hostId ||
          context.projectId !== run.projectId ||
          context.sessionId !== run.hostSessionId
        )
          throw new SignInFailure();
        const claimed = transaction((tx) => {
          requireSameProviderAccountBindingContext(
            deps,
            tx,
            scope,
            context,
            "identity",
          );
          requireProviderAccountBindingContext(deps, tx, scope, "profiles");
          const now = Date.now();
          return claimProviderAccountProfileAuthCaptureInTransaction(tx, {
            run: ref(run),
            now,
            leaseUntil: now + 30_000,
          });
        });
        run = claimed.run;
        try {
          const identity = await callHostOnlineRpc(deps, {
            hostId: run.hostId,
            expectedSessionId: run.hostSessionId,
            timeoutMs: 30_000,
            command: {
              type: "provider.account.current",
              providerId: run.providerId,
              cwd: context.cwd,
              bridgeLaunch: requireBridgeLaunchForProviderId(
                deps,
                run.providerId,
              ),
              contributedEnv: [],
              accountBinding: null,
              accountProfile: { kind: "registered", profileId: run.profileId },
            },
          });
          requireSession(run, false);
          return transaction((tx) => {
            requireSameProviderAccountBindingContext(
              deps,
              tx,
              scope,
              context,
              "identity",
            );
            requireProviderAccountBindingContext(deps, tx, scope, "profiles");
            return captureProviderAccountBindingInTransaction(tx, {
              hostId: run.hostId,
              providerId: run.providerId,
              identity,
              authCaptureClaim: claimed.claim,
            });
          });
        } catch {
          uncertain(run);
          throw new SignInFailure();
        }
      }),
    recoverPage: (args: { afterRunId: string | null; limit: number }) =>
      boundary(async () => {
        const runs = listProviderAccountProfileAuthRecoveryPage(deps.db, args);
        for (let offset = 0; offset < runs.length; offset += 4) {
          await Promise.allSettled(
            runs.slice(offset, offset + 4).map((run) => recover(run)),
          );
        }
        return {
          nextAfterRunId: runs.at(-1)?.runId ?? null,
          count: runs.length,
        };
      }),
    quarantine: (args: { limit?: number } = {}) =>
      boundary(() =>
        transaction((tx) =>
          quarantineProviderAccountProfileAuthRunsInTransaction(tx, {
            ownerServerEpoch,
            now: Date.now(),
            limit: args.limit ?? 128,
          }).map(metadata),
        ),
      ),
  };
}

export type ProviderProfileSignInService = ReturnType<
  typeof createProviderProfileSignInService
>;
