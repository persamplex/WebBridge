# WebBridge 0.7.66 — stability handoff
Date: 2026-12-11 UTC

## Release scope and freeze
Only the previously prepared 0.7.66 response-recovery fix was released.
The original elements and session are retained for recovery; the extension
may use the saved mapping after reload, only with the verified conversation
URL and user-turn hash chain. It does not resubmit the original message.
No new architecture, new repair capability or change to routing was released.
Further feature development is paused. Prioritize operational stability,
resource use, preservation of configuration and real request outcomes.

## Verification
- Nine backend integration suites passed: execution core, auto repair,
  checkpoint, mapping, repair review, execution policy, rule lifecycle,
  manual rule scan, compact context retry.
- Worker syntax, durable recovery TTL and observation-only tests passed.
- Three actual Chromium fixture tests passed: mission turn recovery,
  message length rejection, composer repair.
- Dashboard TypeScript and Vite build passed. Authenticated production UI
  loaded at 1440px English and 390px Persian, no JS errors or horizontal overflow.
- Maintenance gate confirmed zero active requests, RPCs and Studio tasks
  before restart. No request intentionally interrupted.
- SQLite integrity_check passed before and after deployment; consistent
  backup retained. All model configurations byte-for-byte unchanged.
- Policy revision 14 -> 15: existing startup cleanup removed exactly two
  orphan overrides (one profile, one website). No remaining scope changed.
  Both removed identities verified unreachable from all saved destinations.
- Backend source/live hashes and dashboard index matched. Extension archive
  integrity and exact 0.7.66 manifest/agent/worker verified.
- Package SHA256: 93c218b9462f7757685ff098fe8bed5defea0e4e89cf9d6fa53ad9b10666f989
- Production smoke: eco-gpt request returned HTTP 503 after laptop disconnected
  at 13:12:23 UTC (peer_close 1005). No browser send occurred for this test.
  Service remained healthy; Auto Repair reported Waiting for Repair Agent.
  The laptop last reported extension 0.7.64. End-to-end recovery using installed
  0.7.66 on the actual laptop has not been verified.
- CPU/RAM snapshot after restart: 0.23% / 74.82 MiB; not a peak or soak test.

## Known issues and outstanding validation
- Laptop must install/reload 0.7.66. Browser reconnect and real response recovery
  should be verified before claiming end-to-end production acceptance.
- GPT-6.2 variant was already draft (revision 35, validated revision 34).
  Old uncertain execution lacks original evidence; preserve duplicate lock.
  Latest repair incident requires unsupported operation. Do not mark ready
  without real validation.
- eco-gpt/default and FlashChat/default configurations were ready.
  FlashChat repair-agent validation has failed with invalid_tool_call.
- Removed Qwen destination has a historical repair incident; preserve evidence.
- Multi-stage compaction passes controlled API and Chromium tests; live
  consecutive rejection with 0.7.66 not yet validated. A static identical
  alert without new evidence cannot safely authorize replay.
- AI-generated rule creation/modification and live independent-agent failover
  remain unverified end-to-end. Trace inspection has been used by a real
  agent. Structural DOM inspection is limited and tested in fixtures.
- Screenshot, raw conversation evidence, comprehensive locator/workflow
  editing, automatic system prompt/JSON bridge optimization, session and
  timeout repair remain incomplete. No claim of full autonomous repair.
- Long-duration resource/idle observation and live outage recovery remain
  outstanding. Do not introduce polling or AI calls solely for appearance.

## Deferred feature: Run workflow
A draft was started before the freeze. Backend, dashboard and extension
changes plus its integration test are archived outside the release tree.
They were NOT deployed. The requested login workflow remains recorded and
unchanged. Resume only after explicit authorization. The draft requires
browser end-to-end testing, scope/identity checks and review of input
storage and uncertain-click behavior before any release.

## Operational practice
Keep Anti Duplicate, durable evidence, rollback, inheritance and active
request guards intact. Use existing recovery mechanisms. Avoid destructive
resets, unverified locator replacement, and new configuration changes during
routine monitoring. Treat offline clients separately from server health.

## Private rollback and draft locations
- Release backup: `/opt/webbridge-stable-066.WVuPvn`
- Deferred Run workflow draft: `/opt/webbridge-rule-workflow.ftzA67/unpublished`
