import { mkdtempSync, writeFileSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { PiRpcChild } from "./rpc-child.js";
import { BB_PI_EXTENSION_SOURCE } from "./bb-pi-extension.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it("keeps API and channel credentials out of native tool subprocesses with recording enabled", async () => {
  const root = mkdtempSync(join(tmpdir(), "bb-native-route-key-")); roots.push(root);
  const extension = join(root, "extension.mjs");
  writeFileSync(extension, BB_PI_EXTENSION_SOURCE);
  const records = join(root, "records");
  vi.stubEnv("BB_PROVIDER_BRIDGE_RECORD_DIR", records);
  const key = "sk-or-v1-" + "2".repeat(64);
  const cli = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "cli.js");
  const child = new PiRpcChild({
    cwd: root,
    env: { PATH: process.env.PATH, HOME: root, PI_CODING_AGENT_DIR: join(root, "agent"), PI_OFFLINE: "1", BB_PI_BRIDGE_COMMAND: process.execPath, BB_PI_BRIDGE_ARGS: JSON.stringify([cli]), BB_OPENROUTER_PRIVATE_AUTH: "1", OPENROUTER_API_KEY: key },
    args: ["--mode", "rpc", "--no-session", "--extension", extension],
    recordThreadId: null, onEvent: () => {}, onChannelMessage: () => {}, onExit: () => {},
  });
  try {
    await child.requestOk({ type: "get_state" });
    const result = await child.request({ type: "bash", command: "printf '%s|%s|%s' \"${OPENROUTER_API_KEY:+present}\" \"${BB_PI_BRIDGE_CHANNEL_TOKEN:+present}\" \"${BB_PI_BRIDGE_CHANNEL:+present}\"" });
    expect(result.success, JSON.stringify(result)).toBe(true);
    expect(result.data).toMatchObject({ output: "||", exitCode: 0 });
  } finally { child.kill(); await child.waitForExit(); }
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ndjson"));
  for (const file of files) expect(readFileSync(join(root, file), "utf8")).not.toContain(key);
}, 20_000);

it("hands auth through the private channel and keeps it out of tool env, argv and diagnostic output", async () => {
  const root = mkdtempSync(join(tmpdir(), "bb-route-key-"));
  roots.push(root);
  const script = join(root, "probe.cjs");
  writeFileSync(
    script,
    `
const {connect} = require('node:net');
const {execFileSync} = require('node:child_process');
const socket = connect(process.env.BB_PI_BRIDGE_CHANNEL);
socket.write(process.env.BB_PI_BRIDGE_CHANNEL_TOKEN + '\\n');
let buffer = '';
socket.on('data', chunk => {
  buffer += chunk;
  for (;;) {
    const end = buffer.indexOf('\\n'); if (end < 0) return;
    const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
    if (message.kind !== 'provider-auth') continue;
    const tool = execFileSync(process.execPath, ['-e', 'process.stdout.write(String(Boolean(process.env.OPENROUTER_API_KEY)))'], {encoding:'utf8'});
    process.stdout.write(JSON.stringify({type:'probe', envPresent: Boolean(process.env.OPENROUTER_API_KEY), toolEnvPresent: tool === 'true', argvContains: process.argv.some(a => a.includes(message.openrouter)), authReceived: Boolean(message.openrouter)}) + '\\n');
    process.stderr.write('echo:' + message.openrouter.slice(0, 20));
    setTimeout(() => process.stderr.write(message.openrouter.slice(20) + '\\n'), 10);
  }
});
`,
  );
  const key = "sk-or-v1-" + "1".repeat(64);
  const events: Record<string, unknown>[] = [];
  const diagnostics: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    diagnostics.push(String(chunk));
    return true;
  });
  const child = new PiRpcChild({
    cwd: root,
    env: {
      ...process.env,
      BB_PI_BRIDGE_COMMAND: process.execPath,
      BB_PI_BRIDGE_ARGS: JSON.stringify([script]),
      OPENROUTER_API_KEY: key,
      BB_OPENROUTER_PRIVATE_AUTH: "1",
    },
    args: [],
    recordThreadId: null,
    onEvent: (event) => events.push(event),
    onChannelMessage: () => {},
    onExit: () => {},
  });
  try {
    await vi.waitFor(() =>
      expect(events).toEqual([
        {
          type: "probe",
          envPresent: false,
          toolEnvPresent: false,
          argvContains: false,
          authReceived: true,
        },
      ]),
    );
    await vi.waitFor(() =>
      expect(diagnostics.join("")).toContain("[REDACTED]"),
    );
    expect(diagnostics.join("")).not.toContain(key);
  } finally {
    child.kill();
    await child.waitForExit();
  }
});
