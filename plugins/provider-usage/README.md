# Provider usage

Shows usage from enabled usage-source plugins in the sidebar. When a location has
more than one provider, the card opens on an **All** tab that stacks every provider
tab's accounts, each marked with its provider icon. Provider tabs use provider icons,
with pooled accounts stacked under each provider. Each account shows its plan and,
per usage window, a consumption bar, the percentage remaining, and the time until reset.
Open a window row for its consumed amount, exact reset time in the device's time
zone, and whether the window is shared by all models in this account or applies
to a reported model family. Settings shows these details directly. Window labels
come from the source; hourly, monthly and other custom windows appear only when
reported. A percentage is not an estimate of requests remaining.

Both displays identify the source plugin and its last successful measurement
time. Measurements older than five minutes or retained after a failed resource
refresh are marked stale. A missing or invalid measurement timestamp is shown as
unknown; the cache's load time never substitutes for it. Remaining percentages
stop at zero on overage, while consumption above 100% remains visible in details.
The card lists account metadata cheaply, then fetches the accounts on the selected
tab. Unopened tabs have no quota badge until measured, and a badge shows only while
that provider's accounts are off screen. Shared sources such as Account Pooler are selected by default; an explicit
machine selection shows that machine’s local usage instead.

An unconfigured shared source remains selectable and shows setup guidance.
Failed refreshes retain the last available measurements with a retry notice.
Account authentication failures and plans without reported limits have separate
states; unavailable usage is never represented as zero consumption.

Settings → Installed plugins → Provider usage contains the usage page, using its
full-size provider groups with email-labeled accounts and fetching only resources in the selected pool or machine. Both surfaces share the plugin’s aggregation and cache. Neither display is required for source
plugins to publish their usage.

Use `bb plugin rpc list --method provider-usage.v1.listResources --json` to find sources
and `bb plugin rpc inspect <plugin-id> provider-usage.v1.listResources --json`
to inspect their published contracts. RPC calls accept JSON through
`--input-file`. See the Plugin Guide for the contract API.

The display's aggregate is also available through its existing RPC. For example,
write a JSON input file containing
`{"force":false,"machineIds":null,"providerIds":["codex"],"maxAgeMs":60000}`,
then run `bb plugin rpc call bb--provider-usage getUsage --input-file <path> --json`.
Use `bb plugin rpc inspect bb--provider-usage getUsage --json` for its current
schema. SDK consumers call `sdk.plugins.callRpc` with the same plugin ID, method
and input. Each account includes `source` and nullable `observedAt`; window IDs
and nullable model-family scope are retained. This aggregate follows the same
selected-resource collection, deduplication and failure cache as the UI.

`bb settings usage --json` and `bb.sdk.system.usageLimits()` remain the
host-local provider-maintenance view; they do not aggregate shared pool accounts.

Codex, Claude Code, and ACP provider plugins explicitly implement the usage contract
for their own providers. Account Pooler implements it for shared accounts. The
contract is owned here and copied into each source; no additional adapter plugin,
provider-kit helper, or core runtime convention is required. Other providers must
explicitly implement the contract to appear in these displays.

OpenCode's host-local source reports OpenCode Go subscription limits when a Go
Console account or API key is configured on the selected machine. Its five-hour, weekly, and monthly
windows come from Go's usage API. Other providers used through OpenCode and Zen
pay-as-you-go spending are not included.

Known provider-issued account identities are deduplicated within the selected
location. Unknown identities are never merged by email. Structured plan and quota
window metadata give both displays consistent labels.

Provider Usage is enabled by default for newly registered installations. Existing
explicit enable/disable choices are preserved. Right-click the footer shortcut and
choose **Hide** to move it into **More**. Settings → Appearance → Sidebar footer
controls order and visibility for every footer action. The usage settings page
remains available. These preferences belong to BB, not the plugin.


## Exact-account quota foundation (M6.01–M6.03)

Settings → Providers → Source account usage mounts the same Provider usage settings
component as Installed plugins → Provider usage. Both read one plugin-owned cache;
there is no second collector or summed quota counter. Known provider-issued owners
are deduplicated across the broad inventory, while unknown identities remain
separate. An explicit machine selection can inspect that machine's local source.
A local account label or isolated auth profile never proves ownership of ambient
machine limits: registry profile usage remains explicitly unsupported.

