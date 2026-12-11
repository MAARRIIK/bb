import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, isNull, desc, sql } from "drizzle-orm";
import {
  getThread,
  getThreadProviderAccountBinding,
  assertProviderAccountBindingCurrent,
  getEnvironment,
  getHost,
  getSessionById,
  getQuotaAutoPolicy,
  getQuotaAutoPolicyByOwner,
  saveQuotaAutoPolicy,
  listEnabledQuotaAutoPolicies,
  getQuotaResetDispatch,
  listReconcilableQuotaResetDispatches,
  getQuotaResetClientRequest,
  bindQuotaResetDispatch,
  readQuotaResetOperation,
  listQuotaResetOperations,
  threads,
  threadProviderAccountBindings,
} from "@bb/db";
import {
  quotaNativeAnswerSchema,
  type QuotaResetTarget,
  type QuotaNativeRequest,
  type QuotaResetProof,
} from "@bb/domain";
import { isCompatibleHostDaemonProtocolVersion } from "@bb/host-daemon-contract";
import type { AppDeps } from "../../types.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import { createQuotaResetService } from "./quota-reset.js";
import { ApiError } from "../../errors.js";
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function createQuotaControls(
  deps: AppDeps,
  invoke?: (hostId: string, request: QuotaNativeRequest) => Promise<unknown>,
) {
  let timer: ReturnType<typeof setTimeout> | null = null,
    disposed = false,
    sweeping = false;
  const conflict = (message: string) =>
    new ApiError(409, "quota_reset_unavailable", message);
  function savePolicy(
    value: Parameters<typeof saveQuotaAutoPolicy>[1],
    revision: number,
  ) {
    try {
      return saveQuotaAutoPolicy(deps.db, value, revision);
    } catch {
      throw conflict("Настройка изменилась: перечитайте её перед сохранением");
    }
  }
  function context(target: QuotaResetTarget) {
    if (disposed) throw conflict("Сервис сброса остановлен");
    if (deps.providerRegistry.disabledProviderIds().has("codex"))
      throw conflict("Codex выключен");
    const thread = getThread(deps.db, target.threadId),
      binding = getThreadProviderAccountBinding(deps.db, target.threadId);
    if (
      !thread ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.status === "stopping" ||
      thread.providerId !== "codex" ||
      !binding ||
      binding.bindingId !== target.accountRef
    )
      throw conflict("Выбранный сеанс или аккаунт изменился");
    try {
      assertProviderAccountBindingCurrent(deps.db, binding);
    } catch {
      throw conflict("Привязка аккаунта изменена");
    }
    const env =
      thread.environmentId === null
        ? null
        : getEnvironment(deps.db, thread.environmentId);
    if (
      !env ||
      env.hostId !== binding.hostId ||
      env.status !== "ready" ||
      env.teardownStatus !== null
    )
      throw conflict("Окружение аккаунта недоступно");
    const host = getHost(deps.db, binding.hostId),
      sessionId = deps.hub.getDaemonSessionIdForHost(binding.hostId),
      session =
        sessionId === null ? null : getSessionById(deps.db, { sessionId });
    if (
      !host ||
      host.destroyedAt !== null ||
      !session ||
      session.status !== "active" ||
      session.closedAt !== null ||
      session.leaseExpiresAt <= Date.now() ||
      !isCompatibleHostDaemonProtocolVersion(session.protocolVersion)
    )
      throw conflict("Нужен подключённый совместимый host");
    return {
      thread,
      binding,
      owner: "openai:chatgpt:" + binding.identity.account.id,
      bindingHash: hash(binding),
    };
  }
  async function native(target: QuotaResetTarget, request: QuotaNativeRequest) {
    const ctx = context(target);
    const raw = invoke
      ? await invoke(ctx.binding.hostId, request)
      : await (async () => {
          return callHostOnlineRpc(deps, {
            hostId: ctx.binding.hostId,
            timeoutMs: 20000,
            command: {
              type: "provider.quota_reset",
              providerId: "codex",
              request,
            },
          });
        })();
    const answer = quotaNativeAnswerSchema.parse(raw);
    if (!isDeepStrictEqual(context(target).binding, ctx.binding))
      throw conflict("Привязка аккаунта изменилась во время запроса");
    if (
      answer.supported &&
      (!isDeepStrictEqual(answer.billing, {
        binding: ctx.binding,
        accountRef: ctx.owner,
      }) ||
        answer.observation.accountRef !== ctx.owner)
    )
      throw conflict("Ответ другого аккаунта отклонён");
    return answer;
  }
  async function resolve(
    target: QuotaResetTarget,
    clientRequestId: string | null,
    authorize: () => void,
  ) {
    const ctx = context(target),
      answer = await native(target, {
        action: "read",
        threadId: target.threadId,
        binding: ctx.binding,
      });
    if (!answer.supported)
      throw conflict(
        {
          session_unavailable: "Открытый native-сеанс недоступен",
          unsupported_contract:
            "Версия Codex не поддерживает проверенный протокол сброса",
          binding_changed:
            "Привязка аккаунта изменилась: выберите сеанс заново",
          request_failed: "Не удалось прочитать проверенное состояние аккаунта",
        }[answer.reason],
      );
    const service = createQuotaResetService({
      db: deps.db,
      billing: answer.billing,
      lease: answer.lease,
      now: Date.now,
      dispatch: { target, clientRequestId },
      authorize: () => {
        if (!isDeepStrictEqual(context(target).binding, ctx.binding))
          throw conflict("Привязка аккаунта изменилась до запуска");
        authorize();
      },
      adapter: (readOperation) => {
        let first = true;
        const execute = async (
          action: "consume" | "reconcile",
          intent: QuotaResetProof["intent"],
        ) => {
          const proof = await readOperation(intent.idempotencyKey);
          if (!proof) throw conflict("Операция reset не найдена");
          bindQuotaResetDispatch(
            deps.db,
            intent.idempotencyKey,
            target,
            clientRequestId,
          );
          const result = await native(target, {
            action,
            threadId: target.threadId,
            proof,
          });
          if (!result.supported || !result.result)
            throw conflict("Исход reset требует сверки");
          return result.result;
        };
        return {
          read: async () => {
            if (first) {
              first = false;
              return answer.observation;
            }
            const next = await native(target, {
              action: "read",
              threadId: target.threadId,
              binding: ctx.binding,
            });
            if (!next.supported) throw conflict(next.reason);
            return next.observation;
          },
          consume: (intent) => execute("consume", intent),
          reconcile: (intent) => execute("reconcile", intent),
        };
      },
    });
    return { ctx, service };
  }
  function policy(target: QuotaResetTarget) {
    const ctx = context(target),
      stored = getQuotaAutoPolicy(deps.db, target.accountRef);
    return stored &&
      stored.bindingHash === ctx.bindingHash &&
      isDeepStrictEqual(stored.target, target)
      ? stored
      : null;
  }
  const api = {
    targets() {
      return {
        targets: deps.db
          .select({
            threadId: threads.id,
            accountRef: sql<string>`json_extract(${threadProviderAccountBindings.snapshot},'$.bindingId')`,
            title: sql<string>`coalesce(${threads.title}, 'Codex')`,
            accountLabel: sql<string>`json_extract(${threadProviderAccountBindings.snapshot},'$.identity.account.id')`,
          })
          .from(threadProviderAccountBindings)
          .innerJoin(
            threads,
            eq(threads.id, threadProviderAccountBindings.threadId),
          )
          .where(
            and(
              eq(threads.providerId, "codex"),
              isNull(threads.deletedAt),
              isNull(threads.archivedAt),
            ),
          )
          .orderBy(desc(threads.updatedAt))
          .limit(100)
          .all(),
      };
    },
    async state(target: QuotaResetTarget) {
      const rawPolicy = getQuotaAutoPolicy(deps.db, target.accountRef),
        stored =
          rawPolicy && isDeepStrictEqual(rawPolicy.target, target)
            ? rawPolicy
            : null;
      try {
        const ctx = context(target),
          ownerPolicy = getQuotaAutoPolicyByOwner(deps.db, ctx.owner);
        const effectivePolicy =
          (stored
            ? {
                ...stored,
                enabled:
                  stored.enabled && stored.bindingHash === ctx.bindingHash,
              }
            : null) ??
          (ownerPolicy
            ? {
                ...ownerPolicy,
                target,
                bindingHash: ctx.bindingHash,
                enabled: false,
              }
            : null);
        const resolved = await resolve(target, null, () => {}),
          observed = await resolved.service.observe();
        const value = observed.observation,
          now = Date.now();
        const credit = value.credits?.some(
          (c) =>
            c.coverage === "codexRateLimits" &&
            c.status === "available" &&
            c.grantedAt !== null &&
            c.grantedAt <= Math.floor(now / 1000) &&
            c.expiry.kind !== "unknown" &&
            (c.expiry.kind === "none" ||
              c.expiry.unixSeconds > Math.floor(now / 1000)),
        );
        const operation =
          listQuotaResetOperations(deps.db, ctx.owner, 1)[0] ?? null;
        const reason =
          operation && operation.state !== "confirmed"
            ? "Есть незавершённый reset: сначала сверьте его исход"
            : observed.exhausted !== true
              ? "Нет подтверждённого исчерпанного окна"
              : value.availableCount === null
                ? "Количество credits неизвестно"
                : value.availableCount === 0
                  ? "Нет доступных credits"
                  : !credit
                    ? "Нет подходящего credit с известным сроком"
                    : null;
        return {
          target,
          supported: true,
          reason,
          availableCount: value.availableCount,
          observation: value,
          canReset: reason === null,
          policy: effectivePolicy,
          operation,
        };
      } catch (error) {
        return {
          target,
          supported: false,
          reason:
            error instanceof ApiError
              ? error.message
              : "Состояние reset недоступно",
          availableCount: null,
          observation: null,
          canReset: false,
          policy: stored,
          operation: stored
            ? (listQuotaResetOperations(deps.db, stored.owner, 1)[0] ?? null)
            : null,
        };
      }
    },
    async manual(
      target: QuotaResetTarget,
      clientRequestId: string,
      signal: AbortSignal,
    ) {
      const prior = getQuotaResetClientRequest(deps.db, clientRequestId);
      if (prior) {
        if (!isDeepStrictEqual(prior.target, target))
          throw conflict("Ключ запроса принадлежит другому аккаунту");
        return readQuotaResetOperation(deps.db, prior.key);
      }
      const resolved = await resolve(target, clientRequestId, () => {
        if (signal.aborted) throw conflict("Запрос отменён до reset");
      });
      let operation;
      try {
        operation = await resolved.service.request("manual");
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw conflict(
          "Сброс не допущен: нужны свежая исчерпанная квота и доступный credit с известным сроком",
        );
      }
      if (operation) {
        const dispatch = getQuotaResetDispatch(
          deps.db,
          operation.proof.intent.idempotencyKey,
        );
        if (dispatch && !isDeepStrictEqual(dispatch.target, target))
          throw conflict(
            "Этот reset закреплён за исходным диалогом и аккаунтом",
          );
        bindQuotaResetDispatch(
          deps.db,
          operation.proof.intent.idempotencyKey,
          target,
          clientRequestId,
        );
      }
      schedule();
      return operation;
    },
    async reconcile(target: QuotaResetTarget, key: string) {
      const dispatch = getQuotaResetDispatch(deps.db, key);
      if (!dispatch || !isDeepStrictEqual(dispatch.target, target))
        throw conflict("Ключ операции принадлежит другому сеансу");
      const resolved = await resolve(target, null, () => {});
      return resolved.service.reconcile(key);
    },
    async setPolicy(
      target: QuotaResetTarget,
      enabled: boolean,
      expectedRevision: number,
    ) {
      if (!enabled) {
        const old = getQuotaAutoPolicy(deps.db, target.accountRef);
        if (!old || !isDeepStrictEqual(old.target, target))
          throw conflict("Настройка аккаунта не найдена");
        const value = savePolicy(
          { ...old, enabled: false, revision: expectedRevision + 1 },
          expectedRevision,
        );
        schedule();
        return value;
      }
      const resolved = await resolve(target, null, () => {}),
        old = getQuotaAutoPolicy(deps.db, target.accountRef);
      if (old && old.owner !== resolved.ctx.owner)
        throw conflict("Аккаунт изменился");
      const value = savePolicy(
        {
          owner: resolved.ctx.owner,
          target,
          bindingHash: resolved.ctx.bindingHash,
          enabled: true,
          revision: expectedRevision + 1,
        },
        expectedRevision,
      );
      if (old && old.owner !== value.owner) throw conflict("Аккаунт изменился");
      schedule();
      return value;
    },
    async sweep() {
      if (sweeping || disposed) return;
      sweeping = true;
      try {
        for (const { dispatch } of listReconcilableQuotaResetDispatches(
          deps.db,
          Date.now(),
        )) {
          try {
            await api.reconcile(dispatch.target, dispatch.key);
          } catch {}
        }
        for (const current of listEnabledQuotaAutoPolicies(deps.db)) {
          try {
            const resolved = await resolve(current.target, null, () => {
              const actual = policy(current.target);
              if (!actual?.enabled || actual.revision !== current.revision)
                throw conflict("Автосброс выключен или аккаунт изменился");
            });
            const observed = await resolved.service.observe();
            if (observed.exhausted === true)
              await resolved.service.request("auto");
          } catch {}
        }
      } finally {
        sweeping = false;
        schedule();
      }
    },
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
  function schedule() {
    if (
      disposed ||
      timer ||
      (listEnabledQuotaAutoPolicies(deps.db).length === 0 &&
        listReconcilableQuotaResetDispatches(deps.db, Date.now()).length === 0)
    )
      return;
    timer = setTimeout(() => {
      timer = null;
      void api.sweep();
    }, 10000);
    timer.unref?.();
  }
  schedule();
  return api;
}
