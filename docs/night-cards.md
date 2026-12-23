# Night Cards and Running the Night

Night interactions: storytellers compose and send night cards, and players read and reply using the same chip-based composer. Because cards are treated as structured messages rather than rule commands, the software never adjudicates what a card means.

## Running the night

- The **Night order** tab lists every wake step for First night and Other nights with each name in its character type's colour, the true holders under each role for storytellers and the character's night instruction shown under each role for every role. Instructions are present only for nights with an action, and a character with no action that night is left out of that night's list for every role. A Drifter appears in Night order only while a seat holds it, and is left out for every role otherwise. It is a reference, not a strict checklist: storytellers can wake any player at any time (alive or dead), or wake multiple players at once.
- Players see the script's First night and Other nights order too, including each character's instruction, but never which roles are in play (no greying), who truly holds a role, or the storyteller's current position. Each player can keep several guessed names under each role, visible only to that player; the player view of the night order carries no in-play or holder data.
- When a player is woken, nothing on the board says so; their night card is titled **"You are a woke"** (keep this exact wording through copy edits and translations; the wording is deliberate and must not be corrected). Nothing replaces the old board banner once the night card is closed.
- Nobody except storytellers and grimoire-access spectators sees who is awake.

## Chats, rooms and the night

- When night starts, every private conversation between players and every room ends; the members return to the town square. Storyteller chats stay open.
- At night players cannot request or accept a private conversation with another player or enter a room. The host refuses these, and players' screens hide the request buttons and disable the room entries. A player can still request a storyteller, and leaving a conversation or room always works.

## Shared night card model

- Each player has **one persistent night card** holding the chronological history of everything storytellers sent them and every reply they sent back, grouped under a heading per night.
- The card is shared table state: all co-storytellers see the same card live and can add to it, so storytellers splitting a night never lose track of sends or answers.
- Closing a card does not delete or end it; clicking the player's seat reopens it at any time.
- Unlike text whispers, night cards do not fade. Players can reopen tonight's cards at any time with `N` until the next dusk.

## Seven-step night card flow

1. **Wake:** storyteller wakes one or more seats from the seat menu (at night only), night order tab, or shortcut. Storytellers see an eye icon on woken seats; the awake-eye marker and raised-hand markers clear at dawn, and an open vote closes with its hands.
2. **Compose:** clicking a woken seat opens its night card; selecting multiple seats composes one entry for all of them.
   - **Header:** `Wake` + recipient chips, with a `+` button to add more recipients to the same card.
   - **Night reminder line (gold):** the current character's reminder labels from the script (`reminders` and global reminders, if any) with keywords highlighted, never the character's ability text; omitted when none apply.
   - **Drunk/poisoned warning (red):** shown automatically under the reminder line whenever a reminder token on that seat carries a drunk or poisoned tag. Never blocks sending.
   - **History:** `Sent` and `Received` rows showing earlier messages and replies.
   - **New message row:** ordered chips built by clicking icons/cards, with a trash button to clear.
   - **Icon row:** `Got it`, `Yes`, `No`, `Good`, `Evil`, `Clockwise`, `Anticlockwise`, `0`–`5`, `Player`, `Character`, `Custom`.
   - **Custom message:** `Custom` adds no chip of its own. It opens a message field that takes focus; the typed message becomes its own text chip in the new message row, added with `Enter` or **Add**, and `Esc` closes the field without adding anything. Several messages can go on one card, and each message is limited to 300 characters like every other text message. The message is free text that the host only carries: the software draws no meaning from it.
   - **Card row (default headings):** `Use your ability?`, `Make a choice`, `These characters are not in play`, `This is the Demon`, `These are your Minions`, `You are`, `This player is`, `This character selected you`. Scripts can add custom `card` signals, and headings automatically use the script's type names.
   - **Special signal button:** characters with the grimoire signal flag add `"<Character>: Show Grimoire"` beside `Player` / `Character` / `Custom`.
