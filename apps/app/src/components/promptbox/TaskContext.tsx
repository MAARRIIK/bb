import { useState, type ReactNode } from "react";
import { supportsTeamChatDefinition } from "@bb/domain";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import {
  useProjectAgentTeams,
  useConfigureProjectAgentTeam,
} from "@/hooks/queries/agent-team-queries";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { Button } from "@bb/shared-ui/button";

export function TaskContextCell({
  icon,
  label,
  children,
  note,
}: {
  icon: IconName;
  label: string;
  children: ReactNode;
  note?: string;
}) {
  return (
    <div data-task-context-cell="" className="min-w-0 space-y-1">
      <span data-task-context-icon="" className="mb-2 inline-flex">
        <Icon name={icon} className="size-5 text-muted-foreground" />
      </span>
      <div
        data-task-context-label=""
        className="text-2xs uppercase tracking-wide text-muted-foreground"
      >
        {label}
      </div>
      <div className="min-w-0 text-sm [&_button]:max-w-full [&_button]:justify-start [&_button]:px-0 [&_button]:text-sm [&_button]:font-medium">
        {children}
      </div>
      {note ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{note}</p>
      ) : null}
    </div>
  );
}

export function TaskDestination({
  name,
  disabled,
  projectId,
  ru,
}: {
  name: string | undefined;
  disabled: boolean;
  projectId: string | null;
  ru: boolean;
}) {
  if (projectId === null)
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled
        aria-label={ru ? "Выбрать команду проекта" : "Choose project team"}
      >
        {ru ? "Один агент" : "Single agent"}
        <Icon name="ChevronDown" className="ml-1 size-3" />
      </Button>
    );
  return (
    <ProjectDestination
      projectId={projectId}
      name={name}
      disabled={disabled}
      ru={ru}
    />
  );
}

function ProjectDestination({
  projectId,
  disabled,
  name,
  ru,
}: {
  projectId: string;
  disabled: boolean;
  name: string | undefined;
  ru: boolean;
}) {
  const query = useProjectAgentTeams(projectId);
  const configure = useConfigureProjectAgentTeam(projectId);
  const [error, setError] = useState<string | null>(null);
  const value = query.data?.binding?.teamId ?? "";
  const options = [
    { value: "", label: ru ? "Один агент" : "Single agent" },
    ...(query.data?.teams ?? []).map((team) => ({
      value: team.id,
      label: team.name,
      disabled: !supportsTeamChatDefinition(team),
    })),
  ];
  if (value && !options.some((option) => option.value === value))
    options.push({
      value,
      label: name ?? (ru ? "Команда недоступна" : "Unavailable team"),
      disabled: true,
    });
  const change = async (teamId: string) => {
    if (!query.data) return;
    setError(null);
    const request = {
      teamId: teamId || null,
      expectedRevision: query.data.binding?.revision ?? null,
      expectedTeamRevision:
        query.data.teams.find((team) => team.id === teamId)?.revision ?? null,
    };
    const fallbackMessage = ru
      ? "Не удалось выбрать команду."
      : "Could not choose team.";
    try {
      await configure.mutateAsync(request);
    } catch (failure) {
      setError(
        getMutationErrorMessage({
          error: failure,
          fallbackMessage,
        }),
      );
      void query.refetch();
    }
  };
  return (
    <>
      <OptionPicker
        label={ru ? "Выбрать команду проекта" : "Choose project team"}
        value={value}
        options={options}
        disabled={
          disabled ||
          query.data === undefined ||
          query.isError ||
          configure.isPending
        }
        onChange={(teamId) => void change(teamId)}
      />
      {error || query.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {error ?? (ru ? "Команды недоступны" : "Teams unavailable")}
        </p>
      ) : null}
    </>
  );
}
