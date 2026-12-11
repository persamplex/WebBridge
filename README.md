# WebBridge

A self-hosted browser-to-API workspace. WebBridge runs websites through a Chrome MV3 extension in user-authorized tabs, using saved DOM locators and deterministic actions rather than an AI planner.

## Quick start (Docker)

Create a persistent data directory and one fixed administrator secret. Keep this secret and the environment file outside Git; do not generate a replacement on each deployment.

```sh
mkdir -p ./runtime-data
chmod 700 ./runtime-data
printf 'WEBBRIDGE_ADMIN_TOKEN=%s\nWEBBRIDGE_EXTENSION_ORIGINS=chrome-extension://%s\n' "$(openssl rand -hex 32)" "$(cat deploy/extension-id.txt)" > server.env
chmod 600 server.env
sudo chown 10001:10001 ./runtime-data
docker build --build-arg WEBBRIDGE_PUBLIC_URL=https://YOUR_HOST/webbridge/ -t webbridge:local .
docker run -d --name webbridge --restart unless-stopped --env-file server.env -p 127.0.0.1:19497:8000 -v "$PWD/runtime-data:/data" --security-opt no-new-privileges --cap-drop ALL webbridge:local
```

Serve the container behind an HTTPS reverse proxy that strips the /webbridge prefix, passes the HTTPS scheme and supports WebSocket upgrades and unbuffered SSE. See deploy/nginx.example.conf. The image is configured for a /webbridge deployment. In local development, the original FastAPI/Vite workflow can be used without the prefix; set WEBBRIDGE_ALLOW_LOCAL_WS=true for loopback only.

## Browser setup (v0.5.3)

1. Open the dashboard and sign in with the fixed administrator password. Create a Browser client and copy its connection URL and one-time key.
2. Download and extract the extension ZIP; enable Developer mode on chrome://extensions and Load unpacked. Reload the existing unpacked extension on upgrades to preserve its settings.
3. Enter the server address and key in the compact extension popup. The displayed WS RTT is the measured application-layer ping/pong round trip; connection settings are collapsible.
4. Visit the target website, log in manually, then open the extension and choose Allow & open studio. Alternatively, choose another website by URL in the popup. Permission is scoped to the selected origin.
5. The floating, draggable Model Studio appears on the website in an isolated extension-origin frame. Site CSS and page keyboard handlers do not leak into its inputs. A pending launch survives the permission prompt closing the popup. Create a model using the current tab, attach an existing model, or import a .webmodel file. Capture the input, send and response elements directly on that page.
6. Test each element; the located element is highlighted. Capture additional Hint groups as alternatives, test each independently, promote/reorder/remove them. Runtime tries primary selectors followed by ordered hints; positional selectors are only used when a capture has no semantic selector. Ambiguous interactive targets are rejected.
7. Record and replay site-specific actions, then run two-message validation in Studio. Ready status is saved on the server. Use the web dashboard only for administration, model summaries, tab management, export and API keys.
8. Generate a scoped API key under API keys. Use the displayed base URL plus /chat/completions.

### Page-aware models and conversation lifecycle

- In Studio, set the actual empty-conversation Home URL (same origin). Capture each element with Any page, Home or In chat scope. Capture alternate selectors on the other page as hints, not by replacing a valid primary. Use the on-page response preview and parent/child selection (arrow keys) to check the complete assistant text. Buttons and known user-message containers are rejected for the response role.
- A configured Home URL, visible response and distinct scoped composer locators distinguish home and chat states. Sites with indistinguishable states on an unchanged URL should use Any page or explicit distinct locators. SPA route changes cancel capture cleanly; Studio restores on same-origin document navigation. Cross-origin navigation requires a new user authorization.
- Fresh-chat strategy: keep current conversation, navigate to the configured Home URL, run the captured New chat control/action, or use the site's private-chat control/action. Private mode never silently falls back to normal chat. Capture the optional private-mode indicator (text matched) to verify the site's visible mode. This is not a guarantee of how the website stores conversations.
- API chat creates a separate managed tab for each conversation. Use a stable `webbridge.conversation_id` across turns. `new_chat` selects normal mode; `private_chat` initializes the private mode once. Validation still uses its configured strategy and two consecutive test messages.
- Generation is monitored from the worker using before/after response snapshots rather than a single page-bound request. The worker tracks new and remounted messages across same-origin navigation, removes UI controls from response text, and never retries a potentially submitted message. Stop/Completion markers are preferred; configurable quiet time is a heuristic. Enable Require Stop / Completion signal to fail closed when no explicit completion is observed. Cancel frees the model and UI but does not guarantee stopping generation on the website. Do not retry until the site is idle.
- Existing models retain their locators; review response previews and recapture any incorrect selectors before validation. Recording an individual action across a full navigation may be interrupted; record distinct steps/actions on the relevant page. Nonstandard editors, iframes, shadow-DOM content, site-specific private modes and arbitrary sites remain compatibility limits.


