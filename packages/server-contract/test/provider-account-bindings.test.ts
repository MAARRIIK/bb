import { describe, expect, it } from "vitest";
import {
  providerAccountBindingScopeSchema,
  providerAccountBindingInfoSchema,
  createThreadRequestSchema,
} from "../src/index.js";

const binding = {
  bindingId: "binding",
  hostId: "host",
  providerId: "codex",
  revision: 1,
  profileKind: "current",
  createdAt: 1,
  revokedAt: null,
};

describe("provider account binding public contract", () => {
  it("rejects private identity and caller-selected host or thread scope", () => {
    for (const extra of [
      { identity: {} },
      { fingerprint: "secret" },
      { account: { userId: "private" } },
      { home: "/private" },
    ])
      expect(
        providerAccountBindingInfoSchema.safeParse({ ...binding, ...extra })
          .success,
      ).toBe(false);
    for (const scope of [
      {},
      { environmentId: "" },
      { environmentId: "env", hostId: "host" },
      { environmentId: "env", threadId: "thread" },
    ])
      expect(providerAccountBindingScopeSchema.safeParse(scope).success).toBe(
        false,
      );
    expect(
      providerAccountBindingScopeSchema.parse({ environmentId: "env" }),
    ).toEqual({ environmentId: "env" });
  });
  it("preserves explicit binding selection and omission on thread creation", () => {
    const request = {
      projectId: "project",
      origin: "sdk",
      input: [{ type: "text", text: "hello" }],
      environment: { type: "reuse", environmentId: "env" },
    };
    expect(createThreadRequestSchema.parse(request)).not.toHaveProperty(
      "accountBindingId",
    );
    expect(
      createThreadRequestSchema.parse({ ...request, accountBindingId: null })
        .accountBindingId,
    ).toBeNull();
    expect(
      createThreadRequestSchema.parse({
        ...request,
        accountBindingId: "binding",
      }).accountBindingId,
    ).toBe("binding");
    expect(
      createThreadRequestSchema.safeParse({ ...request, accountBindingId: "" })
        .success,
    ).toBe(false);
  });
});
