import { isolatedProfile } from "@/lib/subscription-profiles";
import { Link } from "react-router-dom";
import { Icon } from "@bb/shared-ui/icon";
import { WorkspaceProviderIcon } from "@/views/WorkspaceProviderIcon";
import { workspaceProviderDirectory } from "@/views/workspace-provider-directory";
import { workspaceProviderLabel } from "@/views/workspace-provider-label";
import type { ProviderPickerOption } from "./model-brand-prefix";

export function WorkspaceProviderTabs({
  providers,
  activeProviderId,
  onSelect,
  onPrefetch,
  ru,
  selectionDisabled = false,
}: {
  providers: readonly ProviderPickerOption[];
  activeProviderId: string;
  onSelect: (providerId: string) => void;
  onPrefetch: (providerId: string) => void;
  ru: boolean;
  selectionDisabled?: boolean;
}) {
  const directory = workspaceProviderDirectory(
    providers.map((provider) => ({ ...provider, id: provider.value })),
  );
  const renderIcon = (provider: ProviderPickerOption) => {
    const NativeIcon = provider.icon;
    return NativeIcon &&
      !isolatedProfile(provider.value) &&
      ![
        "acp-antigravity-acp",
        "acp-qwen-code",
        "acp-kimi-code",
        "openrouter",
        "claude-code",
        "deepseek-web",
        "claude-web",
        "qwen-web",
        "kimi-web",
      ].includes(provider.value) ? (
      <NativeIcon className="size-6" />
    ) : (
      <WorkspaceProviderIcon
        providerKind="agent"
        provider={{ id: provider.value }}
        className="size-6"
        aria-hidden="true"
      />
    );
  };
  const tab = (provider: ProviderPickerOption) => (
    <button
      key={provider.value}
      type="button"
      aria-label={workspaceProviderLabel(provider.label)}
      aria-pressed={provider.value === activeProviderId}
      disabled={selectionDisabled && provider.value !== activeProviderId}
      onMouseDown={(event) => event.preventDefault()}
      onPointerEnter={() => onPrefetch(provider.value)}
      onFocus={() => onPrefetch(provider.value)}
      onClick={() => {
        if (provider.value !== activeProviderId) onSelect(provider.value);
      }}
    >
      {renderIcon(provider)}
    </button>
  );
  const webIcon = (id: string) => {
    const value =
      id === "claude-web"
        ? "claude-code"
        : id === "kimi-web"
          ? "acp-kimi-code"
          : id === "qwen-web"
            ? "acp-qwen-code"
            : id;
    return renderIcon(
      providers.find((provider) => provider.value === value) ?? {
        value,
        label: id,
      },
    );
  };
  return (
    <div data-workspace-picker-providers="">
      <div data-workspace-picker-provider-group="">
        <span>{ru ? "Подключения" : "Connections"}</span>
        <div>
          {directory.connections.map(tab)}
          <Link
            to="/workspace/models"
            aria-label={ru ? "Провайдеры" : "Providers"}
          >
            <Icon name="Settings" className="size-5" />
          </Link>
        </div>
      </div>
      <div data-workspace-picker-provider-group="" data-web="">
        <span>WEB</span>
        <div>
          {directory.web.map(({ catalog, provider }) =>
            provider ? (
              tab(provider)
            ) : (
              <Link
                key={catalog.id}
                to={`/workspace/models?provider=${catalog.id}&connect=web&webProvider=${catalog.id}`}
                aria-label={
                  catalog.label +
                  (ru ? " — настройки подключения" : " — connection settings")
                }
              >
                {webIcon(catalog.id)}
              </Link>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