```sh
curl -N https://YOUR_HOST/webbridge/v1/chat/completions \
  -H 'Authorization: Bearer wb_api_REPLACE_ME' \
  -H 'Content-Type: application/json' \
  -d '{"model":"my-model","messages":[{"role":"user","content":"Hello"}],"stream":true}'
```

OpenAI-compatible text responses and SSE are supported. Use a stable webbridge.conversation_id across turns, or send complete history for best-effort matching. An unmatched multi-turn history is serialized into a transcript when opening a fresh tab, unless history_mode is append. New normal chats open the configured Home URL and do not require a New chat button. Named recorded workflows can be supplied under webbridge.actions as action-to-value pairs. Do not assume true OpenAI feature parity: multimodal inputs, tool calling, token usage, arbitrary website support and exact system-role semantics are not implemented. Websites can reject synthetic interactions or change markup.

## Security and operation

- Client/API keys are separate server-generated secrets stored as digests, with revocation. Administrator password persists in the protected environment file.
- Public WebSockets require WSS and an allowed extension ID. Each website permission is explicitly granted in Chrome.
- Only allowlisted browser commands and saved locator operations are executed; no arbitrary remote JavaScript. No password values are recorded. API keys are scoped to one or all models and rate limited.
- The extension maintains distinct managed tabs and serialized requests per model. Chrome tabs share cookies within the same Chrome profile. Use separate Chrome profiles/extensions for isolated accounts. After browser restart, reopen and revalidate the model.
- User-captured ordered hints, selector fallbacks and manual recapture provide repair; no automatic AI repair. Streaming completion can be configured by stop/completion element or a text-stability heuristic. OpenAI SSE cannot retract emitted text; corrections result in an explicit stream error.
- This is a working beta, not production certification. SQLite is the deployed default, PostgreSQL is supported by SQLAlchemy/migrations but this release's full integration suite was exercised on SQLite. Single backend process only; Redis/distributed coordination, durable idempotency, multi-user RBAC, configurable analytics/log retention, full workflow version history, and comprehensive website compatibility remain future work.

## Tests

`cd backend && pip install -e '.[test]' && alembic upgrade head && pytest`. Dashboard: `cd dashboard && npm install && npm run build`. Extension: run node --check on worker.js, popup.js, agent.js. A real Chromium fixture was exercised for login, popup persistence, WSS, tab creation, visual capture, two-prompt validation, workflow recording/replay, functional health, scoped API, SSE, export and revocation. The v0.4 Studio test additionally covered extension-based creation, on-page capture, primary failure, a captured alternate locator, validation through the alternate, real WSS RTT, and an API request through the alternate. The fixture used a pregranted localhost origin; website permission prompt and third-party production sites require manual verification.


### Persian interface and dashboard administration (v0.5.1)

Use the language switch in the web dashboard, extension popup or Studio to select English or Persian. Persian uses RTL layout. Dashboard language is stored locally in the browser; popup and Studio share the extension language preference. Technical identifiers, URLs, credentials, selectors and website response content are not translated. Unrecognized diagnostic messages may remain in English.

