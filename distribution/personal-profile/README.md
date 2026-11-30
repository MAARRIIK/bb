# Portable personal profile assets

This folder holds 32 user-installed skills and 4 namespaced public Codex system skills (36 skill assets total), plus a safe inventory snapshot. The skills are copied with their supporting references, scripts, assets, and license/notice files; host-specific home prefixes were rewritten to `$HOME`. Dependency trees, VCS metadata, caches, and credential-like files are excluded.

## Moment-of-use loading

- Load a skill only when its task is relevant. Keep the skill's own `SKILL.md` and supporting files together; do not add every skill to every request.
- Vendored plugin skills and runtime-global skills are provided by the application/plugin bundle. The `codex-system-*` folders keep additional public Codex system skills distinct from user skills with matching names. Closed OpenAI runtime assets are not redistributed; use those capabilities through the native provider account.
- Enable or start an MCP server only for a task that needs it. Do not eagerly initialize all configured servers. Use the repo's on-demand MCP helper at `tools/on-demand-mcp` when available; open one task session, inspect only the needed tools/schemas, and close the session at task end.
- Tool/plugin presence does not imply authentication or service access. Authenticate through the target environment's normal secure setup at the moment that capability is needed; never package tokens, `.env` values, auth databases, or credential files here.
- `inventory.json` records plugin identity/version/enabled state, safe MCP server metadata (command basename, package, enabled state, environment key names only), and external CLI presence/version. It intentionally does not claim external authentication is working.
- Use `node tools.mjs --status --data-dir <dataDir>` to inspect CLI readiness and `node tools.mjs --install NAME --data-dir <dataDir>` to install one pinned CLI. `--install-all` is for explicit CI staging; each failure is reported. `--run NAME -- ARGS` lazily installs the selected CLI on first use, then runs only that command.
- CLI assets live under `<dataDir>/bin`; Codex npm dependencies live under `<dataDir>/tools/cli/codex`. No system packages, elevated permissions, MCP server startup, or background services are used. The Docker package extracts only the Docker CLI member; it never installs or starts `dockerd` or `containerd`.
- The catalog supports Linux x64 and macOS arm64. Release archives are checked against their official checksum manifests; the Docker archives use pinned SHA-256 values measured after HTTPS downloads from Docker's official static download host. Unsupported platforms are reported as not installable.
- `tools.mjs --status` separates a binary found on host `PATH` from a binary installed into this profile; only an exact version in `<dataDir>/bin` is marked ready. Service auth and cloud connectivity remain unchecked and are never inferred from installed CLI binaries or skill files.
