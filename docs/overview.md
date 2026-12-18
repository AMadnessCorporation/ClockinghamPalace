# Overview

ClockinghamPalace is an open-source, self-hostable table for storyteller-run social deduction games, with pluggable characters, art and rules, and built-in audio (with video planned for V2). It serves groups who want to run storyteller-led hidden-role games on their own host with their own content packs.

## Goals

- Any group can start a host with one command and load its own content packs.
- The hook API expresses every reference behavior — including procedure changes, eyes-open observers, rewritten nominations and hidden votes — with no special cases in the core engine.
- The storyteller is the engine of the game: they decide every piece of information, every effect and every death. The software never adjudicates rules.
- Table layout and interactions follow the official app so experienced players feel at home, while the visual identity is our own.
- V1 targets desktop hosts. V2 runs the same host code on servers, and games behave identically on both.

## Non-goals for V1

- A fully automated storyteller.
- Shipping any official names, official art, fonts or trademarks.
- Native mobile apps. Phones join through the web client.
- Public matchmaking lobby, accounts and multi-node scaling (planned for V2).
- Video. V1 is audio-only; video arrives in V2 through a central media server on server hosts.
- Storyteller-side rule characters (V2). Scripts that include them still import, and the storyteller runs them as notes until V2.

## IP posture

- The repository and default packs contain no official game names, edition names, character names or art. The seed pack keeps familiar ability mechanics under original names and our own visual identity.
- Layout and interaction conventions follow the official app; themes ship with content packs.
- The conformance suite describes reference behaviors by descriptive ids. The seed pack maps to imported official scripts only via one-way SHA-256 hashes of character and type ids. Because hashes of public words are easy to reverse, this keeps official names out of the repo rather than acting as legal protection by itself; get a legal review before a public launch.

## Principles

Every design decision follows these six rules.

1. **Open and run.** Hosting a desktop table costs nothing and needs no API key, account or sign-up. Install the app, start a table and share the link; players only need a browser. Optional features that require money, keys or accounts (TURN relays, Tailscale Funnel, server hosting) are off by default and never prompted during setup. CI's smoke test enforces this on a fresh install.
2. **The project costs nothing to run.** CI uses GitHub's free runners on a public repository, the project runs no relay or server infrastructure, and installers are signed only through free open-source programs.
3. **The storyteller is the engine.** The software is a shared table that records table actions and never adjudicates rules, deaths, effects or wins.
4. **Familiar to players of the official app.** Layout and interactions mirror the official app; the look is original.
5. **No official names anywhere in the repo, and no AI-generated art.** Official game names, abbreviations, official app names, edition names, character names and official type names never appear in code, identifiers, comments, strings, tests, fixtures, docs, file names, branch names or commit messages. Use our words: Innocent, Stranger, Henchman, Boss Monster, the Issues Arising character names, and "the official app" or "official scripts". Compatibility uses SHA-256 hashes, test fixtures with official data are downloaded at test time from `OFFICIAL_ROLES_URL` (never committed), and CI enforces this with `scripts/name-scan.mjs`.
6. **Test-driven, in small chunks.** Write tests first, see them fail, commit them, write the least code to pass, and merge only through green CI.

## Requirements

V1 runs a complete 5–20 player audio game with guided nights and homebrew characters from a desktop host, supporting multiple games in a row at one table.

### Functional

- **Setup:** load a script from a content pack or imported JSON; claim and arrange seats; build the bag by hand; assign characters randomly or manually, then adjust; pick bluffs; distribute characters privately on command.
- **Night:** script night order with holders under each role; manual wakes, signals, tokens, info, grimoire copies and picks; in-app player replies; audience-scoped delivery.
- **Day:** public discussion, private conversations, named rooms, neighbour whispers, nominations, sweeping-clock votes, executions and exiles.
- **Rules engine:** all state changes flow through the engine; hooks can edit procedures, voting and communication policy.
- **Communication policy:** computed from phase, seating, rooms, pack flags and storyteller-granted channels.
- **Roles:** storyteller, co-storyteller, seated player, spectator, and grimoire-access spectator.
- **Content:** packs with characters, hooks, images, rooms and themes; community script JSON import (V1.1).
- **Recovery:** storyteller undo, seamless reconnect, post-game replay, and multi-game tables with pack switching.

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
- **Pack libraries:** per-account packs synced on demand by content hash and executed inside the hook sandbox.
- **Lobby service:** browsable table list by script, language, open seats and phase; server hosts list by default, desktop hosts opt in.
- **Accounts and moderation:** simple sign-in for saved preferences, nicknames, avatars, friends, blocking and reports.
- **Multi-process hosting:** Docker image, Caddy setup script, shared Postgres database, optional S3 file storage, and LiveKit for video (about 42 Mbps egress per 15-player video game).

## Open questions

- Final project visual identity and licence choice (AGPL-3.0 vs MIT/Apache-2.0).
- LiveKit server sizing and cost for V2 video.
- Whether players hear the town square quietly while in a private room by default.
- Whether hooks are TypeScript-only or also support a declarative format for simple characters.
- Whether the hook sandbox ships in V1 or packs are trusted like game mods with a warning until V2.
- Pack distribution via files/URLs only vs a later registry.
- Legal review before public release.
- Spectator audio scaling in audio-only mode (cap listening spectators, host-relay to spectators, or require media-server mode for large audiences).
