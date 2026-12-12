# WEB chat providers (experimental)

The shared tool is called `web_exchange`. New conversations use the `web_` ID prefix. Existing `deepseek_` conversation IDs remain valid. The selected provider determines the website for both prefixes.

The shared `provider-deepseek-web` plugin registers DeepSeek Web, Claude Web, Kimi Web and Qwen Web. Each site has its own origin, chat paths and page selectors in `src/sites.ts`. Claude, Kimi and Qwen are text-only. Workspace actions are available only on DeepSeek. A loaded adapter does not prove that the current live website layout is supported.

Open **Models and accounts → WEB** and choose the matching website and profile. Pick the sign-in window, sign in on the website, then confirm completion in the IDE. The profile remains unverified. In a conversation using that same provider, open **+ → WEB**, refresh, select that profile and window and connect. If the site shows a login prompt or a verification challenge, complete it manually. Never resend an uncertain message automatically.

## DeepSeek-specific behavior

DeepSeek Web runs a BB coding thread through `https://chat.deepseek.com/`, using the model currently selected on the website. It uses your manually signed-in browser account, without an API key. BB does not verify account access, a subscription, remaining quota, or the identity of the website model. This is an experimental browser integration; changes to the website can stop it.

## Connect a thread

Select **DeepSeek Web → Website current model** when creating a thread or in an existing thread, then choose an AI IDE window in the WEB panel and connect explicitly. On the first message in a new unbound chat, choose a private profile and window in the inline form, then click **Connect and send**. Cancelling leaves the message unsent. Standalone CLI exchanges still require an existing connection. The selected host, window and generation are frozen in the request; BB does not choose a newer generation or another window. Existing threads keep their own dedicated tabs and conversations. Complete sign-in manually if requested. Choose an explicit private WEB profile created in Models and accounts → WEB. Native cookies and sessions are isolated per profile and host.

If no desktop is connected, or several are available, choose one explicitly:

1. Select the DeepSeek Web thread.
2. Open that thread's side-panel actions and choose **WEB**.
3. Select a connected desktop browser and click **Open browser and connect**. This creates and reveals a dedicated DeepSeek chat tab for this BB thread.
4. Complete account sign-in yourself in that browser. If the browser requires manual control, take control, finish signing in, then click **Reconnect browser**. It reacquires the same dedicated tab and conversation. Use **Refresh status** to inspect the page again. A connected tab or a ready-looking page does not confirm authentication.
5. Send a text request in the BB thread. Only DeepSeek in workspace mode receives BB instructions and can request workspace actions.

The setup is bound to a thread, rather than a global provider settings page, and depends on the built-in Browser Automation plugin. The AI desktop includes both plugins. In another source installation, build with Turbo and install both plugins:

```sh
bb plugin install builtin:browser-automation --yes
bb plugin install ./plugins/provider-deepseek-web --yes
```

**Release browser connection** removes that thread's server binding. It is not a website account sign-out. The browser account remains managed by the user.

After manually taking browser control, use **Reconnect browser**, rather than releasing the connection. A failed lease can leave the bridge stopped; reconnect the same tab to resume. Reconnect remains available after an inspection error and does not create a replacement chat. The desktop selection stays locked while a binding exists. The equivalent CLI action is `connect` with that same desktop instance ID.

Open these controls from the thread's right-panel **+** menu: choose **WEB**. In the Russian interface, **Reconnect browser** is labelled **Подключить снова**. Keep the existing website tab and use this button after manual sign-in or a stopped browser session.

Desktop automation sessions have a bounded control lease. A completed answer does not renew that lease indefinitely. If a later exchange reports `Session stopped or expired`, reconnect explicitly before starting a new request. An exchange reported as uncertain must not be automatically resent after reconnecting: inspect its existing conversation first. Reconnecting automation does not establish a separate website account or quota.

New exchanges check the attached automation session's availability before creating an exchange journal or running browser code. A known stopped, closed, missing or expired session returns a reconnect instruction with `no message was sent`. Previously recorded receipts retain priority, including uncertain submissions. Availability checks do not renew control leases. Replies preserve paragraph breaks and preformatted indentation while excluding reasoning and copy controls from a detached clone of the answer.

The bridge can resume after its own release or restart using the same provider ID, but only from an existing server binding to the same dedicated tab and chat. After a successful website reply, the binding persists the conversation URL; the browser driver refuses to fill a different chat. If the desktop restarts and its generation changes, explicitly release the stale binding and connect again. Never silently create a replacement chat. This bridge recovery does not restore a binding explicitly removed with **Release browser connection**.

