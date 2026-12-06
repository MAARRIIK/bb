import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { providerAccountBindingSnapshotSchema } from "@bb/domain";
import { dispatchCommand } from "./command-dispatch.js";
import {
  createHarness,
  DISPATCH_TEST_BRIDGE_LAUNCH,
  dispatchTestRuntimeBridgeLaunch,
} from "../test/command/dispatch-helpers.js";

const binding = providerAccountBindingSnapshotSchema.parse({
  bindingId: "metadata-binding",
  revision: 1,
  hostId: "host-a",
  providerId: "fake",
  identity: {
    evidenceVersion: 1,
    routeMode: "nativeDirect",
    assurance: "ephemeral-auth-owner-v1",
    profile: {
      kind: "registered",
      profileId: "profile_12345678-1234-4123-8123-123456789abc",
      fingerprint: "a".repeat(64),
    },
    account: { id: "account-a", userId: "user-a" },
  },
});
const source = { providerId: "fake", providerSessionId: null };

describe("accepted account scope on host metadata commands", () => {
  it("forwards the frozen binding and actual workspace through name, archive and cold unarchive", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-bound-metadata-"));
    const h = createHarness({ workspacePath: join(dataDir, "workspace") });
    const options = { ...h.dispatchOptions({ dataDir }), hostId: "host-a" };
    const rename = vi.spyOn(h.runtime, "renameThread");
    const archive = vi.spyOn(h.runtime, "archiveThread");
    const unarchive = vi.spyOn(h.runtime, "unarchiveThread");
    try {
      await h.manager.ensureEnvironment({
        environmentId: "env-a",
        workspacePath: h.workspace.path,
      });
      const target = {
        environmentId: "env-a",
        threadId: "thread-a",
        source,
        accountBinding: binding,
        cwd: h.workspace.path,
      };
      await dispatchCommand(
        { ...target, type: "thread.rename", title: "Scoped title" },
        options,
      );
      await dispatchCommand(
        {
          ...target,
          type: "thread.archive",
          workspaceContext: { workspacePath: h.workspace.path },
          providerId: "fake",
          providerThreadId: "native-thread-a",
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        },
        options,
      );
      await dispatchCommand(
        {
          ...target,
          type: "thread.unarchive",
          providerId: "fake",
          providerThreadId: "native-thread-a",
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        },
        options,
      );
      expect(rename).toHaveBeenCalledExactlyOnceWith({
        threadId: "thread-a",
        title: "Scoped title",
        accountBinding: binding,
        cwd: h.workspace.path,
      });
      const expected = {
        threadId: "thread-a",
        providerId: "fake",
        providerThreadId: "native-thread-a",
        bridgeLaunch: dispatchTestRuntimeBridgeLaunch(dataDir),
        accountBinding: binding,
        cwd: h.workspace.path,
      };
      expect(archive).toHaveBeenCalledExactlyOnceWith(expected);
      expect(unarchive).toHaveBeenCalledExactlyOnceWith(expected);
    } finally {
      await h.manager.shutdownAll();
      await rm(dataDir, { recursive: true, force: true });
      vi.restoreAllMocks();
    }
  });

  it("rejects rename bindings from another host or source provider before metadata or artifact work", async () => {
    const h = createHarness();
    const fetchPluginHostArtifact = vi.fn();
    const options = {
      ...h.dispatchOptions(),
      hostId: "host-a",
      fetchPluginHostArtifact,
    };
    const rename = vi.spyOn(h.runtime, "renameThread");
    try {
      for (const accountBinding of [
        { ...binding, hostId: "host-other" },
        { ...binding, providerId: "other" },
      ])
        await expect(
          dispatchCommand(
            {
              type: "thread.rename",
              environmentId: "env-missing",
              threadId: "thread-a",
              source,
              title: "Denied",
              accountBinding,
              cwd: "/workspace",
            },
            options,
          ),
        ).rejects.toMatchObject({
          code: "provider_account_binding_target_mismatch",
        });
      expect(rename).not.toHaveBeenCalled();
      expect(fetchPluginHostArtifact).not.toHaveBeenCalled();
    } finally {
      await h.manager.shutdownAll();
      vi.restoreAllMocks();
    }
  });

  it("rejects missing bound cold contexts while preserving the unbound rename no-op", async () => {
    const h = createHarness();
    const fetchPluginHostArtifact = vi.fn();
    const options = {
      ...h.dispatchOptions(),
      hostId: "host-a",
      fetchPluginHostArtifact,
    };
    try {
      await expect(
        dispatchCommand(
          {
            type: "thread.unarchive",
            environmentId: "env-missing",
            threadId: "thread-a",
            source,
            providerId: "fake",
            providerThreadId: "native-thread-a",
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
            accountBinding: binding,
          },
          options,
        ),
      ).rejects.toMatchObject({ code: "provider_account_context_unavailable" });
      await expect(
        dispatchCommand(
          {
            type: "thread.rename",
            environmentId: "env-missing",
            threadId: "thread-a",
            source,
            title: "Denied",
            accountBinding: binding,
            cwd: "/workspace",
          },
          options,
        ),
      ).rejects.toMatchObject({ code: "provider_account_context_unavailable" });
      expect(fetchPluginHostArtifact).not.toHaveBeenCalled();
      await expect(
        dispatchCommand(
          {
            type: "thread.rename",
            environmentId: "env-missing",
            threadId: "thread-a",
            source,
            title: "Legacy",
          },
          options,
        ),
      ).resolves.toEqual({});
    } finally {
      await h.manager.shutdownAll();
    }
  });
});
