# Chunks and Milestones

Work proceeds one chunk at a time. Each chunk is sized for a single focused session, starts with a written check and failing tests committed first (`test: <chunk> ...`), followed by the minimal implementation (`feat: <chunk> ...`), and merges only after CI passes and Ethan signs off.

Read **only** the docs files and UI screens listed for the active chunk. Reference screens live in `docs/ui/` (see `docs/ui/README.md`).

## Milestones

| # | Milestone | Delivers | Done when | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| M0 | Skeleton | Monorepo (`engine`, `host`, `client`), CI, name scan, rewritten docs, host serving client, dual tunnels with failover, table-ID seat tokens, storyteller role, seat layout, per-pair hybrid audio (free STUN + optional TURN), demo data-only pack, per-seat views, scenario runner and table view. CLI host first (Tauri in M3). | Connection test passes across two networks with audio; 5 seats in table view each see only their own character; `seat-layout-20` renders. | hours | In progress |
| R1 | UI reference | Inventory of official app interface strings, key bindings and storyteller interaction recordings, reviewed and folded into docs before M1/M2 code. | Inventory reviewed and docs updated with settled decisions. | ~1 hour + discussion | Done |
| M1 | Table core | Storyteller operations in five slices (`M1a`–`M1e`), SQLite event log and undo, Issues Arising seed pack. Screens: `storyteller`, `night-card-st`, `night-wake`, `phone-night`, `vote`, `vote-st`, `vote-mid`, `phone-vote`, `pointing`, `grimoire-copy-st`, `grimoire-copy-player`, `reveal`, `victory`. | Full game runnable by hand in table view and all M1 UI scenarios pass. | 2–4 days | Not started |
| M2 | Audio | Transport interface, hybrid audio, WebCodecs relay check, rooms, private conversations, whispers, night audio rules. | `room-switch` and `whisper-neighbours` pass; 15 fake-device browsers switch rooms in under 100 ms. | 1–2 days | Not started |
| M3 | Desktop host | Tauri app, tunnel, two-phase host transfer with rollback, service worker for refreshes, New game with pack switching, restart from disk. | CI produces macOS and Windows installers; cross-network tunnel join works; transfer, rollback, refresh and multi-game scenarios pass; killed host resumes on reopen. | 3–5 days | Not started |
| M4 | First playtest | Real game with Ethan's group on the finished stack. | Full game completes; every issue found becomes a scenario. | 1 session | Not started |
| M5 | Hook API complete | All 15 reference behaviors, procedure/voting/comms hooks, `pack lint`, `pack test`, QuickJS sandbox. | Conformance suite passes with no special cases in core. | 1–2 weeks | Not started |
| M6 | Video (V2) | LiveKit video mode (audio + 240p video) for server hosts. | 15-player video game runs with identical room, whisper and night rules; comms tests pass in both modes. | ~1 week | Not started |
| M7 | 1.0 release | Diagnostics page, replay viewer, docs, Windows SignPath signing, legal review. | Public release. | 1–2 weeks | Not started |

## M0 chunks (Skeleton)

