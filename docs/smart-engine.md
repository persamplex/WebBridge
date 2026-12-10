# Smart Engine (0.7.26)

Smart Engine is opt-in. Physical model IDs and the existing Studio workflows,
API keys, private sessions, SSE, structured outputs, maintenance and Idle Page
remain available. Advanced flags are off by default.

## Routing

In Smart Model Routing, create a group with an ID, explicitly compatible
validated destinations, strategy, weight, priority (lower is preferred), and
capacity. Save the settings, then enable routing. Optional policies use measured
success rate, median latency and sample count. Missing measurements are unknown,
not zero latency. The virtual API model is `virtual/<group-id>`.

Example request:
```json
{"model":"virtual/my-pool","messages":[{"role":"user","content":"Hello"}],"webbridge":{"conversation_id":"app-conversation-123"}}
```

A restricted key must include both the virtual ID and each physical destination
it may access. Use a new conversation ID for a new conversation. Explicit
account override is unavailable for virtual requests; an explicitly registered
account destination must be isolated on its own client/origin. Affinity is
persisted in SQL, keyed by a hash of the caller credential, virtual ID,
conversation ID and private mode. A destination identity change, lost access or
unavailability fails closed rather than silently moving a conversation.

Round robin, weighted, least busy, lowest measured latency and adaptive
strategies are supported. Circuit breaker tracks consecutive execution failures
and allows one half-open probe after cooldown. Runtime counters are process-local.
Initial-route failover allows a lower-priority tier only before any browser RPC
has been issued. Existing affinity never changes automatically, even if the
extension reports not_clicked. No submitted or uncertain request is replayed.

## Browser controls

Smart Queue extends the existing conversation/site scheduler with bounded
waiters, timeout, FIFO for equal priorities and aging. Recovery coordination
reserves a site's execution slots exclusively when recovery/fallback is enabled
for a profile. Adaptive Idle ranks the existing eligible Idle Page targets by
recent measured demand, with an explicit target cap; it never creates private
or account spares. Resource Manager prevents new managed tabs above the reported
browser-wide tab count limit. Existing tabs are not forcibly closed; TTL and
existing idle ownership checks remain responsible for safe cleanup.

Health and session monitoring use existing profile tabs, no chat messages and no
automatic login. A visible password control with a missing composer is a
possible login requirement, not proof of expiration. Self-healing proposes
unique read-only validated selectors; it never writes model configurations.
Review the suggestion and recapture in Studio.

## Observability

Smart Engine and Charts use the last 5,000 persisted execution events. API
execution latency/success excludes transport finalization and requests rejected
before execution; browser RPC metrics separately measure attempts, including
repairs. TTFT measures first actual SSE content/tool-call emission at the server,
not network delivery. Idle savings is the observed median difference between
cold and warm allocation samples, not a causal estimate. Missing samples appear
as null/—. Model health score is observed recent execution success percentage
when connected; disconnected models score zero. Runtime circuit state, active
and queued counters reset on restart. Routing decisions and incident categories
are linked to the Debug Center trace IDs. Browser resources report tab count,
not CPU or memory, which the extension does not measure.

## Configuration and deployment

Admin-only GET/PUT `/api/smart-engine` uses optimistic revision checking.
GET `/api/smart-engine/metrics` exposes measured data. Alembic revision 0005
adds configuration and affinity tables; no existing model/key data is replaced.
A 100,000-affinity safety limit fails closed instead of silently evicting
sessions. One backend worker is required for in-memory scheduling and circuit
state (existing Docker deployment runs one worker).

Run `pytest backend/tests`, Dashboard `npm ci && npm run build`, and the
isolated browser fixture before enabling flags. Never run browser smoke tests
against personal browser profiles or production API keys.
