import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

const identitySchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value === value.trim());
const generationSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const claimsSchema = z
  .strictObject({
    executionId: identitySchema,
    taskId: identitySchema,
    requestId: identitySchema,
    threadId: identitySchema,
    taskGeneration: generationSchema,
    requestGeneration: generationSchema,
  })
  .readonly();
const ttlSchema = z.number().int().min(1).max(300_000);
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export type AgentTeamCallerClaims = z.infer<typeof claimsSchema>;

export interface AgentTeamCallerCredential {
  readonly token: string;
  revoke(): void;
}

export type AgentTeamCallerResolution =
  | {
      ok: true;
      caller: {
        readonly kind: "team-execution";
        readonly claims: AgentTeamCallerClaims;
      };
    }
  | { ok: false };

export interface AgentTeamCallerRegistry {
  issue(claims: AgentTeamCallerClaims): AgentTeamCallerCredential;
  resolve(token: string | undefined): AgentTeamCallerResolution;
  revokeExecution(executionId: string): void;
}

export function createAgentTeamCallerRegistry(args: {
  validateCurrent(claims: AgentTeamCallerClaims): boolean;
  now?: () => number;
  ttlMs?: number;
}): AgentTeamCallerRegistry {
  const ttlMs = ttlSchema.parse(args.ttlMs ?? 60_000);
  const now = args.now ?? Date.now;
  const entries = new Map<
    string,
    {
      caller: {
        readonly kind: "team-execution";
        readonly claims: AgentTeamCallerClaims;
      };
      expiresAt: number;
    }
  >();
  const keysByExecution = new Map<string, string>();

  function forget(key: string): void {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    if (keysByExecution.get(entry.caller.claims.executionId) === key) {
      keysByExecution.delete(entry.caller.claims.executionId);
    }
  }

  function readNow(): number {
    const time = now();
    if (!Number.isSafeInteger(time) || time < 0) {
      throw new Error("Invalid team credential clock");
    }
    return time;
  }

  return {
    issue(input) {
      let claims: AgentTeamCallerClaims;
      try {
        claims = claimsSchema.parse(input);
        if (!args.validateCurrent(claims)) throw new Error();
      } catch {
        throw new Error("Team execution credential cannot be issued");
      }
      const time = readNow();
      for (const [key, entry] of entries) {
        if (time >= entry.expiresAt) forget(key);
      }
      const previous = keysByExecution.get(claims.executionId);
      if (previous !== undefined) forget(previous);
      const token = randomBytes(32).toString("base64url");
      const key = createHash("sha256").update(token).digest("hex");
      const caller = Object.freeze({ kind: "team-execution" as const, claims });
      entries.set(key, { caller, expiresAt: time + ttlMs });
      keysByExecution.set(claims.executionId, key);
      const credential: AgentTeamCallerCredential = {
        get token() {
          return token;
        },
        revoke: () => forget(key),
      };
      Object.defineProperty(credential, "token", { enumerable: false });
      return Object.freeze(credential);
    },
    resolve(token) {
      if (token === undefined || !TOKEN_PATTERN.test(token))
        return { ok: false };
      const key = createHash("sha256").update(token).digest("hex");
      const entry = entries.get(key);
      if (!entry) return { ok: false };
      try {
        if (
          readNow() >= entry.expiresAt ||
          !args.validateCurrent(entry.caller.claims)
        ) {
          forget(key);
          return { ok: false };
        }
      } catch {
        forget(key);
        return { ok: false };
      }
      return { ok: true, caller: entry.caller };
    },
    revokeExecution(executionId) {
      const key = keysByExecution.get(executionId);
      if (key !== undefined) forget(key);
    },
  };
}
