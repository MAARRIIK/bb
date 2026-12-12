import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { AutomationLifecycleControl } from "./detail-view";
import {
  automationProblemLabel,
  type AutomationCollectionMode,
} from "./overview-view";
import {
  formatAutomationTrigger,
  getOneShotLifecycle,
  oneShotLifecycleAllowsToggle,
} from "./lib/format-schedule";
import type {
  AutomationResponse,
  AutomationsOverviewResponse,
} from "./src/rpc-types";
import "./workspace.css";
import { automationErrorMessage } from "./metadata";

type Route = { projectId: string; automationId: string };
export function WorkspaceAutomationOverview({
  entries,
  error,
  onRetry,
  onEditTeam,
  onOpenDetail,
  onEnabledChange,
  onRunNow,
  onCreate,
  assignedTeamNames,
  onModeChange,
  ru,
}: {
  entries: AutomationsOverviewResponse["automations"] | null;
  error: string | null;
  onRetry: () => void;
  onEditTeam?: (target: AutomationResponse) => void;
  onOpenDetail: (route: Route, options?: { editing?: boolean }) => void;
  onEnabledChange: (enabled: boolean, route: Route) => Promise<void>;
  onRunNow: (route: Route) => Promise<void>;
  onCreate: () => void;
  assignedTeamNames: ReadonlyMap<string, string>;
  onModeChange: (mode: AutomationCollectionMode) => void;
  ru: boolean;
}) {
  return (
    <section className="automation-workspace">
      <header className="automation-workspace-heading">
        <div>
          <h1>{ru ? "Автоматизации" : "Automations"}</h1>
          <p>
            {ru
              ? "Сохранённые задания и ручной запуск."
              : "Saved tasks and manual runs."}
          </p>
        </div>
        <button
          type="button"
          className="automation-workspace-primary"
          onClick={onCreate}
        >
          {ru ? "＋ Создать" : "+ Create"}
        </button>
      </header>
      {entries === null ? (
        error ? (
          <div role="alert">
            <p>{error}</p>
            <Button onClick={onRetry}>{ru ? "Повторить" : "Retry"}</Button>
          </div>
        ) : (
          <p role="status">{ru ? "Загрузка заданий…" : "Loading tasks…"}</p>
        )
      ) : entries.length === 0 ? (
        <div className="automation-workspace-empty">
          <Icon name="DateTime" className="size-6" />
          <p>{ru ? "Сохранённых заданий пока нет." : "No saved tasks yet."}</p>
          <Button variant="outline" onClick={onCreate}>
            {ru ? "Создать автоматизацию" : "Create automation"}
          </Button>
        </div>
      ) : (
        entries.map(({ automation, project }) =>
          "problem" in automation ? (
            <article key={automation.id} className="automation-workspace-row">
              <Icon name="AlertCircle" className="size-5" />
              <div>
                <h2>{automation.name}</h2>
                <p>{automationProblemLabel(automation)}</p>
              </div>
              <Button
                variant="outline"
                onClick={() =>
                  onOpenDetail(
                    { projectId: project.id, automationId: automation.id },
                    { editing: true },
                  )
                }
              >
                {ru ? "Исправить" : "Repair"}
              </Button>
            </article>
          ) : (
            <WorkspaceAutomationRow
              key={automation.id}
              automation={automation}
              projectName={project.name}
              assignedTeamName={assignedTeamNames.get(automation.id)}
              ru={ru}
              onEditTeam={onEditTeam}
              onOpenDetail={onOpenDetail}
              onEnabledChange={onEnabledChange}
              onRunNow={onRunNow}
            />
          ),
        )
      )}
      <footer className="automation-workspace-footer">
        <p>
          {ru
            ? "Расписание запускает сохранённое задание. Проверьте проект, исполнителя и права перед включением."
            : "Schedules execute saved tasks. Check project, executor and permissions before enabling."}
        </p>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onModeChange("browse")}
        >
          {ru ? "Шаблоны заданий" : "Task templates"}
        </Button>
      </footer>
    </section>
  );
}

function WorkspaceAutomationRow({
  automation,
  projectName,
  assignedTeamName,
  ru,
  onEditTeam,
  onOpenDetail,
  onEnabledChange,
  onRunNow,
}: {
  automation: AutomationResponse;
  projectName: string;
  assignedTeamName: string | undefined;
  ru: boolean;
  onEditTeam?: (target: AutomationResponse) => void;
  onOpenDetail: (route: Route, options?: { editing?: boolean }) => void;
  onEnabledChange: (enabled: boolean, route: Route) => Promise<void>;
  onRunNow: (route: Route) => Promise<void>;
}) {
  const [togglePending, setTogglePending] = useState(false);
  const [runPending, setRunPending] = useState(false);
  const route = {
    projectId: automation.projectId,
    automationId: automation.id,
  };
  const errorMessage = automationErrorMessage(automation);
  const locked =
    automation.trigger.triggerType === "manual" ||
    !oneShotLifecycleAllowsToggle(
      getOneShotLifecycle({
        enabled: automation.enabled,
        trigger: automation.trigger,
        runCount: automation.runCount,
        lastRunStatus: automation.lastRunStatus,
      }),
    );
  return (
    <article className="automation-workspace-row">
      <Icon name="DateTime" className="size-5" />
      <div>
        <h2>
          <button
            className="text-left hover:underline"
            type="button"
            onClick={() => onOpenDetail(route)}
          >
            {automation.name}
          </button>
        </h2>
        <p>
          {formatAutomationTrigger(automation.trigger, ru ? "ru" : "en")} ·{" "}
          {automation.execution.mode === "agent" && automation.execution.team
            ? (assignedTeamName ??
              (ru ? "Команда недоступна" : "Team unavailable"))
            : projectName}
        </p>
        {errorMessage ? (
          <p role="status" className="text-destructive">
            {errorMessage}
          </p>
        ) : null}
      </div>
      <AutomationLifecycleControl
        checked={automation.enabled && !locked}
        disabled={locked || togglePending}
        disabledReason={
          automation.trigger.triggerType === "manual"
            ? ru
              ? "Для включения задайте расписание."
              : "Set a schedule to enable."
            : locked
              ? ru
                ? "Однократное задание уже завершено или срок пропущен. Измените расписание."
                : "One-time task completed or expired. Edit its schedule."
              : undefined
        }
        label={(ru ? "Включить " : "Enable ") + automation.name}
        onCheckedChange={(enabled) => {
          setTogglePending(true);
          void onEnabledChange(enabled, route).finally(() =>
            setTogglePending(false),
          );
        }}
      />
      <button
        type="button"
        className="automation-workspace-outline"
        disabled={runPending || automation.lastRunStatus === "running"}
        onClick={() => {
          setRunPending(true);
          void onRunNow(route).finally(() => setRunPending(false));
        }}
      >
        {ru ? "Запустить" : "Run"}
      </button>
      <button
        type="button"
        className="automation-workspace-plain"
        onClick={() =>
          onEditTeam &&
          automation.execution.mode === "agent" &&
          automation.execution.team &&
          automation.trigger.triggerType !== "once"
            ? onEditTeam(automation)
            : onOpenDetail(route, { editing: true })
        }
      >
        {ru ? "Изменить" : "Edit"}
      </button>
    </article>
  );
}
