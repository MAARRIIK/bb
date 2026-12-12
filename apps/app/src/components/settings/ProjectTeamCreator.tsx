import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  agentTeamDefinitionSchema,
  permissionModeRank,
  type AgentTeamDefinition,
  type PermissionMode,
} from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { Textarea } from "@bb/shared-ui/textarea";
import {
  PersistentResponsiveDrawerShell,
  useResponsiveDrawerRealization,
} from "@bb/shared-ui/responsive-overlay";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { useHosts } from "@/hooks/queries/host-queries";
import {
  useSystemProviders,
  useSystemExecutionOptions,
} from "@/hooks/queries/system-queries";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
import {
  useInterfaceTranslation,
  useResolvedInterfaceLanguage,
} from "@/lib/interface-language";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { PERMISSION_MODE_OPTIONS } from "@/lib/permission-mode-options";
import { sdk } from "@/lib/sdk";
import { ProjectTeamCreatorTemplate } from "./ProjectTeamCreatorTemplate";

export function ProjectTeamCreator({
  projectId,
  projectName,
  onCreated,
  open,
  session,
  onClose,
}: {
  projectId: string;
  projectName?: string;
  onCreated?: (team: AgentTeamDefinition) => void;
  open: boolean;
  session: number;
  onClose: () => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const { isContentRealized } = useResponsiveDrawerRealization({ open });
  const [pending, setPending] = useState(false);
  const withTemplates = projectName !== undefined || onCreated !== undefined;
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      srLabel={
        withTemplates
          ? ru
            ? "Новая команда"
            : "New team"
          : ru
            ? "Создать команду"
            : "Create team"
      }
      contentClassName={
        withTemplates
          ? "workspace-account-dialog-shell mx-auto md:max-h-[calc(100dvh-4rem)] shadow-2xl"
          : "mx-auto max-w-3xl"
      }
    >
      {isContentRealized && withTemplates ? (
        <ProjectTeamCreatorTemplate
          key={session}
          projectId={projectId}
          projectName={projectName ?? projectId}
          onCreated={onCreated}
          onClose={onClose}
          onPendingChange={setPending}
        />
      ) : isContentRealized ? (
        <ProjectTeamCreatorForm
          key={session}
          projectId={projectId}
          onClose={onClose}
          onPendingChange={setPending}
        />
      ) : null}
    </PersistentResponsiveDrawerShell>
  );
}

