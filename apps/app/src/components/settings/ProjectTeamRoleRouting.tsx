import { useProviderAccountRegistry } from "@/hooks/queries/provider-account-queries";
import { useImperativeHandle, useState, type ReactNode, type Ref } from "react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import {
  permissionModeRank,
  type AgentTeamRole,
  type PermissionMode,
  type AvailableModel,
} from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { useHosts } from "@/hooks/queries/host-queries";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import {
  useInterfaceTranslation,
  useResolvedInterfaceLanguage,
} from "@/lib/interface-language";
import { PERMISSION_MODE_OPTIONS } from "@/lib/permission-mode-options";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { sdk } from "@/lib/sdk";

type Routing = Pick<
  AgentTeamRole,
  | "providerId"
  | "model"
  | "reasoningLevel"
  | "permissionMode"
  | "accountBindingId"
>;
export type TeamRoleRoutingChange = {
  roleId: string;
  projectId: string;
  environmentId: string;
  hostId: string;
  bindingRevision: number | null;
  routing: Routing;
};
export type TeamRoleRoutingEditor = {
  getChange: () => TeamRoleRoutingChange | null;
};
const PAGE_SIZE = 50;
const mergeModels = (
  models: readonly AvailableModel[],
  selected: readonly AvailableModel[],
) =>
  [...models, ...selected].filter(
    (item, index, all) =>
      all.findIndex((other) => other.model === item.model) === index,
  );
const reasoningOptions = (model: AvailableModel) =>
  model.supportedReasoningEfforts.length > 0
    ? model.supportedReasoningEfforts.map((item) => ({
        value: item.reasoningEffort,
        label: item.label ?? item.reasoningEffort,
      }))
    : [
        {
          value: model.defaultReasoningEffort,
          label: model.defaultReasoningEffort,
        },
      ];

const routingErrorTranslations = {
  "The selected project workspace changed or is unavailable.":
    "Выбранное окружение проекта изменилось или недоступно.",
  "The selected account binding is unavailable. Select it again or explicitly remove the binding.":
    "Выбранная привязка аккаунта недоступна. Выберите её повторно или явно снимите привязку.",
  "The selected model or execution options are no longer available. Review the role settings.":
    "Выбранная модель или параметры исполнения больше недоступны. Проверьте настройки роли.",
  "Review the role settings.": "Проверьте настройки роли.",
  "All bound roles must use the same machine.":
    "Все привязанные роли должны использовать одну машину.",
  "Apply or cancel the role changes before saving.":
    "Примените или отмените правки исполнителя перед сохранением.",
};
export function getTeamRoleRoutingErrorMessage(
  error: unknown,
  ru: boolean,
  fallbackMessage: string,
): string {
  const message = getMutationErrorMessage({ error, fallbackMessage });
  return ru
    ? (Object.entries(routingErrorTranslations).find(
        ([english]) => english === message,
      )?.[1] ?? message)
    : message;
}

export async function validateTeamRoleRoutingChange(
  change: TeamRoleRoutingChange,
): Promise<TeamRoleRoutingChange> {
  const environment = await sdk.environments.get({
    environmentId: change.environmentId,
  });
  if (
    environment.projectId !== change.projectId ||
    environment.hostId !== change.hostId ||
    environment.status !== "ready" ||
    !environment.path ||
    environment.lifecycle.phase !== "active" ||
    environment.hostLifecycle !== "active"
  )
    throw new Error(
      "The selected project workspace changed or is unavailable.",
    );
  const { routing } = change;
  if (routing.accountBindingId !== null) {
    const bindings = await sdk.providers.accountBindings({
      environmentId: change.environmentId,
      providerId: routing.providerId,
    });
    const binding = bindings.find(
      (item) =>
        item.bindingId === routing.accountBindingId &&
        item.hostId === change.hostId &&
        item.providerId === routing.providerId &&
        item.revokedAt === null &&
        item.revision === change.bindingRevision,
    );
    if (!binding)
      throw new Error(
        "The selected account binding is unavailable. Select it again or explicitly remove the binding.",
      );
  }
  const response = await sdk.providers.models(
    routing.accountBindingId === null
      ? {
          environmentId: change.environmentId,
          providerId: routing.providerId,
          selectedModel: routing.model,
          preferCached: false,
        }
      : {
          environmentId: change.environmentId,
          providerId: routing.providerId,
          accountBindingId: routing.accountBindingId,
          selectedModel: routing.model,
          preferCached: false,
        },
  );
  const provider = response.providers.find(
    (item) => item.id === routing.providerId && item.available,
  );
  const model = mergeModels(response.models, response.selectedOnlyModels).find(
    (item) => item.model === routing.model,
  );
  if (
    response.modelLoadError !== null ||
    !provider ||
    !model ||
    !reasoningOptions(model).some(
      (item) => item.value === routing.reasoningLevel,
    ) ||
    !provider.capabilities.permissionModes.includes(routing.permissionMode) ||
    permissionModeRank(routing.permissionMode) >
      permissionModeRank(response.permissionCeiling)
  )
    throw new Error(
      "The selected model or execution options are no longer available. Review the role settings.",
    );
  return change;
}

