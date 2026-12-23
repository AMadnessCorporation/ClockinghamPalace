# Architecture, Engine, Storage and Hosting

One host process runs each table and its games, holding full state and event logs. Clients are thin and identical whether the host is a desktop app (V1) or a server (V2). Only the host executes rules and pack hooks so clients never diverge.

In audio-only mode (V1), audio uses per-pair hybrid audio: a direct WebRTC mesh where possible, with a per-pair WebSocket relay fallback (and optional TURN tried first when configured). In video mode (V2), a central media server carries both audio and video. Desktop and server modes differ only in packaging and how players reach the host (tunnel vs domain with HTTPS).

## Rules engine

The engine is a pure TypeScript library: given state and an event, it produces new state, prompts and per-viewer projections. It holds the board, routes private information, runs votes and wakes, and enforces communication policy without ever adjudicating rules.

The event log records concrete table actions (seat/token moves, reminders, kills, executions, night cards, chat, phase changes). It does not store derived rule state such as effect durations, death causes, protection or nomination history.

### Permissions

One engine module, `can(actor, action, state)`, answers whether an actor may do a table action in the current state, returning allowed or a refusal code and message. It covers seats, chats and rooms, night cards, nominations, votes, pointing and setup actions, and never adjudicates rules. The host's handlers and socket ask it before refusing; the client asks it with the viewer's own view to show, hide or disable controls. The command list still says which role may send each command, and payload validation stays in the handlers.

### State model

- **Player:** seat, one character token (the true character), alignment, alive/dead status, ghost vote used, and reminder tokens. A player who believes they are another character is sent that character's card in a night card, while reminder tokens mark the truth.
- **Game:** phase, day number, procedure step list, vote settings, granted channels and loaded rule modules.
- **Statuses:** drunkenness, poison, protection, madness and similar states are reminder tokens placed by the storyteller; the engine displays them without interpreting them.
- **Personal boards:** each player has a private board for guessed tokens, reminders and shrouds. Only that player sees it.

### Procedure as data

Game flow is an ordered list of named steps:

1. **Setup:** bag, seating, assignment, bluffs, distribution.
2. **First night:** dusk, Minion info, Demon info, character wakes in order, dawn.
3. **Day:** deaths announced, discussion, nominations (nominate, defend, vote, tally), execution, end of day.
4. **Other nights:** dusk, character wakes in order, dawn, then back to day.

Hooks can edit this list by inserting steps, replacing or wrapping steps, constraining who may nominate or vote, running counters/clocks, or loading hook modules from the table's pack.

### Hook points

| Hook | Fires when | Typical use |
| --- | --- | --- |
| `night:step` | a wake step runs | what the woken player sees and can pick |
| `procedure` | a phase or step changes | insert, replace or wrap steps; counters |
| `nominate` | a nomination is made | who may nominate or be nominated |
| `vote` | a vote runs | multipliers, hidden votes, threshold, eligibility |
| `event:audience` | any event is emitted | add observers |
| `comms:policy` | permissions are computed | talk, whisper, room, camera and eyes-open rules |
| `hint` | the storyteller acts | non-binding note to the storyteller, never a state change |

### Prompts, audiences and undo

- **Prompts:** the engine validates only answer shape (pick count, optional "not yourself") and delivers the answer to the storyteller. The storyteller decides all information, true or false.
- **Audiences:** every event targets an audience (storyteller, specific players, team, everyone, spectators or grimoire viewers). Hooks may add observers (such as an eyes-open Minion toggled by the storyteller).
- **Communication policy:** one pure function computes who can whisper whom, join rooms, hear whom, see cameras, hear sounds and see metadata. It drives both text routing and media subscriptions.
- **Game end and undo:** the storyteller declares the winner. The engine may hint when the Demon is dead or two living players remain. Undo skips player and spectator actions and targets the most recent storyteller action; it appends a revert marker to the event log and rebuilds state. Random draws are logged so replays are deterministic.

### Base rules defaults

The engine uses a small set of defaults from standard play; the rest is reference for the storyteller:

- **Phases:** start with night, alternating night and day (dusk to dawn).
- **Reference type counts (Townsfolk / Outsiders / Minions / Demon):**
  - 5: 3/0/1/1 · 6: 3/1/1/1 · 7: 5/0/1/1 · 8: 5/1/1/1 · 9: 5/2/1/1
  - 10: 7/0/2/1 · 11: 7/1/2/1 · 12: 7/2/2/1 · 13: 9/0/3/1 · 14: 9/1/3/1 · 15: 9/2/3/1
  - Over 15 players: extra seats are Drifters. Counts are shown for reference only and never enforced.
- **First-night evil info:** standard at 7+ players (Minions learn each other and the Demon; Demon learns Minions and 3 not-in-play good bluffs). Steps stay in the night order at every player count so the storyteller chooses whether to run them.
- **Core mechanics:** character and alignment are independent; dead players get one ghost vote; living players nominate once and can be nominated once per day; votes sweep clockwise from the nominee's left ending on the nominee; execution requires at least half of living players (rounded up) and strictly more than earlier nominees; Drifters join/leave mid-game and are exiled by half of all players (dead included).

### Required table capabilities

Most characters are data-only. To run all standard playstyles without special cases, the table supports: waking any player (alive or dead), storyteller-controlled executions at any time, per-seat vote multipliers and custom thresholds/eligibility, character and yes/no picks, mid-game token swaps and reveals, mid-game seat swaps/adds/removals, and a completely free bag (duplicates and character cards sent through night cards).

## Storage and persistence

- **Desktop (V1):** one SQLite database plus a local folder for packs, built-in scripts, the character library and compressed replays.

