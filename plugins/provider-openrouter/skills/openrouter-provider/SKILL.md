---
name: openrouter-provider
description: Configure the standalone OpenRouter API provider and inspect its native model catalog.
---

# OpenRouter provider

OpenRouter is provider `openrouter`, separate from `pi`. It reuses BB's shared
Pi runtime internally. Install that runtime on the execution machine through
Settings → Providers or `bb machine provider-cli install <machine> openrouter`.
Do not install software merely to inspect the connection.

Settings → Plugins → OpenRouter saves one API key and one machine binding.
BB uses its existing plugin secret storage: a protected server file with mode
0600, not encrypted storage. The UI reads only whether the key exists. It is
forwarded only to the OpenRouter bridge on the selected machine, then delivered
to the native runtime through the authenticated local bridge channel. Native
tools do not inherit `OPENROUTER_API_KEY`. The standalone provider requires its saved key for the selected machine and
uses its own runtime profile under its plugin data directory. Native Pi auth
and ambient shell keys cannot provide access to this standalone connection.

`bb openrouter status` returns the configured flag and machine ID, never a key.
`bb openrouter connect --machine <host-id> --api-key-stdin` reads a key from
stdin through BB's standard CLI input. Never pass a real key as `--api-key`,
in shell history, chat, logs or a committed file. Use the UI for interactive
entry. `bb openrouter disconnect` deletes the saved key and binding.

SDK reads: call this plugin's `openrouter.status` RPC with `{}`. SDK writes:
`sdk.plugins.updateSettings({pluginId, values: {openrouterApiKey, openrouterHostId}})`.
Unset both fields with `null`. Secret setting reads return a set flag. The
status and save paths send no remote API request. Changed settings apply to new
sessions; running sessions keep their own credentials until restarted.

Refresh with `bb provider models openrouter --machine <host-id> --json` or
`sdk.providers.models({providerId: "openrouter", hostId, preferCached: false})`.
Only native OpenRouter catalog entries are shown, with original model IDs and
reported capabilities. There is no implicit fallback to another Pi provider.
Catalog presence is configuration discovery, not proof of API access or quota.
A real prompt is separate and can consume paid API usage.

OpenRouter uses `https://openrouter.ai/api/v1` with Bearer authentication.
Its read-only `GET /models` metadata describes IDs, pricing, context length,
modalities and supported parameters. BB reuses the native runtime's model
catalog; it does not claim that every API model is available in that runtime,
or that any model is free. See the [official authentication guide](https://openrouter.ai/docs/api_reference/authentication)
and [model metadata](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties).
