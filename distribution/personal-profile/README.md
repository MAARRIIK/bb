# Portable personal profile assets

This folder holds 63 user-installed skills and 4 namespaced public Codex system skills (67 skill assets total), plus a safe inventory snapshot. The skills are copied with their supporting references, scripts, assets, and license/notice files; host-specific home prefixes were rewritten to `$HOME`. Dependency trees, VCS metadata, caches, and credential-like files are excluded.

## Moment-of-use loading

- Load a skill only when its task is relevant. Keep the skill's own `SKILL.md` and supporting files together; do not add every skill to every request.
- Vendored plugin skills and runtime-global skills are provided by the application/plugin bundle. The `codex-system-*` folders keep additional public Codex system skills distinct from user skills with matching names. Closed OpenAI runtime assets are not redistributed; use those capabilities through the native provider account.
- Enable or start an MCP server only for a task that needs it. Do not eagerly initialize all configured servers. Use the repo's on-demand MCP helper at `tools/on-demand-mcp` when available; open one task session, inspect only the needed tools/schemas, and close the session at task end.
- Tool/plugin presence does not imply authentication or service access. Authenticate through the target environment's normal secure setup at the moment that capability is needed; never package tokens, `.env` values, auth databases, or credential files here.
- `inventory.json` records plugin identity/version/enabled state, safe MCP server metadata (command basename, package, enabled state, environment key names only), and external CLI presence/version. It intentionally does not claim external authentication is working.
- Use `node tools.mjs --status --data-dir <dataDir>` to inspect CLI readiness and `node tools.mjs --install NAME --data-dir <dataDir>` to install one pinned CLI. `--install-all` is for explicit CI staging; each failure is reported. `--run NAME -- ARGS` lazily installs the selected CLI on first use, then runs only that command.
- CLI assets live under `<dataDir>/bin`; Pinned npm CLI dependencies live under `<dataDir>/tools/cli/<name>`. No system packages, elevated permissions, MCP server startup, or background services are used. The Docker package extracts only the Docker CLI member; it never installs or starts `dockerd` or `containerd`.
- The catalog supports Linux x64 and macOS arm64. Release archives are checked against their official checksum manifests; the Docker archives use pinned SHA-256 values measured after HTTPS downloads from Docker's official static download host. Unsupported platforms are reported as not installable.
- `tools.mjs --status` separates a binary found on host `PATH` from a binary installed into this profile; only an exact version in `<dataDir>/bin` is marked ready. Service auth and cloud connectivity remain unchecked and are never inferred from installed CLI binaries or skill files.

## Open Design skills

Eight task-scoped skills are vendored from `nexu-io/open-design` at revision
`829d4c6386089cbbbcf18b85220a1848f8409a3c`: `reference-design-contract`,
`frontend-design`, `impeccable-design-polish`, `web-design-guidelines`, `animate`,
`ui-animation`, `writing-guidelines`, and `export-download-debugging`.
Each skill includes its reference files, applicable licenses and an
`OPEN-DESIGN.md` adaptation notice. The existing profile asset installer copies
these directories into the common IDE skill catalog on Linux and macOS, even
when the settings profile version is already applied. No global instruction
injection, MCP startup, or dependency installation is added. Video-analysis
scripts require optional FFmpeg/Python dependencies only when invoked.

## Optional Elephant-Goldfish Model

`skills/egm` provides one common IDE entrypoint for EGM 0.1.1, pinned to Google
revision `d306fb1fe813115d2ee5da11abb3fc949f4962ee`. The complete upstream runtime
is preserved inside `skills/egm/runtime`; `SOURCE.json` records its hashes.
The local entrypoint permits AI-discretion use for consequential design risks,
with one bounded fresh-context review by default. It skips routine changes
and preserves Russian output, existing authorization, and the user's model
policy. Full interactive workflows are available when explicitly requested.
No automatic hooks, persistent processes, MCP connections or native CLI
registrations are added. The existing profile asset installer copies the
entrypoint and all supporting files into the common catalog on both platforms.

## Agent concurrency

Profile `2026-12-01.1` sets Codex and Claude native Agent limits to 64, the
workflow per-run concurrency to 64, and the common BB default host concurrency
to 64. These are ceilings, not a requirement to launch 64 workers. Explicit
host overrides, a global BB limit, disabled subagents, and provider limits
still apply. Claude ultracode, resumed agents and subtask forks have native
exceptions. Antigravity does not expose a verified public native concurrency
override; its BB threads use the common host limit, while native subagents
remain subject to Antigravity's own limits. No unsupported setting is sent.

## Design with 21st

