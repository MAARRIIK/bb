import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, onTestFinished } from "vitest";
import {
  createBridgeRecorder,
  internal_DO_NOT_USE_createProviderAuthRecorder,
} from "./bridge-recorder.js";

function fixture(auth: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "bb-auth-recorder-"));
  const recorder = auth
    ? internal_DO_NOT_USE_createProviderAuthRecorder({ dir })
    : createBridgeRecorder({ dir });
  onTestFinished(() => {
    recorder.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const content = (): string =>
    readdirSync(dir)
      .flatMap((scope) =>
        readdirSync(join(dir, scope)).map((file) =>
          readFileSync(join(dir, scope, file), "utf8"),
        ),
      )
      .join("");
  return { dir, recorder, content };
}

it("records allowlisted metadata for all auth directions and never creates payload-derived scopes", () => {
  const { dir, recorder, content } = fixture(true);
  const sentinel = randomUUID();
  for (const direction of [
    "runtime→bridge",
    "bridge→runtime",
    "bridge→provider",
    "provider→bridge",
  ] as const) {
    for (const line of [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "account/login/start",
        params: {
          userCode: sentinel,
          verificationUrl: `https://example.invalid/${sentinel}`,
          accessToken: sentinel,
        },
      }),
      JSON.stringify({ id: sentinel, result: { [sentinel]: sentinel } }),
      JSON.stringify({ id: 999, error: { message: sentinel } }),
      JSON.stringify({ method: sentinel, params: { text: sentinel } }),
      sentinel,
      JSON.stringify({
        method: "account/login/completed",
        params: { loginId: sentinel, error: sentinel },
      }),
    ])
      recorder.record({ direction, line, threadId: sentinel });
  }
  recorder.recordAuthMetadata({
    direction: "provider→bridge",
    category: "stderr",
    method: sentinel,
  });
  recorder.close();
  expect(readdirSync(dir)).toEqual(["_process"]);
  const recorded = content();
  expect(recorded).not.toContain(sentinel);
  expect(recorded).toContain("account/login/start");
  expect(recorded).toContain("unknown");
  expect(recorded).toContain("stderr");
  for (const line of recorded.trim().split("\n")) {
    const entry = JSON.parse(line);
    expect(Object.keys(JSON.parse(entry.line)).sort()).toEqual(
      JSON.parse(entry.line).method === undefined
        ? ["category", "direction"]
        : ["category", "direction", "method"],
    );
  }
});

it("keeps auth native child recording metadata-only across fragmented writes and late echoes", () => {
  const { recorder, content } = fixture(true);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const sentinel = randomUUID();
  recorder.recordChildIo({ stdin, stdout }, { threadId: sentinel });
  const request =
    JSON.stringify({
      id: 1,
      method: "account/login/start",
      params: { userCode: sentinel },
    }) + "\n";
  stdin.write(request.slice(0, 9));
  stdin.write(request.slice(9));
  stdout.write(
    JSON.stringify({
      id: 1,
      result: {
        verificationUrl: `https://example.invalid/${sentinel}`,
        userCode: sentinel,
      },
    }) + "\n",
  );
  stdout.write(
    JSON.stringify({ id: sentinel, error: { message: sentinel } }) + "\n",
  );
  stdout.write(sentinel + "\n");
  stdout.end(sentinel);
  recorder.close();
  expect(content()).not.toContain(sentinel);
  expect(content()).toContain("response");
  expect(content()).toContain("unknown");
});

it("preserves ordinary raw recording as a control", () => {
  const { recorder, content } = fixture(false);
  const sentinel = randomUUID();
  recorder.recordRuntimeLine(
    "bridge→runtime",
    JSON.stringify({ id: 1, result: { userCode: sentinel } }),
  );
  recorder.close();
  expect(content()).toContain(sentinel);
});
