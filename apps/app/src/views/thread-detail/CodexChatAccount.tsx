import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
import { useThread } from "@/hooks/queries/thread-queries";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import {
  cacheProviderSwitchOperationId,
  ingestProviderSwitchReceipt,
} from "@/hooks/cache-owners/provider-switch-cache-owner";
import type {
  ExecutionControlsProps,
  ExecutionPermissionConfig,
} from "@/components/promptbox/ExecutionControls";
import type { SendThreadMessageMutationRequest } from "@/hooks/mutations/mutation-request-types";
import type { useDraftSubmission } from "@/hooks/useDraftSubmission";
import type { useCreateThreadQueuedMessage } from "@/hooks/mutations/thread-runtime-mutations";
import type { SendMessageMutationLike } from "./threadDetailMutationTypes";
import { codexQueueTargetSchema } from "@bb/server-contract";
import {
  permissionModeSchema,
  serviceTierSchema,
  reasoningLevelSchema,
} from "@bb/domain";
import { z } from "zod";
import { storeOperationId } from "./ThreadProviderSwitch";

const stagedAccount = z.union([
  z.object({
    providerId: z.literal("chatgpt"),
    model: z.string().min(1),
    selectionId: z.string().uuid(),
  }),
  z.object({
    providerId: z.literal("codex").optional(),
    name: z.string(),
    selectionId: z.string().uuid(),
    submitted: z.boolean().optional(),
    pin: codexQueueTargetSchema,
    model: z.string().min(1),
    permissionMode: permissionModeSchema,
    serviceTier: serviceTierSchema,
    reasoningLevel: reasoningLevelSchema.nullable(),
  }),
]);
type Staged = z.infer<typeof stagedAccount>;
type Choice = { ref: string | null; revision: number | null; name: string };
const switching = new Set<string>();
const key = (id: string) => "bb.codex.next." + id;
function nextAccount(id: string) {
  try {
    const raw = window.sessionStorage.getItem(key(id));
    return raw ? stagedAccount.parse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
function stage(id: string, value: Staged | null) {
  if (value) window.sessionStorage.setItem(key(id), JSON.stringify(value));
  else window.sessionStorage.removeItem(key(id));
  window.dispatchEvent(new Event("bb-codex-account"));
}
export function stageChatGPT(id: string, model: string | null) {
  if (model)
    stage(id, {
      providerId: "chatgpt",
      model,
      selectionId: crypto.randomUUID(),
    });
  else if (nextAccount(id)?.providerId === "chatgpt") stage(id, null);
}
function subscribeNext(listener: () => void) {
  window.addEventListener("bb-codex-account", listener);
  return () => window.removeEventListener("bb-codex-account", listener);
}
export function useNextChatGPT(id: string) {
  return useSyncExternalStore(
    subscribeNext,
    () => {
      const target = nextAccount(id);
      return target?.providerId === "chatgpt" ? target.model : null;
    },
    () => null,
  );
}
export async function submitFollowUp(
  request: SendThreadMessageMutationRequest,
  identify: ReturnType<typeof useDraftSubmission>["identifyRequest"],
  send: SendMessageMutationLike,
  queue: ReturnType<typeof useCreateThreadQueuedMessage>["mutateAsync"],
) {
  const threadId = request.id;
  if (switching.has(threadId)) throw Error("Дождитесь подтверждения аккаунта.");
  const target = nextAccount(threadId);
  if (!target) return send.mutateAsync(await identify(request));
  if (target.providerId === "chatgpt") {
    if (
      request.pluginSubmission ||
      request.sendAt !== undefined ||
      request.input.some((item) => item.type !== "text")
    )
      throw Error(
        "Для перехода в ChatGPT отправьте текст без вложений и расписания.",
      );
    const payload = await identify({
      id: threadId,
      providerId: "chatgpt",
      providerSwitchPolicy: "recent-messages" as const,
      input: request.input,
      model: target.model,
      reasoningLevel: "medium" as const,
      serviceTier: "default",
      permissionMode: "accept-edits" as const,
    });
    const result = await queue(payload);
    if (nextAccount(threadId)?.selectionId === target.selectionId)
      stage(threadId, null);
    return result;
  }
  if (
    request.pluginSubmission ||
    request.sendAt !== undefined ||
    request.compactFirst ||
    request.modelSelection?.mode === "auto"
  )
    throw Error(
      "Для сообщения на другом аккаунте выберите обычную отправку с конкретной моделью.",
    );
  const payload = await identify({
    id: threadId,
    providerId: "codex",
    providerSwitchPolicy: "recent-messages" as const,
    input: request.input,
    model: request.model || target.model,
    reasoningLevel:
      request.reasoningLevel ?? target.reasoningLevel ?? undefined,
    permissionMode: request.permissionMode ?? target.permissionMode,
    serviceTier: request.serviceTier ?? target.serviceTier,
    codexQueue: target.pin,
  });
  const result = await queue(payload);
  if (nextAccount(threadId)?.selectionId === target.selectionId)
    stage(threadId, { ...target, submitted: true });
  return result;
}
async function choicesFor(threadId: string, ru: boolean, signal?: AbortSignal) {
  const t = await sdk.threads.get({ threadId, include: "environment", signal });
  if (
    t.id !== threadId ||
    t.providerId !== "codex" ||
    !("environment" in t) ||
    !t.environment?.hostId ||
    !t.environmentId ||
    t.codexBindingRef === undefined
  )
    throw Error("Не удалось определить аккаунт диалога");
  const scope = {
    providerId: "codex",
    expectedHostId: t.environment.hostId,
    environmentId: t.environmentId,
  };
  const data = await sdk.providers.experimental_accountRegistry.list({
    ...scope,
    signal,
  });
  if (data.hostId !== scope.expectedHostId || data.providerId !== "codex")
    throw Error("Окружение изменилось");
  const choices: Choice[] = [
    { ref: null, name: ru ? "Текущий CLI" : "Current CLI", revision: null },
    ...data.entries
      .filter(
        (e) =>
          e.profileKind === "registered" &&
          e.removedAt === null &&
          e.revokedAt === null &&
          !e.requiresSignIn,
      )
      .map((e) => ({
        ref: e.accountRef,
        revision: e.revision,
        name:
          e.displayName ??
          (ru ? "Профиль · " : "Profile · ") +
            (e.profileId ?? e.accountRef).replace(/^profile_/, "").slice(0, 8),
      })),
  ];
  const active = choices.find((e) => e.ref === t.codexBindingRef);
  return {
    hostId: t.environment.hostId,
    queued: t.queuedMessageCount,
    busy: !["idle", "error"].includes(t.status) || t.queuedMessageCount > 0,
    choices,
    active: active ?? {
      ref: t.codexBindingRef,
      name: ru ? "Недоступный профиль" : "Unavailable profile",
    },
    environmentId: t.environmentId,
  };
}
async function applyAccount(
  threadId: string,
  ru: boolean,
  info: Awaited<ReturnType<typeof choicesFor>>,
  choice: Choice,
  execution: ExecutionControlsProps,
  permission: ExecutionPermissionConfig,
  later: boolean,
  client: ReturnType<typeof useQueryClient>,
) {
  const fresh = await choicesFor(threadId, ru);
  if (
    fresh.hostId !== info.hostId ||
    fresh.environmentId !== info.environmentId ||
    fresh.active.ref !== info.active.ref ||
    !fresh.choices.some(
      (item) => item.ref === choice.ref && item.revision === choice.revision,
    )
  )
    throw Error("Список аккаунтов изменился. Выберите ещё раз.");
  const fields = {
    model: execution.model.active?.model || execution.model.selected,
    permissionMode: permission.value ?? "accept-edits",
    serviceTier: execution.serviceTier?.value ?? "default",
    reasoningLevel: execution.reasoning.value ?? null,
  };
  if (!fields.model) throw Error("Выберите модель Codex.");
  if (fresh.busy || later) {
    stage(threadId, {
      ...fields,
      name: choice.name,
      selectionId: crypto.randomUUID(),
      pin: {
        hostId: fresh.hostId,
        environmentId: fresh.environmentId,
        to: choice.ref,
        revision: choice.revision,
      },
    });
  } else if (choice.ref !== fresh.active.ref) {
    const api = sdk.threads.experimental_providerSwitch;
    const preview = await api.preview({
      threadId,
      providerId: "codex",
      ...fields,
      context: { mode: "recent-messages" },
      contextTokenBudget: 32768,
      contextWindowTokens: null,
      codexAccount: {
        from: fresh.active.ref,
        to: choice.ref,
        revision: choice.revision,
      },
    });
    if (
      preview.threadId !== threadId ||
      preview.environmentId !== fresh.environmentId ||
      preview.request.codexAccount?.to !== choice.ref
    )
      throw Error("Проверьте выбранный аккаунт.");
    const operationId = crypto.randomUUID();
    storeOperationId(threadId, operationId);
    cacheProviderSwitchOperationId(client, threadId, operationId);
    let res;
    try {
      res = await api.commit({ threadId, operationId, preview });
    } catch (e) {
      try {
        res = await api.get({ threadId, operationId });
      } catch {
        throw e;
      }
    }
    ingestProviderSwitchReceipt(client, threadId, operationId, res);
    if (res.phase !== "completed")
      throw Error(
        res.phase === "rolled_back"
          ? "Не удалось переключить аккаунт. Прежняя сессия сохранена."
          : "Переключение ещё не завершено.",
      );

    stage(threadId, null);
    return { ...fresh, active: choice };
  } else stage(threadId, null);
  return fresh;
}
export function CodexChatAccount({
  threadId,
  execution,
  permission,
}: {
  threadId: string;
  execution: ExecutionControlsProps;
  permission: ExecutionPermissionConfig;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const client = useQueryClient(),
    thread = useThread(threadId).data;
  const [info, setInfo] = useState<Awaited<
      ReturnType<typeof choicesFor>
    > | null>(null),
    [open, toggle] = useState(false),
    [choice, choose] = useState<Choice | null>(null),
    [error, report] = useState(""),
    [busy, wait] = useState(false),
    [version, reload] = useState(0),
    [staged, setStaged] = useState(() => nextAccount(threadId));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const refresh = () => {
      setStaged(nextAccount(threadId));
      reload((i) => i + 1);
    };
    function close(e: PointerEvent) {
      if (e.target instanceof Node && !ref.current?.contains(e.target)) {
        toggle(false);
        choose(null);
      }
    }
    document.addEventListener("pointerdown", close, true);
    window.addEventListener("bb-codex-account", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      window.removeEventListener("bb-codex-account", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [threadId]);
  useEffect(() => {
    const c = new AbortController(),
      pending = nextAccount(threadId);
    void choicesFor(threadId, ru, c.signal)
      .then((result) => {
        if (c.signal.aborted) return;
        setInfo(result);
        const pin = nextAccount(threadId);
        if (
          pin?.providerId !== "chatgpt" &&
          pending?.providerId !== "chatgpt" &&
          pin?.submitted &&
          pending?.submitted &&
          pending.selectionId === pin.selectionId &&
          result.queued === 0
        )
          stage(threadId, null);
      })
      .catch((e) => {
        if (!c.signal.aborted) report(e.message);
      });
    return () => c.abort();
  }, [threadId, thread?.status, thread?.queuedMessageCount, version, ru]);
  const selected =
    staged?.providerId === "chatgpt"
      ? undefined
      : staged
        ? staged.pin.to
        : info?.active.ref;
  const label =
    staged?.providerId === "chatgpt"
      ? ru
        ? "Далее · ChatGPT"
        : "Next · ChatGPT"
      : staged
        ? (ru ? "Далее · " : "Next · ") + staged.name
        : (info?.active.name ?? (ru ? "Аккаунт" : "Account"));
  const later = info?.busy || execution.providerSwitch?.disabled;
  async function apply() {
    if (!choice || !info || busy || switching.has(threadId)) return;
    wait(true);
    switching.add(threadId);
    report("");
    await applyAccount(
      threadId,
      ru,
      info,
      choice,
      execution,
      permission,
      !!later,
      client,
    )
      .then((updated) => {
        setInfo(updated);
        choose(null);
        toggle(false);
      })
      .catch((e: unknown) => {
        report(e instanceof Error ? e.message : "Не удалось сменить аккаунт");
        choose(null);
        reload((i) => i + 1);
      })
      .finally(() => {
        switching.delete(threadId);
        wait(false);
      });
  }
  return (
    <div
      ref={ref}
      className="grid min-w-0 gap-1"
      onKeyDown={(e) => {
        if (e.key === "Escape" && (open || choice)) {
          e.stopPropagation();
          toggle(false);
          choose(null);
        }
      }}
    >
      {!choice && (
        <button
          type="button"
          disabled={busy}
          aria-label={(ru ? "Аккаунт · " : "Account · ") + label}
          aria-expanded={open}
          aria-haspopup="listbox"
          onClick={() => {
            report("");
            toggle(!open);
            if (!open) reload((i) => i + 1);
          }}
        >
          <span className="truncate">{label}</span>
          <span aria-hidden>⌄</span>
        </button>
      )}
      {open && !choice && (
        <div
          role="listbox"
          aria-label={ru ? "Аккаунты Codex" : "Codex accounts"}
          className="grid max-h-36 gap-1 overflow-y-auto"
        >
          {info
            ? info.choices.map((o) => (
                <button
                  key={o.ref ?? "cli"}
                  type="button"
                  role="option"
                  aria-selected={selected === o.ref}
                  onClick={() => {
                    toggle(false);
                    if (selected !== o.ref) choose(o);
                  }}
                >
                  <span className="truncate">{o.name}</span>
                  {selected === o.ref ? "✓" : null}
                </button>
              ))
            : "…"}
        </div>
      )}
      {choice && (
        <>
          <span className="text-xs">
            {busy
              ? "…"
              : (later
                  ? ru
                    ? "Следующее сообщение · "
                    : "Next message · "
                  : ru
                    ? "Продолжить диалог · "
                    : "Continue chat · ") +
                choice.name +
                "?"}
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void apply()}
              style={{
                justifyContent: "center",
                background: "var(--ink)",
                color: "var(--canvas)",
              }}
            >
              {ru ? "Да" : "Yes"}
            </button>
            <button type="button" disabled={busy} onClick={() => choose(null)}>
              {ru ? "Нет" : "No"}
            </button>
          </div>
        </>
      )}
      {staged && open && !choice && (
        <button
          type="button"
          onClick={() => {
            stage(threadId, null);
            toggle(false);
          }}
        >
          {ru ? "Сбросить выбор" : "Clear selection"}
        </button>
      )}
      {error && (
        <div role="alert" className="text-xs text-destructive">
          {error}
        </div>
      )}
    </div>
  );
}
