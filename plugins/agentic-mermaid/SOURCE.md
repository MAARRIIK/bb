# Source provenance

- Origin: https://github.com/bottlebrushes/bb-plugin-agentic-mermaid.git
- Pinned commit: `303c477704628334f50d0ae9f3e2530bd0fe8c69`
- Installed version: `0.1.0`
- License: MIT; see `LICENSE`.
- Local adaptations: Made the package private, switched the SDK to the workspace version, added the workspace plugin builder and `prepare:bundled` script. Excluded installed dependencies, build output, caches, lockfiles, tests and fixtures.

- Runtime adaptation: Stage required non-code runtime assets into the bundled plugin during `prepare:bundled`.