The Websites view groups registered models by website origin. Administrators may delete individual models or confirm deletion of all listed models for an origin. This removes WebBridge configuration, not the original website account or chat history. Model deletion attempts to close its managed tab when the client is online and revokes API keys explicitly scoped to that model (including multi-model keys containing it). Unrestricted keys remain unrestricted. A client with dependent models must have those models moved or deleted before it can be deleted. API keys can be permanently deleted independently of revocation. Captured mappings and recorded actions can be removed from model details; this returns the model to draft. Execution logs can be cleared when no execution is active. Creation and capture remain in Studio. Busy models cannot be deleted until execution is finished or cancelled.


### Locator diagnostics and Persian typography (v0.5.2)

Test distinguishes an element that is absent, hidden, of the wrong role, or present outside its configured page scope. If it is found outside the saved scope, Studio highlights it and offers Use on all pages; individual locator scopes can also be edited without recapturing. Execution continues to respect saved scope until explicitly changed. Changing scope invalidates prior validation. Input locators can reuse an exact captured data-testid, data-test, aria-label or name when an editor changes HTML tag, provided the target is uniquely matched and a compatible editable control. Other roles keep existing type checks. CSS selectors remain available in collapsible technical details. Persian uses locally bundled Vazirmatn (SIL Open Font License, included with assets), with RTL layout and Persian counts.

### Playground and automatic capture scope (v0.5.3)

The authenticated dashboard Playground sends text messages to ready models over the same execution and SSE streaming path as the public API, using the existing administrator session. It does not create an API credential. Model selection, conversation strategy (configured, new, or private), streaming text, first response time, total time, chunk count and cancellation are available. Clearing the view does not erase the target website conversation. Cancelling the HTTP stream cancels the bridge operation; the website itself may still generate.

Studio defaults to automatic capture scope. The content agent checks saved response mappings, visible message-author markers and known composer mappings before falling back to the configured Home URL. Stable input/send data-testid or data-test anchors can be shared across views, with page-specific alternatives preferred. The user can override scope; existing configurations are preserved. Page state is rechecked even when the URL stays unchanged. Unusual websites with no identifiable state markers may still require manual scope.

Validation alone uses the exact PING/PONG expected output and a short 1.5-second stability window when no stop/completion mapping exists and strict completion is disabled. Normal API and Playground requests keep the configured quiet period. Explicit generation signals are preferred. This accelerated probe is a heuristic, not a guarantee of normal response completion. Validation reports first-text latency and total time.

### Mutable response streaming (v0.5.5)

The response reader excludes explicitly marked reasoning/status UI and recognizes common standalone temporary thinking messages. Stop detection rejects a shared send control unless it has an explicit stop identity. The browser sends cumulative response snapshots. The dashboard can replace previously rendered text when the website revises an answer.

Public OpenAI-compatible SSE remains append-only. The default `auto` mode and `live` emit incremental SSE deltas, including reasoning presets. Only explicitly requested `buffered` waits for the final answer. A moving trailing Markdown delimiter can be held until more content or completion; final revisions of already-emitted text return a stream_correction error rather than silently corrupting the response. The dashboard always supports corrective snapshots. Status detection is heuristic and unusual reasoning widgets may require narrower response mappings.

### Visible reasoning and generation control (v0.5.6)

Playground shows the site's visible reasoning in a separate collapsible section, alongside a live generation state and detected Stop control. Recognizable reasoning elements within captured assistant turns are detected automatically; an optional Visible reasoning mapping can identify a separate visible panel. Hidden or unavailable reasoning cannot be recovered. Temporary Thinking labels are status, not answer content.

For the public API, set `webbridge.include_reasoning` to true to return available visible reasoning in `message.reasoning_content` (non-streaming) or `delta.reasoning_content` (SSE). This is an optional compatibility extension. In auto mode, reasoning-enabled API requests buffer output until completion, emitting reasoning separately before the final answer. Playground receives live replaceable snapshots. The standard API does not expose private model internals.

