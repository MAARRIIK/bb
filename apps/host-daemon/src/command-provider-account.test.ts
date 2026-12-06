import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { providerAccountBindingSnapshotSchema } from "@bb/domain";
import { hostDaemonOnlineRpcCommandSchema } from "@bb/host-daemon-contract";
import { dispatchOnlineRpcCommand } from "./command-dispatch.js";
import { requireCommandAccountBinding } from "./command-provider-account.js";
import type { CommandDispatchOptions } from "./command-dispatch-support.js";
import { RuntimeManager } from "./runtime-manager.js";
import {
  DISPATCH_TEST_BRIDGE_LAUNCH,
  makeDispatchOptions,
} from "../test/command/dispatch-helpers.js";

const identity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "account-a", userId: "user-a" },
} as const;
const binding = providerAccountBindingSnapshotSchema.parse({
  bindingId: "binding-a",
  revision: 1,
  hostId: "host-a",
  providerId: "fake",
  identity,
});
const command = {
  type: "provider.account.current" as const,
  providerId: "fake",
  cwd: "/actual-workspace",
  bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
  contributedEnv: [],
  accountBinding: binding,
};

describe("host account binding guard", () => {
  it.each(["host", "provider"])(
    "rejects a wrong %s before artifact or provider calls",
    async (kind) => {
      const providerAccountCurrent = vi.fn<
        NonNullable<CommandDispatchOptions["providerAccountCurrent"]>
      >(async () => identity);
      const fetchPluginHostArtifact = vi.fn();
      const runtimeManager = new RuntimeManager();
      const options = makeDispatchOptions({
        runtimeManager,
        hostId: "host-a",
        providerAccountCurrent,
        fetchPluginHostArtifact,
      });
      try {
        await expect(
          dispatchOnlineRpcCommand(
            {
              ...command,
              accountBinding: {
                ...binding,
                ...(kind === "host"
                  ? { hostId: "host-b" }
                  : { providerId: "other" }),
              },
            },
            options,
            new AbortController().signal,
          ),
        ).rejects.toMatchObject({
          code: "provider_account_binding_target_mismatch",
        });
        expect(providerAccountCurrent).not.toHaveBeenCalled();
        expect(fetchPluginHostArtifact).not.toHaveBeenCalled();
      } finally {
        await runtimeManager.shutdownAll();
      }
    },
  );
  it("rejects profile and binding disagreement before artifact or provider calls", async () => {
    const registered = providerAccountBindingSnapshotSchema.parse({
      ...binding,
      identity: {
        ...identity,
        profile: {
          kind: "registered",
          profileId: "profile_12345678-1234-4123-8123-123456789abc",
          fingerprint: "a".repeat(64),
        },
      },
    });
    const providerAccountCurrent = vi.fn<
      NonNullable<CommandDispatchOptions["providerAccountCurrent"]>
    >(async () => identity);
    const listModels = vi.fn<CommandDispatchOptions["listModels"]>();
    const fetchPluginHostArtifact = vi.fn();
    const runtimeManager = new RuntimeManager();
    const options = makeDispatchOptions({
      runtimeManager,
      hostId: "host-a",
      providerAccountCurrent,
      listModels,
      fetchPluginHostArtifact,
    });
    try {
      for (const type of [
        "provider.account.current",
        "provider.list_models",
      ] as const)
        await expect(
          dispatchOnlineRpcCommand(
            {
              ...command,
              type,
              accountBinding: registered,
              accountProfile: { kind: "current" },
            },
            options,
            new AbortController().signal,
          ),
        ).rejects.toMatchObject({ code: "provider_account_profile_mismatch" });
      expect(providerAccountCurrent).not.toHaveBeenCalled();
      expect(listModels).not.toHaveBeenCalled();
      expect(fetchPluginHostArtifact).not.toHaveBeenCalled();
    } finally {
      await runtimeManager.shutdownAll();
    }
  });
  it("routes capture and validation with the actual cwd and exact snapshot", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bb-account-dispatch-"));
    const runtimeManager = new RuntimeManager();
    const providerAccountCurrent = vi.fn<
      NonNullable<CommandDispatchOptions["providerAccountCurrent"]>
    >(async () => identity);
    const options = makeDispatchOptions({
      runtimeManager,
      dataDir: directory,
      hostId: "host-a",
      providerAccountCurrent,
    });
    try {
      expect(
        await dispatchOnlineRpcCommand(
          command,
          options,
          new AbortController().signal,
        ),
      ).toEqual(identity);
      expect(providerAccountCurrent).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "fake",
          cwd: "/actual-workspace",
          accountBinding: binding,
          contributedEnv: [],
        }),
      );
      expect(
        await dispatchOnlineRpcCommand(
          { ...command, accountBinding: null },
          options,
          new AbortController().signal,
        ),
      ).toEqual(identity);
      expect(providerAccountCurrent.mock.calls[1]?.[0]).toMatchObject({
        accountBinding: null,
      });
    } finally {
      await runtimeManager.shutdownAll();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("keeps old unbound model commands compatible and retains typed account receipts", () => {
    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "provider.list_models",
        providerId: "fake",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        contributedEnv: [],
      }),
    ).toMatchObject({ type: "provider.list_models" });
    expect(() => requireCommandAccountBinding(command, {})).toThrow(
      "another host or provider",
    );
  });
});
