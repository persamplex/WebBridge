# Autonomous DOM Repair — 0.7.70
Uses the existing repair planner, recovery jobs, policy transactions and
recorded-step interpreter. No screenshot or arbitrary JavaScript access.
Only pre-submission failures are captured; observations are bounded structural
signals, not input values, credentials, conversation contents or arbitrary HTML.
The planner chooses opaque DOM references from an isolated fresh inspection.
It can propose positive unique selectors and up to three approved clicks.
Generated workflows are stored atomically with their model-local rule, not
in the standalone Studio workflow catalog. They can be inspected, disabled
or removed in Conditional rules. Existing user-recorded workflows are unchanged.
A generated action is restricted to benign labelled controls in non-sensitive
dialogs/alerts or explicit return-to-chat controls. It must still match its
observed label and unique selector. Every detector must be visible before
execution and absent afterward, and an exact new model response must pass.
The independent post-commit check can roll back the exact policy change.
No automatic resubmission of user messages; one configured recovery attempt.
Uncertain actions stop rather than repeat. Generated rules require extension
0.7.70. Private/account-profile sessions are excluded.
Authentication structural signals can be diagnosed, but credential entry,
CAPTCHA, OTP and arbitrary dynamic multi-screen workflow synthesis are not
implemented by this generator. Existing explicitly configured recorded login
workflows remain available through Run workflow.
Tests: 12 backend suites, four Chromium regressions and worker TTL/syntax
passed. New tests use deterministic planner/RPC responses with actual SQLite
and real browser DOM; no claim of live model-generated workflow acceptance.
The laptop was offline at deployment, so real Repair Agent and live production
workflow execution remain unverified. No existing model or policy rows changed.

Private release backup: `/opt/webbridge-dom-repair.K4bEiL`
