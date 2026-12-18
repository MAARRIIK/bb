import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { eq } from "drizzle-orm";
import {
  codexQueueAccounts,
  queuedThreadMessages,
  threadProviderAccountBindings,
  getEnvironment,
  getThread,
  getThreadProviderAccountBinding,
  getProviderAccountBindingSnapshot,
  getQueuedThreadMessage,
  getAgentTeamRuntimeContext,
  listQueuedThreadMessageCountsByThreadIds,
  type DbQueryConnection,
  type DbTransaction,
  type ProviderTransitionRow,
  type QueuedThreadMessageRow,
} from "@bb/db";
import type { Thread } from "@bb/domain";
import {
  codexQueueTargetSchema,
  type ProviderSwitchPreviewRequest,
  type CreateQueuedMessageRequest,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import { allowsQueuedMessageProviderSwitch } from "./queued-message-provider.js";
import { createQueuedMessageClaimLostError } from "./queue-waits.js";

type Target = NonNullable<CreateQueuedMessageRequest["codexQueue"]>;
type Transfer = NonNullable<
  ProviderTransitionRow["execution"]["codexTransfer"]
>;
type Transition = Pick<
  ProviderTransitionRow,
  | "threadId"
  | "hostId"
  | "environmentId"
  | "sourceProviderId"
  | "targetProviderId"
  | "execution"
>;
function conflict(message: string): never {
  throw new ApiError(409, "account_binding_conflict", message);
}
export function queueAccount(db: DbQueryConnection, id: string) {
  const row = db
    .select()
    .from(codexQueueAccounts)
    .where(eq(codexQueueAccounts.messageId, id))
    .get();
  return row ? codexQueueTargetSchema.parse(row.target) : null;
}
function targetBinding(db: DbQueryConnection, thread: Thread, target: Target) {
  const env =
    thread.environmentId === null
      ? null
      : getEnvironment(db, thread.environmentId);
  if (
    thread.providerId !== "codex" ||
    thread.executionKind !== "provider" ||
    thread.environmentId !== target.environmentId ||
    env?.hostId !== target.hostId ||
    getAgentTeamRuntimeContext(db, thread.id) !== null
  )
    conflict("Окружение или провайдер диалога изменились.");
  if (target.to === null) {
    if (target.revision !== null) conflict("Проверьте выбранный аккаунт.");
    return null;
  }
  let binding;
  try {
    binding = getProviderAccountBindingSnapshot(db, target.to, {
      hostId: target.hostId,
      providerId: "codex",
    });
  } catch {
    conflict("Выбранный аккаунт Codex недоступен. Проверьте вход.");
  }
  if (
    binding.revision !== target.revision ||
    binding.identity.profile.kind !== "registered"
  )
    conflict("Выбранный профиль изменился.");
  return binding;
}
export function pinQueueAccount(
  tx: DbTransaction,
  thread: Thread,
  row: QueuedThreadMessageRow,
  target: Target,
) {
  targetBinding(tx, thread, target);
  if (
    row.threadId !== thread.id ||
    (row.providerId !== "codex" &&
      !(
        row.providerId === "chatgpt" &&
        target.to === null &&
        target.revision === null
      )) ||
    row.providerSwitchPolicy !== "recent-messages" ||
    row.targetKind !== "provider" ||
    row.payloadKind !== "inline"
  )
    conflict("Не удалось закрепить аккаунт за сообщением.");
  tx.insert(codexQueueAccounts).values({ messageId: row.id, target }).run();
  tx.update(queuedThreadMessages)
    .set({ providerSwitchOperationId: randomUUID() })
    .where(eq(queuedThreadMessages.id, row.id))
    .run();
}
export function queueAssignment(
  db: DbQueryConnection,
  thread: Thread,
  rows: readonly QueuedThreadMessageRow[],
) {
  const pinned = rows.find(
    (row) =>
      (row.providerId === "codex" || row.providerId === "chatgpt") &&
      queueAccount(db, row.id),
  );
  if (!pinned) return null;
  if (
    rows.length !== 1 ||
    !allowsQueuedMessageProviderSwitch(rows) ||
    pinned.threadId !== thread.id
  )
    conflict("Сообщения для разных аккаунтов отправляются по отдельности.");
  const pin = queueAccount(db, pinned.id)!;
  const active = getThreadProviderAccountBinding(db, thread.id);
  if (pinned.providerId === "chatgpt") {
    if (pin.to !== null || pin.revision !== null)
      conflict("Неверная привязка ChatGPT.");
    if (thread.providerId === "chatgpt") {
      if (
        active ||
        thread.environmentId !== pin.environmentId ||
        getEnvironment(db, pin.environmentId)?.hostId !== pin.hostId
      )
        conflict("Окружение ChatGPT изменилось.");
      return null;
    }
  }
  const binding = targetBinding(db, thread, pin);
  return {
    pin,
    needsSwitch: !isDeepStrictEqual(binding, active),
    from: active?.bindingId ?? null,
  };
}
export function planAccountTransfer(
  db: DbQueryConnection,
  threadId: string,
  environment: { id: string; hostId: string },
  request: Pick<ProviderSwitchPreviewRequest, "providerId" | "codexAccount">,
  queueId?: string,
): Transfer | undefined {
  const a = request.codexAccount;
  if (!a) return;
  const thread = getThread(db, threadId);
  const leaveForChatGPT =
    request.providerId === "chatgpt" &&
    a.from !== null &&
    a.to === null &&
    a.revision === null;
  if (
    !thread ||
    (request.providerId !== "codex" && !leaveForChatGPT) ||
    a.from === a.to
  )
    conflict("Смена аккаунта доступна только в личном диалоге Codex.");
  const before = getThreadProviderAccountBinding(db, threadId);
  if (
    (before?.bindingId ?? null) !== a.from ||
    (before &&
      (before.hostId !== environment.hostId || before.providerId !== "codex"))
  )
    conflict("Аккаунт диалога изменился. Откройте меню заново.");
  const target = {
    hostId: environment.hostId,
    environmentId: environment.id,
    to: a.to,
    revision: a.revision,
  };
  if (queueId) {
    const row = getQueuedThreadMessage(db, queueId);
    if (
      row?.state !== "claimed" ||
      row.threadId !== threadId ||
      row.providerId !== request.providerId ||
      !allowsQueuedMessageProviderSwitch([row]) ||
      !isDeepStrictEqual(queueAccount(db, queueId), target)
    )
      throw createQueuedMessageClaimLostError();
  } else if (
    listQueuedThreadMessageCountsByThreadIds(db, {
      threadIds: [threadId],
    }).some((r) => r.queuedMessageCount > 0)
  )
    conflict("Сначала завершите или уберите сообщения из очереди.");
  return {
    before,
    after: targetBinding(db, thread, target),
    ...(queueId ? { queueId } : {}),
  };
}
export function checkTransfer(db: DbQueryConnection, row: Transition) {
  const p = row.execution.codexTransfer;
  if (!p) return;
  if (
    row.sourceProviderId !== "codex" ||
    !isDeepStrictEqual(
      p,
      planAccountTransfer(
        db,
        row.threadId,
        { id: row.environmentId, hostId: row.hostId },
        {
          providerId: row.targetProviderId,
          codexAccount: {
            from: p.before?.bindingId ?? null,
            to: p.after?.bindingId ?? null,
            revision: p.after?.revision ?? null,
          },
        },
        p.queueId,
      ),
    )
  )
    conflict("Профиль изменился во время переключения.");
}
export function commitTransfer(
  tx: DbTransaction,
  row: Transition,
  undo: boolean,
) {
  const plan = row.execution.codexTransfer;
  if (!plan) return;
  const previous = undo ? plan.after : plan.before,
    next = undo ? plan.before : plan.after;
  if (
    !isDeepStrictEqual(
      previous,
      getThreadProviderAccountBinding(tx, row.threadId),
    )
  )
    conflict("Привязка диалога изменилась.");
  if (!undo) checkTransfer(tx, row);
  if (previous)
    tx.delete(threadProviderAccountBindings)
      .where(eq(threadProviderAccountBindings.threadId, row.threadId))
      .run();
  if (next)
    tx.insert(threadProviderAccountBindings)
      .values({ threadId: row.threadId, snapshot: next, createdAt: Date.now() })
      .run();
}