Recognizable active Stop controls are detected automatically, and manually mapped controls are supported. Completion prefers an observed active-to-inactive Stop transition; the quiet-time fallback remains available. When a running Playground request is cancelled, the worker attempts to click a positively identified Stop control on the authorized model tab. If none can be safely identified, website generation may continue. Site-specific controls and ambiguous DOM mappings may require manual setup.

### Execution profiles and recovery (v0.5.7)

The dashboard Profiles page lists each model's independent execution binding. Clone a model configuration into a new profile ID and select a connected browser client. The clone has a separate tab binding and model ID, starts as draft, and must be opened and validated. No browser cookies or login state are copied, and recovery starts disabled. Separate tabs in one Chrome profile share cookies and persistent storage; for separate login identities, connect separate actual Chrome profiles as browser clients. Profile IDs are independent API model IDs, not an automatic load-balancing pool.

Configure a recovery policy per model: enable send-failure and/or response-failure triggers, choose a no-response timeout (10–90 seconds), and order the Reload, Home URL and Clear cookies/site data actions. Recovery applies to chat requests, not validation. It runs once per matching failure with a 60-second website cooldown; the original request fails with the recovery outcome, never automatically resubmits, and the next request can use the recovered page. It does not run for every possible API error. Destructive recovery requires an explicit local website opt-in in the extension popup plus Chrome's optional browsingData permission, in addition to the dashboard policy. If the browser permission prompt closes the popup, reopen it to finish approval. Clear data removes target-tab session storage and the site's cookies, local storage, IndexedDB, cache storage and service workers, then returns to the configured same-origin Home URL. Chrome can clear cookies shared across the registrable domain, affecting other tabs and subdomains; use a dedicated Chrome profile for destructive recovery. No cookie data is read or sent to the server. Recovery settings are not copied when cloning or exporting a model.

### Conditional fallback rules and account profiles (v0.5.8)

Studio now has separate Element mapping, Fallback rules and Studio settings views. Delete a captured role directly, remove individual hints, or remove a primary locator and promote its first hint. A generic reasoning locator overlapping an assistant response is not allowed to discard the answer unless it has an independent reasoning identity. Author-marked assistant containers supplement saved response locators. An exact validation probe can complete after 1.5 seconds of stability if no named Stop control is active. These are DOM heuristics, not universal site compatibility.

The fallback editor stores ordered rules per model/account. Each rule has a stage (before sending, waiting, or failure), AND/OR groups, AND/OR conditions within each group, and NOT at condition/group level. Conditions include visible/absent-or-hidden CSS selectors, no response after 1–90 seconds from submit, send failure, response failure, generating and response received. Elements may be captured or manually entered. Test checks a selector without performing any action. Invalid or unavailable selectors are unknown, not false; NOT does not convert unknown to true. The first matching enabled rule runs once, optionally stops generation, runs chosen reload/home/clear-data steps, and returns its configured error. A rule aborts the current request, never resends a potentially submitted message. Existing simple recovery remains available when no rule fires. Rules are applied to API and Playground chat, not validation. Cookie/data deletion requires browser-local site approval under Studio settings and Chrome's optional browsingData permission; no site cookies are sent to the server.

Existing model IDs remain default execution/account mappings. To add a separate website account, connect the extension from a separate native Chrome profile with a distinct client key, then create an account profile from the source model using the Profiles page and select that client. Open its tab, sign in and validate. New account variants have independent model IDs and configuration. Separate account creation rejects a client already registered for the same website. The extension cannot create or switch native Chrome profiles itself; actual storage isolation comes from the separate Chrome profile, not a copied cookie jar. A caller may use the account variant's model ID directly, or send `"webbridge":{"account":"account-model-id"}` with the base model ID. Scoped API keys must authorize both requested and selected account model IDs. Existing execution profiles sharing a native Chrome profile remain shared-storage profiles. There is no automatic login, cookie export, or account rotation.


### Conversation tabs and browser-local account switching (v0.5.9)

