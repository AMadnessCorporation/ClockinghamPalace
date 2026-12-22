# CI Pipeline and Tooling

CI runs on GitHub Actions at zero cost on a public repository using GitHub's free runners (Linux, macOS, Windows). No payment method is attached to the account.

## Tooling

- **Monorepo:** npm workspaces (`packages/engine`, `packages/host`, `packages/client`)
- **Type checking:** TypeScript (`npm run typecheck`)
- **Lint & format:** Biome (`npm run lint`)
- **Unit & property tests:** Vitest (`npm run test:unit`)
- **Browser functional & visual tests:** Playwright (`npm run test:e2e`)
- **Full local test suite:** `npm test` (runs unit + e2e)

## Workflows

### `.github/workflows/ci.yml`

| Job | Runs on | Trigger | Steps | Required to merge |
| --- | --- | --- | --- | --- |
| `test` | `ubuntu-latest` inside `mcr.microsoft.com/playwright:v1.66.1-noble` | every PR (`opened`, `synchronize`, `reopened`, `labeled`, `unlabeled`) and push to `main` | `actions/checkout@v4` (`fetch-depth: 0`), Node 22, `npm ci`, `npx playwright install --with-deps webkit`, `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run test:e2e`, `node scripts/check-tests-changed.mjs` (PRs only), `node scripts/name-scan.mjs` | yes |
| `smoke` | `macos-latest`, `windows-latest` | push to `main` | checkout, Node 22, `npm ci`, `npm run build` (later chunks expand this to start the host binary, join via Playwright, claim a seat, restart and verify SQLite recovery) | no (failures become the next chunk) |

### `.github/workflows/baselines.yml`

Manual (`workflow_dispatch`) workflow that regenerates the Linux screenshot baselines (`tests/baselines/<spec>/<name>-linux.png`) inside the same Playwright Linux image as the `test` job and uploads `tests/baselines` as an artifact. GitHub only dispatches workflows that exist on the default branch, so this file must be on `main` before running it on another branch.

### `.github/workflows/desktop.yml`

Runs on pull requests touching desktop packaging, host, client or pack files and by `workflow_dispatch`. One `ubuntu-latest` job with Node 22 runs `npm ci` and `npm run test:desktop` with `DESKTOP_SEA_TEST=1` and `DESKTOP_APP_TEST=1`, building the single executable host, its bundled tunnel program and the Tauri launch window. A second matrix job runs the launch window desktop app tests and sidecar process cleanup tests on Ubuntu, macOS and Windows runners. All jobs set up Rust and cache the `desktop/src-tauri` cargo workspace. A `macos-latest` job runs `npm run test:desktop-macos`, which exercises the updater unit tests, the macOS App Translocation check from a quarantined copy, an update install over an unsigned macOS build, and starting the bundled host from a packaged bundle; it receives the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repository secrets (locally the smoke script generates a throwaway keypair when they are absent).

### `.github/workflows/release.yml`

Runs on `v*` tags, release pull requests and by `workflow_dispatch`, with only tag pushes publishing a release. A matrix job builds `macos-arm64`, `macos-x64`, `windows-x64` and `linux-x64` on free GitHub-hosted runners with Tauri, ad-hoc signing the host, tunnel and app bundle on macOS and signing updater artifacts with the two Tauri signing key secrets. The release build merges the app config with `desktop/tauri.release.conf.json` (`scripts/desktop/release-config.mjs`), keeping any real updater key already in the app config. `scripts/desktop/collect-release.mjs` normalizes each platform's installer and `.sig` to the shared names from `desktop/installers.json`; Windows and Linux installers double as updater artifacts, while macOS also adds the `.app.tar.gz` updater bundle. `scripts/desktop/latest-json.mjs` then builds `latest.json` from all four artifacts. That manifest is uploaded as an artifact on every run, and only tag pushes (`github.event_name == 'push'`) publish a GitHub Release with `gh release create` and `release/*`.

### `.github/workflows/pages.yml`

