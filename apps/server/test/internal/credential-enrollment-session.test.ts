import {
  getSessionById,
  setExperiments,
  openSession,
  upsertHost,
} from "@bb/db";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  buildHostDaemonWebSocketProtocols,
} from "@bb/host-daemon-contract";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError } from "../../src/errors.js";
import { requireAuthenticatedDaemonSession } from "../../src/internal/session-state.js";
import {
  createDaemonSocketEvents,
  validateDaemonWebSocket,
} from "../../src/ws/daemon-protocol.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const hostId = "identity-host";
const firstCredential = "test-only-bearer-first";
const nextCredential = "test-only-bearer-next";
const firstEnrollmentId = "immutable-issued-row-first";
const nextEnrollmentId = "immutable-issued-row-next";

function installVerifiedIdentityFixture(harness: TestAppHarness) {
  vi.spyOn(harness.deps.machineAuth, "verifyDaemonHostKey").mockImplementation(
    async (token) => {
      if (token === firstCredential)
        return { keyId: firstEnrollmentId, metadata: { hostId } };
      if (token === nextCredential)
        return { keyId: nextEnrollmentId, metadata: { hostId } };
      return null;
    },
  );
}
function openBody() {
  return {
    hostId,
    instanceId: "daemon-lifetime-one",
    hostName: "Identity host",
    hasMachineCredential: true,
    platform: "darwin",
    dataDir: "/tmp/m2b-identity-fixture",
    localApiPort: null,
    protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
    activeThreads: [],
    openThreadWork: [],
  };
}
async function open(
  harness: TestAppHarness,
  extra: Record<string, unknown> = {},
  credential = firstCredential,
) {
  return harness.app.request("/internal/session/open", {
    method: "POST",
    headers: {
      authorization: `Bearer ${credential}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ ...openBody(), ...extra }),
  });
}
function authContext(keyId: string) {
  return {
    set() {
      throw new Error("Unexpected auth context mutation");
    },
    get(key: string) {
      return key === "authenticatedDaemon" ? { hostId, keyId } : undefined;
    },
  };
}
function validate(
  harness: TestAppHarness,
  sessionId: string,
  credential: string,
  resumeFrom: string | null = null,
) {
  return validateDaemonWebSocket(harness.deps, {
    authorizationHeader: `Bearer ${credential}`,
    protocolHeader: buildHostDaemonWebSocketProtocols().join(","),
    sessionId,
    resumeFrom,
  });
}

describe("authenticated credential enrollment session identity", () => {
  it("returns and persists the actual verified keyId rather than a client identity or host-only value", async () => {
    await withTestHarness(async (harness) => {
      installVerifiedIdentityFixture(harness);
      const response = await open(harness);
      expect(response.status).toBe(201);
      const body: unknown = await response.json();
      expect(body).toMatchObject({ credentialEnrollmentId: firstEnrollmentId });
      const { sessionId } = z.object({ sessionId: z.string() }).parse(body);
      expect(getSessionById(harness.db, { sessionId })).toMatchObject({
        hostId,
        instanceId: "daemon-lifetime-one",
        credentialEnrollmentId: firstEnrollmentId,
      });
    });
  });
  it("denies authenticated access with another issued credential for the same host without mutating its session", async () => {
    await withTestHarness(async (harness) => {
      installVerifiedIdentityFixture(harness);
      const response = await open(harness);
      expect(response.status).toBe(201);
      const { sessionId } = z
        .object({ sessionId: z.string() })
        .parse(await response.json());
      const original = getSessionById(harness.db, { sessionId });
      expect(
        requireAuthenticatedDaemonSession({
          db: harness.db,
          sessionId,
          context: authContext(firstEnrollmentId),
        }).id,
      ).toBe(sessionId);
      expect(() =>
        requireAuthenticatedDaemonSession({
          db: harness.db,
          sessionId,
          context: authContext(nextEnrollmentId),
        }),
      ).toThrow(ApiError);
      expect(getSessionById(harness.db, { sessionId })).toEqual(original);
    });
  });
  it("preserves same-credential websocket reconnect but denies same-host different-credential open and resume", async () => {
    await withTestHarness(async (harness) => {
      installVerifiedIdentityFixture(harness);
      setExperiments(harness.db, { resumeDaemonSessions: true });
      const response = await open(harness);
      expect(response.status).toBe(201);
      const { sessionId } = z
        .object({ sessionId: z.string() })
        .parse(await response.json());
      const target = await validate(harness, sessionId, firstCredential);
      expect(target.kind).toBe("open");
      const events = createDaemonSocketEvents(harness.deps, target);
      const socket = {
        close: vi.fn<(code?: number, reason?: string) => void>(),
        send: vi.fn<(data: string) => void>(),
      };
      events.onOpen(socket);
      events.onClose(socket, "");
      expect(
        (await validate(harness, sessionId, firstCredential, "0")).kind,
      ).toBe("resume");
      const denied = await Promise.allSettled([
        validate(harness, sessionId, nextCredential),
        validate(harness, sessionId, nextCredential, "0"),
      ]);
      expect(denied.map((outcome) => outcome.status)).toEqual([
        "rejected",
        "rejected",
      ]);
      for (const outcome of denied)
        if (outcome.status === "rejected")
          expect(outcome.reason).toBeInstanceOf(ApiError);
      expect(getSessionById(harness.db, { sessionId })).toMatchObject({
        status: "active",
      });
    });
  });
  it("rejects an enrollment identity in the untrusted session-open request body", async () => {
    await withTestHarness(async (harness) => {
      installVerifiedIdentityFixture(harness);
      const response = await open(harness, {
        credentialEnrollmentId: nextEnrollmentId,
      });
      expect(response.status).toBe(400);
    });
  });
  it("keeps historical NULL rows and admitted ordinary channels, but forces fresh authenticated HTTP/WS handshake", async () => {
    await withTestHarness(async (harness) => {
      installVerifiedIdentityFixture(harness);
      upsertHost(harness.db, harness.hub, { id: hostId, name: "Legacy host" });
      const historical = openSession(harness.db, {
        hostId,
        instanceId: "legacy-daemon",
        credentialEnrollmentId: null,
        hostName: "Legacy host",
        dataDir: "/tmp/m2b-legacy-identity",
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        heartbeatIntervalMs: 5000,
        leaseTimeoutMs: 30000,
      });
      const socket = {
        close: vi.fn<(code?: number, reason?: string) => void>(),
        send: vi.fn<(data: string) => void>(),
      };
      const admitted = createDaemonSocketEvents(harness.deps, {
        kind: "open",
        hostId,
        sessionId: historical.id,
      });
      admitted.onOpen(socket);
      socket.send.mockClear();
      admitted.onMessage(
        socket,
        JSON.stringify({ seq: 1, ack: 0, message: { type: "heartbeat" } }),
      );
      const frames = socket.send.mock.calls.map(([frame]) =>
        z
          .object({
            message: z.object({ type: z.string() }).passthrough().optional(),
          })
          .passthrough()
          .parse(JSON.parse(frame)),
      );
      expect(
        frames.some((frame) => frame.message?.type === "heartbeat-ack"),
      ).toBe(true);
      expect(socket.close).not.toHaveBeenCalled();
      expect(
        getSessionById(harness.db, { sessionId: historical.id }),
      ).toMatchObject({ status: "active", credentialEnrollmentId: null });
      expect(() =>
        requireAuthenticatedDaemonSession({
          db: harness.db,
          sessionId: historical.id,
          context: authContext(firstEnrollmentId),
        }),
      ).toThrow(ApiError);
      await expect(
        validate(harness, historical.id, firstCredential),
      ).rejects.toMatchObject({ body: { code: "inactive_session" } });
      await expect(
        validate(harness, historical.id, firstCredential, "0"),
      ).rejects.toMatchObject({ body: { code: "inactive_session" } });
      expect(
        getSessionById(harness.db, { sessionId: historical.id }),
      ).toMatchObject({ status: "active", credentialEnrollmentId: null });
      const fresh = await open(harness);
      expect(fresh.status).toBe(201);
      const body = z
        .object({ sessionId: z.string(), credentialEnrollmentId: z.string() })
        .parse(await fresh.json());
      expect(body.credentialEnrollmentId).toBe(firstEnrollmentId);
      expect(body.sessionId).not.toBe(historical.id);
      expect(
        getSessionById(harness.db, { sessionId: historical.id }),
      ).toMatchObject({
        status: "closed",
        closeReason: "replaced",
        credentialEnrollmentId: null,
      });
      expect(
        requireAuthenticatedDaemonSession({
          db: harness.db,
          sessionId: body.sessionId,
          context: authContext(firstEnrollmentId),
        }).id,
      ).toBe(body.sessionId);
    });
  });
  it("pins a fresh session to a re-enrolled credential without adopting the old pinned session", async () => {
    await withTestHarness(async (harness) => {
      installVerifiedIdentityFixture(harness);
      const first = await open(harness);
      expect(first.status).toBe(201);
      const original = z
        .object({ sessionId: z.string() })
        .parse(await first.json());
      const next = await open(harness, {}, nextCredential);
      expect(next.status).toBe(201);
      const current = z
        .object({ sessionId: z.string(), credentialEnrollmentId: z.string() })
        .parse(await next.json());
      expect(current.credentialEnrollmentId).toBe(nextEnrollmentId);
      expect(current.sessionId).not.toBe(original.sessionId);
      expect(
        getSessionById(harness.db, { sessionId: original.sessionId }),
      ).toMatchObject({
        credentialEnrollmentId: firstEnrollmentId,
        status: "closed",
        closeReason: "replaced",
      });
      expect(
        requireAuthenticatedDaemonSession({
          db: harness.db,
          sessionId: current.sessionId,
          context: authContext(nextEnrollmentId),
        }).id,
      ).toBe(current.sessionId);
      expect(() =>
        requireAuthenticatedDaemonSession({
          db: harness.db,
          sessionId: current.sessionId,
          context: authContext(firstEnrollmentId),
        }),
      ).toThrow(ApiError);
      await expect(
        validate(harness, current.sessionId, firstCredential, "0"),
      ).rejects.toMatchObject({ body: { code: "invalid_request" } });
    });
  });
});