Each API/Playground conversation has its own managed tab. Normal conversations open the configured same-origin Home URL and verify an empty chat composer; no New chat button is required. Private conversations open Home and invoke the recorded private-chat control/workflow once, verifying the optional private indicator when configured. No normal-mode fallback is used if private initialization fails. Reusing the same explicit conversation ID with the same model, caller credential, and mode continues the same tab. Requests for distinct conversation IDs open distinct tabs; requests for a single model are still serialized. If no ID is supplied, complete history is matched to a previous response using bounded in-memory hashes; identical histories can be ambiguous and server restarts lose that index. Single-message calls without IDs start new conversations. A stable explicit ID is recommended. Browser-session tab bindings are not durable across browser restarts. Up to 20 conversation tabs per model may be open; closing unused tabs frees capacity. Changing mode or starting a new conversation in Playground allocates a new ID.

Example:

```json
{"model":"ecogpt","webbridge":{"conversation_id":"my-chat-1","private_chat":true},"messages":[{"role":"user","content":"Hello"}],"stream":true}
```

Send the next user message with the same ID and mode. Reasoning presets can reuse uniquely matched exact semantic controls (data-testid, data-test, aria-label) on the other page scope if their normal scoped locator fails; broad class and positional selectors are not used for this cross-scope fallback. The selected value must still be verified.

Studio Website accounts stores browser-local snapshots of cookies and local/session storage. Add an account to save the current session and open a blank session, sign in, and save it. Switch between saved accounts after closing other related tabs. Cookies are not transmitted to WebBridge server or exported. This is sequential switching of the active browser session, not per-tab isolation; IndexedDB and other stores are not included. Saved sessions can expire; use actual separate Chrome profiles for full storage isolation or simultaneous accounts. The default-account marker is a preference label, not automatic API account routing. API requests use the currently active local session (or a separately configured browser-client account variant). Account snapshots remain on the device and should be treated as sensitive.

Fallback rules have compact IF/THEN cards, an expandable editor and a timeout template. Site-data recovery permission is now on by default and can be disabled per model from dashboard Profiles. Chrome requires the cookies and browsingData permissions when installing/updating the extension. Deletion still requires an enabled recovery policy or matching rule; it can affect all tabs sharing cookies in the active browser account.

### Reliable workflow replay and execution traces (v0.6.0)

For recorded reasoning presets, the worker probes the next range/select control before clicking its opener. If the control is already visible, the opener is skipped. When a recorded value already matches, the assignment is skipped. If the menu explicitly reports that it is open but its control is not available, WebBridge waits briefly instead of toggling it closed. A failed range/select assignment or read-only verification can be retried once when its target is still available. A known closed opener may be used once to recover a missing control; ambiguous clicks and prompt submission are not replayed. Verification must pass before any prompt is sent. Arbitrary custom widgets still need correct recorded locators and verification.

The new Workflow failed condition is evaluated in the On failure stage for API and Playground workflow failures, before a chat prompt is submitted. Matching fallback actions run once and return the configured error together with the original workflow failure. No-response conditions measure time since actual submission; use Waiting for response for a timed rule. Existing saved rules are not modified automatically. Site-data deletion remains subject to the dashboard permission and existing recovery safeguards.

Debug center events now include workflow names, step number/total, operation, status (running, skipped, retrying, done, failed), and a detailed terminal error. Playground shows preparing conversation, configuring website, preparing message, sending, waiting, and response generation, and retains a collapsible execution trace for each message. These diagnostic events contain no message text or cookie contents. Studio preset testing uses the same worker replay engine.

### Adaptive control detection (v0.6.1)

Studio exposes a per-control sensitivity setting for Send, Stop, New chat and Private chat. Strict uses recorded selectors; Adaptive also tolerates stable attribute/tag changes and strongly matching recorded identities; High sensitivity can additionally match an exact SVG shape inside a recorded ancestor when tags, classes and IDs change. The score is a heuristic match score, not a calibrated probability. Ambiguous adaptive matches are rejected. Page scopes remain execution constraints. Auto-capture treats stable composer labels/test IDs as shared hints; adjust the saved scope when the control genuinely differs between pages.