Publishes the static `site/` download page to GitHub Pages on pushes to `main` (and by hand). It runs `node scripts/check-download-page.mjs` to serve `site/` locally and fail if the page does not answer 200 or has no download button, then uploads `site` with `actions/upload-pages-artifact` and deploys with `actions/deploy-pages`. The workflow asks only for `pages: write` and `id-token: write` (plus read access to contents).

## Enforcement scripts

- **`scripts/check-tests-changed.mjs`:** runs on pull requests and fails if any file under `packages/` changed without changes under `tests/` or `*.test.*` / `*.spec.*`, unless the PR has the `no-test` label.
- **`scripts/name-scan.mjs`:** enforces Principle 4 (no official names anywhere). Normalizes text to lowercase words, hashes every 1–4 word run with SHA-256, and compares against `scripts/name-hashes.json` (`always` across all tracked files, commit messages and branch names; `packOnly` inside packs, fixtures and interface strings). The character type names Townsfolk, Outsiders, Minions and Demon and the five team ids used in script files are allowed and are not in the scan list.
- **`scripts/hash-name.mjs <word>`:** prints the hash of a word or phrase in the same normalized form as `scripts/name-hashes.json`, so a forbidden name can be added to the list by hand.

## Visual baselines and repository settings

- **Visual baselines:** kept per platform. Each picture is stored as `<name>-<platform>.png`, each set is generated and compared on its own platform (font rendering differs between macOS, Linux and Windows), and `npx playwright test` reads and writes only its own platform's files. CI compares the `-linux` files inside the same Playwright Docker image they were made in; the Linux set comes from the `Baselines` workflow: run it by hand on the branch, download the artifact, review the pictures against the notes in `docs/ui/README.md`, and commit the `-linux` files exactly as produced. A chunk that changes `packages/client` regenerates the baselines of the specs it affects in the same PR: its own platform's set locally, and the `-linux` set through the `Baselines` workflow. A picture passes when at most 20 pixels differ (`maxDiffPixels: 20`). A `CODEOWNERS` entry requires the engineer's review on the baseline folder so no baseline merges unapproved.
- **Branch protection on `main`:** pull requests only, `test` job required, rebase merging only (preserving the `test:` commit before the `feat:` commit in history). Dependabot security alerts are enabled.
- **Intentionally left out of CI for now:** the 15-browser audio timing test runs locally during M2 sign-off; no nightly runs.

## Known CI gotchas already fixed in the repo

1. **Git `safe.directory` inside the Playwright container:** the `test` job runs in `mcr.microsoft.com/playwright:v1.66.1-noble` where the checked-out workspace is owned by a different UID than the container user, causing plain `git` commands to fail with `dubious ownership`. Every script that invokes `git` (`scripts/check-tests-changed.mjs`, `scripts/name-scan.mjs`) must pass `-c safe.directory=*`.
2. **GitHub Actions env vars leaking into unit tests:** `scripts/name-scan.mjs` reads `GITHUB_BASE_REF` and `GITHUB_HEAD_REF` when running in CI. Tests that spawn `scripts/name-scan.mjs` against temporary git repos (`tests/name-scan.test.ts`) must clear or override `GITHUB_BASE_REF`, `GITHUB_HEAD_REF` and `NAME_SCAN_BASE` in the child environment so PR metadata from Actions does not break isolated test cases.
3. **`name-scan.mjs` scans committed `HEAD` state:** it reads tracked files via `git ls-files` and `git show HEAD:<file>`. To catch forbidden terms before committing, either commit on your feature branch and run `node scripts/name-scan.mjs` or scan working-tree files directly before committing.
4. **Build once, never per spec:** Playwright builds all workspaces once in `tests/global-setup.ts` before workers start. Specs must not run `npm run build` in `beforeAll`: concurrent workers overwrite `packages/*/dist` non-atomically and hosts can start from half-written modules. Unit test files run one at a time in Vitest (`fileParallelism: false`) for the same reason.
5. **Wait for rendered state, not a DOM snapshot:** the client re-renders the whole view on table events and some comms updates. Reading computed styles or text through `locator.evaluate` can hit a detached element (empty computed style, 0 opacity) or compare against a later diagnostics refresh. Use web-first assertions (`toHaveCSS`, `toHaveAttribute`, `toHaveText`) or `expect.poll` so checks retry for the expected condition.
