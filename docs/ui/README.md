# Interface screens

Design notes for the client, one per screen below. These notes and the other docs are the design reference.

- Build from the notes and the docs; never copy markup from the design tool.
- Screenshot baselines in tests come from the built app after the engineer approves them.
- The board background is decided by this repo's day and night rules (see the background rules in `docs/seats-and-joining.md`).

## Look

- Fonts: Inter for text, Space Grotesk for headings, seat initials and token labels.
- Background #0c0814 to #120c1c, panels #120c1c with 1px #3a2c52 borders, chips #241a35.
- Text #efe8f7, secondary #cbbfe0, muted #b4a7c7.
- Accent gold #f0b45a (storyteller actions, wake, primary buttons, raised hands), purple #b48cff (received, counted no), blue #6ea8ff (good team, you), red #ff6b7a (evil team), orange #ff8a3d (counted votes) and #ff9a6b (nominee).
- Amber border on a tile means that player is talking, and amber is used for nothing else on tiles; your own tile has a light blue border while you are silent and switches to amber while you speak. White outlines are selection cues. Storyteller tiles are marked with a non-amber outline or name style, never a permanent amber border.
- Touch targets at least 44 px; text contrast at least 4.5:1; on-board labels use day colours with at least 4.5:1 contrast against #f4ecdb.
- Styles live in `packages/client/src/styles/`, one file per area of the client (`base`, `join`, `layout`, `voice`, `text`, `topbar`, `board`, `conversations`, `menus`, `tiles`, `reminders`, `pickers`, `setup`, `seats`, `panels`, `reference`, `night-order`, `night-cards`, `grimoire-copy`, `player-night-card`, `users`, `phone`, `diagnostics`, `nominations`, `pointing`, `reveal`, `timer`, `victory`, `settings`). `index.html` links `tokens.css` first and then the others in that order, and the client build copies the folder into `dist`. Keep each file's rules in the order they had, because moving a rule between files can change which rule wins.
- Colours come only from `tokens.css`: it holds every colour (named by role, such as `--surface-raised`, `--border-strong`, `--text-muted`, `--accent`, `--team-demon`), corner radius, shadow and font family in use, and a test fails on a hex or rgb colour anywhere else in the client. The one exception is the browser UI colour (`theme-color`) in `index.html`, which must equal `--surface-page`. To change a colour, change its token; a colour used for a new purpose gets its own token.
- Reminder chips show their source character: on desktop reminders are always visible as round parchment-faced tokens showing the character's two-letter initials with the reminder text beneath; in collapsed stacks and on phones the character's two-letter initials sit in a small circle before the text. Global reminders use the same rules, custom notes keep their dashed outline and italic text, and the reminder picker groups reminders under their character's name.

## Join screen

Join screen. A player opens the table link, types a display name and joins with or without a microphone, or watches as a spectator. Names are unique at the table; a taken name shows the inline error. The browser remembers name and seat for this link. Joining starts audio straight away when the mic is allowed.

## Claiming a seat

Claiming a seat. Empty seats are clickable; a player can move until the storyteller locks seating (locking happens on Distribute). The left Voice panel already works here: town square, private conversations and rooms; the list of who is at the table is in the Users overlay (`U`). Spectators never appear on the board.

## Storyteller setup: bag and seats

Storyteller setup. Left: the script's characters by type with + and remove (−) buttons; centre: the bag with counts per type against the standard counts for this many players (reference only, never enforced); Demon bluffs picked by hand; right: the seat table with one character token per seat (for example the Alcoholic; a player who believes they are the Peeping Tom is sent a `You are` Peeping Tom night card). Players see nothing until Distribute characters. Manual assignment is direct, with no extra character needed. A close button (×) at the top right of the screen returns to the board on every layout; it stays visible when the screen scrolls.

Under the script's name the role assignment screen has a Script dropdown listing every script on the host with the current one shown. Choosing a script switches to it and every character list follows; it asks for confirmation when the bag, a bluff or an assigned character would be cleared. After Distribute characters the dropdown stays visible but locked (disabled and dimmed, with a line saying the script cannot be changed), while the rest of the screen keeps working.

The setup steps also include a Script step (`2`) with the same select.