Recapture older controls once to record the compact signature (label, icon shape hash, ancestor selectors, classes). Hints retain their own signatures. Ordinary capture recognizes custom clickable DOM controls; use Capture custom control to explicitly pick a small nonstandard control and Up/Down to select its parent/child. Manual selection is bounded and does not permit password fields or arbitrary page containers. Native HTML and accessible controls remain preferred. Known Stop identities are excluded from send selection. A separate captured Stop icon can also prevent a mistaken send. Sensitivity is opt-in and does not automatically repair every unlabeled or frequently changing widget. New normal API conversations continue to open the configured Home URL by design.

### Live Markdown streaming and device TTL (v0.6.2)

The browser converts visible assistant HTML into Markdown, preserving lists, emphasis, links, tables and code fences while excluding explicitly identified citation UI. The default public SSE stream remains live and append-only. A closing Markdown delimiter that may move as the DOM grows is held until subsequent content or completion. Final revisions of already-emitted text cannot be retracted in standard Chat Completions SSE; WebBridge reports stream_correction instead of silently appending duplicate or contradictory text. Clients render accumulated Markdown; explicit buffered mode is optional.

Browser clients exposes an idle tab TTL in seconds (0 disables it). Only managed background conversation tabs are eligible; active, loading, audible, Studio and executing tabs are protected. The worker applies the policy while connected. Expiry is logged. After expiry, the same conversation ID requires complete supplied history to rebuild context; a single-turn continuation returns an explicit expiry error. Closing a tab does not delete the site's saved conversation.

### JSON protocol adapter and bounded repair (v0.6.3)

Every public chat response is serialized into a Chat Completions object or SSE chunk by the gateway. Ordinary text requests retain live streaming, without requiring the website to generate a JSON envelope. The gateway enables the structured protocol automatically for function tools and JSON response formats, or explicitly via `webbridge.json_bridge: true`.

Supported request fields include `response_format` (text, json_object, json_schema), function `tools`, `tool_choice`, `parallel_tool_calls`, text message parts, assistant tool-call history and tool-result messages. The gateway supplies a concise JSON output contract to the website and normalizes its answer into `choices[0].message` or `delta.tool_calls` with `finish_reason: "tool_calls"`. It never executes the tools; the API client owns tool execution. Tool result IDs are forwarded exactly as supplied by the caller.

The adapter accepts valid JSON, a single JSON code fence, an unambiguous object surrounded by prose, and trailing commas outside strings. It verifies declared tool names, argument objects, required/named tool choices, parallel-call settings, and strict argument schemas. JSON schema validation supports a local subset: types, properties, required, additionalProperties, items, enum/const, numeric and length bounds, and anyOf/oneOf/allOf. Unsupported schema keywords are rejected rather than silently ignored. Ordinary text is accepted in text/auto mode where no required tool is violated. No missing arguments are fabricated.

If local normalization fails, the gateway requests a format-only correction in the same upstream conversation, at most once (set `webbridge.repair_attempts: 0` to disable). It does not automatically retry transport errors or rerun the original user task. Final failure returns a 502 with an OpenAI-style error object (or SSE error after the stream opens). Debug center logs accepted, rejected, repair and repaired events without storing the answer or arguments in the event detail.

Structured response content and tool calls are released only after validation; SSE transports the verified fields in standard chunks. This is intentionally not token-by-token structured output and avoids leaking rejected JSON or a tool call that would later be corrected. Normal text retains live Markdown streaming. No full OpenAI capability claim is made: this remains a website text adapter with no native tool execution, multimodal support or guaranteed constrained decoding. Website conversation context may contain the additional repair turn.

### Custom controls and input latency (v0.6.4)

Every mapping role and hint has explicit custom capture. Reasoning presets and reusable workflows also expose custom recording. Record the actual control and use Verify selection to capture the resulting visible selected state; recognized selected-state CSS classes are supported alongside ARIA attributes. A single-toggle preset with a strong final verification is skipped when already selected, rather than toggled off. Scope constraints remain in force; choose Any page only when the same control works in both Home and Chat.

