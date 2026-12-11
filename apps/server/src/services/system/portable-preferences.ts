import {
  PORTABLE_UI_KEYS,
  portableValuesSchema,
  portableRevisionsSchema,
  type PortableSnapshot,
  type PortableApply,
  type PortableReset,
} from "@bb/server-contract";
import { getUiPreferenceDefault, parseUiPreferenceValue } from "@bb/domain";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { readUiPreferences, writeUiPreference } from "./ui-preferences.js";
export function exportPortablePreferences(deps: AppDeps): PortableSnapshot {
  const entries = readUiPreferences(deps);
  return {
    document: {
      schemaVersion: 1,
      values: portableValuesSchema.parse(
        Object.fromEntries(PORTABLE_UI_KEYS.map((k) => [k, entries[k].value])),
      ),
    },
    revisions: portableRevisionsSchema.parse(
      Object.fromEntries(PORTABLE_UI_KEYS.map((k) => [k, entries[k].revision])),
    ),
  };
}
export function applyPortablePreferences(
  deps: AppDeps,
  input: PortableApply | PortableReset,
): PortableSnapshot {
  const result = deps.db.transaction(() => {
    const current = readUiPreferences(deps);
    for (const key of PORTABLE_UI_KEYS)
      if (current[key].revision !== input.expectedRevisions[key])
        throw new ApiError(
          409,
          "ui_preference_conflict",
          "UI preference changed on another client; reload before applying",
        );
    const values =
      "document" in input
        ? input.document.values
        : portableValuesSchema.parse(
            Object.fromEntries(
              PORTABLE_UI_KEYS.map((k) => [k, getUiPreferenceDefault(k)]),
            ),
          );
    const write = <K extends (typeof PORTABLE_UI_KEYS)[number]>(key: K) => {
      const parsed = parseUiPreferenceValue(key, values[key]);
      if (!parsed.success)
        throw new ApiError(
          400,
          "invalid_preference",
          "Invalid portable preference",
        );
      const saved = writeUiPreference(deps, {
        key,
        expectedRevision: input.expectedRevisions[key],
        value: parsed.value,
      });
      if (saved.outcome === "conflict")
        throw new ApiError(
          409,
          "ui_preference_conflict",
          "UI preference changed",
        );
    };
    for (const key of PORTABLE_UI_KEYS) write(key);
    return exportPortablePreferences(deps);
  });
  deps.hub.notifySystem(["ui-preferences-changed"]);
  return result;
}
