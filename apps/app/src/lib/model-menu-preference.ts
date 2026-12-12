import { modelMenuProviderId } from "./subscription-profiles";
import type { UiPreferenceValue } from "@bb/domain";
import { createSyncedPreferenceAtom } from "./ui-preferences/synced-preference-atom";

export const modelMenuPreferenceAtom = createSyncedPreferenceAtom(
  "experimental_modelMenu",
);
type MenuPreferences = UiPreferenceValue<"experimental_modelMenu">;

export function arrangeModelMenu<Option extends { value: string }>(
  options: readonly Option[],
  preferences: MenuPreferences,
  providerId: string,
  selectedModel: string,
): Option[] {
  const menuId = modelMenuProviderId(providerId);
  const entries = new Map(
    preferences
      .filter((entry) => entry.providerId === menuId)
      .map((entry) => [entry.modelId, entry]),
  );
  const visible = options.filter(
    (option) =>
      option.value === selectedModel ||
      entries.get(option.value)?.visible !== false,
  );
  return [
    ...visible.filter((option) => entries.get(option.value)?.favorite === true),
    ...visible.filter((option) => entries.get(option.value)?.favorite !== true),
  ];
}

export function changeModelMenu(
  preferences: MenuPreferences,
  providerId: string,
  modelId: string,
  patch: Partial<Pick<MenuPreferences[number], "visible" | "favorite">>,
): MenuPreferences {
  const menuId = modelMenuProviderId(providerId);
  const existing = preferences.find(
    (entry) => entry.providerId === menuId && entry.modelId === modelId,
  );
  const next = {
    providerId: menuId,
    modelId,
    visible: true,
    favorite: false,
    ...existing,
    ...patch,
  };
  const rest = preferences.filter(
    (entry) => entry.providerId !== menuId || entry.modelId !== modelId,
  );
  return next.visible && !next.favorite ? rest : [...rest.slice(-9999), next];
}
