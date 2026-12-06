# Execution-scoped CLI authority before production exposure

Status: research candidate only. No source changes, live DB, real credentials, provider calls, runtime installation or new agents were used. This does not close the execution-scoped CLI exposure gate.

## Decision and achievable guarantees

Keep two claims separate:

- Cooperative operational control: a scoped CLI client/proxy sends operations through the same managed application service, with exact admitted-input validation and normal budget accounting. This improves correct behavior but is bypassable while the agent shares the daemon's UID, credentials and unrestricted host network.
- Strict principal boundary: an execution cannot obtain privileged daemon/operator credentials, reach an ambient privileged proxy or unauthenticated control endpoint, or reuse an earlier input's authority. This needs an enforced host isolation capability as well as scoped server authorization. A proxy URL, environment variable, token or header by itself does not provide it.

Recommended minimal next architecture: an additive strict isolation capability, a per-input scoped gateway/lease, and a dedicated execution-authorized server surface that calls the existing agent-team-operations service. Reject strict launches on unsupported hosts. Leave ordinary dialogs and the current global owner-auth behavior unchanged. Do not silently downgrade an accepted strict request to cooperative mode.

## Verified source facts

- apps/host-daemon/src/auth-state.ts:14–50 reads host authority from the configured data directory and writes hostId/hostKey to auth.json with mode0600. apps/host-daemon/src/start-host-daemon.ts:96–118 loads it into the trusted daemon. Mode0600 separates OS users, not arbitrary processes sharing the owning UID. No real auth file was read during this research.
- apps/host-daemon/src/start-host-daemon.ts:136–164 creates the global shell-facing machine proxy and supplies its URL to runtime shell environment construction. apps/host-daemon/src/runtime-shell-env.ts:386–414 exports BB_SERVER_URL, BB_CLI and BB_HOST_DAEMON_PORT.
- packages/agent-runtime/src/thread-shell-environment.ts:18–31 derives BB_THREAD_ID/PROJECT_ID/ENVIRONMENT_ID as process environment context. apps/cli/src/context-env.ts:48–57 reads those values; apps/cli/src/client.ts:24–27 turns the thread context into CLI/caller headers. These are useful routing hints, not authenticated identity.
- apps/host-daemon/src/machine-auth-proxy.ts forwards public requests with the current x-bb-host-key and configured outer headers. It now rejects the native callback path before forwarding, including tested aliases/upgrades. This protects that channel only.
- packages/config/src/server.ts:182–187 defaults BB_OWNER_AUTH to false. apps/server/src/services/server-owner-auth.ts:179 returns next() when disabled. When enabled, lines210–242 grant a verified machine access to public APIs except a narrow plugin-administration deny set. An agent reaching the ordinary public listener can therefore bypass a scoped gateway if the listener is unauthenticated, or if it acquires a daemon key.
- apps/server/src/routes/threads/base.ts:398–422 calls ordinary create/fork services from public request payloads. apps/server/src/routes/threads/actions.ts:237–283 exposes send/retry/queue paths. These do not derive a managed execution principal from CLI/sender hints. A different origin, missing sender, direct SDK call or raw HTTP does not turn them into managed delegation.
- apps/server/src/request-context.ts:99–115 classifies CLI/caller headers; it does not authenticate the claimed caller thread. apps/server/src/routes/plugins.ts:517–549 accepts CLI context thread/project values from a request body. Neither is a safe authorization fallback.
- apps/host-daemon/src/local-api.ts:247–288 permits originless local callers and its /status response includes the upstream serverUrl. Hiding or changing BB_SERVER_URL is not isolation.
- plugins/mcp/src/cli-runner.ts:10–20,58–69 strips thread context and runs CLI against the server's own loopback URL. MCP run, generic plugin RPC/CLI/HTTP, terminal creation and environment/host operations are potential privilege-conversion surfaces; a strict execution gateway must not expose them just because they are reachable through a bb command.
- apps/server/src/services/teams/agent-team-caller.ts currently binds ephemeral tokens only to execution/task/team request/thread/generations. It does not yet bind inputId, actual client request, turn or provider source.

## Minimal additive capability contract

Add a versioned strict-execution capability to the trusted host runtime, not a user-editable settings boolean. Example contract name: strict-bb-principal-v1. The daemon must report unavailable until a concrete launcher can enforce all required primitives, and it must return an opaque live isolation handle for each launched input.

Required primitives:

