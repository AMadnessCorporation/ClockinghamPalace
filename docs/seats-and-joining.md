# Seats, Joining and Client UI

The client is a React + TypeScript app built with Vite and Zustand. It mirrors the layout and interaction conventions of the official app with an original visual theme supplied by the content pack.

## Joining a table (desktop hosting)

1. **Host starts a table:** the desktop app creates the table, opens the HTTPS tunnel, and opens the host's own browser at a local address with a host token. The host enters a display name, chooses Storyteller or a seat, and gets a Copy button for the join link.
2. **Join link:** tunnel address plus table id, with no password. Pasting the link into Discord or messaging apps shows a link preview with the title and table name. The storyteller can lock the table to new joiners or kick players (with a 10-minute rejoin block).
3. **Join screen:** displays table name, storyteller and script; a required display name field (prefilled if remembered for this address); optional pronouns; and three actions: **Join** (requests mic and starts audio in the same tap), **Join without microphone**, and **Watch as spectator**.
4. **Unique names:** display names are unique at the table, case-insensitively. Taken names show an inline error with no automatic suffixes. Players can rename themselves in Settings, and storytellers can rename anyone.
5. **Claiming a seat:** new joiners start unseated in the town square and can hear everyone there, but are not heard until they claim a seat. Empty seats show chair art and "Seat N, click to claim". Clicking claims the seat immediately (first click wins on contention). Claiming can optionally show a one-line code of conduct to accept (storyteller-configurable). Players can move to another empty seat until seating locks (automatically on Distribute). Storytellers can drag players between seats, add/remove up to 20 seats, shuffle, or seat someone directly.
6. **Reconnecting and reclaiming:** claiming a seat stores the seat token in browser storage for that address, so refreshes return straight to the seat. On a new device or cleared browser, the player clicks their seat and chooses **This is me**; storyteller approval transfers the seat and invalidates the old token.
7. **Late joiners:** after seating locks, newcomers join unseated as spectators. The storyteller can seat them as a Drifter or in place of a departed player.
8. **Co-storytellers:** a storyteller can promote any participant (with confirmation), and co-storytellers can step down to a seat or spectator.

## Board layout

- **Ellipse:** seats sit on an ellipse. Each seat pairs a rounded-square tile on the outer radius with a circular character token (~3/4 tile width) overlapping the inner quarter.
- **Nameplate:** sits on the tile's outer edge (above for top-half seats, below for bottom-half seats), showing mic/camera/deafened icons, display name, and a second line for pronouns or status.
- **Reminders:** spill inward from the token so they never cover faces. Any number of reminders (including dashed, italic custom notes) stack inward with a count badge. Desktop hover fans them out; phone tap opens/closes the stack.
- **Tile and token states:**
  - Amber border = currently talking (used for nothing else on tiles).
  - White outline = hover/selectable target; thicker white outline + check mark = selected.
  - Raised hand = gold hand icon over tile (hand symbol can switch to rock, paper, scissors, thumbs up or thumbs down).
  - Dead = dark shroud over token and desaturated tile; a dead player starts with no token and can vote once, and a white vote token appears on the shroud once that vote has been counted.
  - Dimmed tile = player is in a private conversation, room or storyteller visit (not the town square).
  - Offline = marked on tile; cleared only when the storyteller presses "Clear empty seats" (after 5 minutes offline), never automatically.
- **Hover actions:** hovering another player's token reveals icons to request a private chat or send a whisper.
- **Center:** script emblem, living/total player count (Drifters counted separately), vote count, expected team breakdown (standard reference counts for non-Drifters, never adjusted for setup modifiers, hidden outside 5–15), and phase display with start time. During a vote, the center holds only the two clock hands.
- **Top-left:** one fixed tile per storyteller.
- **Left edge:** Voice tab (requests with countdowns, conversations, rooms), collapsed Players list (all storytellers, players and spectators), and Text tab.
- **Right edge:** Character tab (short list + full sheet with jinxes and house-rule notes) and expandable Night order tab (First night / Other nights, showing true holders for storytellers and personal guesses for players).
- **Personal board:** each player can place private guessed character tokens, reminders and shrouds on any seat.

## Responsive layout and phones

- One table component adapts to available viewport size, not device type.
- Seats, tokens and reminders scale smoothly from 5 to 20 seats (smaller seat counts grow to fill the board).
- At narrow/phone widths, left and right panels collapse into bottom tabs that open one at a time as a sheet over the board. At any width, panels have a hide button leaving a slim restore tab.
- Touch input supports tap for reminders, long-press for seat menus, and swipe up on your own tile to raise a hand/vote (can be toggled off in Settings).
- Phone-specific code is limited to screen wake lock while at a table and a single tap to unlock browser audio.
- Storyteller views target desktop windows; every player screen works at phone width.

## Keyboard shortcuts

Shortcuts match physical keys (layout-independent), fire on key down, are disabled while typing in the text box, and are rebindable and resettable in Settings.

| Key | Action |
| --- | --- |
| `Space` | raise/lower hand or vote; storyteller toggles execution mark during a nomination |
| `Enter` | request private chat or open whisper box |
| `Backspace` | leave current conversation or room |
| `Tab` | move focus into or out of the text box |
| `Esc` | close any popup or cancel grimoire reveal countdown |
| `.` | toggle microphone |
| `D` | deafen |
| `T` | toggle town square / personal token view |
| `N` | storyteller: toggle night/day; player: reopen tonight's night cards until next dusk |
| `R` | storyteller: recall everyone to the town square (gong) |
| `Z` | storyteller: open/manage timer |
| `G` | storyteller: start/cancel grimoire reveal countdown |
| `Q` | open Settings |
| `L` | leave game (with confirmation) |
| `1`, `2`, `5` | storyteller: seats, script/background, characters |
| `1`–`3` (in dialogs) | trigger dialog buttons |

If a vote starts while a player's text box has focus, a prominent warning tells them `Space` is typing rather than voting.

## Settings

`Q` or the gear button opens Settings (dialog on desktop, full screen on phones), persisted per host address in the browser (or per account in V2):

- **Profile:** display name, pronouns, avatar image (V1.1, resized square WebP, SVG rejected).
- **Audio:** mic/speaker selection, mic test, push-to-talk (250 ms release delay), per-person volume (0–200%), mic gain, noise suppression/echo cancellation/auto gain toggles, stereo-to-mono mix, quiet town-square bleed in rooms, notification sounds.
- **Key bindings:** rebind and reset all shortcuts; shortcut reference list.
- **Display:** reduce motion (smaller whisper animations), text size, hand icon style (hand/rock/paper/scissors), touch swipe toggle, Reload button.
- **Storyteller-only tabs:** **Table** (lock table, lock seating, spectator grimoire access Ask/Yes/No, code of conduct toggle, promote co-storytellers, unseat/kick, camera rules), **Game** (voting speed in 0.25 s steps, reveal and pointing countdown lengths), and **Scripts and packs** (V1.1).

## Performance and accessibility

- Mount each seat's media element once; never remount on state changes.
- Use narrow store selectors so a vote tick re-renders the clock, not 20 tiles.
- Position seats with CSS `transform`; animate only `transform` and `opacity`; no `filter`/`backdrop-filter` over live video.
- Load WebP/AVIF theme assets lazily.
- Every action is keyboard-reachable; seats have screen-reader labels (name, alive/dead, hand raised); touch targets are at least 44 px; text contrast is at least 4.5:1; color is never the sole indicator.
