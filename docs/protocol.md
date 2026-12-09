# Browser protocol v0.1

Endpoint: /ws/browser. Public transport requires WSS and an explicitly allowed extension origin. Development WS is allowed only with WEBBRIDGE_ALLOW_LOCAL_WS=true and a loopback peer; do not enable this behind a public proxy.

The extension sends {"type":"auth","key":"<client key>","extension_version":"0.1.0","browser_version":"..."} within 10 seconds. The server responds {"type":"auth_ok","client_id":"...","client_name":"...","heartbeat_interval":15}. The extension sends {"type":"heartbeat","tab_count":0} every 15 seconds; server responds {"type":"heartbeat_ack"}. Heartbeat timeout is 45 seconds. No website data is sent. 4001 means replaced connection, 4003 means rejected or revoked credentials, 1008 means protocol or policy violation. No remote browser commands are available yet.

Authentication keys are high-entropy random secrets stored as SHA-256 digests on the server. Chrome local storage is restricted to trusted extension contexts; it is not an OS-backed vault. Use a dedicated Chrome profile on trusted devices.
