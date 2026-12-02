---
name: concurrency-limit
description: "Inspect or change global and per-host limits on concurrently running BB threads."
---

# Concurrency limits

Use `bb concurrency-limit status --json` to inspect current limits.

```sh
bb concurrency-limit global [unlimited|<limit>] [--json]
bb concurrency-limit host <host-id> [auto|<limit>] [--json]
```

The overall limit is unlimited by default. Automatic host limits use the
plugin setting `defaultHostLimit`; 0 uses one thread per available processor.
The portable IDE profile sets this default to 64 for every host and provider.
`auto` removes a host override and returns to this configured default.
Use `bb plugin config concurrency-limit set defaultHostLimit 64` to change it.
These are BB thread limits, not provider-native subagent limits. A limit of `0` pauses new work. Resolve the host with
`bb machine list` before changing a host limit. Omit the value to inspect it;
change limits only for the requested scope and verify the resulting status.
