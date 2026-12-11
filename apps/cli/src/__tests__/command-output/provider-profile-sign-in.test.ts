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
  it.each(["logged_out", "failed", "uncertain"] as const)(
    "reports native logout %s with a stable action ID without substituting login or revocation",
    async (state) => {
      for (const json of [false, true]) {
        const result = {
          ...waiting,
          operation: "logout",
          state,
          prompt: undefined,
        };
        const logout = vi.fn(async () => result);
        const revoke = vi.fn();
        const start = vi.fn();
        stubServerApi({
          "v1.system.providers.:id.account-profiles.logout.$post": logout,
          "v1.system.providers.:id.account-profiles.revoke.$post": revoke,
          "v1.system.providers.codex.account-profiles.sign-in.start.$post":
            start,
        });
        vi.mocked(console.log).mockClear();
        const request = runCommand(
          [
            "provider",
            "account",
            "profile",
            "logout",
            "codex",
            profileId,
            "--environment",
            "env",
            "--expected-host",
            "host",
            "--client-request",
            "stable-logout",
            ...(json ? ["--json"] : []),
          ],
          register,
        );
        if (state === "logged_out") await request;
        else await expect(request).rejects.toThrow("process.exit:1");
        expect(logout).toHaveBeenCalledWith({
          param: { id: "codex" },
          json: {
            environmentId: "env",
            expectedHostId: "host",
            profileId,
            clientRequestId: "stable-logout",
          },
        });
        expect(start).not.toHaveBeenCalled();
        expect(revoke).not.toHaveBeenCalled();
        expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
          json
            ? JSON.stringify(result, null, 2)
            : `Profile logout ${result.runId}: ${state}`,
        ]);
      }
    },
  );
  it("reports unsupported native logout in text and JSON without invoking revoke or starting login", async () => {
    for (const json of [false, true]) {
      const logout = vi.fn(async () =>
        Response.json(
          {
            code: "account_profile_logout_unsupported",
            message: "Native profile logout is unsupported",
          },
          { status: 409 },
        ),
      );
      const revoke = vi.fn();
      const start = vi.fn();
      stubServerApi({
        "v1.system.providers.:id.account-profiles.logout.$post": logout,
        "v1.system.providers.:id.account-profiles.revoke.$post": revoke,
        "v1.system.providers.codex.account-profiles.sign-in.start.$post": start,
      });
      vi.mocked(console.log).mockClear();
      await expect(
        runCommand(
          [
            "provider",
            "account",
            "profile",
            "logout",
            "unsupported-provider",
            profileId,
            "--environment",
            "env",
            "--expected-host",
            "host",
            "--client-request",
            "stable-logout",
            ...(json ? ["--json"] : []),
          ],
          register,
        ),
      ).rejects.toThrow("process.exit:1");
      expect(logout).toHaveBeenCalledOnce();
      expect(logout).toHaveBeenCalledWith({
        param: { id: "unsupported-provider" },
        json: {
          environmentId: "env",
          expectedHostId: "host",
          profileId,
          clientRequestId: "stable-logout",
        },
      });
      expect(revoke).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      const output = collectLogPayloads(vi.mocked(console.log));
      if (json)
        expect(output.map((line) => JSON.parse(line))).toEqual([
          {
            ok: false,
            error: {
              code: "account_profile_logout_unsupported",
              message: "HTTP 409: Native profile logout is unsupported",
            },
          },
        ]);
      else expect(output).toEqual([]);
    }
  });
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
      "v1.system.providers.codex.account-profiles.sign-in.continue.$post":
        status,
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
    for (const operation of ["continue", "status", "cancel", "capture"])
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
      for (const operation of [
        "start",
        "continue",
        "status",
        "cancel",
      ] as const) {
        for (const json of [false, true]) {
          const result = { ...waiting, state, prompt: undefined };
          const status = vi.fn(async () => result);
          stubServerApi({
            ["v1.system.providers.codex.account-profiles.sign-in." +
            operation +
            ".$post"]: status,
          });
          vi.mocked(console.log).mockClear();
          await expect(
            runCommand(
              operation === "start"
                ? [
                    ...base,
                    operation,
                    profileId,
                    "--environment",
                    "env",
                    "--expected-host",
                    "host",
                    "--client-request",
                    "stable",
                    ...(json ? ["--json"] : []),
                  ]
                : [
                    ...base,
                    operation,
                    "run-exact",
                    ...(json ? ["--json"] : []),
                  ],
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
      }
    },
  );
});