Send resolution prioritizes specific saved selectors near the captured message editor, rather than ambiguous generic role selectors across the entire page. Normal resolver and adaptive matching remain available. Protected controls, known Stop icons and contradictory semantic identities are rejected.

New normal conversation tabs can proceed once the empty composer is ready, without waiting for unrelated page resources to finish. The Debug center now records chat.queue, chat.prompt_prepared, chat.input_ready (DOM snapshot, actual paste, full preparation and prompt length) and chat.submitted. Playground displays input timings in the execution trace. No prompt text is included in these timing records. On structured continuations, the gateway sends only new user/tool messages when a bounded hash of the exact preceding history matches a successfully completed conversation; otherwise it sends the full context. Tool definitions remain explicit. Per-model serialization and response completion settings still affect total latency.

### Rich editor submission and failed-request TTL (v0.6.5)

For contenteditable editors, the agent dispatches a text-only paste event with a local DataTransfer (it does not read or write the system clipboard). If the editor does not handle it, native insertText is attempted. Plain contenteditable can fall back to DOM insertion, but known rich editors are not mutated directly. Before sending, the logical plain text is reconstructed from paragraph and line-break nodes, including empty lines. Line endings and nonbreaking-space representation are normalized; genuine content changes, truncation or unsuccessful editor transactions still prevent submission. Error diagnostics show lengths and first differing character position, not message content.

Explicit pre-click failures no longer receive the two-minute uncertain-submission lease. Their managed background tabs become eligible for the configured idle TTL immediately after the job ends. An interrupted or uncertain post-click operation retains protection because generation could continue. TTL cleanup also runs on heartbeat and settings updates. Active, Studio, audible, loading, personal and running tabs remain protected. The user must update/reload the extension and refresh previously injected website tabs to use the new agent.

### Composer replacement (v0.6.6)

Before pasting, the agent explicitly clears existing composer content using native editing for rich editors and the native value setter for text fields. A nonempty composer must pass two consecutive empty-state checks before the new message is inserted. If clearing fails, no new message is pasted or submitted. The final logical-text check and failed-request TTL safeguards remain enabled.

### Direct text insertion (v0.6.7)

The agent no longer dispatches clipboard or paste events to insert API prompts. Rich editors receive native insertText, with a beforeinput fallback only when the editor remains empty; ordinary text fields use their native value setter. Existing composer drafts are cleared first. The exact logical-text check and failed-request TTL safeguards remain enabled. This avoids paste handlers that turn large messages into attachments, but native insertion of very large multiline documents can be slow. Existing attachments created by older clients must be removed manually or the old tab closed; arbitrary attachment removal is not automated.

### Verified incremental text insertion (v0.6.8)

For rich editors, native insertText now uses bounded batches and verifies the committed logical-text prefix after every insertion. If an editor commits only part of a batch, the agent resumes at the confirmed offset and reduces the batch size. A stalled insertion may be attempted in a smaller batch or with a native paragraph break. No clipboard or paste events are used. The complete message must match before submission; a genuine mismatch or persistent editor limit still prevents sending. Tests simulate per-insertion truncation, not a site's global message length limit.

### One-shot editor insertion and update check (v0.6.9)

The entire API prompt is inserted once. For an exposed Tiptap/ProseMirror editor instance, the browser worker applies one native document transaction to the exact mapped composer during the authorized chat job. Otherwise it uses one native insertText operation, or the native value setter for a text field. There is no chunked insertion or paste fallback. The full logical-text SHA-256 digest (normalized line endings and nonbreaking-space representation) is compared before sending; exact equality is used where WebCrypto is unavailable. A failed insertion remains a pre-send error.

The popup's Check for update button compares the installed version with the server-distributed ZIP version. Packaged extensions can use Chrome's native update mechanism. Unpacked installations must replace files in the original extension folder, then use the popup Reload button; removing the installed extension is unnecessary. The updater does not execute remotely hosted code or overwrite local files.

### Graceful maintenance restart

