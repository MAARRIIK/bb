# Run dispatch recovery

The existing `client/turn/requested` event remains the durable input intent.
`thread_turn_requests` remains the lifecycle's set of unanswered requests.
`thread_run_dispatches` retains dispatch receipts after lifecycle reconciliation
removes those requests, so interruption, pruning, and another daemon restart do
not erase the dispatch decision.
The generated schema migration conservatively backfills existing unanswered
requests as `uncertain`, preserving their stop state.

Before a `thread.start` or `turn.submit` RPC, the server atomically claims its
client request ID with an execution ID and `uncertain` state. A concurrent caller
or a restarted server cannot claim that request again. A successful RPC stores
`accepted` before lifecycle side effects. An RPC receipt confirms submission,
not completion of the provider's turn or its tools.

Failure before the hub reaches the socket send boundary records `not-started`.
The existing typed door refusals `stale_turn`, `competing_turn`, `rate_limited`,
and `auth_required` also establish that the submitted input did not start work.
Only `not-started` permits another dispatch of the same request ID, preserving
the existing stale steer redelivery. Settlement is fenced by execution ID;
an older attempt cannot settle its replacement.

Timeout, connection loss, cancellation after sending, malformed results, and
unclassified errors retain `uncertain`. No provider event, child completion,
or synthetic interruption converts that state into proof of non-execution.
Restart resume and the automatic failure/retry discovery surfaces exclude it.
The receipt survives two or more restarts. Stop retains its existing lifecycle
and does not clear uncertainty or authorize replay.

An explicit Retry or a new message can proceed through the existing SDK/CLI/UI
send path with a fresh client request ID. Retry of an uncertain request sends a
continuation asking the provider to check the previous outcome first. The old
receipt remains unchanged. Confirmed accepted input likewise uses a continuation;
confirmed door rejection can resend the original input.

The guarantee covers server-to-daemon run dispatch and automatic server recovery.
It does not provide exactly-once execution of provider-internal tool effects,
provider retries, or Account Pooler upstream HTTP attempts. Account Pooler's
existing routing, quota, affinity and upstream retry policy remain unchanged.
No daemon wire fields, meanings, or protocol version change: the added send
boundary callback is server-local and is never serialized.

This is an original implementation using the repository's existing request,
RPC, lifecycle and retry mechanisms. No Harnessy code or assets were copied.
