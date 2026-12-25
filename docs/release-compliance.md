# Release compliance

No migration or validation command publishes a package, image, tag, release, deployment, or
repository setting. Publication requires an approved annotated version tag and the separately
controlled hosted release workflow.

```mermaid
flowchart TD
    Change[Pull request, main push, schedule, or Dependabot] --> CI[Required shared CI]
    CI --> Tests[Python and JavaScript tests]
    CI --> Browsers[Five-project browser matrix]
    CI --> Policy[Audit, licenses, and secret scans]
    CI --> Artifacts[Wheel and install smoke test]
    CI --> Image[graph-explorer image]
    Tag[Separately approved version tag] --> Release[Shared release workflow]
    Release --> Evidence[Checksums, notices, SBOM, and provenance]
    Release --> Registry[GHCR publication]
```

## Local gates

- `just check` composes the lockfile-backed Ruff checks, contracts, brand and repository policy,
  publication hygiene (the `hygiene` extension, from the automation revision pinned in `ci.yml`),
  the narrow `secret-scan` recipe, type checks, Python and JavaScript tests, deterministic web
  assets, wheel/vendor evidence, installed-wheel smoke tests, dependency-license policy, release
  artifacts, and the non-mutating version preview. A private Node prerequisite performs one
  locked install when JavaScript tests and the web build run in the same invocation.
- `just coverage` writes `coverage.xml` and `explore/coverage/lcov.info` without rebuilding web
  assets. `just build` generates the vendor tree and CSS once, validates its notices, and builds
  the wheel and source distribution; `just artifact-check` verifies that the wheel contains the
  exact vendor, brand, and first-party legal evidence. The release-evidence stage reuses those
  validated distributions instead of rebuilding the same packages inside `just check`.
- `just audit` checks the locked Python and JavaScript environments for known vulnerabilities.
- `just image` builds and inspects the repository-named non-root image with its exact source
  revision, license, repository, legal files, third-party notices, and brand provenance. It also
  runs `just image-themes`: the container is started with no Catalog API and loaded in headless
  Chromium under `prefers-color-scheme` light and dark, and the computed custom properties must be
  the canonical brass (dark) and oxblood (light) tokens with none of the Deep Space, Lagoon, or
  Mint values. Source-level browser tests serve the working tree and cannot see a stale image;
  this one reads the packaged one. Screenshots are written to `test-results/image-themes/`.
  Every declared font face and every stylesheet and script must also load. The page's requests are
  relayed outside Chromium's network stack, because a host interface change (a Docker veth or
  network appearing) otherwise aborts them with `net::ERR_NETWORK_CHANGED`; on Linux the recipe
  proves this by creating a Docker network during a page load.
- `just image-themes-negative` runs the same assertions against the published
  `ghcr.io/groovemap-music/graph-explorer:v0.2.2` image (linux/amd64, still the Deep Space theme)
  and fails unless they fail, which proves the check detects a stale theme. It needs registry
  access, so it is a manual proof and is not part of `just check` or `just image`.
- `just e2e` instruments browser JavaScript, runs Chromium, Firefox, WebKit, iPhone, and iPad
  concurrently, emits per-project and merged LCOV, captures failure artifacts, and restores every
  source file. With `E2E_PROJECT=<project>` set it runs and reports that one project alone.
- `just release-dry-run` creates the wheel, source archive, checksums, notices, SBOM, and
  provenance locally. It does not commit, tag, push, publish, or create a release.

## Concurrent browser projects

`scripts/run-e2e-matrix.sh` runs the five browser projects as concurrent pytest processes. One
after another they took about 45 minutes on a hosted runner (8.5 to 10 minutes each), which is the
whole Required-validation budget. `GROOVEMAP_E2E_JOBS` bounds how many run at once; it defaults to
the CPU count, capped at the five projects. The longest project, Firefox, starts first.

Each project owns everything it writes, so running them side by side changes none of it:

