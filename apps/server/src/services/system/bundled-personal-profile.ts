import { randomUUID } from "node:crypto";
import { withFileLock } from "@bb/config/file-lock";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  bundledPersonalProfileSchema,
  parseUiPreferenceValue,
  type BundledPersonalProfile,
} from "@bb/domain";
import type { BbSdk } from "@bb/sdk";
import { BUNDLED_PLUGINS } from "../plugins/builtin-registry.js";

const operationStateSchema = z
  .object({
    before: z.json(),
    desired: z.json(),
    status: z.enum(["pending", "applied", "preserved"]),
  })
  .strict();
const versionStateSchema = z
  .object({
    complete: z.boolean(),
    operations: z.record(z.string(), operationStateSchema),
    errors: z.record(z.string(), z.string()),
  })
  .strict();
const profileStateSchema = z
  .object({
    id: z.string(),
    versions: z.record(z.string(), versionStateSchema),
  })
  .strict();
type ProfileState = z.infer<typeof profileStateSchema>;
type JsonValue = z.infer<ReturnType<typeof z.json>>;
type ProfileSdk = Pick<BbSdk, "system" | "plugins" | "theme">;

interface Operation {
  key: string;
  desired: JsonValue;
  read(): Promise<JsonValue>;
  write(): Promise<void>;
}

export function loadBundledPersonalProfile(): BundledPersonalProfile {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const assetRoot = existsSync(
    join(moduleDir, "assets", "personal-profile.json"),
  )
    ? join(moduleDir, "assets")
    : resolve(moduleDir, "../../assets");
  return bundledPersonalProfileSchema.parse(
    JSON.parse(readFileSync(join(assetRoot, "personal-profile.json"), "utf8")),
  );
}

export function personalProfileStatePath(
  dataDir: string,
  profileId: string,
): string {
  if (!/^[a-z0-9-]+$/.test(profileId))
    throw new Error("Invalid personal profile id");
  return join(dataDir, "personal-profile", `${profileId}.json`);
}

export async function readPersonalProfileStatus(args: {
  dataDir: string;
  profile: BundledPersonalProfile;
}): Promise<ProfileState> {
  try {
    const state = profileStateSchema.parse(
      JSON.parse(
        await readFile(
          personalProfileStatePath(args.dataDir, args.profile.id),
          "utf8",
        ),
      ),
    );
    if (state.id !== args.profile.id)
      throw new Error("Personal profile id mismatch");
    return state;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { id: args.profile.id, versions: {} };
    }
    throw error;
  }
}

async function saveState(path: string, state: ProfileState): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function same(a: JsonValue, b: JsonValue): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length && a.every((value, index) => same(value, b[index]))
    );
  }
  if (
    a !== null &&
    b !== null &&
    !Array.isArray(a) &&
    !Array.isArray(b) &&
    typeof a === "object" &&
    typeof b === "object"
  ) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && same(a[key], b[key]))
    );
  }
  return a === b;
}

