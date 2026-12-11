import { describe, expect, it, vi } from "vitest";
import {
  setupCommandOutputTestEnvironment,
  collectLogPayloads,
  runCommand,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { registerProviderCommands } from "../../commands/provider.js";

const register: CommandRegistrar = (program) =>
  registerProviderCommands(program, () => "http://server");
const base = ["provider", "account", "registry"];
const flags = ["--environment", "env", "--expected-host", "host", "--json"];
describe("bb provider account registry", () => {
  setupCommandOutputTestEnvironment();
  it("reads a pinned host before provisioning and reports supported auth and signed-out accounts without weakening writes", async () => {
    const result = {
      hostId: "host",
      providerId: "codex",
      defaultAccountRef: "ref",
      policy: {
        requiredHostDaemonProtocolVersion: 294,
        host: { connected: true, compatible: true, platform: "darwin" },
        signIn: {
          providerSupported: true,
          platformSupported: true,
          publicStartEnabled: true,
          startBlocker: null,
        },
        profileUsage: { supported: false, scope: "machine_provider_only" },
        logout: { supported: true },
      },
      capabilities: {
        accountBinding: true,
        isolatedProfiles: true,
        registryMetadata: true,
        logout: true,
      },
      entries: [
        {
          bindingId: "ref",
          accountRef: "ref",
          hostId: "host",
          providerId: "codex",
          revision: 1,
          profileKind: "current",
          profileId: null,
          createdAt: 1,
          revokedAt: null,
          removedAt: null,
          displayName: "Main",
          isDefault: true,
          requiresSignIn: true,
        },
      ],
    };
    const list = vi.fn(async () => result),
      rename = vi.fn();
    stubServerApi({
      "v1.system.providers.:id.account-registry.$get": list,
      "v1.system.providers.:id.account-registry.rename.$post": rename,
    });
    await runCommand(
      [...base, "list", "codex", "--expected-host", "host"],
      register,
    );
    expect(list).toHaveBeenCalledWith({
      param: { id: "codex" },
      query: { expectedHostId: "host" },
    });
    const printed = collectLogPayloads(vi.mocked(console.log)).join("\n");
    expect(printed).toContain("Sign-in start available");
    expect(printed).toContain("Native logout: supported");
    expect(printed).toContain("requires-sign-in");
    await expect(
      runCommand(
        [...base, "rename", "codex", "ref", "Main", "--expected-host", "host"],
        register,
      ),
    ).rejects.toThrow();
    expect(rename).not.toHaveBeenCalled();
  });
  it("uses the shared SDK routes for all metadata actions with an exact scope and explicit clear", async () => {
    const result = {
      hostId: "host",
      providerId: "codex",
      defaultAccountRef: null,
      policy: {
        requiredHostDaemonProtocolVersion: 293,
        host: { connected: true, compatible: true, platform: "win32" },
        signIn: {
          providerSupported: true,
          platformSupported: false,
          publicStartEnabled: false,
          startBlocker: "host_platform_unsupported",
        },
        profileUsage: { supported: false, scope: "machine_provider_only" },
        logout: { supported: false },
      },
      entries: [],
      capabilities: {
        accountBinding: true,
        isolatedProfiles: true,
        registryMetadata: true,
        logout: false,
      },
    };
    const list = vi.fn(async () => result);
    const rename = vi.fn(async () => result);
    const remove = vi.fn(async () => result);
    const restore = vi.fn(async () => result);
    const setDefault = vi.fn(async () => result);
    stubServerApi({
      "v1.system.providers.:id.account-registry.$get": list,
      "v1.system.providers.:id.account-registry.rename.$post": rename,
      "v1.system.providers.:id.account-registry.remove.$post": remove,
      "v1.system.providers.:id.account-registry.restore.$post": restore,
      "v1.system.providers.:id.account-registry.default.$post": setDefault,
    });
    await runCommand([...base, "list", "codex", ...flags], register);
    await runCommand(
      [...base, "rename", "codex", "ref-a", "  Main  ", ...flags],
      register,
    );
    await runCommand([...base, "rename", "codex", "ref-a", ...flags], register);
    for (const operation of ["remove", "restore", "default"])
      await runCommand(
        [...base, operation, "codex", "ref-a", ...flags],
        register,
      );
    await runCommand([...base, "default", "codex", "none", ...flags], register);
    expect(list).toHaveBeenCalledWith({
      param: { id: "codex" },
      query: { environmentId: "env", expectedHostId: "host" },
    });
    const target = {
      environmentId: "env",
      expectedHostId: "host",
      accountRef: "ref-a",
    };
    expect(rename.mock.calls).toEqual([
      [{ param: { id: "codex" }, json: { ...target, displayName: "Main" } }],
      [{ param: { id: "codex" }, json: { ...target, displayName: null } }],
    ]);
    for (const handler of [remove, restore, setDefault])
      expect(handler).toHaveBeenCalledWith({
        param: { id: "codex" },
        json: target,
      });
    expect(setDefault).toHaveBeenLastCalledWith({
      param: { id: "codex" },
      json: { ...target, accountRef: null },
    });
    expect(collectLogPayloads(vi.mocked(console.log))).toHaveLength(7);
    expect(JSON.parse(collectLogPayloads(vi.mocked(console.log))[0]!)).toEqual(
      result,
    );
    vi.mocked(console.log).mockClear();
    await runCommand(
      [...base, "list", "codex", ...flags.slice(0, -1)],
      register,
    );
    const printed = collectLogPayloads(vi.mocked(console.log)).join("\n");
    expect(printed).toContain(
      "Host: win32; connected: true; compatible: true; required protocol: 293",
    );
    expect(printed).toContain(
      "Sign-in start unavailable: host_platform_unsupported",
    );
    expect(printed).toContain(
      "Native logout: unsupported; profile usage: unavailable (machine/provider usage only)",
    );
  });
  it("does not issue a request with a missing host or an invalid name and does not retry rejected defaults", async () => {
    const rename = vi.fn();
    const setDefault = vi.fn(async () =>
      Response.json(
        { code: "account_registry_unavailable", message: "Unavailable" },
        { status: 409 },
      ),
    );
    stubServerApi({
      "v1.system.providers.:id.account-registry.rename.$post": rename,
      "v1.system.providers.:id.account-registry.default.$post": setDefault,
    });
    await expect(
      runCommand([...base, "rename", "codex", "a", "", ...flags], register),
    ).rejects.toThrow();
    await expect(
      runCommand(
        [...base, "rename", "codex", "a", "label", "--environment", "env"],
        register,
      ),
    ).rejects.toThrow();
    expect(rename).not.toHaveBeenCalled();
    vi.mocked(console.log).mockClear();
    await expect(
      runCommand([...base, "default", "codex", "a", ...flags], register),
    ).rejects.toThrow();
    expect(setDefault).toHaveBeenCalledTimes(1);
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      JSON.stringify(
        {
          ok: false,
          error: {
            code: "account_registry_unavailable",
            message: "HTTP 409: Unavailable",
          },
        },
        null,
        2,
      ),
    ]);
  });
});
