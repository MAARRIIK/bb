# Design with 21st

A local BB skill for product UI work that prefers suitable ready-made
components, then adapts them to the product. It combines the project's accepted
design direction, an offline searchable 21st.dev URL snapshot, and an explicit
distinction between metadata, original source, actual visuals and tested
interaction. Catalog entries point to third-party sources; check the original
implementation and license before using code. It is not model training and
does not claim that every indexed item has been visually reviewed.

`SKILL.md` is the lightweight entrypoint. `references/` loads by task. The
bundled `scripts/search.mjs` resolves `assets/catalog.jsonl` relative to the
skill, so a fresh Linux/macOS install needs no source checkout or network for
search. Node.js is required. No hooks, daemon, MCP startup, external model API
or npm installation is added.

Refresh the generated snapshot from the source repository when explicitly
needed:

```sh
node tools/21st-catalog/sync.mjs
node tools/21st-catalog/bundle-skill.mjs
```

The second command refreshes only the search implementation and snapshot; it
preserves authored skill instructions and reference notes. See
`assets/provenance.json` for source paths and hashes. The ordinary personal
profile asset installer copies the complete skill tree into the common IDE
skill directory for future DEB and DMG installs.

The authored skill is part of this repository under its MIT license. The
catalog stores public links and metadata; external components, media and code
retain their authors' own rights. Prefer the actual component source and
preserve its interaction when adapting it. If source or license access is
blocked, report that rather than presenting a hand-made substitute as the
found component. Preview images are not redistributed here.