| per project | where |
| --- | --- |
| App server port | a listening socket the session binds and the server inherits |
| Playwright output, videos, failure screenshots and traces | `test-results/<project>/` |
| pytest log | `test-results/<project>/pytest.log` |
| Istanbul coverage fragments | `coverage/e2e/raw/<project>/` |
| pytest cache | `.pytest_cache/e2e-<project>/` |

`explore/scripts/finalize-e2e-coverage.mjs` and the CI browser-coverage mapping read exactly those
directories. The live output prefixes every line with its project. When a project fails, its log is
repeated whole after the run, and the run fails if any project does. An interrupt stops every
project's process tree.

### One project per runner

CI runs with `e2e-matrix: true`, so each browser project has its own runner and its own
"Browser E2E (<project>)" job instead of sharing one runner's CPUs with the other four. The job sets
`E2E_PROJECT` to its project, and both commands it runs honour it:

- `scripts/run-e2e-matrix.sh` runs exactly that project, and exits with status 2 for any name that
  is not one of the five. Unset (or empty), it runs all five, as `just e2e` does locally.
- `explore/scripts/finalize-e2e-coverage.mjs` reads only that project's fragments and writes only
  `coverage/e2e/<project>/lcov.info`. It still fails when the project has no fragments. Unset, it
  requires all five and also writes the merged `coverage/e2e/lcov.info`.

The merged report is a local convenience only. No CI job holds every project's coverage, so
`coverage-files` does not name it, and each project reaches Codecov through its own `e2e-<project>`
flag.

## Browser-context budget

The five browser projects share one pytest process each and one browser per process, and every
E2E test is isolated by its own browser context. WebKit puts a ceiling on how many contexts one
browser process will serve, and the ceiling is on contexts *created*, not contexts still open:
closing a context does not give the budget back.

| measurement | value |
| --- | --- |
| Contexts a WebKit process serves before navigation stops working | 64 |
| Contexts this suite opens per browser process before retiring it | 32 |
| Browser contexts allowed open at once in one session | 8 |
| E2E tests in the matrix today | 188 |

Measured against the WebKit that Playwright 1.62 bundles: the 64th context in a launch is created
without error, but every `page.goto` from it times out while the server keeps answering `/health`
normally. Chromium and Firefox show no comparable ceiling, so the failure only ever appeared on
the `webkit`, `iphone`, and `ipad` projects, and it appeared at whichever test happened to be the
64th rather than at anything to do with that test. Video recording, Playwright tracing, and the
Istanbul coverage instrumentation are not involved; plain contexts that load a page over the
network reproduce it exactly.

`tests/conftest.py` therefore retires the browser process every 32 contexts, at half the ceiling,
so a project can grow well past its 130 tests before anything has to change. Retiring is only safe
while nothing is open on the browser, which holds because the `page` fixture closes its context on
every path out — a failed test, a crashed page, and a context that was never armed.

The eight-context limit is the guard. One context per test means one live context inside a test and none
between tests, so more than a handful open at once is a context that outlived its test. Opening the
ninth fails that test immediately with the node ids of the tests whose contexts are still open, and
session teardown closes any survivor and reports it the same way. Both fail where the leak is still
readable instead of letting the session drift into the engine ceiling and fail somewhere unrelated.
`tests/test_e2e_context_budget.py` covers the schedule and both guards without launching a browser,
so `just check` keeps them honest.

## Firefox WebGL on Linux

Headless Firefox on Linux creates WebGL contexts through GLX, so it needs an X server even though it
opens no window. A hosted Linux runner has no display, and there Firefox refuses every WebGL2
context, so the Discography Strata and Genre Atlas journeys that draw the 3D view fail on the
`firefox` project alone. No Firefox pref or Mesa/EGL variable changes that: `webgl.force-enabled`
only moves the refusal from the launch-time blocklist to context creation.

| Firefox 157 in `mcr.microsoft.com/playwright/python:v1.64.0-noble`, headless | WebGL2 |
| --- | --- |
| no `DISPLAY` | refused |
| no `DISPLAY`, `webgl.force-enabled`, `gfx.x11-egl.force-enabled`, `MOZ_X11_EGL=1`, `EGL_PLATFORM=surfaceless` | refused |
| `DISPLAY` on an Xvfb server | Mesa llvmpipe |

