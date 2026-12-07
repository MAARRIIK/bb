import { Button } from "@bb/shared-ui/button";
import { ProjectTeamCreator } from "./ProjectTeamCreator";
import { ProjectTeamEditor } from "./ProjectTeamEditor";
import { useInterfaceTranslation } from "@/lib/interface-language";
import { useState } from "react";
import {
  OptionPicker,
  type PickerOption,
} from "@/components/pickers/OptionPicker";
import { SettingsRow, SettingsSection } from "@/components/ui/settings-section";
import {
  useConfigureProjectAgentTeam,
  useProjectAgentTeams,
} from "@/hooks/queries/agent-team-queries";
import { getMutationErrorMessage } from "@/lib/mutation-errors";

export function ProjectTeamSettings({ projectId }: { projectId: string }) {
  const { t } = useInterfaceTranslation();
  const query = useProjectAgentTeams(projectId);
  const configure = useConfigureProjectAgentTeam(projectId);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<
    NonNullable<typeof query.data>["teams"][number] | null
  >(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorSession, setEditorSession] = useState(0);
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [creatorSession, setCreatorSession] = useState(0);
  const configuration = query.data;
  const options: PickerOption<string>[] = [
    { value: "", label: t("No team") },
    ...(configuration?.teams ?? []).map((team) => ({
      value: team.id,
      label: team.name,
    })),
  ];
  const unavailableTeamId = configuration?.binding?.teamId;
  if (
    unavailableTeamId != null &&
    !configuration?.teams.some((team) => team.id === unavailableTeamId)
  )
    options.push({
      value: unavailableTeamId,
      label: t("Unavailable team"),
      disabled: true,
    });
  const changeTeam = async (teamId: string) => {
    if (configuration === undefined) return;
    setError(null);
    const team = configuration.teams.find(
      (candidate) => candidate.id === teamId,
    );
    const request = {
      teamId: teamId || null,
      expectedRevision: configuration.binding?.revision ?? null,
      expectedTeamRevision: team?.revision ?? null,
    };
    try {
      await configure.mutateAsync(request);
    } catch (failure) {
      setError(
        getMutationErrorMessage({
          error: failure,
          fallbackMessage: "Failed to update project team.",
        }),
      );
      await query.refetch();
    }
  };
  return (
    <SettingsSection
      title={t("Project team")}
      description={t(
        "New messages go to this team. Already accepted work keeps its original team settings.",
      )}
    >
      <SettingsRow>
        <span className="min-w-0 flex-1 text-sm">{t("Chat destination")}</span>
        <OptionPicker
          label={t("Project team")}
          value={configuration?.binding?.teamId ?? ""}
          options={options}
          disabled={configuration === undefined || configure.isPending}
          onChange={(teamId) => void changeTeam(teamId)}
        />
      </SettingsRow>
      <SettingsRow>
        <span className="min-w-0 flex-1 text-sm">{t("New team")}</span>
        <Button
          variant="outline"
          disabled={configuration === undefined || configure.isPending}
          onClick={() => {
            setCreatorSession((value) => value + 1);
            setCreatorOpen(true);
          }}
        >
          {t("Create team")}
        </Button>
      </SettingsRow>
      {creatorSession > 0 ? (
        <ProjectTeamCreator
          projectId={projectId}
          open={creatorOpen}
          session={creatorSession}
          onClose={() => setCreatorOpen(false)}
        />
      ) : null}
      {query.isError || error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error === null ? t("Could not load project teams.") : t(error)}
        </p>
      ) : null}
      {configuration?.teams.map((team) => (
        <SettingsRow key={team.id}>
          <span className="min-w-0 flex-1 text-sm">{team.name}</span>
          <Button
            variant="outline"
            onClick={() => {
              setEditing(team);
              setEditorSession((value) => value + 1);
              setEditorOpen(true);
            }}
          >
            {t("Edit")}
          </Button>
        </SettingsRow>
      ))}
      {editing === null ? null : (
        <ProjectTeamEditor
          team={editing}
          open={editorOpen}
          session={editorSession}
          onClose={() => setEditorOpen(false)}
        />
      )}
      {configuration !== undefined && configuration.teams.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t(
            "Create a team to attach it here. You can also use bb project team save.",
          )}
        </p>
      ) : null}
    </SettingsSection>
  );
}