The engineer removed the "Duplicates and characters off the script are allowed." line from the setup bag step on purpose.

## Player view, day

Player view, day. Centre: the board with every seat (tile, name, pronouns or status), the player's own guessed tokens looking like official tokens in their character type colour and their reminder stacks. Tapping another player's token opens the character picker to guess their character; the guessed character token on that seat is the only marker, visible only to this player. After distribution a seated Drifter's token is face up for players and spectators while other tokens stay hidden. The board centre shows the phase and day or night number (for example `Day 2`), the nominations line when relevant, and the alive and vote counts; unseated players during setup see `Pick a seat`. Left: Voice (requests with a 10 second countdown, conversations, rooms) and Text (public chat, whispers to neighbours, storyteller threads). Right: your character and the right tab, toggling between Characters and Night order. Envelopes flying between seats are whispers seen by everyone, sized by length up to almost a tile; other players see only the envelope, while storytellers and spectators read every whisper in their Whispers stream.

The engineer removed the Voice panel's town-square status card (day and night versions) on purpose.

## Characters reference (right tab)

Characters reference. The right edge is one tab with a Characters / Night order toggle: `C` opens Characters and `O` opens Night order. The reference lists the script's characters grouped by type (Townsfolk, Outsiders, Minions, Demon, then Drifters), each with its icon, name and ability, scrolling through every type. Night order shows the script's First night and Other nights order to every role, each name in its character type's colour, including each character's instruction under the role: storytellers also see true holders, in-play greying, completion marks and the current step; players see the same list with only their own guessed names under the roles, never in-play, holder or current-step data. Instructions are present only for nights with an action, and a character with no action that night is left out of that night's list for every role. A Drifter appears in Night order only while a seat holds it, and is left out for every role otherwise. A player guesses by tapping another player's token and choosing a character; the guessed name appears under that role (several guesses per role, visible only to that player) and on the guessed character token on that seat, visible only to that player. Tapping the token again changes or removes the guess.

The engineer removed the "Scroll for every type, then Drifters" hint on purpose.

## Users overlay (U)

Users overlay over the board, opened with `U` or a button. It shows the table name with a copy-link button (spectators in a game who have not been granted access also see a "Request grimoire" button next to it), the host connection and its latency in ms, whether the table is locked, then storytellers, players and spectators by name with counts. Spectators are listed to every role, players included, and appear only in the Users overlay. Each name chip shows how this viewer's audio reaches that person: a dashed outline when it goes through the host (with a tooltip and accessible name "Through the host" on hover or long-press) and the normal solid chip when direct (TURN counts as direct); your own chip has no marker and there is no label or summary row.

## Player in a private conversation

Player in a private conversation. Members hear only each other. Add a player sends a request; Backspace or Leave conversation returns to the square. A request to join shows with its countdown. Cameras keep their on/off state when moving between square, rooms and conversations.

The engineer removed the "you are here" label from the current conversation row on purpose.

## Player view, vote in progress

Player view during a vote (updated). No centre panel: the clock shows who nominated whom. The short hand stays on the nominator (Ines); the long hand started at the nominee (Priya) and sweeps clockwise from her left, ending on her, so she votes last. Here it has reached you. A small card in the bottom-right corner gives the nominator, the nominee and the votes needed. Every token shows its player's state: a gold hand means raised; no mark means lowered. When the clock hand reaches a seat its choice locks: a raised hand becomes an orange badge with the running count at that moment (1 for the first yes, 2 for the second, and so on) and a lowered hand becomes a purple X. You raise or lower your hand with Space or by clicking your own token. A dead player with no white token on their shroud can still raise a hand in one vote; a white token appears once that vote is counted (at the end of the day in a secret vote).

## Storyteller vote panel before the count

Storyteller vote panel before the count (new). The storyteller opens a nomination by clicking the nominator's seat, choosing Nominate, then clicking the nominee. Both appear in the panel and as clock hands, and each hand points at its seat's actual position on the table, so on a stretched table it never falls between two seats. Until Countdown starts, either can be changed (Change, or drag a hand) and No nominator hides the short hand. Majority is editable. Secret vote appears only when the script has a character whose pack data sets the secret-vote flag: with it on, players see the hand sweep but no hands and no count; storytellers still see both. Countdown locks the hands; Restart clears raised hands; Close cancels. Mark (after the count) sets the execution mark.