### Scripts and the character library

- Packs and scripts are separate: a pack holds `pack.json`, `theme/`, `images/` and `hooks/` and no characters. Characters live in script files in the homebrew script format (see `docs/packs-and-import.md`).
- The host's data folder holds a read-only list of built-in scripts and the character library. For now the desktop launcher is the only way to add scripts and characters; there is no in-game upload.
- The storyteller chooses the game's script in setup, before distribution, and its characters are frozen into the table so later imports cannot change a game in progress. New game keeps the script.
- **Server (V2):** Postgres for events and metadata, plus a folder or S3 for files.
- **Interfaces:** storage hides behind three small interfaces (`events`, `metadata`, `files`) so the engine is backend-agnostic.
- **Tables and games:** a table record holds persistent session state (table id, join address, seats, display names, pronouns, storyteller roles, signing key, allowed origins, rooms). Each game has a game id, the table's pack and frozen script, event log `(game_id, seq, timestamp, type, payload_json, audience_json)` starting at sequence 0, and periodic snapshots (every 200 events).
- **Recovery and archives:** restarts resume from SQLite; a stopped table starts with an empty game and empty seats, keeping its table ID, name and seat count, while a host that died without being stopped resumes its saved game with saved people shown as disconnected straight away. Finished games compress into the replays folder on New game or table stop. Migrations run automatically on startup.

## Hosting

| Aspect | Desktop host (V1) | Server host (V2) |
| --- | --- | --- |
| Package | Tauri app with compiled TypeScript host sidecar | Docker image of the same host |
| Reachability | Dual built-in HTTPS tunnels: Cloudflare quick tunnel plus a `localhost.run` backup, with client failover (or Tailscale Funnel) | Domain with HTTPS via Caddy |
| Storage | Local SQLite file + folders | Postgres container + volume/S3 |
| Media | Per-pair hybrid audio (direct WebRTC, WebSocket relay fallback, optional TURN first) | Same hybrid audio, or LiveKit video |

- **Desktop builds:** GitHub Actions builds universal macOS `.dmg` and Windows x64 `.msi`/`.exe` (Linux best-effort). The host compiles to a standalone binary sidecar (no Node install needed) using built-in SQLite and bundled `cloudflared`. Windows builds use WebView2 and free SignPath Foundation signing; macOS builds are unsigned (approved once via System Settings).
- **Configuration:** `DOMAIN` (server), `ADMIN_PASSWORD` (optional), `VIDEO` (`none` or `livekit`), `MEDIA_PROFILE`, `TURN_URLS` (optional; static credentials for a host's TURN server) or a Cloudflare Realtime TURN key (host mints short-lived credentials per player; keys stay on the host, never sent to clients or committed to the repo; free public STUN is the default), `LIVEKIT_URL`/`KEY`/`SECRET`, `DATA_DIR` (`./data`), `PACKS_DIR` (`./packs`, hot-reloaded).
- **Diagnostics and upgrades:** `/diagnostics` checks host reachability, peer connections, TURN, LiveKit and clock skew in plain language. Desktop apps auto-update; servers upgrade with `docker compose pull && docker compose up -d`.

## Host transfer

Any participant with the desktop app can take over hosting with one button, invisibly to players (1–3 s "Handing off host..." banner, uninterrupted direct mesh voice).

1. **Phase 1 (prepare and verify):** old host sends the table record, latest snapshot, trailing events and token signing key. New host replays state, opens its tunnel and passes a `/health` check over its public URL. Any failure aborts cleanly with zero player impact.
2. **Phase 2 (commit and switch):** old host pauses commands, flushes final events and broadcasts `host_handoff` (new URL, game id, last seq). Clients open a second WebSocket to the new host using existing tokens, catch up, and close the old socket. Timers resume from server timestamps.
3. **Refresh after transfer:** assets load from the current host, a service worker caches the app and remembers the new host, and the old host redirects while still open. If unavailable, the current invite link is always visible in the client.
4. **Tunnel failover:** the host opens a `localhost.run` tunnel beside the Cloudflare quick tunnel and gives clients both addresses; clients fail over between them. When the host opens a replacement tunnel, it sends the new address over the WebRTC data channels. Seat tokens in browser storage are keyed by table ID rather than host address, so switching tunnels or refreshing at a new address keeps the seat.
5. **Host restart:** crashing/reopening resumes from SQLite; clients reconnect automatically when the host opens a replacement tunnel and sends the new address over the WebRTC data channels (Tailscale keeps the URL), and seat tokens keyed by table ID survive the address change.

Transfers work across desktop and server hosts. The new host accepts WebSocket origins listed in the table record, and CSP allows `wss:` connections to other hosts.

## Security and privacy

- **Projection isolation:** clients only receive their own view, preventing accidental UI leaks. (A host inspecting its own machine is an accepted trust model since any participant may host.)
- **Command auth:** table-scoped signed tokens verified against role and seat on every command. The command list says which role may send each command; payload validation stays in the handlers; whether the actor may do the action in the current state is answered by the engine's `can(actor, action, state)` (with a refusal code and message), which the handlers and the socket ask before refusing and the client asks with the viewer's own view to show, hide or disable controls.
- **Pack safety:** hooks run in a QuickJS sandbox (no I/O, memory/CPU caps); pack images are type/size-checked with SVG rejected; strict CSP.
- **Script import:** an import is resolved whole before anything is saved. If any entry cannot be resolved against the character library, the import is rejected, lists the unresolved ids and saves nothing; built-in scripts and characters are never replaced.
- **Privacy:** no accounts required in V1; audio/video is never recorded; logs follow operator retention; private messages fade on player screens.
