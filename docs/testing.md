# Testing Strategy

The rules engine is complete when a conformance suite of the hardest software behaviors passes with no special cases in the core. Tests verify what the table software does — visibility, channels, procedures, voting, prompts and recovery — never rule adjudication.

## Testing rules

- Engine and host changes: tests first, run and seen failing, committed on their own, then code.
- Interface changes: build first, then a real-click test of what a person does.
- Test at the lowest level that would catch the bug: engine or host unit tests for rules, permissions, replay and what each viewer receives; browser tests only for clicks, layout and the actual media path.
- Browser tests drive the page with real clicks and typing (tests/helpers/table.ts once it exists), never by sending commands.
- Don't repeat a test across sizes, seat counts or audio modes unless the code path differs.
- No fixed waits: wait for a condition or use the fake clock.
- No new screenshot unless the chunk names a key screen.
- The browser suite stays under 5 minutes on CI. A chunk that adds more than 30 seconds of browser time removes as much, or says why it can't.
- Every playtest bug gets a regression test at the lowest level that reproduces it.

The browser suite is kept small on purpose, by these rules: a test that repeats another one's code path at another size, seat count or audio mode is removed rather than added to.

## Conformance suite

Each conformance test is a scenario file specifying seating, characters, scripted storyteller/player actions and expected state, prompts and per-viewer views. Reference behaviors use descriptive ids in the repository:

| Reference behavior | What it stresses |
| --- | --- |
| `eyes-open-minion` | event audiences and night observe channel toggled by the storyteller |
| `grimoire-seeing-minion` | grimoire copy signal to one player |
| `believes-they-are-demon-outsider` | character card sent to a player while reminders mark the truth; storyteller running fake night wakes |
| `storyteller-nominatable-outsider` | procedure changes allowing the storyteller to be nominated |
| `nomination-chain-demon` | replacing the nomination step entirely |
| `day-limited-demon` | counters and a public day limit |
| `group-life-or-death-demon` | inserted public steps with simultaneous player choices |
| `multi-demon-setup` | duplicate characters in the bag |
| `transforming-minion` | replacing a token and showing the player their new character |
| `surviving-dead-demon` | player shown dead on the board who is still woken for night picks |
| `execution-without-death` | storyteller ending a vote without a death |
| `nomination-trigger-townsfolk` | storyteller executing the nominator mid-nomination and ending nominations |
| `vote-weight-drifters` | triple and negative vote multipliers in the tally |
| `dead-only-voting-drifter` | changed threshold and voting eligibility |
| `seat-swapping-drifter` | reordering seats mid-game |

## UI scenarios

Every interaction gets a runnable scenario that opens straight into the target state so visual and behavioral checks take seconds.

- **Seeding a state** (dev/test builds only; release builds have no seed endpoint):
  - hand-written JSON state file (seats, tokens, reminders, shrouds, phase, night cards and answers);
  - list of commands replayed through the real engine; or
  - a saved game log sliced at a sequence number (`npm run scenario -- --from replays/<game>.log --at 412`). Dev builds add **Save as scenario** to the storyteller menu.
