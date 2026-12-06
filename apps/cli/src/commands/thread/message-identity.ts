import { agentTeamChatIdentifierSchema } from "@bb/domain";

export interface ClientMessageIdentityOptions {
  clientMutationId?: string;
  clientMessageId?: string;
}

export function parseClientMutationId(
  value: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  const parsed = agentTeamChatIdentifierSchema.safeParse(value);
  if (!parsed.success)
    throw new Error(
      "--client-mutation-id must be a nonempty identifier without surrounding whitespace or control characters (at most 128 characters).",
    );
  return parsed.data;
}

export function parseClientMessageIdentity(
  options: ClientMessageIdentityOptions,
): ClientMessageIdentityOptions {
  if (
    (options.clientMutationId === undefined) !==
    (options.clientMessageId === undefined)
  )
    throw new Error(
      "Provide both --client-mutation-id and --client-message-id together.",
    );
  if (
    options.clientMutationId === undefined ||
    options.clientMessageId === undefined
  )
    return {};
  const clientMutationId = parseClientMutationId(options.clientMutationId);
  const message = agentTeamChatIdentifierSchema.safeParse(
    options.clientMessageId,
  );
  if (!message.success)
    throw new Error(
      "--client-message-id must be a nonempty identifier without surrounding whitespace or control characters (at most 128 characters).",
    );
  return { clientMutationId, clientMessageId: message.data };
}

export interface ExpectedTeamQueueOptions {
  expectedIntentId?: string;
  expectedUpdatedAt?: string;
}

export function parseExpectedTeamQueueIdentity(
  options: ExpectedTeamQueueOptions,
): { expectedIntentId: string; expectedUpdatedAt: number } | null {
  if (
    (options.expectedIntentId === undefined) !==
    (options.expectedUpdatedAt === undefined)
  )
    throw new Error(
      "Provide both --expected-intent-id and --expected-updated-at together.",
    );
  if (
    options.expectedIntentId === undefined ||
    options.expectedUpdatedAt === undefined
  )
    return null;
  const intent = agentTeamChatIdentifierSchema.safeParse(
    options.expectedIntentId,
  );
  if (!intent.success)
    throw new Error(
      "--expected-intent-id must be a valid team intent identifier.",
    );
  const updatedAt = Number(options.expectedUpdatedAt);
  if (
    !/^\d+$/u.test(options.expectedUpdatedAt) ||
    !Number.isSafeInteger(updatedAt) ||
    updatedAt < 0
  )
    throw new Error(
      "--expected-updated-at must be a non-negative integer timestamp.",
    );
  return { expectedIntentId: intent.data, expectedUpdatedAt: updatedAt };
}
