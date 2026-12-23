# Seats, Joining and Client UI

The client is a React + TypeScript app built with Vite and Zustand. It follows the layout and interaction conventions in the docs with an original visual theme supplied by the content pack.

## Joining a table (desktop hosting)

1. **Host starts a table:** the desktop app creates the table, opens the HTTPS tunnel, and opens the host's own browser at a local address with a host token. The host enters a display name, chooses Storyteller or a seat, and gets a Copy button for the join link.
2. **Join link:** tunnel address plus table id, with no password. Pasting the link into Discord or messaging apps shows a link preview with the title and table name. The storyteller can lock the table to new joiners or kick players (with a 10-minute rejoin block).
3. **Join screen:** displays table name, storyteller and script; a required display name field (prefilled if remembered for this address); optional pronouns; and two actions: **Join** (requests mic and starts audio in the same tap) and **Join without microphone**. Continuing brings the person to the table without a seat, which makes them a spectator until they claim one.
4. **Unique names:** display names are unique at the table, case-insensitively. Taken names show an inline error with no automatic suffixes. Players can rename themselves in Settings, and storytellers can rename anyone.
5. **Claiming a seat:** new joiners start unseated as spectators in the town square and can hear everyone there, but are not heard until they claim a seat. Empty seats show chair art and "Seat N, click to claim". Clicking claims the seat immediately (first click wins on contention). Claiming can optionally show a one-line code of conduct to accept (storyteller-configurable). Players can move to another empty seat until seating locks (automatically on Distribute). Storytellers can drag players between seats, add/remove up to 20 seats, shuffle, or seat someone directly. Removing a seat takes the highest-numbered seat nobody occupies and shifts every occupied seat above it down by one with its game state (character, reminders, shroud, ghost vote and notes); when every seat is occupied, removal is refused with a message and nothing changes. An open seat that kept game state (character, reminders, shroud, ghost vote, night card history) shows "click to claim" to spectators at any point in the game; whoever claims it becomes that seat's player and sees what that seat's player sees, while the previous player's private texts and conversations do not transfer. A player who leaves their seat becomes a spectator again. Before Distribute characters a seated player can leave their own seat with **Leave seat** on their own tile's menu; after that only the storyteller can unseat them, and the host refuses any other attempt.
6. **Reconnecting and reclaiming:** claiming a seat stores the seat token in browser storage for that address, so refreshes return straight to the seat. On a new device or cleared browser, the player clicks their seat and chooses **This is me**; storyteller approval transfers the seat and invalidates the old token. Someone removed after 2 minutes away who comes back sees the join screen, joins again like anyone new (the same name is allowed), and can claim any open seat, including their old one if it is still open.
7. **Late joiners:** after seating locks, newcomers join unseated as spectators. The storyteller can seat them as a Drifter or in place of a departed player.
8. **Co-storytellers:** a storyteller can promote any participant (with confirmation), and co-storytellers can step down to a seat or spectator.
9. **No friends system:** there is no friend list, friend requests or friend-only access; people join a table through its link.

## Board background and day/night colours

- **Layers:** the board area behind the seats has two stacked layers, day and night, both always present. Each layer's background comes from a theme value per phase so a later chunk can put an image there without changing the code.
- **Defaults:** day = `radial-gradient(ellipse at 50% 50%, #f4ecdb 0%, #e9dfc9 45%, #d6c7a6 100%)`; night = `radial-gradient(ellipse at 50% 50%, #241838 0%, #160f22 55%, #0d0816 100%)`.
- **Fade:** changing phase fades the two layers' opacity over 1 s with an ease-in-out curve. With `prefers-reduced-motion` the switch is instant. Joining, reloading or reconnecting shows the current phase immediately with no fade.
- **Phase mapping:** setup and the day phase use day; night uses night; game over and the grimoire reveal keep the phase the game ended in. Storytellers, players and spectators all see the same phase, and the phone layout uses the same layers.
- **Oval table:** day fill #ddd0b3 and outline #c9b993; night keeps fill #181126 and outline rgba(58, 44, 82, 0.5).
- **On-board day colours:** text and marks drawn directly on the board use day colours with at least 4.5:1 contrast against #f4ecdb: centre phase heading #2a1f3d, sub-lines #5a4a75, empty reminder "+" slots (transparent over the board) and custom-note dashed outlines #73638c, clock-face markings #2a1f3d fill with #5a4a75 ring, and the storyteller name and "Storyteller" labels under the storyteller tiles. Every label drawn directly on the board is checked against the same threshold. (The suggested #7a6a95 measures 4.13:1 against #f4ecdb, so #73638c is used instead.) Side panels, tiles, tokens and their rings, the amber talking border and the white selection outlines keep their colours in both phases; panels, cards and menus floating over the board stay dark.

