# Testing Strategy

The rules engine is complete when a conformance suite of the hardest software behaviors passes with no special cases in the core. Tests verify what the table software does — visibility, channels, procedures, voting, prompts and recovery — never rule adjudication.

## Conformance suite

Each conformance test is a scenario file specifying seating, characters, scripted storyteller/player actions and expected state, prompts and per-viewer views. Reference behaviors use descriptive ids in the repository:

| Reference behavior | What it stresses |
| --- | --- |
| `eyes-open-henchman` | event audiences and night observe channel toggled by the storyteller |
| `grimoire-seeing-henchman` | grimoire copy signal to one player |
| `believes-they-are-boss-stranger` | official vs shown token; storyteller running fake night wakes |
| `storyteller-nominatable-stranger` | procedure changes allowing the storyteller to be nominated |
| `nomination-chain-boss` | replacing the nomination step entirely |
| `day-limited-boss` | counters and a public day limit |
| `group-life-or-death-boss` | inserted public steps with simultaneous player choices |
| `multi-boss-setup` | duplicate characters in the bag |
| `transforming-henchman` | replacing a token and showing the player their new character |
| `surviving-dead-boss` | player shown dead on the board who is still woken for night picks |
| `execution-without-death` | storyteller ending a vote without a death |
| `nomination-trigger-innocent` | storyteller executing the nominator mid-nomination and ending nominations |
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
- **Visual tests:** captures each seat's view at desktop and phone widths and compares against approved baselines at `maxDiffPixelRatio: 0.01`. Baselines are only created or updated with the engineer's explicit approval, and each new baseline is checked by eye against `docs/ui`.
- **Leak checks (run on every scenario):** records every WebSocket message each context receives and fails if any seat receives hidden data outside its audience (another seat's character, someone else's night card, hidden votes, Spectators chat).
- **Audio tests:** Chromium's fake microphone flag runs audio scenarios without real hardware.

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
| `eyes-open-henchman` | observer receives evil wake events while toggled on |
| `pointing-countdown` | live pointing, change/withdraw, countdown and freeze |
| `grimoire-reveal` | cancelled countdown leaks nothing; clockwise reveal; halt and manual reveal |
| `room-switch` | square to room and back; audio routing and switch time |
| `storyteller-visit` | player visits storyteller in a fresh private conversation |
| `whisper-neighbours` | adjacent-only text, envelope animation for others; silent storyteller messages |
| `host-transfer-mid-night` | handoff during open night card with 3 s tunnel delay; voice, tokens and timers survive |
| `host-transfer-rollback` | failed `/health` check aborts transfer with zero disconnects |
| `refresh-after-transfer` | refresh after old host stops lands on new host via service worker cache |
| `multi-game-pack-switch` | archive game 1, start game 2 with new pack; seats/audio stay; assets hot-swap |
| `reconnect-across-new-game` | offline client reconnects with old game id and receives new game snapshot |
| `reconnect-gap` | client misses events and resyncs cleanly |

## Other test layers

- **Engine property tests:** random legal command sequences never leak hidden data and log replay always reconstructs identical state.
- **Host reliability tests:** transfer, rollback, refresh-after-transfer, disk restart and reconnect gaps.
- **Media tests:** 5–20 Chromium instances with fake mics measuring room-switch latency (<100 ms), upload and CPU.
- **Official import tests:** download official data at test time from `OFFICIAL_ROLES_URL`; never commit the URL or downloaded fixtures.
- **Playtests:** real group sessions; every bug found becomes a failing scenario before fixing.
