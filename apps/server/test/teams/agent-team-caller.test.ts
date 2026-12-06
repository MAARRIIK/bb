import { describe, expect, it } from "vitest";
import { createAgentTeamCallerRegistry } from "../../src/services/teams/agent-team-caller.js";

function claims(executionId = "execution-1") {
  return {
    executionId,
    taskId: "task-1",
    requestId: "request-1",
    threadId: "thread-1",
    taskGeneration: 2,
    requestGeneration: 3,
  };
}

describe("team execution caller registry", () => {
  it("rejects absent, malformed and unknown credentials without a privileged fallback", () => {
    const registry = createAgentTeamCallerRegistry({
      validateCurrent: () => true,
    });
    for (const token of [
      undefined,
      "",
      "bad",
      "x".repeat(43),
      "x".repeat(10000),
    ]) {
      expect(registry.resolve(token)).toEqual({ ok: false });
    }
  });

  it("returns only verified immutable execution claims and never reflects the credential", () => {
    const original = claims();
    let validations = 0;
    const registry = createAgentTeamCallerRegistry({
      validateCurrent: (current) => {
        validations += 1;
        return current.taskGeneration === 2;
      },
    });
    const credential = registry.issue(original);
    expect(credential.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    original.taskGeneration = 99;
    original.threadId = "another-thread";
    const resolution = registry.resolve(credential.token);
    expect(resolution).toEqual({
      ok: true,
      caller: { kind: "team-execution", claims: claims() },
    });
    expect(JSON.stringify(resolution)).not.toContain(credential.token);
    expect(JSON.stringify(registry)).not.toContain(credential.token);
    expect(JSON.stringify(credential)).not.toContain(credential.token);
    expect(validations).toBe(2);
    if (resolution.ok) {
      expect(Object.isFrozen(resolution.caller)).toBe(true);
      expect(Object.isFrozen(resolution.caller.claims)).toBe(true);
      expect(Reflect.set(resolution.caller.claims, "taskGeneration", 5)).toBe(
        false,
      );
    }
    expect(registry.resolve(credential.token)).toEqual(resolution);
    expect(validations).toBe(3);
  });

  it("expires exactly at the TTL boundary and never restores an expired credential", () => {
    let time = 100;
    const registry = createAgentTeamCallerRegistry({
      now: () => time,
      ttlMs: 1000,
      validateCurrent: () => true,
    });
    const credential = registry.issue(claims());
    time = 1099;
    expect(registry.resolve(credential.token).ok).toBe(true);
    time = 1100;
    expect(registry.resolve(credential.token)).toEqual({ ok: false });
    time = 100;
    expect(registry.resolve(credential.token)).toEqual({ ok: false });
  });

  it("rejects changed database fences on every resolution and permanently revokes stale credentials", () => {
    let taskGeneration = 2;
    let requestGeneration = 3;
    const registry = createAgentTeamCallerRegistry({
      validateCurrent: (current) =>
        current.taskGeneration === taskGeneration &&
        current.requestGeneration === requestGeneration,
    });
    const credential = registry.issue(claims());
    expect(registry.resolve(credential.token).ok).toBe(true);
    taskGeneration += 1;
    expect(registry.resolve(credential.token)).toEqual({ ok: false });
    taskGeneration = 2;
    expect(registry.resolve(credential.token)).toEqual({ ok: false });
    const next = registry.issue(claims());
    requestGeneration += 1;
    expect(registry.resolve(next.token)).toEqual({ ok: false });
  });

  it("fails closed when the injected fence validator cannot determine current state", () => {
    let unavailable = false;
    const registry = createAgentTeamCallerRegistry({
      validateCurrent: () => {
        if (unavailable) throw new Error("database unavailable");
        return true;
      },
    });
    const credential = registry.issue(claims());
    unavailable = true;
    expect(registry.resolve(credential.token)).toEqual({ ok: false });
    unavailable = false;
    expect(registry.resolve(credential.token)).toEqual({ ok: false });
  });

  it("rotates one execution credential without revoking a different execution", () => {
    const registry = createAgentTeamCallerRegistry({
      validateCurrent: () => true,
    });
    const previous = registry.issue(claims());
    const other = registry.issue(claims("execution-2"));
    const current = registry.issue(claims());
    expect(current.token).not.toBe(previous.token);
    expect(registry.resolve(previous.token)).toEqual({ ok: false });
    previous.revoke();
    expect(registry.resolve(current.token).ok).toBe(true);
    expect(registry.resolve(other.token).ok).toBe(true);
    registry.revokeExecution("execution-1");
    expect(registry.resolve(current.token)).toEqual({ ok: false });
    expect(registry.resolve(other.token).ok).toBe(true);
  });

  it("revokes explicitly and does not restore credentials after registry restart", () => {
    const registry = createAgentTeamCallerRegistry({
      validateCurrent: () => true,
    });
    const credential = registry.issue(claims());
    credential.revoke();
    credential.revoke();
    expect(registry.resolve(credential.token)).toEqual({ ok: false });
    const live = registry.issue(claims());
    const restarted = createAgentTeamCallerRegistry({
      validateCurrent: () => true,
    });
    expect(restarted.resolve(live.token)).toEqual({ ok: false });
  });

  it("refuses stale issuance with a generic error without claim details", () => {
    const registry = createAgentTeamCallerRegistry({
      validateCurrent: () => false,
    });
    expect(() => registry.issue(claims("private-execution"))).toThrow(
      "Team execution credential cannot be issued",
    );
    try {
      registry.issue(claims("private-execution"));
    } catch (error) {
      expect(String(error)).not.toContain("private-execution");
    }
    const throwing = createAgentTeamCallerRegistry({
      validateCurrent: () => {
        throw new Error("private database details");
      },
    });
    expect(() => throwing.issue(claims())).toThrow(
      "Team execution credential cannot be issued",
    );
  });

  it.each([0, -1, 300001, Number.POSITIVE_INFINITY, 1.5])(
    "rejects invalid credential TTL %s",
    (ttlMs) => {
      expect(() =>
        createAgentTeamCallerRegistry({ ttlMs, validateCurrent: () => true }),
      ).toThrow();
    },
  );

  it("rejects invalid claims and never embeds input credentials in validation errors", () => {
    const registry = createAgentTeamCallerRegistry({
      validateCurrent: () => true,
    });
    expect(() => registry.issue({ ...claims(), taskGeneration: -1 })).toThrow();
    expect(() =>
      registry.issue({ ...claims(), executionId: " spaced " }),
    ).toThrow();
  });
});