## Board layout

- **Ellipse:** seats sit on an ellipse. Each seat pairs a rounded-square tile on the outer radius with a circular character token (~3/4 tile width) overlapping the inner quarter.
- **Nameplate:** sits on the tile's outer edge (above for top-half seats, below for bottom-half seats), showing mic/camera/deafened icons, display name, and a second line for pronouns or status.
- **Reminders:** on desktop every reminder is always visible on the board with no hover needed: each seat's reminders form a line inward from its character token, followed by the `+` add slot and count badge, shrinking the tokens as the seat or reminder count grows and continuing as a second row beside the first when a line would reach the centre area; lines never overlap neighbouring seats' lines or tokens, and reminder text stays at least 11px. Each reminder is a small round parchment-faced token about half a character token's diameter showing the source character's two-letter initials (or its image once token art exists) with the reminder text beneath it; custom notes keep their dashed outline and italic text and have no token. On phones reminders stay collapsed and tapping opens the reminder sheet, where each chip shows the source character's two-letter initials in a small circle (the same initials as the character reference) before the text. Global reminders follow the same rules; the reminder picker groups reminders under their character's name.
- **Tile and token states:**
  - Amber border = currently talking (used for nothing else on tiles). Storyteller tiles use the same tile states as seat tiles; only the "Storyteller" label and the lack of a seat number differ.
  - White outline = hover/selectable target; thicker white outline + check mark = selected.
  - Raised hand = gold hand icon over tile (hand symbol can switch to rock, paper, scissors, thumbs up or thumbs down); raised hands and the awake-eye marker clear at dawn, and an open vote at dawn closes with its hands.
  - On the block = badge reading "On the block" on the marked nominee's tile, visible to everyone, until that player is killed or the day ends; a tie marks nobody and shows no badge.
  - Muted = small muted marker on the tile, visible to everyone including the muted person's own tile; the mute state is shared through the host and the marker is distinct from the amber speaking border and the desaturated dead state. Your own tile keeps its usual styling plus the marker.
  - Dead = dark shroud over token and desaturated tile; a dead player starts with no token and can vote once, and a white vote token appears on the shroud once that vote has been counted. Resurrecting takes the shroud off and removes the white token.
  - Amber outline and tint = the player is in a private conversation. Each screen marks the tiles of the players in the conversations that screen can see in the Voice tab, so a storyteller chat marks nothing for players outside it, while storytellers and spectators see it. A player in a room has the dimmed tile (as before) and a small marker naming the room; when they are also in a private conversation the conversation look wins and the marker stays, so the tile still reads as in a room. The amber speaking border is separate and still means talking only.
  - Disconnected = a small icon on the tile (including storyteller tiles; not amber, not desaturation) once the participant has had no open socket for 15 seconds, with or without the tunnel; everyone sees it and it clears as soon as they reconnect. Anyone restored after a host that died without being stopped shows as disconnected straight away instead. Disconnecting changes nothing else at first (seat, tokens, reminders, shroud, votes and night cards stay) and they leave any private conversation. The Users overlay greys the name chips of disconnected people, spectators included. A player, spectator or storyteller who stays disconnected for 2 minutes is removed from the table like Kick but with no rejoin block. A table with no storyteller stays up with players seated and their actions working; a removed storyteller rejoins through the storyteller link with the same name. Host-side outages never remove anyone: while the host is replacing a tunnel, or when more than half of the connected participants drop within the same 15 seconds, the 2-minute removal timers pause and restart only once the tunnels are up and at least half the table has reconnected. Removals and claims are logged events and survive a host restart.
