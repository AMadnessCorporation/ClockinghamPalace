# Storyteller Operations

Storytellers run the game through manual table operations. The software never adjudicates rules and never blocks an unusual action, because some character on some script will require it. All storyteller actions flow through one command list with role permission checks so the seat menu, night order, shortcuts and panels stay consistent.

## Building the bag

- The storyteller chooses the game's script in setup, before distribution, from the built-in scripts or scripts added through the desktop launcher. Its characters are then frozen into the table, and New game keeps the script.
- The role assignment screen (opened with **Assign roles** or `5`) has a **Script** dropdown listing every script on the host with the current one shown. Choosing a script switches to it and every character list follows: the bag builder, the character reference, the night order, the night cards, the seat menu's character changes and the bluffs. It can be used only before **Distribute characters** and is logged like the other setup events. When the change would clear the bag, the bluffs or an assigned character, it asks first. After distribution the dropdown stays visible but locked until the game is cleared; only the script is locked, and the rest of the role assignment screen keeps working. The Script step (`2`) offers the same choice.
- Lists script characters grouped by type, with `+` controls to add any character (including duplicates and off-script characters) and `−` controls to take one copy back out.
- Displays selected vs expected counts per type from the base reference table, plus a `!` indicator when a character has a setup-modifier flag. Expected counts are reference-only and never enforced or auto-adjusted.
- Characters whose token never goes in the bag (such as an Alcoholic) are handled by putting the perceived character in the bag and sending a `You are` night card with that character while the seat holds the true token.
- Storytellers pick three Demon bluffs here or later from Townsfolk and Outsiders only. A table that already holds a bluff of another type has that bluff cleared.
- Drifters pick from the Drifter list; the storyteller sets their alignment privately.

## Assigning characters

- Supports random draw from the bag, direct manual drag/assignment, or random draw followed by manual edits. Seats can be reordered, shuffled, added (up to 20) or removed (`1` opens the seat editor). Removing a seat takes the highest-numbered seat nobody occupies, shifts occupied seats above it down by one with their game state, and is refused with a message when every seat is occupied.
- Every seat has one character token: the real character on the storyteller board (e.g., seat 3: Alcoholic). When a player should believe they are another character (e.g., Peeping Tom), the storyteller sends them a night card with a `You are` character card for the character they should see; the reminder token marks the truth.
- The storyteller toolbar has one **Storytelling controls** button. Its menu lists **Clear game**, **Pointing** (hidden while pointing is open), **Assign roles** and **Shuffle seats** (both between games only), then **Undo last action**. **Assign roles** opens this setup screen; during the game the toolbar shows **Reveal grimoire** instead.
- **Distribution** is an explicit storyteller button (`Distribute characters`). Nothing reaches players until triggered; distribution also locks seating automatically. **Distribute characters** closes setup and returns the storyteller to the board when the host confirms the distribution; there is no **Finish** button. Setup stays reachable for later changes from **Storytelling controls** > **Assign roles** (between games) or `5`, and `Esc` returns to the board. A close button (×) at the top right of the setup screen also returns to the board; it stays in place when the screen is scrolled and is the way out on a phone, which has no keyboard.
- On Distribute characters each player privately sees the character of the latest `You are` card sent to them, or their seat's real token if the storyteller sent no such card, in their **Your character** panel; there is no acknowledgement step. Grimoire copies use the real tokens. After distribution a Drifter's token is face up for everyone, while other tokens stay hidden from players and spectators.
- Storytellers can change a player's character token or alignment at any time during play and choose whether to notify the player.

## Storyteller view, seat menu and timer