The engineer removed the drag-hand hint under the nomination buttons on purpose.
The engineer removed the hint under No nominator on purpose.

## Pointing countdown

Pointing (updated). Started from the seat menu of a player whose character has the pointing flag ("<Character>: Choose player"), or from the Storytelling controls menu. Seats that may point show an X until they point, then a hand turned toward their target. Everyone sees the same Current selection line: the seat or seats with the most fingers. The storyteller's panel adds Countdown and Close. Countdown shows 10 down to 1, then FREEZE; then the panel reads Chosen player(s). The storyteller resolves the result by hand.

The engineer removed the sentence "Everyone sees this line." from the pointing hint on purpose.

## Board, side panels and top bar at any window size

The board is laid out from its own width and height alone, so a window resized to a size looks exactly like one loaded at that size. The oval table is centred and takes the largest size that fits the board together with its seats; it is never wider than 1.6 times its height and never taller than it is wide. Seat tiles keep their sizes while the room around the oval allows; when two tiles would overlap or one would leave the board, every tile shrinks a pixel at a time until none does, so tiles never overlap and never leave the board. When the left panel is closed, its show button sits beside the storyteller tiles instead of over the first one.

Below 1100 px wide the left Voice panel and the right Characters panel start closed, leaving only their show buttons, so the board keeps the whole width. Opening one lays it over the board, with a shadow, instead of squeezing the board; its own hide button closes it again. From 1100 px up both panels sit in their columns as before. Crossing 1100 px in either direction, by resizing or by loading, gives the layout of the side you arrive on.

The top bar is always one row and never covers the table name. Its buttons keep their left-to-right order. The ones that do not fit beside the name wait in a More menu at the right end of the bar and list there in the same order: the seat count and Add and Remove seat move first, then Game result and New game, while Storytelling controls, Dawn, the voting speed, Reveal grimoire, Copy join link and Users stay in the bar longest. A button in the menu works as it does in the bar, and buttons come back into the bar as the window widens. Only when not even More fits beside the name does the name shorten with an ellipsis; on the phone storyteller's bar, which has no More for the rest, the phase pill shortens first and the name only after it.

## Movable panels

Floating panels move like windows: the storyteller night card, the player night card panel, the storyteller vote panel, the player vote card, the pointing panel, the reveal panel, the grimoire copy editor and the storyteller timer are dragged by their header (the vote card and the timer by the strip itself, never by a button). A panel always stays fully on screen and keeps its place when closed and reopened and when the window is resized (pulled back on screen if needed). Double-clicking a header puts the panel back in its default place. Each viewer keeps their own positions in their browser; nothing is sent to the table. On desktop the night card and the grimoire copy editor no longer dim or block the board. Phone bottom sheets do not move.

## Menus, dialogs and panels

One manager in the client owns every menu, dialog and floating panel: the seat and storyteller menus, the More menu (the phone storyteller's and the top bar's) and the Storytelling controls menu, the reminder actions, picker and popup, the token and alignment editors, the guess picker, the confirmations (unseat, undo, leave, clear game, new game, change script), the game result panel, the timer dialog, the night cards and grimoire copies, the ghost votes and nominations panels, the Users overlay, the shortcuts overlay, the settings panel and the setup screen. Opening one closes only the ones it replaces (a seat menu replaces a storyteller menu and the other way round; what the seat menu opens replaces the seat menu; the Storytelling controls menu replaces the More menu; the game result panel and the New game dialog replace each other). `Esc` closes whatever is open. Pressing or tapping outside closes what is open without triggering what was under the press, so the first press only closes. On a phone each of them shows a Close button, except the seat menu: a tap outside it closes it without triggering what was under the tap. Three kinds leave the board usable and stay open when the board is pressed: the player's night card (seats are pressed on the board while picking), the reminder popup (another token's reminders open by tapping that token) and, on desktop, the night card and the grimoire copies, which do not block the board.

