import { describe, expect, it } from "vitest";
import { createBbSdk } from "../src/core.js";
import { createHttpTransport } from "../src/transport-http.js";

describe("provider account binding SDK", () => {
  it("routes explicit capture and read independently using the exact environment and provider", async () => {
    const requests: {
      url: string;
      method: string | undefined;
      body: unknown;
    }[] = [];
    const sdk = createBbSdk({
      transport: createHttpTransport({
        baseUrl: "http://bb.test",
        runtime: "node",
        fetch: async (url, init) => {
          requests.push({
            url: String(url),
            method: init?.method,
            body:
              init?.body === undefined ? null : JSON.parse(String(init.body)),
          });
          return Response.json([]);
        },
      }),
    });
    await sdk.providers.accountBindings({
      environmentId: "environment-exact",
      providerId: "codex",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      url: "http://bb.test/api/v1/system/providers/codex/account-bindings?environmentId=environment-exact",
      method: "GET",
      body: null,
    });
    await sdk.providers.captureCurrentAccount({
      environmentId: "environment-exact",
      providerId: "codex",
    });
    expect(requests[1]).toEqual({
      url: "http://bb.test/api/v1/system/providers/codex/account-bindings/capture",
      method: "POST",
      body: { environmentId: "environment-exact" },
    });
  });
  it("routes bound model discovery with its exact scope", async () => {
    const requests: string[] = [];
    const sdk = createBbSdk({
      transport: createHttpTransport({
        baseUrl: "http://bb.test",
        runtime: "node",
        fetch: async (url) => {
          requests.push(String(url));
          return Response.json({ models: [] });
        },
      }),
    });
    await sdk.providers.models({
      environmentId: "env",
      providerId: "codex",
      accountBindingId: "binding",
    });
    const url = new URL(requests[0]!);
    expect(url.pathname).toBe("/api/v1/system/execution-options");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      environmentId: "env",
      providerId: "codex",
      accountBindingId: "binding",
    });
  });
  it("sends only an explicitly chosen binding on spawn without capture", async () => {
    const requests: unknown[] = [];
    const sdk = createBbSdk({
      transport: createHttpTransport({
        baseUrl: "http://bb.test",
        runtime: "node",
        fetch: async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)));
          return Response.json({ id: "thread" });
        },
      }),
    });
    const request = {
      projectId: "project",
      providerId: "codex",
      prompt: "hello",
      environment: { type: "reuse" as const, environmentId: "env" },
    };
    await sdk.threads.spawn(request);
    await sdk.threads.spawn({ ...request, accountBindingId: "binding" });
    expect(requests).toHaveLength(2);
    expect(requests[0]).not.toHaveProperty("accountBindingId");
    expect(requests[1]).toHaveProperty("accountBindingId", "binding");
  });
});
