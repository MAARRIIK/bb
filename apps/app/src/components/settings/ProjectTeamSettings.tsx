import { supportsTeamChatDefinition } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { ProjectTeamCreator } from "./ProjectTeamCreator";
import { ProjectTeamEditor } from "./ProjectTeamEditor";
import { useInterfaceTranslation } from "@/lib/interface-language";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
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

export function ProjectTeamSettings({
  projectId,
  workspace = false,
}: {
  projectId: string;
  workspace?: boolean;
}) {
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
  const [archiving, setArchiving] = useState<{
    teamId: string;
    revision: number;
  } | null>(null);
  const queryClient = useQueryClient();
  const archive = useMutation({
    mutationFn: ({ teamId, revision }: { teamId: string; revision: number }) =>
      sdk.experimental_agentTeams.archive({
        projectId,
        teamId,
        expectedRevision: revision,
      }),
    onSuccess: async () => {
      setArchiving(null);
      await invalidateProjectAgentTeamQueries(queryClient, projectId);
    },
    onError: (failure) => {
      setError(
        getMutationErrorMessage({
          error: failure,
          fallbackMessage: "Could not archive team.",
        }),
      );
      void query.refetch();
    },
    meta: { showErrorToast: false },
  });
  const configuration = query.data;
  const options: PickerOption<string>[] = [
    { value: "", label: t("No team") },
    ...(configuration?.teams ?? []).map((team) => ({
      value: team.id,
      label: supportsTeamChatDefinition(team)
        ? team.name
        : team.name + " · " + t("Graph draft: execution unavailable"),
      disabled: !supportsTeamChatDefinition(team),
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
      {configuration?.binding?.teamId ? (
        <p className="text-sm text-muted-foreground">
          {t("Detach a team before archiving it.")}
        </p>
      ) : null}
      <div className={workspace ? "grid gap-4 md:grid-cols-2" : "space-y-4"}>
        {configuration?.teams.map((team) => (
          <div
            key={team.id}
            className={
              workspace
                ? "flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-5"
                : "flex flex-wrap items-center gap-3"
            }
          >
            <div className="min-w-0 flex-1">
              <span className="text-sm font-medium">{team.name}</span>
              {workspace ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {team.roles.length} · {t("Roles")} · v{team.revision} ·{" "}
                  {supportsTeamChatDefinition(team)
                    ? "execution" in team
                      ? t("Graph")
                      : t("Manual")
                    : t("Graph draft: execution unavailable")}
                </p>
              ) : null}
            </div>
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
            {archiving?.teamId === team.id ? (
              <div className="space-y-2 text-sm">
                <p>
                  {t("Archive this team? Accepted work and history are kept.")}
                </p>
                <Button
                  disabled={archive.isPending}
                  onClick={() => archive.mutate(archiving)}
                >
                  {t("Confirm archive")}
                </Button>
                <Button
                  variant="ghost"
                  disabled={archive.isPending}
                  onClick={() => setArchiving(null)}
                >
                  {t("Cancel")}
                </Button>
              </div>
            ) : (
              <Button
                variant="outline"
                disabled={
                  archive.isPending ||
                  configure.isPending ||
                  configuration?.binding?.teamId === team.id
                }
                onClick={() => {
                  setError(null);
                  setArchiving({ teamId: team.id, revision: team.revision });
                }}
              >
                {t("Archive")}
              </Button>
            )}
          </div>
        ))}
      </div>
      {editing === null ? null : (
        <ProjectTeamEditor
          team={editing}
          open={editorOpen}
          session={editorSession}
          inline={workspace}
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
