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
const base = ["provider", "account", "profile", "sign-in"];
const waiting = {
  runId: "run-exact",
  state: "waiting",
  prompt: {
    kind: "device-code",
    verificationUrl: "https://auth.openai.com/codex/device",
    userCode: "OWNER-CODE",
  },
};
describe("explicit owner profile sign-in CLI", () => {
  setupCommandOutputTestEnvironment();
  it("sends stable start identity and run-only status/cancel/capture without auto polling or capture", async () => {
    const start = vi.fn(async () => waiting);
    const status = vi.fn(async () => waiting);
    const cancel = vi.fn(async () => ({
      ...waiting,
      state: "cancelled",
      prompt: undefined,
    }));
    const capture = vi.fn(async () => ({
      created: true,
      binding: { bindingId: "binding-exact" },
    }));
    stubServerApi({
      "v1.system.providers.codex.account-profiles.sign-in.start.$post": start,
      "v1.system.providers.codex.account-profiles.sign-in.status.$post": status,
      "v1.system.providers.codex.account-profiles.sign-in.cancel.$post": cancel,
      "v1.system.providers.codex.account-profiles.sign-in.capture.$post":
        capture,
    });
    await runCommand(
      [
        ...base,
        "start",
        profileId,
        "--environment",
        "env",
        "--expected-host",
        "host",
        "--client-request",
        "stable-owner-action",
        "--json",
      ],
      register,
    );
    expect(start).toHaveBeenCalledWith({
      json: {
        environmentId: "env",
        expectedHostId: "host",
        profileId,
        clientRequestId: "stable-owner-action",
      },
    });
    expect(status).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
    for (const operation of ["status", "cancel", "capture"])
      await runCommand([...base, operation, "run-exact", "--json"], register);
    for (const operation of [status, cancel, capture])
      expect(operation).toHaveBeenCalledWith({ json: { runId: "run-exact" } });
    expect(collectLogPayloads(vi.mocked(console.log))[0]).toBe(
      JSON.stringify(waiting, null, 2),
    );
  });
  it("requires explicit host and stable client request before HTTP", async () => {
    const start = vi.fn();
    stubServerApi({
      "v1.system.providers.codex.account-profiles.sign-in.start.$post": start,
    });
    await expect(
      runCommand(
        [
          ...base,
          "start",
          profileId,
          "--environment",
          "env",
          "--expected-host",
          "host",
        ],
        register,
      ),
    ).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
  });
  it.each(["failed", "expired", "uncertain"])(
    "preserves the %s run snapshot and exits non-zero in text and JSON",
    async (state) => {
      for (const json of [false, true]) {
        const result = { ...waiting, state, prompt: undefined };
        const status = vi.fn(async () => result);
        stubServerApi({
          "v1.system.providers.codex.account-profiles.sign-in.status.$post":
            status,
        });
        vi.mocked(console.log).mockClear();
        await expect(
          runCommand(
            [...base, "status", "run-exact", ...(json ? ["--json"] : [])],
            register,
          ),
        ).rejects.toThrow("process.exit:1");
        const output = collectLogPayloads(vi.mocked(console.log));
        expect(output).toEqual([
          json
            ? JSON.stringify(result, null, 2)
            : `Profile sign-in run-exact: ${state}`,
        ]);
        expect(status).toHaveBeenCalledOnce();
      }
    },
  );
});
