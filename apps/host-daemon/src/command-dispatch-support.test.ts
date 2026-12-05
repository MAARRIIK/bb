import { CompetingTurnError } from "@bb/agent-runtime";
import { COMPETING_TURN_ERROR_CODE } from "@bb/host-daemon-contract";
import { BRIDGE_JSON_RPC_ERRORS } from "@bb/provider-bridge-protocol";
import { JsonRpcResponseError } from "@bb/provider-bridge-protocol/bridge-kit";
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CommandDispatchError,
  getErrorCode,
  isExpectedOnlineRpcFailureError,
  resolveRuntimeBridgeLaunch,
} from "./command-dispatch-support.js";

describe("command dispatch support", () => {
  it("preserves private credential policy from server wire launch through artifact resolution", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "bb-private-launch-"));
    const body = Buffer.from("export const experimental_providerBridge = {};");
    try {
      const launch = await resolveRuntimeBridgeLaunch(
        {
          pluginId: "provider-openrouter",
          source: {
            kind: "artifact",
            digest: createHash("sha256").update(body).digest("hex"),
            byteLength: body.length,
          },
          capabilities: {
            providerInstallation: true,
            supportsServiceTier: false,
            supportsThreadArchive: false,
            supportsThreadRename: false,
            permissionModes: ["full"],
            fork: "checkpoint",
          },
          providerOptions: {},
          envPassthrough: [],
          privateEnvNames: ["OPENROUTER_API_KEY"],
        },
        {
          dataDir,
          fetchPluginHostArtifact: async () =>
            (async function* () {
              yield body;
            })(),
          logger: { debug: () => {}, warn: () => {} },
        },
      );
      expect(launch).toMatchObject({
        pluginId: "provider-openrouter",
        privateEnvNames: ["OPENROUTER_API_KEY"],
      });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
  it("reports a runtime competing-turn refusal with the contract error code", () => {
    expect(getErrorCode(new CompetingTurnError("thread-1"))).toBe(
      COMPETING_TURN_ERROR_CODE,
    );
    expect(
      getErrorCode(
        new CommandDispatchError(
          COMPETING_TURN_ERROR_CODE,
          "Refusing to start a competing turn while thread-1 is still starting",
        ),
      ),
    ).toBe("competing_turn");
    expect(getErrorCode(new Error("Refusing to start a competing turn"))).toBe(
      "command_failed",
    );
  });

  it("classifies a bridge missing-executable rejection without sniffing its message", () => {
    expect(
      getErrorCode(
        new JsonRpcResponseError(
          BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE,
          "bb could not find the Codex CLI on this machine.",
        ),
      ),
    ).toBe("missing_executable");
    expect(
      getErrorCode(
        new JsonRpcResponseError(
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          "bb could not find the Codex CLI on this machine.",
        ),
      ),
    ).toBe("command_failed");
  });

  it("classifies oversized file reads as expected RPC failures", () => {
    expect(
      isExpectedOnlineRpcFailureError(
        new CommandDispatchError("file_too_large", "File exceeds the limit"),
      ),
    ).toBe(true);
  });
});
