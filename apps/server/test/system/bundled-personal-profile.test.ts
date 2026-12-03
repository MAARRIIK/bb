import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createNodeBbSdk } from "@bb/sdk";
import { bundledPersonalProfileSchema } from "@bb/domain";
import { withTestHarness } from "../helpers/test-app.js";
import {
  applyBundledPersonalProfile,
  loadBundledPersonalProfile,
  readPersonalProfileStatus,
  personalProfileStatePath,
} from "../../src/services/system/bundled-personal-profile.js";

function profile(version = "test-1") {
  return bundledPersonalProfileSchema.parse({
    id: "test-personal",
    version,
    colorMode: "dark",
    appearance: { themeId: "default", faviconColor: "default" },
    generalSettings: { interfaceLanguage: "ru", showKeyboardHints: false },
    keyboardOverrides: [],
    uiPreferences: [{ key: "sidebar.organizationMode", value: "machine" }],
    plugins: [],
  });
}

describe("bundled personal profile", () => {
  it("validates the bundled snapshot and exact navigation, theme and welcome", () => {
    const bundled = loadBundledPersonalProfile();
    expect(bundled.appearance.themeId).toBe("plugin:tailgrids-ide:workspace");
    expect(bundled.uiPreferences).toContainEqual({
      key: "sidebar.navigationProvider",
      value: "tailgrids-ide/workspace",
    });
    expect(
      bundled.plugins.find((plugin) => plugin.id === "codex-theme")?.settings
        .welcome,
    ).toBe(true);
  });

  it.each([
    "/absolute",
    "plugins/",
    "plugins//x",
    "plugins/../x",
    ".",
    "plugins/./x",
    "plugins\\x",
  ])("rejects unsafe plugin subdirectory %s", (subdirectory) => {
    expect(
      bundledPersonalProfileSchema.safeParse({
        ...profile(),
        plugins: [{ id: "fixture", enabled: true, settings: {}, subdirectory }],
      }).success,
    ).toBe(false);
  });

  it.each(["plugins/code-review", "plugins/color-swatches"])(
    "accepts the actual repository subdirectory %s",
    (subdirectory) => {
      expect(
        bundledPersonalProfileSchema.safeParse({
          ...profile(),
          plugins: [
            { id: "fixture", enabled: true, settings: {}, subdirectory },
          ],
        }).success,
      ).toBe(true);
    },
  );

  it("uses the normal API on real migrated data, backs up, applies once and preserves manual choices on upgrades", async () => {
    await withTestHarness(async (harness) => {
      const sdk = createNodeBbSdk({
        baseUrl: "http://localhost",
        fetch: async (input, init) =>
          harness.app.fetch(new Request(input, init)),
      });
      const dataDir = harness.config.dataDir;
      const first = profile();
      const state = await applyBundledPersonalProfile({
        dataDir,
        sdk,
        profile: first,
      });
      expect(state.versions[first.version].complete).toBe(true);
      expect(
        state.versions[first.version].operations["general:interfaceLanguage"]
          .before,
      ).toBe("system");
      expect(
        (await sdk.system.config()).generalSettings.interfaceLanguage,
      ).toBe("ru");
      expect(
        (await sdk.system.uiPreferences.list()).preferences[
          "sidebar.organizationMode"
        ].value,
      ).toBe("machine");
      const current = await sdk.system.config();
      await sdk.system.updateGeneralSettings({
        ...current.generalSettings,
        interfaceLanguage: "en",
      });
      await applyBundledPersonalProfile({ dataDir, sdk, profile: first });
      expect(
        (await sdk.system.config()).generalSettings.interfaceLanguage,
      ).toBe("en");
      const upgraded = profile("test-2");
      upgraded.generalSettings.showKeyboardHints = true;
      await applyBundledPersonalProfile({ dataDir, sdk, profile: upgraded });
      expect((await sdk.system.config()).generalSettings).toMatchObject({
        interfaceLanguage: "en",
        showKeyboardHints: true,
      });
      const status = await readPersonalProfileStatus({
        dataDir,
        profile: upgraded,
      });
      expect(
        status.versions[upgraded.version].operations[
          "general:interfaceLanguage"
        ].status,
      ).toBe("preserved");
    });
  });

  it("serializes concurrent applications without changing the original backup or repeating preference writes", async () => {
    await withTestHarness(async (harness) => {
      const sdk = createNodeBbSdk({
        baseUrl: "http://localhost",
        fetch: async (input, init) =>
          harness.app.fetch(new Request(input, init)),
      });
      const snapshot = profile();
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          applyBundledPersonalProfile({
            dataDir: harness.config.dataDir,
            sdk,
            profile: snapshot,
          }),
        ),
      );
      for (const state of results) {
        expect(state.versions[snapshot.version].complete).toBe(true);
        expect(
          state.versions[snapshot.version].operations[
            "general:interfaceLanguage"
          ].before,
        ).toBe("system");
      }
      expect(
        (await sdk.system.uiPreferences.list()).preferences[
          "sidebar.organizationMode"
        ].revision,
      ).toBe(1);
      expect(
        (
          await readdir(join(harness.config.dataDir, "personal-profile"))
        ).filter((file) => file.endsWith(".tmp")),
      ).toEqual([]);
    });
  });

  it("waits for an external process lock and continues after its owner exits", async () => {
    await withTestHarness(async (harness) => {
      const sdk = createNodeBbSdk({
        baseUrl: "http://localhost",
        fetch: async (input, init) =>
          harness.app.fetch(new Request(input, init)),
      });
      const snapshot = profile();
      const lockPath = `${personalProfileStatePath(harness.config.dataDir, snapshot.id)}.lock`;
      const moduleUrl = new URL(
        "../../../../packages/config/src/file-lock.ts",
        import.meta.url,
      ).href;
      const owner = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `import { withFileLock } from ${JSON.stringify(moduleUrl)}; await withFileLock({path:${JSON.stringify(lockPath)},timeoutMs:1000,work:async()=>{process.stdout.write("locked");process.stdin.resume();await new Promise(resolve=>process.stdin.once("end",resolve));}});`,
        ],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      const closed = once(owner, "close");
      let application:
        | ReturnType<typeof applyBundledPersonalProfile>
        | undefined;
      try {
        const ready = await Promise.race([
          once(owner.stdout, "data").then(([chunk]) => String(chunk)),
          closed.then(() => {
            throw new Error(
              "External lock owner exited before acquiring the lock",
            );
          }),
        ]);
        expect(ready).toBe("locked");
        application = applyBundledPersonalProfile({
          dataDir: harness.config.dataDir,
          sdk,
          profile: snapshot,
        });
        await delay(100);
        expect(
          (await sdk.system.config()).generalSettings.interfaceLanguage,
        ).toBe("system");
        owner.kill("SIGKILL");
        await closed;
        expect((await application).versions[snapshot.version].complete).toBe(
          true,
        );
        expect(
          (await sdk.system.config()).generalSettings.interfaceLanguage,
        ).toBe("ru");
      } finally {
        owner.kill("SIGKILL");
        await closed;
        await application;
      }
    });
  });

  it("keeps runtime failures incomplete, retries health without leaking details and retains manual disables after completion", async () => {
    await withTestHarness(async (harness) => {
      const sdk = createNodeBbSdk({
        baseUrl: "http://localhost",
        fetch: async (input, init) =>
          harness.app.fetch(new Request(input, init)),
      });
      const directory = join(harness.config.dataDir, "fixture-health");
      await mkdir(directory);
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify({
          name: "bb-plugin-profile-health",
          version: "0.1.0",
          type: "module",
          bb: {
            name: "Profile health fixture",
            description: "Runtime health fixture",
            branding: { icon: "Zap" },
            server: "./server.js",
          },
        }),
      );
      await writeFile(
        join(directory, "server.js"),
        'export default function plugin() { throw new Error("private-runtime-detail"); }',
      );
      expect((await sdk.plugins.install({ source: directory })).status).toBe(
        "error",
      );
      const snapshot = profile();
      snapshot.plugins = [
        { id: "profile-health", enabled: true, settings: {} },
      ];
      const args = { dataDir: harness.config.dataDir, sdk, profile: snapshot };
      const failed = await applyBundledPersonalProfile(args);
      expect(failed.versions[snapshot.version].complete).toBe(false);
      expect(
        failed.versions[snapshot.version].errors[
          "plugin:profile-health:runtime"
        ],
      ).toBe("Plugin runtime is error");
      expect(JSON.stringify(failed)).not.toContain("private-runtime-detail");
      await writeFile(
        join(directory, "server.js"),
        "export default function plugin() {}",
      );
      await sdk.plugins.reload({ pluginId: "profile-health" });
      expect(
        (await sdk.plugins.list()).plugins.find(
          (plugin) => plugin.id === "profile-health",
        )?.status,
      ).toBe("running");
      const recovered = await applyBundledPersonalProfile(args);
      expect(recovered.versions[snapshot.version].errors).toEqual({});
      expect(recovered.versions[snapshot.version].complete).toBe(true);
      await sdk.plugins.disable({ pluginId: "profile-health" });
      expect(
        (await applyBundledPersonalProfile(args)).versions[snapshot.version]
          .complete,
      ).toBe(true);
      expect(
        (await sdk.plugins.list()).plugins.find(
          (plugin) => plugin.id === "profile-health",
        )?.enabled,
      ).toBe(false);
    });
  });

  it("keeps absent plugins retryable while retaining successful settings and their original backups", async () => {
    await withTestHarness(async (harness) => {
      const sdk = createNodeBbSdk({
        baseUrl: "http://localhost",
        fetch: async (input, init) =>
          harness.app.fetch(new Request(input, init)),
      });
      const pending = profile();
      pending.plugins = [
        { id: "missing-bundled-plugin", enabled: true, settings: {} },
      ];
      const args = { dataDir: harness.config.dataDir, sdk, profile: pending };
      const first = await applyBundledPersonalProfile(args);
      expect(first.versions[pending.version].complete).toBe(false);
      expect(first.versions[pending.version].errors).toHaveProperty(
        "plugin:missing-bundled-plugin:enabled",
      );
      const revision = (await sdk.system.uiPreferences.list()).preferences[
        "sidebar.organizationMode"
      ].revision;
      const second = await applyBundledPersonalProfile(args);
      expect(
        second.versions[pending.version].operations["general:interfaceLanguage"]
          .before,
      ).toBe("system");
      expect(
        (await sdk.system.uiPreferences.list()).preferences[
          "sidebar.organizationMode"
        ].revision,
      ).toBe(revision);
    });
  });
});

