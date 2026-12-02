# 21st.dev reference catalog

A dependency-free Node.js parser for the public URLs published by 21st.dev in
its sitemap and these six community sections: components, themes, templates,
apps, icons, and video. It runs only when invoked and does not start an MCP
server or a background process.

## Collect or update

From the repository root, using Node.js 22.19 or newer:

```sh
node tools/21st-catalog/sync.mjs
```

The default output is `design/reference-catalogs/21st/`, independent of the
current working directory. `--output DIR` selects another destination.
The ordinary sync reads robots.txt, the published sitemap (including sitemap
indexes when present), and the six section pages. It does not crawl every
component page. Requests are sequential with a 300 ms minimum interval,
timeouts, bounded response sizes and limited retries. Both redirects and
sitemap children must remain on `https://21st.dev`; robots exclusions apply.

```sh
node tools/21st-catalog/sync.mjs --sections apps --output /tmp/21st-apps
node tools/21st-catalog/sync.mjs --sections components --query sidebar --enrich 5
```

`--enrich N` fetches metadata for at most N matching item pages, in the chosen
sections. Titles, descriptions and Open Graph preview links are saved; source
code, installation commands and media bodies are not. Enrichment is off by
default. Use small targeted batches instead of fetching thousands of pages.
Run `--help` for timeout, retry, delay and sitemap-traversal bounds.

## Files and incremental updates

- `catalog.jsonl`: one normalized record per URL, with item/collection kind,
  sections, author when present in the URL, title provenance, optional public
  description/preview/video metadata, first/last-seen dates and source URLs.
- `links.txt`: sorted, deduplicated URLs, one per line.
- `manifest.json`: counts, source results, network usage, coverage limitations
  and errors. Section counts overlap: video items are also components.

Only selected fields are retained from source pages. Query strings and URL
fragments are discarded; known credential/installation text is not retained.
No raw HTML, API responses, credentials or SVG/source bodies are saved.

Updates preserve first-seen dates and previously enriched metadata. A refresh
of one section leaves the other sections intact. Previously saved URLs absent
from a later selected snapshot are retained with `retainedFromPrevious: true`
and their old last-seen date; search omits them. No automatic deletion is
performed. A failed, empty or truncated sitemap leaves existing output intact.
A failed section produces a `partial` manifest and exit code 2; fatal failures
exit 1, and a successful public-sitemap sync exits 0. Output files use atomic
replacement individually; `manifest.json` is written last.

## Find relevant references

```sh
node tools/21st-catalog/search.mjs sidebar --section components --limit 5
node tools/21st-catalog/search.mjs dashboard --section apps --limit 5
node tools/21st-catalog/search.mjs --section video --limit 5
node tools/21st-catalog/search.mjs --section icons --collections --limit 5
```

The search is local keyword matching over names, URLs, descriptions and authors,
not an embedding service or an aesthetic assessment. Keywords from the site's
English names work best. Use `--file FILE` for a non-default JSONL catalog.
Agents should run a bounded search and read only selected records. A title
marked `url-slug` is derived from the URL; it is not an observed display name.
No record represents an approved design preference until a user evaluates it.

## Coverage and limitations

The catalogue enumerates public sitemap URLs. A successful run does not prove
that the sitemap exposes every record available after signing in. The parser
never accesses the blocked `/api/`, `/r/`, authentication or preview routes,
and never bypasses an account or paid-content gate.

Video entries are ordinary component URLs carrying sitemap video metadata;
they belong to both sections. Icons expose family and category pages rather
than an enumerated set of individual icon URLs. The advertised total number
of icons is recorded separately from collected URLs. Legacy and author URLs
may be aliases; only normalized URL duplicates are merged. The index does not
claim semantic deduplication.

Preview links are references to remote media, not downloaded images. Most
items have only URL-derived titles until targeted enrichment. Appearance,
license compatibility and fit to the IDE must be checked on the selected item
before reuse. This is a reference/search index, not model training data.

## Verify

```sh
pnpm exec turbo run test --filter=@bb/21st-catalog
```

Offline tests cover source parsing, credential-field filtering, robots/redirect
boundaries, missing icon enumeration, response bounds, truncated/empty sitemap
protection, partial failures, subset updates, local search and stale retention.
They do not access the network or run component code.

## Portable design skill

The authored `distribution/personal-profile/skills/design-with-21st` skill
includes the snapshot and offline search for future IDE installations. After
an intentional catalog refresh, run `node tools/21st-catalog/bundle-skill.mjs`
to refresh its generated assets. The command preserves SKILL.md and reference
notes and never fetches the network. Bundled search resolves its snapshot
relative to the installed skill directory, independently of the source tree.