- **Determinism:** random draws take a fixed seed, client clocks use a test clock to freeze timers/countdowns/fading messages, and animations (whisper envelopes, hand raises) skip or freeze on their final frame.
- **Table view:** `npm run scenario <name>` starts a host in that state and opens all seats plus the storyteller side by side in one window, with step controls (next, previous, jump, reset) and hot reload.
- **Functional tests:** Playwright opens one browser context per seat and per storyteller (including phone viewports with touch) against a real host process, acting as any participant and asserting what every other context sees.
- **Multi-person tests use the table driver:** any new test that involves more than one person starts with `startTable` from `tests/helpers/table.ts`. It starts a host, opens one browser context per person, joins each through the real join screen and seats the players, then hands back each person with actions that work only through real clicks and typing on the page: claiming and leaving a seat, building the bag, drawing and distributing, opening setup, setting the phase, sending a night card with chosen chips, replying to a night card, requesting, accepting and leaving a private chat, entering a room, nominating, voting and pointing. No action sends a command, a frame or a host request directly, so a test written with it can only pass when the page itself works. `tests/table-driver.spec.ts` exercises every action once. Older specs that still seed the table with direct commands move onto the driver as later chunks touch them; a new test must not add to them.
- **Visual tests:** captures each seat's view at desktop and phone widths and compares against approved baselines with `maxDiffPixels: 20`, so a picture passes when at most 20 pixels differ. Baselines are only created or updated with the engineer's explicit approval, and each new baseline is checked by eye against the notes in `docs/ui/README.md`.
- **Leak checks (run on every scenario):** records every WebSocket message each context receives and fails if any seat receives hidden data outside its audience (another seat's character, someone else's night card, hidden votes, Spectators chat).
- **Audio tests:** Chromium's fake microphone flag runs audio scenarios without real hardware.
- **Audio timing tests:** `tests/relay-latency.spec.ts` runs in its own Playwright project (`audio-timing`) with one worker and holds Playwright's built-in exclusive lock, so it runs only when no other test is running and nothing competes for the machine while its frame-gap limits are measured. CI runs it only on `v*` tags and by hand (`workflow_dispatch`), not on every PR or push; run `npx playwright test --project=audio-timing` locally when changing audio code.
- **Running the browser tests while working:** agents run only the spec files for what they changed (`npx playwright test tests/<name>.spec.ts`) while working, and the full suite once before merging; a spec file that waits for a real host timer takes as long as that timer, so wait for the condition (a phase, a frame, a hidden element) rather than a fixed `waitForTimeout`.
- **Slowest tests:** `reportSlowTests` in `playwright.config.ts` lists the 15 slowest spec files at the end of each run. CI also writes the 15 slowest tests and spec files with their times to the job summary of every run (`scripts/slow-tests-summary.mjs` reads the JSON reporter's files), so the next speed-up has a target. CI splits the spec files into four parallel shards; pull requests skip tests tagged `@slow` and the audio-timing project, while pushes to `main`, version tags and by-hand runs run everything.

### Screenshots in one image

Pictures are made and compared only inside the Playwright Linux image, so fonts and rendering match everywhere. Only `-linux` pictures are kept, stored as `<name>-linux.png`; `npx playwright test` outside that image and outside CI skips picture comparisons and checks behaviour only. On a developer machine with Docker, run `npm run test:screens` to compare pictures: it mounts the repo at `/work` and keeps `node_modules` in a Docker volume, then runs the specs that take pictures inside the same image. Add `-- --update-snapshots` to regenerate them. CI's `test` job runs on `ubuntu-24.04-arm` inside that image and compares the pictures. The `Baselines` workflow runs when a PR gets the label `update-pictures`: it runs only the specs that take pictures with `--update-snapshots`, commits the pictures to the PR branch and removes the label; behaviour failures do not stop it from committing the pictures it took. A chunk that changes `packages/client` regenerates its pictures with `npm run test:screens` and commits them in the same PR. Baselines are only created or updated with the engineer's approval. A picture that differs between two runs is fixed in the test (freeze the clock, mask the value or wait for the element), never by raising the pixel allowance.

### Core scenario catalog

| Scenario | What to check |
| --- | --- |
| `connection-test` | host starts table; second client joins via URL; both hear each other |
| `join-and-claim-seat` | name entry, duplicate name error, claim/move seat, refresh persistence, second-device reclaim |
| `audio-mesh-only-v1` | 5–20 peers on audio-only Opus mesh; no video track negotiated |
| `seat-layout-5-to-20` | 5, 6, 7, 12 and 20 seats, overlapping tokens, reminders, shrouds, raised hands |
| `responsive-sizes` | desktop full, narrow desktop, and phone layouts |
| `bag-assign-distribute` | bag with duplicates, random draw, manual disguise adjustment, hidden until distribution |
| `nomination-vote` | nominate, clock sweep, lock order, ghost vote spent, multiplier reminder, execution mark |
| `hidden-vote` | players see sweep only (no hands/tally); storyteller sees everything |
| `night-wake-info` | wake seat, send info card and pick request; only recipient sees it |
| `grimoire-copy` | edit copy and send; player views read-only and picks; real board unchanged |
| `eyes-open-minion` | observer receives evil wake events while toggled on |
| `pointing-countdown` | live pointing, change/withdraw, countdown and freeze |
| `grimoire-reveal` | cancelled countdown leaks nothing; clockwise reveal; halt and manual reveal |
| `room-switch` | square to room and back; audio routing and switch time |
| `storyteller-visit` | player visits storyteller in a fresh private conversation |
| `whisper-neighbours` | adjacent-only text, envelope animation for others; silent storyteller messages |
| `host-transfer-mid-night` | handoff during open night card with 3 s tunnel delay; voice, tokens and timers survive |
| `host-transfer-rollback` | failed `/health` check aborts transfer with zero disconnects |
| `refresh-after-transfer` | refresh after old host stops lands on new host via service worker cache |
| `multi-game-script-switch` | archive game 1, start game 2 with a new script (M3); seats/audio stay; New game alone keeps the script |
| `reconnect-across-new-game` | offline client reconnects with old game id and receives new game snapshot |
| `reconnect-gap` | client misses events and resyncs cleanly |

## Other test layers

- **Engine property tests:** random legal command sequences never leak hidden data and log replay always reconstructs identical state.
- **Host reliability tests:** transfer, rollback, refresh-after-transfer, disk restart and reconnect gaps.
- **Media tests:** 5–20 Chromium instances with fake mics measuring room-switch latency (<100 ms), upload and CPU.
- **Playtests:** real group sessions; every bug found becomes a failing scenario before fixing.
