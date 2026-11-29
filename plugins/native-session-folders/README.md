# Native session folders

Groups conversations created by this IDE inside the provider's own application. Currently supports native Codex projects through the installed `codex app-server` protocol. It does not save prompt copies, change working directories, start model turns, or move transcript files.

Install with `bb plugin install ./plugins/native-session-folders --yes`. New Codex conversations are assigned after their first completed or failed turn. Session replacements and forks are handled when their new identity settles. A conversation already assigned to any native project stays there, including a manual move made after grouping.

The default native project is `AI IDE`. Settings are available in the plugin's settings page and through `bb plugin config native-session-folders`. `enabled` controls grouping; `folderName` names the project for unassigned conversations. Projects are created with empty roots, so grouping does not expand filesystem access or alter the conversation's real working directory. The managed project carries an ownership marker and an idempotency key to avoid duplicate projects.

Use `bb native-sessions sync --json` for the current thread, `--thread <id>` for a selected thread, or `--all` for existing active and archived IDE Codex conversations. This synchronizes each thread's latest native session; older replaced sessions are not migrated. Existing assignments are preserved. Failures and unsupported CLI versions are reported explicitly and can be retried.

SDK clients use `sdk.plugins.callRpc({ pluginId: "native-session-folders", method: "syncThread", input: { threadId }, outputSchema: rpcContract.syncThread.output })` or `syncAll` with empty input. The exported `rpcContract` describes the typed methods. Both CLI and RPC use the same synchronization functions as automatic lifecycle listeners.

Claude Code associates local sessions with the actual working directory. Its current public Agent SDK exposes session titles and tags but does not expose an independent conversation folder. Claude web Projects are a separate feature; CLI sessions are not automatically Claude web chats. This plugin reports Claude grouping as unsupported.

Antigravity documents `--project` for interactive CLI sessions, but does not document that flag for `agy acp`, which this IDE uses. No ACP project parameter is implemented here without confirmed support. The local machine also needs the `agy` CLI installed and authenticated. This plugin does not claim Antigravity conversations have been moved.

References: [Codex app-server](https://developers.openai.com/codex/app-server/), [Claude CLI](https://code.claude.com/docs/en/cli-reference), [Antigravity projects](https://antigravity.google/docs/projects?tab=cli), [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp).
