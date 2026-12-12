import type { ProviderPickerOption } from "./model-brand-prefix";
import {
  subscriptions,
  isolatedProfile,
  modelMenuProviderId,
} from "@/lib/subscription-profiles";

export function workspaceProviderProfiles(
  providers: readonly ProviderPickerOption[],
  activeId: string,
  ru: boolean,
  selectedId = activeId,
  remembered?: ReadonlyMap<string, string>,
) {
  let tabs = providers;
  let accounts: { value: string; label: string; disabled?: boolean }[] = [];
  for (const { id, label } of Object.values(subscriptions)) {
    const profiles = providers.filter(
      (p) => modelMenuProviderId(p.value) === id,
    );
    if (!profiles.some((p) => p.value !== id)) continue;
    const active = profiles.find((p) => p.value === activeId);
    const selected =
      active ??
      profiles.find((p) => p.value === selectedId) ??
      profiles.find((p) => p.value === remembered?.get(id) && !p.disabled) ??
      profiles.find((p) => p.value === id && !p.disabled) ??
      profiles.find((p) => !p.disabled) ??
      profiles[0];
    if (!selected) continue;
    if (active)
      accounts = profiles.map((p) => ({
        value: p.value,
        label:
          isolatedProfile(p.value)?.name ??
          (ru ? "Текущий CLI" : "Current CLI"),
        disabled: p.disabled,
      }));
    tabs = tabs.flatMap((p) =>
      !profiles.includes(p)
        ? [p]
        : p === profiles[0]
          ? [{ ...selected, label }]
          : [],
    );
  }
  return { tabs, accounts };
}
