import { listEvents } from "@bb/db/testing";
import {
  getThread,
  getThreadExecutionOverride,
  setThreadExecutionOverride,
  overwriteStoredUiPreference,
  listQueuedThreadMessages,
} from "@bb/db";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { sendQueuedMessageNow } from "../../src/services/threads/queued-messages.js";
import { seedThread, seedTurnStarted, seedEvent } from "../helpers/seed.js";
import { describe, it, expect } from "vitest";
import { autoStrategies } from "@bb/domain";
import {
  autoExecution,
  acceptedAuto,
} from "../../src/services/threads/codex-auto.js";
import {
  decideAuto,
  classifyAuto,
  continuesAuto,
  delegatedClass,
} from "../../src/services/threads/codex-auto-policy.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { availableModelFixture } from "../helpers/available-models.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { seedModelCatalog } from "../helpers/provider-model-catalogs.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness } from "../helpers/test-app.js";
const models = [
  "gpt-6-luna",
  "gpt-6.1-terra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6.3-astra",
].map((model) =>
  availableModelFixture({
    model,
    reasoningLevels: ["low", "medium", "high", "xhigh"],
  }),
);
const samples = [
  ["Поменяй цвет кнопки", "0low", "0low", "0medium"],
  ["README", "0low", "0medium", "1medium"],
  ["Исправь проверку поля", "0medium", "1medium", "2medium"],
  ["Добавь экспорт CSV", "1medium", "2medium", "4medium"],
  ["Добавь endpoint", "1medium", "2medium", "4medium"],
  ["Добавь экран", "1medium", "2medium", "4medium"],
  ["Экран по макету", "2medium", "4low", "4medium"],
  ["Разберись почему", "3high", "4medium", "4high"],
  ["Спроектируй архитектуру очереди", "3high", "4medium", "4high"],
  ["Рефакторинг", "2medium", "2high", "4medium"],
  ["Ревью изменений", "3high", "4medium", "4high"],
  [
    "Найди причину потери событий между очередью и сервером",
    "2high",
    "4high",
    "4xhigh",
  ],
] as const;
describe("Codex Auto v2", () => {
  it("uses scope, screenshots and failure symptoms before superficial edits", () => {
    expect(delegatedClass("Запусти тесты", false, "Тестировщик")).toBe(
      "simple",
    );
    expect(delegatedClass("Почему зависает тест?", false, "Тестировщик")).toBe(
      "debug",
    );
    expect(classifyAuto("Поменяй цвет и добавь экран профиля")).toBe(
      "frontend",
    );
    expect(classifyAuto("Сверь с оригиналом", true)).toBe("design");
    expect(classifyAuto("После смены цвета падает сервер")).toBe("debug");
    expect(classifyAuto("Миграция базы данных и API с откатом")).toBe("system");
    const previous = decideAuto(
      "balanced",
      "Почему падает сервер?",
      models,
      new Set(["gpt-6.3-astra"]),
    )!;
    expect(
      decideAuto("balanced", "Продолжай", models, new Set(), previous),
    ).toMatchObject({ model: "gpt-6.1-sol", fallback: true });
    expect(
      decideAuto(
        "balanced",
        "Продолжай",
        models,
        new Set(["gpt-6.1-sol"]),
        previous,
      ),
    ).toBeNull();
    expect(continuesAuto("Продолжай!")).toBe(true);
    expect(continuesAuto("Продолжай, но теперь исправь цвет")).toBe(false);
  });
  it("inherits accepted context, reassesses child work and honours explicit choices", async () => {
    await withTestHarness(async (h) => {
      const { host } = seedHostSession(h.deps);
      const { project } = seedProjectWithSource(h.deps, { hostId: host.id });
      const env = seedEnvironment(h.deps, {
        hostId: host.id,
        projectId: project.id,
        status: "ready",
      });
      const thread = seedThread(h.deps, {
        projectId: project.id,
        environmentId: env.id,
        status: "idle",
        providerId: "codex",
      });
      await seedModelCatalog(h, {
        hostId: host.id,
        providerId: "codex",
        models,
      });
      await acceptThreadSendRequest(h.deps, {
        thread,
        payload: {
          mode: "queue-if-active",
          input: textInput("Почему падает сервер?"),
          modelSelection: { mode: "auto", strategy: "quality" },
        },
      });
      const requested = listEvents(h.db, { threadId: thread.id }).find(
        (e) => e.type === "client/turn/requested",
      )!;
      expect(acceptedAuto(h.deps, thread.id)).toBeUndefined();
      const providerThreadId = "provider-test";
      seedTurnStarted(h.deps, {
        threadId: thread.id,
        turnId: "turn-test",
        providerThreadId,
      });
      seedEvent(h.deps, {
        threadId: thread.id,
        providerThreadId,
        sequence:
          listEvents(h.db, { threadId: thread.id }).at(-1)!.sequence + 1,
        type: "turn/input/accepted",
        scope: { kind: "turn", turnId: "turn-test" },
        data: {
          providerThreadId,
          clientRequestId: JSON.parse(requested.data).requestId,
        },
      });
      expect(
        autoExecution(
          h.deps,
          "balanced",
          [
            ...textInput("Поменяй цвет кнопки"),
            {
              type: "text",
              text: "Архитектура",
              mentions: [],
              visibility: "agent-only",
            },
          ],
          models,
          thread.id,
        ).taskClass,
      ).toBe("simple");
      expect(acceptedAuto(h.deps, thread.id, "old")).toBeUndefined();
      expect(
        autoExecution(
          h.deps,
          "quality",
          textInput("Продолжай"),
          models,
          thread.id,
        ),
      ).toMatchObject({
        model: "gpt-6.3-astra",
        reasoningLevel: "high",
        taskClass: "debug",
      });
      expect(
        autoExecution(
          h.deps,
          "economy",
          textInput("дальше"),
          models,
          thread.id,
        ),
      ).toMatchObject({ model: "gpt-6.1-sol", reasoningLevel: "high" });
      const queued = await acceptThreadSendRequest(h.deps, {
        thread: getThread(h.db, thread.id)!,
        payload: {
          mode: "queue-if-active",
          input: textInput("Продолжай"),
          modelSelection: { mode: "auto", strategy: "balanced" },
          sendAt: Date.now() + 60000,
        },
      });
      if (queued.delivery !== "queued") throw new Error("expected queue");
      expect(queued.queuedMessage).toMatchObject({
        model: "gpt-6.3-astra",
        reasoningLevel: "medium",
        payload: { modelSelection: { taskClass: "debug" } },
      });
      const changedTask = await acceptThreadSendRequest(h.deps, {
        thread: getThread(h.db, thread.id)!,
        payload: {
          mode: "queue-if-active",
          input: textInput("Поменяй цвет кнопки"),
          modelSelection: { mode: "auto", strategy: "quality" },
          sendAt: Date.now() + 120000,
        },
      });
      if (changedTask.delivery !== "queued") throw new Error("expected queue");
      expect(changedTask.queuedMessage).toMatchObject({
        model: "gpt-6-luna",
        reasoningLevel: "medium",
        payload: { modelSelection: { taskClass: "simple" } },
      });
      const base = {
        parentThreadId: thread.id,
        senderThreadId: thread.id,
        projectId: project.id,
        providerId: "codex",
        environment: { type: "reuse" as const, environmentId: env.id },
        input: textInput("Поменяй цвет кнопки"),
        origin: "cli" as const,
        startedOnBehalfOf: null,
      };
      const reviewer = await createThreadFromRequest(h.deps, {
        ...base,
        title: "Ревьюер",
        input: textInput("Посмотри последние изменения"),
      });
      const reviewEvent = listEvents(h.db, { threadId: reviewer.id }).find(
        (e) => e.type === "client/turn/requested",
      )!;
      expect(JSON.parse(reviewEvent.data).autoDecision).toMatchObject({
        taskClass: "review",
        strategy: "quality",
        model: "gpt-6.3-astra",
        reasoningLevel: "high",
      });
      for (const manual of [false, true]) {
        const child = await createThreadFromRequest(h.deps, {
          ...base,
          ...(manual ? { model: "gpt-6.2-sol", reasoningLevel: "medium" } : {}),
        });
        const event = listEvents(h.db, { threadId: child.id }).find(
          (e) => e.type === "client/turn/requested",
        )!;
        const data = JSON.parse(event.data);
        if (manual) {
          expect(data.autoDecision).toBeUndefined();
          expect(data.execution.model).toBe("gpt-6.2-sol");
        } else
          expect(data.autoDecision).toMatchObject({
            model: "gpt-6-luna",
            reasoningLevel: "medium",
            strategy: "quality",
          });
      }
    });
  });
  for (const [prompt, ...pairs] of samples)
    autoStrategies.forEach((s, i) =>
      it(s + " " + prompt, () => {
        const choice = decideAuto(s, prompt, models, new Set());
        expect(choice).toMatchObject({
          model: models[Number(pairs[i]![0])]!.model,
          reasoningLevel: pairs[i]!.slice(1),
          serviceTier: "default",
          fallback: false,
        });
      }),
    );
  it("excludes hidden models and unsupported efforts", () => {
    expect(
      decideAuto("balanced", "README", models, new Set(["gpt-6-luna"])),
    ).toMatchObject({ model: "gpt-6.1-terra", fallback: true });
    expect(
      decideAuto(
        "balanced",
        "ревью",
        models.map((m) => ({ ...m, supportedReasoningEfforts: [] })),
        new Set(),
      ),
    ).toBeNull();
    expect(
      decideAuto(
        "quality",
        "потеря данных очереди сервера",
        models.slice(0, 2),
        new Set(),
      ),
    ).toBeNull();
  });
  it("keeps a one-shot override out of the stored chat selection", async () => {
    await withTestHarness(async (h) => {
      const { host } = seedHostSession(h.deps);
      const { project } = seedProjectWithSource(h.deps, { hostId: host.id });
      const env = seedEnvironment(h.deps, {
        hostId: host.id,
        projectId: project.id,
        status: "ready",
      });
      const thread = seedThread(h.deps, {
        projectId: project.id,
        environmentId: env.id,
        status: "idle",
        providerId: "codex",
      });
      await seedModelCatalog(h, {
        hostId: host.id,
        providerId: "codex",
        models,
      });
      setThreadExecutionOverride(h.db, {
        threadId: thread.id,
        modelOverride: "gpt-6.2-sol",
        reasoningLevelOverride: "medium",
      });
      const result = await acceptThreadSendRequest(h.deps, {
        thread,
        payload: {
          mode: "queue-if-active",
          input: textInput("Проверка"),
          modelSelection: { mode: "once" },
          model: "gpt-6-luna",
          reasoningLevel: "low",
          serviceTier: "default",
          sendAt: Date.now() + 60000,
        },
      });
      if (result.delivery !== "queued")
        throw new Error("expected scheduled input");
      expect(result.queuedMessage).toMatchObject({
        model: "gpt-6-luna",
        payload: { modelSelection: { mode: "once" } },
      });
      await sendQueuedMessageNow(h.deps, {
        threadId: thread.id,
        queuedMessageId: result.queuedMessage.id,
        mode: "auto",
      });
      expect(getThreadExecutionOverride(h.db, thread.id)).toMatchObject({
        modelOverride: "gpt-6.2-sol",
        reasoningLevelOverride: "medium",
      });
      expect(
        listEvents(h.db, { threadId: thread.id })
          .filter((e) => e.type === "client/turn/requested")
          .map((e) => JSON.parse(e.data).execution.model),
      ).toEqual(["gpt-6-luna"]);
    });
  });
  it.each([true, false])(
    "locks the queued pair and rechecks visibility, hidden=%s",
    async (hidden) => {
      await withTestHarness(async (h) => {
        const { host } = seedHostSession(h.deps);
        const { project } = seedProjectWithSource(h.deps, { hostId: host.id });
        const env = seedEnvironment(h.deps, {
          hostId: host.id,
          projectId: project.id,
          status: "ready",
        });
        const thread = seedThread(h.deps, {
          projectId: project.id,
          environmentId: env.id,
          status: "idle",
          providerId: "codex",
        });
        await seedModelCatalog(h, {
          hostId: host.id,
          providerId: "codex",
          models,
        });
        const result = await acceptThreadSendRequest(h.deps, {
          thread,
          payload: {
            mode: "queue-if-active",
            input: textInput("Поменяй цвет кнопки"),
            modelSelection: { mode: "auto", strategy: "balanced" },
            sendAt: Date.now() + 60000,
          },
        });
        if (result.delivery !== "queued")
          throw new Error("expected scheduled input");
        expect(result.queuedMessage).toMatchObject({
          model: "gpt-6-luna",
          reasoningLevel: "low",
          payload: { modelSelection: { strategy: "balanced" } },
        });
        if (hidden)
          overwriteStoredUiPreference(h.db, {
            key: "experimental_modelMenu",
            valueJson: JSON.stringify([
              {
                providerId: "codex",
                modelId: "gpt-6-luna",
                favorite: true,
                visible: false,
              },
            ]),
          });
        const run = sendQueuedMessageNow(h.deps, {
          threadId: thread.id,
          queuedMessageId: result.queuedMessage.id,
          mode: "auto",
        });
        if (hidden) {
          await expect(run).rejects.toThrow(/Auto/);
          expect(listQueuedThreadMessages(h.db, thread.id)).toHaveLength(1);
        } else {
          await run;
          expect(
            listEvents(h.db, { threadId: thread.id })
              .filter((e) => e.type === "client/turn/requested")
              .map((e) => JSON.parse(e.data).autoDecision),
          ).toEqual([
            expect.objectContaining({
              strategy: "balanced",
              model: "gpt-6-luna",
              reasoningLevel: "low",
            }),
          ]);
          expect(listQueuedThreadMessages(h.db, thread.id)).toHaveLength(0);
        }
        expect(getThread(h.db, thread.id)?.modelOverride).toBe(
          thread.modelOverride,
        );
      });
    },
  );
  it("dispatches the selected pair without a model named auto", async () => {
    await withTestHarness(async (h) => {
      const { host } = seedHostSession(h.deps);
      const { project } = seedProjectWithSource(h.deps, { hostId: host.id });
      const env = seedEnvironment(h.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      await seedModelCatalog(h, {
        hostId: host.id,
        providerId: "codex",
        models,
      });
      const child = await createThreadFromRequest(h.deps, {
        projectId: project.id,
        providerId: "codex",
        environment: { type: "reuse", environmentId: env.id },
        input: textInput("Добавь экспорт CSV"),
        modelSelection: { mode: "auto", strategy: "balanced" },
        origin: "cli",
        startedOnBehalfOf: null,
      });
      const start = await waitForQueuedCommand(
        h,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === child.id,
      );
      expect(
        listEvents(h.db, { threadId: child.id })
          .filter((e) => e.type === "client/turn/requested")
          .map((e) => JSON.parse(e.data).autoDecision),
      ).toEqual([
        expect.objectContaining({
          strategy: "balanced",
          model: "gpt-6.2-sol",
          taskClass: "feature",
          fallback: false,
        }),
      ]);
      expect(start.command).toMatchObject({
        options: {
          model: "gpt-6.2-sol",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
      });
    });
  });
});
