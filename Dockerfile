FROM node:22-alpine AS dashboard
WORKDIR /src
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY dashboard/ ./
COPY extension/icons/icon128.png ./public/webbridge-icon.png
RUN npm run build
FROM python:3.13-slim
WORKDIR /app
COPY backend/ /app/
RUN pip install --no-cache-dir .
COPY --from=dashboard /src/dist /app/static
COPY extension /tmp/webbridge-extension
ARG WEBBRIDGE_PUBLIC_URL=http://127.0.0.1:8000/
RUN python -c 'import json,sys,pathlib;pathlib.Path("/tmp/webbridge-extension/defaults.js").write_text("globalThis.WEBBRIDGE_DEFAULT_SERVER = "+json.dumps(sys.argv[1])+";\n")' "$WEBBRIDGE_PUBLIC_URL"
RUN mkdir -p /app/static/downloads && cd /tmp/webbridge-extension && python -m zipfile -c /app/static/downloads/webbridge-extension.zip * && cd /app && rm -rf /tmp/webbridge-extension && mkdir -p /data && chown -R 10001:10001 /data /app
ENV WEBBRIDGE_STATIC_ROOT=/app/static WEBBRIDGE_DATABASE_URL=sqlite+aiosqlite:////data/webbridge.db WEBBRIDGE_ALLOW_LOCAL_WS=false WEBBRIDGE_ROOT_PATH=/webbridge WEBBRIDGE_LISTEN_HOST=0.0.0.0 WEBBRIDGE_FORWARDED_ALLOW_IPS=127.0.0.1,172.17.0.1 PYTHONUNBUFFERED=1
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=4s --start-period=20s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health',timeout=3)"
CMD ["sh","-c","alembic upgrade head && exec uvicorn webbridge.app:create_app --factory --host \"$WEBBRIDGE_LISTEN_HOST\" --port 8000 --proxy-headers --forwarded-allow-ips=\"$WEBBRIDGE_FORWARDED_ALLOW_IPS\" --root-path \"$WEBBRIDGE_ROOT_PATH\" --ws-max-size 1048576"]
