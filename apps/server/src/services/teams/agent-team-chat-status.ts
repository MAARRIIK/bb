import {
  afterCommit,
  getAgentTeamChatLaunchByRequest,
  getAgentTeamExecutionByThread,
  getAgentTeamTask,
  projectAgentTeamChatLaunchStatusInTransaction,
  type DbNotifier,
  type DbTransaction,
} from "@bb/db";

export function projectAgentTeamChatLaunchStatus(
  tx: DbTransaction,
  notifier: DbNotifier | null,
  launchId: string,
): void {
  const projection = projectAgentTeamChatLaunchStatusInTransaction(tx, {
    launchId,
    now: Date.now(),
  });
  if (
    notifier === null ||
    projection === null ||
    !projection.changed ||
    projection.lastSequence === null
  )
    return;
  const sequence = projection.lastSequence;
  afterCommit(tx, () =>
    notifier.notifyThread(projection.originThreadId, ["events-appended"], {
      eventTypes: projection.eventTypes,
      timelineSequence: sequence,
    }),
  );
}

export function projectAgentTeamChatRequestStatus(
  tx: DbTransaction,
  notifier: DbNotifier | null,
  requestId: string,
): void {
  const launch = getAgentTeamChatLaunchByRequest(tx, requestId);
  if (launch !== null)
    projectAgentTeamChatLaunchStatus(tx, notifier, launch.id);
}

export function projectAgentTeamChatThreadStatus(
  tx: DbTransaction,
  notifier: DbNotifier | null,
  threadId: string,
): void {
  const execution = getAgentTeamExecutionByThread(tx, threadId);
  const task =
    execution === null ? null : getAgentTeamTask(tx, execution.taskId);
  if (task !== null)
    projectAgentTeamChatRequestStatus(tx, notifier, task.requestId);
}