For a running WebBridge container, use `sudo webbridge-graceful-restart` (or
`scripts/graceful-restart <container>`) instead of raw `docker restart`.
The authenticated maintenance gate rejects new mutating HTTP/API requests with
503 / `server_draining` and Retry-After, while existing requests, SSE streams,
browser RPC and Studio tasks finish. Browser WebSockets remain connected until
the drain is complete. A timeout (default 300 seconds, configurable through
WEBBRIDGE_DRAIN_TIMEOUT) cancels the restart and resumes admission.
Admin-only endpoints: GET /api/maintenance/status, POST /api/maintenance/drain,
POST /api/maintenance/resume. The gate is process-local and resets on startup.
Raw Docker restarts, forced termination, crashes and power loss bypass this
procedure; it is not transparent failover or multi-worker coordination.

### Idle Page lifecycle

Idle Page (Settings → Browser execution) maintains at most one extension-owned spare per eligible website origin in each connected browser. It prefers the most recent eligible normal model, otherwise selects a deterministic ready target. A matching profile, mapping revision and Home URL are required; private, account-clone and non-home sessions use their ordinary allocation path. The spare is verified empty once during preparation, then reserved once using a metadata-only exact configured or previously verified redirected Home URL and ownership check, without reloading or probing the DOM again. It is never recycled from a conversation. Invalid or discarded tabs fall back to a clean tab. Healthy spares have no maximum age and are excluded from conversation TTL. Failed preparation backs off for 60 seconds. Disable, disconnect, maintenance, recovery and account changes retire owned spares; user-activated, pinned, audible, redirected and Studio tabs are not closed by spare cleanup. Local and session storage record ownership for worker recovery; conversation TTL is independent. A consumed spare becomes a conversation tab and is no longer counted as idle. The first workflow waits for its replacement to become ready, with a bounded 45-second fallback if replacement fails. Update the extension after deployment.

The successful conversation binding and initial TTL lease trigger immediate background replenishment of the spare for that origin, without waiting for generation or heartbeat. Existing conversations retain their own TTL and are never recycled as idle pages.

Focusing or inspecting the spare does not consume it or schedule a replacement. A matching active spare can still be allocated to a real conversation. Cleanup never closes a focused tab.

Idle Page diagnostics are retained in Debug Center as idle.creating, idle.loading, idle.preparing, idle.ready, idle.allocated, idle.replacing, idle.waiting, idle.miss and idle.failed. Reasons are bounded enumerations; no prompts, URLs or account data are transmitted. Initial preparation allows up to 45 seconds; failed preparation uses a 60-second retry backoff.

Eligible origins prepare independently. Same-origin redirects are accepted only after an empty-composer readiness probe, and the verified final URL is recorded. Repeated successful reasoning presets are retained per bound conversation across same-tab navigation. An optional captured active-state indicator overrides this cache and verifies the selected effort before sending.

## Smart Engine

Optional routing, virtual models, admission, resource limits and measured analytics are documented in [Smart Engine](docs/smart-engine.md). All advanced features default to off.

### Periodic fresh-tab site health and definite error indicators

Smart WebBridge → Configuration → Health & session monitor enables fresh-tab checks for ready normal website profiles. The default interval is 300 seconds and the element timeout is 30 seconds; both are configurable. Studio → Fallback rules → Periodic site health can inherit, enable or disable monitoring for one website, override its timings, and capture extra required visible elements. A writable composer is required; Send is optional and a previous assistant response is not required on an empty page. The manual check uses saved settings.

A check opens its own inactive tab, waits for the required elements, records the result and closes only its own unclaimed test tab. No chat messages are sent. Busy sites are deferred and chat requests preempt the probe. Health results do not automatically change validation state or routing. The latest status is in Smart WebBridge → Activity & health; Debug center retains `site.health_ready`, `site.health_failed`, `site.health_deferred` and unavailable/offline events.

Definite error indicators are visible selectors with a name and a custom API error. When fallback is enabled, any positive match takes priority over ordinary conditional groups, including before workflow/submit, while confirming submission and while waiting for the response. A definite match is also a failed site-health check. It does not automatically clear cookies, reload, or resend a message. The existing conditional rule format and recovery actions remain compatible.
