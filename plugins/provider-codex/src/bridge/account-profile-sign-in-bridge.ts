import { internal_DO_NOT_USE_safeCodexBrowserUrl as safeCodexBrowserUrl } from "@get-bb/plugin-sdk/provider-bridge";
import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  experimental_providerAccountProfileIdSchema as profileIdSchema,
  internal_DO_NOT_USE_providerProfileSignInAdmissionSchema as admissionSchema,
  internal_DO_NOT_USE_providerProfileSignInViewSchema as viewSchema,
} from "@get-bb/plugin-sdk/provider-bridge";
import { CodexAccountProfileRegistry } from "./account-profiles.js";
import {
  CodexProfileSignInManager,
  createCodexProfileSignInNativeFactory,
} from "./account-profile-sign-in.js";
import type { CodexAuthProcessMetadata } from "./app-server-connection.js";

const methods = [
  "provider/account/profiles/sign-in/context",
  "provider/account/profiles/sign-in/start",
  "provider/account/profiles/sign-in/status",
  "provider/account/profiles/sign-in/cancel",
] as const;
export type CodexProfileSignInMethod = (typeof methods)[number];
export function isCodexProfileSignInMethod(
  value: unknown,
): value is CodexProfileSignInMethod {
  return (
    typeof value === "string" && methods.some((method) => method === value)
  );
}
const profileContext = z.strictObject({
  operation: z.literal("logout").optional(),
  providerId: z.literal("codex"),
  profileId: profileIdSchema,
});
const hostScope = z.strictObject({
  hostId: z.string().min(1).max(256),
  hostSessionId: z.string().min(1).max(256),
});
export interface CodexProfileSignInBridgeStartup {
  dataDir: string;
  tempDir: string;
  host: Readonly<{ hostId: string; hostSessionId: string }> | undefined;
  env: Readonly<NodeJS.ProcessEnv>;
}
export class CodexProfileSignInBridgeError extends Error {
  constructor() {
    super("Codex profile sign-in unavailable");
    this.name = "CodexProfileSignInBridgeError";
  }
}
interface TrustedSignInBridge {
  isAuthWorker(): boolean;
  startup(): CodexProfileSignInBridgeStartup | null;
  resolveLaunch(env: Readonly<NodeJS.ProcessEnv>): {
    command: string;
    args: string[];
  };
  recordMetadata(event: CodexAuthProcessMetadata): void | Promise<void>;
}
export class CodexProfileSignInBridge {
  private manager: Promise<CodexProfileSignInManager> | null = null;
  private closed = false;
  private readonly trusted: TrustedSignInBridge;
  constructor(trusted: TrustedSignInBridge) {
    this.trusted = Object.freeze({ ...trusted });
  }
  private getManager(): Promise<CodexProfileSignInManager> {
    if (this.closed || !this.trusted.isAuthWorker())
      throw new CodexProfileSignInBridgeError();
    if (this.manager !== null) return this.manager;
    const startup = this.trusted.startup();
    const host = hostScope.safeParse(startup?.host);
    if (
      startup === null ||
      !host.success ||
      !isAbsolute(startup.dataDir) ||
      !isAbsolute(startup.tempDir)
    )
      throw new CodexProfileSignInBridgeError();
    const dataDir = startup.dataDir;
    const tempDir = startup.tempDir;
    const env = Object.freeze({ ...startup.env });
    const scope = Object.freeze({ ...host.data });
    this.manager = (async () => {
      const registry = await CodexAccountProfileRegistry.open(dataDir);
      if (this.closed) throw new CodexProfileSignInBridgeError();
      const launch = this.trusted.resolveLaunch(env);
      const factory = createCodexProfileSignInNativeFactory({
        command: launch.command,
        args: launch.args,
        maintenanceCwd: tempDir,
        env,
        recordMetadata: this.trusted.recordMetadata,
      });
      return new CodexProfileSignInManager({
        registry,
        factory,
        ...scope,
        now: () => Date.now(),
        verifyVerificationUrl: (url) => safeCodexBrowserUrl(url.href),
      });
    })();
    return this.manager;
  }
  async request(
    method: CodexProfileSignInMethod,
    params: unknown,
  ): Promise<unknown> {
    try {
      if (this.closed || !this.trusted.isAuthWorker())
        throw new CodexProfileSignInBridgeError();
      if (method === "provider/account/profiles/sign-in/context") {
        const parsed = profileContext.safeParse(params);
        if (!parsed.success) throw new CodexProfileSignInBridgeError();
        const manager = await this.getManager();
        if (this.closed) throw new CodexProfileSignInBridgeError();
        return await manager.context(
          parsed.data.profileId,
          parsed.data.operation,
        );
      }
      const parsed = admissionSchema.safeParse(params);
      if (!parsed.success) throw new CodexProfileSignInBridgeError();
      const manager = await this.getManager();
      if (this.closed) throw new CodexProfileSignInBridgeError();
      if (method === "provider/account/profiles/sign-in/start")
        return viewSchema.parse(await manager.start(parsed.data));
      if (method === "provider/account/profiles/sign-in/status")
        return viewSchema.parse(await manager.status(parsed.data));
      if (method === "provider/account/profiles/sign-in/cancel")
        return viewSchema.parse(await manager.cancel(parsed.data));
      throw new CodexProfileSignInBridgeError();
    } catch {
      throw new CodexProfileSignInBridgeError();
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    if (this.manager !== null) {
      try {
        await (await this.manager).close();
      } catch {}
    }
  }
}
