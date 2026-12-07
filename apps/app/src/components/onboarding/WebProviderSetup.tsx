import { useEffect, useRef, useState } from "react";
import type { BbDesktopBrowserTarget } from "@bb/desktop-contract";
import { Button } from "@bb/shared-ui/button";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { BrowserTabContent } from "@/components/secondary-panel/BrowserTabContent";
import { destroyPersistedBrowserView } from "@/components/secondary-panel/browserViewVisibilityCoordinator";
import { getDesktopBrowserApi } from "@/lib/bb-desktop";
import { useInterfaceTranslation } from "@/lib/interface-language";
import { sdk } from "@/lib/sdk";
import { WEB_PROVIDER_OPTIONS } from "@/lib/web-provider-options";

type SetupProps = { hostId: string | null; hostConnected: boolean };
type BrowserWindowOption = {
  instanceId: string;
  generation: string;
  hostId: string;
  label: string;
};
type WindowOptions =
  | { status: "loading" | "error"; instances: readonly BrowserWindowOption[] }
  | { status: "ready"; instances: readonly BrowserWindowOption[] };
type SetupView = {
  tabId: string;
  ownerId: string;
  url: string;
  target: BbDesktopBrowserTarget;
  browser: NonNullable<ReturnType<typeof getDesktopBrowserApi>>;
};

type NativeSetupTarget =
  | ({ status: "ready" } & Pick<SetupView, "browser" | "target" | "ownerId">)
  | { status: "unavailable" }
  | { status: "error" };

async function readNativeSetupTarget(): Promise<NativeSetupTarget> {
  try {
    const browser = getDesktopBrowserApi();
    if (browser === null || browser.getTarget === undefined)
      return { status: "unavailable" };
    const target = await browser.getTarget();
    if (target === null) return { status: "unavailable" };
    return {
      status: "ready",
      browser,
      target,
      ownerId: "web-setup:" + crypto.randomUUID(),
    };
  } catch {
    return { status: "error" };
  }
}

export function WebProviderSetup(props: SetupProps) {
  return (
    <WebProviderSetupScope
      key={JSON.stringify([props.hostId, props.hostConnected])}
      {...props}
    />
  );
}

function WebProviderSetupScope({ hostId, hostConnected }: SetupProps) {
  const { t } = useInterfaceTranslation();
  const available = hostId !== null && hostConnected;
  const [windows, setWindowOptions] = useState<WindowOptions>({
    status: available ? "loading" : "ready",
    instances: [],
  });
  const [retry, setRetry] = useState(0);
  const [instanceId, setInstanceId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState<SetupView | null>(null);
  const attempt = useRef({ value: 0 });
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    const pending = attempt.current;
    return () => {
      active.current = false;
      pending.value++;
    };
  }, []);
  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    void sdk.experimental_desktopBrowsers.listInstances({ hostId }).then(
      (result) => {
        if (!cancelled)
          setWindowOptions({
            status: "ready",
            instances: result.instances.filter(
              (instance) => instance.hostId === hostId,
            ),
          });
      },
      () => {
        if (!cancelled) setWindowOptions({ status: "error", instances: [] });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [available, hostId, retry]);
  useEffect(() => {
    if (view === null) return;
    return () =>
      destroyPersistedBrowserView({
        desktopBrowser: view.browser,
        tabId: view.tabId,
      });
  }, [view]);
  const close = () => {
    attempt.current.value++;
    setBusy(false);
    setView(null);
    setError("");
  };
  const open = async (url: string) => {
    const selected = windows.instances.find(
      (instance) =>
        instance.instanceId === instanceId && instance.hostId === hostId,
    );
    if (!available || !selected || busy || view !== null) return;
    const ticket = ++attempt.current.value;
    setBusy(true);
    setError("");
    const binding = await readNativeSetupTarget();
    if (!active.current || ticket !== attempt.current.value) return;
    if (binding.status === "error") {
      setError(t("Could not open the selected window."));
    } else if (binding.status === "unavailable") {
      setError(t("Open setup in the selected AI IDE window to sign in there."));
    } else {
      const { browser, target, ownerId } = binding;
      if (
        target.hostId !== selected.hostId ||
        target.instanceId !== selected.instanceId ||
        target.generation !== selected.generation
      ) {
        setError(
          t("Open setup in the selected AI IDE window to sign in there."),
        );
      } else {
        setView({ tabId: "browser:" + ownerId, ownerId, url, target, browser });
      }
    }
    if (active.current && ticket === attempt.current.value) setBusy(false);
  };
  return (
    <section
      className="space-y-3 border-t border-border pt-5"
      aria-label={t("WEB (priority for free models)")}
      onKeyDown={(event) => {
        if (isNonImeKey(event, "Escape") && (busy || view !== null)) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <h3 className="text-sm font-semibold">
        {t("WEB (priority for free models)")}
      </h3>
      <p className="text-sm text-muted-foreground">
        {t(
          "Set up website sign-in independently from CLI. Sign in manually in the selected AI IDE window. AI IDE windows share website sessions; access and free quota are not verified.",
        )}
      </p>
      <select
        aria-label={t("AI IDE window")}
        className="w-full rounded-md border bg-background p-2 text-sm"
        disabled={
          !available || busy || view !== null || windows.status !== "ready"
        }
        value={instanceId}
        onChange={(event) => setInstanceId(event.target.value)}
      >
        <option value="">{t("Choose an AI IDE window")}</option>
        {windows.instances.map((instance) => (
          <option key={instance.instanceId} value={instance.instanceId}>
            {instance.label}
          </option>
        ))}
      </select>
      {!available ? (
        <p role="status">{t("Connect the selected computer to set up WEB.")}</p>
      ) : null}
      {windows.status === "loading" ? (
        <p role="status">{t("Loading AI IDE windows…")}</p>
      ) : null}
      {available &&
      windows.status === "ready" &&
      windows.instances.length === 0 ? (
        <p role="status">
          {t("No AI IDE windows are available on this computer.")}
        </p>
      ) : null}
      {windows.status === "error" ? (
        <div role="alert">
          <p>{t("Could not load AI IDE windows.")}</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setWindowOptions({ status: "loading", instances: [] });
              setRetry((value) => value + 1);
            }}
          >
            {t("Retry")}
          </Button>
        </div>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2">
        {WEB_PROVIDER_OPTIONS.map((provider) => (
          <Button
            key={provider.id}
            type="button"
            variant="outline"
            disabled={
              !available ||
              busy ||
              view !== null ||
              !instanceId ||
              windows.status !== "ready"
            }
            onClick={() => void open(provider.url)}
          >
            {provider.label} · {t("Sign in on the website")}
          </Button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {busy || view !== null ? (
        <Button type="button" variant="ghost" onClick={close}>
          {t(busy ? "Cancel web sign-in" : "Finish web sign-in")}
        </Button>
      ) : null}
      {view ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {t(
              "Complete CAPTCHA, MFA or email verification yourself. This setup tab is never an agent conversation.",
            )}
          </p>
          <div
            className="h-[min(32rem,60dvh)] overflow-hidden rounded-lg border"
            data-web-setup-browser
          >
            <BrowserTabContent
              persistHistory={false}
              key={view.tabId}
              tabId={view.tabId}
              threadId={view.ownerId}
              initialUrl={view.url}
              desktopTarget={view.target}
              addressFocusRequest={null}
              canShowNativeBrowserView
              visibilityCoordinator={null}
              environmentId={null}
              onUpdate={() => {}}
              onOpenInNewTab={null}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}
