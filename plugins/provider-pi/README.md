# Pi provider

First-party plugin for the [Pi coding agent](https://github.com/earendil-works/pi/tree/main/packages/coding-agent).
Pi is user-installed (`npm install -g @earendil-works/pi-coding-agent`, 0.84.3
or newer); the plugin ships no agent tree.

What lives here:

- `server.ts` — provider registration, read-only API preset RPC, and the `bb pi`
  CLI. `src/api-connections.tsx` adds the bilingual settings panel using BB's
  existing encrypted environment SDK. The plugin never handles credential writes
  on its backend or rewrites native Pi auth/model files.
- `src/host.ts` — the `bb.host` artifact, two surfaces in one file: the
  provider bridge (`packages/plugin-sdk/src/internal/pi/bridge/`, a thin bridge over `pi --mode rpc` plus the
  bb extension pi loads) and the host entry that answers `resolveNativeRoots`
  (`src/native-roots.ts`).
- `src/delta-translation.ts` — pi's session events become bb's thread deltas.
- `packages/plugin-sdk/src/internal/pi/bridge/provider-maintenance.ts` — the install gate (`pi --version`
  ≥ 0.84.3) and the install/update actions: install through npm; update a
  pi.dev managed install (`packages/plugin-sdk/src/internal/pi/bridge/pi-managed-install.ts`) with
  `pi update --self`, a Bun or npm global install through that package
  manager, and any other install with `pi update --self`.
- `packages/plugin-sdk/src/internal/pi/bridge/extension-ui.ts` — pi extension dialogs reach the user:
  `ctx.ui.select/confirm/input/editor` inside a pi extension arrive as pi RPC
  `extension_ui_request` lines, the bridge forwards each dialog as a
  `provider-pi/extension-ui` interaction request, and the plugin's pending
  interaction renderer (`app.tsx`) shows it and returns the answer to pi.
  Fire-and-forget requests (`notify`, `setStatus`, `setWidget`, `setTitle`,
  `set_editor_text`) are accepted and dropped. A dialog left pending when the
  session closes is answered cancelled. Requests that fail validation are
  answered cancelled, never forwarded. Select answers must match an offered
  option. Helper sessions without a dialog handler automatically cancel dialogs
  so extensions cannot block helper startup waiting for user input.

## Skills

Pi's skill layout is the plugin's fact, so bb lists pi's skills beside its
own and core holds no pi policy. The registration declares the documented
directories (`experimental_nativeSkillRoots`):

- `user`: `.pi/agent/skills` and `.agents/skills` under the host's home.
- `project`: `.pi/skills` and `.agents/skills` under the workspace.

The directories only a host knows are the host entry's answer
(`experimental_resolvesNativeRoots`): when bb lists skills on a host it asks
the plugin's host entry there, which reads `<agentDir>/settings.json`'s
`skills` entries (absolute, `~`-relative, or relative to the agent dir) and
adds `<agentDir>/skills` when `PI_CODING_AGENT_DIR` moves the agent dir. Each
host answers for itself, from its own files, at listing time (bb caches the
answer briefly). A settings entry that names a declared directory is listed
once: bb scans each directory once, and the declared root wins.

Not listed, by design:

- Skills pi loads through `packages` (npm/git installs pi manages itself) and
  `!pattern` disable entries: pi still applies them, bb does not show them.
- A settings entry naming a single `.md` file (`SKILL.md` or any other
  markdown file pi loads as one skill): it has no directory root to scan.
- The trusted project's `.pi/settings.json` `skills` entries: the host entry
  reads the user settings only.
- `.agents/skills` in ancestor directories of the workspace (pi walks up to
  the git root): the declared `project` roots resolve against the workspace
  only.

## Environment

The API connections panel covers Gemini (`GEMINI_API_KEY`), Kimi / Moonshot AI
(`MOONSHOT_API_KEY`), GLM / Z.ai Coding Plan (`ZAI_API_KEY`) and DeepSeek
(`DEEPSEEK_API_KEY`). Pi's native catalog supplies models and real context sizes.
See [the Pi skill](skills/pi-provider/SKILL.md) for UI, CLI and SDK setup and native
credential precedence. Saving a key does not make a paid request or validate it.

`BB_PI_BRIDGE_COMMAND` and `BB_PI_BRIDGE_ARGS` point the bridge (and its
version probe) at a pi executable other than the `pi` on `PATH` — a pinned
install in a temporary prefix, say. The plugin declares them as environment
passthrough, so a value set on the host daemon's environment reaches the
bridge process; bb strips every other inherited `BB_*` variable.

## Bridge channel

Besides pi's RPC stdin and stdout, the injected extension talks to the bridge
over its own channel: tool calls and results, fork and leaf requests, and
settlement reports. The bridge listens on a Unix socket in a private temporary
directory (a named pipe on Windows) and passes its address and a one-time token
to pi in `BB_PI_BRIDGE_CHANNEL` and `BB_PI_BRIDGE_CHANNEL_TOKEN`. The extension
removes both from its environment, connects once per pi process, and sends the
token first; the bridge drops any connection that does not. Environment
variables survive launchers, so pi works behind `cmd.exe` shims (npm, pnpm,
the Pi installer), Bun's `pi.exe`, and wrappers that start pi as a child
process, none of which forward extra stdio descriptors.

## Tests

The bridge tests drive `packages/plugin-sdk/src/internal/pi/bridge/fake-pi-rpc.mjs`, a scripted
`pi --mode rpc` that loads the real bb extension the way pi does and speaks
pi's framing (LF-delimited JSON, raw U+2028 and U+2029). Its prompts script a
turn: `/tool <name> <json>` runs an extension tool, `/hold` keeps the run open
until `abort` or a steer, `/fail-run` ends it with an assistant error, `/ui
<json>` opens an extension dialog, `/reload` reloads the extension the way
pi's `ctx.reload()` does before answering, and `/die` exits mid-run. `FAKE_PI_*`
environment variables select the rest: the reported version (`crash` for a
broken install), logs of spawns, commands, prompts, and tools, and the faults
the lifecycle and steering tests inject.

`bridge.bun-runtime.test.ts` runs the same fake under Bun when it is
installed: pi ships as a Bun standalone binary, so the extension's channel
socket has to work under Bun's `node:net` as well as Node's.

The recorded-conformance replay of bb's committed pi recordings
(`packages/provider-bridge-protocol/recordings/pi`) runs in
`@bb/provider-parity` (`pi-recorded-conformance.test.ts`), because the
recordings live outside the plugin.

## Optional FreeLLMAPI setup

Pi settings offer FreeLLMAPI as an opt-in gateway to third-party free-tier models.
The offer explains remote data processing, limits and Docker requirements. It opens
an editable setup request in the new-thread composer; it does not send a message,
install software, enable a gateway, or change credentials by itself. Not now dismisses
the offer for the current settings view.

CLI: `bb pi freellmapi-setup --language ru --json` returns the explanation and setup
request without making changes. SDK: call provider-pi RPC `freellmapi-setup.get`
with `{language: "ru"}`; the same guide is used by the UI and CLI.
Personal gateway configuration, model lists, keys and history are never bundled by
this feature. Setup is performed by the chosen assistant only after the user sends
the reviewed request.

## Optional setup after plugin installation

After a plugin installation watched by the open IDE succeeds, the app offers
FreeLLMAPI setup in a dismissible window. Failed, cancelled and historical jobs
do not trigger it. "Not now" defers until another installation. "Don't offer
again" and starting setup suppress future offers in that browser profile.
Setup opens an editable assistant request; it does not install software or send
messages automatically. The request asks the assistant to discover and configure
the entire available gateway model catalog, retain real capabilities, and report
providers requiring credentials or quota separately. It never assumes unavailable
models work.