`tests/conftest.py` therefore starts a private Xvfb for the `firefox` project on Linux when there is
no `DISPLAY`, and uses the display it has otherwise. `just e2e-setup` installs Xvfb with the
browsers' system dependencies. When the server cannot be started the session fails instead of
running the journeys against the no-WebGL fallback, which has journeys of its own.
`tests/test_e2e_firefox_display.py` covers the server's lifecycle without launching a browser.

## Automation

The thin CI and release callers pin `groovemap-music/automation` independently, both at release
`v0.1.0`, written as `@<40 lowercase hex> # vX.Y.Z` so Dependabot can move each pin and its comment
together (currently `8e00573c94eac5e4f9a5cad6b989b51f6572fde5`). That revision provides the `platforms` input, attests the
image index, and annotates the index with the platform images' description labels. The release
caller sets `platforms: linux/amd64,linux/arm64`, so a version tag publishes one multi-platform
image index: each platform builds on a native runner (`ubuntu-24.04-arm` for arm64, with no
emulation) and is attested, as is the index. Those native image jobs run only `just setup` and
`just prepare-runtime-wheel` before the Docker build, not the release command, so every input the
Dockerfile copies must come from tracked source, from the Docker build itself, or from
`just prepare-runtime-wheel`. CI runs for pushes to `main`, ordinary and
Dependabot-authored pull requests, manual dispatches, and two weekly full/security schedules.
Every pull request uses one required job graph; there is no actor-specific skip or reduced
fallback. Hosted browser work remains split across `e2e-setup`, `e2e-instrument`, `e2e-run`, and
`e2e-post`, preserving system setup, per-project results, failure artifacts, coverage finalization,
and source restoration as distinct reusable-workflow capabilities.

The pinned `python-libraries` revision is fetched from its public repository, so neither caller
requests private-library credentials. `CODECOV_TOKEN` is the only secret CI maps, explicitly
rather than through `secrets: inherit`, and uploads fail closed. Infrastructure provides it to
ordinary Actions and Dependabot under the same name.

### Automation pin guard

`scripts/verify-automation-pin.py` checks that each pin is the release its comment names: the SHA must
be the commit that `refs/tags/vX.Y.Z` peels to in `groovemap-music/automation` itself
(`git ls-remote` on that repository's tag and peeled-tag refs). The SHA is never resolved on its own,
because GitHub also resolves commits that exist only in forks. Parsing fails closed: a line naming the
repository that is not exactly the pin shape, a backslash, a carriage return or other control or
line-separator character, and quoted, flow or anchored `uses:` syntax in a workflow are all errors.

- `just hygiene --fetch` (run by `just setup`) verifies every pin against the remote tags, then fetches
  exactly the verified `reusable-ci.yml` SHA. A cached hygiene script is trusted only with the marker a
  verified fetch writes. `just check` stays offline: it validates the pin shape and reads the cache.
- The `Automation pin` job in `ci.yml` runs the same verifier on every pin. It is a plain job beside
  the reusable `required` job, with `contents: read`, no secrets, `actions/checkout` pinned to a full
  SHA with `persist-credentials: false`, and the runner's own `python3`. Nothing passes through
  `setup-command` or `check-command`.
- `.github/CODEOWNERS` names `.github/workflows/` and the verifier explicitly, although the catch-all
  entry already covers them.
- **Repository ruleset (operator action):** add `Automation pin` to the required status checks next to
  the reusable CI checks. Until then the job reports but cannot block a merge.
- The repository tests check the pin shape only; `tests/test_verify_automation_pin.py` covers the
  verifier on recorded `ls-remote` output without the network.

## Historical planning privacy

Raw migration plans are preserved in private `planning-archive`, removed from the current tree,
and rehearsed for removal from every reachable historical object. The filtered clone is the only
permissible rewrite target. Replacing the private remote from that clone and making the repository
public are separate operator-approved actions; neither is performed by repository validation.