Login prompts, CAPTCHA, verification challenges, uncertain replies, and an unrecognized page layout stop the turn with a reason. Complete any required interaction yourself. Refresh the status and send a new request when ready; BB does not bypass verification or automatically resubmit an uncertain request.

A new page has up to ten seconds to finish loading before any draft is inserted. Send is activated once through its visible website control, including when the native browser pane is too narrow for pointer coordinates. If an existing conversation redirects to sign-in or verification, its binding remains intact and status shows that required interaction. After signing in, restore the saved website conversation before continuing that BB thread.

## Text-only tasks

Turn **Workspace actions** off in the model's session options for summaries and other text-only tasks. The discovered model catalog exposes this switch; the legacy default is on. The choice remains active across turns. BB supplies per-thread `BB_THREAD_STORAGE`; the bridge saves only the exact thread/provider identity and boolean mode there, so release/restart does not silently re-enable workspace actions. Without host thread storage, the choice lasts only for the current bridge session and must be supplied again on resume. Invalid saved state blocks resume. The CLI equivalent is `bb thread options <thread-id> --set workspace-actions=false`, then `bb thread tell <thread-id> --message-file <brief-file>`.

Text-only mode sends only the current user message. The bridge omits BB instructions, project rules and protocol prompts. The website retains its own conversation context. Replies are literal text, including Markdown or JSON, and cannot dispatch workspace actions. Workspace mode retains the strict final/actions JSON protocol and the existing user approvals.

If Qwen does not acknowledge submission within five seconds, check the website before sending anything else. The plugin never automatically repeats an uncertain submission.

For a direct exchange, use `bb deepseek-web exchange --thread <id> --turn <uuid> --text <text> --format text`. Omit `--format` or use `--format workspace` for the legacy protocol. The RPC field is optional `replyMode: "text" | "workspace"`. A saved exchange cannot be reinterpreted under another format; its receipt is preserved without resubmission. Inspect an uncertain exchange before sending a new request.

## Exchange outcomes and cancellation

New blocked exchanges can include a bounded `diagnostic`: `code`, `sendOutcome: "not_sent" | "unknown"`, and `automaticRetry: false`. Login, verification, changed layout, unavailable website/model, lost browser control and cancelled delivery have separate codes. Old receipts without this optional field remain readable; absence never authorizes a resend. A website-reported limit is not a measured subscription quota. BB does not choose another account, provider or website model.

A blocked attempt before Send reports `not_sent`. Once the click may have started, a lost response, tab closure, timeout or auth/layout change has `unknown` outcome. Preserve the existing conversation and inspect it manually. Raw Browser Automation errors and raw alert text are not copied into exchange receipts or inspection failures.

Stop is checked again after asynchronous profile/workspace validation and after journal persistence. A cancelled attempt leaves a blocked receipt; late tool/DOM replies cannot complete the stopped bridge turn. Reading the same receipt, including after plugin reload, does not submit again. Preserve the exact thread, turn UUID, text, reply format and private route generation when checking a receipt.

Use **Refresh status** after finishing manual sign-in in Models and accounts → WEB. It refreshes both the exact window snapshot and private profile readiness; it never connects automatically. An unavailable or retired profile must be selected and connected explicitly.

The adapter consumes only a completed bounded answer after the website stops generating; it does not expose partial DOM text as a final answer. Paragraphs and preformatted indentation are preserved, thinking/copy controls excluded. Text mode returns literal text; workspace mode still validates its complete action envelope and approvals.


## Workspace action execution

The protocol supports reading a relative workspace file, listing a relative directory, writing complete file contents, and running a shell command. Website responses are validated before use. Each response may request at most eight actions; a turn permits at most 20 exchanges. Repeated action IDs are rejected instead of replayed. Tool output is returned to the model as untrusted data. Continuation messages have a shared 50,000-character JSON budget; shortened outputs are marked `truncated` and retain each action ID and exit code. Original BB tool receipts remain complete within their own bounds.

Writes and commands require an explicit decision in **Approve workspace actions**. The approval form usually lasts 10 minutes; timeout, **Deny**, or cancellation never approves execution. Command text is displayed in full. The full contents of each file are available in the expandable file contents section before approval. Commands execute with the local user's permissions, without an additional sandbox. Review each requested command and file before approving it.

An in-progress operation is reported immediately when another browser control is requested; resolve pending approval or stop the turn first. Website exchanges wait up to 60 seconds and never automatically resend after timeout.

The bridge emits actual website replies and workspace tool results into the thread. It does not invent token counts, authentication success, model identities, or execution receipts. Continuation tool results share a serialized JSON budget of 50,000 characters; shortened results are marked `truncated` while retaining action IDs and exit codes. Native BB tool receipts keep their existing bounds. Attachments and session forks are unsupported. Existing website context is never silently replaced with a fresh conversation.