- **Hover actions:** hovering a tile never shows chat or whisper icons or a shroud preview. `Enter` shows a chat bubble and an envelope on every other player's tile, never on the player's own tile (for storytellers: both icons on every player's seat): click the bubble to request a private conversation, or the envelope to open a whisper. Icons on storyteller tiles stay absent for storytellers and spectators. Clicking a tile only opens its menu (or its usual own-seat action); it never changes a shroud. At night players get no chat bubble on other players' tiles and no **Request private chat** in their seat menu, and storytellers keep both. Before the game starts the storyteller's seat menu also offers **Request private chat** and **Message**.
- **Your own tile:** tapping your own tile always opens its own menu, in every phase and mode, including a frozen pointing round and at night. The one exception is pick mode while replying to a night card, when tapping your own seat picks you. The menu offers **Leave seat** (before the game starts only), **Night card** (when you have one) and **Raise hand** / **Lower hand**, which becomes **Vote** / **Withdraw vote** during a nomination and is hidden when you cannot vote. `Space` and the phone swipe still raise and lower a hand.
- **Closing menus:** clicking or tapping anywhere outside an open seat menu or storyteller menu closes it and does nothing else; what was under the click still needs its own click. A storyteller clicks another storyteller's tile (never their own) to open its menu with **Request private chat** and **Message**.
- **Center:** for players and spectators, shows the phase and day or night number (for example `Day 2`), the nominations line when relevant, and the alive and vote counts; unseated spectators during setup see `Pick a seat`. No `Seat N` text is shown in the centre. During a vote, the center holds only the two clock hands.
- **Top-left:** one fixed tile per storyteller drawn by the same tile component as seat tiles, marked with a non-amber outline or name style; amber is used for talking only.
- **Left edge:** Voice tab (requests with countdowns, conversations, rooms) and Text tab; in V2 a Regulars tab is added. The list of who is at the table is not here; it lives in the Users overlay.
- **Right edge:** one tab with a Characters / Night order toggle. Characters is the character reference from the table's script grouped by type (Townsfolk, Outsiders, Minions, Demon, then Drifters), each with its icon, name and ability, scrolling through every type. Night order shows the script's full First night and Other nights order to every role, each name in its character type's colour: for storytellers with true holders, in-play greying and the current step, and for players as a plain list of the same roles with each player's own guessed names under the roles (several per role, visible only to that player) and no in-play, holder or current-step data. A Drifter's token is face up for players, spectators and storytellers after distribution while every other token stays hidden from players and spectators, and a Drifter appears in Night order only while a seat holds it, left out for every role otherwise. A player guesses by tapping another player's token and choosing a character from the picker; the guess appears under that role and as a character token on that player's seat, visible only to that player, and tapping the token again changes or removes it. On phones both become bottom-tab sheets.
- **Users overlay:** opened with `U` or a button, covering the board: the table name with a copy-link button (spectators in a game who have not been granted access also see a "Request grimoire" button next to it), the host connection and its latency in ms, whether the table is locked, then storytellers, players and spectators by name with counts; spectators are listed to every role, players included, and appear only in the Users overlay. Each name chip shows how this viewer's audio reaches that person: a dashed outline when it goes through the host (tooltip and accessible name "Through the host" on hover or long-press) and the normal solid chip when direct (TURN counts as direct); your own chip has no marker, with no label or summary row. Relayed audio shows no badge on tiles and no line in the Voice panel.
- **Personal board:** each player can place private guessed character tokens, reminders and shrouds on any seat. Tapping another player's token opens the character picker to guess their character; the guessed character token on that seat is the only marker, visible only to this player.

## Responsive layout and phones

- One table component adapts to available viewport size, not device type.
- Seats, tokens and reminders scale smoothly from 5 to 20 seats (smaller seat counts grow to fill the board).
- **Phone table ring:** the seat ring is a circle sized to the board's width, centred in the board area, instead of stretching to the board's height. Only when tiles would overlap may it become taller, up to a height of 1.25 times its width (for example at 15 to 20 seats). The spare height stays free above and below the table for bottom sheets such as the vote panel and the night card; the vote clock, the centre text and the reminder slots follow the same centre.
- **Phone storyteller toolbar:** one row only, with the most-used phase action visible (Dawn or Night) and every other action in a More menu, so the board gets the space back. Storytelling controls lives in the More menu and opens the same controls menu as on desktop.
- At narrow/phone widths, left and right panels collapse into bottom tabs that open one at a time as a sheet over the board. On desktop, the left and right panels each have a visible hide button that closes them and a visible restore control that opens them again. Desktop player tiles are larger across 5 to 20 seats and still fit without overlapping.
- Touch input supports tap for reminders, long-press for seat menus, and swipe up on your own tile to raise a hand/vote (can be toggled off in Settings).
- Phone-specific code is limited to screen wake lock while at a table and a single tap to unlock browser audio.
- Storyteller views target desktop windows; every player screen works at phone width.

## Keyboard shortcuts

Shortcuts match physical keys (layout-independent), fire on key down, are disabled while typing in any text field, and are rebindable and resettable in Settings. These are the defaults; waiting chat requests take priority over the storyteller's `1` to `3`.

| Key | Action |
| --- | --- |
| `Space` | raise or lower hand; storyteller: mark the player during a vote |
| `Enter` | open a chat or text message |
| `1`, `2`, `3` | accept waiting chat request 1, 2 or 3 |
| `Backspace` | leave a chat |
| `T` | show the town square |
| `N` | storyteller: toggle the night phase; player: show tonight's night info until the next dusk |
| `C` | character reference |
| `O` | night order |
| `U` | users |
| `Q` | settings |
| `/` | list of shortcuts |
| `Z` | storyteller: set the timer |
| `R` | storyteller: recall everyone (gong) |
| `G` | storyteller: reveal the grimoire (countdown; `G` again or `Esc` cancels) |
| `W` | storyteller: victory reveal |
| `V` | today's nominations only |
| `D` | deafen |
| Full stop | mute mic, or push to talk when that setting is on |
| Comma | toggle camera (V2) |
| `L` | leave the session, with confirmation |
| `F11` | fullscreen |
| `1` to `5` (storyteller, when no chat requests are waiting) | gather players (seats), select edition, read the rules, add a Regular or House Rule (V2), select characters |
| `Tab` | move focus into or out of the text box |
| `Esc` | close any popup |

If a vote starts while a player's text box has focus, a prominent warning tells them `Space` is typing rather than voting.

## Settings

`Q` or the gear button opens Settings (dialog on desktop, full screen on phones), persisted per host address in the browser (or per account in V2):

- **Profile:** display name, pronouns, avatar image (V1.1, resized square WebP, SVG rejected).
- **Audio:** mic/speaker selection, mic test, push-to-talk (250 ms release delay), per-person volume (0–200%), mic gain, noise suppression/echo cancellation/auto gain toggles, stereo-to-mono mix, notification sounds.
- **Key bindings:** rebind and reset all shortcuts; shortcut reference list.
- **Display:** reduce motion (smaller whisper animations), text size, hand icon style (hand/rock/paper/scissors), touch swipe toggle, Reload button.
- **Storyteller-only tabs:** **Table** (lock table, lock seating, code of conduct toggle, promote co-storytellers, unseat/kick, camera rules), **Game** (voting speed in 0.25 s steps, reveal and pointing countdown lengths), and **Scripts** (later: scripts are added through the desktop launcher, never in game).

## Performance and accessibility

- Mount each seat's media element once; never remount on state changes.
- Use narrow store selectors so a vote tick re-renders the clock, not 20 tiles.
- Position seats with CSS `transform`; animate only `transform` and `opacity`; no `filter`/`backdrop-filter` over live video.
- Load WebP/AVIF theme assets lazily.
- Every action is keyboard-reachable; seats have screen-reader labels (name, alive/dead, hand raised); touch targets are at least 44 px; text contrast is at least 4.5:1; color is never the sole indicator.
