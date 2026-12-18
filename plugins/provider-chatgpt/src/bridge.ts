import {
  runAction,
  workspaceRoot,
  receiveDecision,
  type Options,
} from "./workspace.js";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { Account, LoginError } from "./auth.js";
import { message, listModels, ServiceError, streamText } from "./api.js";
import {
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  BRIDGE_REQUEST_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  createBridgeIo,
  experimental_defineProviderBridge,
  initializeParamsSchema,
  modelListParamsSchema,
  providerMaintenanceParamsSchema,
  type ProviderHealthResult,
  runBridgeRequest,
  threadResumeParamsSchema,
  threadStartParamsSchema,
  threadStopParamsSchema,
  turnStartParamsSchema,
  type ClientTurnRequestId,
  type PromptInput,
  type ThreadDelta,
} from "@get-bb/plugin-sdk/provider-bridge";

const historySchema = z.object({
  threadId: z.string(),
  owner: z.string(),
  model: z.string(),
  messages: z.array(message),
});
type History = z.infer<typeof historySchema>;
type Session = {
  threadId: string;
  providerThreadId: string;
  history: History;
  cwd: string;
  root: string;
  active?: AbortController;
};
const account = new Account();
const io = createBridgeIo<Record<string, unknown>>();
const sessions = new Map<string, Session>();
let historyDir: string;
function path(id: string) {
  if (!id.startsWith("chatgpt_") || !z.uuid().safeParse(id.slice(8)).success)
    throw new Error("Invalid ChatGPT session");
  return join(historyDir, id + ".json");
}
async function save(id: string, history: History) {
  await mkdir(historyDir, { recursive: true, mode: 0o700 });
  const target = path(id),
    tmp = target + "." + randomUUID();
  await writeFile(tmp, JSON.stringify(history), { mode: 0o600, flag: "wx" });
  await rename(tmp, target);
}
const requestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.unknown().optional(),
});

function emit(session: Session, deltas: ThreadDelta[]) {
  io.send({
    jsonrpc: "2.0",
    method: THREAD_DELTA_NOTIFICATION_METHOD,
    params: { threadId: session.threadId, deltas },
  });
}

