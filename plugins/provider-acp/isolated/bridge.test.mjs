import { test } from "node:test";
import assert from "node:assert/strict";
import { translate, launch } from "./bridge.mjs";
for (const method of [
  "session/new",
  "session/load",
  "session/resume",
  "session/fork",
  "session/list",
]) {
  test(method, () => {
    const req = {
      method,
      id: 1,
      params: {
        cwd: "/Users/local",
        additionalDirectories: ["/tmp"],
        sessionId: "A",
        mcpServers: [],
      },
    };
    assert.deepEqual(JSON.parse(translate(JSON.stringify(req))), {
      ...req,
      params: { cwd: "/workspace", sessionId: "A", mcpServers: [] },
    });
  });
}
test("keeps prompts and responses intact", () => {
  for (const line of [
    '{"id":1,"result":{"cwd":"a"}}',
    '{"method":"session/prompt","params":{"cwd":"a"}}',
  ])
    assert.equal(translate(line), line);
});

test("selects only the requested CLI and separates login from ACP", () => {
  assert.deepEqual(launch("kimi", ["acp", "--login"]).slice(2), ["login"]);
  assert.deepEqual(launch("qwen", ["acp", "--login"]).slice(2), []);
  assert.deepEqual(launch("kimi", ["acp"]).slice(2), ["acp"]);
  assert.deepEqual(launch("qwen", ["acp"]).slice(2), [
    "--acp",
    "--experimental-skills",
  ]);
  assert.throws(() => launch("other", ["acp"]));
  assert.throws(() => launch("kimi", ["acp", "--login", "extra"]));
});