Owner-only `sdk.experimental_quota.inventory/read/ledger` and `bb quota sources`,
`bb quota read --target '<exact target JSON>' [--refresh]`, `bb quota ledger <accountRef>`
use the same source. Inventory is cheap and returns cached observations. A target
pins machine, plugin, resource, provider and nullable accountKey; refresh requires
known identity and producer capability. Identity is checked before collection and
again after await. A changed target returns conflict, never another account.

Each window retains its own kind, duration, amount timestamp, reset instant,
precision and measurement source. `experimental_evaluateQuotaWindow(window, now,
available)` from the Plugin SDK root returns remaining/freshness/authority. A newer
header does not freshen an older amount. Future observations are clock-skew; passed
reset instants require rereading and never manufacture 100% quota. Approximate,
unknown, stale, unavailable and unsupported values cannot authorize reset.

Migration206 adds durable exhaustion epochs, reset operations and audit events.
Manual and auto callers share one immediate SQLite claim per trusted account owner
and exhaustion epoch; the claim fixes one operation, credit and idempotency key
before any consume. Only fresh authoritative positive recovery opens a later epoch.
Unknown outcomes survive restart and fence new credits. Explicit reconciliation
uses the same key and the existing version-gated Codex adapter, with exact binding,
transport lease and authoritative readback. Its 60-second reconciliation ceiling
never releases the uncertainty fence. No raw adapter errors are persisted.

This is the bounded source/controlled-adapter foundation. No public consume route,
real account reset, scheduler auto opt-in, live vendor claim or installed-IDE update
was introduced by the foundation alone. The native controls below complete the
manual and account opt-in integration; installed/live acceptance remains in M8.

## Native reset controls and account opt-in

Settings → Providers → Source account usage → Сброс лимитов Codex and
`experimental_quota.resetTargets/resetState/resetManual/resetReconcile/resetPolicy`
share the owner-only `/quota/reset/*` service. Select a bound conversation/account.
Only an already open, current bound Codex App Server 0.174.0 session can authorize
this path. Host protocol296 is required; old295 hosts cannot perform it. No ambient
profile fallback, automatic native login or paid-credit purchase. Unknown count is
`—`; only one fresh authoritative exhausted window is needed, while other unknown
windows cannot prove positive recovery. Read/refresh never consumes a credit.

`bb quota reset targets`; `status --thread <id> --account <binding-ref>`;
`consume --thread <id> --account <binding-ref> --request <uuid> --confirm`;
`reconcile <original-key> --thread <id> --account <binding-ref>`;
`auto on|off --thread <id> --account <binding-ref> --revision <n>`. Reuse the exact
request UUID after timeout. UI retains it in sessionStorage; changing account
never reuses another account's intent. Confirmation permits at most one eligible
credit for that logical operation; quota is always reread, never set optimistically.

Auto is OFF until the user explicitly enables the selected account. Policy revisions
and frozen binding are checked inside the same immediate SQLite admission claim.
Disable, Stop, logout/rebind or provider disable block new claims; begun uncertain
operations retain their key and reconcile even after auto is disabled. A changed
binding never silently inherits opt-in. Pending reconciliation stops retrying after
the adapter's60-second ceiling but never releases the uncertainty fence.

Tests use synthetic grants/native responders only. Agents must never redeem real
grants or enable auto-reset in the user's installation, including QA/M8.


M6 panels share the exact selected native thread/account and reset state between Models and accounts and Usage and limits. Refresh only reads; manual consume requires a fresh native window, eligible unexpired credit and explicit confirmation. Cached values remain visible with stale/reset-due reasons and never replenish from a timer. Auto opt-in stays OFF by default and is specific to the selected binding; a disconnected saved policy can still be disabled. Unknown outcomes keep the original intent and reconciliation key across navigation/restart.

The core SQLite admission now commits the operation, native dispatch target and manual client UUID atomically. A crash before native dispatch remains discoverable on restart. Cancellation, Stop, logout/rebinding and server shutdown during the authoritative read prevent admission; an already admitted unknown outcome keeps its fence. All automated fault tests use synthetic credits only.