## Programmatic surface

The CLI uses the current BB thread by default. Pass `--thread <thread-id>` to select it explicitly. All commands return JSON:

```sh
bb deepseek-web desktops --thread thr_example
bb deepseek-web connect --thread thr_example --profile <profileId> --host host_id --desktop window_instance_id --generation window_generation
bb deepseek-web status --thread thr_example
bb deepseek-web disconnect --thread thr_example
```

The execution commands are `bb deepseek-web exchange --thread <id> --turn <uuid> --text <text>` and `bb deepseek-web execute --thread <id> --turn <uuid> --actions '<JSON array>' [--request <uuid>]`. `execute` starts an async job and immediately returns its request ID; BB generates an ID unless `--request` is supplied. Read its state and terminal receipts with `bb deepseek-web execution-status --thread <id> --request <uuid>`, or cancel with `bb deepseek-web execution-cancel --thread <id> --request <uuid>`. Writes and commands still use the server-side user approval. The request ID and input are immutable: reusing an ID with changed input fails, and cancelling before start creates a tombstone. Up to 100 records are retained for one hour; terminal records may be evicted. After plugin restart, an old request may be unknown; its journal remains uncertain and BB refuses to resume or re-execute it automatically.

The blocking `execute` RPC remains available for quick calls with a 75-second limit. Prefer the async jobs for writes and commands that may wait longer for approval. The native execute tool starts, polls, and cancels async jobs. Async RPC methods `executionStart`, `executionStatus`, and `executionCancel` return `running`, `completed` with results, `failed` with an error, or `cancelled`.

The typed RPC contract lives in `src/contracts.ts`. `desktops`, `connect`, `status`, and `disconnect` take the BB `threadId`; `connect` also takes the frozen `target: { hostId, instanceId, generation }`. `exchange`, `execute`, and `executionStart` take validated turn keys and actions; `executionStatus` and `executionCancel` take the `threadId` and request UUID. The same approvals apply when actions are initiated programmatically. If release cannot reach an old host, cleanup may need to be confirmed before release can finish; do not force-forget that binding.

The provider, CLI and RPC `exchange` all require an explicitly connected route. With no valid route they return `blocked` without opening a window or submitting a website message, including when a single window is available. `status` and workspace execution never create a connection. Legacy or stale bindings require explicit recovery; no route is replaced automatically.

Status reads do not reserve the workspace-action lock. While another operation
is active, a status reply can contain the existing binding with no inspection;
it does not claim that the website is ready.


## Explicit route identity and recovery

`desktops` returns each window's `{ target: { hostId, instanceId, generation }, label }`. RPC `connect` accepts `{ threadId, target, profileId }`; the CLI requires `--profile` and uses `--host`, `--desktop` and `--generation` from that exact snapshot. Connect and release require an original client caller, including through the CLI route. A missing caller in direct legacy CLI contexts is unknown and is refused for manual connection changes.

New bindings have `version: 3`, a server-created `routeBindingId`, the actual DeepSeek provider, exact private profile/storage/session generation, frozen target, dedicated tab, automation session and conversation URL. This is a route identity, not a website account or quota assertion. An explicit same-route reconnect can renew the automation session while retaining the route and conversation. A target change requires explicit release and selection again.

Status includes `recovery: null` or `{ target, reason }`. `legacy_manual_reconnect` exposes only the older shared connection's original target; disconnect explicitly and select a private profile after manual sign-in. Shared v1/v2 bindings are not automatically migrated. `unsupported_binding` has no target and preserves the unsupported bytes without dispatching or deleting them. Reads never migrate a binding. Legacy or mismatched exchange/action receipts are retained without returning their bodies or replaying effects. Current receipts are checked against the provider, route and workspace before return; provider changes during workspace approval are refused.

Release closes automation and removes a supported route only on explicit client action. Local session logout uses Models and accounts → WEB or bb web logout: it closes that exact profile's auth windows and conversation views, clears local cookies/storage and rotates storage generation. Password entry, MFA and CAPTCHA remain manual; password autofill is disabled. Authentication and quota are unverified. Missing private views never restore through the shared browser; reconnect explicitly.

Private profile lifecycle uses the common `sdk.experimental_webConnections` service and `bb web catalog/list/create/login/finish/cancel/status/logout` commands (providers guide). Manual login expires after15minutes. Finish reports `unverified`; a connected page is not authentication proof. Unknown logout cleanup remains `cleanup-required` and blocks routing until an explicit retry. Logging in again or logging out invalidates prior profile generations and their receipts. Claude/Kimi/Qwen WEB model adapters are explicitly unavailable; manual sign-in alone never enables a model route.