function ProjectTeamCreatorForm({
  projectId,
  onClose,
  onPendingChange,
}: {
  projectId: string;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const { t } = useInterfaceTranslation();
  const queryClient = useQueryClient();
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const [rules, setRules] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [hostId, setHostId] = useState("");
  const [providerId, setProviderId] = useState("");
  const [modelId, setModelId] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [permission, setPermission] = useState<PermissionMode | "">("");
  const [error, setError] = useState<string | null>(null);
  const hosts = useHosts();
  const host = hosts.data?.find(
    (item) => item.id === hostId && item.status === "connected",
  );
  const providers = useSystemProviders(
    hostId ? { hostId, enabled: host !== undefined } : { enabled: false },
  );
  const provider =
    !providers.isPlaceholderData && !providers.isError
      ? providers.data?.find((item) => item.id === providerId && item.available)
      : undefined;
  const catalog = useSystemExecutionOptions({
    hostId: hostId || undefined,
    providerId: providerId || undefined,
    projectId,
    enabled: host !== undefined && provider !== undefined,
  });
  const catalogReady =
    host !== undefined &&
    provider !== undefined &&
    !catalog.isPlaceholderData &&
    !catalog.isFetching &&
    !catalog.isError &&
    catalog.data?.modelLoadError === null &&
    catalog.data.providers.some(
      (item) => item.id === providerId && item.available,
    );
  const models = catalogReady ? (catalog.data?.models ?? []) : [];
  const model = models.find((item) => item.id === modelId);
  const efforts = model?.supportedReasoningEfforts.length
    ? model.supportedReasoningEfforts.map((item) => ({
        value: item.reasoningEffort,
        label: item.label ?? item.reasoningEffort,
      }))
    : model
      ? [
          {
            value: model.defaultReasoningEffort,
            label: model.defaultReasoningEffort,
          },
        ]
      : [];
  const permissions = catalogReady
    ? (provider?.capabilities.permissionModes.filter(
        (mode) =>
          permissionModeRank(mode) <=
          permissionModeRank(catalog.data!.permissionCeiling),
      ) ?? [])
    : [];
  const valid =
    name.trim().length > 0 &&
    model !== undefined &&
    efforts.some((item) => item.value === reasoning) &&
    permission !== "" &&
    permissions.includes(permission) &&
    !hosts.isError &&
    !providers.isFetching;
  const save = useMutation({
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    mutationFn: async () => {
      if (!valid || !model)
        throw new Error(
          ru ? "Проверьте настройки команды." : "Check the team settings.",
        );
      const definition = agentTeamDefinitionSchema.parse({
        id,
        projectId,
        name: name.trim(),
        revision: 1,
        entryRoleId: "orchestrator",
        instructions: { rules, revision: 0 },
        limits: { maxConcurrentExecutions: 1, maxTasks: 1, maxDepth: 0 },
        roles: [
          {
            id: "orchestrator",
            name: ru ? "Координатор" : "Orchestrator",
            kind: "orchestrator",
            providerId,
            model: model.model,
            reasoningLevel: reasoning,
            permissionMode: permission,
            accountBindingId: null,
            instructions: { systemPrompt, rules: "", revision: 0 },
            delegation: {
              enabled: false,
              allowedRoleIds: [],
              maxChildren: 0,
              maxConcurrentChildren: 0,
            },
          },
        ],
        edges: [],
      });
      return sdk.experimental_agentTeams.save({
        projectId,
        definition,
        expectedRevision: null,
      });
    },
    onSuccess: async () => {
      await invalidateProjectAgentTeamQueries(queryClient, projectId);
      onClose();
    },
    onError: (failure) => {
      setError(
        getMutationErrorMessage({
          error: failure,
          fallbackMessage: ru
            ? "Не удалось создать команду."
            : "Could not create the team.",
        }),
      );
      void invalidateProjectAgentTeamQueries(queryClient, projectId);
    },
    meta: { showErrorToast: false },
  });
  const choose = ru ? "Выберите" : "Choose";
  return (
    <div className="flex min-h-0 flex-col">
      <div className="min-h-0 space-y-4 overflow-y-auto p-6">
        <h2 className="text-lg font-semibold">
          {ru ? "Создать команду" : "Create team"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {ru
            ? "Команда с одной ролью. После создания выберите её в настройках проекта."
            : "A team with one role. After creating it, select it in project settings."}
        </p>
        <fieldset disabled={save.isPending} className="space-y-4">
          <label className="block space-y-1 text-sm">
            <span>{ru ? "Название" : "Name"}</span>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={200}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <OptionPicker
              label={ru ? "Машина для списка моделей" : "Model catalog machine"}
              value={hostId}
              options={[
                { value: "", label: choose },
                ...(hosts.data ?? [])
                  .filter((item) => item.status === "connected")
                  .map((item) => ({ value: item.id, label: item.name })),
              ]}
              disabled={hosts.isPending || hosts.isError || save.isPending}
              onChange={(value) => {
                setHostId(value);
                setProviderId("");
                setModelId("");
                setReasoning("");
                setPermission("");
              }}
            />
            <OptionPicker
              label={ru ? "Провайдер" : "Provider"}
              value={providerId}
              options={[
                { value: "", label: choose },
                ...(!providers.isPlaceholderData && host
                  ? (providers.data ?? [])
                  : []
                )
                  .filter((item) => item.available)
                  .map((item) => ({ value: item.id, label: item.displayName })),
              ]}
              disabled={
                !host ||
                providers.isPending ||
                providers.isError ||
                save.isPending
              }
              onChange={(value) => {
                setProviderId(value);
                setModelId("");
                setReasoning("");
                setPermission("");
              }}
            />
            <OptionPicker
              label={ru ? "Модель" : "Model"}
              value={modelId}
              options={[
                { value: "", label: choose },
                ...models.map((item) => ({
                  value: item.id,
                  label: item.displayName,
                  description: item.routeProviderId,
                })),
              ]}
              disabled={!catalogReady || save.isPending}
              onChange={(value) => {
                setModelId(value);
                setReasoning("");
              }}
            />
            <OptionPicker
              label={ru ? "Уровень рассуждений" : "Reasoning"}
              value={reasoning}
              options={[{ value: "", label: choose }, ...efforts]}
              disabled={!model || save.isPending}
              onChange={setReasoning}
            />
            <OptionPicker
              label={ru ? "Разрешения" : "Permissions"}
              value={permission}
              options={[
                { value: "", label: choose },
                ...PERMISSION_MODE_OPTIONS.filter((option) =>
                  permissions.includes(option.value),
                ).map((option) => ({
                  ...option,
                  label: t(option.label),
                  description: t(option.description),
                })),
              ]}
              disabled={!catalogReady || save.isPending}
              onChange={(value) => {
                const mode = permissions.find((item) => item === value);
                setPermission(mode ?? "");
              }}
            />
          </div>
          <p className="text-sm text-muted-foreground">
            {ru
              ? "Машина нужна только для списка моделей и не привязывается к команде. Аккаунт к роли не привязывается."
              : "This machine is only used to list models and is not bound to the team. No account is bound to the role."}
          </p>
          {hosts.isPending ||
          (host && providers.isPending) ||
          (provider && catalog.isFetching) ? (
            <p role="status" className="text-sm text-muted-foreground">
              {ru ? "Загрузка каталога…" : "Loading catalog…"}
            </p>
          ) : null}
          {hosts.isError ||
          (host && providers.isError) ||
          (provider && (catalog.isError || catalog.data?.modelLoadError)) ? (
            <p role="alert" className="text-sm text-destructive">
              {ru
                ? "Не удалось загрузить каталог. Повторно откройте форму для новой попытки."
                : "Could not load the catalog. Reopen this form to retry."}
            </p>
          ) : null}
          {!hosts.isPending &&
          !hosts.isError &&
          !(hosts.data ?? []).some((item) => item.status === "connected") ? (
            <p role="status" className="text-sm text-muted-foreground">
              {ru ? "Нет подключённых машин." : "No connected machines."}
            </p>
          ) : null}
          {host &&
          providers.isSuccess &&
          !providers.isPlaceholderData &&
          !providers.data.some((item) => item.available) ? (
            <p role="status" className="text-sm text-muted-foreground">
              {ru ? "Нет доступных провайдеров." : "No available providers."}
            </p>
          ) : null}
          {catalogReady && models.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {ru ? "Нет доступных моделей." : "No available models."}
            </p>
          ) : null}
          <label className="block space-y-1 text-sm">
            <span>{ru ? "Правила команды" : "Team rules"}</span>
            <Textarea
              value={rules}
              onChange={(event) => setRules(event.target.value)}
              maxLength={10000}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{ru ? "Системная инструкция" : "System prompt"}</span>
            <Textarea
              value={systemPrompt}
              onChange={(event) => setSystemPrompt(event.target.value)}
              maxLength={20000}
            />
          </label>
        </fieldset>
        {error === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-2 border-t border-border px-6 py-4">
        <Button
          disabled={save.isPending || !valid}
          onClick={() => {
            setError(null);
            save.mutate();
          }}
        >
          {ru ? "Создать" : "Create"}
        </Button>
        <Button variant="outline" disabled={save.isPending} onClick={onClose}>
          {ru ? "Отмена" : "Cancel"}
        </Button>
      </div>
    </div>
  );
}
