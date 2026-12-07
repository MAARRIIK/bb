import { expect, it } from "vitest";
import {
  bridgeCapabilitiesSchema,
  initializeResultSchema,
} from "./handshake.js";
import { threadIdentityNotificationSchema } from "./notifications.js";
import { turnStartParamsSchema } from "./requests.js";
const nonce = "9f857a29-386b-4c0d-aa3a-98dbe322326d";
it("preserves protocol2 compatibility with an absent identity capability and old notifications", () => {
  expect(
    initializeResultSchema.parse({
      protocolVersion: 2,
      capabilities: { grammarVersions: [3, 3] },
    }).capabilities.experimental_requestScopedThreadIdentity,
  ).toBe(false);
  expect(
    bridgeCapabilitiesSchema.parse({
      experimental_requestScopedThreadIdentity: true,
    }).experimental_requestScopedThreadIdentity,
  ).toBe(true);
  expect(
    threadIdentityNotificationSchema.parse({
      threadId: "chief",
      providerThreadId: "native",
    }),
  ).not.toHaveProperty("identityRequestId");
});
it("validates exact identity request nonces at both input and identity notification boundaries", () => {
  const input = {
    threadId: "chief",
    providerThreadId: "native",
    clientRequestId: "creq_22222222h2",
    input: [],
    options: {
      providerOptions: {},
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    },
    identityRequestId: nonce,
  };
  expect(turnStartParamsSchema.parse(input).identityRequestId).toBe(nonce);
  expect(
    turnStartParamsSchema.safeParse({
      ...input,
      identityRequestId: "creq_22222222h2",
    }).success,
  ).toBe(false);
  expect(
    threadIdentityNotificationSchema.parse({
      threadId: "chief",
      providerThreadId: "native",
      identityRequestId: nonce,
    }).identityRequestId,
  ).toBe(nonce);
  expect(
    threadIdentityNotificationSchema.safeParse({
      threadId: "chief",
      providerThreadId: "native",
      identityRequestId: "old-caller-id",
    }).success,
  ).toBe(false);
});