3. **Pre-fill and pickers:** certain headings auto-fill suggested chips that the storyteller can edit before sending (`These are your Minions` pre-selects Minion seats, `This is the Demon` selects the Demon seat, `These characters are not in play` fills from the bluffs). `You are` opens a character picker to choose which character's card to send. Nothing is sent until **Send** is clicked. On Distribute each player sees the character from the latest `You are` card sent to them, or their seat's real token if none; grimoire copies use the real tokens.
4. **Send:** sends to one or multiple recipients simultaneously. The host logs recipients by **player id** (not seat number) so mid-night seat swaps never misroute cards. Storytellers cannot send cards to empty seats.
5. **Receive (player view):**
   - Opens a bottom-center panel (or bottom sheet on phones) titled `"You are a woke"` showing `Received` (purple arrow) and `Sent` (orange arrow) history rows.
   - Below history sits the player's reply palette: `Got it`, `Yes`, `No`, `Player`, `Character`, `Custom` (plus any script-defined `player` signals). `Custom` opens a message field that takes focus; `Enter` or **Add** adds the text as a reply chip (300 characters at most) and `Esc` closes the field alone. On phones the field is brought into view when it opens.
   - Choosing `Player` enters pick mode (`"Select a player by clicking on their token in the town square"`, with Cancel); picks appear as chips in the `Response` row with a trash button. Any seated player can be picked, your own seat included; clicking a picked seat again removes the pick. While picking, the panel shrinks to a small strip so that no seat is hidden: on desktop it sits over the middle of the table and on phones just above the bottom tabs. The strip holds the hint with Cancel, the picks made so far and Send; Cancel returns the full panel with the picks kept. The engine validates only answer shape (e.g., pick count or "not yourself").
   - Pressing **Send** submits the reply and closes the panel. There is no separate "put to sleep" step.
6. **Answer arrives:** the reply appears under the matching entry in the player's night card for all storytellers (never in the text box); messages and replies written with `Custom` appear there as they were typed, and in the player's own Sent and Received rows. Each entry tracks `sent`, `opened`, and `answered` status. Storytellers then place reminders by hand.
7. **Token overlays:** on the storyteller's board, a **purple** overlay on a seat means a card was sent and is waiting for a reply; a **gold** overlay (with thumbs up / reply icon) means the player replied. Clicking the purple waiting overlay opens that player's night card at once.

## What storytellers can send and ask

| Send | Player sees |
| --- | --- |
| Character tokens | one or more tokens, optionally with a heading card |
| Info card | short free text |
| Number | `0`–`5` (as fingers) |
| Yes/No, Good/Evil, Direction | nod/shake, thumbs up/down, clockwise/anticlockwise |
| Players | one or more seats pointed at |
| Grimoire copy | read-only snapshot of the storyteller's board |

| Ask | Player replies with |
| --- | --- |
| Pick players | one or more seats (optional count and "not yourself") |
| Pick characters | one or more characters from the script or chosen list |
| Yes or no | `Yes` / `No` |
| Acknowledge | `Got it` |

## Grimoire copy

Enabled by a character's grimoire signal flag (typically restricted to night).

- **Storyteller editing:** clicking `"<Character>: Show Grimoire"` on the night card opens an overlay titled **The Grimoire** showing every seat's character token and reminders in seat order (without player names) plus the bluffs in the center (omitted in small games with no bluffs). Clicking any token opens the character picker (choosing a character replaces it; Cancel clears it); reminders can be added or removed the same way. Edits only affect the copy and never touch the real grimoire.
- **Saving and sending:** clicking **Save** snapshots the edited copy and adds a purple **The Grimoire** chip to the card's message row (removable with trash). **Send** delivers it like any other card. Later grimoire changes do not update the snapshot.
- **Player view:** the `Received` row shows the **The Grimoire** chip. Clicking it opens the snapshot read-only (no Save/Cancel) while hiding the player's personal board so the two cannot be confused. Players can open and close it repeatedly to copy notes onto their own board, and reply `Got it` (or pick players if asked).
- **Audience and leak protection:** the snapshot is stored in the card's event scoped to the recipient, co-storytellers and grimoire-access spectators, enforced by the same leak checks as all private cards.

## Eyes-open observers

- Grimoire-access spectators see every night card and answer.
- A character with the `open-eyes` special flag supports two modes (toggled by the storyteller): **eyes fully open** (sees every evil-audience night card's content) and **peeking** (sees only who received a card).