function failure(e: unknown) {
  if (e instanceof LoginError)
    return "Проверьте подключение и выбранный аккаунт в настройках ChatGPT.";
  if (e instanceof ServiceError) return e.message;
  return "Не удалось выполнить запрос ChatGPT. Проверьте подключение.";
}
async function begin(
  session: Session,
  input: PromptInput[],
  options: Options,
  model: string,
  clientRequestId?: ClientTurnRequestId,
) {
  const abort = new AbortController();
  session.active = abort;
  let key = { providerItemId: randomUUID() };
  const history = session.history;
  let text = "";
  const closeText = () => {
    if (!text) return;
    emit(session, [
      { kind: "item.textClose", key, channel: "agentMessage", text },
    ]);
    text = "";
    key = { providerItemId: randomUUID() };
  };
  emit(session, [
    ...(clientRequestId === undefined
      ? []
      : [{ kind: "input.accepted" as const, clientRequestId }]),
    { kind: "turn.open" },
  ]);
  try {
    if (input.some((i) => i.type !== "text")) throw new Error("attachments");
    const prompt = input
      .map((i) => (i.type === "text" ? i.text : ""))
      .join("\n");
    const messages = [
      ...history.messages,
      { role: "user" as const, content: prompt },
    ];
    const { bearer } = await account.access(history.owner);
    abort.signal.throwIfAborted();
    const answer = await streamText(
      bearer,
      model,
      messages,
      options.instructions ?? "",
      abort.signal,
      (chunk) => {
        if (abort.signal.aborted || !chunk) return;
        if (!text)
          emit(session, [
            {
              kind: "item.open",
              key,
              item: { type: "agentMessage", text: "" },
            },
          ]);
        text += chunk;
        emit(session, [
          { kind: "item.textDelta", key, channel: "agentMessage", text: chunk },
        ]);
      },
      {
        verify: async () => (await account.access(history.owner)).bearer,
        execute: async (call) => {
          closeText();
          return runAction(call, {
            threadId: session.threadId,
            providerThreadId: session.providerThreadId,
            cwd: session.cwd,
            root: session.root,
            options,
            signal: abort.signal,
            send: io.send,
            emit: (deltas) => emit(session, deltas),
            verify: async () => {
              await account.access(history.owner);
            },
          });
        },
      },
    );
    abort.signal.throwIfAborted();
    const next: History = {
      ...history,
      model,
      messages: [...messages, { role: "assistant", content: answer }],
    };
    await save(session.providerThreadId, next);
    session.history = next;
    closeText();
    emit(session, [{ kind: "turn.boundary", status: "completed" }]);
  } catch (e) {
    if (text)
      emit(session, [
        { kind: "item.textClose", key, channel: "agentMessage", text },
      ]);
    emit(session, [
      abort.signal.aborted
        ? { kind: "turn.boundary", status: "interrupted" }
        : {
            kind: "turn.boundary",
            status: "failed",
            error: {
              message: input.some((i) => i.type !== "text")
                ? "ChatGPT принимает только текст. Вложения не отправлены."
                : failure(e),
            },
          },
    ]);
  } finally {
    session.active = undefined;
  }
}
async function handleRequest(
  id: string | number,
  method: string,
  params: unknown,
) {
  if (method === BRIDGE_REQUEST_METHODS.initialize) {
    initializeParamsSchema.parse(params);
    io.sendResult(id, {
      protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
      capabilities: {
        grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
        sessionRestore: true,
        threadArchive: false,
        threadRename: false,
        threadGoalClear: false,
        fork: "none",
        approvalEnforcedBy: "runtime",
        steerMode: "queue",
      },
    });
  } else if (method === BRIDGE_REQUEST_METHODS.providerHealth) {
    const value = providerMaintenanceParamsSchema.parse(params);
    if (value.providerId !== "chatgpt") {
      io.sendResult(id, { supported: false });
      return;
    }
    const result: ProviderHealthResult = {
      supported: true,
      health: {
        status: "unauthenticated",
        accountEmail: null,
        statusMessage: null,
        planLabel: null,
        installedVersion: null,
        minimumSupportedVersion: null,
        canInstall: false,
        canUpdate: false,
        loginCommand: null,
      },
    };
    try {
      if ((await account.snapshot()).connected) {
        await account.access();
        result.health.accountEmail = (await account.email()) ?? null;
        result.health.status = "ready";
      }
    } catch (error) {
      result.health.status =
        error instanceof LoginError &&
        ["denied", "no_plan"].includes(error.phase)
          ? "expired"
          : "unknown";
    }
    io.sendResult(id, result);
  } else if (method === BRIDGE_REQUEST_METHODS.modelList) {
    modelListParamsSchema.parse(params);

    io.sendResult(id, {
      models: await listModels(account),
      selectedOnlyModels: [],
    });
  } else if (
    method === BRIDGE_REQUEST_METHODS.threadStart ||
    method === BRIDGE_REQUEST_METHODS.threadResume
  ) {
    const fresh = method === BRIDGE_REQUEST_METHODS.threadStart;
    const v = fresh
      ? {
          ...threadStartParamsSchema.parse(params),
          providerThreadId: "chatgpt_" + randomUUID(),
        }
      : { ...threadResumeParamsSchema.parse(params), input: undefined };
    const current = sessions.get(v.threadId);
    if (current?.active || (current && fresh)) throw new ServiceError(409);
    const root = await workspaceRoot(v.cwd);
    const { key } = await account.access();
    const { providerThreadId } = v;
    let history: History;
    if (fresh) {
      const model = v.options.model ?? (await listModels(account))[0]?.model;
      if (!model) throw new ServiceError(403);
      history = { threadId: v.threadId, messages: [], model, owner: key };
      await save(providerThreadId, history);
    } else {
      try {
        history = historySchema.parse(
          JSON.parse(await readFile(path(providerThreadId), "utf8")),
        );
        if (
          history.threadId !== v.threadId ||
          history.owner !== key ||
          (current && current.providerThreadId !== providerThreadId)
        )
          throw new Error();
      } catch {
        io.sendError(
          id,
          BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE,
          "Не найдена история ChatGPT для этого аккаунта.",
        );
        return;
      }
    }
    const session = {
      threadId: v.threadId,
      providerThreadId,
      history,
      root,
      cwd: v.cwd,
    };
    sessions.set(v.threadId, session);
    if (fresh) {
      io.send({
        jsonrpc: "2.0",
        method: BRIDGE_NOTIFICATION_METHODS.threadIdentity,
        params: { threadId: v.threadId, providerThreadId },
      });
      emit(session, [{ kind: "session.reset" }]);
    }
    io.sendResult(id, { providerThreadId, sessionRestorable: true });
    if (v.input?.length)
      void begin(session, v.input, v.options, v.options.model ?? history.model);
  } else if (method === BRIDGE_REQUEST_METHODS.turnStart) {
    const v = turnStartParamsSchema.parse(params),
      session = sessions.get(v.threadId);
    if (
      !session ||
      session.active ||
      session.providerThreadId !== v.providerThreadId
    )
      throw new ServiceError(409);
    io.sendResult(id, {});
    void begin(
      session,
      v.input,
      v.options,
      v.options.model ?? session.history.model,
      v.clientRequestId,
    );
  } else if (method === BRIDGE_REQUEST_METHODS.threadStop) {
    const v = threadStopParamsSchema.parse(params),
      session = sessions.get(v.threadId);
    if (session && session.providerThreadId === v.providerThreadId) {
      session.active?.abort();
      if (v.intent === "release") sessions.delete(v.threadId);
    }
    io.sendResult(id, {});
  } else
    io.sendError(
      id,
      BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
      "Unsupported ChatGPT method",
    );
}
export function handleLine(line: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return;
  }
  if (receiveDecision(raw)) return;
  const request = requestSchema.safeParse(raw);
  if (!request.success) return;
  runBridgeRequest({
    request: request.data,
    sendError: io.sendError,
    handleRequest: async (v) => {
      try {
        await handleRequest(v.id, v.method, v.params);
      } catch (e) {
        throw new Error(failure(e));
      }
    },
  });
}
export const experimental_providerBridge = experimental_defineProviderBridge({
  handleLine,
  start(context) {
    historyDir = join(context.dataDir, "history");
  },
  onClose() {
    for (const s of sessions.values()) s.active?.abort();
    sessions.clear();
  },
});