it("applies the bundled offline profile through a real HTTP server and reports unavailable online plugins without stamping complete", async () => {
  const { startTestServer } = await import("../helpers/test-app.js");
  const { BUNDLED_PLUGINS } =
    await import("../../src/services/plugins/builtin-registry.js");
  const server = await startTestServer({ seedFirstPartyProviders: false });
  const nativeFetch = globalThis.fetch;
  const network = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith(server.baseUrl + "/"))
        throw new Error(
          `Offline profile test blocked external request: ${url}`,
        );
      return nativeFetch(input, init);
    });
  try {
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    await server.pluginService.start();
    const sdk = createNodeBbSdk({ baseUrl: server.baseUrl });
    const snapshot = loadBundledPersonalProfile();
    snapshot.plugins = snapshot.plugins.filter((plugin) =>
      BUNDLED_PLUGINS.some((bundled) => bundled.pluginId === plugin.id),
    );
    const state = await applyBundledPersonalProfile({
      dataDir: server.config.dataDir,
      sdk,
      profile: snapshot,
    });
    expect(state.versions[snapshot.version].errors).toEqual({});
    expect(state.versions[snapshot.version].complete).toBe(true);
    expect((await sdk.theme.get()).themeId).toBe(
      "plugin:tailgrids-ide:workspace",
    );
    expect(
      (await sdk.system.uiPreferences.list()).preferences[
        "sidebar.navigationProvider"
      ].value,
    ).toBe("tailgrids-ide/workspace");
    expect(
      (await sdk.plugins.getSettings({ pluginId: "codex-theme" })).values
        .welcome,
    ).toBe(true);
    for (const plugin of snapshot.plugins) {
      expect(
        (await sdk.plugins.list()).plugins.find(
          (entry) => entry.id === plugin.id,
        )?.enabled,
        plugin.id,
      ).toBe(plugin.enabled);
    }
    snapshot.version = "offline-with-missing-online";
    snapshot.plugins = [
      { id: "unavailable-online-plugin", enabled: true, settings: {} },
    ];
    const pending = await applyBundledPersonalProfile({
      dataDir: server.config.dataDir,
      sdk,
      profile: snapshot,
    });
    expect(pending.versions[snapshot.version].complete).toBe(false);
    expect(pending.versions[snapshot.version].errors).toHaveProperty(
      "plugin:unavailable-online-plugin:installed",
    );
  } finally {
    try {
      await server.close();
    } finally {
      network.mockRestore();
    }
  }
}, 180_000);