export function ProjectTeamRoleRouting({
  projectId,
  roleId,
  initialRouting,
  disabled,
  onApply,
  onCancel,
  onPendingChange,
  dialog = false,
  routingRef,
}: {
  projectId: string;
  roleId: string;
  initialRouting: Routing | null;
  disabled: boolean;
  onApply: (change: TeamRoleRoutingChange) => void;
  onCancel: () => void;
  onPendingChange: (pending: boolean) => void;
  dialog?: boolean;
  routingRef?: Ref<TeamRoleRoutingEditor>;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const { t } = useInterfaceTranslation();
  const [chosenEnvironment, setEnvironmentId] = useState<string | null>(null);
  const [providerId, setProviderId] = useState(
    initialRouting?.providerId ?? "",
  );
  const [accountBindingId, setAccountBindingId] = useState<
    string | null | undefined
  >(initialRouting?.accountBindingId);
  const [model, setModel] = useState(
    dialog ? (initialRouting?.model ?? "") : "",
  );
  const [reasoning, setReasoning] = useState(
    dialog ? (initialRouting?.reasoningLevel ?? "") : "",
  );
  const [permission, setPermission] = useState<PermissionMode | "">(
    dialog ? (initialRouting?.permissionMode ?? "") : "",
  );
  const [error, setError] = useState<string | null>(null);
  const hosts = useHosts();
  const environments = useInfiniteQuery({
    queryKey: ["teamRoleEnvironments", projectId],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      sdk.environments.list({
        projectId,
        limit: PAGE_SIZE,
        offset: pageParam,
        status: "ready",
        signal,
      }),
    getNextPageParam: (last, pages) =>
      last.length === PAGE_SIZE
        ? pages.reduce((count, page) => count + page.length, 0)
        : undefined,
    staleTime: 0,
    retry: false,
  });
  const availableEnvironments = (environments.data?.pages.flat() ?? []).filter(
    (item) =>
      item.projectId === projectId &&
      item.status === "ready" &&
      item.path &&
      item.lifecycle.phase === "active" &&
      item.hostLifecycle === "active",
  );
  const sole =
    availableEnvironments.length === 1 ? availableEnvironments[0] : undefined;
  const soleOnline =
    dialog &&
    !environments.hasNextPage &&
    !environments.isFetching &&
    !environments.isError &&
    !hosts.isError &&
    sole &&
    hosts.data?.some(
      (row) => row.id === sole.hostId && row.status === "connected",
    )
      ? sole
      : undefined;
  const automatic = initialRouting?.accountBindingId
    ? ""
    : (soleOnline?.id ?? "");
  const environmentId = chosenEnvironment ?? automatic;
  const environment = availableEnvironments.find(
    (item) => item.id === environmentId,
  );
  const host = hosts.data?.find((item) => item.id === environment?.hostId);
  const online = host?.status === "connected" && !hosts.isError;
  const providers = useSystemProviders(
    environmentId
      ? { environmentId, enabled: environment !== undefined && online }
      : { enabled: false },
  );
  const provider =
    !providers.isPlaceholderData && !providers.isError
      ? providers.data?.find((item) => item.id === providerId && item.available)
      : undefined;
  const accountSupported =
    provider?.maintenance.experimental_currentAccount === true;
  const bindings = useQuery({
    queryKey: [
      "teamRoleAccountBindings",
      projectId,
      environmentId,
      environment?.hostId ?? null,
      providerId,
    ],
    queryFn: ({ signal }) =>
      sdk.providers.accountBindings({ environmentId, providerId, signal }),
    enabled: environment !== undefined && providerId.length > 0,
    staleTime: 0,
    retry: false,
  });
  const compatibleBindings = (
    provider && !accountSupported ? [] : (bindings.data ?? [])
  ).filter(
    (item) =>
      item.hostId === environment?.hostId &&
      item.providerId === providerId &&
      item.revokedAt === null,
  );
  const displayScope = environment
    ? accountSupported && compatibleBindings.length
      ? environment
      : undefined
    : accountBindingId && providerId === initialRouting?.providerId
      ? soleOnline
      : undefined;
  const registry = useProviderAccountRegistry(
    displayScope
      ? {
          environmentId: displayScope.id,
          providerId,
          expectedHostId: displayScope.hostId,
        }
      : null,
    "directory",
  );
  const names = new Map(
    registry.data?.entries
      .filter(
        (entry) =>
          entry.hostId === displayScope?.hostId &&
          entry.providerId === providerId &&
          entry.revokedAt === null &&
          entry.removedAt === null,
      )
      .map((entry) => [entry.bindingId, entry.displayName?.trim()]),
  );
  const labels = compatibleBindings.map(
    (item) =>
      names.get(item.bindingId) ||
      (item.profileKind === "current"
        ? ru
          ? "Текущий CLI"
          : "Current CLI"
        : ru
          ? "Профиль"
          : "Profile"),
  );
  const bindingOptions = compatibleBindings.map((item, index) => {
    const name = labels[index]!;
    return {
      value: "binding:" + item.bindingId,
      label:
        labels.indexOf(name) === labels.lastIndexOf(name)
          ? name
          : name +
            " · " +
            labels.slice(0, index + 1).filter((label) => label === name).length,
    };
  });
  const binding = compatibleBindings.find(
    (item) => item.bindingId === accountBindingId,
  );
  const accountReady =
    accountBindingId !== undefined &&
    (accountBindingId === null ||
      (accountSupported &&
        binding !== undefined &&
        bindings.isSuccess &&
        !bindings.isFetching));
  const catalog = useQuery({
    queryKey: [
      "teamRoleModels",
      projectId,
      environmentId,
      environment?.hostId ?? null,
      providerId,
      accountBindingId === undefined
        ? ["unselected"]
        : accountBindingId === null
          ? ["unbound"]
          : ["binding", accountBindingId],
      binding?.revision ?? null,
      model || initialRouting?.model,
    ],
    queryFn: ({ signal }) => {
      if (accountBindingId === undefined)
        throw new Error("Review the role settings.");
      return sdk.providers.models(
        accountBindingId === null
          ? {
              environmentId,
              providerId,
              selectedModel: model || initialRouting?.model,
              preferCached: chosenEnvironment === null && !!automatic,
              signal,
            }
          : {
              environmentId,
              providerId,
              accountBindingId,
              selectedModel: model || initialRouting?.model,
              preferCached: chosenEnvironment === null && !!automatic,
              signal,
            },
      );
    },
    enabled:
      environment !== undefined &&
      online &&
      provider !== undefined &&
      accountReady,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const catalogReady =
    environment !== undefined &&
    online &&
    provider !== undefined &&
    accountReady &&
    catalog.isSuccess &&
    !catalog.isFetching &&
    catalog.data.modelLoadError === null &&
    catalog.data.providers.some(
      (item) => item.id === providerId && item.available,
    );
  const models = catalogReady
    ? mergeModels(catalog.data.models, catalog.data.selectedOnlyModels)
    : [];
  const selectedModel = models.find((item) => item.model === model);
  const efforts = selectedModel ? reasoningOptions(selectedModel) : [];
  const permissions = catalogReady
    ? provider.capabilities.permissionModes.filter(
        (value) =>
          permissionModeRank(value) <=
          permissionModeRank(catalog.data.permissionCeiling),
      )
    : [];
  const valid =
    catalogReady &&
    selectedModel !== undefined &&
    efforts.some((item) => item.value === reasoning) &&
    permission !== "" &&
    permissions.includes(permission) &&
    !providers.isFetching &&
    !environments.isError;
  const dirty =
    (chosenEnvironment !== null && chosenEnvironment !== "") ||
    providerId !== (initialRouting?.providerId ?? "") ||
    accountBindingId !== initialRouting?.accountBindingId ||
    model !== (initialRouting?.model ?? "") ||
    reasoning !== (initialRouting?.reasoningLevel ?? "") ||
    permission !== (initialRouting?.permissionMode ?? "");
  useImperativeHandle(routingRef, () => ({
    getChange() {
      if (dialog && !dirty && initialRouting !== null) return null;
      if (!valid || !environment || accountBindingId === undefined)
        throw new Error("Review the role settings.");
      return {
        projectId,
        roleId,
        environmentId,
        hostId: environment.hostId,
        bindingRevision: binding?.revision ?? null,
        routing: {
          providerId,
          model,
          reasoningLevel: reasoning,
          permissionMode: permission,
          accountBindingId,
        },
      };
    },
  }));
  const apply = useMutation({
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    mutationFn: async () => {
      if (!valid || !environment || accountBindingId === undefined)
        throw new Error("Review the role settings.");
      const change = await validateTeamRoleRoutingChange({
        projectId,
        roleId,
        environmentId,
        hostId: environment.hostId,
        bindingRevision: binding?.revision ?? null,
        routing: {
          providerId,
          model,
          reasoningLevel: reasoning,
          permissionMode: permission,
          accountBindingId,
        },
      });
      onApply(change);
    },
    onError: (failure) => {
      setError(
        getTeamRoleRoutingErrorMessage(
          failure,
          ru,
          ru
            ? "Не удалось проверить настройки роли."
            : "Could not verify the role settings.",
        ),
      );
      if (typeof accountBindingId === "string") void bindings.refetch();
    },
    meta: { showErrorToast: false },
  });
  const busy = disabled || apply.isPending;
  function retrySettings() {
    if (environments.isError || hosts.isError) {
      if (environments.isError) void environments.refetch();
      if (hosts.isError) void hosts.refetch();
      return;
    }
    if (!environment) return;
    if (bindings.isError) void bindings.refetch();
    if (!online) {
      void hosts.refetch();
      return;
    }
    if (providers.isError) void providers.refetch();
    if (
      accountReady &&
      provider &&
      (catalog.isError || catalog.data?.modelLoadError)
    )
      void catalog.refetch();
  }
  const resetModel = () => {
    setModel("");
    setReasoning("");
    setPermission("");
    setError(null);
  };
  const choose = ru ? "Выберите" : "Choose";
  const unavailableAccount =
    typeof accountBindingId === "string" && binding === undefined;
  const workspacePicker = (
    <RoutingField dialog={dialog} label={ru ? "Рабочая папка" : "Workspace"}>
      <OptionPicker
        label={ru ? "Окружение для проверки" : "Workspace for verification"}
        value={environmentId}
        options={[
          { value: "", label: choose },
          ...availableEnvironments.map((item) => ({
            value: item.id,
            label: `${hosts.data?.find((machine) => machine.id === item.hostId)?.name ?? item.hostId} · ${item.name ?? item.path}${item.branchName ? ` · ${item.branchName}` : ""}`,
          })),
        ]}
        disabled={busy || environments.isPending}
        onChange={(value) => {
          setEnvironmentId(value);
          resetModel();
        }}
      />
    </RoutingField>
  );
  return (
    <fieldset
      disabled={busy}
      className={
        dialog
          ? "team-role-routing-dialog space-y-3"
          : "space-y-3 rounded-md border border-border p-3"
      }
    >
      <legend className={dialog ? "sr-only" : "text-sm font-medium"}>
        {ru ? "Исполнитель роли" : "Role execution settings"}
      </legend>
      <p className={dialog ? "sr-only" : "text-sm text-muted-foreground"}>
        {ru
          ? "Окружение нужно для проверки списка моделей и аккаунтов. Оно не меняет машину команды. Все привязанные роли должны запускаться на одной машине. Проверьте остальные привязанные роли для этой же машины."
          : "The workspace is used to check models and accounts. It does not change the team's machine. All bound roles must run on one machine. Review the other bound roles for the same machine."}
      </p>
      <div
        className={dialog ? "team-role-routing-fields" : "flex flex-wrap gap-2"}
      >
        {dialog ? null : workspacePicker}
        <RoutingField dialog={dialog} label={ru ? "Провайдер" : "Provider"}>
          <OptionPicker
            label={ru ? "Провайдер роли" : "Role provider"}
            value={providerId}
            options={[
              { value: "", label: choose },
              ...(!providers.isPlaceholderData && environment && online
                ? (providers.data ?? [])
                : []
              )
                .filter((item) => item.available)
                .map((item) => ({ value: item.id, label: item.displayName })),
            ]}
            disabled={
              busy ||
              !environment ||
              !online ||
              providers.isPending ||
              providers.isError
            }
            onChange={(value) => {
              setProviderId(value);
              resetModel();
            }}
          />
        </RoutingField>
        <RoutingField dialog={dialog} label={ru ? "Аккаунт" : "Account"}>
          <OptionPicker
            label={ru ? "Привязка аккаунта" : "Account binding"}
            value={
              accountBindingId === undefined
                ? ""
                : accountBindingId === null
                  ? "unbound"
                  : `binding:${accountBindingId}`
            }
            options={[
              { value: "", label: choose, disabled: true },
              {
                value: "unbound",
                label: ru ? "Без привязки аккаунта" : "No account binding",
              },
              ...bindingOptions,
              ...(unavailableAccount
                ? [
                    {
                      value: `binding:${accountBindingId}`,
                      label:
                        !environment || bindings.isPending
                          ? names.get(accountBindingId) ||
                            (ru ? "Сохранённый аккаунт" : "Saved account")
                          : ru
                            ? "Недоступный аккаунт"
                            : "Unavailable account",
                      disabled: true,
                    },
                  ]
                : []),
            ]}
            disabled={
              busy ||
              !environment ||
              (!provider && online) ||
              bindings.isPending
            }
            onChange={(value) => {
              if (value === "unbound") setAccountBindingId(null);
              else {
                const selected = compatibleBindings.find(
                  (item) => `binding:${item.bindingId}` === value,
                );
                if (!selected) return;
                setAccountBindingId(selected.bindingId);
              }
              resetModel();
            }}
          />
        </RoutingField>
        <RoutingField dialog={dialog} label={ru ? "Модель" : "Model"}>
          <OptionPicker
            label={ru ? "Модель роли" : "Role model"}
            value={model}
            options={[
              { value: "", label: choose },
              ...models.map((item) => ({
                value: item.model,
                label: item.displayName,
                description: item.routeProviderId,
              })),
            ]}
            disabled={busy || !catalogReady}
            onChange={(value) => {
              setModel(value);
              setReasoning("");
              setError(null);
            }}
          />
        </RoutingField>
        <RoutingField dialog={dialog} label={ru ? "Рассуждения" : "Reasoning"}>
          <OptionPicker
            label={ru ? "Рассуждения роли" : "Role reasoning"}
            value={reasoning}
            options={[{ value: "", label: choose }, ...efforts]}
            disabled={busy || !selectedModel}
            onChange={setReasoning}
          />
        </RoutingField>
        <RoutingField dialog={dialog} label={ru ? "Права" : "Permissions"}>
          <OptionPicker
            label={ru ? "Разрешения роли" : "Role permissions"}
            value={permission}
            displayOverride={
              dialog && !catalogReady
                ? {
                    label: t(
                      PERMISSION_MODE_OPTIONS.find(
                        (item) => item.value === permission,
                      )?.label ?? choose,
                    ),
                  }
                : undefined
            }
            options={[
              { value: "", label: choose },
              ...PERMISSION_MODE_OPTIONS.filter((item) =>
                permissions.includes(item.value),
              ).map((item) => ({
                ...item,
                label: t(item.label),
                description: t(item.description),
              })),
            ]}
            disabled={busy || !catalogReady}
            onChange={(value) =>
              setPermission(permissions.find((item) => item === value) ?? "")
            }
          />
        </RoutingField>
        {dialog ? workspacePicker : null}
      </div>
      {environments.hasNextPage ? (
        <Button
          variant="outline"
          disabled={busy || environments.isFetchingNextPage}
          onClick={() => void environments.fetchNextPage()}
        >
          {ru ? "Показать ещё окружения" : "Load more workspaces"}
        </Button>
      ) : null}
      {environments.isPending ||
      hosts.isPending ||
      (environment && providers.isFetching) ||
      (environment && bindings.isFetching) ||
      (environment && accountReady && catalog.isFetching) ? (
        <p role="status" className="text-sm text-muted-foreground">
          {ru ? "Загрузка настроек роли…" : "Loading role settings…"}
        </p>
      ) : null}
      {environments.isError ||
      hosts.isError ||
      (environment && providers.isError) ||
      (environment && bindings.isError) ||
      (environment &&
        provider &&
        online &&
        accountReady &&
        (catalog.isError || catalog.data?.modelLoadError)) ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 text-sm text-destructive"
        >
          {ru
            ? "Не удалось загрузить настройки роли."
            : "Could not load role settings."}
          <Button
            type="button"
            variant="outline"
            disabled={
              busy ||
              environments.isFetching ||
              hosts.isFetching ||
              providers.isFetching ||
              bindings.isFetching ||
              catalog.isFetching
            }
            onClick={retrySettings}
          >
            {ru ? "Повторить" : "Retry"}
          </Button>
        </div>
      ) : null}
      {dialog && provider && online && !accountSupported ? (
        <p role="status" className="text-sm text-muted-foreground">
          {ru
            ? "Этот провайдер не подтверждает аккаунт для запуска графа. Можно сохранить черновик или выбрать другого провайдера."
            : "This provider cannot confirm accounts for graph execution. Save a draft or choose another provider."}
        </p>
      ) : null}
      {environments.isSuccess && availableEnvironments.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          {ru
            ? "Нет готовых окружений проекта. Создайте окружение через существующие настройки рабочих копий."
            : "No ready project workspaces. Create one through the existing workspace controls."}
        </p>
      ) : null}
      {environment && !hosts.isPending && !hosts.isError && !online ? (
        <p role="status" className="text-sm text-muted-foreground">
          {ru
            ? "Машина окружения недоступна. Настройки роли сохранены в черновике."
            : "The workspace machine is offline. The role draft is preserved."}
        </p>
      ) : null}
      {environment &&
      provider &&
      typeof accountBindingId === "string" &&
      (!accountSupported || (!bindings.isPending && !binding)) ? (
        <p role="alert" className="text-sm text-destructive">
          {ru
            ? "Сохранённая привязка недоступна в выбранном окружении. Выберите другую или явно снимите привязку."
            : "The stored binding is unavailable in this workspace. Choose another or explicitly remove it."}
        </p>
      ) : null}
      {bindings.isSuccess && !dialog ? (
        <p className="text-sm text-muted-foreground">
          {ru
            ? "Показаны до 200 последних сохранённых привязок этой машины и провайдера. Новые аккаунты здесь не подключаются."
            : "Showing up to 200 recent captured bindings for this machine and provider. New accounts are not connected here."}
          {compatibleBindings.length === 0
            ? ru
              ? " Сохранённых привязок нет."
              : " No captured bindings."
            : ""}
        </p>
      ) : null}
      {environment &&
      online &&
      providers.isSuccess &&
      !providers.isPlaceholderData &&
      !providers.data.some((item) => item.available) ? (
        <p role="status" className="text-sm text-muted-foreground">
          {ru ? "Нет доступных провайдеров." : "No available providers."}
        </p>
      ) : null}
      {catalogReady && model && !selectedModel ? (
        <p role="alert" className="text-sm text-destructive">
          {ru
            ? "Выбранная модель больше недоступна. Выберите модель повторно."
            : "The selected model is no longer available. Select a model again."}
        </p>
      ) : null}
      {catalogReady && models.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          {ru
            ? "В выбранном каталоге нет моделей."
            : "No models in the selected catalog."}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {dialog ? null : (
        <div className="flex gap-2">
          <Button
            disabled={busy || !valid}
            onClick={() => {
              setError(null);
              apply.mutate();
            }}
          >
            {ru ? "Применить к черновику" : "Apply to draft"}
          </Button>
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            {ru ? "Отменить правки исполнителя" : "Cancel role changes"}
          </Button>
        </div>
      )}
    </fieldset>
  );
}

function RoutingField({
  dialog,
  label,
  children,
}: {
  dialog: boolean;
  label: string;
  children: ReactNode;
}) {
  return dialog ? (
    <label className="team-role-routing-field">
      <span>{label}</span>
      {children}
    </label>
  ) : (
    children
  );
}
