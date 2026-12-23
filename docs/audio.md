# Audio and Media

A table runs in one of two media modes:

- **Audio-only mode (V1, and V2 tables without a video server):** Opus mono voice over per-pair hybrid audio: direct WebRTC where possible, with a host WebSocket relay as fallback (~32 kbps per active speaker).
- **Video mode (V2):** audio and 240p video carried through a central media server (LiveKit first), with no mesh connections.

## Comms layer

All comms code — WebRTC, signaling, ICE/STUN/TURN, the hybrid WebSocket relay, data-channel tunnel updates and media devices — lives inside one self-contained comms module behind a single interface.

- **Contained:** peer connections, WebRTC signaling, ICE/STUN/TURN, the WebSocket relay, data-channel tunnel updates, media devices and media-server SDKs are used only inside the comms module. Builds fail if other packages import them directly.
- **Mode-agnostic interface:** the rest of the app joins/leaves, toggles mic and camera, passes who-hears-whom rules, and reads connected/speaking/muted/camera states without knowing whether the mesh or a media server is active.
- **No mode branching:** the comms module reports whether video is available so the UI shows or hides camera controls; no game or UI code branches on transport mode.
- **No game knowledge:** the comms module knows nothing about phases, rooms or characters. The host computes the communication policy and hands the module peer/channel permissions.
- **Cameras across rooms (V2):** cameras keep their on/off state when moving between the town square, private conversations and rooms.
- **Shared test suite:** a fake comms implementation stands in for game and UI tests, and one shared behavioral suite runs against the fake, mesh and media-server implementations.

## Mesh mode (default in V1)

- Every client connects to every other client once at join, with the host relaying WebRTC offers, answers and ICE candidates. Connections stay open for the entire game.
- Each peer sends one audio track and never negotiates video.
- Switching between the town square, rooms and private conversations toggles outgoing tracks (`replaceTrack`) and adjusts per-peer playback volume. Switches complete in tens of milliseconds with no SDP renegotiation.
- **Sender-enforced policy:** clients only transmit audio to peers allowed by the host's communication policy, so unauthorized listeners cannot receive streams from honest peers.
- **Host independence:** direct peer audio does not traverse the host, so a planned host transfer or host restart does not interrupt direct pairs.
- **Zero-config default:** free public STUN (`stun.cloudflare.com` and Google's) works with no account, key or money, so every player can always join.
- **Per-pair hybrid audio:** each pair tries a direct WebRTC connection first. A pair that fails, or is not connected within 10 seconds, switches to a host WebSocket relay: the client encodes Opus via browser WebCodecs with DTX on and sends packets over the existing game WebSocket, and the host forwards them only to policy-allowed listeners (~32 kbps per listener). Other pairs stay direct. The audio route is shown in the Users overlay, not on tiles or in the Voice panel: each name chip has a dashed outline when this viewer's audio to that person goes through the host, the normal solid chip when it is direct (TURN counts as direct), no label or summary row, a tooltip and accessible name "Through the host" on hover or long-press, and no marker on your own chip. M2 verifies WebCodecs Opus support on iPhone Safari and Android Chrome before relying on the relay path.
- **Optional TURN:** a host can configure its own TURN server (`TURN_URLS` with static credentials) or a Cloudflare Realtime TURN key, from which the host mints short-lived credentials for each player. Keys stay on the host: never sent to clients, never written into the repo. Off by default; TURN is on only when the host is started with `--turn` (or a `--turn-url`, `--turn-user` or `--turn-pass` flag), and the project runs no relay. With TURN on, failed pairs use TURN first and the WebSocket relay only if TURN also fails.

### Mesh upload estimates (while speaking)

| Table size | Approximate upload per active speaker |
| --- | --- |
| 10 players | ~0.3 Mbps |
| 15 players | ~0.45 Mbps |
| 20 players | ~0.6 Mbps |

## Central media server (V2)

- One LiveKit room per game carries synchronized audio and video; no mesh connections are created.
- The host mints each client's token and updates subscriptions via the media server's API.
- Player upload stays flat at one stream regardless of table size or spectator count.
- Requires a server with open UDP ports and ~42 Mbps egress per 15-player video game. Because the media server runs independently, host transfers do not interrupt media.

## Media profile and fallbacks

| Setting | Value |
| --- | --- |
| Audio | Opus mono, ~32 kbps active, near-zero in silence (DTX); full echo cancellation (standard when unsupported), noise suppression and auto gain on by default |
| Video (V2) | 320x240 (4:3) at 15 fps, ~200 kbps, cropped with `object-fit: cover` |
| Config | single `MEDIA_PROFILE` host setting |

- Clients monitor connection stats and warn the player when audio quality degrades.
- Players routed through TURN stay audio-only even in V2 video mode to avoid 4x relay bandwidth.
- **Audio controls (Settings and quick keys):** push-to-talk with 250 ms release delay, deafen (`D`, shown on nameplate), mic mute (`.`), per-person volume (0–200%), mic gain, toggles for noise suppression/echo cancellation/auto gain, and automatic stereo-to-mono mixing. The host shares each person's mute state so every screen shows a muted marker on their tile, storytellers and players alike; the marker is distinct from the amber speaking border and the desaturated dead state.

## Rooms and night audio rules

- **Only seated players and storytellers are heard:** unseated players and spectators can hear seated players and storytellers in the same square, room or conversation but are not heard by anyone.
- **Town square:** everyone in the square hears every seated player and storyteller there (and sees cameras in V2).
- **Private conversations and rooms:** rooms follow the same hearing rule as private conversations, and anyone can join a room by clicking it.
- **Night:** dusk ends every private conversation between players, empties rooms, cancels pending requests between players, and turns off cameras (V2). Players remaining in the town square continue to hear each other all night. When a storyteller opens a private voice chat with a player at night, that player leaves the town square until they exit the chat; the storyteller can listen and is heard in the chat. Storytellers can grant additional channels.
- **Privileged listeners:** storytellers and grimoire-access spectators can join any conversation or room without requesting, except a conversation containing only storytellers: its audio is heard only by its members, nobody else can join or listen to it, and dusk ends it.
