import { describe, it, expect, vi } from "vitest";
import {
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import { registerWebCommands } from "../../commands/web.js";
const id = "11111111-1111-4111-8111-111111111111";
const register = (program: Parameters<typeof registerWebCommands>[0]) =>
  registerWebCommands(program, () => "http://server");
describe("bb web shared SDK", () => {
  setupCommandOutputTestEnvironment();
  it("reads route availability and creates a named signed-out host profile without starting login", async () => {
    const catalog = vi.fn(async () => ({ providers: [] })),
      create = vi.fn(async () => ({ id, state: "signed-out" }));
    stubServerApi({
      "v1.web-connections.catalog.$get": catalog,
      "v1.web-connections.create.$post": create,
    });
    await runCommand(["web", "catalog"], register);
    await runCommand(
      [
        "web",
        "create",
        "--host",
        "host-a",
        "--provider",
        "kimi-web",
        "--name",
        "Account A",
      ],
      register,
    );
    expect(create).toHaveBeenCalledExactlyOnceWith({
      json: { hostId: "host-a", providerId: "kimi-web", label: "Account A" },
    });
    expect(catalog).toHaveBeenCalledOnce();
  });
  it("sends the exact profile revision and native window generation through the common action", async () => {
    const act = vi.fn(async () => ({ id, state: "manual-login" }));
    stubServerApi({ "v1.web-connections.action.$post": act });
    await runCommand(
      [
        "web",
        "login",
        id,
        "--revision",
        "7",
        "--host",
        "host-a",
        "--desktop",
        "window-a",
        "--generation",
        "native-a",
      ],
      register,
    );
    expect(act).toHaveBeenCalledExactlyOnceWith({
      json: {
        profileId: id,
        expectedRevision: 7,
        operation: "login",
        target: {
          hostId: "host-a",
          instanceId: "window-a",
          generation: "native-a",
        },
      },
    });
  });
  it("rejects an incomplete target locally without opening native auth", async () => {
    const act = vi.fn();
    stubServerApi({ "v1.web-connections.action.$post": act });
    await expect(
      runCommand(
        ["web", "login", id, "--revision", "7", "--host", "host-a"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(act).not.toHaveBeenCalled();
  });
  it("preserves cleanup-required output and reports incomplete logout as failure", async () => {
    const act = vi.fn(async () => ({ id, state: "cleanup-required" }));
    stubServerApi({ "v1.web-connections.action.$post": act });
    await expect(
      runCommand(["web", "logout", id, "--revision", "9"], register),
    ).rejects.toThrow("process.exit:1");
    expect(
      vi
        .mocked(console.log)
        .mock.calls.some(
          ([line]) => JSON.parse(String(line)).state === "cleanup-required",
        ),
    ).toBe(true);
    expect(act).toHaveBeenCalledExactlyOnceWith({
      json: {
        profileId: id,
        expectedRevision: 9,
        operation: "logout",
        target: null,
      },
    });
  });
});
