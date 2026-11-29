---
name: native-sessions
description: Group IDE-created Codex conversations in the native Codex application's project list, inspect grouping failures, or synchronize existing conversations.
---

# Native conversation grouping

This plugin assigns native Codex conversations to the `AI IDE` project after a turn settles. It preserves conversations that already belong to any native project. It uses native metadata APIs, does not change working directories, and does not copy prompts or move transcript files.

Run `bb native-sessions sync --json` for the current thread, `bb native-sessions sync --thread <id> --json` for a selected thread, or `bb native-sessions sync --all --json` to synchronize the latest native sessions of active and archived IDE Codex threads. Inspect every returned status. `failed` and `unsupported` are not successful moves; retry after resolving the reported cause. Older replaced native sessions are not migrated.

Settings are available through `bb plugin config native-session-folders`: `enabled` defaults to true and `folderName` defaults to `AI IDE`. Changing the name affects unassigned conversations; existing native assignments stay in place. Updating Codex may be necessary if its project API is unavailable.

Claude's current public SDK does not offer independent conversation folders. Antigravity's interactive CLI documents `--project`, but support for this IDE's `agy acp` launch is not confirmed. Report these limits explicitly. Do not change cwd or move raw transcript files as a substitute for native grouping.