The board is in one mode at a time, and the client works out which from the table and this viewer's picks: `normal`, `night-pick` (Player is on in the night card), `nominate` (the storyteller has Nominate, Change nominator or Change nominee waiting for a seat), `vote` (a nomination is open), `point` (this player may point and the round is not frozen) and `reveal` (for the storyteller, while seats turn over). One decision covers every click on a seat. In pick mode at night a click on any occupied seat, your own included, adds or removes that player in the reply, and an empty seat does nothing. While you may point, a click on another seat points at it, or withdraws the point if it was already there, and your own seat opens your own menu. A frozen round ignores the click. In every other mode, including a vote, a click opens the seat's menu and a second click closes it; on your own seat that menu is your own, and it holds the vote during a nomination. For the storyteller, a click on a seat that is not yet turned over turns it over; a click on a seat that is already turned over takes a waiting nominate pick, or else opens the menu.

## Storyteller view, mid vote

Storyteller view, mid vote (updated). Same board as the player view: the short hand on the nominator (Ines), the long hand has swept from Priya's left to Bram. Counted seats show an orange badge with the running count when the hand reached them (Wes 1, Ines 2, Teo 3, Bram 4) or a purple X; seats not reached yet show a gold hand if raised, nothing if lowered, and can still change. The only card is the nominator, nominee and votes needed, in the bottom-right corner; the storyteller's Pause, Restart, Mark and Close sit under it. Mark unlocks when the hand reaches the nominee.

## Storyteller view, night, seat menu open

