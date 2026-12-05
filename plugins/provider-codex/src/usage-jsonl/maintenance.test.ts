import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCodexAuthFile } from "../ai/codex-auth.js";
import { resetChatGptCloudflareCookiesForTests } from "../ai/chatgpt-fetch.js";
import { getCodexProviderUsage } from "../bridge/provider-maintenance.js";
import * as reader from "./reader.js";
import { event, jsonl, NOW, OBSERVED } from "./fixtures/events.js";

vi.mock("../ai/codex-auth.js", () => ({ readCodexAuthFile: vi.fn() }));
vi.mock("@get-bb/plugin-sdk/provider-bridge", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@get-bb/plugin-sdk/provider-bridge")
  >()),
  experimental_resolveExecutablePath: vi.fn(async () => "/test/codex"),
}));

describe("existing Codex host usage fallback wiring", () => {
  let home: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-fallback-"));
    await fs.mkdir(path.join(home, "sessions"));
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    vi.mocked(readCodexAuthFile).mockResolvedValue({
      state: "ok",
      authPath: "/unused",
      credentials: {
        type: "chatgpt",
        accountId: "account-a",
        accountEmail: "a@example.com",
        accessToken: "synthetic-test-value",
        expired: false,
        planType: "pro",
        isFedrampAccount: false,
      },
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetChatGptCloudflareCookiesForTests();
    await fs.rm(home, { recursive: true, force: true });
  });
  const read = () => getCodexProviderUsage({ CODEX_HOME: home });

  it.each(["http", "network", "malformed", "bad-json"])(
    "invokes the bounded reader on the same host after %s failure and preserves observedAt",
    async (failure) => {
      await fs.writeFile(path.join(home, "sessions/a.jsonl"), jsonl(event()));
      const scan = vi.spyOn(reader, "readCodexLimitSnapshot");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          if (failure === "network") throw new Error("offline");
          return failure === "http"
            ? new Response("unavailable", { status: 503 })
            : new Response(
                failure === "bad-json"
                  ? "{"
                  : '{"rate_limit":{"primary_window":"bad"}}',
                { status: 200 },
              );
        }),
      );
      expect(await read()).toMatchObject({
        supported: true,
        usage: {
          status: "ok",
          source: "local-jsonl",
          observedAt: OBSERVED,
          accountKey: "openai:chatgpt:account-a",
          accountEmail: "a@example.com",
          windows: [
            { usedPercent: 42, label: expect.stringContaining("Last known") },
            {},
          ],
        },
      });
      expect(scan).toHaveBeenCalledOnce();
      expect(scan).toHaveBeenCalledWith(
        expect.objectContaining({
          codexHome: home,
          accountKey: "openai:chatgpt:account-a",
          sourceAccountKey: null,
        }),
      );
    },
  );

  it("keeps live success primary without reading JSONL", async () => {
    await fs.writeFile(
      path.join(home, "sessions/a.jsonl"),
      jsonl(event({ used: 99 })),
    );
    const scan = vi.spyOn(reader, "readCodexLimitSnapshot");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          plan_type: "pro",
          rate_limit: {
            primary_window: {
              used_percent: 5,
              reset_at: NOW / 1000 + 300,
              limit_window_seconds: 18_000,
            },
          },
        }),
      ),
    );
    expect(await read()).toMatchObject({
      usage: { status: "ok", windows: [{ usedPercent: 5 }] },
    });
    expect(scan).not.toHaveBeenCalled();
  });

  it.each([null, "account-b"])(
    "does not attribute %s session data to the signed-in account",
    async (accountId) => {
      await fs.writeFile(
        path.join(home, "sessions/a.jsonl"),
        jsonl(event({ accountId })),
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("unavailable", { status: 503 })),
      );
      expect(await read()).toMatchObject({
        usage: {
          status: "error",
          message: "Codex usage request failed (HTTP 503).",
        },
      });
    },
  );

  it("preserves authentication expiry instead of substituting a historical snapshot", async () => {
    await fs.writeFile(path.join(home, "sessions/a.jsonl"), jsonl(event()));
    const scan = vi.spyOn(reader, "readCodexLimitSnapshot");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("expired", { status: 401 })),
    );
    expect(await read()).toEqual({
      supported: true,
      usage: { status: "expired" },
    });
    expect(scan).not.toHaveBeenCalled();
  });
});
