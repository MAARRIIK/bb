import {
  internalProviderAuthKeeperBindingAckSchema,
  internalProviderAuthKeeperRetirementEvidenceSchema,
  internalProviderAuthKeeperServerRetirementCasSchema,
  type InternalProviderAuthKeeperServerRetirementCas,
} from "@bb/domain/internal-provider-auth-keeper";
// oxlint-disable-next-line no-restricted-imports, bb/no-raw-child-process -- Durable keeper owns IPC and retirement; host launch helpers reintroduce shell PATH/proxy into its exact admitted environment.
import { spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";
import {
  providerProfileSignInContextResultSchema,
  providerProfileSignInViewSchema,
} from "@bb/provider-bridge-protocol";
import {
  runtimeAuthKeeperStartupSchema,
  type RuntimeAuthKeeperStartup,
} from "./runtime-auth-keeper-session.js";
import {
  runtimeAuthKeeperDiscoverySchema,
  runtimeAuthKeeperRunBindingSchema,
  type RuntimeAuthKeeperRunBinding,
} from "./runtime-auth-keeper-protocol.js";

export const runtimeAuthKeeperOwnerRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("initialize"),
    id: z.number().int().positive(),
    startup: runtimeAuthKeeperStartupSchema,
  }),
  z.strictObject({
    kind: z.literal("bind"),
    id: z.number().int().positive(),
    binding: runtimeAuthKeeperRunBindingSchema,
  }),
  z.strictObject({
    kind: z.literal("operate"),
    id: z.number().int().positive(),
    operation: z.enum(["start", "status", "cancel"]),
  }),
  z.strictObject({ kind: z.literal("retire"), id: z.number().int().positive() }),
  z.strictObject({
    kind: z.literal("ack-retirement-cas"),
    id: z.number().int().positive(),
    retirementCas: internalProviderAuthKeeperServerRetirementCasSchema,
  }),
]);
const ownerResponse = z.discriminatedUnion("ok", [
  z.strictObject({
    id: z.number().int().positive(),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.strictObject({
    id: z.number().int().positive(),
    ok: z.literal(false),
    result: z.null(),
  }),
]);
const discoverySchema = runtimeAuthKeeperDiscoverySchema;
export const runtimeAuthKeeperPreparedSchema = z.strictObject({
  lease: discoverySchema,
  context: providerProfileSignInContextResultSchema.nullable(),
});
const retirementSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("confirmed"),
    evidence: internalProviderAuthKeeperRetirementEvidenceSchema,
  }),
  z.strictObject({ kind: z.literal("uncertain") }),
]);
const operationSchema = z.strictObject({
  view: providerProfileSignInViewSchema,
  retirementEvidence: internalProviderAuthKeeperRetirementEvidenceSchema.nullable(),
});
export class RuntimeAuthKeeperOwnerError extends Error {
  constructor() {
    super("Auth keeper owner channel is unavailable");
    this.name = "RuntimeAuthKeeperOwnerError";
  }
}
export class RuntimeAuthKeeperOwnerConnection {
  #child: ChildProcess;
  #pending = new Map<
    number,
    {
      resolve(value: unknown): void;
      reject(): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  #nextId = 1;
  #closed = false;
  private constructor(child: ChildProcess) {
    this.#child = child;
    child.on("message", (input: unknown) => {
      try {
        if (Buffer.byteLength(JSON.stringify(input)) > 16_384)
          throw new RuntimeAuthKeeperOwnerError();
        const response = ownerResponse.parse(input);
        const pending = this.#pending.get(response.id);
        if (pending === undefined) return;
        this.#pending.delete(response.id);
        clearTimeout(pending.timer);
        if (response.ok) pending.resolve(response.result);
        else pending.reject();
      } catch {
        this.disconnect();
      }
    });
    child.on("error", () => this.disconnect());
    child.on("exit", () => this.disconnect());
    child.on("disconnect", () => this.disconnect());
  }
  static launch(options: {
    keeperEntryArgs: readonly string[];
    startup: RuntimeAuthKeeperStartup;
  }): {
    connection: RuntimeAuthKeeperOwnerConnection;
    child: ChildProcess;
    prepared: Promise<z.infer<typeof runtimeAuthKeeperPreparedSchema>>;
  } {
    const startup = runtimeAuthKeeperStartupSchema.parse(options.startup);
    if (
      Buffer.byteLength(JSON.stringify(startup)) > 16_384 ||
      options.keeperEntryArgs.length === 0 ||
      process.platform === "win32"
    )
      throw new RuntimeAuthKeeperOwnerError();
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(startup.env))
      if (key.toUpperCase() !== "NODE_OPTIONS" && !key.startsWith("NODE_CHANNEL_"))
        env[key] = value;
    env.NODE_OPTIONS = "";
    const child = spawn(process.execPath, [...options.keeperEntryArgs], {
      cwd: startup.workspacePath,
      env,
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    child.unref();
    const connection = new RuntimeAuthKeeperOwnerConnection(child);
    const prepared = connection
      .request(
        { kind: "initialize", startup },
        runtimeAuthKeeperPreparedSchema,
        startup.timing.contextMs + 10_000,
      )
      .catch((error: unknown) => {
        connection.disconnect();
        throw error;
      });
    return { connection, child, prepared };
  }
  private request<T>(request: object, schema: z.ZodType<T>, timeoutMs = 35_000): Promise<T> {
    if (
      this.#closed ||
      !this.#child.connected ||
      this.#pending.size >= 32 ||
      !Number.isSafeInteger(this.#nextId)
    )
      return Promise.reject(new RuntimeAuthKeeperOwnerError());
    const id = this.#nextId++;
    const payload = { ...request, id };
    if (Buffer.byteLength(JSON.stringify(payload)) > 16_384)
      return Promise.reject(new RuntimeAuthKeeperOwnerError());
    return new Promise<unknown>((resolve, reject) => {
      const fail = () => {
        const entry = this.#pending.get(id);
        if (entry !== undefined) clearTimeout(entry.timer);
        this.#pending.delete(id);
        reject(new RuntimeAuthKeeperOwnerError());
      };
      const timer = setTimeout(fail, timeoutMs);
      this.#pending.set(id, { resolve, reject: fail, timer });
      try {
        this.#child.send(payload, (error) => {
          if (error !== null) fail();
        });
      } catch {
        fail();
      }
    }).then((result) => {
      try {
        return schema.parse(result);
      } catch {
        throw new RuntimeAuthKeeperOwnerError();
      }
    });
  }
  bind(binding: RuntimeAuthKeeperRunBinding) {
    return this.request(
      { kind: "bind", binding },
      z.strictObject({
        bound: z.literal(true),
        bindingAck: internalProviderAuthKeeperBindingAckSchema,
      }),
    );
  }
  operate(operation: "start" | "status" | "cancel"): Promise<z.infer<typeof operationSchema>> {
    return this.request({ kind: "operate", operation }, operationSchema);
  }
  retire(): Promise<z.infer<typeof retirementSchema>> {
    return this.request({ kind: "retire" }, retirementSchema);
  }
  acknowledgeRetirement(
    retirementCas: InternalProviderAuthKeeperServerRetirementCas,
  ): Promise<{ acknowledged: true }> {
    return this.request(
      { kind: "ack-retirement-cas", retirementCas },
      z.strictObject({ acknowledged: z.literal(true) }),
    );
  }
  disconnect(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject();
    }
    this.#pending.clear();
    if (this.#child.connected) {
      try {
        this.#child.disconnect();
      } catch {}
    }
  }
}
