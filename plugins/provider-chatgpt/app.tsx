import { useCallback, useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_useInterfaceLanguage,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { rpcContract, Action, Result } from "./src/contracts.js";
const labels = {
  ru: {
    idle: "Аккаунт не подключён",
    connected: "Аккаунт подключён",
    waiting:
      "Откройте ссылку на выбранной машине и подтвердите вход в течение 10 минут.",
    exchanging: "Проверяем вход…",
    cancelled: "Вход отменён",
    expired: "Срок действия ссылки истёк",
    denied: "Нет доступа. Проверьте разрешения ChatGPT.",
    failed: "Запрос не выполнен. Проверьте подключение и повторите.",
    no_plan: "OpenAI не разрешил использование плана ChatGPT.",
    invalid_identity: "Не удалось подтвердить выбранный аккаунт.",
    revocation_unconfirmed:
      "Данные удалены с машины. Проверьте отзыв доступа в ChatGPT.",
  },
  en: {
    idle: "Disconnected",
    connected: "Connected",
    waiting:
      "Open the link on this machine and approve sign-in within 10 minutes.",
    exchanging: "Verifying…",
    cancelled: "Cancelled",
    expired: "Link expired",
    denied: "Access denied. Check ChatGPT permissions.",
    failed: "Request failed. Check the connection and retry.",
    no_plan: "ChatGPT plan usage was not granted.",
    invalid_identity: "Could not verify the selected account.",
    revocation_unconfirmed:
      "Removed on this machine. Check revocation in ChatGPT.",
  },
};
function Settings() {
  const sdk = useSdk(),
    rpc = useRpc<typeof rpcContract>();
  const lang = experimental_useInterfaceLanguage(),
    ru = lang === "ru";
  const [hosts, setHosts] = useState<{ id: string; name: string }[]>([]),
    [hostId, select] = useState("");
  const [view, setView] = useState<Result>(),
    [busy, setBusy] = useState(false);
  const serial = useRef(0);
  const request = useCallback(
    async (action: Action, machine: string) => {
      const seq = ++serial.current;
      setBusy(true);
      try {
        const result = await rpc.call("connection", {
          hostId: machine,
          action,
        });
        if (seq === serial.current) setView(result);
      } catch {
        if (seq === serial.current)
          setView((prev) => ({
            phase: "failed",
            connected: prev?.connected ?? false,
          }));
      } finally {
        if (seq === serial.current) setBusy(false);
      }
    },
    [rpc],
  );
  const choose = useCallback(
    (id: string) => {
      select(id);
      setView(undefined);
      if (id) void request("status", id);
    },
    [request],
  );
  useEffect(() => {
    const controller = new AbortController();
    void sdk.hosts.list().then(
      (items) => {
        if (controller.signal.aborted) return;
        setHosts(items);
        choose(items[0]?.id ?? "");
      },
      () => {
        if (!controller.signal.aborted)
          setView({ phase: "failed", connected: false });
      },
    );
    return () => controller.abort();
  }, [sdk, choose]);
  const active = view?.phase === "waiting" || view?.phase === "exchanging";
  useEffect(() => {
    if (!active || busy) return;
    const t = setTimeout(() => void request("status", hostId), 1500);
    return () => clearTimeout(t);
  }, [active, request, busy, hostId]);
  return (
    <section className="flex flex-col gap-3 text-sm">
      <h3 className="font-medium">ChatGPT</h3>
      <p className="text-muted-foreground">
        {ru
          ? "ChatGPT работает с файлами проекта. В режиме «Полный доступ» команды выполняются без подтверждения."
          : "ChatGPT can edit workspace files. Full access runs commands without confirmation."}
      </p>
      <label>
        {ru ? "Машина выполнения" : "Machine"}{" "}
        <select
          className="bg-background border rounded px-2 py-1"
          value={hostId}
          onChange={(event) => choose(event.currentTarget.value)}
        >
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>
              {h.name}
            </option>
          ))}
        </select>
      </label>
      {view?.connected && view.email && (
        <strong className="break-all">{view.email}</strong>
      )}
      <div role="status">
        {view
          ? labels[lang][view.phase]
          : hostId
            ? "…"
            : ru
              ? "Выберите машину"
              : "Choose a machine"}
      </div>
      <div className="flex gap-2 items-center flex-wrap">
        {view?.url && (
          <a
            href={view.url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            {ru ? "Открыть ChatGPT в браузере" : "Open ChatGPT in browser"}
          </a>
        )}
        {active ? (
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => void request("cancel", hostId)}
          >
            {ru ? "Отмена" : "Cancel"}
          </Button>
        ) : view?.connected ? (
          <>
            <Button
              disabled={busy}
              onClick={() => void request("models", hostId)}
            >
              {ru ? "Проверить модели" : "Check models"}
            </Button>
            <Button
              disabled={busy}
              variant="outline"
              onClick={() => void request("logout", hostId)}
            >
              {ru ? "Выйти" : "Sign out"}
            </Button>
          </>
        ) : (
          <Button
            disabled={!hostId || busy}
            onClick={() => void request("login", hostId)}
          >
            {ru ? "Получить ссылку для входа" : "Get sign-in link"}
          </Button>
        )}
      </div>
      {view?.models && (
        <p>
          {view.models.join(", ") ||
            (ru ? "Нет доступных моделей" : "No available models")}
        </p>
      )}
    </section>
  );
}
export default definePluginApp((app) => {
  app.slots.settingsSection({ id: "connection", component: Settings });
});
