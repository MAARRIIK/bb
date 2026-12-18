import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  checkCodexCatalog,
  checkCodexProtocol,
  inspectCodexProtocol,
} from "./check-codex-compatibility.mjs";

async function profile(file) {
  return JSON.parse(
    await readFile(
      new URL(
        `../../../distribution/personal-profile/${file}`,
        import.meta.url,
      ),
      "utf8",
    ),
  );
}
const catalog = await profile("cli-catalog.json");
const skills = await profile("skill-catalog.json");
const inventory = await profile("inventory.json");

test("rejects older, unstable and malformed installer versions", () => {
  for (const version of ["0.172.0", "0.179.0-beta.1", "latest", undefined]) {
    const bad = { tools: { codex: { ...catalog.tools.codex, version } } };
    assert.throws(
      () => checkCodexCatalog(bad, skills, inventory),
      /Unsupported Codex CLI/,
    );
  }
  assert.throws(
    () => checkCodexCatalog({}, skills, inventory),
    /@openai\/codex/,
  );
});

test("rejects stale profile metadata and a mismatched CLI binary", async () => {
  const stale = structuredClone(skills);
  stale.entries.find(
    (entry) => entry.delivery.kind === "native_codex_builtin",
  ).delivery.version = "0.172.0";
  assert.throws(
    () => checkCodexCatalog(catalog, stale, inventory),
    /skill-catalog/,
  );
  assert.throws(
    () => checkCodexCatalog(catalog, skills, { cli_readiness: { tools: [] } }),
    /inventory/,
  );
  await assert.rejects(
    inspectCodexProtocol("0.0.0"),
    /Expected @openai\/codex/,
  );
});

test("checks browser sign-in, bound profiles, limits and chat against the actual installer CLI", async () => {
  const version = checkCodexCatalog(catalog, skills, inventory);
  const schema = await inspectCodexProtocol(version);
  checkCodexProtocol(schema);
  for (const [change, missing] of [
    [
      (s) => {
        s.requests.oneOf = s.requests.oneOf.filter(
          (item) => !item.properties.method.enum.includes("thread/resume"),
        );
      },
      /thread\/resume/,
    ],
    [
      (s) => {
        delete s.response.oneOf.find((item) =>
          item.properties.type.enum.includes("chatgpt"),
        ).properties.authUrl;
      },
      /authUrl/,
    ],
    [
      (s) => {
        s.account.properties.userId.type = "integer";
      },
      /userId/,
    ],
    [
      (s) => {
        delete s.limits.properties.accountId;
      },
      /accountId/,
    ],
    [
      (s) => {
        delete s.limits.definitions.RateLimitSnapshot.properties.secondary;
      },
      /secondary/,
    ],
  ]) {
    const broken = structuredClone(schema);
    change(broken);
    assert.throws(() => checkCodexProtocol(broken), missing);
  }
});