- **Grimoire toggle:** shows true tokens, statuses and reminders.
- **Seat menu (clicking a seat):** **Wake** (opens the player's night card; shown at night only), **Change character**, **Change alignment**, **Follow player** (V1.1; shown in the menu now as a placeholder), plus **Add reminder**, **Message**, **Kill** (for a living player), **Resurrect** (in the same place for a shrouded player), **Unseat** (requires confirmation during a game), **Kick** (10-minute rejoin block), and **Empty seat**. **Nominate** appears by day only and is not shown at night. Characters with special flags (e.g., pointing) add their action at the top. Outside a game (during setup and between games) clicking a player's seat shows only **Kick**, **Empty seat** and **Unseat**; during a game the menu is as above.
- **Reminders:** each reminder chip shows its source character. On desktop reminders are always visible as round parchment-faced tokens with the character's two-letter initials and the reminder text beneath, in a line inward from each seat's character token; custom notes are dashed and italic. On phones reminders stay collapsed and tapping opens the reminder sheet, where chips show the character's two-letter initials in a small circle before the text. Global reminders follow the same rules; the reminder picker groups reminders under their character's name.
- **Shrouds:** clicking a tile never changes a shroud; a click only opens the tile's menu. There is no hover preview. **Kill** puts the shroud on; **Resurrect** takes it off and removes the white used-vote token so the player has a ghost vote again if they die later. Shroud changes made at night appear immediately for storytellers and publish to everyone at dawn (or earlier via the seat menu).
- **Night order tab:** lists First night and Other nights wakes with each name in its character type's colour, true holders, greyed-out not-in-play roles, completion markers, and current-step highlight (storytellers only), and each character's instruction under the role for every role. Clicking a seat in the night order wakes that player. Players see the same First night and Other nights role list and instructions, without in-play greying, holders or current-step data, with only their own guessed names under the roles (several per role, visible only to that player). Instructions are present only for nights with an action, and a character with no action that night is left out of that night's list for every role. A Drifter appears in Night order only while a seat holds it, and is left out for every role otherwise.
- **Timer (`Z`):** host-run countdown (up to 60 minutes, optional title, sound at zero, pauses during nominations/votes by default). Survives reloads and host transfers; cancelled by grimoire reveal.
- **Undo** (the last item of the **Storytelling controls** menu, on the board and while a setup screen is open): skips player and spectator actions and reverts the most recent storyteller action (confirmation names who took it) by appending a revert marker and rebuilding state.

## Nominations and votes

- **Opening a nomination:** storyteller clicks the nominator's seat, chooses **Nominate**, then clicks the nominee's seat. Only if enabled, players can ask to nominate from a seat's menu with **I nominate** by day only (the item is hidden at night, the host refuses it, and dusk clears every waiting request); each request in the storyteller's request stack has **Confirm** (opens the nomination) and **Reject** (removes it for every storyteller and shows only the nominator a short notice, which goes when they ask again or at dusk); rejecting is a logged storyteller action that **Undo** reverts.
- **Hands outside a nomination:** a player can raise or lower a hand as a signal with `Space`, their own seat tile, or **Hand up** / **Hand down**. It has no game effect, is never counted or saved as vote history, and both the raised hand and its clear state update on every screen; all raised hands clear on every screen when a nomination opens.
- **Before the count:** two clock hands appear in the center — short hand on nominator, long hand on nominee. Until **Countdown** starts, the storyteller can drag either hand or change nominator/nominee in the panel, toggle **No nominator** (hides short hand for storyteller-opened nominations or exiles), and edit the **Majority** threshold. Players can raise or lower their voting hand as soon as the nomination clock appears, before the count starts.
- **Vote sweep:** starting **Countdown** shows a silent 3-second 3-2-1 countdown (default 3 s) to everyone, then locks the clock hands. Each hand aims at its seat's actual position on the table, so on a stretched table it points at the seat and not between two seats. The long hand sweeps clockwise starting at the seat to the nominee's left and ending on the nominee, at the storyteller's voting speed (adjustable in 0.25 s steps, synced across co-storytellers), easing each seat-to-seat step over about 150 ms. Players can raise or lower hands freely (`Space`, clicking their own token, or **Hand up** / **Hand down** buttons) before the count and during the countdown, and until the long hand reaches them, locking their choice; a hand raised early counts the same.
- **Visuals during vote:** no center panel obscures the clock. The hands are tapered SVG shapes with rounded tips and a small centre hub, sized to the table: the gold hand reaches about 85% of the way to the seat ring and the blue one about 55%. A faint gold arc fills in behind the gold hand from its starting seat, and each seat's vote marker pulses once as it locks. During the sweep the board centre shows `N of M` (votes so far of the majority needed) in large type for everyone, turning gold when the majority is reached; after the sweep it shows `N votes · on the block` or `N votes · not enough` until the vote is closed (players do not see the tally in a secret vote). A soft Web Audio tick plays at each seat with a different end tone, controlled by the on-by-default **Vote sounds** toggle in settings (`Q`). With reduced motion there is no step animation and no pulses. A compact bottom-right card shows nominator, nominee and votes needed (storytellers also see **Pause**, **Restart**, **Mark** and **Close** underneath). Waiting seats show a gold raised hand or nothing; counted seats show an orange badge with the running count (`1`, `2`, ...) or a purple `X`. **Close** clears the nomination clock so no clock hands stay on the board between votes.
- **Ghost votes:** a dead player starts with no token and can raise a hand in one vote. Once that vote is counted, a white vote token appears on their shroud and they can no longer raise a hand. Storytellers can return one ghost vote, return all (ghost-votes action), or move a token; returning a ghost vote removes the white token.
- **Vote modifiers and overrides:** reminders with a vote-multiplier flag (e.g., `3` or `-1`) adjust that seat's count while placed. Storytellers can change thresholds, change who may vote, or correct counts by hand.
- **Marking for execution:** **Mark** (or storyteller `Space`) marks the nominee "about to die" and ends the vote; the day's highest count and nominee are shown (ties mark nobody; storyteller decides). The marked nominee's tile shows an **On the block** badge to everyone until that player is killed or the day ends; a tie shows no badge, and the vote card keeps its "Votes needed" label. Only the current day's nominations are shown; no long-term vote history is stored. Storytellers can kill at any time.
- **Secret votes:** when the script includes a character with the secret-vote flag, the storyteller's vote panel shows a **Secret vote** toggle. While enabled, players see the clock hand sweep with no raised hands, no vote badges and no tally; storytellers and grimoire-access spectators still see both. In a secret vote, white ghost-vote tokens appear at the end of the day rather than after each vote, so players cannot tell who voted.
- **Exile mode:** uses the same screen for Drifters; any player (alive or dead) may support, dead players do not use their ghost vote, and threshold is half of all players.

## Pointing countdown

Enabled by a character's pointing flag (adding `"<Character>: Choose player"` to the top of their seat menu) or started from the storyteller's **Storytelling controls** menu.

1. Storyteller sets up any board state by hand first, then opens pointing mode (optionally narrowing eligible seats, defaulting to everyone seated).
2. Eligible seats show an `X` until they click a target seat; pointing seats show a hand rotated toward their target and can change or withdraw until freeze.
3. Everyone sees the live **Current selection** line (leader or tied leaders). Storytellers also have **Countdown** and **Close**.
4. **Countdown** shows `10` down to `1` (configurable, 1 to 60 s, default 10 s) then **FREEZE**, locking choices and showing **Chosen player(s)**.
5. Storyteller resolves the outcome by hand and presses **Close** (Close before freeze cancels with no result).

## Grimoire reveal

Pressing `G` (or **Reveal grimoire**) starts a cancellable countdown (default 3 s, configurable). It can be started only during a game: outside a game (during setup and between games) the button and `G` do nothing and the host refuses the command.

- Pressing `G` again or `Esc` during the countdown cancels it and exposes nothing.
- Once the countdown finishes and the reveal begins, every token is face down for everyone, storytellers included: no character names, team colours or hover preview, and reminders and notes are hidden.
- When the countdown finishes, the whisper box closes, new nominations are blocked, timers stop, spectator grimoire access ends, and unrevealed tokens flip clockwise from the top seat at ~1 per second.
- Storytellers can **halt** at any point, reveal seats in any order by clicking them, **resume** clockwise reveal (`Remaining players`), or reveal all at once. Clicking a token turns it over for everyone at the same moment, and stays available while the automatic reveal runs.
- **Close** on the reveal card ends the reveal at any point: during the countdown (exposing nothing), while seats are revealing, or after it has halted or completed.
- Each seat's true token leaves the host only when that seat is revealed, so cancelled or halted reveals never leak unshown seats. Reveals use the seat's true token, except when the seat carries a reminder with the `replace-character` reveal rule: it turns over to the reminder's source character instead (the Issues Arising script's "Is The Alcoholic" reminder carries this rule).

