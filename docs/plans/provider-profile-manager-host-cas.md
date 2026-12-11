# Manager, host and retirement CAS conformance

The private profile-auth path keeps original run ownership separate from current authenticated cleanup authority. Session ID alone is insufficient: enrollment and daemon incarnation are part of the authority tuple. A repeated session callback with the same tuple retains its manager; an enrollment change at the same session ID fences the old session object.

The daemon captures an auth session fence before dispatch and suppresses a late response after rollover. Context preparation and native operations use the manager and opaque handle captured for that immutable attempt. Status/cancel do not recreate a lost worker. A new generation cannot reuse the old admission or bypass an unknown native-retirement fence.

Remote retirement acknowledgement may clear a blocked old manager only when the attempt/lease pins, proof reference and evidence digest match verified native retirement. Current cleanup authority must match the enrolled session. The actual keeper resource ACK remains separate from the server's business CAS; unavailable ACKs do not fabricate completion. The server independently checks its persisted CAS and current enrollment before recording resource completion. A predecessor ACK must not mutate a live successor.

Capture checks the enrolled host again after identity RPC completion. In-place enrollment, incarnation or lease drift rejects the response without publishing a binding or changing the frozen original attempt/proof. Host/session replacement, unavailable hosts and suspended-host recovery keep the existing no-fallback and no-wake rules. Generic transport reconnect is distinct from authorization to repeat an auth operation.

M2b.02 adds source conformance for these boundaries. Daemon cases run the production AuthManager, worker/keeper and CommandRouter against a synthetic provider in a temporary home. One fixture injects a lost shutdown completion after actual native retirement to exercise the existing uncertainty fence. Its matching CAS is a trusted synthetic server message derived from actual proof; it is not evidence of live remote account setup. Server/DAL cases use real migrated SQLite and controlled RPC responses, while local WebSocket resume tests exercise the common transport separately.

No public auth capability, runtime behavior, schema, protocol field or account setting changes are introduced by this conformance task. Public sign-in remains OFF. Live login, three user accounts, installed IDE and Windows parity remain later gates.
