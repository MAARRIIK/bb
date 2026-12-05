# AI desktop packages

AI is the personal desktop distribution from `MAARRIIK/bb`. Workspace package
names and the internal `bb` CLI remain unchanged. The installer uses application
ID `dev.maarriik.ai`, displays `AI`, and installs the Linux desktop executable
and Debian package as `ai-ide`. Nightly uses `dev.maarriik.ai.nightly`,
`AI Nightly`, and `ai-ide-nightly`. Neither Debian package owns `/usr/bin/bb`.
AI's owned server uses `~/.ai-ide`, server port `39886`, and daemon port `39887`.

## Local builds

Use Node.js 22.19 or newer and pnpm 9.15.0. Run from the repository root:

```sh
pnpm install --frozen-lockfile
```

On an Apple Silicon Mac, build a DMG for installation and a ZIP for updates:

```sh
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec turbo run desktop:build --filter=@bb/desktop --output-logs=new-only
pnpm exec turbo run desktop:version-feed --filter=@bb/desktop --output-logs=new-only
```

Open the DMG in `apps/desktop/release/` and drag `AI.app` to `/Applications`.
The unsigned build requires manual approval in macOS Privacy & Security after
its first launch. A downloaded unsigned build may be blocked by Gatekeeper.
For reliable macOS automatic updates, sign and notarize every release with a
consistent Apple Developer identity.

On Ubuntu, build a Debian package and an AppImage for the machine's native
architecture:

```sh
pnpm exec turbo run desktop:build:linux --filter=@bb/desktop --output-logs=new-only
pnpm exec turbo run desktop:version-feed --filter=@bb/desktop --output-logs=new-only
sudo apt install ./apps/desktop/release/AI-*.deb
ai-ide
```

Use an Ubuntu x64 builder for the x64 release. Native Ubuntu arm64 builds are
also supported for local manual installation; the published CI channel targets
x64. ARM64 automatic updates are not configured by this workflow. Explicit architecture selection is available when the builder
and native dependencies support that target:

```sh
pnpm exec turbo run desktop:build:linux --filter=@bb/desktop --output-logs=new-only -- --x64
pnpm exec turbo run desktop:build:linux --filter=@bb/desktop --output-logs=new-only -- --arm64
```

Build one architecture per clean output directory; remove previous installer
artifacts before switching architectures. Cross-building from macOS does not
verify Linux native dependencies or Debian installation. For an isolated local
launch, set `BB_DESKTOP_USER_DATA_DIR` when using the existing packaged app
launcher; the normal installed AI profile remains separate from upstream bb.

## Repeatable CI and publication

The manual **Build AI Desktop** workflow builds macOS arm64 DMG/ZIP on
`macos-26` and Ubuntu x64 DEB/AppImage on `ubuntu-22.04`. Its jobs typecheck and
test the desktop and launcher, smoke-test the packaged app, and install the
actual Debian package. The Ubuntu baseline fixes the build environment's glibc
version. The macOS runner labels are documented in the
[GitHub runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).

Choose `latest` or `nightly`, optionally set a version override, and run the
workflow. The default stores downloadable workflow artifacts without publishing.
`target_platform` defaults to `all`; select `linux` or `macos` for a platform-only
validation build. Publication requires `all` so a channel never receives half
of its platform artifacts.
With GitHub CLI:

```sh
gh workflow run build-ai-desktop.yml --repo MAARRIIK/bb --ref main -f release_channel=latest -f publish=false
```

To publish a release, choose a new version and explicitly enable `publish`:

```sh
gh workflow run build-ai-desktop.yml --repo MAARRIIK/bb --ref main -f release_channel=latest -f version=0.50.2 -f publish=true
```

The publication job only runs in `MAARRIIK/bb`. It creates the immutable
`desktop-v<version>` release, then refreshes `desktop-latest` or
`desktop-nightly` with the complete artifact set. An existing versioned release
is rejected. Both channels need unique versions; prereleases use `nightly`.
The inherited upstream desktop workflow is disabled in the personal fork.
Local packaging always uses `--publish never`.

The complete optional macOS signing secret set is `MACOS_CERTIFICATE_P12`,
`MACOS_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_PASSWORD`, and
`APPLE_TEAM_ID`. `MACOS_CERTIFICATE_NAME` optionally selects an identity.
Missing all signing secrets produces unsigned installers; a partial set fails
the build. Unsigned installers can be published for manual installation, but
that does not establish working macOS automatic updates.

## Publish an already tested build

Use **Publish Tested AI Desktop** with the successful **Build AI Desktop** run ID
to publish existing Actions artifacts without rebuilding or downloading the
installers to a workstation. It requires both platform artifacts, matching
stable versions, and a successful build from this repository's main branch.
The versioned tag points to the producer commit; the workflow also updates
`desktop-latest`. This is a separate publication action from building artifacts.

```sh
gh workflow run publish-ai-desktop.yml --repo MAARRIIK/bb --ref main -f source_run_id=RUN_ID
```