function operations(
  sdk: ProfileSdk,
  profile: BundledPersonalProfile,
): Operation[] {
  const result: Operation[] = [];
  for (const plugin of [...profile.plugins].sort(
    (a, b) => Number(Boolean(a.source)) - Number(Boolean(b.source)),
  )) {
    result.push({
      key: `plugin:${plugin.id}:installed`,
      desired: true,
      async read() {
        return (await sdk.plugins.list()).plugins.some(
          (entry) => entry.id === plugin.id,
        );
      },
      async write() {
        const builtin = BUNDLED_PLUGINS.find(
          (entry) => entry.pluginId === plugin.id,
        );
        const source =
          plugin.source ?? (builtin ? `builtin:${builtin.name}` : undefined);
        if (!source)
          throw new Error(
            `Bundled personal profile requires plugin ${plugin.id}`,
          );
        const installed = await sdk.plugins.install({
          source,
          subdirectory: plugin.subdirectory,
        });
        if (installed.id !== plugin.id)
          throw new Error(
            `Personal profile source returned ${installed.id}, expected ${plugin.id}`,
          );
      },
    });
    result.push({
      key: `plugin:${plugin.id}:enabled`,
      desired: plugin.enabled,
      async read() {
        const current = (await sdk.plugins.list()).plugins.find(
          (entry) => entry.id === plugin.id,
        );
        if (!current)
          throw new Error(
            `Bundled personal profile requires plugin ${plugin.id}`,
          );
        return current.enabled;
      },
      async write() {
        if (plugin.enabled) await sdk.plugins.enable({ pluginId: plugin.id });
        else await sdk.plugins.disable({ pluginId: plugin.id });
      },
    });
    for (const [key, value] of Object.entries(plugin.settings)) {
      result.push({
        key: `plugin:${plugin.id}:setting:${key}`,
        desired: value,
        async read() {
          const settings = await sdk.plugins.getSettings({
            pluginId: plugin.id,
          });
          const descriptor = settings.schema[key];
          if (!descriptor)
            throw new Error(`Unknown bundled setting ${plugin.id}.${key}`);
          if (
            (descriptor.type === "string" && descriptor.secret) ||
            descriptor.type === "project"
          ) {
            throw new Error(
              `Personal profile cannot include private setting ${plugin.id}.${key}`,
            );
          }
          return settings.values[key] ?? null;
        },
        async write() {
          await sdk.plugins.updateSettings({
            pluginId: plugin.id,
            values: { [key]: value },
          });
        },
      });
    }
  }
  result.push({
    key: "appearance",
    desired: profile.appearance,
    async read() {
      const { themeId, faviconColor } = await sdk.theme.get();
      return { themeId, faviconColor };
    },
    async write() {
      await sdk.theme.set(profile.appearance);
    },
  });
  for (const [key, value] of Object.entries(profile.generalSettings)) {
    result.push({
      key: `general:${key}`,
      desired: value,
      async read() {
        const settings = (await sdk.system.config()).generalSettings;
        return z.json().parse(Reflect.get(settings, key));
      },
      async write() {
        const current = (await sdk.system.config()).generalSettings;
        await sdk.system.updateGeneralSettings({ ...current, [key]: value });
      },
    });
  }
  result.push({
    key: "keyboardOverrides",
    desired: profile.keyboardOverrides,
    async read() {
      return (await sdk.system.config()).keybindingOverrides;
    },
    async write() {
      await sdk.system.updateKeyboardSettings(profile.keyboardOverrides);
    },
  });
  for (const preference of profile.uiPreferences) {
    const parsed = parseUiPreferenceValue(preference.key, preference.value);
    if (!parsed.success) throw new Error(parsed.message);
    result.push({
      key: `ui:${preference.key}`,
      desired: preference.value,
      async read() {
        return (await sdk.system.uiPreferences.list()).preferences[
          preference.key
        ].value;
      },
      async write() {
        const current = (await sdk.system.uiPreferences.list()).preferences[
          preference.key
        ];
        await sdk.system.uiPreferences.set({
          key: preference.key,
          value: parsed.value,
          expectedRevision: current.revision,
        });
      },
    });
  }
  return [
    ...result.filter((operation) => !operation.key.startsWith("plugin:")),
    ...result.filter((operation) => operation.key.startsWith("plugin:")),
  ];
}

type ApplyProfileArgs = {
  dataDir: string;
  sdk: ProfileSdk;
  profile: BundledPersonalProfile;
};

const pendingApplications = new Map<string, Promise<ProfileState>>();

export async function applyBundledPersonalProfile(
  args: ApplyProfileArgs,
): Promise<ProfileState> {
  const profile = bundledPersonalProfileSchema.parse(args.profile);
  const path = resolve(personalProfileStatePath(args.dataDir, profile.id));
  const previous = pendingApplications.get(path);
  const pending = (
    previous
      ? previous.then(
          () => undefined,
          () => undefined,
        )
      : Promise.resolve()
  ).then(() =>
    withFileLock({
      path: `${path}.lock`,
      timeoutMs: 150_000,
      work: () => applyUnlockedPersonalProfile({ ...args, profile }),
    }),
  );
  pendingApplications.set(path, pending);
  try {
    return await pending;
  } finally {
    if (pendingApplications.get(path) === pending)
      pendingApplications.delete(path);
  }
}

