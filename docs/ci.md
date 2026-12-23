# CI Pipeline and Tooling

CI runs on GitHub Actions at zero cost on a public repository using GitHub's free runners (Linux, macOS, Windows). No payment method is attached to the account.

## Tooling

- **Monorepo:** npm workspaces (`packages/engine`, `packages/host`, `packages/client`)
- **Type checking:** TypeScript (`npm run typecheck`)
- **Lint & format:** Biome (`npm run lint`)
- **Unit & property tests:** Vitest (`npm run test:unit`)
- **Browser functional & visual tests:** Playwright (`npm run test:e2e`; picture comparisons are skipped outside the Playwright Linux image and CI)
- **Pictures in the Playwright Linux image:** `npm run test:screens` through Docker on a developer machine (`-- --update-snapshots` to regenerate)
- **Full local test suite:** `npm test` (runs unit + e2e)

## Workflows

### `.github/workflows/ci.yml`

| Job | Runs on | Trigger | Steps | Required to merge |
| --- | --- | --- | --- | --- |
| `test` | `ubuntu-24.04-arm` inside `mcr.microsoft.com/playwright:v1.66.1-noble` | every PR (`opened`, `synchronize`, `reopened`, `labeled`, `unlabeled`), push to `main`, `v*` tags and by hand (`workflow_dispatch`) | `actions/checkout@v4` (`fetch-depth: 0`), Node 22, `npm ci`, `npx playwright install --with-deps webkit`, `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npx playwright test --reporter=dot,blob,json --project=e2e --grep-invert=@slow --shard=<n>/4` (four shards run as four parallel jobs, each keeping its report and its JSON results as artifacts; `@slow` tests are skipped on pull requests only, and pushes to `main`, version tags and by-hand runs also add the `audio-timing` project), `node scripts/check-tests-changed.mjs` (PRs only), `node scripts/name-scan.mjs` | yes |
| `merge-reports` | `ubuntu-latest` | whenever `test` ran, failed or not | downloads the four shard reports and runs `playwright merge-reports` into one HTML report (`html-report` artifact, with the expected, actual and diff pictures), then `scripts/slow-tests-summary.mjs` reads the four JSON results files and writes the 15 slowest tests and spec files with their times to the GitHub job summary (`results-json` artifact) | no (only fails when the merge itself fails) |
| `smoke` | `macos-latest`, `windows-latest` | pushes of `v*` version tags; `timeout-minutes: 20` | checkout, Node 22, `npm ci`, `npm run build` (later chunks expand this to start the host binary, join via Playwright, claim a seat, restart and verify SQLite recovery) | no (failures become the next chunk) |

### `.github/workflows/baselines.yml`

Runs when a PR gets the label `update-pictures`. Inside the same Playwright Linux image on `ubuntu-24.04-arm`, it checks out the PR branch, runs only the specs that take pictures (`node scripts/screens.mjs --list`) with `--update-snapshots`, commits the pictures to the PR branch and pushes them back, then removes the label. Behaviour failures do not stop the pictures that were taken from being committed. To regenerate pictures locally on a machine with Docker, use `npm run test:screens`; add `-- --update-snapshots` when you intend to update them, and commit the `-linux` pictures in the same PR. Baselines are only created or updated with the engineer's approval.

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

- **Visual baselines:** pictures are made and compared only in the Playwright Linux image, and only `-linux` pictures are kept. On a developer machine with Docker, `npm run test:screens` runs the specs that take pictures in that image with the repo mounted at `/work` and `node_modules` in a Docker volume; add `-- --update-snapshots` to regenerate them. Outside that image and CI, `playwright test` skips picture comparisons and checks behaviour only. CI's `test` job runs on `ubuntu-24.04-arm` inside the image and compares the pictures. The `Baselines` workflow runs when a PR gets the label `update-pictures`, runs only the specs that take pictures with `--update-snapshots`, commits the pictures to the PR branch and removes the label; behaviour failures do not stop it. A chunk that changes `packages/client` regenerates its pictures with `npm run test:screens` and commits them in the same PR. Review changed pictures against the notes in `docs/ui/README.md`. A picture passes when at most 20 pixels differ (`maxDiffPixels: 20`). A `CODEOWNERS` entry requires the engineer's review on the baseline folder so no baseline merges unapproved, and baselines are only created or updated with the engineer's approval.
- **Branch protection on `main`:** pull requests only, `test` job required, rebase merging only (preserving the `test:` commit before the `feat:` commit in history). Dependabot security alerts are enabled.
- **Audio timing in CI:** the `audio-timing` project (`tests/relay-latency.spec.ts`) is not run on every PR or push. CI runs it only on `v*` tags and on a by-hand (`workflow_dispatch`) run; locally, `npx playwright test --project=audio-timing` runs it any time. No nightly runs.
- **Slowest tests and files:** Playwright lists the 15 slowest spec files at the end of each shard's log (`reportSlowTests` in `playwright.config.ts`). Each shard also writes the JSON reporter's file (`PLAYWRIGHT_JSON_OUTPUT_NAME`), and the `merge-reports` job runs `scripts/slow-tests-summary.mjs` on all of them to put the 15 slowest tests and spec files with their times in the GitHub job summary of every run.

## Known CI gotchas already fixed in the repo

1. **Git `safe.directory` inside the Playwright container:** the `test` job runs in `mcr.microsoft.com/playwright:v1.66.1-noble` where the checked-out workspace is owned by a different UID than the container user, causing plain `git` commands to fail with `dubious ownership`. Every script that invokes `git` (`scripts/check-tests-changed.mjs`, `scripts/name-scan.mjs`) must pass `-c safe.directory=*`.
2. **GitHub Actions env vars leaking into unit tests:** `scripts/name-scan.mjs` reads `GITHUB_BASE_REF` and `GITHUB_HEAD_REF` when running in CI. Tests that spawn `scripts/name-scan.mjs` against temporary git repos (`tests/name-scan.test.ts`) must clear or override `GITHUB_BASE_REF`, `GITHUB_HEAD_REF` and `NAME_SCAN_BASE` in the child environment so PR metadata from Actions does not break isolated test cases.
3. **`name-scan.mjs` scans committed `HEAD` state:** it reads tracked files via `git ls-files` and `git show HEAD:<file>`. To catch forbidden terms before committing, either commit on your feature branch and run `node scripts/name-scan.mjs` or scan working-tree files directly before committing.
4. **Build once, never per spec:** Playwright builds all workspaces once in `tests/global-setup.ts` before workers start. Specs must not run `npm run build` in `beforeAll`: concurrent workers overwrite `packages/*/dist` non-atomically and hosts can start from half-written modules. Unit test files run one at a time in Vitest (`fileParallelism: false`) for the same reason.
5. **Wait for rendered state, not a DOM snapshot:** the client re-renders the whole view on table events and some comms updates. Reading computed styles or text through `locator.evaluate` can hit a detached element (empty computed style, 0 opacity) or compare against a later diagnostics refresh. Use web-first assertions (`toHaveCSS`, `toHaveAttribute`, `toHaveText`) or `expect.poll` so checks retry for the expected condition.
