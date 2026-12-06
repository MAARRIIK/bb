import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { dispatchOnlineRpcCommand } from "./command-dispatch.js";
import { hostDaemonOnlineRpcCommandSchema } from "@bb/host-daemon-contract";
import { RuntimeManager } from "./runtime-manager.js";
import type { CommandDispatchOptions } from "./command-dispatch-support.js";
import {
  DISPATCH_TEST_BRIDGE_LAUNCH,
  dispatchTestRuntimeBridgeLaunch,
  makeDispatchOptions,
} from "../test/command/dispatch-helpers.js";

const profileId = "profile_12345678-1234-4123-8123-123456789abc";

describe("host account profile management dispatch", () => {
  it("forwards pure registry operations with only the trusted bridge data scope", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-profile-dispatch-"));
    const runtimeManager = new RuntimeManager();
    const providerAccountProfilesList = vi.fn<
      NonNullable<CommandDispatchOptions["providerAccountProfilesList"]>
    >(async () => [{ profileId, state: "registered" }]);
    const providerAccountProfilesCreate = vi.fn<
      NonNullable<CommandDispatchOptions["providerAccountProfilesCreate"]>
    >(async () => ({ profileId }));
    const providerAccountProfilesRevoke = vi.fn<
      NonNullable<CommandDispatchOptions["providerAccountProfilesRevoke"]>
    >(async () => ({ ok: true }));
    const providerAccountCurrent =
      vi.fn<NonNullable<CommandDispatchOptions["providerAccountCurrent"]>>();
    const options = makeDispatchOptions({
      dataDir,
      runtimeManager,
      providerAccountProfilesList,
      providerAccountProfilesCreate,
      providerAccountProfilesRevoke,
      providerAccountCurrent,
    });
    try {
      const common = {
        providerId: "fake",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      };
      expect(
        await dispatchOnlineRpcCommand(
          { ...common, type: "provider.account.profiles.list" },
          options,
          new AbortController().signal,
        ),
      ).toEqual([{ profileId, state: "registered" }]);
      expect(
        await dispatchOnlineRpcCommand(
          { ...common, type: "provider.account.profiles.create" },
          options,
          new AbortController().signal,
        ),
      ).toEqual({ profileId });
      expect(
        await dispatchOnlineRpcCommand(
          { ...common, type: "provider.account.profiles.revoke", profileId },
          options,
          new AbortController().signal,
        ),
      ).toEqual({ ok: true });
      const bridgeLaunch = dispatchTestRuntimeBridgeLaunch(dataDir);
      expect(providerAccountProfilesList).toHaveBeenCalledExactlyOnceWith({
        providerId: "fake",
        bridgeLaunch,
      });
      expect(providerAccountProfilesCreate).toHaveBeenCalledExactlyOnceWith({
        providerId: "fake",
        bridgeLaunch,
      });
      expect(providerAccountProfilesRevoke).toHaveBeenCalledExactlyOnceWith({
        providerId: "fake",
        bridgeLaunch,
        profileId,
      });
      expect(providerAccountCurrent).not.toHaveBeenCalled();
    } finally {
      await runtimeManager.shutdownAll();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("rejects unavailable profile management before fetching a bridge artifact", async () => {
    const runtimeManager = new RuntimeManager();
    const fetchPluginHostArtifact = vi.fn();
    const options = makeDispatchOptions({
      runtimeManager,
      fetchPluginHostArtifact,
    });
    try {
      const common = {
        providerId: "fake",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      };
      for (const type of [
        "provider.account.profiles.list",
        "provider.account.profiles.create",
        "provider.account.profiles.revoke",
      ] as const)
        await expect(
          dispatchOnlineRpcCommand(
            hostDaemonOnlineRpcCommandSchema.parse({
              ...common,
              type,
              ...(type === "provider.account.profiles.revoke"
                ? { profileId }
                : {}),
            }),
            options,
            new AbortController().signal,
          ),
        ).rejects.toMatchObject({
          code: "provider_account_profiles_unsupported",
        });
      expect(fetchPluginHostArtifact).not.toHaveBeenCalled();
    } finally {
      await runtimeManager.shutdownAll();
    }
  });
});