## Victory reveal

Separate from the grimoire reveal (dismissable, and shown during or after it). It can only be started once a grimoire reveal has started (from its countdown onwards); before that, or if a reveal is cancelled, the **Game result** button and `W` key do nothing and the host refuses the command. Triggered by a storyteller hotkey or the **Game result** button, showing a full-board **Good Wins** (blue) or **Evil Wins** (red) banner. Packs can customize wording, not colors.

## Team colors

| Type | Color |
| --- | --- |
| Townsfolk | blue |
| Outsiders | light blue |
| Minions | red |
| Demon | red |
| Drifter | split blue and red |
| Storyteller-side rule characters (V2) | gold |

Themes may adjust shades, not this color mapping.

## Small games (5–6 players)

- First-night Minion/Demon info steps remain in the night order at every player count; storytellers choose whether to skip or run them.
- Seat tiles and tokens scale up to fill the board comfortably at 5–6 seats.
- Public day actions (claims, pointing countdowns, rock-paper-scissors hand icons, storyteller visits) all work in audio-only mode.

## Storyteller disconnects

Storytellers disconnect and are removed the same way as players: disconnected after 15 seconds, removed after 2 minutes away. A table with no storyteller connected stays up and keeps its state and players' actions; storyteller-only actions are unavailable until a storyteller rejoins through the storyteller link with the same name. Everyone sees a disconnected storyteller on the storyteller tile and in the Users overlay.

