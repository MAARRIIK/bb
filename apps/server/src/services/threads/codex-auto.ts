import { cachedCodexUsage } from "../system/usage-limits.js";
import { getThreadProviderAccountBinding, readStoredModelMenu } from "@bb/db";
import {
  parseUiPreferenceValue,
  type AutoStrategy,
  type AvailableModel,
  type PromptInput,
} from "@bb/domain";
import { ApiError } from "../../errors.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import {
  getLatestSessionTurnStart,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
} from "@bb/db";
import { parseStoredTurnRequestEvent } from "./thread-events.js";
import { autoInput, continuesAuto, decideAuto } from "./codex-auto-policy.js";

function hiddenModels(deps: LoggedWorkSessionDeps) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = readStoredModelMenu(deps.db);
      const result = parseUiPreferenceValue(
        "experimental_modelMenu",
        raw === undefined ? [] : JSON.parse(raw),
      );
      if (result.success)
        return new Set(
          result.value
            .filter((e) => e.providerId === "codex" && !e.visible)
            .map((e) => e.modelId),
        );
    } catch {
      continue;
    }
  }
  throw new ApiError(
    503,
    "model_catalog_unavailable",
    "Auto · Не удалось прочитать список моделей. Повторите попытку.",
  );
}
export function checkAutoAccount(
  deps: LoggedWorkSessionDeps,
  hostId: string | null,
  bound: boolean,
) {
  if (!hostId || bound) return;
  const usage = cachedCodexUsage(deps, hostId);
  if (
    usage?.status === "unauthenticated" ||
    usage?.status === "expired" ||
    usage?.status === "not_installed"
  )
    throw new ApiError(
      409,
      "account_binding_unavailable",
      "Auto · Проверьте подключение Codex в разделе «Модели и аккаунты».",
    );
  if (
    usage?.status === "ok" &&
    usage.windows.some(
      (w) =>
        w.usedPercent >= 100 &&
        (!w.resetsAt || Date.parse(w.resetsAt) > Date.now()),
    )
  )
    throw new ApiError(
      409,
      "invalid_request",
      "Auto · Лимит Codex исчерпан. Запрос не отправлен.",
    );
}
export function checkAutoQueue(
  deps: LoggedWorkSessionDeps,
  threadId: string,
  hostId: string | null,
  provider: string,
  model: string,
  level: string,
  tier: string,
  models: readonly AvailableModel[],
) {
  checkAutoAccount(
    deps,
    hostId,
    !!getThreadProviderAccountBinding(deps.db, threadId),
  );
  if (
    provider !== "codex" ||
    tier !== "default" ||
    hiddenModels(deps).has(model) ||
    !models.some(
      (m) =>
        m.model === model &&
        m.reasoningDiscovery === "known" &&
        (!m.routeProviderId || m.routeProviderId === "codex") &&
        m.supportedReasoningEfforts.some((e) => e.reasoningEffort === level),
    )
  )
    throw new ApiError(
      409,
      "model_catalog_unavailable",
      "Auto · Сохранённая модель или глубина недоступна. Проверьте «Модели и аккаунты».",
    );
}
export function acceptedAuto(
  deps: Pick<LoggedWorkSessionDeps, "db">,
  threadId: string,
  activeTurn?: string,
) {
  const row = getLatestSessionTurnStart(deps.db, threadId);
  if (!row) return;
  const request = parseStoredTurnRequestEvent(row);
  if (
    !request.autoDecision ||
    (request.target.kind !== "new-turn" &&
      request.target.kind !== "thread-start")
  )
    return;
  const accepted = listStoredTurnInputAcceptedRowsByClientRequestIds(deps.db, {
    threadId,
    afterSequence: row.sequence,
    clientRequestIds: [request.requestId],
  });
  if (
    accepted.some(
      (event) => activeTurn === undefined || event.turnId === activeTurn,
    )
  )
    return request.autoDecision;
}
export function autoExecution(
  deps: LoggedWorkSessionDeps,
  strategy: AutoStrategy,
  input: PromptInput[],
  models: readonly AvailableModel[],
  threadId?: string,
  delegatedTitle?: string,
) {
  const { text, image } = autoInput(input);
  const previous =
    threadId && !image && continuesAuto(text)
      ? acceptedAuto(deps, threadId)
      : undefined;
  const choice = decideAuto(
    strategy,
    text,
    models,
    hiddenModels(deps),
    previous,
    image,
    delegatedTitle,
  );
  if (!choice)
    throw new ApiError(
      409,
      "model_catalog_unavailable",
      "Auto · Нет подходящей модели Codex. Проверьте раздел «Модели и аккаунты».",
    );
  return {
    taskClass: choice.taskClass,
    model: choice.model,
    reasoningLevel: choice.reasoningLevel,
    serviceTier: choice.serviceTier,
  };
}
export function requireAutoRequest(
  provider: string | undefined,
  request: { model?: string; serviceTier?: string; reasoningLevel?: string },
) {
  if (
    provider !== "codex" ||
    request.model !== undefined ||
    request.reasoningLevel !== undefined ||
    request.serviceTier !== undefined
  )
    throw new ApiError(
      400,
      "invalid_request",
      "Auto requires Codex without manual model, reasoning or speed overrides.",
    );
}
