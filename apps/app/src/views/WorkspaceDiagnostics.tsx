import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { Button } from "@bb/shared-ui/button";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { IdeDiagnostics } from "@/components/settings/IdeToolsSettings";
import { workspaceProviderLabel } from "./workspace-provider-label";

export function WorkspaceDiagnostics({ ru }: { ru: boolean }) {
  const providers = useSystemProviders();
  const navigate = useNavigate();
  const [exporting, setExporting] = useState(false);
  return (
    <section className="workspace-diagnostics">
      <header className="workspace-page-heading">
        <div>
          <h1 className="text-2xl">{ru ? "Диагностика" : "Diagnostics"}</h1>
          <p>
            {ru
              ? "Подключения, профили и готовность команд."
              : "Connections, profiles and team readiness."}
          </p>
        </div>
        <div className="workspace-heading-actions">
          <button
            type="button"
            className="workspace-outline"
            onClick={() => setExporting(true)}
          >
            {ru ? "Экспортировать" : "Export"}
          </button>
          <button
            type="button"
            className="workspace-primary"
            disabled={providers.isFetching}
            onClick={() => void providers.refetch()}
          >
            {ru ? "Проверить всё" : "Check all"}
          </button>
        </div>
      </header>
      <div className="workspace-status-list">
        {providers.isPending ? (
          <p role="status">
            {ru ? "Загрузка подключений…" : "Loading connections…"}
          </p>
        ) : providers.isError ? (
          <p role="alert">
            {ru
              ? "Каталог подключений недоступен. Повторите проверку."
              : "Connection catalog unavailable. Retry the check."}
          </p>
        ) : providers.data?.length === 0 ? (
          <p>
            {ru ? "Нет подключённых провайдеров." : "No connected providers."}
          </p>
        ) : (
          providers.data?.map((provider) => (
            <article key={provider.id} className="workspace-status-card">
              <i aria-hidden="true" data-available={provider.available} />
              <div>
                <h2 className="text-base">
                  {workspaceProviderLabel(provider.displayName)}
                </h2>
                <p>
                  {provider.available
                    ? ru
                      ? "Провайдер доступен · состояние входа не проверялось"
                      : "Provider available · sign-in not checked"
                    : ru
                      ? "Провайдер недоступен"
                      : "Provider unavailable"}
                </p>
              </div>
              <button
                type="button"
                className="workspace-outline"
                onClick={() =>
                  navigate(
                    "/workspace/models?provider=" +
                      encodeURIComponent(provider.id),
                  )
                }
              >
                {ru ? "Открыть" : "Open"}
              </button>
            </article>
          ))
        )}
        <p className="workspace-panel-note">
          {ru
            ? "Показан каталог подключений IDE. Живые аккаунты и запуск моделей здесь не проверяются."
            : "IDE connection catalog. Live accounts and model inference are not checked here."}
        </p>
      </div>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={exporting}
        onOpenChange={setExporting}
        srLabel={ru ? "Экспорт диагностики" : "Diagnostic export"}
        contentClassName="mx-auto max-w-3xl"
      >
        <div className="space-y-6 p-6">
          <IdeDiagnostics />
          <Button variant="outline" onClick={() => setExporting(false)}>
            {ru ? "Закрыть" : "Close"}
          </Button>
        </div>
      </PersistentResponsiveDrawerShell>
    </section>
  );
}
