import { useQueryClient } from "@tanstack/react-query";
import { systemProvidersQueryKey } from "@/hooks/queries/query-keys";
import { subscriptions, type Family } from "@/lib/subscription-profiles";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { TerminalSession } from "@bb/server-contract";
import { sdk } from "@/lib/sdk";

const Terminal = lazy(async () => ({
  default: (await import("@/components/thread/terminal/ThreadTerminalView"))
    .ThreadTerminalView,
}));

export function subscriptionFor(providerId: string) {
  switch (providerId) {
    case "acp-antigravity-acp":
      return "antigravity-acp";
    case "acp-kimi-code":
      return "kimi-code";
    case "acp-qwen-code":
      return "qwen-code";
    default:
      return null;
  }
}

type Login =
  | { subscription: NonNullable<ReturnType<typeof subscriptionFor>> }
  | { isolated: string; create: boolean; family: Family }
  | { claudeProfile: string; reconnect: boolean };

export function claudeProfileCommand(profile: string, reconnect: boolean) {
  const name = z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,31}$/)
    .refine((v) => v !== "default")
    .parse(profile);
  const root = "$HOME/.claude-ide-profiles";
  const path = `${root}/${name}`;
  return [
    'test -n "$HOME"',
    `test ! -L "${root}"`,
    ...(reconnect
      ? [`test ! -L "${path}"`, `test -d "${path}"`]
      : [`mkdir -p -m 700 "${root}"`, `mkdir -m 700 "${path}"`]),
    `CLAUDE_CONFIG_DIR="${path}" claude auth login`,
  ].join(" && ");
}

class ExistingProfileError extends Error {}

async function openLocalTerminal(login: Login, hostId: string) {
  let next: TerminalSession;
  const variant: Record<string, Family> =
    "isolated" in login && login.family !== "agy"
      ? { family: login.family }
      : {};
  if ("subscription" in login || "isolated" in login) {
    if ("isolated" in login && login.create) {
      const configured = await sdk.plugins.callRpc({
        pluginId: "provider-acp",
        method: "configureIsolatedAntigravity",
        input: { ...variant, name: login.isolated },
        outputSchema: z.object({
          providerId: z.string(),
          created: z.boolean(),
        }),
      });
      if (
        configured.providerId !==
        "acp-" + login.family + "-isolated-" + login.isolated
      )
        throw Error("Wrong profile");
      if (!configured.created) throw new ExistingProfileError();
    }
    const { terminalId } =
      "isolated" in login
        ? await sdk.plugins.callRpc({
            pluginId: "provider-acp",
            method: "signInIsolatedAntigravity",
            input: { ...variant, name: login.isolated, hostId },
            outputSchema: z.object({ terminalId: z.string().min(1) }),
          })
        : await sdk.plugins.callRpc({
            pluginId: "provider-acp",
            method: "startSubscriptionSignIn",
            input: { id: login.subscription, hostId },
            outputSchema: z.object({ terminalId: z.string().min(1) }),
          });
    next = await sdk.terminals.get({ terminalId });
    if (next.id !== terminalId) throw Error("Wrong terminal");
  } else {
    const command = claudeProfileCommand(login.claudeProfile, login.reconnect);
    const title = "Claude Code · CLI · " + login.claudeProfile;
    next = await sdk.terminals.create({
      cols: 100,
      rows: 28,
      scope: { kind: "host_path", hostId, cwd: null },
      title,
      start: {
        mode: "command",
        command,
      },
    });
  }
  if (next.hostId !== hostId) throw Error("Wrong machine");
  return next;
}

