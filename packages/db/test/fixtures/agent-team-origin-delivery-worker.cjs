const { parentPort, workerData } = require("node:worker_threads");
const { require: tsxRequire } = require("tsx/cjs/api");

try {
  const { createConnection } = tsxRequire(
    workerData.connectionModule,
    __filename,
  );
  const { deliverAgentTeamResultToOriginInTransaction } = tsxRequire(
    workerData.deliveryModule,
    __filename,
  );
  const db = createConnection(workerData.databasePath);
  try {
    const barrier = new Int32Array(workerData.barrier);
    parentPort.postMessage({ ready: true });
    Atomics.wait(barrier, 0, 0);
    const delivery = db.transaction(
      (tx) =>
        deliverAgentTeamResultToOriginInTransaction(tx, {
          resultId: workerData.resultId,
        }),
      { behavior: "immediate" },
    );
    parentPort.postMessage({ delivery });
  } finally {
    db.$client.close();
  }
} catch (error) {
  throw error;
}