- Privileged daemon/operator keys, owner cookies/config, plugin credentials and broker memory are outside the execution's readable filesystem/process namespace.
- The execution cannot connect to the host's global machine proxy, ordinary unauthenticated BB listener, host-local administrative API or sibling execution gateway. The scoped gateway is its only BB control-plane path. An execution's arbitrary HTTP client must face the same restriction as the bb executable.
- Scoped client authority is immutable for one admitted managed input and its actual request/turn/source. Input A's background process cannot obtain input B's lease by retaining a URL, invoking a wrapper or asking for a refresh.
- Revocation is immediate at server policy level on terminal/Stop/generation/session change. Host teardown removes or fences the entire old input process tree, including detached descendants, before a new input can receive a new lease.
- Launch/renew/recover fail closed when any primitive, trusted isolation handle or exact current DB receipt is missing. No full-host, ordinary-proxy, anonymous-client, plugin or owner fallback.

The capability response should report the concrete isolation scheme/version and checked availability. The server owns which scheme fulfills product policy; the daemon owns the launcher, networking and credential/process isolation primitives. A trusted daemon is a trust anchor, not an adversarial host that this protocol cryptographically attests. Add explicit required isolation fields to the launch/session contract and bump the daemon protocol; do not hide changed authority semantics in opaque provider options.

Do not silently reinterpret the existing permissionMode=full as a safe isolated host principal. Either the selected environment explicitly provides full access inside a declared isolated execution boundary, or the strict request is unsupported. Unsupported existing hosts/permission combinations should fail admission with a concrete missing-capability reason; ordinary execution continues on its existing path.

## Per-input lease and gateway

Extend the existing ephemeral caller mechanism with at least executionId, taskId, teamRequestId, inputId, queuedMessageId, actualRequestId, turnId, source(providerId/providerSessionId), task/request generations, hostId, daemon session, isolation handle/boot generation and allowed operation set. Store only a token hash server-side. Absence, expiry, revoked state, restart loss or DB validation failure returns unauthorized; never resolve a missing token to client or owner.

Issue/renew only through the trusted direct daemon channel after the input/accepted receipt is persisted. Reuse requireCurrentAgentTeamToolCallerInTransaction and compare the exact expected input/request/source, rather than choosing whichever input is currently active on the execution. A private launch stamp can associate the pending input/request with the later acknowledged turn; no authority exists while its turn binding is still absent.

Before acknowledgement, the scoped gateway may exist but must refuse managed mutations. An input-scoped lease becomes usable only after the trusted runtime proves its acknowledged source and the server validates the current DB state. Renewal belongs to that same trusted runtime stamp/isolation handle, not to an arbitrary CLI request carrying an execution ID.

A stable execution-wide proxy whose mutable server-side context switches to the newest input is unsafe: an old background CLI process would silently inherit the next input's authority. Use a distinct immutable input lease/client capability and a real isolated delivery/termination mechanism. The existing Codex construction signature observes env changes, but rebuilding its app-server process alone is not evidence that detached descendants cannot read the next process environment or reconnect to its gateway. Require a proven adapter/launcher contract for this transition.

The server capability should be sufficient to authenticate directly at the dedicated execution surface. The scoped proxy must not attach a global x-bb-host-key/daemon Bearer to arbitrary public API paths. If a separate daemon relay authentication layer is needed, it must never upgrade the execution principal to machine/owner policy. Missing or invalid execution authority is terminal, even when valid owner/machine cookies or headers are also supplied.

## Narrow CLI surface

Start with a small explicit surface, not transparent access to all existing public mutations:

- bb team delegate/yield/verify/results (when deliberately exposed) call the same internal managed operation service with server-derived caller claims. Logical inputs remain strict; provider/model/account/parent/source/generation values cannot be overridden through flags or headers.
- Ordinary bb thread spawn/fork/send/retry/queue, terminals, machine/environment mutation, settings, plugin RPC/CLI/HTTP and arbitrary MCP run are refused to an execution principal unless a specific scoped application operation is implemented. Do not translate a failed managed operation to an ordinary thread create.
- Allow only reviewed read operations, with target/resource scope enforced on the server. A generic GET allowlist or CLI catalog readOnlyHint is not proof: reads may expose another project's files, terminal secrets, or plugin side effects.
- The gateway canonicalizes methods/targets and uses an explicit allowlist. It strips incoming owner/daemon/plugin/gate authority and caller hints. The server repeats principal/operation/resource checks; proxy path filtering is defense in depth, not the sole enforcement.
- Native callback and machine enrollment remain outside this execution surface. Ordinary CLI enrollment uses its existing explicit enrollment credential path; do not alter it globally.

