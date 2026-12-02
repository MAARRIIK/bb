import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  syncCatalog,
  robotsAllows,
  createPublicFetcher,
  parseArgs,
  validateSitemapDocument,
} from "./sync.mjs";
import { buildCatalog } from "./catalog.mjs";

const origin = "https://21st.dev";
const component = origin + "/@author/components/card";
const app = origin + "/community/apps/example";
const xml = `<urlset><url><loc>${component}</loc></url><url><loc>${app}</loc></url><url><loc>${origin}/community/icons/lucide</loc></url></urlset>`;
const robots =
  "User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: https://21st.dev/sitemap.xml\n";
const quiet = () => {};
const opts = { delayMs: 0, retries: 0, log: quiet };

function fakeFetch(overrides = {}, seen = []) {
  return async (url) => {
    seen.push(url);
    if (url in overrides)
      return typeof overrides[url] === "function"
        ? overrides[url]()
        : new Response(overrides[url]);
    if (url.endsWith("/robots.txt")) return new Response(robots);
    if (url.endsWith("/sitemap.xml")) return new Response(xml);
    return new Response("<title>Public listing</title>");
  };
}

async function directory(t) {
  const output = await mkdtemp(path.join(tmpdir(), "21st-catalog-test-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  return output;
}

test("validates sitemap structure and refuses truncated XML and entities", () => {
  assert.doesNotThrow(() => validateSitemapDocument(xml));
  for (const bad of [
    xml.slice(0, -9),
    "<urlset><url></urlset>",
    "<html></html>",
    "<!DOCTYPE urlset><urlset/>",
  ])
    assert.throws(() => validateSitemapDocument(bad));
});

test("honors robots longest rules without using another bot identity", () => {
  const policy =
    "User-agent: *\nDisallow: /api/\nAllow: /api/og/\nUser-agent: GPTBot\nAllow: /api/\n";
  assert.equal(robotsAllows(policy, "/api/private"), false);
  assert.equal(robotsAllows(policy, "/api/og/poster"), true);
  assert.equal(robotsAllows(policy, "/community/components"), true);
});

test("does not request external or forbidden redirect destinations", async () => {
  const seen = [];
  const client = createPublicFetcher({
    delayMs: 0,
    retries: 0,
    robots,
    fetchImpl: async (url) => {
      seen.push(url);
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.test/api?api_key=unmasked" },
      });
    },
  });
  await assert.rejects(client.get(origin + "/sitemap.xml"), /Redirect/);
  assert.deepEqual(seen, [origin + "/sitemap.xml"]);
  await assert.rejects(client.get(origin + "/api/private"));
  assert.equal(seen.length, 1);
});

test("icons-only sync succeeds with collection URLs and reports the missing item enumeration", async (t) => {
  const output = await directory(t);
  const manifest = await syncCatalog({
    ...opts,
    output,
    sections: ["icons"],
    fetchImpl: fakeFetch({
      [origin + "/community/icons"]:
        '<script type="application/ld+json">{"@type":"ItemList","numberOfItems":17579}</script>',
    }),
  });
  assert.equal(manifest.status, "public-sitemap-indexed");
  assert.equal(manifest.items, 0);
  assert.equal(manifest.sections.icons.collections, 2);
  assert.equal(manifest.pages.icons.declaredItems, 17579);
  assert.equal(manifest.pages.icons.visibleItems, 0);
});

