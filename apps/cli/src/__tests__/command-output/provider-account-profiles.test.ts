import { describe, expect, it, vi } from "vitest";
import {
  setupCommandOutputTestEnvironment,
  collectLogPayloads,
  runCommand,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { registerProviderCommands } from "../../commands/provider.js";

const profileId = "profile_00000000-0000-4000-8000-000000000001";
const register: CommandRegistrar = (program) =>
  registerProviderCommands(program, () => "http://server");
const base = ["provider", "account"];
const scope = ["codex", "--environment", "env", "--json"];
const metadata = { hostId: "host-original", providerId: "codex", profileId };
describe("bb provider account profile", () => {
  setupCommandOutputTestEnvironment();
  it("passes an explicit machine pin to both list and create", async () => {
    const list = vi.fn(async () => ({
      hostId: "host",
      providerId: "codex",
      profiles: [],
    }));
    const create = vi.fn(async () => metadata);
    stubServerApi({
      "v1.system.providers.:id.account-profiles.$get": list,
      "v1.system.providers.:id.account-profiles.$post": create,
    });
    for (const operation of ["list", "create"])
      await runCommand(
        [
          ...base,
          "profile",
          operation,
          ...scope,
          "--expected-host",
          "host-original",
        ],
        register,
      );
    expect(list).toHaveBeenCalledWith({
      param: { id: "codex" },
      query: { environmentId: "env", expectedHostId: "host-original" },
    });
    expect(create).toHaveBeenCalledWith({
      param: { id: "codex" },
      json: { environmentId: "env", expectedHostId: "host-original" },
    });
  });
  it("lists and creates empty profiles independently without capture", async () => {
    const listed = {
      hostId: metadata.hostId,
      providerId: "codex",
      profiles: [{ profileId, state: "registered" }],
    };
    const get = vi.fn(async () => listed);
    const create = vi.fn(async () => metadata);
    const capture = vi.fn();
    stubServerApi({
      "v1.system.providers.:id.account-profiles.$get": get,
      "v1.system.providers.:id.account-profiles.$post": create,
      "v1.system.providers.:id.account-bindings.capture.$post": capture,
    });
    await runCommand([...base, "profile", "list", ...scope], register);
    await runCommand([...base, "profile", "create", ...scope], register);
    expect(get).toHaveBeenCalledWith({
      param: { id: "codex" },
      query: { environmentId: "env" },
    });
    expect(create).toHaveBeenCalledWith({
      param: { id: "codex" },
      json: { environmentId: "env" },
    });
    expect(capture).not.toHaveBeenCalled();
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      JSON.stringify(listed, null, 2),
      JSON.stringify(metadata, null, 2),
    ]);
  });
  it("freezes the list host for registered capture and supports exact retry without another list", async () => {
    const list = vi.fn(async () => ({
      hostId: "host-original",
      providerId: "codex",
      profiles: [{ profileId, state: "registered" }],
    }));
    const capture = vi.fn(async () => ({
      created: false,
      binding: { bindingId: "binding" },
    }));
    stubServerApi({
      "v1.system.providers.:id.account-profiles.$get": list,
      "v1.system.providers.:id.account-bindings.capture.$post": capture,
    });
    await runCommand(
      [...base, "capture", ...scope, "--profile", profileId],
      register,
    );
    await runCommand(
      [
        ...base,
        "capture",
        ...scope,
        "--profile",
        profileId,
        "--expected-host",
        "host-original",
      ],
      register,
    );
    expect(list).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledTimes(2);
    for (const call of capture.mock.calls)
      expect(call).toEqual([
        {
          param: { id: "codex" },
          json: {
            environmentId: "env",
            accountProfile: { kind: "registered", profileId },
            expectedHostId: "host-original",
          },
        },
      ]);
  });
  it("pins revoke to one listed host and accepts explicit retry of that exact host", async () => {
    const list = vi.fn(async () => ({
      hostId: "host-original",
      providerId: "codex",
      profiles: [],
    }));
    const revoke = vi.fn(async () => ({
      ...metadata,
      ok: true,
      state: "revoked",
    }));
    stubServerApi({
      "v1.system.providers.:id.account-profiles.$get": list,
      "v1.system.providers.:id.account-profiles.revoke.$post": revoke,
    });
    await runCommand(
      [
        ...base,
        "profile",
        "revoke",
        "codex",
        profileId,
        "--environment",
        "env",
        "--json",
      ],
      register,
    );
    await runCommand(
      [
        ...base,
        "profile",
        "revoke",
        "codex",
        profileId,
        "--environment",
        "env",
        "--expected-host",
        "host-original",
        "--json",
      ],
      register,
    );
    expect(list).toHaveBeenCalledTimes(1);
    for (const call of revoke.mock.calls)
      expect(call).toEqual([
        {
          param: { id: "codex" },
          json: {
            environmentId: "env",
            profileId,
            expectedHostId: "host-original",
          },
        },
      ]);
  });
  it("rejects malformed or partial selectors before HTTP", async () => {
    const get = vi.fn();
    const post = vi.fn();
    stubServerApi({
      "v1.system.providers.:id.account-profiles.$get": get,
      "v1.system.providers.:id.account-bindings.capture.$post": post,
      "v1.system.providers.:id.account-profiles.revoke.$post": post,
    });
    for (const args of [
      [...base, "capture", ...scope, "--profile", "/private/profile"],
      [...base, "capture", ...scope, "--expected-host", "host"],
      [
        ...base,
        "profile",
        "revoke",
        "codex",
        "current",
        "--environment",
        "env",
      ],
      [...base, "profile", "create", "codex"],
    ])
      await expect(runCommand(args, register)).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
  it.each(["capture", "revoke", "create"] as const)(
    "reports %s failure without false success or guessed-current retry",
    async (operation) => {
      const get = vi.fn(async () => ({
        hostId: "host-original",
        providerId: "codex",
        profiles: [],
      }));
      const post = vi.fn(async () =>
        Response.json(
          {
            code: "account_profile_unavailable",
            message: "Unconfirmed; retry exact target",
          },
          { status: 409 },
        ),
      );
      stubServerApi({
        "v1.system.providers.:id.account-profiles.$get": get,
        "v1.system.providers.:id.account-profiles.$post": post,
        "v1.system.providers.:id.account-profiles.revoke.$post": post,
        "v1.system.providers.:id.account-bindings.capture.$post": post,
      });
      const args =
        operation === "capture"
          ? [
              ...base,
              "capture",
              ...scope,
              "--profile",
              profileId,
              "--expected-host",
              "host-original",
            ]
          : operation === "revoke"
            ? [
                ...base,
                "profile",
                "revoke",
                "codex",
                profileId,
                "--environment",
                "env",
                "--expected-host",
                "host-original",
                "--json",
              ]
            : [...base, "profile", "create", ...scope];
      await expect(runCommand(args, register)).rejects.toThrow();
      expect(post).toHaveBeenCalledTimes(1);
      expect(get).not.toHaveBeenCalled();
      expect(
        collectLogPayloads(vi.mocked(console.log)).map((value) =>
          JSON.parse(value),
        ),
      ).toEqual([
        {
          ok: false,
          error: {
            code: "account_profile_unavailable",
            message: "HTTP 409: Unconfirmed; retry exact target",
          },
        },
      ]);
    },
  );
});