it.each(["My own agent rules.", ""])(
  "preserves user instruction text across profile upgrades, initial value %j",
  async (initial) => {
    await withTestHarness(async (harness) => {
      const sdk = createNodeBbSdk({
        baseUrl: "http://localhost",
        fetch: async (input, init) =>
          harness.app.fetch(new Request(input, init)),
      });
      await sdk.plugins.install({ source: "builtin:custom-instructions" });
      await sdk.plugins.updateSettings({
        pluginId: "custom-instructions",
        values: { instructions: initial },
      });
      const releaseInstructions = loadBundledPersonalProfile().plugins.find(
        (entry) => entry.id === "custom-instructions",
      )?.settings.instructions;
      if (typeof releaseInstructions !== "string")
        throw new Error("Bundled instructions are missing");
      const first = profile("instructions-1");
      first.plugins = [
        {
          id: "custom-instructions",
          enabled: true,
          settings: { instructions: releaseInstructions },
        },
      ];
      await applyBundledPersonalProfile({
        dataDir: harness.config.dataDir,
        sdk,
        profile: first,
      });
      expect(
        (await sdk.plugins.getSettings({ pluginId: "custom-instructions" }))
          .values.instructions,
      ).toBe(initial || releaseInstructions);
      await sdk.plugins.updateSettings({
        pluginId: "custom-instructions",
        values: { instructions: "User edited after first install." },
      });
      const upgraded = profile("instructions-2");
      upgraded.plugins = [
        {
          id: "custom-instructions",
          enabled: true,
          settings: { instructions: "Changed release defaults." },
        },
      ];
      const state = await applyBundledPersonalProfile({
        dataDir: harness.config.dataDir,
        sdk,
        profile: upgraded,
      });
      expect(
        (await sdk.plugins.getSettings({ pluginId: "custom-instructions" }))
          .values.instructions,
      ).toBe("User edited after first install.");
      expect(
        state.versions[upgraded.version].operations[
          "plugin:custom-instructions:setting:instructions"
        ].status,
      ).toBe("preserved");
      await sdk.plugins.updateSettings({
        pluginId: "custom-instructions",
        values: { instructions: "" },
      });
      const next = { ...upgraded, version: "instructions-3" };
      await applyBundledPersonalProfile({
        dataDir: harness.config.dataDir,
        sdk,
        profile: next,
      });
      expect(
        (await sdk.plugins.getSettings({ pluginId: "custom-instructions" }))
          .values.instructions,
      ).toBe("");
    });
  },
);

