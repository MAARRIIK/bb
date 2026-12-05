import { z } from "zod";
import { appSettingsSchema } from "./app-settings.js";
import { appKeybindingOverridesSchema } from "./app-keybindings.js";
import { appThemeSelectionSchema } from "./app-theme.js";
import {
  UI_PREFERENCE_KEYS,
  parseUiPreferenceValue,
} from "./ui-preferences.js";

export const BUNDLED_PERSONAL_PROFILE_ID = "personal-mac";
export const BUNDLED_PERSONAL_PROFILE_VERSION = "2026-12-06.1";
export const BUNDLED_PERSONAL_PROFILE_COLOR_MODE = "dark";

const uiPreferenceSchema = z
  .object({
    key: z.enum(UI_PREFERENCE_KEYS),
    value: z.json(),
  })
  .strict()
  .superRefine((entry, context) => {
    const parsed = parseUiPreferenceValue(entry.key, entry.value);
    if (!parsed.success) {
      context.addIssue({ code: "custom", message: parsed.message });
    }
  });

export const bundledPersonalProfileSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    version: z.string().regex(/^[a-zA-Z0-9._-]+$/),
    colorMode: z.enum(["light", "dark", "system"]),
    appearance: appThemeSelectionSchema,
    generalSettings: appSettingsSchema
      .omit({
        machineServerUrl: true,
        defaultMachineAccess: true,
        onboardingCompletedAt: true,
        machineGitCredentialsEnabled: true,
      })
      .partial(),
    keyboardOverrides: appKeybindingOverridesSchema,
    uiPreferences: z.array(uiPreferenceSchema),
    plugins: z.array(
      z
        .object({
          id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
          enabled: z.boolean(),
          source: z
            .string()
            .regex(/^git:https:\/\/[^@]+@[a-f0-9]{40}$/)
            .optional(),
          subdirectory: z
            .string()
            .regex(
              /^(?!\.{1,2}(?:\/|$))(?!.*\/\.{1,2}(?:\/|$))[^/\\]+(?:\/[^/\\]+)*$/,
            )
            .optional(),
          settings: z.record(z.string().min(1), z.json()),
        })
        .strict(),
    ),
  })
  .strict()
  .superRefine((profile, context) => {
    for (const [name, values] of [
      ["plugin", profile.plugins.map((plugin) => plugin.id)],
      [
        "UI preference",
        profile.uiPreferences.map((preference) => preference.key),
      ],
    ] as const) {
      if (new Set(values).size !== values.length) {
        context.addIssue({ code: "custom", message: `Duplicate ${name}` });
      }
    }
    for (const plugin of profile.plugins) {
      if (!plugin.enabled && Object.keys(plugin.settings).length > 0) {
        context.addIssue({
          code: "custom",
          message: `Disabled plugin ${plugin.id} cannot seed settings`,
        });
      }
    }
  });

export type BundledPersonalProfile = z.infer<
  typeof bundledPersonalProfileSchema
>;
