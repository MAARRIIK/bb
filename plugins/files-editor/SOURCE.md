# Source provenance

- Origin: https://github.com/abdoutelb/bb-plugin-files-editor.git
- Pinned commit: `4f525264e9367117afa27ff3cd899914c83c1d74`
- Installed version: `0.1.8`
- License: MIT; see `LICENSE`.
- Local adaptations: Made the package private, switched the SDK to the workspace version, added the workspace plugin builder and `prepare:bundled` script. Excluded installed dependencies, build output, caches, lockfiles, tests and fixtures.

- Runtime adaptation: Stage required non-code runtime assets into the bundled plugin during `prepare:bundled`.