## Platform follow-up

Linux is a plausible first concrete implementation: run the untrusted input under a separate credential/process/filesystem/network boundary, with the trusted daemon outside it. A correctly configured unprivileged container/user namespace or dedicated OS principal can be a launcher building block; a cgroup/namespace teardown and protected broker/network path must be tested. No host credential/config mounts, host process namespace, privileged capabilities, host loopback route or ambient daemon socket should be exposed. A container label alone is not sufficient.

For macOS, a separate OS principal with a narrowly privileged broker, or an explicitly configured VM boundary with the trusted BB authority outside the guest, is a realistic follow-up. Do not claim existing provider sandbox flags, chmod0600, a randomized loopback port or a shared-UID wrapper enforce the required BB-specific key/network/process boundary. A sandbox implementation may advertise support only after its actual profile and input-transition behavior pass the same probes. No VM/container/user creation or installation is proposed in this change.

Provider API credentials require separate care: isolating BB control-plane keys does not by itself prevent an agent from launching an independent provider CLI/API client if it can obtain that provider's credentials. Define the strict claim as BB control-plane authority unless a further provider-execution/credential capability is implemented and proved. Native spawning disabled in the existing adapter is only one part of that larger question.

## Contract proofs before gate closure

Protocol/application proofs can use an isolated fake-host runtime, actual server routes and real migrated SQLite without login or inference. They prove admission, identity and lifecycle wiring; they do not prove an OS sandbox.

- Default/old/missing/partial/claimed-but-unavailable isolation capability rejects a strict launch. No ordinary fallback, even under full permissions or enabled owner/machine sessions. Fake capability is confined to the fake runtime fixture and is not a production bypass flag.
- Issue only after the exact acknowledged input/source; reject queued/unacknowledged/terminal/Stop/stale generation, wrong host/session/isolation handle, absent capability, and mixed active inputs.
- Replayed A lease fails after B is admitted, including a retained background client, altered BB_THREAD_ID/sender/header values, refresh attempts, server/daemon restart and input recovery. B authority cannot be returned by an execution-only lookup. Compare original input and actual request after every await and inside the mutation transaction.
- Scoped delegates use the existing reservation/creation path, including concurrent replay and rollback; ordinary create/fork/queue/send/retry/plugin/MCP/terminal routes cannot produce an unmanaged execution through that principal.
- Invalid execution authority plus valid operator/machine credentials still fails on the execution surface. Verify direct URLs, raw HTTP, encoded aliases, method overrides, upgrades and redirect targets cannot switch principals.
- Public read operations remain resource-scoped. Results/cancellations remain current-input membership scoped and do not expose the whole accepted configuration or credentials.
- Ordinary dialogs, operator UI/CLI, ownerAuth=false legacy behavior and explicit machine enrollment remain unchanged outside strict execution. The strict launch gate refuses environments where their ambient authority remains reachable from the agent.

Real platform proofs must later run controlled canary fixtures, never real user credentials: execute two isolated inputs and test attempts to read broker key/cookie/config canaries, inspect another input's process environment/FDs, reach the original/global proxy/listener/local API, modify authority headers, retain detached processes and renew or acquire the next input's lease. Verify whole-input teardown and cross-input denial with real network/process/filesystem operations. Only these platform checks can justify advertising strict-bb-principal-v1 for that launcher.

Until both protocol/application and real platform proofs pass, the current verified native-tool slice can be reported accurately, but the execution-scoped CLI principal gate stays OPEN before production exposure.

Source anchors: [host key persistence](../../apps/host-daemon/src/auth-state.ts#L32), [global proxy launch](../../apps/host-daemon/src/start-host-daemon.ts#L136), [shell control URL](../../apps/host-daemon/src/runtime-shell-env.ts#L400), [owner-auth fallback](../../apps/server/src/services/server-owner-auth.ts#L178), [public thread create](../../apps/server/src/routes/threads/base.ts#L398), [CLI caller hints](../../apps/cli/src/client.ts#L24), [local status disclosure](../../apps/host-daemon/src/local-api.ts#L280), [current ephemeral caller claims](../../apps/server/src/services/teams/agent-team-caller.ts#L14).

