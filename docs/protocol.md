# Protocol and Sync

The host is the sole authority in both desktop and server modes. Clients send commands and receive events projected for their specific viewer. A client never receives hidden data and hides it in the UI.

## Identity and tokens

- When the host creates a table, it generates a table-scoped signing key.
- The storyteller receives a storyteller token; everyone else receives a player token (a player without a seat is a spectator).
- Tokens are signed with the table's key and bound to `(tableId, seatId, role)` rather than a single game, so they stay valid across New game and host transfers.
- Seat ids and tokens are never broadcast to other clients.
- In V2 video mode, the host also mints each client's media-server token using the seat id as identity and role-scoped grants.
- Desktop hosting has no accounts. Browser storage saves the player's token and preferences keyed by table ID, not host address, so tunnel failover or refreshing at a replacement address keeps the seat.

## Spectator grimoire access

- While a game is in progress, a spectator can ask for the grimoire with **Request grimoire** in the Users overlay, next to Copy link.
- The request reaches storytellers like a chat request, with Accept and Decline and no countdown; it stays until a storyteller answers. Requests are held in host memory.
- Accept gives that spectator read-only grimoire access until the game ends; the grimoire reveal also ends it. Decline removes the request without granting access.
- After the game ends the spectator asks again for the next game.
- A spectator using the same browser as a seated player cannot request grimoire access.

## Messages

Game and signaling traffic runs as JSON over WebSocket (a few KB per minute per player). Relayed audio uses binary Opus frames over WebSocket (WebCodecs, DTX on), and replacement tunnel addresses are sent over WebRTC data channels.

| Direction | Message | Contents |
| --- | --- | --- |
| client -> host | `command` | command type, payload, `clientMessageId` for idempotency |
| host -> client | `welcome` | viewer role, table id, game id, current sequence number, projected view snapshot, both tunnel addresses (Cloudflare and `localhost.run`), ICE servers (free public STUN by default, or TURN servers / short-lived host-minted TURN credentials when configured; never the host's TURN key) |
| host -> client | `event` | sequence number, event projected/redacted for this viewer |
| host -> client | `prompt` | decision required from this viewer, options and optional deadline |
| host -> client | `ack` / `reject` | result of a command, with a rejection reason on error |
| host -> client | `host_handoff` | new host URL, game id, last sequence number |
| host <-> client | WebRTC signaling | offers, answers and ICE candidates relayed by the host; allowed peer lists; relayed Opus packets (WebCodecs, DTX on) forwarded by the host only to policy-allowed listeners |
| host -> client | tunnel address update | replacement tunnel address sent over the WebRTC data channels |
| host -> client | `new_game` | new game id, pack id, pack manifest hash |
| both | `ping` / `pong` | latency measurement, clock offset estimate, application heartbeat |

### Command categories

- **Player commands:** claim or move seat, raise/lower hand, ask to nominate by day (if enabled), vote, point, answer a prompt or night card, send whisper, request/accept/decline private chat, join/leave room, request storyteller visit, update profile (name/pronouns).
- **Storyteller commands:** choose the script before distribution, edit bag, assign and distribute characters, place/swap/remove tokens and reminders, wake players, compose and send night cards, send grimoire copy, kill/shroud, execute, open/run/mark/close nominations and votes, confirm or reject nomination requests, run pointing countdowns, start/cancel/halt/resume grimoire reveal, trigger victory reveal, manage timer, manage seats/roles/kicks, undo, start New game.
- **Comms (audio-only mode):** the host provides both tunnel addresses and ICE server configuration (free public STUN by default, or TURN servers / short-lived host-minted credentials when configured, never the host's TURN key), relays WebRTC offers, answers and ICE candidates between peers, and pushes each client its allowed peer list from the communication policy. When a pair falls back to relay, clients send Opus packets (WebCodecs, DTX on) over the WebSocket and the host forwards them only to policy-allowed listeners. Replacement tunnel addresses are sent over the WebRTC data channels.

## Per-viewer projection

- Every event in the log has an explicit audience.
- When emitting an event, the host sends:
  - the full payload to members of its audience,
  - a redacted public form to other viewers when a public side-effect occurred (for example, "a whisper was sent from seat A to seat B, length 120" without the text), or
  - nothing at all to viewers outside the audience (for example, Spectator chat events are never sent to seated players, alive or dead).
- The snapshot inside `welcome` is constructed by the exact same projection function as live events.

## Ordering and reconnect

- Every game has a single monotonically increasing sequence number starting at `0`.
- Clients apply events strictly in sequence order and request a resync if they detect a gap.
- On reconnect, the client sends its `gameId` and last applied sequence number:
  - If `gameId` matches the active game and the gap is small, the host replays that viewer's projected events since that sequence number.
  - If the gap is large, or if a new game has started in the meantime, the host sends a fresh `welcome` snapshot for the current game.
- Client and host exchange an application heartbeat (`ping`/`pong`) every 20–30 seconds.
- Disconnected clients reconnect using jittered exponential backoff, failing over between the two tunnel addresses (or to a replacement address sent over the WebRTC data channels) without losing seats, resuming via `gameId` and last applied sequence number.

## Timing

- Votes, timers and countdowns carry authoritative server timestamps.
- Clients estimate clock offset from `ping`/`pong` round trips.
- The vote clock sweeps locally from its start timestamp and per-seat interval (configurable by the storyteller in 0.25-second steps, synced across co-storytellers, applied from the next vote).
- The host is authoritative on when each seat's vote locks.
