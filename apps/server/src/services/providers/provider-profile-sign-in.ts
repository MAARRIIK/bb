import { z } from "zod";
import {
  captureProviderAccountBindingInTransaction,
  claimProviderAccountProfileAuthCaptureInTransaction,
  claimProviderAccountProfileAuthDispatchInTransaction,
  failProviderAccountProfileAuthBeforeDispatchInTransaction,
  freezeProviderAccountProfileAuthContextInTransaction,
  getHost,
  getProviderAccountBinding,
  getProviderAccountProfileRevocation,
  getProviderAccountProfileAuthRun,
  getProviderAccountProfileAuthRunByClientKey,
  getSessionById,
  markProviderAccountProfileAuthUncertainInTransaction,
  prepareProviderAccountProfileAuthRunInTransaction,
  providerAccountProfileAuthRunRef,
  quarantineProviderAccountProfileAuthRunsInTransaction,
  recordProviderAccountProfileAuthObservationInTransaction,
  requestProviderAccountProfileAuthCancellationInTransaction,
  type DbTransaction,
  type ProviderAccountProfileAuthRun,
} from "@bb/db";
import { providerAccountProfileIdSchema } from "@bb/domain";
import {
  isCompatibleHostDaemonProtocolVersion,
  type HostDaemonRpcCommand,
  type HostDaemonRpcResultForCommand,
} from "@bb/host-daemon-contract";
import { ApiError } from "../../errors.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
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
type SignInView = HostDaemonRpcResultForCommand<SignInCommand>;
type Prompt = Extract<SignInView, { state: "waiting" }>["prompt"];

export type ProviderProfileSignInResult = {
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
  return {
    runId: run.runId,
    hostId: run.hostId,
    providerId: run.providerId,
    profileId: run.profileId,
    generation: run.generation,
    state: run.phase,
    deadlineAt: run.deadlineAt,
    quiescent: run.quiescentAt !== null,
    reason: run.reason,
    capturedBindingId: run.capturedBindingId,
  };
}

export function createProviderProfileSignInService(
  deps: LoggedWorkSessionDeps,
  options: {
    ownerServerEpoch: string;
    enabled?: boolean;
    allowStart?: boolean;
    isActive?: () => boolean;
  },
) {
  const ownerServerEpoch = parse(z.string().uuid(), options.ownerServerEpoch);
  const enabled = options.enabled === true;
  const allowStart = options.allowStart ?? enabled;
  const isActive = options.isActive ?? (() => true);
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
    if (
      !isActive() ||
      host === null ||
      host.destroyedAt !== null ||
      (host.phase !== "active" && !(cleanup && host.phase === "removing")) ||
      deps.hub.getDaemonSessionIdForHost(run.hostId) !== run.hostSessionId ||
      session === null ||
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
    "type" | "bridgeLaunch"
  > => {
    if (
      run.providerId !== "codex" ||
      run.bridgeEpoch === null ||
      run.profileFingerprint === null
    )
      throw new SignInFailure();
    return {
      hostId: run.hostId,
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
  const observe = async (
    run: ProviderAccountProfileAuthRun,
    type: SignInCommand["type"],
  ): Promise<ProviderProfileSignInResult> => {
    try {
      ref(run);
      requireSession(run, type === "provider.profile.signin.cancel");
      const tuple = admission(run);
      const result = await callHostOnlineRpc(deps, {
        hostId: run.hostId,
        expectedSessionId: run.hostSessionId,
        timeoutMs: 30_000,
        command: {
          type,
          ...tuple,
          bridgeLaunch: requireBridgeLaunchForProviderId(deps, run.providerId),
        },
      });
      if (
        result.runId !== tuple.runId ||
        result.generation !== tuple.generation ||
        result.bridgeEpoch !== tuple.bridgeEpoch ||
        result.profileId !== tuple.profileId ||
        result.deadlineAt !== tuple.deadlineAt
      )
        throw new SignInFailure();
      requireSession(run, type === "provider.profile.signin.cancel");
      const observed = transaction((tx) =>
        recordProviderAccountProfileAuthObservationInTransaction(tx, {
          run: ref(run),
          observation: {
            state: result.state,
            quiescent: result.quiescent,
            ...(result.reason === undefined ? {} : { reason: result.reason }),
          },
          now: Date.now(),
        }),
      );
      const response = metadata(observed.run);
      if (
        observed.canReturnPrompt &&
        result.state === "waiting" &&
        result.prompt !== undefined
      )
        response.prompt = {
          kind: "device-code",
          verificationUrl: result.prompt.verificationUrl,
          userCode: result.prompt.userCode,
        };
      return response;
    } catch {
      uncertain(run);
      throw new SignInFailure();
    }
  };

  return {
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
          if (replay.environmentId !== args.environmentId)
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
        const prepared = transaction((tx) => {
          requireSameProviderAccountBindingContext(
            deps,
            tx,
            scope,
            context,
            "profiles",
          );
          const now = Date.now();
          return prepareProviderAccountProfileAuthRunInTransaction(tx, {
            hostId: context.hostId,
            providerId: args.providerId,
            profileId: args.profileId,
            projectId: context.projectId,
            environmentId: context.environmentId,
            hostSessionId: sessionId,
            clientRequestId: args.clientRequestId,
            ownerServerEpoch,
            deadlineAt: now + 15 * 60_000,
            now,
          });
        });
        if (!prepared.created) return metadata(prepared.run);
        let run = prepared.run;
        try {
          requireSession(run, false);
          const result = await callHostOnlineRpc(deps, {
            hostId: run.hostId,
            expectedSessionId: run.hostSessionId,
            timeoutMs: 30_000,
            command: {
              type: "provider.profile.signin.context",
              hostId: run.hostId,
              hostSessionId: run.hostSessionId,
              providerId: args.providerId,
              profileId: run.profileId,
              bridgeLaunch: requireBridgeLaunchForProviderId(
                deps,
                run.providerId,
              ),
            },
          });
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
              bridgeEpoch: result.bridgeEpoch,
              profileFingerprint: result.profileFingerprint,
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
          try {
            transaction((tx) =>
              failProviderAccountProfileAuthBeforeDispatchInTransaction(tx, {
                run: ref(run),
                now: Date.now(),
              }),
            );
          } catch {}
          throw new SignInFailure();
        }
        return observe(run, "provider.profile.signin.start");
      }),
    status: (input: RunArgs): Promise<ProviderProfileSignInResult> =>
      boundary(async () => {
        const run = load(parse(runSchema, input).runId);
        if (
          run.releasedAt === null &&
          run.ownerServerEpoch !== ownerServerEpoch
        )
          return {
            ...metadata(run),
            state: "uncertain",
            reason: "server_restart",
          };
        if (
          run.releasedAt !== null ||
          run.dispatchClaimedAt === null ||
          run.phase === "capturing"
        )
          return metadata(run);
        return observe(run, "provider.profile.signin.status");
      }),
    cancel: (input: RunArgs): Promise<ProviderProfileSignInResult> =>
      boundary(async () => {
        let run = load(parse(runSchema, input).runId);
        if (run.releasedAt !== null) return metadata(run);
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
        if (run.releasedAt !== null) return metadata(run);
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
