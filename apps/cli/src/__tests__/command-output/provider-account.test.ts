import { describe, expect, it, vi } from "vitest";
import {
  setupCommandOutputTestEnvironment,
  collectLogPayloads,
  runCommand,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import { registerProviderCommands } from "../../commands/provider.js";
import { registerThreadCommands } from "../../commands/thread/index.js";
import { makeThread } from "../helpers/command-output-fixtures.js";

describe("bb provider account", () => {
  setupCommandOutputTestEnvironment();
  const register: CommandRegistrar = (program) =>
    registerProviderCommands(program, () => "http://server");
  const binding = {
    bindingId: "binding",
    hostId: "host",
    providerId: "codex",
    revision: 1,
    profileKind: "current",
    profileId: null,
    createdAt: 1,
    revokedAt: null,
  };
  it("lists metadata without capturing and preserves JSON output", async () => {
    const get = vi.fn(async () => [binding]);
    const post = vi.fn();
    stubServerApi({
      "v1.system.providers.:id.account-bindings.$get": get,
      "v1.system.providers.:id.account-bindings.capture.$post": post,
    });
    await runCommand(
      [
        "provider",
        "account",
        "list",
        "codex",
        "--environment",
        "env",
        "--json",
      ],
      register,
    );
    expect(get).toHaveBeenCalledWith({
      param: { id: "codex" },
      query: { environmentId: "env" },
    });
    expect(post).not.toHaveBeenCalled();
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      JSON.stringify([binding], null, 2),
    ]);
  });
  it("captures only through the explicit command and requires environment", async () => {
    const post = vi.fn(async () => ({ binding, created: false }));
    stubServerApi({
      "v1.system.providers.:id.account-bindings.capture.$post": post,
    });
    await runCommand(
      [
        "provider",
        "account",
        "capture",
        "codex",
        "--environment",
        "env",
        "--json",
      ],
      register,
    );
    expect(post).toHaveBeenCalledWith({
      param: { id: "codex" },
      json: { environmentId: "env" },
    });
    post.mockClear();
    await expect(
      runCommand(["provider", "account", "capture", "codex"], register),
    ).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });
  it("requires exact bound-model scope and forwards the binding without capture", async () => {
    const get = vi.fn(async () => ({
      providers: [],
      models: [],
      selectedOnlyModels: [],
      modelLoadError: null,
    }));
    stubServerApi({ "v1.system.execution-options.$get": get });
    await expect(
      runCommand(
        ["provider", "models", "codex", "--account-binding", "binding"],
        register,
      ),
    ).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
    await runCommand(
      [
        "provider",
        "models",
        "codex",
        "--environment",
        "env",
        "--account-binding",
        "binding",
        "--json",
      ],
      register,
    );
    expect(get).toHaveBeenCalledWith({
      query: {
        providerId: "codex",
        environmentId: "env",
        accountBindingId: "binding",
      },
    });
  });
  it("previews an exact account catalog on the explicitly selected machine and project before provisioning", async () => {
    const get = vi.fn(async () => ({
      providers: [],
      models: [],
      selectedOnlyModels: [],
      modelLoadError: null,
    }));
    stubServerApi({
      "v1.system.execution-options.$get": get,
      "v1.hosts.$get": vi.fn(async () => [
        { id: "host-a", name: "Machine A", status: "connected" },
      ]),
    });
    await runCommand(
      [
        "provider",
        "models",
        "codex",
        "--machine",
        "host-a",
        "--project",
        "project-a",
        "--account-binding",
        "binding-a",
        "--json",
      ],
      register,
    );
    expect(get).toHaveBeenCalledWith({
      query: {
        hostId: "host-a",
        projectId: "project-a",
        providerId: "codex",
        accountBindingId: "binding-a",
      },
    });
  });
  it("forwards a binding only when the caller selects it during spawn", async () => {
    const post = vi.fn(async () =>
      makeThread({ id: "thread", projectId: "project", providerId: "codex" }),
    );
    stubServerApi({ "v1.threads.$post": post });
    const threads: CommandRegistrar = (program) =>
      registerThreadCommands(program, () => "http://server");
    await runCommand(
      [
        "thread",
        "spawn",
        "--project",
        "project",
        "--provider",
        "codex",
        "--prompt",
        "hello",
        "--account-binding",
        "binding",
      ],
      threads,
    );
    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({
        accountBindingId: "binding",
        providerId: "codex",
      }),
    });
  });
});
