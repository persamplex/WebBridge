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

## Browser setup

1. Open the dashboard and sign in with the fixed administrator password. The 30-day HttpOnly session cookie persists across reloads.
2. Download the extension ZIP from the dashboard. Extract it, enable Developer mode on chrome://extensions, then Load unpacked. This is not a signed Chrome Web Store package.
3. Create a Browser client. Copy its connection URL and one-time connection key; the key remains valid until explicit rotation/revocation. The popup retains address and key, including unsent edits.
4. Create a Web model, select the connected client and website, and log in manually in the opened tab. In the popup, grant access only to that website. Capture the input, send button and a repeated assistant-response element; optional stop/completion/new-chat elements are supported.
5. Record site-specific actions (model selector, thinking settings, etc.) using the recorder. Replay and validate the model with the two test prompts. Only validated models are listed for API callers.
6. Generate a scoped API key under API keys. Use the displayed base URL plus /chat/completions.

```sh
curl -N https://YOUR_HOST/webbridge/v1/chat/completions \
  -H 'Authorization: Bearer wb_api_REPLACE_ME' \
  -H 'Content-Type: application/json' \
  -d '{"model":"my-model","messages":[{"role":"user","content":"Hello"}],"stream":true}'
```

OpenAI-compatible text responses and SSE are supported. Multiple text messages are serialized into a transcript by default; set webbridge.history_mode to append to send only the final user turn to an existing website conversation. Set webbridge.new_chat to true if a new-chat action has been configured. Named recorded workflows can be supplied under webbridge.actions as action-to-value pairs. Do not assume true OpenAI feature parity: multimodal inputs, tool calling, token usage, arbitrary website support and exact system-role semantics are not implemented. Websites can reject synthetic interactions or change markup.

## Security and operation

- Client/API keys are separate server-generated secrets stored as digests, with revocation. Administrator password persists in the protected environment file.
- Public WebSockets require WSS and an allowed extension ID. Each website permission is explicitly granted in Chrome.
- Only allowlisted browser commands and saved locator operations are executed; no arbitrary remote JavaScript. No password values are recorded. API keys are scoped to one or all models and rate limited.
- The extension maintains distinct managed tabs and serialized requests per model. Chrome tabs share cookies within the same Chrome profile. Use separate Chrome profiles/extensions for isolated accounts. After browser restart, reopen and revalidate the model.
- Selector fallbacks and manual recapture provide repair; no automatic AI repair. Streaming completion can be configured by stop/completion element or a text-stability heuristic. OpenAI SSE cannot retract emitted text; corrections result in an explicit stream error.
- This is a working beta, not production certification. SQLite is the deployed default, PostgreSQL is supported by SQLAlchemy/migrations but this release's full integration suite was exercised on SQLite. Single backend process only; Redis/distributed coordination, durable idempotency, multi-user RBAC, configurable analytics/log retention, full workflow version history, and comprehensive website compatibility remain future work.

## Tests

`cd backend && pip install -e '.[test]' && alembic upgrade head && pytest`. Dashboard: `cd dashboard && npm install && npm run build`. Extension: run node --check on worker.js, popup.js, agent.js. A real Chromium fixture was exercised for login, popup persistence, WSS, tab creation, visual capture, two-prompt validation, workflow recording/replay, functional health, scoped API, SSE, export and revocation. The fixture used a pregranted localhost origin; website permission prompt and third-party production sites require manual verification.