Storyteller view at night with a seat menu open (updated). The seat menu: Wake (at night only; opens that player's night card), Change character, Change alignment, Follow player, then our additions (Add reminder, Message, Kill, Resurrect, Unseat, Kick, Empty seat). Kill shows for a living player and Resurrect in the same place for a shrouded player. Outside a game Request private chat and Message (for an occupied seat), then Kick, Empty seat and Unseat are shown. A player's own tile menu offers Leave seat before the game starts. Nominate appears by day only. Characters with a special flag add an item at the top (for example "<Character>: Choose player" for pointing). Sending info, asking for picks and the grimoire copy all happen on the night card, not in this menu. The sidebar buttons are shortcuts: N night/day, R recall to the square, G reveal (during a game only). The storyteller toolbar has one Storytelling controls button that opens a menu: Clear game (red), Pointing (hidden while pointing is open), Assign roles (between games only), Shuffle seats (between games only, disabled during a game) and Undo last action (last; it opens the undo confirmation naming the storyteller who took the action, on the board and while a setup screen is open). The toolbar itself has no Undo button. Clear game opens a confirmation dialog with a red Confirm button; Cancel and Esc close it without changing anything. On phones the storyteller toolbar is one row: Dawn (by night) or Night (by day) stays visible and every other action lives in the More menu, including Storytelling controls, which opens the same menu and closes More.

## Storyteller night card for a woken player

Storyteller night card (new). One card per woken player for the night, shared by all storytellers. Header: Wake + recipients (+ adds another player to the same card). Gold line: the script's night reminder text with keywords highlighted. If a reminder says the player is drunk or poisoned, a red warning line appears here. Sent and Received rows keep the card's history. New message holds chips in order, with a trash button. Icon row: Got it, Yes, No, Good, Evil, Clockwise, Anticlockwise, 0 to 5, Player, Character, Custom. Custom opens a message field instead of adding a chip: the typed message becomes its own text chip when Enter or Add is pressed, and Esc closes the field alone. Card row: the default headings (Use your ability?, Make a choice, Not in play, This is the Demon, These are your Minions, You are, This player is, This character selected you); "not in play" and "this is the Demon" fill themselves from the bluffs and the grimoire, and `You are` opens a character picker to choose which character's card to send. Distribution uses the character on the latest `You are` card sent to the player, or the seat's real token; grimoire copies use real tokens. A character with the grimoire signal flag adds a "<Character>: Show Grimoire" button next to Player/Character/Custom. Token overlays: purple = sent and waiting, gold thumb = replied. Clicking a purple waiting overlay on the board opens that player's card at once. Closing keeps the card; clicking the seat reopens it. The card is a movable panel (see Movable panels) that leaves the board usable.

## Player woken at night

Player woken at night (updated). The card shows who woke you, the Received row (here Make a choice, 2 players) and your Response, built with the same icons (Got it, Yes, No, Player, Character, Custom). With Player on, you click seats on the board, your own seat included (click it again to remove the pick); picks appear as chips with a trash button. While picking, the card shrinks to a small strip (over the middle of the table on desktop, just above the bottom tabs on a phone) so every seat stays visible and clickable; the strip shows the hint with Cancel, the picks and Send. Custom opens a message field: Enter or Add adds the text, Esc closes the field. Send closes the card; there is no separate sleep step. N reopens tonight's card. At night a storyteller chat moves you out of the square until you leave it.

## Storyteller text box, Kit thread

Storyteller text box, one player's thread. Storyteller threads are persistent for the whole game and private to that player and the storytellers.

## Storyteller text box, whisper stream

Storyteller whisper stream. Storytellers can read every neighbour whisper in one stream. Storytellers' screens keep every message permanently; on players' and spectators' screens every message turns grey after 30 seconds and is gone after 1 minute.

## Storyteller editing a grimoire copy

Storyteller editing a grimoire copy (new). Opened with "<Character>: Show Grimoire" on the night card of a player whose character has the grimoire flag (the Spook here). The copy shows every seat's character and reminders in seat order, without player names, and the bluffs in the centre (left out in small games). Edits only change the copy: click a token to pick another character, or Cancel in the picker to leave it blank. Save adds a "The Grimoire" chip to the card's message; Send sends it. The copy is a snapshot taken at Save.

## Player viewing a grimoire copy

Player viewing a grimoire copy (new). The card's Received row holds a "The Grimoire" chip; clicking it opens the same layout read-only with Close. The player can open and close it as often as they like while the card is there, e.g. to copy tokens to their own board. They answer Got it as with any card.

## Grimoire reveal, halted

Grimoire reveal, halted. G starts a short cancellable countdown, then seats reveal one at a time clockwise from the top seat at about one per second. During the reveal every token is face down for everyone, storytellers included, with reminders hidden. Clicking a seat turns its token over for everyone; clicked seats stay revealed and are skipped. The storyteller can halt, reveal seats by hand, resume or reveal all. The sidebar shortcuts are the same as on the night view.

## Victory reveal

Victory reveal. A banner for the winning team (blue for good uses the same banner). Cameras come back on and the board shows final characters. It can only be started once a grimoire reveal has started (from its countdown onwards) or after it has finished.

## Settings, storyteller scripts tab

Settings, Scripts and packs tab (storytellers only, V1.1). Use custom pack loads a script or pack for this table only. An imported official script with ids only resolves through the seed pack's names until a data pack is installed. Failed image links fall back to drawn tokens. The other tabs (Profile, Audio, Key bindings, Display, Table, Game) still need mockups.

## Phone, day

Phone, day. Same table component as desktop; side panels become bottom tabs. Each sheet closes with its own › button or by tapping Board, and closing one never changes the size of the board or the tabs. Tap a token to open its reminders; long-press a seat for its menu. The table ring is a circle sized from the smaller of the board's width and height and centred in the board area; when tiles would overlap, the tiles shrink (see Board, side panels and top bar at any window size). The spare height stays free above and below the table for bottom sheets such as the vote panel and the night card; the vote clock, centre text and reminder slots follow the same centre. The top bar is one row here too: the storyteller's keeps Night or Dawn and More, and anyone else's keeps the buttons that fit beside the name, with the rest in a More menu.

## Phone, voice panel open

Phone, Voice tab: requests with countdowns, conversations and rooms.

## Phone, whisper open

Phone, whisper open. Messages gray after 30 seconds and vanish after 1 minute on players' and spectators' screens; everyone sees the envelope fly, sized by length.

## Phone, vote

Phone, vote (updated). Hand up and Hand down; your choice locks when the clock hand reaches you.

The engineer removed the instruction card above the vote controls on purpose.

## Phone, woken at night

Phone, woken at night (updated). Bottom sheet version of the night card: Received row, Response chips, icon grid, Send. While picking players the sheet becomes a small strip above the bottom tabs so the whole table stays visible; the message field for Custom is brought into view when it opens.

## Phone, settings

Phone, settings: avatar (V1.1, kept for this table), name, reduce motion.
