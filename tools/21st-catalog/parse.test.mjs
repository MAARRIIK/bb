import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCatalogUrl,
  classifyCatalogUrl,
  parseSitemap,
  extractPageLinks,
  extractPageMetadata,
} from "./parse.mjs";

test("canonical URLs remove query and reject unsafe origins and paths", () => {
  assert.equal(
    normalizeCatalogUrl("/@a/components/card/?token=secret#x"),
    "https://21st.dev/@a/components/card",
  );
  assert.equal(
    normalizeCatalogUrl(
      "/community/components?preview=%2F%40a%2Fcomponents%2Fcard%3Fapi_key%3Dsecret",
    ),
    "https://21st.dev/@a/components/card",
  );
  for (const value of [
    "javascript:alert(1)",
    "https://evil.test/@a/components/x",
    "/api/x",
    "/auth/x",
    "/%61dmin/x",
  ])
    assert.equal(normalizeCatalogUrl(value), null);
  assert.equal(classifyCatalogUrl("/@a/components/card").kind, "item");
  assert.equal(
    classifyCatalogUrl("/community/icons/s/outline").kind,
    "collection",
  );
  assert.equal(classifyCatalogUrl("/@a"), null);
  assert.equal(classifyCatalogUrl("/community/libraries"), null);
});

test("sitemap index and video fields decode safely", () => {
  assert.deepEqual(
    parseSitemap(
      "<sitemapindex><sitemap><loc>https://21st.dev/map.xml?token=x</loc></sitemap></sitemapindex>",
    ).sitemaps,
    ["https://21st.dev/map.xml"],
  );
  const parsed = parseSitemap(
    "<urlset><url><loc>https://21st.dev/@a/components/x?a=1&amp;token=secret</loc><lastmod>2026-01-01</lastmod><video:video><video:title><![CDATA[A & B]]></video:title><video:description>One &amp; two</video:description><video:thumbnail_loc>https://cdn.test/x?token=secret</video:thumbnail_loc><video:duration>42</video:duration></video:video></url></urlset>",
  );
  assert.deepEqual(parsed.entries, [
    {
      url: "https://21st.dev/@a/components/x",
      lastModified: "2026-01-01",
      video: {
        title: "A & B",
        description: "One & two",
        thumbnailUrl: "https://cdn.test/x",
        durationSeconds: 42,
      },
    },
  ]);
  assert.deepEqual(
    classifyCatalogUrl(parsed.entries[0].url).sections.concat("video"),
    ["components", "video"],
  );
});

test("HTML links deduplicate and JSON-LD exposes only catalog items", () => {
  const html = `<title>A &amp; B</title><meta content='Description' name='description'><meta property="og:image" content="https://cdn.test/a?token=x"><a href='/@a/components/x?token=x'>x</a><a href="/@a/components/x#z">x</a><a href='https://evil.test/x'>x</a><a href='javascript:alert(1)'>x</a><script type='application/ld+json'>{"@type":"WebPage","mainEntity":{"@type":"ItemList","numberOfItems":10,"itemListElement":[{"name":"Item","url":"/@a/components/x?token=x","installCommand":"secret"},{"url":"https://evil.test/x"}]}}</script>`;
  assert.deepEqual(extractPageLinks(html, "https://21st.dev"), [
    "https://21st.dev/@a/components/x",
  ]);
  assert.deepEqual(extractPageMetadata(html, "https://21st.dev"), {
    title: "A & B",
    description: "Description",
    imageUrl: "https://cdn.test/a",
    itemCount: 10,
    items: [{ url: "https://21st.dev/@a/components/x", title: "Item" }],
  });
});

test("component slugs do not inherit root authentication exclusions", () => {
  for (const slug of ["sign-in", "preview", "api", "auth"]) {
    assert.equal(classifyCatalogUrl("/@a/components/" + slug)?.kind, "item");
  }
  assert.equal(normalizeCatalogUrl("/api%2Fprivate"), null);
  assert.equal(normalizeCatalogUrl("/community/bookmarks/private"), null);
  assert.equal(
    classifyCatalogUrl("/community/themes/legacy-theme")?.kind,
    "item",
  );
});
