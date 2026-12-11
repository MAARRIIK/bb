import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type {
  IdeSearchResult,
  PortableSnapshot,
  DiagnosticExport,
} from "@bb/sdk";
import { portablePreferencesSchema } from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { Textarea } from "@bb/shared-ui/textarea";
import { sdk } from "@/lib/sdk";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import {
  getThreadRoutePath,
  getProjectComposeRoutePath,
} from "@/lib/route-paths";
import { useOperationLifetime } from "@/lib/use-operation-lifetime";
import { IdeHelper } from "./IdeHelper";
import { useUiPreferences } from "@/hooks/queries/system-queries";
import { useInterfaceTranslation } from "@/lib/interface-language";
import { useAppCommandRunner } from "@/components/commands/AppCommandProvider";
import { buildAppCommandActions } from "@/lib/command-palette/palette-app-commands";
import { rankPaletteActions } from "@/lib/command-palette/palette-ranking";
import { downloadJson as download } from "@/lib/download-json";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function ScopedIdeSearch() {
  const { t } = useInterfaceTranslation();
  const navigate = useNavigate(),
    host = useAppNavigationHost();
  const runner = useAppCommandRunner();
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]),
    [hosts, setHosts] = useState<{ id: string; name: string }[]>([]),
    [environments, setEnvironments] = useState<
      { id: string; name: string | null; branchName: string | null }[]
    >([]),
    [scopeError, setScopeError] = useState("");
  const [projectId, setProject] = useState(""),
    [hostId, setHost] = useState(""),
    [environmentId, setEnvironment] = useState(""),
    [query, setQuery] = useState(""),
    [cursor, setCursor] = useState<string | null>(null);
  const [data, setData] = useState<IdeSearchResult | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const scope = JSON.stringify({
    projectId,
    hostId,
    environmentId,
    query,
    cursor,
  });
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([sdk.projects.list(), sdk.hosts.list()])
      .then(([p, h]) => {
        if (!controller.signal.aborted) {
          setProjects(p);
          setHosts(h);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setScopeError(message(e));
      });
    return () => {
      controller.abort();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    if (projectId && hostId)
      void sdk.environments
        .list({ projectId, hostId, limit: 100 })
        .then((rows) => {
          if (!controller.signal.aborted) setEnvironments(rows);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setScopeError(message(e));
        });
    return () => {
      controller.abort();
    };
  }, [projectId, hostId]);
  const commands =
    query.trim().length < 2
      ? []
      : rankPaletteActions({
          actions: buildAppCommandActions({
            target: null,
            isCommandAvailable: runner.isCommandAvailable,
            dispatch: runner.dispatch,
            shortcuts: new Map(),
          }).map((action) => ({ ...action, title: t(action.title) })),
          query,
          recentIds: [],
        }).slice(0, 20);
  useEffect(() => {
    const controller = new AbortController();
    const abort = new AbortController();
    if (!projectId || !hostId || query.trim().length < 2)
      return () => {
        controller.abort();
        abort.abort();
      };
    const timer = setTimeout(() => {
      setBusy(true);
      void sdk.experimental_ideTools
        .search(
          {
            projectId,
            hostId,
            environmentId: environmentId || null,
            query,
            cursor,
            limit: 20,
          },
          { signal: abort.signal },
        )
        .then((result) => {
          if (!controller.signal.aborted) {
            setData(result);
            setBusy(false);
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted) {
            setError(message(e));
            setBusy(false);
          }
        });
    }, 250);
    return () => {
      controller.abort();
      abort.abort();
      clearTimeout(timer);
    };
  }, [projectId, hostId, environmentId, query, cursor]);
  const edit = (setter: (x: string) => void, value: string) => {
    setData(null);
    setBusy(false);
    setError("");
    setScopeError("");
    setCursor(null);
    setter(value);
  };
  return (
    <section aria-label="Scoped IDE search" className="space-y-3">
      <h2 className="text-base font-medium">Поиск в проекте и машине</h2>
      <p className="text-sm text-muted-foreground">
        По названиям проекта и активных видимых диалогов на выбранной машине.
        Для файлов по имени укажите окружение; максимум 20 файлов на запрос.
        Также доступны до 20 команд приложения. Полнотекстовый поиск истории — в
        палитре команд.
      </p>
      {scopeError && <p role="alert">{scopeError}</p>}
      <label className="block text-sm">
        Проект
        <select
          className="w-full rounded border bg-background p-2"
          aria-label="Search project ID"
          value={projectId}
          onChange={(e) => {
            setEnvironment("");
            setEnvironments([]);
            edit(setProject, e.target.value);
          }}
        >
          <option value="">Выберите проект</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.id}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        Машина
        <select
          className="w-full rounded border bg-background p-2"
          aria-label="Search host ID"
          value={hostId}
          onChange={(e) => {
            setEnvironment("");
            setEnvironments([]);
            edit(setHost, e.target.value);
          }}
        >
          <option value="">Выберите машину</option>
          {hosts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.id}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        Окружение для файлов
        <select
          className="w-full rounded border bg-background p-2"
          aria-label="Search environment ID"
          value={environmentId}
          onChange={(e) => edit(setEnvironment, e.target.value)}
        >
          <option value="">Без поиска файлов</option>
          {environments.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name ?? p.branchName ?? p.id}
            </option>
          ))}
        </select>
      </label>
      <Input
        aria-label="Scoped search query"
        value={query}
        onChange={(e) => edit(setQuery, e.target.value)}
        placeholder="Не меньше двух символов"
      />
      {busy && <p role="status">Поиск…</p>}
      {error && <p role="alert">{error}</p>}
      {commands.length > 0 && (
        <div aria-label="Matching app commands">
          <h3 className="text-sm font-medium">Команды</h3>
          {commands.map((c) => (
            <Button
              variant="ghost"
              className="h-auto max-w-full justify-start whitespace-normal break-all text-left"
              key={c.action.id}
              onClick={() => c.action.run()}
            >
              {c.action.title}
            </Button>
          ))}
        </div>
      )}
      {data && (
        <div key={scope}>
          <p role="status">
            {data.results.length ? "Результаты" : "Ничего не найдено"}
          </p>
          <ul>
            {data.results.map((x) => (
              <li key={x.kind + ":" + x.id}>
                <Button
                  variant="ghost"
                  className="h-auto max-w-full justify-start whitespace-normal break-all text-left"
                  onClick={() => {
                    if (x.kind === "thread")
                      void navigate(
                        getThreadRoutePath({ projectId, threadId: x.id }),
                      );
                    else if (x.kind === "project")
                      void navigate(getProjectComposeRoutePath(x.id), {
                        state: {
                          newEnvironmentHostId: hostId,
                          focusPrompt: true,
                        },
                      });
                    else if (
                      !host.openFilePreview({
                        target: {
                          kind: "workspace",
                          environmentId,
                          path: x.id,
                        },
                        location: null,
                      })
                    )
                      setError("Просмотр файла недоступен на этой поверхности");
                  }}
                >
                  {x.kind} · {x.label}
                </Button>
              </li>
            ))}
          </ul>
          {data.fileStatus === "unavailable" && (
            <p role="alert">
              Файлы недоступны; выдача не расширена на другую машину.
            </p>
          )}
          {data.nextCursor && (
            <Button
              onClick={() => {
                setData(null);
                setBusy(false);
                setError("");
                setCursor(data.nextCursor);
              }}
            >
              Следующая страница диалогов
            </Button>
          )}
          {cursor && (
            <Button
              variant="outline"
              onClick={() => {
                setData(null);
                setBusy(false);
                setError("");
                setCursor(null);
              }}
            >
              Первая страница
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
export function PortableUiSettings() {
  const isAlive = useOperationLifetime();
  const live = useUiPreferences();
  const [snapshot, setSnapshot] = useState<PortableSnapshot | null>(null),
    [draft, setDraft] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false);
  const locked = useRef(false),
    epoch = useRef(0);

  const run = async (operation: () => Promise<PortableSnapshot>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    const ticket = ++epoch.current;
    const current = () => isAlive() && ticket === epoch.current;
    try {
      const result = await operation();
      if (current()) {
        setSnapshot(result);
        setConfirm(false);
      }
    } catch (e) {
      if (current()) setError(message(e));
    }
    if (current()) {
      locked.current = false;
      setBusy(false);
    }
  };
  return (
    <section className="space-y-3" aria-label="Portable UI preferences">
      <h2 className="text-base font-medium">
        Переносимые настройки интерфейса
      </h2>
      <p className="text-sm text-muted-foreground">
        Две настройки ядра: закрепление карточки контекста диалога и уведомления
        об обновлениях provider CLI. Экспорт не содержит историю, проекты,
        идентификаторы аккаунтов или credentials. Сброс затрагивает только эти
        настройки. Оформление и настройки плагинов изменяются в своих панелях.
        Изменения синхронизируются между окнами; конфликт требует обновления.
      </p>
      {live.data && (
        <p
          role="status"
          aria-label="Live core UI preferences"
          className="text-sm"
        >
          Карточка контекста:{" "}
          {live.data.preferences["threadContextCard.pinned"].value
            ? "закреплена"
            : "не закреплена"}
          . Уведомления об обновлениях CLI:{" "}
          {live.data.preferences["sidebar.updates.providerCli"].value
            ? "включены"
            : "выключены"}
          .
        </p>
      )}
      <Button
        disabled={busy}
        onClick={() =>
          void run(() => sdk.experimental_ideTools.preferencesExport())
        }
      >
        Обновить настройки
      </Button>
      {snapshot && (
        <>
          <pre className="overflow-auto text-sm">
            {JSON.stringify(snapshot.document, null, 2)}
          </pre>
          <Button
            onClick={() =>
              download("ide-ui-preferences-v1.json", snapshot.document)
            }
          >
            Экспортировать настройки
          </Button>
          <Textarea
            aria-label="Import UI preferences JSON"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button
            disabled={busy || !draft}
            onClick={() =>
              void run(() =>
                sdk.experimental_ideTools.preferencesApply({
                  document: portablePreferencesSchema.parse(JSON.parse(draft)),
                  expectedRevisions: snapshot.revisions,
                }),
              )
            }
          >
            Проверить и применить импорт
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setConfirm(true)}
          >
            Сбросить переносимые настройки
          </Button>
          {confirm && (
            <div role="group" aria-label="Confirm UI reset">
              <p>Сбросить две настройки ядра? История и аккаунты сохранятся.</p>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    sdk.experimental_ideTools.preferencesReset({
                      expectedRevisions: snapshot.revisions,
                    }),
                  )
                }
              >
                Подтвердить сброс интерфейса
              </Button>
              <Button variant="outline" onClick={() => setConfirm(false)}>
                Отмена сброса
              </Button>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function IdeDiagnostics() {
  const isAlive = useOperationLifetime();
  const [threadId, setThread] = useState(""),
    [data, setData] = useState<DiagnosticExport | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const epoch = useRef(0);

  const load = async () => {
    const ticket = ++epoch.current;
    const current = () => isAlive() && ticket === epoch.current;
    setBusy(true);
    setData(null);
    setError("");
    try {
      const result = await sdk.experimental_ideTools.diagnostics({ threadId });
      if (current()) setData(result);
    } catch (e) {
      if (current()) setError(message(e));
    }
    if (current()) setBusy(false);
  };
  return (
    <section className="space-y-3" aria-label="IDE diagnostics">
      <h2 className="text-base font-medium">Диагностика и безопасный export</h2>
      <p className="text-sm text-muted-foreground">
        Сохранённое состояние выбранного диалога и request/execution IDs, до 20
        последних записей. Это не проверка живого vendor-аккаунта. Дата
        формирования export отделена от времени наблюдения источника. Приватный
        текст и raw errors исключены до формирования JSON.
      </p>
      <Input
        aria-label="Diagnostic thread ID"
        value={threadId}
        onChange={(e) => {
          epoch.current++;
          setData(null);
          setBusy(false);
          setThread(e.target.value);
        }}
      />
      <Button disabled={busy || !threadId} onClick={() => void load()}>
        Прочитать диагностику
      </Button>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-sm">
            {JSON.stringify(data, null, 2)}
          </pre>
          <Button onClick={() => download("ide-diagnostics-v1.json", data)}>
            Экспортировать диагностику
          </Button>
        </>
      )}
    </section>
  );
}
export function IdeToolsSettings() {
  return (
    <div className="space-y-8">
      <IdeHelper />
      <ScopedIdeSearch />
      <PortableUiSettings />
      <IdeDiagnostics />
    </div>
  );
}