| Chunk | Done when | Tests | Docs to read | Screens | Status |
| --- | --- | --- | --- | --- | --- |
| M0.1 Repo and CI | Monorepo (`engine`, `host`, `client`) builds; `ci.yml` runs `test` on PRs and `smoke` on `main`; `CODEOWNERS` covers baselines. | Passing PR merges; failing PR blocked. | `docs/ci.md`, `docs/overview.md` | — | Done |
| N0 Name scan | `scripts/name-scan.mjs` and `scripts/make-name-hashes.mjs` block forbidden official names in tracked files, paths, commits and branch names. | Unit tests for tokenizer, hash generation, file/path/commit/branch scanning. | `docs/ci.md`, `docs/overview.md` | — | Done |
| D0 Docs rewrite | Spec rewritten into `docs/*.md` in our own words (<2,000 words each, zero official names); `docs/ui/` copied unchanged; `docs/chunks.md` and `docs/ci.md` complete. | `node scripts/name-scan.mjs` passes; Ethan confirms docs read right. | — | `docs/ui/README.md` | Done |
| M0.2 Host serves client | Host CLI starts, serves the client bundle, and a browser renders an empty table. | Functional: page loads and shows the table. | `docs/architecture.md`, `docs/protocol.md` | — | Done |
| M0.3 Tables and tokens | Host creates a table; a browser joins with a unique name and receives a seat or storyteller token surviving refresh. | Unit: token issue and verify; functional: join, refresh, still seated. | `docs/protocol.md`, `docs/seats-and-joining.md` | `join` | Done |
| M0.4 Seats | Players claim and move seats; storyteller adds/removes seats; responsive layouts for 5 to 20 seats. | Scenario: `seat-layout-5-to-20` with visual baselines; functional: two browsers claim seats and see each other. | `docs/seats-and-joining.md`, `docs/testing.md` | `seats`, `phone` | Done |
| M0.5 Per-seat views | Host sends each seat only its own token; storyteller sees all. | Leak check: 5 seats each receive only their own character. | `docs/protocol.md`, `docs/architecture.md`, `docs/testing.md` | — | Done |
| M0.6 Scenario runner | `npm run scenario <name>` opens table view with every seat side by side, seeded from a state file. | Scenario: seeded 5-seat game opens in the exact same state every time. | `docs/testing.md`, `docs/architecture.md` | — | Done |
| M0.7 Tunnel | Host opens a quick tunnel and displays a join link working from another network. | Functional test against local tunnel stand-in; manual phone check on mobile data. | `docs/architecture.md`, `docs/seats-and-joining.md` | — | Done |
| M0.8a Hybrid audio | Per-pair hybrid audio inside the comms module behind one interface: each pair tries direct WebRTC with free public STUN (`stun.cloudflare.com` and Google's) and switches to a host WebSocket relay (Opus via WebCodecs, DTX on, host forwards only to policy-allowed listeners) if the pair fails or is not connected within 10 seconds; relayed pairs show a "relayed" badge on both tiles. | Two Chromium contexts with fake mics hear each other directly; a test-only switch forces a chosen pair to fail, and that pair still hears each other through the relay while other pairs stay direct; a third context outside the room receives no relayed packets; the badge shows on the right tiles. | `docs/audio.md`, `docs/protocol.md` | — | Not started |
| M0.8b Tunnel failover | Host opens a `localhost.run` tunnel beside the Cloudflare quick tunnel and gives clients both addresses; clients fail over between them; when the host opens a replacement tunnel it sends the new address over WebRTC data channels; seat tokens in browser storage are keyed by table ID rather than host address. | Local stand-ins for both tunnels: killing the first stand-in moves clients to the second without losing seats; a replacement address sent over the data channels reconnects clients; a refresh at a new address keeps the seat. | `docs/architecture.md`, `docs/protocol.md`, `docs/audio.md` | — | Not started |
| M0.9 TURN | Optional host-configured TURN inside the comms module (`TURN_URLS` with static credentials, or a Cloudflare Realtime TURN key from which the host mints short-lived credentials per player; keys stay on the host); with TURN set, a failed pair uses TURN before falling back to the WebSocket relay. | With nothing set, clients get only STUN; with `TURN_URLS` set, clients get those servers; with a Cloudflare key set, the host mints credentials from a mocked Cloudflare API and clients get short-lived credentials but never the key; when TURN is set, a forced-failed pair uses TURN before the WebSocket relay. | `docs/audio.md`, `docs/architecture.md`, `docs/protocol.md` | — | Not started |

## M1a chunks (Grimoire)

| Chunk | Done when | Tests | Docs to read | Screens | Status |
| --- | --- | --- | --- | --- | --- |
| M1a.1 Event log and undo | Storyteller actions persist as events in SQLite, board rebuilds from log, and undo reverts the last action. | Unit: rebuild and undo; restart test: kill host and reopen to same board. | `docs/architecture.md`, `docs/storyteller-operations.md` | — | Not started |
| M1a.2 Command list | Every storyteller action goes through one command list with role permission checks. | Unit: player cannot run storyteller commands. | `docs/architecture.md`, `docs/protocol.md` | — | Not started |
| M1a.3 Tokens | Storyteller places, swaps and removes character tokens on seats. | Scenario + visual baselines; leak check. | `docs/storyteller-operations.md`, `docs/packs-and-import.md` | `storyteller` | Not started |
| M1a.4 Reminders | Reminder stacks, `+` slot, custom notes, remove and move; hover fan-out on desktop, tap on phones. | Scenario with 3-reminder stack at desktop and phone widths. | `docs/storyteller-operations.md`, `docs/packs-and-import.md`, `docs/seats-and-joining.md` | `storyteller`, `phone` | Not started |
| M1a.5 Shroud and seat menu | Hover preview, click to shroud for everyone (night shrouds storyteller-only until dawn), click again to remove; full seat menu. | Functional: storyteller shrouds a seat and every context sees it. | `docs/storyteller-operations.md`, `docs/seats-and-joining.md` | `storyteller` | Not started |
| M1a.6 Walkthrough setup | 7-player walkthrough grimoire can be laid out by hand and corrected with undo. | Scenario: `walkthrough-setup` run and signed off by Ethan. | `docs/storyteller-operations.md`, `docs/testing.md` | `storyteller` | Not started |

## M1b–M1e storyteller slices

Detailed chunks for `M1b` onward are broken out once `M1a` is signed off. Play an early group playtest after `M1d` (using the CLI host + external voice) before starting M2.

| Slice | Delivers | Done when | Docs to read | Screens | Status |
| --- | --- | --- | --- | --- | --- |
| M1b Setup | Bag builder, random/manual assignment, separate official vs shown tokens, bluffs, distribution. | 7-player game with Alcoholic and Aristocrat goes from empty bag to distributed tokens. | `docs/storyteller-operations.md`, `docs/packs-and-import.md` | `setup` | Not started |
| M1c Night cards | Waking, shared night card, multi-recipient send, asks/answers, reopening from seat, grimoire copy. | Walkthrough first night runs end to end with two storytellers splitting it. | `docs/night-cards.md`, `docs/protocol.md` | `storyteller`, `night-card-st`, `night-wake`, `phone-night`, `grimoire-copy-st`, `grimoire-copy-player` | Not started |
| M1d Day | Nominations, vote clock sweep, Mark, vote multipliers, hidden votes, exile mode, storyteller timer. | Walkthrough day 1 and day 2 run end to end. | `docs/storyteller-operations.md`, `docs/seats-and-joining.md` | `vote`, `vote-st`, `vote-mid`, `phone-vote` | Not started |
| M1e End | Pointing countdown, cancellable grimoire reveal, victory reveal, New game. | Walkthrough finishes and a second game starts at the same table. | `docs/storyteller-operations.md`, `docs/architecture.md` | `pointing`, `reveal`, `victory` | Not started |

## V1.1 follow-up (after 1.0 MVP)

- **Custom script/pack upload:** Settings -> Scripts and packs (`Use custom pack` via file, pasted JSON or URL), scoped to the current table, data-only (hooks skipped with warning), image download/caching, SHA-256 id resolution and schema checks.
- **Custom avatars:** Settings -> Profile upload, validated/resized square WebP (SVG rejected), scoped to the table and remembered in browser storage by table ID.
- **UI polish:** Follow player, nominee-focus toggle, multi-key bindings, favourite/flippable reminders, colourblind palette, pop-out sheets, per-effect volumes, script JSON export, dead-wake hint.
