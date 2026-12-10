# Docker installation and deployment

The Dockerfile builds the React dashboard in a Node 22 stage, installs the Python 3.13 backend, bundles the extension ZIP, and runs migrations before startup. The application uses UID 10001 and SQLite in `/data` by default.

## Remote installation (recommended)

Follow the [README quick start](../README.md#installation). Configure a real HTTPS domain in `server.env`, and use the [Nginx location example](../deploy/nginx.example.conf) inside an existing TLS server block. The proxy must strip the `/webbridge/` prefix, pass the HTTPS scheme and support WebSocket upgrades and SSE without buffering. The default trusted forwarded peers are loopback and Docker's default bridge gateway, 172.17.0.1. If your topology differs, set `WEBBRIDGE_FORWARDED_ALLOW_IPS` to the actual trusted proxy addresses; never use a wildcard on an exposed service.

The Compose service binds to 127.0.0.1 on the host. Change `WEBBRIDGE_PORT` in server.env and the proxy upstream together if necessary.

```bash
docker compose --env-file server.env config --quiet
docker compose --env-file server.env up -d --build webbridge
docker compose --env-file server.env logs -f webbridge
curl -fsS https://YOUR_HOST/webbridge/health
```

Do not publish the backend port directly to the internet. Keep server.env private.

## Manual image build and run

From the repository root, create server.env as described in the README and configure your public URL.

```bash
docker build --build-arg WEBBRIDGE_PUBLIC_URL=https://YOUR_HOST/webbridge/ -t webbridge:local .
docker volume create webbridge-data
docker run -d --name webbridge --restart unless-stopped \
  --env-file server.env \
  -p 127.0.0.1:19497:8000 \
  -v webbridge-data:/data \
  --security-opt no-new-privileges --cap-drop ALL \
  webbridge:local
```

Alternatively use a host directory instead of the volume. Create it with ownership 10001:10001 and mode 700 before mounting:

```bash
mkdir -p runtime-data
sudo chown 10001:10001 runtime-data
sudo chmod 700 runtime-data
# Replace -v webbridge-data:/data with -v "$PWD/runtime-data:/data".
```

## Local Linux evaluation without HTTPS

For a browser on the same Linux machine as Docker, host networking preserves the actual loopback peer required by the local WebSocket authorization check. This mode is for local evaluation only; it is not the remote deployment setup.

```bash
docker build --build-arg WEBBRIDGE_PUBLIC_URL=http://127.0.0.1:8000/ -t webbridge:local-test .
docker volume create webbridge-local-test-data
docker run -d --name webbridge-local-test --network host \
  --env-file server.env \
  -e WEBBRIDGE_ALLOW_LOCAL_WS=true \
  -e WEBBRIDGE_LISTEN_HOST=127.0.0.1 \
  -e WEBBRIDGE_ROOT_PATH= \
  -v webbridge-local-test-data:/data \
  --security-opt no-new-privileges --cap-drop ALL \
  webbridge:local-test
```

Open http://127.0.0.1:8000/. The port must be free. Do not expose this mode remotely; use the HTTPS setup for remote Chrome clients. Host networking support differs on Docker Desktop; use the remote-style TLS deployment or native development setup if unavailable.

## Build the extension separately

The Docker image contains a ZIP with its public default server URL configured. To package source locally without changing the source folder:

```bash
mkdir -p dist
(cd extension && python3 -m zipfile -c ../dist/webbridge-extension.zip *)
```

The source defaults to loopback; configure the server address in the extension popup.

## Upgrades and backups

- Preserve the original server.env and persistent data volume.
- Back up the entire /data volume with the service stopped or drained and stopped; SQLite and its journal files must remain consistent.
- For a manual restart of the same running image, use `scripts/graceful-restart <container>` where available.
- For a new image, schedule a maintenance window, drain active operations using the authenticated maintenance API, then recreate the container with the same environment and volume. A normal Compose recreate by itself does not drain requests.
- After confirming the backup and maintenance gate, run `docker compose --env-file server.env up -d --build webbridge`, verify health, and update the browser extension in its original folder.
- Never run `docker compose down -v` unless intentionally deleting all data.

The optional PostgreSQL Compose service is a development profile, not a replacement for the default SQLite runtime. Start it with `docker compose --env-file server.env --profile dev up -d postgres` for native backend development; use a separate database configuration and credentials.

## Environment variables

| Name | Purpose |
| --- | --- |
| WEBBRIDGE_ADMIN_TOKEN | Persistent administrator secret, at least 32 characters |
| WEBBRIDGE_PUBLIC_URL | Build-time extension default URL |
| WEBBRIDGE_EXTENSION_ORIGINS | Comma-separated allowed extension origins |
| WEBBRIDGE_DATABASE_URL | Database URL; image defaults to SQLite in /data |
| WEBBRIDGE_ROOT_PATH | Proxy prefix, /webbridge by default; empty for local root |
| WEBBRIDGE_LISTEN_HOST | Container listen host, default 0.0.0.0 |
| WEBBRIDGE_FORWARDED_ALLOW_IPS | Trusted proxy peers only |
| WEBBRIDGE_ALLOW_LOCAL_WS | False for remote deployments; true for loopback evaluation |
| WEBBRIDGE_PORT | Host loopback port used by Compose, default 19497 |
