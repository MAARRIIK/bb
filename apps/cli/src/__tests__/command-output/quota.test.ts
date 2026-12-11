import { afterEach, expect, it, vi } from "vitest";
import {
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import { registerQuotaCommands } from "../../commands/quota.js";
const register = (program: Parameters<typeof registerQuotaCommands>[0]) =>
  registerQuotaCommands(program, () => "http://server");
setupCommandOutputTestEnvironment();
afterEach(() => vi.restoreAllMocks());
it("pins the complete selected account target without losing source identity", async () => {
  const target = {
    machineId: "source:pool",
    pluginId: "pool",
    resourceId: "opaque:resource",
    providerId: "codex",
    accountKey: "openai:chatgpt:a",
  };
  const inventory = vi.fn(async () => ({
      snapshots: [],
      availability: "ready",
    })),
    read = vi.fn(async () => ({})),
    ledger = vi.fn(async () => ({ operations: [] }));
  stubServerApi({
    "v1.quota.inventory.$post": inventory,
    "v1.quota.read.$post": read,
    "v1.quota.ledger.$post": ledger,
  });
  await runCommand(["quota", "sources"], register);
  await runCommand(
    ["quota", "read", "--target", JSON.stringify(target), "--refresh"],
    register,
  );
  expect(read).toHaveBeenCalledExactlyOnceWith({
    json: { target, refresh: true },
  });
  await runCommand(
    ["quota", "ledger", "openai:chatgpt:a", "--limit", "10"],
    register,
  );
  expect(ledger).toHaveBeenCalledExactlyOnceWith({
    json: { accountRef: "openai:chatgpt:a", limit: 10 },
  });
  await expect(
    runCommand(
      [
        "quota",
        "read",
        "--target",
        JSON.stringify({ ...target, accountKey: undefined }),
        "--refresh",
      ],
      register,
    ),
  ).rejects.toThrow("process.exit:1");
  expect(read).toHaveBeenCalledTimes(1);
});

it("requires explicit confirmation and pins manual replay, reconciliation and account auto policy", async () => {
  const target = { threadId: "thread-a", accountRef: "binding-a" },
    request = "00000000-0000-4000-8000-000000000091";
  const manual = vi.fn(async () => null),
    reconcile = vi.fn(async () => null),
    policy = vi.fn(async () => ({}));
  stubServerApi({
    "v1.quota.reset.manual.$post": manual,
    "v1.quota.reset.reconcile.$post": reconcile,
    "v1.quota.reset.policy.$post": policy,
  });
  const args = [
    "quota",
    "reset",
    "consume",
    "--thread",
    target.threadId,
    "--account",
    target.accountRef,
    "--request",
    request,
  ];
  await expect(runCommand(args, register)).rejects.toThrow("process.exit:1");
  expect(manual).not.toHaveBeenCalled();
  await runCommand([...args, "--confirm"], register);
  await runCommand([...args, "--confirm"], register);
  expect(manual).toHaveBeenNthCalledWith(1, {
    json: { target, clientRequestId: request, confirmed: true },
  });
  expect(manual.mock.calls[0]).toEqual(manual.mock.calls[1]);
  await runCommand(
    [
      "quota",
      "reset",
      "reconcile",
      request,
      "--thread",
      target.threadId,
      "--account",
      target.accountRef,
    ],
    register,
  );
  expect(reconcile).toHaveBeenCalledExactlyOnceWith({
    json: { target, idempotencyKey: request },
  });
  await runCommand(
    [
      "quota",
      "reset",
      "auto",
      "off",
      "--thread",
      target.threadId,
      "--account",
      target.accountRef,
      "--revision",
      "2",
    ],
    register,
  );
  expect(policy).toHaveBeenCalledExactlyOnceWith({
    json: { target, enabled: false, expectedRevision: 2 },
  });
});
