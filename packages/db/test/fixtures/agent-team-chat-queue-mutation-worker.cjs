const { parentPort, workerData } = require("node:worker_threads");
const { require: tsxRequire } = require("tsx/cjs/api");
const { createConnection } = tsxRequire(
  workerData.connectionModule,
  __filename,
);
const mutations = tsxRequire(workerData.mutationModule, __filename);
const db = createConnection(workerData.databasePath);
try {
  parentPort.postMessage({ ready: true });
  Atomics.wait(new Int32Array(workerData.barrier), 0, 0);
  let result;
  if (workerData.operation === "replace")
    result = db.transaction(
      (tx) =>
        mutations.replaceAgentTeamChatQueuedMessageInTransaction(
          tx,
          workerData.edit,
        ),
      { behavior: "immediate" },
    );
  else if (workerData.operation === "delete")
    result = db.transaction(
      (tx) =>
        mutations.deleteAgentTeamChatQueuedMessageInTransaction(
          tx,
          workerData.deletion,
        ),
      { behavior: "immediate" },
    );
  else {
    const { claimQueuedThreadMessageGroup } = tsxRequire(
      workerData.queueModule,
      __filename,
    );
    const { admitPreparedAgentTeamChatGroupInTransaction } = tsxRequire(
      workerData.launchModule,
      __filename,
    );
    const { noopNotifier } = tsxRequire(workerData.notifierModule, __filename);
    const claims = claimQueuedThreadMessageGroup(
      db,
      noopNotifier,
      workerData.edit.queuedMessageId,
      { kind: "explicit-send" },
    );
    result =
      claims === null
        ? { kind: "blocked" }
        : db.transaction(
            (tx) =>
              admitPreparedAgentTeamChatGroupInTransaction(tx, {
                originThreadId: workerData.edit.originThreadId,
                claimed: claims.map(({ id, claimToken }) => ({
                  id,
                  claimToken,
                })),
                policy: "explicit-send",
                daemonSessionId: "session",
                now: Date.now(),
              }),
            { behavior: "immediate" },
          );
  }
  parentPort.postMessage({ result: { kind: result.kind } });
} catch (error) {
  if (error && ["conflict", "stopped", "not_found"].includes(error.code))
    parentPort.postMessage({ result: { kind: "conflict" } });
  else throw error;
} finally {
  db.$client.close();
}
