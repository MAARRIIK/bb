import { profileCountLabel, profileCounts } from "@/lib/provider-profile-count";
import {
  isolatedProfile,
  modelMenuProviderId,
} from "@/lib/subscription-profiles";
import { useQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import type {
  ProviderAccountRegistryResponse,
  SystemProviderState,
} from "@bb/server-contract";
import type { ProviderAccountScope } from "@/hooks/queries/provider-account-queries";
import {
  changeModelMenu,
  modelMenuPreferenceAtom,
} from "@/lib/model-menu-preference";
import { sdk } from "@/lib/sdk";
import { workspaceReasoningLabel } from "@/lib/reasoning-labels";

function useAccountCatalog(
  scope: ProviderAccountScope,
  registry: ProviderAccountRegistryResponse,
  unavailable: boolean,
  currentConnection: boolean,
  cacheOnly = false,
) {
  const account = registry.entries.find(
    (entry) => entry.accountRef === registry.defaultAccountRef,
  );
  const bindingId = account?.bindingId;
  const enabled =
    !unavailable &&
    registry.policy.host.connected &&
    registry.policy.host.compatible &&
    (currentConnection ||
      (account !== undefined &&
        account.revokedAt === null &&
        account.removedAt === null &&
        !account.requiresSignIn &&
        bindingId !== undefined));
  const models = useQuery({
    queryKey: [
      "workspace-account-models",
      scope.environmentId,
      scope.expectedHostId,
      scope.providerId,
      bindingId,
      currentConnection,
      currentConnection ? null : account?.accountRef,
    ],
    queryFn: async ({ signal }) => {
      if (!enabled) throw new Error("Account model catalog unavailable");
      const result = currentConnection
        ? await sdk.providers.models({
            hostId: scope.expectedHostId,
            providerId: scope.providerId,
            signal,
          })
        : bindingId
          ? await sdk.providers.models({
              environmentId: scope.environmentId,
              providerId: scope.providerId,
              accountBindingId: bindingId,
              signal,
            })
          : null;
      if (!result || result.modelLoadError)
        throw new Error("Account model catalog unavailable");
      return result;
    },
    enabled: enabled && !cacheOnly,
    retry: false,
    gcTime: 300_000,
    staleTime: 60_000,
  });
  const catalog = enabled || cacheOnly ? (models.data?.models ?? []) : [];
  const option =
    scope.providerId === "claude-code"
      ? catalog[0]?.sessionOptions?.find(
          (item) => item.id === "claudeLocalProfile",
        )
      : undefined;
  const profiles =
    option?.type === "select"
      ? option.values.filter((value) => value.id !== "default")
      : [];
  return { models, catalog, profiles, enabled };
}

export function useKnownClaudeProfiles(
  scope: ProviderAccountScope,
  registry: ProviderAccountRegistryResponse,
) {
  return useAccountCatalog(scope, registry, false, true, true).profiles;
}

export function ProviderModelCatalog({
  scope,
  providerLabel,
  registry,
  unavailable,
  ru,
  presentation = "catalog",
  currentConnection = false,
  currentStatus,
  hasCurrentConnection = false,
  currentLabel,
  onShowAccounts,
  onShowModels,
  onShowLimitPolicy,
}: {
  scope: ProviderAccountScope;
  providerLabel?: string;
  registry: ProviderAccountRegistryResponse;
  unavailable: boolean;
  ru: boolean;
  presentation?: "catalog" | "overview" | "profiles";
  currentConnection?: boolean;
  currentStatus?: SystemProviderState["status"];
  hasCurrentConnection?: boolean;
  currentLabel?: string;
  onShowAccounts?: () => void;
  onShowModels?: () => void;
  onShowLimitPolicy?: () => void;
}) {
  const [preferences, setPreferences] = useAtom(modelMenuPreferenceAtom);
  const { models, catalog, profiles, enabled } = useAccountCatalog(
    scope,
    registry,
    unavailable,
    currentConnection,
  );
  if (presentation === "profiles") {
    if (!profiles.length) return null;
    return (
      <div className="space-y-2">
        <h3>
          {ru
            ? "Другие профили Claude Code на этой машине"
            : "Other Claude Code profiles on this machine"}
        </h3>
        <ul className="flex flex-wrap gap-2">
          {profiles.map((profile) => (
            <li className="rounded-lg border px-3 py-1" key={profile.id}>
              {profile.label}
            </li>
          ))}
        </ul>
        <p className="workspace-model-note">
          {ru
            ? "Выберите профиль в меню модели нового диалога. Вход и лимиты этих профилей не проверены."
            : "Choose a profile in the new chat model menu. Sign-in and limits for these profiles are unverified."}
        </p>
      </div>
    );
  }
  if (presentation === "overview") {
    const isolated = isolatedProfile(scope.providerId);
    const { total, ready, checking } = profileCounts(
      registry,
      currentConnection ? "ready" : currentStatus,
    );
    const showCodexCount = scope.providerId === "codex" && total > 0;
    const knownCatalog = enabled && models.data !== undefined;
    const visible = catalog.filter(
      (model) =>
        !preferences.some(
          (entry) =>
            entry.providerId === modelMenuProviderId(scope.providerId) &&
            entry.modelId === model.model &&
            !entry.visible,
        ),
    ).length;
    return (
      <div className="workspace-provider-summary">
        <button type="button" onClick={onShowAccounts}>
          <span>{ru ? "Аккаунты" : "Accounts"}</span>
          <strong>
            {showCodexCount ? (
              profileCountLabel(total, ru)
            ) : hasCurrentConnection && currentLabel ? (
              <span className="block truncate" title={currentLabel}>
                {currentLabel}
              </span>
            ) : profiles.length ? (
              <>CLI · {profiles.length + 1}</>
            ) : isolated && hasCurrentConnection ? (
              isolated.name
            ) : hasCurrentConnection ? (
              ru ? (
                "Текущий CLI"
              ) : (
                "Current CLI"
              )
            ) : (
              <>{profileCountLabel(total, ru)}</>
            )}
          </strong>
          <small>
            {showCodexCount && checking ? (
              ru ? (
                "Проверяем вход CLI…"
              ) : (
                "Checking CLI sign-in…"
              )
            ) : showCodexCount ? (
              ru ? (
                "Готовы к работе · " + ready + " из " + total
              ) : (
                ready + " of " + total + " ready"
              )
            ) : isolated && hasCurrentConnection ? (
              ru ? (
                "изолированный профиль"
              ) : (
                "isolated profile"
              )
            ) : hasCurrentConnection ? (
              ru ? (
                "существующее подключение"
              ) : (
                "existing connection"
              )
            ) : (
              <>
                {ready} {ru ? "готовы" : "ready"} · {total - ready}{" "}
                {ru ? "требуют внимания" : "need attention"}
              </>
            )}
          </small>
        </button>
        <button type="button" onClick={onShowModels}>
          <span>{ru ? "Модели" : "Models"}</span>
          <strong>
            {knownCatalog ? visible : "—"} {ru ? "в меню чата" : "in chat menu"}
          </strong>
          <small>
            {ru ? "общий список для всех аккаунтов" : "shared by all accounts"}
          </small>
        </button>
        <button type="button" onClick={onShowLimitPolicy}>
          <span>{ru ? "При лимите" : "At limit"}</span>
          <strong>{ru ? "Спросить" : "Ask"}</strong>
          <small>
            {ru ? "без скрытой смены аккаунта" : "no silent account switch"}
          </small>
        </button>
      </div>
    );
  }
  return (
    <section className="workspace-model-catalog">
      <header className="workspace-box-head">
        <h3 className="text-base">
          {ru ? "Модели в меню чата" : "Models in chat menu"}
        </h3>
        <span>
          {providerLabel ?? scope.providerId} ·{" "}
          {ru ? "для всех аккаунтов" : "all accounts"}
        </span>
        <button
          type="button"
          className="workspace-outline"
          disabled={!enabled || models.isFetching}
          onClick={() => void models.refetch()}
        >
          {ru ? "Обновить список" : "Refresh list"}
        </button>
      </header>
      {enabled && models.isRefetchError && catalog.length > 0 && (
        <p role="alert">
          {ru
            ? "Не удалось обновить модели. Показан последний список."
            : "Could not refresh models. Showing the last available list."}
        </p>
      )}
      {!enabled ? (
        <p className="workspace-model-note">
          {hasCurrentConnection
            ? ru
              ? "Подключите провайдера на выбранной машине, чтобы загрузить список моделей."
              : "Connect the provider on this machine to load its models."
            : ru
              ? "Для получения списка моделей нужен доступ к провайдеру. Настройки меню общие для всех его аккаунтов."
              : "Provider access is needed to discover models. Menu preferences are shared by all its accounts."}
        </p>
      ) : models.isPending ? (
        <p role="status">{ru ? "Загрузка моделей…" : "Loading models…"}</p>
      ) : models.data?.modelLoadError || (models.isError && !catalog.length) ? (
        <p role="alert">
          {ru
            ? "Не удалось получить список моделей провайдера."
            : "Could not load the provider model catalog."}
        </p>
      ) : catalog.length === 0 ? (
        <p>
          {ru ? "Провайдер не вернул модели." : "Provider returned no models."}
        </p>
      ) : (
        catalog.map((model) => {
          const preference = preferences.find(
            (entry) =>
              entry.providerId === modelMenuProviderId(scope.providerId) &&
              entry.modelId === model.model,
          );
          const visible = preference?.visible !== false;
          const favorite = preference?.favorite === true;
          return (
            <div key={model.id} className="workspace-model-row">
              <div>
                <b>{model.displayName || model.model}</b>
                <small>
                  {model.supportedReasoningEfforts.length
                    ? model.supportedReasoningEfforts
                        .map((effort) =>
                          workspaceReasoningLabel(
                            effort.reasoningEffort,
                            effort.label ?? effort.reasoningEffort,
                            ru,
                          ),
                        )
                        .join(" · ")
                    : ru
                      ? "Глубина рассуждений не указана"
                      : "Reasoning levels unspecified"}
                </small>
              </div>
              <button
                type="button"
                role="switch"
                className="workspace-model-switch"
                aria-label={`${model.displayName || model.model} ${ru ? "в меню" : "in menu"}`}
                aria-checked={visible}
                onClick={() =>
                  setPreferences((current) =>
                    changeModelMenu(current, scope.providerId, model.model, {
                      visible: !visible,
                    }),
                  )
                }
              />
              <button
                type="button"
                className="workspace-model-star"
                aria-label={
                  (ru ? "Избранное " : "Favorite ") +
                  (model.displayName || model.model)
                }
                aria-pressed={favorite}
                onClick={() =>
                  setPreferences((current) =>
                    changeModelMenu(current, scope.providerId, model.model, {
                      favorite: !favorite,
                    }),
                  )
                }
              >
                {favorite ? "★" : "☆"}
              </button>
            </div>
          );
        })
      )}
    </section>
  );
}
