import { isDeepStrictEqual } from "node:util";
import {
  internal_DO_NOT_USE_quotaNativeRequestSchema as inputSchema,
  internal_DO_NOT_USE_quotaNativeAnswerSchema as answerSchema,
} from "@get-bb/plugin-sdk/provider-bridge";
import {
  createCodexBankedLimitResetsAdapter,
  type CodexBankedResetScope,
} from "./banked-limit-resets.js";
import type { CodexAppServerConnection } from "./app-server-connection.js";
export interface LiveQuotaSession {
  scope: CodexBankedResetScope;
  connection: Pick<CodexAppServerConnection, "request">;
  assertCurrent(): Promise<void>;
}
export function createLiveQuotaResetHandler(
  resolve: (threadId: string) => LiveQuotaSession | null,
) {
  return async (raw: unknown) => {
    const request = inputSchema.parse(raw),
      live = resolve(request.threadId);
    if (!live)
      return answerSchema.parse({
        supported: false,
        reason: "session_unavailable",
      });
    try {
      const billing = {
        binding: live.scope.binding,
        accountRef: live.scope.accountRef,
      };
      const expected =
        request.action === "read"
          ? request.binding
          : request.proof.billing.binding;
      if (
        !isDeepStrictEqual(expected, live.scope.binding) ||
        ("proof" in request &&
          !isDeepStrictEqual(request.proof.billing, billing))
      )
        return answerSchema.parse({
          supported: false,
          reason: "binding_changed",
        });
      if (live.scope.native.cliVersion !== "0.174.0")
        return answerSchema.parse({
          supported: false,
          reason: "unsupported_contract",
        });
      const adapter = createCodexBankedLimitResetsAdapter({
        connection: live.connection,
        scope: live.scope,
        assertCurrent: async () => {
          await live.assertCurrent();
          return live.scope;
        },
        readOperation: async (key) =>
          request.action === "read" ||
          request.proof.intent.idempotencyKey !== key
            ? null
            : request.proof,
        now: Date.now,
      });
      const result =
        request.action === "read"
          ? null
          : await adapter[request.action](request.proof.intent);
      const observation =
        result?.observation ??
        (request.action === "read"
          ? await adapter.read({ includeDetails: true })
          : null);
      if (!observation)
        return answerSchema.parse({
          supported: false,
          reason: "request_failed",
        });
      return answerSchema.parse({
        supported: true,
        billing,
        lease: {
          ...live.scope.transport,
          protocolVersion: "0.174.0",
          verifiedIdentity: live.scope.binding.identity,
          verifiedAt: observation.observedAt,
        },
        observation,
        result,
      });
    } catch {
      return answerSchema.parse({ supported: false, reason: "request_failed" });
    }
  };
}
