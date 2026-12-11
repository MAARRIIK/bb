import { test } from "node:test";
import assert from "node:assert/strict";
import { translate } from "./bridge.mjs";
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
