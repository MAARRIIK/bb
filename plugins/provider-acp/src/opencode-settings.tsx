import { useEffect, useRef, useState } from "react";
import {
  experimental_useInterfaceLanguage,
  useBbNavigate,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { openCodeConnectionContract } from "./opencode-connection.js";

const copy = {
  en: {
    title: "OpenCode",
    intro:
      "OpenCode is a separate ACP provider. Install its CLI on the execution machine, then sign in using OpenCode. Models and agents come from that workspace's OpenCode configuration.",
    machine: "OpenCode machine",
    choose: "Select a machine",
    login: "Sign in to OpenCode",
    docs: "Install OpenCode",
    opened:
      "Native sign-in terminal opened. Credentials stay with OpenCode on this machine. Opening it does not confirm API access or quota.",
    error: "Could not open OpenCode setup. Reopen this page to retry.",
    custom:
      "This provider has custom launch settings. Sign in with its own command and environment.",
    receipt: "Terminal ID",
    refresh: "Refresh model catalog",
    refreshed:
      "Catalog refreshed. A listed model does not confirm authentication or quota.",
  },
  ru: {
    title: "OpenCode",
    intro:
      "OpenCode — отдельный ACP-провайдер. Установите его CLI на машине выполнения и войдите через OpenCode. Модели и агенты берутся из его конфигурации в рабочей папке.",
    machine: "Машина OpenCode",
    choose: "Выберите машину",
    login: "Войти в OpenCode",
    docs: "Установить OpenCode",
    opened:
      "Открыт терминал входа. Учётные данные остаются у OpenCode на этой машине. Открытие терминала не подтверждает доступ к API или квоту.",
    error:
      "Не удалось открыть настройку OpenCode. Откройте страницу заново для повтора.",
    custom:
      "У провайдера свои параметры запуска. Войдите с его собственной командой и окружением.",
    receipt: "ID терминала",
    refresh: "Обновить каталог моделей",
    refreshed:
      "Каталог обновлён. Модель в списке не подтверждает авторизацию или квоту.",
  },
};

export function OpenCodeConnection() {
  const sdk = useSdk();
  const rpc = useRpc<typeof openCodeConnectionContract>();
  const navigate = useBbNavigate();
  const t = copy[experimental_useInterfaceLanguage()];
  const [hosts, setHosts] = useState<{ id: string; name: string }[]>([]);
  const [hostId, setHostId] = useState("");
  const [nativeLaunch, setNativeLaunch] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<
    "opened" | "error" | "refreshed" | null
  >(null);
  useEffect(() => {
    let active = true;
    void Promise.all([sdk.hosts.list(), rpc.call("opencode.setup", {})]).then(
      ([machines, setup]) => {
        if (!active) return;
        setHosts(
          machines
            .filter((host) => host.status === "connected")
            .map(({ id, name }) => ({ id, name })),
        );
        setNativeLaunch(setup.nativeLaunch);
      },
      () => {
        if (active) setFeedback("error");
      },
    );
    return () => {
      active = false;
    };
  }, [sdk, rpc]);
  async function run(action: "login" | "refresh") {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    setReceipt(null);
    try {
      if (action === "refresh") {
        await sdk.providers.models({
          providerId: "acp-opencode",
          hostId,
          preferCached: false,
        });
        setFeedback("refreshed");
      } else {
        const { terminalId } = await rpc.call("opencode.login", { hostId });
        setReceipt(terminalId);
        setFeedback("opened");
        await navigate
          .experimental_openTerminal({ terminalId })
          .catch(() => false);
      }
    } catch {
      setFeedback("error");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <section aria-label={t.title} className="space-y-3 text-sm">
      <h3 className="font-medium">{t.title}</h3>
      <p className="text-muted-foreground">{t.intro}</p>
      <select
        aria-label={t.machine}
        value={hostId}
        disabled={busy}
        className="w-full rounded-md border border-input bg-background px-3 py-2"
        onChange={(event) => {
          setHostId(event.target.value);
          setReceipt(null);
          setFeedback(null);
        }}
      >
        <option value="">{t.choose}</option>
        {hosts.map((host) => (
          <option key={host.id} value={host.id}>
            {host.name}
          </option>
        ))}
      </select>
      {!nativeLaunch ? <p>{t.custom}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={!hostId || busy || !nativeLaunch}
          onClick={() => void run("login")}
        >
          {t.login}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!hostId || busy}
          onClick={() => void run("refresh")}
        >
          {t.refresh}
        </Button>
      </div>
      {feedback ? (
        <p role={feedback === "error" ? "alert" : "status"}>{t[feedback]}</p>
      ) : null}
      {receipt ? (
        <p>
          {t.receipt}: <code>{receipt}</code>
        </p>
      ) : null}
      <a
        className="text-primary underline"
        href="https://opencode.ai/docs/cli/"
        target="_blank"
        rel="noreferrer"
      >
        {t.docs}
      </a>
    </section>
  );
}
