import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCatalog,
  searchRecords,
  summarize,
  shortText,
} from "./catalog.mjs";

const component = "https://21st.dev/@author/components/side-panel";

test("deduplicates items, combines video membership and keeps observed metadata", () => {
  const records = buildCatalog(
    [
      {
        url: component + "?api_key=unmasked",
        video: {
          title: "Side panel",
          thumbnailUrl: "https://cdn.test/poster.png?token=unmasked",
          durationSeconds: 4,
        },
        title: "Side panel",
        source: "https://21st.dev/sitemap.xml",
      },
      { url: component, source: "https://21st.dev/community/components" },
      { url: "https://evil.test/x" },
    ],
    [],
    "2026-01-01",
  );
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].sections, ["components", "video"]);
  assert.equal(records[0].previewUrl, "https://cdn.test/poster.png");
  assert.equal(records[0].title, "Side panel");
  assert.equal(records[0].sources.length, 2);
  assert.equal(summarize(records).video.items, 1);
  assert.equal(JSON.stringify(records).includes("unmasked"), false);
});

test("does not store sensitive text or arbitrary upstream fields, including previous data", () => {
  assert.equal(shortText('{"api_key":"unmasked"}'), undefined);
  assert.equal(
    shortText('{"installCommand":"npx --token=unmasked"}'),
    undefined,
  );
  const old = [
    {
      url: component,
      title: '{"api_key":"unmasked"}',
      description: "authorization=unmasked",
      firstSeen: "2025-01-01",
      installCommand: "unmasked",
    },
  ];
  const records = buildCatalog(
    [
      {
        url: component,
        installCommand: "unmasked",
        description: '{"api_key":"unmasked"}',
      },
    ],
    old,
    "2026-01-01",
  );
  assert.equal(records[0].firstSeen, "2025-01-01");
  assert.equal(JSON.stringify(records).includes("unmasked"), false);
});

test("searches a bounded relevant subset and excludes collections by default", () => {
  const records = buildCatalog([
    { url: component, title: "Compact sidebar" },
    { url: "https://21st.dev/community/icons", title: "Icon sidebar search" },
    { url: "https://21st.dev/community/apps/example", title: "Task manager" },
  ]);
  assert.deepEqual(
    searchRecords(records, { query: "sidebar", limit: 1 }).map((x) => x.url),
    [component],
  );
  assert.equal(searchRecords(records, { section: "icons" }).length, 0);
  assert.equal(
    searchRecords(records, { section: "icons", collections: true }).length,
    1,
  );
});