`skills/design-with-21st` is the project-authored design skill. It preserves the
accepted IDE direction, searches a bundled public URL snapshot, and separates
discovery/metadata from observed visuals, tested interaction and user approval.
Only its description is needed for discovery; its body, reference notes and
selected catalog results load when a relevant UI task needs them. Search runs
offline from any working directory with Node.js. The full catalog is not
injected into prompts. No images, external component code, MCP server or
background process are bundled.

Refresh the generated skill assets after an intentional catalog update with
`node tools/21st-catalog/bundle-skill.mjs`. It updates the three search modules,
JSONL snapshot, manifest and hashes without changing authored instructions.
The existing profile installer carries the entire skill into DEB/DMG installs.

## Development, documentation and research profile

Profile `2026-12-02.2` adds the 18 skills installed in the current IDE: code
quality and review, debugging and verification, current documentation and web
research, technical writing, Docker, Spring Boot testing, React performance,
Helm, Terraform tests and Jenkins test stages. Jenkins is the selected CI
workflow. Each skill keeps its supporting files and executable scripts, with
its upstream revision and file hashes in `SOURCE.json`. Available upstream
licenses are included; the Anthropic skill tree does not contain an explicit license file at the
recorded revision. Karpathy and Vercel declare MIT in their skill frontmatter. Skill presence does not establish external service access.

The snapshot also includes the installed Russian interface and Unslop plugins
at fixed commits, and matches the current sidebar panel selection and disabled
MCP plugin. The TailGrids theme CSS matches the running IDE. Existing source
improvements to native agent concurrency remain included. The design reference
catalog retains the larger source collection and adds missing live IDE material.

`ctx7` 0.13.1 and `tvly` 1.0.2 are pinned in the portable CLI catalog. Their
wrappers install the selected tool on first use; keys and login state are not
bundled. All skill bodies and MCP tools continue to load only when needed.

## Complete live IDE catalog

`skill-catalog.json` records every skill visible in the reference IDE on
2026-12-02, plus four unobserved release additions: 205 entries excluding
Hermes, plus 58 Hermes entries (263 total). This total is separate from the
67 copied profile asset folders. The 205 entries comprise 67 profile assets,
36 bundled plugin skills, five skills from
pinned first-run plugins, two Codex-managed builtins, and 95 native Codex
plugin skills. The installer copies this metadata catalog to
`<dataDir>/personal-profile/skill-catalog.json`; it does not inject it into
every agent request. Each entry records its delivery route and observed hash.

The native Codex plugin packages and Hermes skills remain owned and discovered
by those providers. They require the corresponding native installation and,
where applicable, account access. Their metadata in this snapshot does not
install the packages or establish authentication. Closed provider assets,
credentials and account configuration are not redistributed. Fresh machines
therefore receive the portable profile and plugin skills; their full native
catalog appears when the matching providers and accounts are configured.

The three provider/concurrency skill descriptions include the newer source
settings for agent limits. Their source hashes intentionally differ from the
older installed IDE and are recorded separately.

## Default Hermes Agent installation

Packaged desktop IDE launches a background installation of Hermes Agent on its
server machine on startup, preserving an executable already on PATH or in
~/.local/bin. The official v0.23.6 installer and its source commit are pinned;
SHA-256 is checked before execution. Installation is non-interactive, skips
browser/computer-use downloads and interactive account setup, and exposes the
existing or newly installed command through the IDE data directory's bin folder.
Internet, git and curl are required. Provider authentication and model selection
remain separate. No credentials or Hermes user data are included in installers.
A failed attempt is logged and retried on the next IDE launch; an IDE shutdown
aborts the installer. Set BB_DISABLE_BUNDLED_HERMES=1 to opt out. Source and CI
runs do not automatically install Hermes.

## Default agent routing instructions

Profile `2026-12-03.1` uses `agent-routing.md` as the default Custom instructions
text for new installations. The installer snapshot carries the same text;
personal home paths are replaced with the portable IDE data directory path.
Existing nonempty custom text and user edits remain preserved during upgrades.
The Custom instructions field accepts up to 32,768 characters.

## Selected audit and design skills

Profile 2026-12-05.1 adds three adapted, on-demand skills: skill-portfolio-auditor
(MIT), design-critic and design-feedback-collector (Apache-2.0). Their licenses,
notices and pinned commit provenance are retained within each skill directory.
The bb--skill-portfolio-audit builtin supplies the CLI/SDK catalog audit and
its skill-portfolio-cli reference. It uses existing skill discovery; candidates
are metadata heuristics with explicit coverage limits. No background service,
model calls, additional provider or separate feedback database is introduced.
