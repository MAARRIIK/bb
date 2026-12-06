import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  BRIDGE_RECORDING_PROCESS_SCOPE,
  createBridgeRecorder,
  createRecordingLineSplitter,
  type BridgeRecordingEntry,
} from "./bridge-recorder.js";

function recordingFixture() {
  const dir = mkdtempSync(join(tmpdir(), "bb-bridge-recorder-"));
  const recorder = createBridgeRecorder({ dir });
  onTestFinished(() => {
    recorder.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const readLane = (scope: string, direction: string): BridgeRecordingEntry[] =>
    readFileSync(join(dir, scope, `${direction}.ndjson`), "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as BridgeRecordingEntry);
  return { dir, readLane, recorder };
}

describe("bridge recorder", () => {
  it("redacts native auth RPC camelCase credentials and later child echoes", () => {
    const { readLane, recorder } = recordingFixture();
    const credentials = {
      accessToken: "fictional-access-token-123456",
      refreshToken: "fictional-refresh-token-123456",
      idToken: "fictional-id-token-123456",
      apiKey: "fictional-api-key-123456",
      clientSecret: "fictional-client-secret-123456",
    };
    recorder.record({
      direction: "bridge→provider",
      threadId: "thr_auth",
      line: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "account/login/start",
        params: {
          type: "chatgptAuthTokens",
          ...credentials,
          chatgptAccountId: "workspace-fictional",
        },
      }),
    });
    recorder.record({
      direction: "bridge→provider",
      threadId: "thr_auth",
      line: JSON.stringify({ jsonrpc: "2.0", id: 2, result: credentials }),
    });
    recorder.record({
      direction: "provider→bridge",
      threadId: "thr_auth",
      line: JSON.stringify({
        error: Object.values(credentials).join(" "),
        tokenCount: 123,
      }),
    });
    recorder.close();
    const sent = readLane("thr_auth", "bridge→provider");
    const echoed = readLane("thr_auth", "provider→bridge");
    const recorded = JSON.stringify([...sent, ...echoed]);
    for (const value of Object.values(credentials))
      expect(recorded).not.toContain(value);
    expect(JSON.parse(sent[0]!.line).params).toMatchObject({
      type: "chatgptAuthTokens",
      accessToken: "[REDACTED]",
      chatgptAccountId: "workspace-fictional",
    });
    expect(JSON.parse(echoed[0]!.line).tokenCount).toBe(123);
  });

  it("redacts contributed credentials before raw recording, including later child echoes", () => {
    const { readLane, recorder } = recordingFixture();
    const key = "sk-or-v1-" + "1".repeat(64);
    recorder.recordRuntimeLine(
      "runtime→bridge",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "model/list",
        params: { envVars: { OPENROUTER_API_KEY: key, PATH: "/bin" } },
      }),
    );
    recorder.record({
      direction: "provider→bridge",
      threadId: null,
      line: JSON.stringify({ error: `provider echoed ${key}` }),
    });
    recorder.close();
    const incoming = JSON.stringify(
      readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "runtime→bridge"),
    );
    const echoed = JSON.stringify(
      readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "provider→bridge"),
    );
    expect(incoming).not.toContain(key);
    expect(echoed).not.toContain(key);
    expect(incoming).toContain("[REDACTED]");
    expect(incoming).toContain("/bin");
  });
  it("routes responses to the scope of the request they answer", () => {
    const { dir, readLane, recorder } = recordingFixture();

    recorder.recordRuntimeLine(
      "runtime→bridge",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {},
      }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
    );
    recorder.recordRuntimeLine(
      "runtime→bridge",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "thread/start",
        params: { threadId: "thr_a" },
      }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({
        jsonrpc: "2.0",
        id: "br-7",
        method: "interaction/request",
        params: { threadId: "thr_a" },
      }),
    );
    recorder.recordRuntimeLine(
      "runtime→bridge",
      JSON.stringify({
        jsonrpc: "2.0",
        id: "br-7",
        result: { decision: "allow" },
      }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        result: { providerThreadId: "p" },
      }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({
        jsonrpc: "2.0",
        method: "thread/delta",
        params: { threadId: "thr_a", deltas: [] },
      }),
    );
    recorder.close();

    expect(readdirSync(dir).sort()).toEqual([
      BRIDGE_RECORDING_PROCESS_SCOPE,
      "thr_a",
    ]);
    expect(
      readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "runtime→bridge").map(
        (entry) => JSON.parse(entry.line).method,
      ),
    ).toEqual(["initialize"]);
    expect(
      readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "bridge→runtime").map(
        (entry) => JSON.parse(entry.line).id,
      ),
    ).toEqual([1]);
    expect(
      readLane("thr_a", "runtime→bridge").map(
        (entry) => JSON.parse(entry.line).id,
      ),
    ).toEqual([2, "br-7"]);
    const outbound = readLane("thr_a", "bridge→runtime");
    expect(outbound.map((entry) => JSON.parse(entry.line).id)).toEqual([
      "br-7",
      2,
      undefined,
    ]);
    const all = [
      ...readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "runtime→bridge"),
      ...readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "bridge→runtime"),
      ...readLane("thr_a", "runtime→bridge"),
      ...outbound,
    ]
      .sort((left, right) => left.seq - right.seq)
      .map((entry) => entry.seq);
    expect(all).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("tees a child's stdout and stdin writes as provider lanes", () => {
    const { readLane, recorder } = recordingFixture();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    recorder.recordChildIo({ stdin, stdout }, { threadId: "thr_b" });

    stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n');
    stdout.write('{"jsonrpc":"2.0",');
    stdout.write(
      '"id":1,"result":{}}\n{"jsonrpc":"2.0","method":"turn/started"}\n',
    );
    recorder.close();

    expect(
      readLane("thr_b", "bridge→provider").map((entry) => entry.line),
    ).toEqual(['{"jsonrpc":"2.0","id":1,"method":"initialize"}']);
    expect(
      readLane("thr_b", "provider→bridge").map((entry) => entry.line),
    ).toEqual([
      '{"jsonrpc":"2.0","id":1,"result":{}}',
      '{"jsonrpc":"2.0","method":"turn/started"}',
    ]);
  });

  it("drops an oversized line instead of holding it", () => {
    const lines: string[] = [];
    const splitter = createRecordingLineSplitter((line) => lines.push(line), 8);
    splitter.push("short\n");
    splitter.push("this line is far too long");
    splitter.push(" and keeps going\nafter\n");
    expect(lines).toEqual(["short", "after"]);
  });
});
