# Stateful execution core (0.7.61)

- One caller-scoped logical request owns its execution journal. States distinguish
  preparation, possible dispatch, confirmed submission, extraction, validation
  and offering to the HTTP/SSE transport. OFFERED is not a client acknowledgement.
- The effective recovery policy is copied for each active request. Dashboard
  policy revisions no longer cancel an unrelated active RPC.
- For standard non-private API requests, send an optional Idempotency-Key header
  (1-128 printable ASCII characters without spaces). Reuse it for retries of the
  same request body (stream may differ). Reusing it for different input is a 409.
  Validated cached responses preserve completion and tool-call IDs even when the
  browser is offline. Clients must deduplicate their own external side effects.
  Identical concurrent requests wait for one outcome, up to 20 seconds; if still
  active, the API returns 409 with Retry-After. This is not live SSE fanout.
  Without a key, a completed and offered response does not prevent an intentional
  identical new request; a result not yet offered is recoverable. Explicit
  new_chat and Playground retain fresh-request semantics. Private sessions do
  not write the execution journal, context checkpoints or evidence archive.
- Uncertain dispatch is never automatically replayed. Extension 0.7.61 adds one
  bounded read-only recovery within the same structured request, plus a short
  session-storage journal for worker suspension and server reconnect. Browser
  shutdown, document replacement, expired or missing evidence can still prevent
  recovery. A terminal missing-evidence result is not retried blindly.
- Full context is compiled whenever transcript hashes or browser checkpoints
  cannot establish continuity. Persistent checkpoints are caller, destination
  and conversation scoped. Current tool schemas remain authoritative even when
  catalog definitions change. Checkpoint diagnostics contain no page content.
- Tool results actually supplied by the caller are archived verbatim, deduplicated
  by scope, call ID and content hash. The archive is bounded to 8M characters and
  2,000 entries per conversation, 32M characters instance-wide, and 2M characters
  per result. Omitted entries are counted. The model may request an exact slice
  of an observed historical result using a context_request evidence reference;
  this operation does not execute external tools.
- API evidence endpoints (same authorized API credential):
  GET /v1/executions/{completion_id}/evidence
  GET /v1/executions/{completion_id}/evidence/{entry_id}?offset=0&limit=20000
- Optional webbridge.mission_id and webbridge.agent_id isolate explicitly
  identified subagents; webbridge.parent_execution_id links to an existing
  execution under the same caller and mission. No inferred relationships or
  automatic transfer of another agent's private context.
- Raw/result bodies and archived evidence: 24-hour availability; maintenance
  prunes hourly and at startup. Unresolved-send tombstones and spent explicit
  keys retain metadata so expiration does not authorize an unsafe replay.
  Existing independent request-audit retention is unchanged. The SQLite database
  must be protected as sensitive data; this is not field-level encryption.
- Execution Center is admin-only and exposes metadata, not raw prompt or evidence
  text. Tool-call quality measures accepted protocol proposals, not actual
  execution or coding correctness. Existing adaptive routing and priorities
  remain in place.
- Single server process ownership is assumed, as with the existing scheduler.
  No distributed execution lock or exactly-once external side-effect guarantee.