async function applyUnlockedPersonalProfile(args: {
  dataDir: string;
  sdk: ProfileSdk;
  profile: BundledPersonalProfile;
}): Promise<ProfileState> {
  const profile = bundledPersonalProfileSchema.parse(args.profile);
  const state = await readPersonalProfileStatus({ ...args, profile });
  const version = state.versions[profile.version] ?? {
    complete: false,
    operations: {},
    errors: {},
  };
  if (version.complete) return state;
  const previousVersions = Object.entries(state.versions)
    .filter(([key]) => key !== profile.version)
    .reverse();
  state.versions[profile.version] = version;
  const path = personalProfileStatePath(args.dataDir, profile.id);
  for (const operation of operations(args.sdk, profile)) {
    const stored = version.operations[operation.key];
    if (stored && stored.status !== "pending") continue;
    const pluginSetting = /^plugin:([^:]+):setting:/.exec(operation.key);
    const enabledState = pluginSetting
      ? version.operations[`plugin:${pluginSetting[1]}:enabled`]
      : undefined;
    if (enabledState?.status === "preserved") {
      version.operations[operation.key] = {
        before: null,
        desired: operation.desired,
        status: "preserved",
      };
      delete version.errors[operation.key];
      await saveState(path, state);
      continue;
    }
    try {
      const current = await operation.read();
      const previous = previousVersions
        .map(([, entry]) => entry.operations[operation.key])
        .find((entry) => entry !== undefined && entry.status !== "pending");
      const entry = stored ?? {
        before: current,
        desired: operation.desired,
        status: "pending",
      };
      version.operations[operation.key] = entry;
      const existingInstructions =
        operation.key === "plugin:custom-instructions:setting:instructions" &&
        typeof current === "string" &&
        current.length > 0 &&
        !same(current, operation.desired);
      if (
        existingInstructions ||
        (previous &&
          (previous.status === "preserved" ||
            !same(current, previous.desired))) ||
        (stored &&
          !same(current, stored.before) &&
          !same(current, operation.desired))
      ) {
        entry.status = "preserved";
      } else {
        await saveState(path, state);
        if (!same(current, operation.desired)) await operation.write();
        entry.status = "applied";
      }
      delete version.errors[operation.key];
    } catch (error) {
      version.errors[operation.key] =
        error instanceof Error ? error.message : String(error);
    }
    await saveState(path, state);
  }
  for (const key of Object.keys(version.errors)) {
    if (/^plugin:[^:]+:runtime$/.test(key) || key === "plugins:runtime")
      delete version.errors[key];
  }
  try {
    const installed = new Map(
      (await args.sdk.plugins.list()).plugins.map((plugin) => [
        plugin.id,
        plugin,
      ]),
    );
    for (const expected of profile.plugins) {
      if (!expected.enabled) continue;
      const actual = installed.get(expected.id);
      const enabledState = version.operations[`plugin:${expected.id}:enabled`];
      if (enabledState?.status === "preserved" && actual?.enabled === false)
        continue;
      const status = actual?.status ?? "missing";
      const conditionalService =
        ["bb-account", "connect"].includes(expected.id) &&
        status === "disabled";
      if (
        actual?.enabled &&
        (status === "running" ||
          status === "needs-configuration" ||
          conditionalService)
      )
        continue;
      version.errors[`plugin:${expected.id}:runtime`] =
        `Plugin runtime is ${actual?.enabled === false ? "disabled" : status}`;
    }
  } catch {
    version.errors["plugins:runtime"] = "Plugin runtime check failed";
  }
  version.complete = Object.keys(version.errors).length === 0;
  await saveState(path, state);
  return state;
}
