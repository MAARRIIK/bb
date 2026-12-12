import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@bb/shared-ui/icon";
import type { WebCatalogResponse } from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { WorkspaceProviderIcon } from "@/views/WorkspaceProviderIcon";
import "@/views/workspace.css";
import {
  webProviderCatalog,
  type WebProfile,
  type WebProviderId,
} from "@bb/domain";
import { sdk } from "@/lib/sdk";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
type Target = {
  hostId: string;
  instanceId: string;
  generation: string;
  label: string;
};
function targetKey(target: Target) {
  return JSON.stringify([target.hostId, target.instanceId, target.generation]);
}
export function WebProviderSetup(props: {
  hostId: string | null;
  hostConnected: boolean;
  providerId?: WebProviderId;
  hostControl?: ReactNode;
  hostLabel?: string;
}) {
  return (
    <WebProfileSetup
      key={props.hostId + ":" + props.hostConnected + ":" + props.providerId}
      {...props}
    />
  );
}
function WebProfileSetup({
  hostId,
  hostConnected,
  providerId: fixedProviderId,
  hostControl,
  hostLabel,
}: {
  providerId?: WebProviderId;
  hostControl?: ReactNode;
  hostLabel?: string;
  hostId: string | null;
  hostConnected: boolean;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const [profiles, setProfiles] = useState<WebProfile[]>([]);
  const [catalog, setCatalog] = useState<WebCatalogResponse>({
    providers: [...webProviderCatalog],
  });
  const [windows, setWindows] = useState<Target[]>([]);
  const [windowId, setWindowId] = useState("");
  const [providerId, setProviderId] = useState<WebProviderId>(
    fixedProviderId ?? "deepseek-web",
  );
  const [name, setName] = useState("");
  const [newProfile, setNewProfile] = useState<WebProfile | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [logout, setLogout] = useState<{ id: string; revision: number } | null>(
    null,
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [loaded, setLoaded] = useState(false),
    [refresh, setRefresh] = useState(0);
  const alive = useRef(false),
    pending = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let stopped = false;
    if (hostId === null || !hostConnected) return;
    void Promise.all([
      sdk.experimental_webConnections.list({ hostId }),
      sdk.experimental_desktopBrowsers.listInstances({ hostId }),
      sdk.experimental_webConnections.catalog(),
    ]).then(
      ([data, native, catalog]) => {
        if (stopped) return;
        setCatalog(catalog);
        setProfiles(
          data.profiles.filter((profile) => profile.hostId === hostId),
        );
        const available = native.instances.filter((x) => x.hostId === hostId);
        setWindows(available);
        setWindowId((id) =>
          available.some((x) => targetKey(x) === id) ? id : "",
        );
        setLoadFailed(false);
        setLoaded(true);
      },
      () => {
        if (!stopped) {
          setLoadFailed(true);
          setWindows([]);
          setWindowId("");
          setLoaded(true);
        }
      },
    );
    return () => {
      stopped = true;
    };
  }, [hostId, hostConnected, refresh]);
  const perform = async (operation: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (failure) {
      if (alive.current)
        setError(failure instanceof Error ? failure.message : String(failure));
    }
    pending.current = false;
    if (alive.current) {
      setBusy(false);
      setRefresh((x) => x + 1);
    }
  };
  const action = (
    profile: WebProfile,
    operation: "login" | "finish" | "cancel" | "status" | "logout",
    revision?: number,
  ) =>
    perform(async () => {
      const selected = windows.find((x) => targetKey(x) === windowId);
      await sdk.experimental_webConnections.action({
        profileId: profile.id,
        expectedRevision: revision ?? profile.revision,
        operation,
        target:
          selected && operation === "login"
            ? {
                hostId: selected.hostId,
                instanceId: selected.instanceId,
                generation: selected.generation,
              }
            : null,
      });
      if (alive.current) setLogout(null);
    });
  const enabled =
    hostId !== null && hostConnected && loaded && !loadFailed && !busy;
  const notice = loadFailed
    ? ru
      ? "Не удалось загрузить профили и окна входа. Проверьте подключение к машине и повторите попытку."
      : "Could not load profiles and sign-in windows. Check the machine connection and try again."
    : error;
  const retry = () => {
    setError("");
    setLoaded(false);
    setLoadFailed(false);
    setRefresh((x) => x + 1);
  };
  const state = (value: WebProfile["state"]) =>
    ru
      ? {
          "signed-out": "Нет локальной сессии",
          "manual-login": "Ручной вход открыт",
          unverified: "Ручной вход завершён; авторизация не подтверждена",
          cancelled: "Вход отменён",
          expired: "Сессия входа истекла",
          "cleanup-required": "Требуется завершить выход",
        }[value]
      : value;
  const profileControls = (profile: WebProfile) =>
    fixedProviderId ? (
      <div className="workspace-web-session">
        {profile.state === "manual-login" ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={!enabled}
              onClick={() => void action(profile, "finish")}
            >
              {ru ? "Я вошёл на сайт" : "Finish manual sign-in"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!enabled}
              onClick={() => void action(profile, "cancel")}
            >
              {ru ? "Отменить" : "Cancel sign-in"}
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            className="workspace-web-connect-primary"
            disabled={
              !enabled || !windowId || profile.state === "cleanup-required"
            }
            onClick={() => void action(profile, "login")}
          >
            <Icon name="ExternalLink" className="size-4" />
            {ru ? "Открыть вход на сайт" : "Start manual sign-in"}
          </Button>
        )}
        {!windowId ? (
          <p className="text-sm text-muted-foreground">
            {ru
              ? "Выберите окно в «Где открыть вход»."
              : "Choose a window under Where to sign in."}
          </p>
        ) : null}
        <details className="workspace-web-session-details">
          <summary>{ru ? "Действия с сессией" : "Session actions"}</summary>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!enabled}
              onClick={() => void action(profile, "status")}
            >
              {ru ? "Проверить сессию" : "Session status"}
            </Button>
            {logout?.id === profile.id ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={!enabled}
                  onClick={() =>
                    void action(profile, "logout", logout.revision)
                  }
                >
                  {ru ? "Подтвердить выход" : "Confirm local logout"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setLogout(null)}
                >
                  {ru ? "Отмена" : "Cancel"}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!enabled || profile.target === null}
                onClick={() =>
                  setLogout({ id: profile.id, revision: profile.revision })
                }
              >
                {ru ? "Выйти на этой машине" : "Log out local WEB session"}
              </Button>
            )}
          </div>
        </details>
      </div>
    ) : (
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={
            !enabled ||
            !windowId ||
            profile.state === "manual-login" ||
            profile.state === "cleanup-required"
          }
          onClick={() => void action(profile, "login")}
        >
          {ru ? "Начать ручной вход" : "Start manual sign-in"}
        </Button>
        {profile.state === "manual-login" ? (
          <>
            <Button
              type="button"
              disabled={!enabled}
              onClick={() => void action(profile, "finish")}
            >
              {ru ? "Завершить ручной вход" : "Finish manual sign-in"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!enabled}
              onClick={() => void action(profile, "cancel")}
            >
              {ru ? "Отменить вход" : "Cancel sign-in"}
            </Button>
          </>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={!enabled}
          onClick={() => void action(profile, "status")}
        >
          {ru ? "Статус сессии" : "Session status"}
        </Button>
        {logout?.id === profile.id ? (
          <>
            <Button
              type="button"
              disabled={!enabled}
              onClick={() => void action(profile, "logout", logout.revision)}
            >
              {ru ? "Подтвердить локальный выход" : "Confirm local logout"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setLogout(null)}
            >
              {ru ? "Отмена" : "Cancel"}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={!enabled || profile.target === null}
            onClick={() =>
              setLogout({ id: profile.id, revision: profile.revision })
            }
          >
            {ru ? "Выйти из локальной WEB-сессии" : "Log out local WEB session"}
          </Button>
        )}
      </div>
    );
  if (fixedProviderId) {
    const active =
      profiles.find((profile) => profile.id === newProfile?.id) ?? newProfile;
    const existing = profiles.filter(
      (profile) =>
        profile.providerId === fixedProviderId && profile.id !== active?.id,
    );
    const provider = catalog.providers.find(
      (provider) => provider.id === fixedProviderId,
    );
    return (
      <section className="workspace-web-connect" aria-label="WEB">
        <ol
          className="workspace-web-connect-steps"
          aria-label={ru ? "Шаги подключения" : "Connection steps"}
        >
          <li data-current={!active}>
            <span>1</span>
            {ru ? "Аккаунт" : "Account"}
          </li>
          <li data-current={!!active}>
            <span>2</span>
            {ru ? "Вход на сайт" : "Website sign-in"}
          </li>
        </ol>
        {provider?.route === "blocked" ? (
          <p role="status">
            {ru
              ? "Чат в IDE недоступен. Проверьте, включён ли WEB-провайдер."
              : "Chat unavailable. Check that the WEB provider is enabled."}
          </p>
        ) : provider?.route === "unsupported" ? (
          <p className="workspace-web-connect-capability">
            {ru
              ? "Вход на сайт доступен. Чат с этой моделью в IDE пока не поддерживается."
              : "Website sign-in is available. Model chat in the IDE is not supported yet."}
          </p>
        ) : null}
        {!active && existing.length > 0 ? (
          <ul className="workspace-web-connect-existing">
            {existing.map((profile) => (
              <li key={profile.id}>
                <strong>{profile.label}</strong>
                <p className="text-sm text-muted-foreground">
                  {state(profile.state)}
                </p>
                {profileControls(profile)}
                {profile.state === "unverified" &&
                provider?.route === "experimental" ? (
                  <p className="text-sm text-muted-foreground">
                    {ru
                      ? "В диалоге выберите " +
                        provider.label +
                        ", откройте «+» → WEB и подключите этот профиль. Перед отправкой IDE проверит доступность чата."
                      : "Choose " +
                        provider.label +
                        " in a thread, open + → WEB and connect this profile. Chat availability is checked before sending."}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {active ? (
          <div className="workspace-web-connect-account">
            <Icon name="Check" className="size-5" />
            <div>
              <strong>{active.label}</strong>
              <p>
                {ru
                  ? "Профиль создан. Войдите в аккаунт на сайте."
                  : "Profile created. Sign in on the website."}
              </p>
            </div>
          </div>
        ) : null}
        <form
          className="workspace-web-connect-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!enabled || hostId === null || !name.trim() || active) return;
            void perform(async () => {
              const created = await sdk.experimental_webConnections.create({
                hostId,
                providerId: fixedProviderId,
                label: name.trim(),
              });
              if (
                created.hostId !== hostId ||
                created.providerId !== fixedProviderId
              )
                throw new Error("Account context changed");
              if (alive.current) {
                setNewProfile(created);
                setName("");
              }
            });
          }}
        >
          {!active ? (
            <label className="workspace-web-connect-name">
              <span>
                {ru
                  ? existing.length
                    ? "Название нового аккаунта"
                    : "Название аккаунта"
                  : "Account profile name"}
              </span>
              <Input
                value={name}
                maxLength={100}
                disabled={!enabled}
                placeholder={
                  ru
                    ? "Например, Личный или Рабочий"
                    : "For example, Personal or Work"
                }
                onChange={(event) => setName(event.target.value)}
              />
            </label>
          ) : null}
          <details
            className="workspace-web-connect-target"
            open={
              hostId === null ||
              (!windowId && (!!active || existing.length > 0))
            }
          >
            <summary>
              <Icon name="ComputerTerminal01" className="size-4" />
              <span>
                {ru ? "Где открыть вход" : "Where to sign in"}
                <small>
                  {windows.find((window) => targetKey(window) === windowId)
                    ?.label ??
                    hostLabel ??
                    (ru ? "Выберите машину" : "Choose a machine")}
                </small>
              </span>
              <Icon name="ChevronDown" className="size-4" />
            </summary>
            <div className="workspace-web-connect-target-fields">
              {hostControl}
              <div className="workspace-web-field">
                <span>{ru ? "Окно для входа" : "Sign-in window"}</span>
                <OptionPicker
                  label={ru ? "Окно AI IDE" : "AI IDE window"}
                  value={windowId}
                  disabled={!enabled || windows.length === 0}
                  onChange={setWindowId}
                  className="workspace-form-select"
                  contentClassName="workspace-form-menu"
                  options={[
                    {
                      value: "",
                      label: ru
                        ? "Выберите окно"
                        : "Choose a window explicitly",
                    },
                    ...windows.map((window) => ({
                      value: targetKey(window),
                      label: window.label,
                    })),
                  ]}
                />
              </div>
            </div>
          </details>
          {!hostConnected || hostId === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              {ru
                ? "Выберите подключённую машину."
                : "Choose a connected machine."}
            </p>
          ) : !loaded ? (
            <p role="status" className="text-sm text-muted-foreground">
              {ru ? "Загрузка…" : "Loading…"}
            </p>
          ) : !loadFailed && windows.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {ru
                ? "Нет доступных окон для входа. На выбранной машине откройте AI IDE и нажмите «Обновить состояние». Создать профиль можно сейчас."
                : "No sign-in windows are available. Open AI IDE on the selected machine and choose Refresh WEB. You can still create a profile now."}
            </p>
          ) : null}
          {notice ? (
            <p role="alert" className="text-sm text-destructive">
              {notice}
            </p>
          ) : null}
          {!active ? (
            <Button
              type="submit"
              className="workspace-web-connect-primary"
              disabled={!enabled || !name.trim()}
            >
              {ru ? "Продолжить" : "Create private profile"}
              <Icon name="ArrowRight" className="size-4" />
            </Button>
          ) : null}
        </form>
        {active ? (
          <div className="workspace-web-connect-active">
            {profileControls(active)}
            <p role="status" className="text-sm text-muted-foreground">
              {state(active.state)}
            </p>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => setNewProfile(null)}
            >
              {ru ? "Добавить ещё один аккаунт" : "Add another account"}
            </Button>
          </div>
        ) : null}
        <p className="workspace-web-connect-help">
          <Icon name="Lock" className="size-4" />
          <span>
            {ru
              ? "Пароль и коды вводятся на сайте. У каждого аккаунта отдельная сессия."
              : "Enter passwords and codes on the website. Each account has a separate session."}
          </span>
        </p>
        {active && existing.length > 0 ? (
          <details className="workspace-web-connect-existing">
            <summary>
              {ru ? "Другие аккаунты" : "Other accounts"}
              <span>{existing.length}</span>
              <Icon name="ChevronDown" className="size-4" />
            </summary>
            <ul>
              {existing.map((profile) => (
                <li key={profile.id}>
                  <strong>{profile.label}</strong>
                  <p className="text-sm text-muted-foreground">
                    {state(profile.state)}
                  </p>
                  {profileControls(profile)}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="workspace-web-connect-refresh"
          disabled={busy || !hostConnected || !loaded}
          onClick={retry}
        >
          <Icon name="ArrowReloadHorizontal" className="size-4" />
          {loadFailed
            ? ru
              ? "Повторить"
              : "Retry"
            : ru
              ? "Обновить состояние"
              : "Refresh WEB"}
        </Button>
      </section>
    );
  }
  return (
    <section
      className="min-w-0 space-y-4 border-t border-border pt-5"
      aria-label="WEB"
    >
      {fixedProviderId ? (
        <p className="text-sm text-muted-foreground">
          {catalog.providers.find((provider) => provider.id === fixedProviderId)
            ?.route === "unsupported"
            ? ru
              ? "Вход на сайт доступен. Использование моделей этого сайта в IDE пока не поддерживается."
              : "Website sign-in is available. Model execution in the IDE is not supported yet."
            : ru
              ? "Для этого аккаунта будет создан отдельный профиль браузера."
              : "A private browser profile will be created for this account."}
        </p>
      ) : (
        <div className="workspace-web-provider-cards">
          {catalog.providers
            .filter(
              (provider) => !fixedProviderId || provider.id === fixedProviderId,
            )
            .map((provider) => (
              <button
                type="button"
                key={provider.id}
                className="workspace-web-provider-card"
                aria-label={(ru ? "Выбрать " : "Select ") + provider.label}
                aria-pressed={providerId === provider.id}
                disabled={busy}
                onClick={() => setProviderId(provider.id)}
              >
                <WorkspaceProviderIcon
                  providerKind="agent"
                  provider={{ id: provider.id }}
                  className="size-6"
                  aria-hidden="true"
                />
                <strong className="text-sm">{provider.label}</strong>
                <span className="workspace-web-capability">
                  {provider.route === "unsupported"
                    ? ru
                      ? "Только ручной вход"
                      : "Manual sign-in only"
                    : provider.route === "blocked"
                      ? ru
                        ? "Модели заблокированы"
                        : "Models blocked"
                      : ru
                        ? "Экспериментально"
                        : "Experimental"}
                </span>
                <span
                  data-web-provider-note=""
                  className="text-xs text-muted-foreground"
                >
                  {provider.route === "blocked"
                    ? provider.reason
                    : provider.route === "unsupported"
                      ? ru
                        ? "Работа с моделями пока недоступна."
                        : "Model execution is not available yet."
                      : ru
                        ? "Для чата нужен отдельный профиль и ручной вход на сайт."
                        : "Chat requires a private profile and manual sign-in."}
                </span>
              </button>
            ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {ru
          ? "Сессия сайта хранится только на выбранной машине. Пароль, MFA и CAPTCHA вводите вручную. Завершение входа не подтверждает доступ к моделям или остаток квоты."
          : "Website sessions stay on the selected machine. Enter passwords, MFA and CAPTCHA manually. Finishing sign-in does not verify model access or remaining quota."}
      </p>
      {!hostConnected || hostId === null ? (
        <p role="status">
          {ru
            ? "Подключите выбранную машину для WEB."
            : "Connect the chosen host for WEB."}
        </p>
      ) : null}
      <div className="workspace-web-field">
        <span>{ru ? "Окно для входа" : "Sign-in window"}</span>
        <OptionPicker
          label={ru ? "Окно AI IDE" : "AI IDE window"}
          value={windowId}
          disabled={!enabled}
          onChange={setWindowId}
          className="workspace-form-select"
          contentClassName="workspace-form-menu"
          options={[
            {
              value: "",
              label: ru ? "Выберите окно явно" : "Choose a window explicitly",
            },
            ...windows.map((window) => ({
              value: targetKey(window),
              label: window.label,
            })),
          ]}
        />
      </div>
      <form
        className="workspace-web-profile-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!enabled || hostId === null || !name.trim()) return;
          void perform(async () => {
            await sdk.experimental_webConnections.create({
              hostId,
              providerId,
              label: name.trim(),
            });
            if (alive.current) setName("");
          });
        }}
      >
        <div className="workspace-web-field">
          <span>{ru ? "Провайдер" : "Provider"}</span>
          <strong className="text-sm font-medium">
            {webProviderCatalog.find((entry) => entry.id === providerId)?.label}
          </strong>
        </div>
        <label className="block space-y-1 text-sm">
          <span>{ru ? "Имя профиля аккаунта" : "Account profile name"}</span>
          <Input
            value={name}
            maxLength={100}
            disabled={!enabled}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          variant="outline"
          disabled={!enabled || !name.trim()}
        >
          {ru ? "Создать отдельный профиль" : "Create private profile"}
        </Button>
      </form>
      <Button
        type="button"
        variant="outline"
        disabled={busy || !hostConnected}
        onClick={retry}
      >
        {ru ? "Обновить WEB" : "Refresh WEB"}
      </Button>
      {notice ? (
        <p role="alert" className="break-words text-sm text-destructive">
          {notice}
        </p>
      ) : null}
      <ul className="space-y-4">
        {profiles
          .filter(
            (profile) =>
              !fixedProviderId || profile.providerId === fixedProviderId,
          )
          .map((profile) => (
            <li
              key={profile.id}
              className="min-w-0 space-y-2 rounded border border-border p-3"
            >
              <h4 className="break-words text-sm font-medium">
                {profile.label} ·{" "}
                {
                  webProviderCatalog.find((p) => p.id === profile.providerId)
                    ?.label
                }
              </h4>
              <p role="status" className="text-sm">
                {state(profile.state)}
              </p>
              {profileControls(profile)}
            </li>
          ))}
      </ul>
    </section>
  );
}
