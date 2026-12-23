# Conversations, Rooms and Text

Players have two ways to talk away from the town square — **private conversations** (formed by requests) and **named rooms** (open spaces anyone can walk into) — plus **text chat** and **neighbour whispers**.

## Private conversations

- **Night:** at night players cannot request or accept a private conversation with another player or enter a room, and leaving still works. When night starts every player conversation and room ends and its members return to the town square; storyteller chats are not affected. The host refuses these at night, and the request buttons and room entries are hidden or disabled on players' screens.
- **Requesting:** a player requests a private chat from another player's seat menu, from a storyteller's fixed tile menu, or with `Enter`. Hovering a tile never shows the chat or whisper icons; `Enter` shows a chat bubble and an envelope on every other player's tile, never on the player's own tile (for storytellers: both icons on every player's seat), clicking the chat bubble sends the request and clicking the envelope opens a whisper. On a player's screen, `Enter` also shows an envelope on each storyteller's tile; clicking it opens that player's thread with that storyteller. Storytellers and spectators get no icon on storyteller tiles. A storyteller clicks another storyteller's tile (never their own) to open its menu with **Request private chat** and **Message**. A player may have multiple outgoing and incoming requests simultaneously.
- **Expiry:** every request lasts 10 seconds with a visible countdown, then expires.
- **Accepting:** accepting a request places both players into a private conversation immediately, declines the acceptor's other incoming requests, and cancels their outgoing requests. When your outgoing request is accepted, your other outgoing requests are cancelled.
- **Adding members:** anyone inside a conversation can invite additional players; each who accepts joins the same conversation.
- **Joining an existing conversation:** a non-member requests any current member; only that member can accept or decline.
- **Leaving and ending:** clicking **Leave conversation** or pressing `Backspace` returns the player to the town square and cancels their outgoing requests. When only one member remains, the conversation stays open and the remaining person can wait there or leave when they choose. A conversation containing only spectators ends after 5 seconds.
- **Storytellers:** can join any conversation directly by clicking it with no request; members see them join, and a conversation that includes a storyteller is listed to its members and spectators.
- **Spectators:** act as invisible ghosts. They can click any conversation or room to listen in without appearing on the board, in conversation lists or in member lists, and they cannot speak to players.

## Named rooms

- Rooms are named locations supplied by the content pack's theme (for example Tavern, Hut, Swamp). At night players and spectators cannot enter a room (the entries are disabled); leaving always works and night returns everyone in a room to the town square.
- Anyone can click a room to enter or leave freely with no request.
- While in a room, the same translucent overlay a private conversation uses shows the people in that room as video squares arranged facing each other over the dimmed board, with no tokens or reminders and the amber border on whoever is speaking. There is no **Add player** button; a **Leave** button sits under the squares.
- Unlike a private conversation, a room stays open when one person leaves; everyone else remains inside.

## Visibility and town-square recall

- The left **Voice** tab lists every active conversation and room with its current members (excluding spectators). Private conversations among players are visible to everyone; a conversation containing only storytellers is listed only to its members, never to players, spectators or other storytellers, and a storyteller chat with a player is listed to its members and spectators. Members and listening spectators hear the audio.
- A player in a private conversation has an amber outline and tint on their tile for every screen that can see the conversation in the Voice tab; players outside a storyteller chat get no mark. A player in a room keeps the dimmed tile with a marker naming the room; when both apply the conversation look wins and the marker stays.
- Pressing `R` (storyteller) rings a gong and displays a "return to the town square" indicator. The storyteller can ring it repeatedly, but it does not forcibly pull players out of rooms or conversations.

## Storyteller chats

- A storyteller chat is a private conversation that includes a storyteller, using the same request, 10-second expiry, accept, join and leave rules. Players request a storyteller from the storyteller's tile menu like any chat; storytellers get a Chat requests panel with countdowns and `1`, `2` and `3` accept through the shared keymap.
- Accepting or starting a storyteller chat always opens a new conversation with the requester and the storyteller, and the storyteller leaves whatever conversation they were in — a player is never pulled into another player's storyteller chat. Co-storytellers can run separate chats at the same time.
- Other players see nothing of a storyteller chat: no tile mark and no entry in their Voice tab. Only its members and spectators see it in the Voice tab.
- At night the town square still hears everyone in it; a storyteller chat takes the player out of the square until they leave.
- **Storyteller-to-storyteller conversations:** a storyteller requests another storyteller from that storyteller's tile menu (never their own tile), with the same 10-second countdown, accept and decline. Accepting opens a new conversation for the two and both leave any prior conversation. The conversation is private to its members: it is not listed to players, spectators or other storytellers, nobody else can join or listen to it (a spectator already listening stops hearing it), and its audio is heard only by its members. Night does not end it.

## Text chat and whispers

All text — public chat, neighbour whispers, storyteller messages, spectator chat and table events — routes through the host so the communication policy and per-viewer redaction apply consistently. All messages are stored in the game log so storyteller threads and the whisper stream survive reloads and host transfers. Every message shows its sender's name, Public and Spectators messages included.

Every text message a player, spectator or storyteller sends is limited to 300 characters, with no exception: whispers, Public chat, Spectators chat and storyteller threads. The text box stops at 300 characters and shows the count as the limit nears. Custom notes keep their existing 16-character limit.

### Tabs per role

Everyone uses the same collapsible text box with horizontally scrollable tabs, unread counters and incoming message highlights:

- **Seated player:** `Public`, one tab per adjacent neighbour, and one thread per storyteller, named after that storyteller. Replies default to the last whisper received.
- **Storyteller:** `Public`, `Whispers` (unified stream of every neighbour whisper with sender, recipient, full text and timestamp), `Spectators`, one tab per player thread, and one tab per storyteller thread named after the other storyteller once a direct message exists involving them. Every storyteller can read every player thread.
- **Spectator:** every spectator, with or without grimoire access, has the read-only `Public` tab, the read-only `Whispers` stream, and the read/write `Spectators` tab. The stream carries every whisper and every direct text involving a storyteller (player to storyteller, storyteller to player and storyteller to storyteller) with sender, recipient, full text and timestamp. Spectators get no thread with an individual player.

### Privacy and fading rules

- **Neighbour whispers:** text between adjacent seats only (separate from voice conversations). Other players never see the text, only an animated envelope flying from sender to recipient; storytellers and spectators read every whisper in their Whispers stream. Envelope count, size and speed reflect message length (longer messages send more, larger, slower envelopes; Reduce Motion shrinks animations).
- **Storyteller messages:** a player has one thread per storyteller, named after that storyteller. Other players never see it, every storyteller can read every player thread, and spectators read every player-to-storyteller and storyteller-to-player message in their `Whispers` stream with sender, recipient, full text and timestamp. No envelope or indicator is shown to anyone else.
- **Storyteller-to-storyteller text:** a storyteller sends another a direct text with **Message** in that storyteller's tile menu. The thread is named after the other storyteller, is limited to 300 characters and is stored in the game log. Only the two participants receive it; players and other storytellers never do, while spectators read it in their `Whispers` stream with sender, recipient, full text and timestamp.
- **Fading:** on players' and spectators' screens, every text message turns grey after 30 seconds and disappears after 1 minute; on storytellers' screens every message is permanent. (Night cards do not fade; players can reopen tonight's cards with `N` until the next dusk.)
- **Storyteller persistence:** storyteller threads and the whisper stream persist for the entire game.
- **Spectators tab isolation:** only spectators (with or without grimoire access) and storytellers see or receive `Spectators` chat. Seated players (alive or dead) never see the tab, messages or unread count, and the host never sends those events to them. Seating a spectator stops delivery; unseating a player starts it.
