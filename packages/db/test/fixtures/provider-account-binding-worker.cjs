const { parentPort, workerData } = require("node:worker_threads");
const { require: tsxRequire } = require("tsx/cjs/api");
const { createConnection } = tsxRequire(
  workerData.connectionModule,
  __filename,
);
const { captureProviderAccountBindingInTransaction } = tsxRequire(
  workerData.bindingModule,
  __filename,
);
const db = createConnection(workerData.databasePath);
try {
  const barrier = new Int32Array(workerData.barrier);
  parentPort.postMessage({ ready: true });
  Atomics.wait(barrier, 0, 0);
  const result = db.transaction(
    (tx) =>
      captureProviderAccountBindingInTransaction(tx, {
        hostId: "host-1",
        providerId: "codex",
        identity: workerData.identity,
      }),
    { behavior: "immediate" },
  );
  parentPort.postMessage({ result });
} finally {
  db.$client.close();
}
