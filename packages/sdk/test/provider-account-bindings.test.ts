import { describe, expect, it } from "vitest";
import { createBbSdk } from "../src/core.js";
import { createHttpTransport } from "../src/transport-http.js";

describe("provider account binding SDK", () => {
  it("refuses account selectors on machine usage before HTTP instead of dropping the requested account", async () => {
    let calls = 0;
    const sdk = createBbSdk({
      transport: createHttpTransport({
        baseUrl: "http://bb.test",
        runtime: "node",
        fetch: async () => {
          calls++;
          return Response.json({});
        },
      }),
    });
    for (const key of [
      "accountBindingId",
      "accountBinding",
      "accountRef",
      "accountProfile",
      "environmentId",
    ]) {
      const scope = {
        hostId: "host",
        providerId: "codex",
        [key]: "selected-account",
      };
      await expect(sdk.system.usageLimits(scope)).rejects.toThrow(
        "Machine usage does not accept account selectors",
      );
    }
    expect(calls).toBe(0);
  });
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

it("sends pure profile requests and freezes the exact registered selector and host on repeated capture", async () => {
  const profileId = "profile_00000000-0000-4000-8000-000000000001";
  const requests: { url: string; method: string | undefined; body: unknown }[] =
    [];
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://bb.test",
      runtime: "node",
      fetch: async (url, init) => {
        requests.push({
          url: String(url),
          method: init?.method,
          body: init?.body === undefined ? null : JSON.parse(String(init.body)),
        });
        return Response.json({
          hostId: "host-original",
          providerId: "codex",
          profileId,
          profiles: [],
        });
      },
    }),
  });
  const scope = { environmentId: "environment-exact", providerId: "codex" };
  await sdk.providers.experimental_accountProfiles.list(scope);
  await sdk.providers.experimental_accountProfiles.create(scope);
  await sdk.providers.experimental_accountProfiles.list({
    ...scope,
    expectedHostId: "host-original",
  });
  await sdk.providers.experimental_accountProfiles.create({
    ...scope,
    expectedHostId: "host-original",
  });
  await sdk.providers.experimental_accountProfiles.revoke({
    ...scope,
    profileId,
    expectedHostId: "host-original",
  });
  const input = {
    ...scope,
    accountProfile: { kind: "registered" as const, profileId },
    expectedHostId: "host-original",
  };
  await sdk.providers.captureCurrentAccount(input);
  await sdk.providers.captureCurrentAccount(input);
  expect(requests).toEqual([
    {
      url: "http://bb.test/api/v1/system/providers/codex/account-profiles?environmentId=environment-exact",
      method: "GET",
      body: null,
    },
    {
      url: "http://bb.test/api/v1/system/providers/codex/account-profiles",
      method: "POST",
      body: { environmentId: scope.environmentId },
    },
    {
      url: "http://bb.test/api/v1/system/providers/codex/account-profiles?environmentId=environment-exact&expectedHostId=host-original",
      method: "GET",
      body: null,
    },
    {
      url: "http://bb.test/api/v1/system/providers/codex/account-profiles",
      method: "POST",
      body: {
        environmentId: scope.environmentId,
        expectedHostId: "host-original",
      },
    },
    {
      url: "http://bb.test/api/v1/system/providers/codex/account-profiles/revoke",
      method: "POST",
      body: {
        environmentId: scope.environmentId,
        profileId,
        expectedHostId: "host-original",
      },
    },
    ...[1, 2].map(() => ({
      url: "http://bb.test/api/v1/system/providers/codex/account-bindings/capture",
      method: "POST",
      body: {
        environmentId: scope.environmentId,
        accountProfile: input.accountProfile,
        expectedHostId: "host-original",
      },
    })),
  ]);
});
it("reports profile failure once without creating or capturing a guessed replacement", async () => {
  const urls: string[] = [];
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://bb.test",
      runtime: "node",
      fetch: async (url) => {
        urls.push(String(url));
        return Response.json(
          {
            code: "account_profile_revoke_unavailable",
            message: "Host confirmation unavailable",
          },
          { status: 409 },
        );
      },
    }),
  });
  await expect(
    sdk.providers.experimental_accountProfiles.revoke({
      providerId: "codex",
      environmentId: "env",
      profileId: "profile_00000000-0000-4000-8000-000000000001",
      expectedHostId: "host",
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(urls).toEqual([
    "http://bb.test/api/v1/system/providers/codex/account-profiles/revoke",
  ]);
});

it("routes Codex owner sign-in only through explicit no-retry POST actions with limited payloads", async () => {
  const requests: { url: string; method: string | undefined; body: unknown }[] =
    [];
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://bb.test",
      runtime: "node",
      fetch: async (url, init) => {
        requests.push({
          url: String(url),
          method: init?.method,
          body: JSON.parse(String(init?.body)),
        });
        return Response.json({});
      },
    }),
  });
  const area = sdk.providers.experimental_accountProfiles.signIn;
  await area.start({
    environmentId: "env",
    expectedHostId: "host",
    profileId: "profile_00000000-0000-4000-8000-000000000001",
    clientRequestId: "same-action",
  });
  await area.status({ runId: "same-run" });
  await area.continue({ runId: "same-run" });
  await area.cancel({ runId: "same-run" });
  await area.capture({ runId: "same-run" });
  expect(requests.map((request) => new URL(request.url).pathname)).toEqual(
    ["start", "status", "continue", "cancel", "capture"].map(
      (operation) =>
        "/api/v1/system/providers/codex/account-profiles/sign-in/" + operation,
    ),
  );
  expect(requests.every((request) => request.method === "POST")).toBe(true);
  expect(requests[0]?.body).toEqual({
    environmentId: "env",
    expectedHostId: "host",
    profileId: "profile_00000000-0000-4000-8000-000000000001",
    clientRequestId: "same-action",
  });
  expect(requests.slice(1).map((request) => request.body)).toEqual([
    { runId: "same-run" },
    { runId: "same-run" },
    { runId: "same-run" },
    { runId: "same-run" },
  ]);
});
