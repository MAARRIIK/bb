# Private profile auth lifecycle

The server owns one durable auth operation per host/provider/profile and client action. The existing worker/keeper, inventory, proof and binding stores remain the execution path. Public sign-in start stays disabled; this document does not enable account setup or claim live-provider acceptance.

Auth preparation uses the original keeper context deadline for both worker initialization and context lookup. The server/owner IPC transport deadline is an outer bound, not a fresh provider budget. A stalled or failed provider import retires its exact owned group while the owner channel can still receive native retirement evidence. Failure does not create a replacement worker or a writable old handle.

Native retirement and logical account capture are separate. A verified retirement proof may leave the operation in awaiting_capture until the user explicitly captures identity. A healthy unexpired capture claim cannot be released by recovery. A terminal Boolean or inventory discovery alone never proves native quiescence.

Restart or capture-lease expiry invalidates the old capture claim. Recovery may settle only the current quarantined operation with its already verified retirement proof, quiescent timestamp and no active capture claim. It preserves the exact retirement proof and resource CAS: cancelled/revoked remains cancelled, deadline expiry becomes expired, and an interrupted capture becomes failed. Resource acknowledgement retries remain separate and may finish after a successor exists.

Recovery also selects a proven quarantined operation whose resource acknowledgement already completed. Otherwise an acknowledged awaiting_capture operation could remain logically locked forever after a crash. Healthy proven awaiting_capture remains capturable after the native writer deadline; that deadline does not expire user capture readiness. A late identity reply cannot publish an account binding after its owner or claim has been fenced. Only an explicit new client action may create the next generation; retrying the original action returns the original terminal operation.

Daemon restart does not transfer a stale native login to a new owner. The current authenticated recovery channel may retire the exact original lease and acknowledge its proof. Unknown retirement retains exclusion. Foreign attempt/session/enrollment/lease evidence, PID reuse and surviving descendant writers do not authorize a new login.

M2b.01 verification uses migrated SQLite, the production server/daemon/runtime paths, produced worker/keeper/anchor bundles and synthetic provider artifacts in temporary homes. It includes actual child process exits and orphan descendants. Live sign-in, credentials, three real accounts, Windows parity and installed IDE acceptance remain later gates. The existing host wire is protocol293; no new RPC fields or wire meaning are introduced here.
