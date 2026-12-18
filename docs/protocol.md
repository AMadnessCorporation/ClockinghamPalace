# Protocol and Sync

The host is the sole authority in both desktop and server modes. Clients send commands and receive events projected for their specific viewer. A client never receives hidden data and hides it in the UI.

## Identity and tokens

- When the host creates a table, it generates a table-scoped signing key.
- The storyteller receives a storyteller token; seated players receive a seat token upon claiming a seat; spectators receive a spectator token.
- Tokens are signed with the table's key and bound to `(tableId, seatId, role)` rather than a single game, so they stay valid across New game and host transfers.
- Seat ids and tokens are never broadcast to other clients.
- In V2 video mode, the host also mints each client's media-server token using the seat id as identity and role-scoped grants.
- Desktop hosting has no accounts. Browser storage saves the player's token and preferences keyed by host address (Tailscale Funnel keeps one address across sessions; Cloudflare quick tunnels assign a new address each session).

## Spectator grimoire access

- Spectators can request grimoire access.
- The storyteller controls this via a Table setting: **Ask**, **Yes**, or **No**.
- A spectator using the same browser as a seated player cannot request grimoire access.
- Grimoire access automatically ends when the grimoire reveal begins.

## Messages

All game traffic runs as JSON over WebSocket (a few KB per minute per player).

| Direction | Message | Contents |
| --- | --- | --- |
| client -> host | `command` | command type, payload, `clientMessageId` for idempotency |
| host -> client | `welcome` | viewer role, table id, game id, current sequence number, projected view snapshot |
| host -> client | `event` | sequence number, event projected/redacted for this viewer |
| host -> client | `prompt` | decision required from this viewer, options and optional deadline |
| host -> client | `ack` / `reject` | result of a command, with a rejection reason on error |
| host -> client | `host_handoff` | new host URL, game id, last sequence number |
| host -> client | `new_game` | new game id, pack id, pack manifest hash |
| both | `ping` / `pong` | latency measurement, clock offset estimate, application heartbeat |

### Command categories

- **Player commands:** claim or move seat, raise/lower hand, nominate (if enabled), vote, point, answer a prompt or night card, send whisper, request/accept/decline private chat, join/leave room, request storyteller visit, update profile (name/pronouns).
- **Storyteller commands:** edit bag, assign and distribute characters, place/swap/remove tokens and reminders, wake players, compose and send night cards, send grimoire copy, kill/shroud, execute, open/run/mark/close nominations and votes, run pointing countdowns, start/cancel/halt/resume grimoire reveal, trigger victory reveal, manage timer, manage seats/roles/kicks, undo, start New game.
- **Mesh signaling (audio-only mode):** the host relays WebRTC offers, answers and ICE candidates between peers, and pushes each client its allowed peer list from the communication policy.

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
- Disconnected clients reconnect using jittered exponential backoff.

## Timing

- Votes, timers and countdowns carry authoritative server timestamps.
- Clients estimate clock offset from `ping`/`pong` round trips.
- The vote clock sweeps locally from its start timestamp and per-seat interval (configurable by the storyteller in 0.25-second steps, synced across co-storytellers, applied from the next vote).
- The host is authoritative on when each seat's vote locks.
