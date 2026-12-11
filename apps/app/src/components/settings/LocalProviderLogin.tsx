import { lazy, Suspense, useRef, useState } from "react";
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
  | { isolated: string; create: boolean }
  | { claudeProfile: string };

export function LocalProviderLogin({
  login,
  hostId,
  ru,
  disabled,
}: {
  login: Login;
  hostId: string;
  ru: boolean;
  disabled: boolean;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [session, setSession] = useState<TerminalSession | null>(null);
  const google =
    "subscription" in login && login.subscription === "antigravity-acp";
  async function open() {
    if (disabled || pending.current) return;
    pending.current = true;
    setBusy(true);
    setSession(null);
    setFailed(false);
    try {
      let next: TerminalSession;
      if ("subscription" in login || "isolated" in login) {
        if ("isolated" in login && login.create) {
          const configured = await sdk.plugins.callRpc({
            pluginId: "provider-acp",
            method: "configureIsolatedAntigravity",
            input: { name: login.isolated },
            outputSchema: z.object({ providerId: z.string() }),
          });
          if (configured.providerId !== "acp-agy-isolated-" + login.isolated)
            throw Error("Wrong profile");
        }
        const { terminalId } =
          "isolated" in login
            ? await sdk.plugins.callRpc({
                pluginId: "provider-acp",
                method: "signInIsolatedAntigravity",
                input: { name: login.isolated, hostId },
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
        const name = z
          .string()
          .regex(/^[a-z][a-z0-9_-]{0,31}$/)
          .refine((v) => v !== "default")
          .parse(login.claudeProfile);
        const title = "Claude Code · CLI · " + name;
        next = await sdk.terminals.create({
          cols: 100,
          rows: 28,
          scope: { kind: "host_path", hostId, cwd: null },
          title,
          start: {
            mode: "command",
            command:
              'CLAUDE_CONFIG_DIR="$HOME/.claude-ide-profiles/' +
              name +
              '" claude auth login',
          },
        });
      }
      if (next.hostId !== hostId) throw Error("Wrong machine");
      setSession(next);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      {google && (
        <p className="workspace-model-note">
          {ru
            ? "Antigravity использует общий вход Google на этой машине. Вход под другим аккаунтом может заменить текущий. Два независимых входа одновременно не подтверждены."
            : "Antigravity shares Google sign-in on this machine. Signing in again may replace the current account. Concurrent independent logins are unverified."}
        </p>
      )}
      <button
        type="button"
        className="workspace-outline"
        disabled={disabled || busy}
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
      {failed && (
        <p role="alert">
          {ru
            ? "Не удалось открыть вход. Проверьте подключение машины и настройки провайдера."
            : "Could not open sign-in. Check the machine and provider settings."}
        </p>
      )}
      {session && session.hostId === hostId && !disabled && (
        <>
          <div className="relative h-72 overflow-hidden rounded-lg border">
            <Suspense
              fallback={ru ? "Загрузка терминала…" : "Loading terminal…"}
            >
              <Terminal
                key={session.id}
                session={session}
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

export function IsolatedAntigravity({
  ru,
  hostId,
  disabled,
  existing,
}: {
  ru: boolean;
  hostId: string;
  disabled: boolean;
  existing: string | null;
}) {
  const [draft, setDraft] = useState("");
  const name = existing ?? draft;
  const valid = /^[a-z][a-z0-9-]{0,30}$/.test(name);
  return (
    <section className="space-y-2">
      <h3>
        {ru
          ? "Изолированный профиль Antigravity"
          : "Isolated Antigravity profile"}
      </h3>
      <p className="workspace-model-note">
        {ru
          ? "Для каждого профиля Docker Desktop хранит отдельные данные на этом Mac. Файлы проекта с Mac не подключаются. Для запуска нужен локальный образ bb-agy-isolated:1.5.29-arm64."
          : "Each profile has separate Docker Desktop storage on this Mac. Host project files are not mounted. Requires the local bb-agy-isolated:1.5.29-arm64 image."}
      </p>
      {existing === null && (
        <label>
          {ru ? "Имя профиля" : "Profile name"}
          <input
            className="workspace-form-input"
            autoComplete="off"
            disabled={disabled}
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
            Antigravity · {name}
          </p>
          <LocalProviderLogin
            key={JSON.stringify([hostId, name])}
            login={{ isolated: name, create: existing === null }}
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