## Updates

Both the desktop update checker and electron-updater use only these fork feeds:

- `https://github.com/MAARRIIK/bb/releases/download/desktop-latest/`
- `https://github.com/MAARRIIK/bb/releases/download/desktop-nightly/`

Keep the generated `latest-mac.yml` or `nightly-mac.yml`, ZIP, DMG, blockmaps,
and `desktop-version.json` together. Linux uses the matching `*-linux.yml`,
AppImage, and `desktop-version-linux.json`. A native ARM64 local build instead
reads `latest-linux-arm64.yml` or `nightly-linux-arm64.yml` when generating its
local version JSON. Publish the x64 CI feed to the shared update channel. The
updater replaces a writable x64 AppImage. A Debian installation checks the fork version feed and is upgraded by
installing the newer DEB with `sudo apt install ./AI-<version>-<arch>.deb`.
There is no apt repository or automatic DEB replacement in this workflow.

Until the first successful publication, these feed URLs can return 404. A
release needs both platform jobs to pass before the moving channel is updated.

## Included personal profile

Release 0.51.3 carries the versioned profile in `apps/server/src/assets/personal-profile.json`.
Its snapshot contains all 79 installed plugin identities and enabled states,
the TailGrids Workspace theme, explicit sidebar navigation, general preferences,
keyboard overrides and safe plugin settings. Both existing installations and
fresh profiles apply version `2026-12-02.3` once. Later manual edits survive
restarts; profile operation journals retain the previous values under
`<data-dir>/personal-profile/`. Partial failures remain incomplete and retry.

72 plugin packages ship with the app. The remaining seven are installed through
BB's normal plugin installer from pinned Git commits on first launch:
Code Review, Color Swatches, MCP Hub, MCP Manager, References, Russian, and Unslop. Their original
sources are not republished because a distribution license was not available
in the installed source. This first launch requires network access. Plugin
installation failure is recorded and never reported as a complete profile.

67 personal and system skills are copied into `<data-dir>/skills` with their references,
scripts and assets. They are discoverable through the existing skill catalog;
full skill instructions are read for the relevant task. No provider-global
skill directory is populated by this profile. The complete reference
catalog is recorded separately in `personal-profile/skill-catalog.json`: 205
entries without Hermes and 58 Hermes entries (four release additions were not
observed in the reference IDE), including native provider-owned
skills. Native Codex plugin packages and Hermes skills require their own
installation/account; their contents and credentials are not bundled. The
full count is not a claim that those provider services are authenticated on a
fresh machine. Reload the window after the first asynchronous profile/plugin
application to pick up the selected navigation.

The ten external MCP definitions ship disabled. The bundled on-demand helper is
installed in `<data-dir>/tools/on-demand-mcp`; it keeps one selected server alive
across related calls and closes it explicitly or on idle expiry. It reads
`<data-dir>/mcp.json` through `BB_DATA_DIR` or `AI_IDE_MCP_REGISTRY_FILE` and keeps
legacy `~/.bb/mcp.json` support. npm-based MCP commands use pinned packages and
resolve on first use, without startup connections to every MCP.

When the MCP plugin is enabled, its sidebar catalog and `bb mcp catalog --json`
read the IDE registry directly. Native CLI configuration inventories remain
separate. The personal profile keeps the MCP plugin and its inbound control
endpoint disabled, matching the current IDE. Enable the plugin explicitly to
use its catalog UI and CLI commands.

The snapshot contains no API keys, passwords, browser cookies, provider login
sessions, machine identities, SSH hosts, project directories or GitLab/Grafana
addresses. Authenticate services on the target machine when needed. Native
Codex, Claude, Antigravity, Docker and infrastructure CLIs still require their
platform-specific executable and login. The profile supplies lazy launchers for
Codex, Docker CLI, kubectl, Helm, Terraform, gh, glab, ctx7 and tvly; each selected launcher
installs only its pinned tool on first use. The managed Node runtime and npm
are exposed inside the IDE, so these commands do not require a separate system
Node installation. Docker Engine and account login are not started or copied.
See the tools inventory included with the profile. An installed plugin is not evidence that external authentication
or a system CLI is ready.

The dark color mode is seeded once in the browser before first paint, including
existing clients. Its previous local preference is backed up; later explicit
light/system selections remain respected. The new renderer starts from the
same versioned dark theme rather than inheriting the target OS color scheme.

To inspect or retry the profile through the same SDK-backed implementation, run
with the bundled Node runtime (paths below are relative to `server/dist`):

```sh
node personal-profile-assets/apply.mjs --data-dir ~/.ai-ide --url http://127.0.0.1:39886 --status
node personal-profile-assets/apply.mjs --data-dir ~/.ai-ide --url http://127.0.0.1:39886
```

Use `--owner-auth` for an owner-authenticated local server. Status only reads the
journal. Applying resources never reads or replaces credential files. Do not
point this command at an unrelated server or data directory.
