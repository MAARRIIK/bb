# ChatGPT

In Settings → Plugins → ChatGPT, choose the execution machine, get a sign-in link and open it in a browser on that machine. Approve the requested ChatGPT plan permissions. Click Check models to verify access without sending a message. Choose ChatGPT in the chat model menu.

This provider uses [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) and the [streaming Responses API](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). Availability depends on OpenAI and the selected workspace. There is no Codex CLI, browser automation, API key or device code in this flow.

The plugin supports text conversations, cancellation and restoring history. It does not execute tools or send attachments. Completed turns are stored under the plugin host data directory. Each turn sends the conversation history to OpenAI with `store: false`.

One ChatGPT registration is retained per OS user in `~/.config/ai-ide/provider-chatgpt/account.json`. This file contains private credentials and must never be copied into an IDE distribution. Signing out attempts to revoke the refresh token and clears local tokens. The registration stays pinned for reauthorization. Existing Codex profiles are independent.

Check state with `bb chatgpt status --machine <host-id>`. Only the settings UI can start or disconnect a session.
