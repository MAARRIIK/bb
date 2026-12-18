import { z } from "zod";
import { resource, type Account } from "./auth.js";
export const message = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
});
const catalog = z.object({
  models: z.array(
    z.object({
      slug: z.string().min(1),
      display_name: z.string().min(1),
      visibility: z.string(),
    }),
  ),
});
export class ServiceError extends Error {
  constructor(readonly status: number) {
    super(
      status === 401 || status === 403
        ? "Проверьте доступ в настройках ChatGPT."
        : status === 429
          ? "Достигнут лимит ChatGPT."
          : "ChatGPT не завершил запрос. Повторите попытку.",
    );
  }
}
async function request(
  path: "models" | "responses",
  bearer: string,
  signal: AbortSignal,
  body?: object,
) {
  const response = await fetch(resource + "/" + path, {
    method: body ? "POST" : "GET",
    signal,
    redirect: "error",
    headers: {
      Authorization: "Bearer " + bearer,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok || !response.body) throw new ServiceError(response.status);
  return response;
}
export async function listModels(account: Account) {
  const { bearer } = await account.access();
  const response = await request("models", bearer, AbortSignal.timeout(15000));
  return catalog
    .parse(await response.json())
    .models.filter((m) => m.visibility === "list")
    .map((m, index) => ({
      id: m.slug,
      model: m.slug,
      displayName: m.display_name,
      description: "ChatGPT",
      isDefault: index === 0,
      supportedReasoningEfforts: [
        { reasoningEffort: "medium", description: "ChatGPT" },
      ],
      defaultReasoningEffort: "medium",
    }));
}
const eventSchema = z
  .object({
    type: z.string(),
    delta: z.unknown(),
    response: z.object({ status: z.string().optional() }).optional(),
  })
  .partial({ delta: true });
export async function streamText(
  bearer: string,
  model: string,
  input: z.infer<typeof message>[],
  instructions: string,
  signal: AbortSignal,
  send: (text: string) => void,
) {
  const response = await request(
    "responses",
    bearer,
    AbortSignal.any([signal, AbortSignal.timeout(600000)]),
    {
      model,
      input,
      instructions: instructions || undefined,
      store: false,
      stream: true,
    },
  );
  const reader = response.body!.getReader(),
    decoder = new TextDecoder();
  let pending = "",
    answer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      if (done) pending += "\n\n";
      let split;
      while ((split = /\r?\n\r?\n/.exec(pending))) {
        const data = pending
          .slice(0, split.index)
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        pending = pending.slice(split.index + split[0].length);
        if (!data || data === "[DONE]") continue;
        const event = eventSchema.parse(JSON.parse(data));
        switch (event.type) {
          case "response.output_text.delta":
          case "response.refusal.delta":
            if (typeof event.delta !== "string") throw new ServiceError(502);
            answer += event.delta;
            send(event.delta);
            break;
          case "response.completed":
            if (!answer || event.response?.status !== "completed")
              throw new ServiceError(502);
            return answer;
          case "error":
          case "response.failed":
          case "response.incomplete":
            throw new ServiceError(502);
        }
      }
      if (done || pending.length > 16000000) throw new ServiceError(502);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
