import { runtimeAuthKeeperOwnerRequestSchema } from "./runtime-auth-keeper.js";
import { RuntimeAuthKeeperSession } from "./runtime-auth-keeper-session.js";

let session: RuntimeAuthKeeperSession | null = null;
let initializing = false;
let ownerGone = false;
let pendingCount = 0;
let closing = false;
let gracefulCloseMs = 3_000;
function closeWithin(timeoutMs: number): void {
  if (closing) return;
  closing = true;
  ownerGone = true;
  setTimeout(() => process.exit(1), timeoutMs).unref();
  void (async () => {
    try {
      await session?.close();
    } finally {
      process.exit(1);
    }
  })();
}
function emergency(): void {
  closeWithin(3_000);
}
if (process.platform === "win32" || process.send === undefined || !process.connected)
  process.exit(1);
process.on("uncaughtException", emergency);
process.on("unhandledRejection", emergency);
process.on("SIGTERM", () => closeWithin(gracefulCloseMs));
process.on("SIGINT", () => closeWithin(gracefulCloseMs));
process.on("disconnect", () => {
  ownerGone = true;
  session?.ownerDisconnected();
});
function respond(id: number, ok: boolean, result: unknown, afterFlushed?: () => void): void {
  if (ownerGone || !process.connected) return;
  const message = { id, ok, result: ok ? result : null };
  if (Buffer.byteLength(JSON.stringify(message)) > 16_384) return emergency();
  try {
    process.send?.(message, (error) => {
      if (error !== null) {
        ownerGone = true;
        session?.ownerDisconnected();
      } else afterFlushed?.();
    });
  } catch {
    ownerGone = true;
    session?.ownerDisconnected();
  }
}
process.on("message", (input: unknown) => {
  if (ownerGone || closing || pendingCount >= 32) return;
  if (Buffer.byteLength(JSON.stringify(input)) > 16_384) return emergency();
  const parsed = runtimeAuthKeeperOwnerRequestSchema.safeParse(input);
  if (!parsed.success) return emergency();
  const request = parsed.data;
  pendingCount += 1;
  void (async () => {
    try {
      if (request.kind === "initialize") {
        if (initializing || session !== null) throw new Error("Unavailable");
        initializing = true;
        gracefulCloseMs = request.startup.timing.cleanupMs + 2_000;
        session = await RuntimeAuthKeeperSession.create(
          request.startup,
          () => !ownerGone && process.connected,
          (created) => {
            session = created;
            if (ownerGone) created.ownerDisconnected();
          },
          () => process.exit(0),
        );
        if (ownerGone) session.ownerDisconnected();
        let context: ReturnType<RuntimeAuthKeeperSession["context"]> | null = null;
        try {
          context = session.context();
        } catch {}
        respond(request.id, true, { lease: session.discovery(), context });
        return;
      }
      if (session === null) throw new Error("Unavailable");
      if (request.kind === "bind") {
        respond(request.id, true, await session.bind(request.binding));
        return;
      }
      if (request.kind === "operate") {
        respond(request.id, true, await session.operate(request.operation));
        return;
      }
      if (request.kind === "ack-retirement-cas") {
        respond(
          request.id,
          true,
          await session.acknowledgeRetirement(request.retirementCas),
          () => {
            void session?.releaseResources();
          },
        );
        return;
      }
      respond(request.id, true, await session.retireOwner());
    } catch {
      respond(request.id, false, null);
    } finally {
      pendingCount -= 1;
    }
  })();
});
const watchdog = setInterval(() => {
  if (session === null || closing) return;
  void session.assertDurable().catch(emergency);
}, 500);
watchdog.unref();
setTimeout(() => {
  if (!initializing) emergency();
}, 5_000).unref();
