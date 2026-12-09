# Opt-in browser regression test

Run navigation_smoke.py against a dedicated test server and isolated full Chromium profile with Playwright installed. Load a test-only copy of the extension with localhost origin permission and the Studio host shadow root switched to open for Playwright. Expose CDP on loopback only. The fixture uses localhost:8765; the browser and script must share that loopback network. Set WEBBRIDGE_TEST_BASE_URL, WEBBRIDGE_ADMIN_TOKEN, WEBBRIDGE_TEST_EXTENSION_ID and optionally WEBBRIDGE_TEST_CDP / WEBBRIDGE_TEST_SCREENSHOT. The test creates temporary nav-smoke-* models and Navigation smoke test clients/keys; remove those records after the test in the dedicated environment. Never use your personal browser profile for this test.

Coverage: capture cancellation after SPA route changes, home/chat hints, rejecting controls for response, text preview, home reset, full document navigation during validation, dynamic/remounted messages, private control and indicator, new chat button and cancellation.

Run localization_smoke.py with the same environment variables and isolated test browser to cover Persian login/RTL, language persistence, model creation and capture, language switching, website grouping and individual model, API key and client deletion. It creates and removes only its own temporary records.

Run scope_font_smoke.py for cross-scope diagnostics, explicit scope repair, stable editor attribute fallback after an HTML tag change, hidden elements, local Persian font loading, and localization regression checks.

Run playground_smoke.py with the same test environment to verify automatic same-URL page detection, shared composer mapping, accelerated exact validation without a Stop control, ordinary SSE quiet-time behavior, cancellation, and Persian RTL.

Run recovery_smoke.py against an isolated test environment. Test-only extension manifest must grant browsingData and localhost/127.0.0.1 host permissions. Covers profile cloning, policy settings, refusal without local permission, send/response failure, origin-scoped storage/cookie clearing and no duplicate submission. Never use a personal Chrome profile for destructive recovery tests.

Run rules_smoke.py only in two isolated Chromium profiles with CDP endpoints, same local fixture origin, and test-only pregranted browsingData permission. It covers conflicting reasoning locators, marker deletion, rule editor, AND/NOT groups, permission in Studio, account clone and real six-second recovery with storage isolation. Set WEBBRIDGE_TEST_CDP_SECOND to the second endpoint.

Run workflow_v60_smoke.py in an isolated Chromium and test database to exercise open-menu detection, idempotent slider retry, workflow-failure fallback before prompt submission, detailed events and the Playground execution trace.

Run adaptive_v61_smoke.py in an isolated browser to verify custom control capture, high-sensitivity matching after DOM replacement, rejection of duplicate candidates, validation and API submission.

Run ttl_v62_smoke.py with an isolated browser and database. It covers Persian HTML-to-Markdown conversion, multiple live SSE content deltas before completion, TTL protection during generation, managed-tab expiry, history reconstruction, and disabled TTL.

Run json_v63_smoke.py in an isolated browser and test database to cover local JSON normalization, format-only repair, tool_call SSE, caller tool-result continuation, bounded error and ordinary live Markdown regression.

Run custom_v64_smoke.py in an isolated browser and test database to verify duplicate composer controls, manual response capture, custom High toggle recording, selected-class verification, consecutive API calls and latency events.

Run composer_v65_smoke.py in isolated Chromium and a test database to verify multi-line rich-editor paste, successful tab expiration, and a pre-click text change that prevents submission and releases the failed tab to TTL cleanup.
