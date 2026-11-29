import { test } from "node:test";
import assert from "node:assert/strict";
import { protectSecrets, redact, redactText, safeJson } from "./redact.mjs";

test("scrubs nested MCP text, structured results and repeated URL credentials", () => {
  const secret = "test-only-provider-credential-527";
  const input = {
    content: [
      {
        type: "text",
        text: `Install https://21st.dev/r/example?api_key=${secret}&demo=chat\nAgain https://21st.dev/r/example?API_KEY=${secret}`,
      },
    ],
    structuredContent: {
      results: [
        {
          installCommand: `npx add "https://21st.dev/r/example?api_key=${secret}"`,
          name: "Input Bar",
          id: 12400,
        },
      ],
    },
  };
  const result = redact(input);
  assert(!JSON.stringify(result).includes(secret));
  assert.equal(result.structuredContent.results[0].name, "Input Bar");
  assert.equal(result.structuredContent.results[0].id, 12400);
  assert.match(result.content[0].text, /&demo=chat/);
  assert(input.content[0].text.includes(secret));
});

test("scrubs percent-encoded query names and encoded URLs", () => {
  for (const text of [
    "https://example.test?api%5Fkey=test-only-one&x=1",
    "https%3A%2F%2Fexample.test%3Fapi_key%3Dtest-only-two%26x%3D1",
    "https://example.test?access_token=test-only-three&amp;x=1",
  ])
    assert(!redactText(text).includes("test-only-"));
});

test("scrubs credential properties, headers, assignments and 21st tokens", () => {
  const result = redact({
    apiKey: "test-only-property",
    nested: {
      "x-api-key": "test-only-header",
      access_token: "test-only-access",
    },
    text: 'API_KEY_21ST="test-only-assignment" Authorization: Bearer test-only-bearer 21st_sk_test_only_prefix',
  });
  assert(!JSON.stringify(result).includes("test-only"));
  assert(!JSON.stringify(result).includes("21st_sk_"));
});

test("protects registered credentials in arbitrary errors and URL encodings", () => {
  const secret = "test-only/raw credential+731";
  protectSecrets([secret, undefined, "", "ab"]);
  for (const value of [
    secret,
    encodeURIComponent(secret),
    encodeURIComponent(encodeURIComponent(secret)),
  ])
    assert.equal(
      safeJson({ error: `Request failed: ${value}` }),
      '{"error":"Request failed: [REDACTED]"}',
    );
});

test("keeps nonsecret data and schemas usable and is idempotent", () => {
  const value = {
    content: [{ type: "text", text: "Ready. token count 5." }],
    inputSchema: {
      properties: {
        api_key: { type: "string", description: "API credential" },
      },
    },
    usage: { inputTokens: 42 },
    active: true,
    nullable: null,
  };
  assert.deepEqual(redact(value), value);
  const sanitized = redact({
    text: "https://example.test?api_key=test-only-credential&limit=3",
  });
  assert.deepEqual(redact(sanitized), sanitized);
});