it("reports instruction readiness through the SDK only after the setting is applied or preserved", async () => {
  await withTestHarness(async (harness) => {
    const sdk = createNodeBbSdk({
      baseUrl: "http://localhost",
      fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
    });
    const bundled = loadBundledPersonalProfile();
    expect(await sdk.system.personalProfileStatus()).toEqual({
      version: bundled.version,
      instructionsReady: false,
    });
    await sdk.plugins.install({ source: "builtin:custom-instructions" });
    expect((await sdk.system.personalProfileStatus()).instructionsReady).toBe(
      false,
    );
    await sdk.plugins.updateSettings({
      pluginId: "custom-instructions",
      values: { instructions: "My own instructions." },
    });
    expect((await sdk.system.personalProfileStatus()).instructionsReady).toBe(
      true,
    );
    await sdk.plugins.updateSettings({
      pluginId: "custom-instructions",
      values: { instructions: "" },
    });
    expect((await sdk.system.personalProfileStatus()).instructionsReady).toBe(
      false,
    );
    const minimal = profile(bundled.version);
    minimal.id = bundled.id;
    minimal.plugins = [
      {
        id: "custom-instructions",
        enabled: true,
        settings: { instructions: "" },
      },
    ];
    await applyBundledPersonalProfile({
      dataDir: harness.config.dataDir,
      sdk,
      profile: minimal,
    });
    expect((await sdk.system.personalProfileStatus()).instructionsReady).toBe(
      true,
    );
  });
});
