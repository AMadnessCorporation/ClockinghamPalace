# Overview

ClockinghamPalace is an open-source, self-hostable table for storyteller-run social deduction games, with pluggable scripts, packs, art and rules, and built-in audio (with video planned for V2). It serves groups who want to run storyteller-led hidden-role games on their own host with their own scripts and content packs.

## Goals

- Any group can start a host with one command and load its own scripts and content packs.
- The hook API expresses every reference behavior — including procedure changes, eyes-open observers, rewritten nominations and hidden votes — with no special cases in the core engine.
- The storyteller is the engine of the game: they decide every piece of information, every effect and every death. The software never adjudicates rules.
- Table layout and interactions follow the docs so experienced players feel at home, while the visual identity is our own.
- V1 targets desktop hosts. V2 runs the same host code on servers, and games behave identically on both.

## Non-goals for V1

- A fully automated storyteller.
- Shipping any official names, official art, fonts or trademarks.
- Native mobile apps. Phones join through the web client.
- Public matchmaking lobby, accounts and multi-node scaling (planned for V2).
- Video. V1 is audio-only; video arrives in V2 through a central media server on server hosts.
- Storyteller-side rule characters (V2). Scripts that include them still import, stay in the library and export (their two format team values are `fabled` and `loric`), but until V2 they never reach a game.

## IP posture

- The repository and its default pack and script contain no official game names, edition names, character names or art. The default content keeps familiar ability mechanics under original names and our own visual identity.
- Layout and interaction conventions follow the docs; themes ship with content packs.
- Scripts use the homebrew script format, and no character stores a hash of another id: an imported script that lists only ids resolves against the host's character library by exact id, then by normalised name. Because hashes of public words are easy to reverse, keeping official names out of the repo is a naming rule rather than legal protection by itself; get a legal review before a public launch.

## Principles

Every design decision follows these six rules.

1. **Open and run.** Hosting a desktop table costs nothing and needs no API key, account or sign-up. Install the app, start a table and share the link; players only need a browser. Optional features that require money, keys or accounts (TURN relays, Tailscale Funnel, server hosting) are off by default and never prompted during setup. CI's smoke test enforces this on a fresh install.
2. **The project costs nothing to run.** CI uses GitHub's free runners on a public repository, the project runs no relay or server infrastructure, and installers are signed only through free open-source programs.
3. **The storyteller is the engine.** The software is a shared table that records table actions and never adjudicates rules, deaths, effects or wins.
4. **Familiar to players.** Layout and interactions follow the docs; the look is original.
5. **No official names anywhere in the repo, and no AI-generated art.** Official game names, abbreviations, the name of any existing app for it, edition names, character names and official type names never appear in code, identifiers, comments, strings, tests, fixtures, docs, file names, branch names or commit messages. Use our words: Townsfolk, Outsiders, Minions, Demon, the Issues Arising character names, and "official scripts". CI enforces this with `scripts/name-scan.mjs`, which compares hashed word runs against a list of forbidden names.
6. **Test-driven, in small chunks.** Write tests first, see them fail, commit them, write the least code to pass, and merge only through green CI.

## Requirements

V1 runs a complete 5–20 player audio game with guided nights and homebrew characters from a desktop host, supporting multiple games in a row at one table.

### Functional

- **Setup:** choose the game's script (a built-in one, or one added through the desktop launcher); claim and arrange seats; build the bag by hand; assign characters randomly or manually, then adjust; pick bluffs; distribute characters privately on command.
- **Night:** script night order with holders under each role; manual wakes, signals, tokens, info, grimoire copies and picks; in-app player replies; audience-scoped delivery.
- **Day:** public discussion, private conversations, named rooms, neighbour whispers, nominations, sweeping-clock votes, executions and exiles.
- **Rules engine:** all state changes flow through the engine; hooks can edit procedures, voting and communication policy.
- **Communication policy:** computed from phase, seating, rooms, pack flags and storyteller-granted channels; rooms follow the same hearing rule as private conversations.
- **Roles:** storyteller, co-storyteller, seated player, spectator, and grimoire-access spectator.
- **Content:** packs with hooks, images, rooms and themes; scripts and a character library in the homebrew script format, added through the desktop launcher (no in-game upload yet).
- **Recovery:** storyteller undo, seamless reconnect, post-game replay, and multi-game tables.

### Non-functional targets

| Area | Target |
| --- | --- |
| Players per game | 5–20 seated, plus spectators |
| Event latency (host to client) | under 150 ms on the same continent |
| Reconnect after drop | back in the game within 3 s |
| Audio | Opus mono voice, room switches under 100 ms |
| Video (V2) | 240p at 15 fps (~200 kbps per stream) via media server |
| Client hardware | 2019-era laptop or recent phone handles 20-player audio |
| Desktop host setup | install and open a game in under 5 minutes |
| Server host setup (V2) | under 15 minutes from a blank VPS with a domain |
| Host transfer | planned transfer invisible to players; failed transfer leaves everyone on old host; restarted host resumes from disk |
| Consistency | identical game behavior on desktop and server hosts |

## V2: lobby and scaling

V2 adds server hosting with simple accounts, video via a central media server, a public lobby, persistent profiles and multi-process scaling. V1 stays account-free and self-hosted, while laying three small foundations so V2 is additive:

- Hosts expose a compact game summary (name, script, seats, phase).
- Seat tokens are minted through one function an account system can replace.
- Storage sits behind three interfaces (events, metadata, files), and games stay independent.

### V2 additions

- **Storyteller-side rule characters:** publicly chosen rule modifiers displayed beside the board.
- **Script and pack libraries:** per-account scripts and packs synced on demand by content hash, with hooks executed inside the hook sandbox.
- **Lobby service:** browsable table list by script, language, open seats and phase; server hosts list by default, desktop hosts opt in.
- **Accounts and moderation:** simple sign-in for saved preferences, nicknames, avatars, blocking and reports.
- **Multi-process hosting:** Docker image, Caddy setup script, shared Postgres database, optional S3 file storage, and LiveKit for video (about 42 Mbps egress per 15-player video game).

## Open questions

- Final project visual identity and licence choice (AGPL-3.0 vs MIT/Apache-2.0).
- LiveKit server sizing and cost for V2 video.
- Whether hooks are TypeScript-only or also support a declarative format for simple characters.
- Whether the hook sandbox ships in V1 or packs are trusted like game mods with a warning until V2.
- Pack distribution via files/URLs only vs a later registry.
- Legal review before public release.
- Spectator audio scaling in audio-only mode (cap listening spectators, host-relay to spectators, or require media-server mode for large audiences).
