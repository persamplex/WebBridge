# WebBridge

[![CI](https://github.com/persamplex/WebBridge/actions/workflows/ci.yml/badge.svg)](https://github.com/persamplex/WebBridge/actions/workflows/ci.yml)

**Self-hosted browser-to-API gateway** for connecting websites you control through a Chrome extension to OpenAI-compatible text and streaming APIs.

WebBridge uses saved DOM locators and browser actions, not an unrestricted remote browser shell. It runs in your own infrastructure and uses the website sessions you explicitly authorize.

## Features

- Browser client registration, website grouping and model management.
- On-page Model Studio for mapping input, send, response and optional controls; locator hints and two-turn validation.
- OpenAI-compatible chat completions and SSE streaming; scoped API keys.
- Conversation tabs, execution profiles, recovery and conditional fallback, idle tab TTL and opt-in Idle Page.
- Dashboard, Playground, Charts, Debug Center and Settings; English/Persian UI and light/dark themes.
- Optional structured-response repair, provider integration and agent compatibility features; see the detailed guide for limitations.

## Installation

### Requirements

- Docker Engine with Docker Compose v2; OpenSSL for generating a secret.
- Chrome or Chromium 116+ on the machine that will execute website actions.
- For a remote server: an HTTPS domain and reverse proxy supporting WebSocket and unbuffered SSE.
- One persistent backend instance. SQLite is the default.

### 1. Clone and configure

```bash
git clone https://github.com/persamplex/WebBridge.git
cd WebBridge

# Generate the configuration once; never replace the existing secret.
if [ ! -e server.env ]; then
  umask 077
  { printf 'WEBBRIDGE_ADMIN_TOKEN=%s\n' "$(openssl rand -hex 32)";
    sed '/^WEBBRIDGE_ADMIN_TOKEN=/d' deploy/server.env.example; } > server.env
fi
chmod 600 server.env
```

Edit `server.env`, set `WEBBRIDGE_PUBLIC_URL=https://YOUR_HOST/webbridge/` and retain the generated administrator secret across upgrades. The included extension ID must remain unchanged unless you deliberately use another signing key.

### 2. Build and start with Docker Compose

```bash
docker compose --env-file server.env up -d --build webbridge
docker compose --env-file server.env ps
curl -fsS http://127.0.0.1:19497/health
```

The container runs as UID 10001, uses a persistent named volume, and publishes only to host loopback. Configure your HTTPS reverse proxy using [the Nginx example](deploy/nginx.example.conf), then open `https://YOUR_HOST/webbridge/`. Sign in using the administrator secret from `server.env`.

### 3. Connect the browser extension

1. Download the extension ZIP from the dashboard or `https://YOUR_HOST/webbridge/downloads/webbridge-extension.zip`.
2. Extract it to a permanent folder. Open `chrome://extensions`, enable Developer mode, and select **Load unpacked**.
3. In the dashboard, register a browser client. Enter its server URL and one-time key in the extension.
4. Sign in to the target website manually, grant origin-specific permission, and launch Model Studio.
5. Capture input, send and response elements, validate the model, then create a scoped API key.

For upgrades, replace files in the original extension folder and reload it; do not remove the extension unnecessarily.

## API quick example

```bash
curl -N https://YOUR_HOST/webbridge/v1/chat/completions \
  -H 'Authorization: Bearer wb_api_REPLACE_ME' \
  -H 'Content-Type: application/json' \
  -d '{"model":"my-model","messages":[{"role":"user","content":"Hello"}],"stream":true}'
```

The API base URL ends in `/v1`. Use a stable `webbridge.conversation_id` for conversation continuity. This is a website-backed adapter, not full OpenAI API parity.

## Documentation

| Guide | Description |
| --- | --- |
| [Docker installation and deployment](docs/docker.md) | Compose, manual image builds, local Linux mode, HTTPS and upgrades |
| [Detailed usage guide](docs/guide.md) | Studio, profiles, workflows, streaming, Idle Page, security and feature history |
| [Browser protocol](docs/protocol.md) | Browser connection protocol |
| [Browser regression tests](tests/browser/README.md) | Isolated Chromium test instructions |

## Repository layout

```text
backend/      FastAPI, database migrations, API and runtime tests
dashboard/    React + TypeScript web dashboard
extension/    Chrome Manifest V3 extension and Model Studio
deploy/       Deployment examples
docs/         Installation, protocol and usage guides
scripts/      Maintenance utilities
tests/        Browser and extension regressions
```

## Development and verification

```bash
# Backend (Python 3.13)
cd backend
python -m venv .venv
. .venv/bin/activate
pip install -e '.[test]'
alembic upgrade head
pytest
```

```bash
# Dashboard (Node 22), from repository root
cd dashboard
npm ci
npm run build
```

```bash
# Extension syntax, from repository root
for f in extension/*.js; do node --check "$f"; done
```

Use a dedicated database and browser profile for browser regressions. Never run destructive recovery tests against your personal browser.

## Security and limitations

Keep administrator/client/API keys and runtime data out of Git. Require HTTPS/WSS for remote deployments and grant only intended website origins. Tabs share website cookies inside a Chrome profile; use separate Chrome profiles for account isolation. Website markup changes, editor behavior and completion detection may affect reliability. WebBridge is a beta, single-process service, not a production availability or website compatibility guarantee.
