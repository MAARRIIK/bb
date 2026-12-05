import { useEffect, useId, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_useInterfaceLanguage,
  experimental_usePluginId,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { openRouterContract } from "./src/connection.js";
import { OpenRouterDialog } from "./src/dialog.js";

const copy = {
  en: {
    title: "OpenRouter API",
    machine: "Execution machine",
    choose: "Select a machine",
    key: "API key",
    save: "Save connection",
    remove: "Disconnect",
    saved:
      "Connection saved. No API request was sent; access is not validated.",
    removed: "Saved connection removed.",
    error: "Could not load or save the connection. Reopen this page to retry.",
    configured: "A key is saved. Its value is never returned.",
    absent: "No key is saved.",
    info: "Connect OpenRouter using an API key, then select OpenRouter in the provider picker. A listed model does not confirm API access or quota.",
    security:
      "The key stays in BB's protected server secret file (0600) and is forwarded only to OpenRouter on this machine. OpenRouter requires its saved key and uses its own runtime profile. Install the shared Pi runtime on this machine first. New sessions use the updated connection.",
    docs: "API key instructions",
    refresh: "Refresh model catalog",
    refreshed: "Catalog refreshed. No inference request was sent.",
  },
  ru: {
    title: "API OpenRouter",
    machine: "Машина выполнения",
    choose: "Выберите машину",
    key: "Ключ API",
    save: "Сохранить подключение",
    remove: "Отключить",
    saved:
      "Подключение сохранено. Запрос к API не отправлялся; доступ ещё не проверен.",
    removed: "Сохранённое подключение удалено.",
    error:
      "Не удалось загрузить или сохранить подключение. Откройте страницу заново для повтора.",
    configured: "Ключ сохранён. Его значение не возвращается.",
    absent: "Ключ не сохранён.",
    info: "Подключите OpenRouter по ключу API и выберите OpenRouter в меню провайдеров. Наличие модели в каталоге не подтверждает доступ к API или квоту.",
    security:
      "Ключ хранится в защищённом секретном файле BB на сервере (0600) и передаётся только OpenRouter на этой машине. OpenRouter требует свой сохранённый ключ и использует отдельный профиль движка. Сначала установите на ней общий движок Pi. Обновлённое подключение используется в новых сессиях.",
    docs: "Инструкция по ключу API",
    refresh: "Обновить каталог моделей",
    refreshed: "Каталог обновлён. Запрос генерации не отправлялся.",
  },
};

function OpenRouterConnection() {
  const sdk = useSdk();
  const rpc = useRpc<typeof openRouterContract>();
  const pluginId = experimental_usePluginId();
  const t = copy[experimental_useInterfaceLanguage()];
  const id = useId();
  const [hosts, setHosts] = useState<{ id: string; name: string }[]>([]);
  const [hostId, setHostId] = useState("");
  const [key, setKey] = useState("");
  const [configured, setConfigured] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [feedback, setFeedback] = useState<
    "saved" | "removed" | "error" | "refreshed" | null
  >(null);
  useEffect(() => {
    let active = true;
    void Promise.all([
      sdk.hosts.list(),
      rpc.call("openrouter.status", {}),
    ]).then(
      ([machines, status]) => {
        if (!active) return;
        setHosts(machines.map(({ id, name }) => ({ id, name })));
        setConfigured(status.configured);
        setHostId(status.hostId);
        setLoaded(true);
      },
      () => {
        if (active) setFeedback("error");
      },
    );
    return () => {
      active = false;
    };
  }, [sdk, rpc]);
  async function run(action: "save" | "remove" | "refresh") {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      if (action === "refresh") {
        await sdk.providers.models({
          providerId: "openrouter",
          hostId,
          preferCached: false,
        });
        setFeedback("refreshed");
      } else {
        await sdk.plugins.updateSettings({
          pluginId,
          values:
            action === "remove"
              ? { openrouterApiKey: null, openrouterHostId: null }
              : { openrouterApiKey: key.trim(), openrouterHostId: hostId },
        });
        setKey("");
        const status = await rpc.call("openrouter.status", {});
        setConfigured(status.configured);
        setHostId(status.hostId);
        setFeedback(action === "save" ? "saved" : "removed");
      }
    } catch {
      setFeedback("error");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        void run("save");
      }}
    >
      <h3 className="font-medium">{t.title}</h3>
      <p className="text-muted-foreground">{t.info}</p>
      <label className="block" htmlFor={`${id}-host`}>
        {t.machine}
      </label>
      <select
        id={`${id}-host`}
        className="w-full rounded-md border border-input bg-background px-3 py-2"
        disabled={!loaded || busy}
        value={hostId}
        onChange={(event) => {
          setHostId(event.target.value);
          setKey("");
          setFeedback(null);
        }}
      >
        <option value="">{t.choose}</option>
        {hostId && !hosts.some((host) => host.id === hostId) ? (
          <option value={hostId}>{hostId}</option>
        ) : null}
        {hosts.map((host) => (
          <option key={host.id} value={host.id}>
            {host.name}
          </option>
        ))}
      </select>
      <p role="status">{configured ? t.configured : t.absent}</p>
      <label className="block" htmlFor={`${id}-key`}>
        {t.key}
      </label>
      <Input
        id={`${id}-key`}
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        maxLength={73}
        value={key}
        disabled={!loaded || busy}
        onChange={(event) => {
          setKey(event.target.value);
          setFeedback(null);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={!loaded || busy || !hostId || !key.trim()}
        >
          {t.save}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!loaded || busy || !configured}
          onClick={() => void run("remove")}
        >
          {t.remove}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!loaded || busy || !hostId}
          onClick={() => void run("refresh")}
        >
          {t.refresh}
        </Button>
      </div>
      {feedback ? (
        <p role={feedback === "error" ? "alert" : "status"}>{t[feedback]}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">{t.security}</p>
      <a
        className="text-primary underline"
        href="https://openrouter.ai/docs/api_reference/authentication"
        target="_blank"
        rel="noreferrer"
      >
        {t.docs}
      </a>
    </form>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "connection",
    component: OpenRouterConnection,
  });
  app.slots.pendingInteraction({
    id: "extension-ui",
    component: OpenRouterDialog,
  });
});
