# ChatGPT

In Settings → Plugins → ChatGPT, choose the execution machine, get a sign-in link and open it in a browser on that machine. Approve the requested ChatGPT plan permissions. Click Check models to verify access without sending a message. Choose ChatGPT in the chat model menu.

This provider uses [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) and the [streaming Responses API](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). Availability depends on OpenAI and the selected workspace. There is no Codex CLI, browser automation, API key or device code in this flow.

The plugin supports text conversations, cancellation and restoring history. The model can list directories, read and replace UTF-8 files relative to the project root and run shell commands. Tool results are sent to OpenAI. In accept-edits mode, file edits run in the workspace and shell commands require one-time approval. Unattended workspace turns cannot escalate. In full mode commands run without confirmation. Commands run on the machine with the user's permissions, outside a sandbox. Windows supports file tools only. Shell output is limited to 80 KB and 30 seconds. Attachments are unsupported.

To continue a bound Codex conversation, select ChatGPT and review the recent messages or enter a summary. Confirm the transition to create a fresh session in the same thread. The Codex profile remains available. For an immediate switch, the thread must be idle and the queue empty. While Codex is running, choose ChatGPT and a model in the picker, then send a text message. You can cancel the selection before sending. The current turn keeps its Codex profile. Once it finishes or fails, the queue transfers recent messages to ChatGPT and submits the follow-up with command approval enabled. A manual stop still pauses the queue. The SDK supports the same operation through `threads.queuedMessages.create` with `providerId: "chatgpt"`, `providerSwitchPolicy: "recent-messages"`, a model and explicit permissions. In the CLI use `bb thread queue create <thread-id> "Continue" --provider chatgpt --model <model> --permission-mode accept-edits --provider-switch-policy recent-messages`.

Completed turns are stored under the plugin host data directory. Each turn sends the conversation history to OpenAI with `store: false`.

One ChatGPT registration is retained per OS user in `~/.config/ai-ide/provider-chatgpt/account.json`. This file contains private credentials and must never be copied into an IDE distribution. Signing out attempts to revoke the refresh token and clears local tokens. The registration stays pinned for reauthorization. Existing Codex profiles are independent.

The Models and accounts screen displays the verified email for the connected profile. Check state and email with `bb chatgpt status --machine <host-id>`. Only the settings UI can start or disconnect a session.