export function LocalProviderLogin({
  onActiveChange,
  taken = false,
  openProfile,
  login,
  hostId,
  ru,
  disabled,
}: {
  login: Login;
  onActiveChange?: (active: boolean) => void;
  taken?: boolean;
  openProfile?: () => void;
  hostId: string;
  ru: boolean;
  disabled: boolean;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"existing" | "unavailable" | null>(null);
  const [session, setSession] = useState<TerminalSession | null>(null);
  const client = useQueryClient();
  const handled = useRef<string | null>(null);
  const exited = session?.status === "exited";
  const active = busy || (!!session && !exited);
  useEffect(() => {
    onActiveChange?.(active);
  }, [active, onActiveChange]);
  useEffect(() => {
    if (
      !session ||
      session.hostId !== hostId ||
      session.status !== "exited" ||
      session.exitCode !== 0 ||
      handled.current === session.id
    )
      return;
    handled.current = session.id;
    const providerId =
      "isolated" in login
        ? "acp-" + login.family + "-isolated-" + login.isolated
        : "subscription" in login
          ? "acp-" + login.subscription
          : "claude-code";
    void client.invalidateQueries({ queryKey: systemProvidersQueryKey() });
    void client.invalidateQueries({ queryKey: ["workspace-quota-inventory"] });
    void client.invalidateQueries({
      queryKey: ["workspace-current-cli", hostId, providerId],
    });
    void client.invalidateQueries({
      predicate: ({ queryKey: k }) =>
        (k[0] === "provider-account-registry" ||
          k[0] === "workspace-account-models") &&
        k[2] === hostId &&
        k[3] === providerId,
    });
  }, [session, hostId, client, login]);
  const google =
    "subscription" in login && login.subscription === "antigravity-acp";
  async function open() {
    if (disabled || active || taken || pending.current) return;
    pending.current = true;
    setBusy(true);
    setSession(null);
    setFailed(null);
    try {
      setSession(await openLocalTerminal(login, hostId));
    } catch (error) {
      setFailed(
        error instanceof ExistingProfileError ? "existing" : "unavailable",
      );
    }
    pending.current = false;
    setBusy(false);
  }
  return (
    <div className="space-y-2">
      {google && (
        <p className="workspace-model-note">
          {ru
            ? "Antigravity использует общий вход Google на этой машине. Вход под другим аккаунтом может заменить текущий. Для второго аккаунта нажмите «Добавить аккаунт» и создайте отдельный профиль."
            : "Antigravity shares Google sign-in on this machine. Signing in again may replace the current account. For a second account, select Add account and create a separate profile."}
        </p>
      )}
      <button
        type="button"
        className="workspace-outline"
        disabled={disabled || active || taken}
        onClick={() => void open()}
      >
        {busy
          ? ru
            ? "Открываем…"
            : "Opening…"
          : "isolated" in login
            ? login.create
              ? ru
                ? "Добавить профиль и войти"
                : "Add profile and sign in"
              : ru
                ? "Войти в изолированный профиль"
                : "Sign in to isolated profile"
            : google
              ? ru
                ? "Войти через Google"
                : "Sign in with Google"
              : ru
                ? "Открыть вход в терминале"
                : "Open terminal sign-in"}
      </button>
      {taken && !active && openProfile && (
        <div className="space-y-2">
          {!session && (
            <p role="status">
              {ru ? "Это имя уже занято." : "This name is taken."}
            </p>
          )}
          <button
            type="button"
            className="workspace-outline"
            disabled={disabled}
            onClick={openProfile}
          >
            {ru ? "Открыть профиль" : "Open profile"}
          </button>
        </div>
      )}
      {failed && (
        <p role="alert">
          {failed === "existing"
            ? ru
              ? "Это имя уже занято. Введите другое имя для нового аккаунта."
              : "This profile already exists. Choose another name for a new account."
            : ru
              ? "Не удалось открыть вход. Проверьте подключение машины и настройки провайдера."
              : "Could not open sign-in. Check the machine and provider settings."}
        </p>
      )}
      {session && session.hostId === hostId && exited && (
        <p role="status" className="workspace-model-note">
          {session.exitCode === 0
            ? ru
              ? "Команда входа завершена. Проверьте состояние аккаунта ниже. Если статус недоступен, нажмите «Проверить»."
              : "Sign-in command finished. Check the account status below. If unavailable, select Check."
            : ru
              ? "Вход прерван или завершился с ошибкой. Попробуйте ещё раз."
              : "Sign-in was interrupted or failed. Try again."}
        </p>
      )}
      {session && session.hostId === hostId && !disabled && !exited && (
        <>
          <div className="relative h-72 overflow-hidden rounded-lg border">
            <Suspense
              fallback={ru ? "Загрузка терминала…" : "Loading terminal…"}
            >
              <Terminal
                key={session.id}
                session={session}
                onSessionChange={(next) => {
                  if (next.status !== "exited" || next.hostId !== hostId)
                    return;
                  setSession((current) =>
                    current?.id === next.id && current.status !== "exited"
                      ? next
                      : current,
                  );
                }}
                isPanelOpen
                autoFocus={false}
              />
            </Suspense>
          </div>
          <p className="workspace-model-note">
            {ru
              ? "Завершите вход у провайдера. Открытие терминала не подтверждает авторизацию."
              : "Complete sign-in with the provider. Opening the terminal does not confirm sign-in."}
          </p>
        </>
      )}
    </div>
  );
}

export function IsolatedSubscription({
  availableProviderIds,
  onSelectProfile,
  family,
  ru,
  hostId,
  disabled,
  existing,
}: {
  ru: boolean;
  hostId: string;
  disabled: boolean;
  existing: string | null;
  availableProviderIds?: readonly string[];
  onSelectProfile?: (id: string) => void;
  family: Family;
}) {
  const [active, setActive] = useState(false);
  const [draft, setDraft] = useState("");
  const name = existing ?? draft;
  const id = "acp-" + family + "-isolated-" + name;
  const taken = existing === null && availableProviderIds?.includes(id);
  const { label, image } = subscriptions[family];
  const valid = /^[a-z][a-z0-9-]{0,30}$/.test(name);
  return (
    <section className="space-y-2">
      <h3>
        {ru
          ? "Изолированный профиль " + label
          : "Isolated " + label + " profile"}
      </h3>
      <p className="workspace-model-note">
        {ru
          ? "Для каждого профиля Docker Desktop хранит отдельные данные на этом Mac. Доступ к проекту по умолчанию выключен. Для запуска нужен локальный образ " +
            image +
            "."
          : "Each profile has separate Docker Desktop storage on this Mac. Project access is off by default. Requires the local " +
            image +
            " image."}
      </p>
      {existing === null && (
        <label>
          {ru ? "Имя профиля" : "Profile name"}
          <input
            className="workspace-form-input"
            autoComplete="off"
            disabled={disabled || active}
            placeholder="work"
            value={draft}
            maxLength={31}
            onChange={(event) => setDraft(event.target.value)}
            aria-invalid={!!draft && !valid}
          />
        </label>
      )}
      {valid ? (
        <>
          <p className="workspace-model-note">
            {ru ? "В меню моделей выберите" : "In the model picker choose"}{" "}
            {label} · {name}
          </p>
          <LocalProviderLogin
            key={JSON.stringify([hostId, name])}
            taken={taken}
            onActiveChange={setActive}
            openProfile={onSelectProfile && (() => onSelectProfile(id))}
            login={{ family, isolated: name, create: existing === null }}
            ru={ru}
            hostId={hostId}
            disabled={disabled}
          />
        </>
      ) : (
        <p className="workspace-model-note">
          {ru
            ? "Начните с латинской буквы. Допустимы строчные буквы, цифры и дефис."
            : "Use lowercase letters, digits and hyphens, starting with a letter."}
        </p>
      )}
    </section>
  );
}

export function ProjectAccess({
  family,
  hostId,
  name,
  disabled,
  ru,
}: {
  hostId: string;
  name: string;
  family: Family;
  disabled: boolean;
  ru: boolean;
}) {
  const [project, setProject] = useState<string | null | undefined>();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function access(value?: string | null) {
    if (disabled || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    await sdk.plugins
      .callRpc({
        pluginId: "provider-acp",
        method: "isolatedAntigravityProject",
        input: {
          name,
          hostId,
          ...(family === "agy" ? {} : { family }),
          ...(value === undefined ? {} : { project: value }),
        },
        outputSchema: z.object({ project: z.string().nullable() }),
      })
      .then((result) => {
        setProject(result.project);
        setDraft(result.project ?? "");
      })
      .catch(() => setError(true));
    pending.current = false;
    setBusy(false);
  }
  return (
    <div className="space-y-2">
      {project === undefined ? (
        <button
          type="button"
          className="workspace-outline"
          disabled={disabled || busy}
          onClick={() => void access()}
        >
          {ru ? "Доступ к проекту" : "Project access"}
        </button>
      ) : (
        <>
          <p className="workspace-model-note" role="status">
            {project
              ? (ru ? "Только чтение · " : "Read only · ") + project
              : ru
                ? "Доступ к файлам выключен"
                : "Project files disabled"}
          </p>
          <label>
            {ru ? "Полный путь к проекту" : "Absolute project path"}
            <input
              className="workspace-form-input"
              autoComplete="off"
              disabled={disabled || busy}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="/Users/name/Projects/app"
            />
          </label>
          <p className="workspace-model-note">
            {ru
              ? "Агент сможет читать все файлы папки, включая скрытые. Выбирайте папку без секретов. Разрешение действует для новых сеансов профиля с этим же путём на выбранной машине. Уже запущенные сеансы сохранят прежний доступ."
              : "The agent can read all files including hidden files. Choose a directory without secrets. Applies to new sessions at this exact path on this machine. Running sessions retain previous access."}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              className="workspace-outline"
              type="button"
              disabled={
                disabled || busy || !draft.startsWith("/") || draft === project
              }
              onClick={() => void access(draft)}
            >
              {ru ? "Разрешить чтение" : "Allow reading"}
            </button>
            {project && (
              <button
                type="button"
                className="workspace-outline"
                disabled={disabled || busy}
                onClick={() => void access(null)}
              >
                {ru ? "Отключить доступ" : "Disable access"}
              </button>
            )}
          </div>
        </>
      )}
      {error && (
        <p role="alert">
          {ru
            ? "Не удалось получить или изменить доступ. Проверьте путь и версию плагина."
            : "Unable to read or change access. Check the directory and plugin version."}
        </p>
      )}
    </div>
  );
}