## Multiple storytellers

- Multiple storytellers have equal permissions: shared board, shared setup (bag, bluffs, voting speed), shared night cards, and live-synced actions applied in host receipt order.
- Each storyteller can wake and talk to a different player simultaneously to split the night; the night order indicates which storyteller woke each seat.
- Each storyteller has their own tile and their own private text threads with players.

## Storytelling controls and clearing the game

- **Storytelling controls** on the storyteller toolbar opens the menu with **Clear game**, **Pointing**, **Assign roles**, **Shuffle seats** and **Undo last action**. **Assign roles** and **Shuffle seats** are available only between games: during setup before **Distribute characters**, and after the victory reveal before the next distribution.
- **Shuffle seats** moves each seat's pieces with it. It sends `seat.shuffle` and is disabled during a game.
- **Clear game** opens a confirmation dialog warning that it will clear all game state. Cancel or `Esc` closes it and changes nothing. Confirm clears the game exactly as **New game** does (reusing the `game.new` path with a `force` flag) and keeps every player seated.
- On phones the Storytelling controls button lives inside the **More** menu; it opens the same menu and closes **More**.

## New game

A table outlives individual games. **New game** appears only after the storyteller has shown the win result. Clicking **New game** (the script stays the same):

1. Archives the finished game's event log to compressed replays.
2. Creates a new `gameId` at sequence `0`, resetting tokens, reminders, shrouds, ghost votes, night cards and timers.
3. Keeps seats, names, storyteller roles, join URL and mesh audio intact.
4. Broadcasts `new_game` with pack id and manifest hash so clients hot-swap pack assets without reloading.
