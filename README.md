# GrooveMap Graph Explorer

The public-facing graph exploration application for GrooveMap. It serves a static Tailwind/Alpine/D3/Plotly interface and proxies browser requests to the separately deployed `catalog-api`, including streamed natural-language query responses.

This README is for developers and operators who build, run, or deploy the service. To use the
application, read the [user guide](docs/user-guide.md).

![Discography Strata: an artist's credits, masters, and pressings on three planes](docs/screenshots/discography-strata.png)
![Genre Atlas: genres, styles, and landmark masters, with your collection marked](docs/screenshots/genre-atlas.png)

*Discography Strata and the Genre Atlas, drawn from the demo's mock catalog.*

## Try it without catalog-api

`just demo` serves the built page on <http://127.0.0.1:8006> (set `DEMO_PORT` to change it) through the real
application and its `/api` proxy, in front of the mock catalog from `tests/explore_test_app.py`, the one the
end-to-end tests use. Both listen on loopback only and nothing leaves your machine. Search for
"The Placeholder Band" and open Strata, or open Genres for the atlas. The data is invented, and
in the demo any email and password sign in. It needs the tools from the quick start, and nothing else.

```bash
mise install
just setup
just demo
```

To run the whole stack with a real `catalog-api`, use the
[`deployment`](https://github.com/groovemap-music/deployment) repository, which holds the compose
files.

## Quick start

You need [mise](https://mise.jdx.dev/) to install the pinned tools. The example proxies to a
[`catalog-api`](https://github.com/groovemap-music/catalog-api) that must be reachable at
`API_BASE_URL` (default `http://api:8004`).

Run from the checkout:

```bash
mise install
just setup
just web-build                                    # generate the CSS and vendor assets the page needs
API_BASE_URL=http://localhost:8004 PUBLIC_URL=https://explorer.example.org uv run graph-explorer
```

Set `PUBLIC_URL` to the origin people reach your copy at. It goes into the page's link-preview tags;
left unset, a shared link previews as `https://groovemap.music`, and startup logs a warning.

Or run the container image:

```bash
mise install
just image
docker run --rm -p 8006:8006 -p 8007:8007 \
  -e API_BASE_URL=http://host.docker.internal:8004 -e PUBLIC_URL=https://explorer.example.org graph-explorer:local
```

The service logs to `/logs/graph-explorer.log` when that file is writable (as in the container image)
and otherwise logs to the console with one warning. Set `LOG_FILE` to choose another path, or to an
empty value to disable the file sink.

Open <http://localhost:8006>. `GET /health` on that port, and on `8007`, reports that the process
is up. Browser requests under `/api/*` are forwarded to `API_BASE_URL`. Behind a reverse proxy, set
`FORWARDED_ALLOW_IPS` to the proxy's address so `catalog-api` sees each visitor's own address
([Behind a reverse proxy](docs/configuration.md#behind-a-reverse-proxy)). See the
[configuration guide](docs/configuration.md) for every setting.

```mermaid
flowchart LR
    Browser[Web browser] --> Explorer[graph-explorer]
    Explorer --> Static[Static browser UI]
    Explorer --> Proxy[Catalog API proxy]
    Proxy --> Catalog[catalog-api]
```

This project is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). Commercial use is permitted under the AGPL when its terms are followed; [alternative commercial terms may be negotiated](COMMERCIAL-LICENSING.md).

External contributions are temporarily paused until a relicensing-capable contributor agreement is approved. See [CONTRIBUTING.md](CONTRIBUTING.md) before proposing changes.

## Development

Prerequisites are pinned in `.mise.toml`. Python and JavaScript dependencies are committed in `uv.lock` and `explore/package-lock.json`.

```bash
mise install
just setup
just check
```

The repository interface is:

- `just setup` — fetch the publication-hygiene script at the pinned automation revision and install locked Python and Node environments.
- `just web-build` — generate `tailwind.css` and the vendor tree, and check the vendor licenses.
- `just check` — run the authoritative pre-merge gate.
- `just test` / `just js-test` — run Python proxy and JavaScript unit suites.
- `just coverage` — produce Python and JavaScript coverage reports.
- `just secret-scan` — scan Git history and the working tree without running unrelated checks.
- `just hygiene --base origin/main` — run CI's publication-hygiene check (bytecode and home-path leaks) locally; `check` runs it offline.
- `just e2e-setup` / `just e2e` — install and run the Chromium, Firefox, WebKit, iPhone, and iPad browser matrix against the self-contained mock Catalog API, retaining coverage and failure artifacts.
- `just build` — generate CSS and build the wheel/source distribution.
- `just image` — build and inspect the non-root production image.
- `just release-dry-run` — generate checksums, SBOM, notices, and provenance without publishing.
- `just bump-preview` — preview the Conventional Commits version/changelog without changing files.

## Runtime

The [quick start](#quick-start) shows how to run the service from a checkout. The container image
runs the same `graph-explorer` command as a non-root user and provides `/logs` itself, so it writes
the log file there.

The application listens on `8006` and its process health server on `8007`. Authentication and
all catalog data remain owned by `catalog-api`. See the [configuration guide](docs/configuration.md)
for the complete runtime environment and fixed public entry points.

### OpenTelemetry

graph-explorer emits metrics and traces through `groovemap-runtime`'s `common.telemetry` module. Both signals are pushed over OTLP HTTP/protobuf to the same collector and are independent: either can be turned off without affecting the other. Telemetry is entirely optional — with no endpoint configured, or without the `otel`/`otel-http` extras installed, the service starts and behaves exactly as it does with telemetry disabled, and `shutdown_telemetry()` flushes both providers on exit.

#### Metrics

| Metric | Kind, unit | Attributes |
| --- | --- | --- |
| `http.server.request.duration` | histogram, seconds | `http.route` (templated, e.g. `/api/{path:path}`, never a raw path), `http.response.status_code` |
| `http.client.request.duration` | histogram, seconds | `server.address` (`catalog-api`), `http.response.status_code` |
| `groovemap.explore.proxy.duration` | histogram, seconds | `http.route`, `outcome` (`success`, `timeout`, `upstream_error`) |

`groovemap.explore.proxy.duration` is this service's own domain metric. Unlike the outbound HTTP metric — which, because the proxy sends with `stream=True`, only covers the wait for response headers — it always covers the full duration of a proxied request, including a complete Server-Sent-Events stream.

Its bucket boundaries are in seconds: 0.1 ms to 60 s, matching `groovemap-runtime`'s duration histograms, then 150 s and 300 s for slow upstream requests and long streams. A query that hard-codes an `le` value must use one of these. The boundaries are advisory, so a metrics view configured on the SDK overrides them.

#### Runtime metrics

`setup_telemetry()` installs the process view with no code in this repository: `process.cpu.time`, `process.cpu.utilization`, `process.memory.usage`, `process.memory.virtual`, `process.thread.count`, `process.open_file_descriptor.count`, `process.context_switches`, and `cpython.gc.collections`. No `system.*` host metric is collected; a host is scraped once by node-exporter.

The FastAPI lifespan additionally starts `start_event_loop_monitor()`, which samples this loop's scheduling delay into `groovemap.runtime.event_loop.lag` (histogram, seconds, no attributes) once a second. The proxy is I/O-bound, so loop lag is the signal that separates a slow `catalog-api` from a graph-explorer worker that cannot get scheduled. The monitor declines to sample when metrics are not being exported and is cancelled by `shutdown_telemetry()`.

#### Traces

| Span | Name | Kind |
| --- | --- | --- |
| Inbound request | `GET /api/{path:path}` and the other route templates, from the FastAPI instrumentation | `SERVER` |
| Outbound proxy call to `catalog-api` | from the httpx instrumentation | `CLIENT` |

There is no domain span: the service is a proxy, and both spans it produces come from the HTTP instrumentors. The `CLIENT` span is a child of the `SERVER` span, and the proxy client writes `traceparent` onto the outbound request, so a browser request and the `catalog-api` request it triggers appear as one trace. Span names stay low-cardinality because the route is templated; no id, path, query, or free text is ever a span attribute.

#### Configuration

Only standard OpenTelemetry environment variables are read; there is no GrooveMap-specific telemetry configuration:

| Variable | Meaning | Default |
| --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Collector base URL, e.g. `http://otel-collector:4318`. Unset disables export. | unset |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | Metrics-only endpoint override | falls back to `OTEL_EXPORTER_OTLP_ENDPOINT` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | Traces-only endpoint override | falls back to `OTEL_EXPORTER_OTLP_ENDPOINT` |
| `OTEL_METRICS_EXPORTER` | `otlp` or `none` | `otlp` |
| `OTEL_TRACES_EXPORTER` | `otlp` or `none` | `otlp` |
| `OTEL_TRACES_SAMPLER` | Sampler name the SDK understands | `parentbased_traceidratio` |
| `OTEL_TRACES_SAMPLER_ARG` | Sampling ratio for the ratio samplers | `1.0` |
| `OTEL_SDK_DISABLED` | `true` makes the SDK itself a no-op | `false` |
| `OTEL_METRIC_EXPORT_INTERVAL` | Push interval in milliseconds | SDK default |
| `OTEL_SERVICE_NAME` | `service.name`, overriding the `explore` default | `explore` |
| `OTEL_RESOURCE_ATTRIBUTES` | Extra resource attributes, e.g. `service.namespace=groovemap,deployment.environment.name=dev` | empty |

## Media filters

Physical and digital media are filtered by the canonical GrooveMap taxonomy rather than by raw provider format strings. `GET /api/collection/media` supplies the families present in a collection and the mediums under each one, which the gap-analysis pane renders as a multi-select grouped by family: selecting a family covers every medium in it, and an individual medium narrows further. Selections travel to the gap endpoints as repeated `media` parameters, superseding the deprecated `formats` alias.

A release row shows its media as badges grouped by family, each naming the family, the medium, and the quantity when more than one — `Vinyl · 12" vinyl ×2`. Rows that carry no media block still fall back to the provider's raw format strings. Search exposes the same families as a `media` facet with counts; clicking a facet chip filters the query by that family.

## Repository boundary

`contracts/catalog-api/graph-explorer/v1/` is an immutable promoted copy of the producer-owned method/path contract. `scripts/check-contracts.py` verifies its digest and every `/api/*` route referenced by browser JavaScript. No Catalog API source is imported or required in the image build context.

The first-party `groovemap-runtime` dependency is resolved from the public
[`groovemap-music/python-libraries`](https://github.com/groovemap-music/python-libraries)
repository at the full commit pinned in both `pyproject.toml` and `uv.lock`.
`scripts/prepare-runtime-wheel.sh` converts that reviewed source into a local
wheel before the isolated image build; the Docker build never fetches source or
depends on another repository's build context.

Canonical editable branding belongs to the public [`groovemap-music/design`](https://github.com/groovemap-music/design) repository. `explore/static/brand/` contains byte-identical deterministic render outputs promoted from the full design commit recorded in [`source.json`](explore/static/brand/source.json); [`scripts/promote-brand.sh`](scripts/promote-brand.sh) refuses any other source revision or a dirty source tree. The old monorepo raster copies are deliberately not retained. Use of the GrooveMap name and logos is governed separately by the design repository's [trademark-use policy](https://github.com/groovemap-music/design/blob/46763e413dcd326a5b44e68a48b82bb9278b67eb/TRADEMARKS.md).

## Releases

This independently deployable application is versioned from PEP 621 metadata using Commitizen and annotated `v$version` tags. Migration verification does not publish images, packages, tags, or releases. The active release workflow runs only when an explicitly approved `v*` tag is pushed; it then validates the release candidate and publishes the repository-named image to GHCR.

See the [documentation index](docs/README.md) for architecture, configuration, user workflows,
release boundaries, public decisions, and the source-history sanitization gate.
