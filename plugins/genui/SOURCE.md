# Source provenance

- Origin: https://github.com/ComicBit/bb-plugin-genui.git
- Pinned commit: `d8cac8d1781bac336214cc38981aba4a58d9c1c0`
- Installed version: `0.3.2`
- License: Apache-2.0; see `LICENSE`.
- Local adaptations: Made the package private, switched the SDK to the workspace version, added the workspace plugin builder and `prepare:bundled` script. Excluded installed dependencies, build output, caches, lockfiles, tests and fixtures.

- Runtime adaptation: Stage required non-code runtime assets into the bundled plugin during `prepare:bundled`.
