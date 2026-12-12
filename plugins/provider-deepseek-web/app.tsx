import { sites, type SiteId } from "./src/sites.js";
import { useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_useInterfaceLanguage,
  useRpc,
  type ExperimentalThreadActionTabProps,
  type PluginPendingInteractionProps,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { rpcContract } from "./src/contracts.js";
import { actionsSchema } from "./src/vocabulary.js";

type Status = StandardSchemaV1InferOutput<
  (typeof rpcContract)["status"]["output"]
>;
type Desktops = StandardSchemaV1InferOutput<
  (typeof rpcContract)["desktops"]["output"]
>;
const approvalSchema = z.object({ actions: actionsSchema }).strict();
const copy = {
  en: {
    title: "DeepSeek Web (experimental)",
    intro:
      "Uses chat.deepseek.com without an API key. Sign in manually in the dedicated browser tab. The website's selected model is used; account access and subscription quotas are not verified by BB.",
    desktop: "AI IDE window",
    host_changed:
      "The workspace moved. Forget the old connection, then choose a local window and profile. The previous window stays open.",
    forget: "Forget previous connection",
    choose: "Choose an AI IDE window",
    connect: "Open browser and connect",
    reconnect: "Reconnect browser",
    refresh: "Refresh status",
    provider_changed:
      "The website changed. Release the previous connection, then choose a window and profile. Chat history stays on the original site.",
    profile_changed:
      "The profile changed. Release the old connection, then choose a profile again.",
    disconnect: "Release browser connection",
    disconnected:
      "Sign in using Models and accounts, then refresh status and choose the profile and IDE window.",
    legacy_manual_reconnect:
      "This shared-session binding was preserved. Disconnect explicitly, finish manual sign-in in a private profile, then connect again.",
    unsupported_binding:
      "The saved connection identity is unsupported and was preserved. No browser action or saved response was reused.",
    connected:
      "A dedicated browser tab is connected to this thread. This does not confirm authentication.",
    verification:
      "If login or verification requires browser control, take control manually and complete it yourself. Then reconnect the browser to the same conversation. CAPTCHA or a changed page stops the turn; send a new request when ready. Requests are not automatically resubmitted.",
    ready:
      "The page appears ready. This does not verify authentication, the active model, or quota.",
    login_required: "Sign in on the website.",
    verification_required: "Complete the website verification yourself.",
    layout_changed: "The website layout is not recognized.",
    generating: "The website is generating a response.",
    service_unavailable:
      "The website reports a limit or unavailable service. Inspect it manually; no automatic retry.",
    model_unavailable:
      "The website's selected model is unavailable. No model or account was changed.",
    working: "Working…",
    approval: "Approve workspace actions",
    warning:
      "Review the complete file contents before approving. Commands run with your local account permissions, without an additional sandbox.",
    fileContents: "File contents",
    approve: "Approve actions",
    deny: "Deny",
    invalid: "This action request is invalid. It cannot be approved.",
    cancel: "Cancel",
  },
  ru: {
    title: "DeepSeek Web (экспериментальный)",
    intro:
      "Использует chat.deepseek.com без API-ключа. Войди вручную в отдельной вкладке браузера. Работает выбранная на сайте модель; BB не проверяет доступ аккаунта и квоты подписки.",
    desktop: "Окно AI IDE",
    choose: "Выберите окно AI IDE",
    connect: "Открыть браузер и подключить",
    reconnect: "Подключить снова",
    refresh: "Обновить статус",
    provider_changed:
      "Вы сменили сайт. Освободите прежнее подключение и выберите окно и профиль. История останется на прежнем сайте.",
    profile_changed:
      "Профиль изменился. Освободите прежнее подключение и выберите профиль заново.",
    disconnect: "Освободить подключение браузера",
    host_changed:
      "Рабочая машина изменилась. Отвяжите прежнее окно и выберите профиль на этой машине. Старое окно останется открытым.",
    forget: "Отвязать прежнее окно",
    disconnected:
      "Войдите на сайт через «Модели и аккаунты». Затем обновите статус, выберите профиль и окно AI IDE.",
    legacy_manual_reconnect:
      "Прежнее подключение с общей сессией сохранено. Явно отключите его, завершите ручной вход в приватном профиле и подключитесь заново.",
    unsupported_binding:
      "Сохранённое подключение имеет неподдерживаемый формат. Оно сохранено; действия браузера и старые ответы не использованы.",
    connected:
      "Отдельная вкладка браузера подключена к этому диалогу. Это ещё не подтверждает авторизацию.",
    verification:
      "Если для входа или проверки нужно управление браузером, возьми его вручную и пройди проверку сам. Затем нажми «Подключить снова»: продолжится тот же разговор. CAPTCHA или изменившаяся страница останавливают ход; отправь новый запрос, когда всё готово. Автоматической повторной отправки нет.",
    ready:
      "Страница выглядит готовой. Это не проверка авторизации, активной модели или квоты.",
    login_required: "Войди в аккаунт на сайте.",
    verification_required: "Пройди проверку на сайте самостоятельно.",
    layout_changed: "Страница сайта не распознана.",
    generating: "Сайт формирует ответ.",
    service_unavailable:
      "Сайт сообщил о лимите или недоступности. Проверьте его вручную; автоматического повтора нет.",
    model_unavailable:
      "Выбранная на сайте модель недоступна. Модель и аккаунт не менялись.",
    working: "Выполняется…",
    approval: "Подтвердить действия в рабочей папке",
    warning:
      "Перед подтверждением проверь полное содержимое файлов. Команды выполняются с правами твоего локального пользователя, без дополнительной песочницы.",
    fileContents: "Содержимое файла",
    approve: "Подтвердить действия",
    deny: "Отклонить",
    invalid: "Некорректный запрос действий. Подтверждение недоступно.",
    cancel: "Отмена",
  },
};

function DeepSeekSetup(props: ExperimentalThreadActionTabProps) {
  return <DeepSeekSetupForm key={props.threadId} {...props} />;
}

function ConnectBeforeSend(props: PluginPendingInteractionProps) {
  return (
    <DeepSeekSetupForm
      key={props.interaction.id}
      threadId={props.interaction.threadId}
      request={props}
    />
  );
}

function DeepSeekSetupForm({
  threadId,
  request,
}: {
  threadId: string;
  request?: PluginPendingInteractionProps;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const language = experimental_useInterfaceLanguage();
  const [siteId, setSiteId] = useState<SiteId | null>(null);
  const site = siteId && sites[siteId];
  const t = {
    ...copy[language],
    title: site ? copy[language].title.replace("DeepSeek", site.name) : "WEB",
    intro: site
      ? copy[language].intro.replace(
          "chat.deepseek.com",
          new URL(site.origin).hostname,
        )
      : "",
  };
  const [desktops, setDesktops] = useState<Desktops>([]);
  const [selectionKey, setSelectionKey] = useState("");
  const [profiles, setProfiles] = useState<
    Array<{ id: string; label: string; ready: boolean }>
  >([]);
  const [profileId, setProfileId] = useState("");
  const [status, setStatus] = useState<Status>({
    binding: null,
    inspection: null,
    recovery: null,
  });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    let active = true;
    void Promise.allSettled([
      rpc.call("desktops", { threadId }),
      rpc.call("status", { threadId }),
      rpc.call("profiles", { threadId }),
      rpc.call("website", { threadId }),
    ])
      .then(([nextDesktops, nextStatus, nextProfiles, website]) => {
        if (!active) return;
        if (website.status === "fulfilled") setSiteId(website.value);
        if (nextProfiles.status === "fulfilled")
          setProfiles(nextProfiles.value);
        else
          setError(
            nextProfiles.reason instanceof Error
              ? nextProfiles.reason.message
              : String(nextProfiles.reason),
          );
        if (nextDesktops.status === "fulfilled")
          setDesktops(nextDesktops.value);
        else
          setError(
            nextDesktops.reason instanceof Error
              ? nextDesktops.reason.message
              : String(nextDesktops.reason),
          );
        if (nextStatus.status === "fulfilled") {
          setStatus(nextStatus.value);
          if (nextStatus.value.binding)
            setProfileId(nextStatus.value.binding.profile.profileId);
          const binding = nextStatus.value.binding;
          const original =
            binding === null
              ? (nextStatus.value.recovery?.target ?? null)
              : {
                  hostId: binding.hostId,
                  instanceId: binding.instanceId,
                  generation: binding.generation,
                };
          setSelectionKey(original === null ? "" : JSON.stringify(original));
        } else
          setError(
            nextStatus.reason instanceof Error
              ? nextStatus.reason.message
              : String(nextStatus.reason),
          );
      })
      .catch((nextError: unknown) => {
        if (active)
          setError(
            nextError instanceof Error ? nextError.message : String(nextError),
          );
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [rpc, threadId]);
  const originalTarget =
    status.binding === null
      ? (status.recovery?.target ?? null)
      : {
          hostId: status.binding.hostId,
          instanceId: status.binding.instanceId,
          generation: status.binding.generation,
        };
  const selectedTarget =
    status.binding !== null || status.recovery !== null
      ? originalTarget
      : (desktops.find(
          (desktop) => JSON.stringify(desktop.target) === selectionKey,
        )?.target ?? null);
  const missingWindow =
    !!status.binding &&
    !desktops.some(
      ({ target }) =>
        target.hostId === status.binding?.hostId &&
        target.instanceId === status.binding.instanceId &&
        target.generation === status.binding.generation,
    );
  const run = async (
    action: "connect" | "refresh" | "disconnect" | "cancel",
  ) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    const signal = lifetime.current.signal;
    const current = () => !signal.aborted;
    try {
      if (action === "cancel") {
        await request?.cancel();
        return;
      }
      if (action === "connect") {
        if (selectedTarget === null) return;
        const binding = await rpc.call("connect", {
          threadId,
          target: selectedTarget,
          profileId,
        });
        if (!current()) return;
        setStatus({ binding, inspection: null, recovery: null });
        if (request) {
          await request.submit({ routeBindingId: binding.routeBindingId });
          return;
        }
      } else if (action === "disconnect") {
        const expectedRouteBindingId =
          status.recovery?.routeBindingId ?? status.binding?.routeBindingId;
        await rpc.call("disconnect", {
          threadId,
          ...(expectedRouteBindingId ? { expectedRouteBindingId } : {}),
          ...(status.recovery?.reason === "host_changed"
            ? { forgetMovedHost: true as const }
            : {}),
        });
        if (!current()) return;
        setProfileId("");
        setStatus({ binding: null, inspection: null, recovery: null });
        setSelectionKey("");
        return;
      }
      const [nextStatus, nextDesktops, nextProfiles] = await Promise.all([
        rpc.call("status", { threadId }),
        rpc.call("desktops", { threadId }),
        rpc.call("profiles", { threadId }),
      ]);
      if (!current()) return;
      setStatus(nextStatus);
      setDesktops(nextDesktops);
      setProfiles(nextProfiles);
      if (nextStatus.binding) {
        const { hostId, instanceId, generation, profile } = nextStatus.binding;
        setProfileId(profile.profileId);
        setSelectionKey(JSON.stringify({ hostId, instanceId, generation }));
      } else {
        if (
          nextStatus.recovery ||
          !nextProfiles.some((p) => p.id === profileId && p.ready)
        )
          setProfileId("");
        if (
          nextStatus.recovery ||
          !nextDesktops.some((d) => JSON.stringify(d.target) === selectionKey)
        )
          setSelectionKey("");
      }
    } catch (nextError) {
      if (!current()) return;
      setError(
        nextError instanceof Error ? nextError.message : String(nextError),
      );
    } finally {
      pending.current = false;
      if (current()) setBusy(false);
    }
  };
  return (
    <section aria-label={t.title} className="flex flex-col gap-3 p-4">
      <h3 className="text-sm font-medium">{t.title}</h3>
      <p className="text-sm text-muted-foreground">
        {request && status.binding
          ? language === "ru"
            ? "Сообщение ещё не отправлено. Восстановите подключение к прежней вкладке или освободите его для выбора нового окна."
            : "Your message is waiting. Reconnect the original tab or release it to choose another window."
          : request
            ? language === "ru"
              ? "Сообщение ещё не отправлено. Выберите окно и профиль для этого диалога."
              : "Your message is waiting. Choose a window and profile for this chat."
            : t.intro}
      </p>
      {site && siteId && status.binding === null && (
        <a
          className="text-sm underline"
          href={`/workspace/models?provider=${siteId}&connect=web&webProvider=${siteId}`}
        >
          {language === "ru" ? "Вход в аккаунт " : "Sign in to "}
          {site.name} Web
        </a>
      )}
      {siteId && siteId !== "deepseek-web" && (
        <p className="text-sm text-muted-foreground">
          {language === "ru"
            ? "Только текст. Действия с файлами и запуск команд недоступны."
            : "Text only. Files and commands are unavailable."}
        </p>
      )}
      <label className="flex flex-col gap-1 text-sm">
        {t.desktop}
        {missingWindow && !busy && (
          <span role="status">
            {language === "ru"
              ? "Прежнее окно недоступно. Обновите статус или освободите подключение и выберите новое окно. История сайта не переносится."
              : "Original window unavailable. Refresh status or release the connection and choose another window. Website history won't transfer."}
          </span>
        )}
        <select
          className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          value={selectionKey}
          disabled={busy || status.binding !== null || status.recovery !== null}
          onChange={(event) => setSelectionKey(event.target.value)}
        >
          <option value="">{t.choose}</option>
          {desktops.map((desktop) => (
            <option
              key={JSON.stringify(desktop.target)}
              value={JSON.stringify(desktop.target)}
            >
              {desktop.label}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          {language === "ru" ? "Приватный WEB-профиль" : "Private WEB profile"}
          <select
            className="w-full rounded border bg-background p-2"
            value={profileId}
            disabled={
              busy || status.binding !== null || status.recovery !== null
            }
            onChange={(event) => setProfileId(event.target.value)}
          >
            <option value="">
              {language === "ru"
                ? "Выберите приватный WEB-профиль"
                : "Choose a private WEB profile"}
            </option>
            {profiles.map((profile) => (
              <option
                key={profile.id}
                value={profile.id}
                disabled={!profile.ready}
              >
                {profile.label}
              </option>
            ))}
          </select>
        </label>
        <Button
          type="button"
          disabled={
            busy ||
            selectedTarget === null ||
            missingWindow ||
            !profiles.some(
              (profile) => profile.id === profileId && profile.ready,
            ) ||
            status.recovery !== null
          }
          onClick={() => void run("connect")}
        >
          {busy
            ? t.working
            : request
              ? status.binding
                ? language === "ru"
                  ? "Переподключить и отправить"
                  : "Reconnect and send"
                : language === "ru"
                  ? "Подключить и отправить"
                  : "Connect and send"
              : status.binding === null && status.recovery === null
                ? t.connect
                : t.reconnect}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => void run("refresh")}
        >
          {t.refresh}
        </Button>
        {request ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void run("cancel")}
          >
            {t.cancel}
          </Button>
        ) : null}
        {(!request ||
          status.binding ||
          status.recovery?.target ||
          status.recovery?.reason === "host_changed") && (
          <Button
            type="button"
            variant="outline"
            disabled={
              busy ||
              (status.binding === null &&
                status.recovery?.target == null &&
                status.recovery?.reason !== "host_changed")
            }
            onClick={() => void run("disconnect")}
          >
            {status.recovery?.reason === "host_changed"
              ? t.forget
              : t.disconnect}
          </Button>
        )}
      </div>
      {!(
        request &&
        (status.binding || status.recovery || profiles.some((p) => p.ready))
      ) && (
        <p role="status" className="text-sm">
          {status.binding === null ? t.disconnected : t.connected}
        </p>
      )}
      {status.recovery ? (
        <p role="alert" className="text-sm">
          {t[status.recovery.reason]}
        </p>
      ) : null}
      {status.inspection ? (
        <div className="space-y-1 text-sm">
          <p>{t[status.inspection.status]}</p>
          <p>{status.inspection.hint}</p>
        </div>
      ) : null}
      <p className="text-sm text-muted-foreground">{t.verification}</p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function ApproveActions(props: PluginPendingInteractionProps) {
  return <ApproveActionsForm key={props.interaction.id} {...props} />;
}

function ApproveActionsForm({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const t = copy[experimental_useInterfaceLanguage()];
  const parsed = approvalSchema.safeParse(interaction.payload);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const answer = async (approved: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (parsed.success) await submit({ approved });
      else await cancel();
    } catch (nextError) {
      setError(
        nextError instanceof Error ? nextError.message : String(nextError),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <section aria-label={t.approval} className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">{t.approval}</h3>
      {parsed.success ? (
        <>
          <p className="text-sm text-muted-foreground">{t.warning}</p>
          <div className="max-h-80 space-y-3 overflow-y-auto">
            {parsed.data.actions.map((action) => (
              <div
                key={action.id}
                className="rounded-md border border-border p-2"
              >
                <pre className="whitespace-pre-wrap break-all text-xs">
                  {JSON.stringify(
                    action.kind === "write"
                      ? { id: action.id, kind: action.kind, path: action.path }
                      : action,
                    null,
                    2,
                  )}
                </pre>
                {action.kind === "write" ? (
                  <details open={action.content.length <= 4_000}>
                    <summary className="cursor-pointer text-sm">
                      {t.fileContents}
                    </summary>
                    <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap break-all text-xs">
                      {action.content}
                    </pre>
                  </details>
                ) : null}
              </div>
            ))}
          </div>
        </>
      ) : (
        <p role="alert" className="text-sm">
          {t.invalid}
        </p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => void answer(false)}
        >
          {parsed.success ? t.deny : t.cancel}
        </Button>
        {parsed.success ? (
          <Button
            type="button"
            disabled={busy}
            onClick={() => void answer(true)}
          >
            {t.approve}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "setup",
    title: "WEB",
    icon: "Globe",
    component: DeepSeekSetup,
  });
  app.slots.pendingInteraction({
    id: "approve-actions",
    component: ApproveActions,
  });
  app.slots.pendingInteraction({
    id: "connect-before-send",
    component: ConnectBeforeSend,
  });
});
