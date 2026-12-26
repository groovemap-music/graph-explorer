# Graph Explorer configuration

This page is for operators deploying Graph Explorer. It lists every setting the service reads and
the fixed entry points it exposes.

Deployment owns runtime composition. Graph Explorer reads only the service settings below; it
does not read datastore or catalog credentials.

| Variable | Default | Meaning |
| --- | --- | --- |
| `API_BASE_URL` | `http://api:8004` | Base URL for the separately deployed `catalog-api`. Browser `/api/*` requests are forwarded under this base. |
| `CORS_ORIGINS` | `http://localhost:3000,http://localhost:8003` | Comma-separated browser origin allowlist. Empty or unset uses the two development origins shown. |
| `PUBLIC_URL` | `https://groovemap.music` | Public origin of this deployment. It is written into the page's link-preview tags (`og:url`, `og:image`) so a shared link unfurls with an absolute image URL. No trailing path. |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | Comma-separated addresses or CIDR networks of the reverse proxies allowed to report the visitor's address and scheme, read by Uvicorn. Set it to your proxy's address whenever Graph Explorer runs behind one; see [Behind a reverse proxy](#behind-a-reverse-proxy). |
| `LOG_LEVEL` | `INFO` | Log level for Uvicorn and for `groovemap-runtime`'s structured logger. |
| `ENVIRONMENT` | `development` | Deployment name written as the `environment` field of every structured log record. It does not change verbosity. |
| `LOG_FILE` | `/logs/graph-explorer.log` | Log file path, read by `groovemap-runtime`'s `setup_logging`; overrides the path the service passes. Empty disables the file sink. If the file cannot be opened, the service logs to the console and emits one warning instead of failing. |
| `LOG_FILE_MAX_BYTES` | `104857600` (100 MiB) | Rollover threshold for the log file sink, read by `groovemap-runtime`'s `setup_logging` at handler-construction time. A non-numeric or non-positive override falls back to this default. |
| `LOG_FILE_BACKUP_COUNT` | `5` | Number of rotated log-file backups retained alongside the active file. A non-numeric or non-positive override falls back to this default. |

The main application port (`8006`), process-health port (`8007`), and proxy timeout (150 seconds) are
code-owned constants, not environment variables.

The container image creates `/logs`, so the default file sink works there. Elsewhere, if `/logs` is not
writable the service falls back to console logging; set `LOG_FILE` to a writable path to keep a file.

The service exposes these entry points:

| Entry point | Contract |
| --- | --- |
| `graph-explorer` | Installed console command resolving to `explore.explore:main`. |
| `GET /` | Static browser application and versioned assets. |
| `GET /health` | Main-process health response. |
| `/api/{path:path}` | Same-origin proxy for the operations the promoted Catalog API contract declares (`contracts/catalog-api/graph-explorer/v1/routes.json`). Any other method and path pair gets `404` and never reaches `catalog-api`. |
| `GET :8007/health` | Dedicated process-health server used by the image health check. |

`nlq/query` is the only streaming upstream path. It has no body read deadline so a valid SSE
answer may pause between events, while its response-header phase and every buffered request remain
bounded to 150 seconds.

Telemetry uses the standard OpenTelemetry environment variables listed in the
[README](../README.md#configuration). With no OTLP endpoint configured, telemetry is a no-op and
does not change the proxy or browser contracts.

## Behind a reverse proxy

`catalog-api` sees every browser request with the visitor's address in `x-forwarded-for` and the
scheme they used in `x-forwarded-proto`. Graph Explorer sets both itself from the connection Uvicorn
accepted. It drops every client-sent copy of them, and of `x-forwarded-host`, `x-forwarded-port`,
`x-forwarded-prefix`, `forwarded`, `x-real-ip`, `x-client-ip`, `x-cluster-client-ip`,
`cf-connecting-ip` and `true-client-ip`, so a visitor cannot choose the address or host `catalog-api`
sees.

Behind Traefik, Caddy, nginx or any other reverse proxy, the connection Uvicorn accepts comes from
the proxy. Unless `FORWARDED_ALLOW_IPS` lists that proxy, every visitor reaches `catalog-api` with the
proxy's address, and anything there that limits or logs by address treats them all as one client.
Set `FORWARDED_ALLOW_IPS` to the address, or the network, the proxy connects from, for example the
Docker network the two containers share:

```shell
FORWARDED_ALLOW_IPS=172.18.0.0/16
```

For a connection from a listed address, Uvicorn reads `x-forwarded-for` from the right and takes the
first address that is not listed as the visitor, and takes the scheme from `x-forwarded-proto`. The
proxy must therefore append the address it saw to `x-forwarded-for` (Traefik, Caddy and nginx's
`$proxy_add_x_forwarded_for` all do) and set `x-forwarded-proto`. A connection from any other address
keeps its own address, whatever headers it sends.

Do not set `FORWARDED_ALLOW_IPS=*`. With it, Uvicorn trusts every connection and takes the leftmost
`x-forwarded-for` entry, which the visitor writes, so a visitor can claim any address again. List
only the proxies.
