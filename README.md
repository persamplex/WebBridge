# WebBridge

Universal Web-to-API platform. **Phase 1 foundation, not a complete Web-to-API implementation.**

## Local development

Requirements: Python 3.13+, Node 22+, Chrome 116+; Docker optional. Start PostgreSQL with `docker compose up -d` or use the default local SQLite database. PostgreSQL example credentials are for loopback development only.

From backend/:
```sh
python -m venv .venv
source .venv/bin/activate
pip install -e '.[test]'
export WEBBRIDGE_ADMIN_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')"
export WEBBRIDGE_ALLOW_LOCAL_WS=true
# Optional: export WEBBRIDGE_DATABASE_URL=postgresql+asyncpg://webbridge:local-dev-password@127.0.0.1:5432/webbridge
alembic upgrade head
uvicorn webbridge.app:create_app --factory --host 127.0.0.1 --port 8000 --ws-max-size 16384
```

Keep the generated admin token from your shell (`echo "$WEBBRIDGE_ADMIN_TOKEN"` locally). In dashboard/, run `npm install && npm run dev` and open the printed local URL. Enter the admin token; create a browser client and copy its one-time key. In Chrome, open chrome://extensions, enable Developer mode, Load unpacked, choose extension/. Enter http://127.0.0.1:8000 and the client key in the popup. Refresh the dashboard to see its connection and tab count. Rotate or revoke the client key from the dashboard.

## Tests

From backend/: `pytest`. From dashboard/: `npm install && npm run build`. Browser integration requires a real Chrome session and manual verification.

## Security / deployment limits

This is a local-development foundation, not production-ready. Use HTTPS/WSS, an exact WEBBRIDGE_EXTENSION_ORIGINS allowlist (comma-separated chrome-extension:// IDs), strong admin credentials, and a trusted TLS terminator configured to pass verified scheme information. Disable local WS on public deployments. Serve dashboard build and API behind the same HTTPS origin. Run a single backend worker: connection registry is in memory. Configure rate limits at the gateway before external exposure. Admin token is held in dashboard memory only; full user sessions, RBAC, Redis coordination, audit retention, and rate limiting remain pending. The extension stores its client key in trusted-context Chrome local storage, not a hardware vault.

## Phase status

Implemented foundation: database migration, client key create/rotate/revoke, authenticated WebSocket, heartbeats, reconnect logic, browser extension popup, basic dashboard with manual refresh, and backend tests. Tests are included; do not assume they passed until CI or local execution confirms.

Not yet implemented: browser tab commands, profiles, model builder, action recording/execution, validation, OpenAI-compatible API, SSE, debug center, smart repair, import/export, advanced metrics, permission scopes, and distributed scheduling. See docs/protocol.md for the current wire protocol.