test("a section refresh preserves other sections and enriches within the selected section", async (t) => {
  const output = await directory(t);
  const prior = buildCatalog(
    [{ url: component, title: "Already saved card" }],
    [],
    "2025-01-01",
  );
  await writeFile(
    path.join(output, "catalog.jsonl"),
    prior.map((x) => JSON.stringify(x)).join("\n") + "\n",
  );
  const seen = [];
  await syncCatalog({
    ...opts,
    output,
    sections: ["apps"],
    enrich: 1,
    fetchImpl: fakeFetch({ [app]: "<title>App detail</title>" }, seen),
  });
  const records = (await readFile(path.join(output, "catalog.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(
    records.find((x) => x.url === component).title,
    "Already saved card",
  );
  assert.equal(records.find((x) => x.url === component).lastSeen, "2025-01-01");
  assert.equal(records.find((x) => x.url === app).title, "App detail");
  assert.equal(seen.includes(app), true);
});

test("truncated sitemap cannot overwrite an existing catalog", async (t) => {
  const output = await directory(t);
  const original = JSON.stringify(buildCatalog([{ url: component }])[0]) + "\n";
  await writeFile(path.join(output, "catalog.jsonl"), original);
  await assert.rejects(
    syncCatalog({
      ...opts,
      output,
      fetchImpl: fakeFetch({
        [origin + "/sitemap.xml"]:
          "<urlset><url><loc>" + app + "</loc></url><url>",
      }),
    }),
    /No sitemap/,
  );
  assert.equal(
    await readFile(path.join(output, "catalog.jsonl"), "utf8"),
    original,
  );
});

test("partial listing failure retains previous URLs with a visible partial result", async (t) => {
  const output = await directory(t);
  const old = origin + "/@author/components/old-card";
  await writeFile(
    path.join(output, "catalog.jsonl"),
    JSON.stringify(buildCatalog([{ url: old }], [], "2025-01-01")[0]) + "\n",
  );
  const manifest = await syncCatalog({
    ...opts,
    output,
    sections: ["components"],
    fetchImpl: fakeFetch({
      [origin + "/community/components"]: () =>
        new Response("private response body", { status: 503 }),
    }),
  });
  assert.equal(manifest.status, "partial");
  const text = await readFile(path.join(output, "catalog.jsonl"), "utf8");
  assert.equal(text.includes(old), true);
  assert.equal(text.includes("private response body"), false);
  assert.equal(manifest.errors[0].message, "HTTP 503");
});

test("CLI bounds request counts and rejects unknown sections", () => {
  assert.equal(parseArgs(["--enrich", "20"]).enrich, 20);
  for (const args of [
    ["--sections", "invalid"],
    ["--enrich", "9999"],
    ["--timeout-ms", "0"],
    ["--output"],
  ])
    assert.throws(() => parseArgs(args));
});

test("an empty sitemap cannot replace a full catalog with section roots", async (t) => {
  const output = await directory(t);
  const original = JSON.stringify(buildCatalog([{ url: component }])[0]) + "\n";
  await writeFile(path.join(output, "catalog.jsonl"), original);
  await assert.rejects(
    syncCatalog({
      ...opts,
      output,
      fetchImpl: fakeFetch({ [origin + "/sitemap.xml"]: "<urlset/>" }),
    }),
    /No sitemap/,
  );
  assert.equal(
    await readFile(path.join(output, "catalog.jsonl"), "utf8"),
    original,
  );
});

test("a successful smaller sitemap retains missing URLs as unobserved, not as current search candidates", async (t) => {
  const output = await directory(t);
  const old = origin + "/@author/components/old-card";
  await writeFile(
    path.join(output, "catalog.jsonl"),
    JSON.stringify(buildCatalog([{ url: old }], [], "2025-01-01")[0]) + "\n",
  );
  const manifest = await syncCatalog({
    ...opts,
    output,
    sections: ["components"],
    fetchImpl: fakeFetch(),
  });
  assert.equal(manifest.status, "public-sitemap-indexed");
  assert.equal(manifest.retainedUrls, 1);
  const records = (await readFile(path.join(output, "catalog.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  const retained = records.find((x) => x.url === old);
  assert.equal(retained.retainedFromPrevious, true);
  assert.equal(retained.lastSeen, "2025-01-01");
});

test("response bounds reject large declared documents without reading their content", async () => {
  const client = createPublicFetcher({
    delayMs: 0,
    retries: 0,
    robots,
    fetchImpl: async () =>
      new Response("body", {
        headers: { "content-length": String(17 * 1024 * 1024) },
      }),
  });
  await assert.rejects(client.get(origin + "/sitemap.xml"), /size limit/);
});
