# Architecture

`graph-explorer` owns the public browser application and the narrow HTTP proxy that carries its
requests to `catalog-api`. It does not own catalog persistence, ingestion, analytics computation,
deployment topology, or editable brand sources.

```mermaid
flowchart LR
    Browser[Browser]
    subgraph UI[Static browser application]
        Lifecycle[ApplicationLifecycle] --> App[ExploreApp]
        App --> Graph[GraphVisualization]
        Graph --> GraphState[GraphSessionState]
        App --> Users[UserPanes]
        Users --> UserState[UserPaneState]
        App --> Settings[SettingsPane]
        Settings --> SettingsState[SettingsState]
        App --> Client[ApiClient]
        Users --> Client
        Settings --> Client
        Client --> Transport[ApiTransport]
    end
    subgraph Service[Python service]
        Runtime[RuntimeConfig] --> Explorer[FastAPI app]
        Explorer --> Proxy[proxy_transport]
    end
    Browser --> UI
    UI -->|same-origin /api requests| Explorer
    Proxy -->|/api requests| Catalog[catalog-api]
```

## Boundaries

- `explore/static/` is the deployed UI. Its vendor and brand trees are deterministic artifacts
  with checked source and license manifests.
- `explore/explore.py` is the composition root and owns health, process lifecycle, static serving,
  and the `/api/{path:path}` proxy entry point. `runtime_config.py` constructs immutable startup
  settings, while `proxy_transport.py` owns request, timeout, and response-header policy. Only
  `nlq/query` disables the upstream body read timeout; its response-header phase remains bounded.
- `ApplicationLifecycle` owns browser startup and teardown. The graph, personal-pane, and settings
  controllers delegate their mutable state to `GraphSessionState`, `UserPaneState`, and
  `SettingsState`; `ApiClient` delegates fetch/session mechanics to `ApiTransport`.
- `contracts/catalog-api/graph-explorer/v1/` is a promoted producer contract. Validation ensures
  every browser API route remains represented without importing another repository's source.
  The proxy enforces it too: `route_contract.py` loads `routes.json` at startup (the wheel carries
  a byte-identical copy) and the `/api/{path:path}` route answers `404` for any method and path
  pair it does not declare. Each path segment is re-encoded before it is forwarded, so
  `catalog-api` routes on the same segments the contract was checked against.
- The image and wheel are built entirely from this repository plus the exact reviewed
  `python-libraries` commit prepared as a wheel before the isolated image build.

Catalogue identifiers are owned upstream under
[ADR 0011](https://github.com/groovemap-music/design/blob/main/docs/adr/0011-catalog-identifiers-and-manufacturing-credits.md).
The browser sends a barcode, catalogue number, or matrix inscription to `/api/lookup` exactly as
the collector typed it and renders what comes back; which namespaces are addressable and how each
normalizes its value are decided by `catalog-api`, and nothing about that normalization is
reimplemented here. The identifier type labels in `explore/static/js/app.js` are presentation
only, and a type the map has no word for is rendered as the producer named it. Release country is
matched by the producer exactly as the catalog stores it, so the country chips send back the
string they were given.

The media taxonomy is likewise owned upstream. `catalog-api` classifies every release into
canonical media families and mediums, and the browser only renders what the collection media
endpoint and each release's `media` block report — the family label map in
`explore/static/js/media-taxonomy.js` is presentation only, and an unrecognized id falls back to
a humanized form rather than being dropped.

Discography Strata's placement lives in `explore/static/js/strata-layout.js`, a pure module with
no DOM and no three.js, so the renderer only draws what it returns. It reads the strata route
payload through one function, `adaptStrataPayload`, whose comment records the input shape of
`GET /api/explore/strata`, promoted as `explore_strata` in
`contracts/catalog-api/graph-explorer/v1`. When that contract changes, the adapter and its tests
are what to reconcile, not the layout.
`layoutStrata` places credit, master, and release planes on a year axis with an undated strip
and a no-master lane per credit. Its footprint check, not the payload's budget, guarantees that
the view is legible: no hull intrusions, overlaps, or same-plane edge crossings, and every entry
held exactly once on every drill-down page. `explore/__tests__/strata-layout.test.js` checks
these as properties over generated discographies. `explore/static/js/strata-renderer.js` draws
that layout in 3D with three.js and resolves picking; see [Strata renderer](strata-renderer.md).

Authentication and catalog authorization remain `catalog-api` responsibilities. The browser
stores the issued token and sends it through the proxy, but `graph-explorer` does not mint or
interpret that token.

Activity events, consent, and erasure are owned upstream the same way. The browser posts an
outcome against the `impression_id` the API issued and renders the consent, export, and erasure
surfaces, but what is durably written, whether consent permits it, and what an erasure removes
are all decided by `catalog-api` under
[ADR 0010](https://github.com/groovemap-music/design/blob/main/docs/adr/0010-first-party-events-consent-and-deletion.md).
Outcome posts are fire-and-forget and never gate an interaction — see
[Activity events and account data controls](activity-and-account-data.md).

## Promoted and pinned authorities

| Authority | Revision | Local evidence |
| --- | --- | --- |
| `catalog-api` graph-explorer route contract | `af8b22b4dd3590c8957025d3eaaf0119ae5f894a` (`routes.json` SHA-256 `924e3bb3819b9211c1e43405bcf62fc7588f53588307ac1a9f6b2272ede6c688`) | [`contracts/catalog-api/graph-explorer/v1/source.json`](../contracts/catalog-api/graph-explorer/v1/source.json) and [`routes.json`](../contracts/catalog-api/graph-explorer/v1/routes.json) |
| `python-libraries` runtime package | `c440b6f8c23850ab20eb2851d4603cb63a58ce91` | [`pyproject.toml`](../pyproject.toml) and `uv.lock` |
| `design` generated brand assets | `46763e413dcd326a5b44e68a48b82bb9278b67eb` | [`explore/static/brand/source.json`](../explore/static/brand/source.json) |

`scripts/check-contracts.py` verifies the producer digest and checks every literal browser API
route against the promoted route set. A registry entry may carry a `parameters` list beside its
method and path, naming query parameters the producer promised this consumer; the checker
validates the entry's shape and rejects a key it does not understand, so a producer field nobody
here reads is a loud failure rather than an unverified promise. `scripts/check-brand.py` verifies
the source revision and every asset digest. Editable brand sources are never copied here: [`scripts/promote-brand.sh`](../scripts/promote-brand.sh)
accepts only a clean design checkout at the pinned revision and runs the producer renderer in
check mode before replacing the generated asset tree.
