# 21st.dev references for this project

Generated public URL index for the six 21st.dev community sections. Read
`manifest.json` for counts and limitations, not the entire JSONL in a prompt.

Search only the relevant subset:

```sh
node tools/21st-catalog/search.mjs sidebar --section components --limit 5
```

Enrich selected URLs with observed page titles, descriptions and preview links:

```sh
node tools/21st-catalog/sync.mjs --sections components --query sidebar --enrich 5
```

The parser, CLI options and update behavior are documented in
[tools/21st-catalog](../../../tools/21st-catalog/README.md).
`catalog.jsonl` and `links.txt` are generated data. The URLs are useful for
lookup; most entries have not been visually reviewed or approved by the user.
Icons are indexed as family/category pages; individual icon links are not
publicly enumerated. Video overlaps the components section.
