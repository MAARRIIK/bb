import {
  AgentTeamStateError,
  claimPendingAgentTeamChatPreparationInTransaction,
  completeAgentTeamChatPreparationInTransaction,
  finishAgentTeamChatQueuePreparationInTransaction,
  inspectAgentTeamChatPreparationClaim,
  markAgentTeamChatPreparationInterruptedInTransaction,
  retryAgentTeamChatPreparationInTransaction,
  type DbConnection,
  type DbNotifier,
} from "@bb/db";
import { ProjectAttachmentError, type PromptInput } from "@bb/domain";
import { ApiError } from "../errors.js";
import { resolvePluginMentionContextInputs } from "./plugins/plugin-mentions.js";
import { resolvePromptAttachmentReferences } from "./projects/attachments.js";

type PreparationDeps = {
  db: DbConnection;
  dataDir: string;
  hub: Pick<DbNotifier, "notifyThread">;
};
type ClaimResult = ReturnType<
  typeof claimPendingAgentTeamChatPreparationInTransaction
>;
type PreparationClaim = Extract<ClaimResult, { kind: "claimed" }>["claim"];
type CompletionArgs = Parameters<
  typeof completeAgentTeamChatPreparationInTransaction
>[1];
type CompletionResult = ReturnType<
  typeof completeAgentTeamChatPreparationInTransaction
>;

class PreparationStopped extends Error {
  constructor(readonly kind: "stale" | "stopped") {
    super("The team chat preparation claim is no longer current");
  }
}

function completePreparation(
  deps: PreparationDeps,
  claim: PreparationClaim,
  outcome: CompletionArgs["outcome"],
): CompletionResult {
  const result = deps.db.transaction(
    (tx) => {
      const completion = completeAgentTeamChatPreparationInTransaction(tx, {
        intentId: claim.id,
        generation: claim.generation,
        claimToken: claim.claimToken,
        outcome,
        now: Date.now(),
      });
      if (
        completion.kind === "prepared" &&
        completion.created &&
        !finishAgentTeamChatQueuePreparationInTransaction(tx, completion.intent)
      )
        throw new AgentTeamStateError(
          "conflict",
          "The team chat preparation no longer matches its queued message",
        );
      return completion;
    },
    { behavior: "immediate" },
  );
  if (
    (result.kind === "prepared" || result.kind === "failed") &&
    result.created
  )
    deps.hub.notifyThread(result.intent.originThreadId, ["queue-changed"]);
  return result;
}

async function resolvePreparation(
  deps: PreparationDeps,
  claim: PreparationClaim,
): Promise<CompletionResult> {
  const beforeResolve = () => {
    const current = inspectAgentTeamChatPreparationClaim(deps.db, {
      intentId: claim.id,
      generation: claim.generation,
      claimToken: claim.claimToken,
    });
    if (current.kind !== "current") throw new PreparationStopped(current.kind);
  };
  let input: PromptInput[];
  try {
    const context = await resolvePluginMentionContextInputs(
      claim.sourceInput,
      beforeResolve,
    );
    beforeResolve();
    input = [...claim.sourceInput, ...context];
  } catch (error) {
    if (error instanceof PreparationStopped)
      return error.kind === "stale" ? { kind: "stale" } : { kind: "stopped" };
    return completePreparation(deps, claim, {
      kind: "failed",
      code:
        error instanceof ApiError &&
        error.body.code === "plugin_mention_resolve_failed"
          ? "mention_unavailable"
          : "uncertain",
    });
  }
  try {
    input = await resolvePromptAttachmentReferences({
      db: deps.db,
      dataDir: deps.dataDir,
      input,
      projectId: claim.projectId,
      hostId: claim.originHostId,
      beforeResolve,
    });
  } catch (error) {
    if (error instanceof PreparationStopped)
      return error.kind === "stale" ? { kind: "stale" } : { kind: "stopped" };
    return completePreparation(deps, claim, {
      kind: "failed",
      code:
        error instanceof ApiError || error instanceof ProjectAttachmentError
          ? "attachment_unavailable"
          : "uncertain",
    });
  }
  try {
    return completePreparation(deps, claim, {
      kind: "prepared",
      executionInput: input,
    });
  } catch (error) {
    if (!(error instanceof ProjectAttachmentError)) throw error;
    return completePreparation(deps, claim, {
      kind: "failed",
      code: "attachment_unavailable",
    });
  }
}

export async function prepareAgentTeamChatIntent(
  deps: PreparationDeps,
  args: Parameters<typeof claimPendingAgentTeamChatPreparationInTransaction>[1],
) {
  const result = deps.db.transaction(
    (tx) => claimPendingAgentTeamChatPreparationInTransaction(tx, args),
    { behavior: "immediate" },
  );
  if (result.kind !== "claimed" || !result.created) return result;
  return resolvePreparation(deps, result.claim);
}

export async function retryAgentTeamChatIntentPreparation(
  deps: PreparationDeps,
  args: Parameters<typeof retryAgentTeamChatPreparationInTransaction>[1],
) {
  const result = deps.db.transaction(
    (tx) => retryAgentTeamChatPreparationInTransaction(tx, args),
    { behavior: "immediate" },
  );
  if (result.kind !== "claimed" || !result.created) return result;
  return resolvePreparation(deps, result.claim);
}

export function recoverInterruptedAgentTeamChatPreparation(
  deps: Pick<PreparationDeps, "db" | "hub">,
  args: Parameters<
    typeof markAgentTeamChatPreparationInterruptedInTransaction
  >[1],
) {
  const result = deps.db.transaction(
    (tx) => markAgentTeamChatPreparationInterruptedInTransaction(tx, args),
    { behavior: "immediate" },
  );
  if (result.kind === "failed" && result.created)
    deps.hub.notifyThread(result.intent.originThreadId, ["queue-changed"]);
  return result;
}
