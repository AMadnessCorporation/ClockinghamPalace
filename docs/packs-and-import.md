# Packs, Scripts and Import

Packs and scripts are separate things. A **pack** is the look and feel of the table: rooms, theme, images and optional hooks. A **script** is a list of characters. Packs hold no characters, and characters are never defined inside a pack.

## Packs

```text
my-pack/
  pack.json          id, name, version, author, license, engine API range
  theme/             rooms, background, token frame, fonts, colours, sounds
  images/            token art (WebP/AVIF/PNG)
  hooks/*.ts         optional behaviour modules, compiled at load
  scripts/*.json     optional built-in scripts the pack ships with
```

- A pack's theme may customize display labels while internal ids stay fixed.
- Hooks are attached by the pack, keyed by character id, so a character file never points at code.
- Packs declare a supported engine API range; the host rejects incompatible packs with a clear error.

### Issues Arising

V1 ships one pack, **Issues Arising**, holding its rooms and theme and no characters. Its characters ship as one built-in script (below). Default tokens are drawn in code from the character's name and team colour until community art is contributed (never AI-generated).

## Scripts

A script is a file in the homebrew script format: the JSON format community script tools use. It is an array with an optional `_meta` entry first (`name`, `author`, `logo`, `background`, `hideTitle`, `almanac`, house-rule notes, `firstNight` and `otherNight` arrays), followed by entries that are either a character id (a string) or a full character object.

### Issues Arising roster

The built-in Issues Arising script lists its 22 characters and 5 Drifters as full character objects.

- **Townsfolk (13):** Laundry Attendant, Bookkeeper, Detective, Cook, Peeping Tom, Clairvoyant, Gravedigger, Friar, Troubled Soul, Unwed Youth, Hero, Swordsman, Councilmember
- **Outsiders (4):** Majordomo, Alcoholic, Introvert, Martyr
- **Minions (4):** Toxin Mixer, Spook, Adulterer, Aristocrat
- **Demon (1):** Devil
- **Drifter (5):** Paper Pusher, Bandit, Cowboy, Escape Hatch, Poboy

Ability mechanics match standard introductory play using our type names and character names; reminder labels match (for example, `"Is the Alcoholic"`).

## Character fields

Characters use the homebrew format's fields:

```json
{
  "id": "lamplighter",
  "name": "Lamplighter",
  "team": "townsfolk",
  "ability": "Each night, choose a player: you learn if they are evil.",
  "image": "images/lamplighter.webp",
  "firstNight": 32,
  "otherNight": 41,
  "firstNightReminder": "The Lamplighter points at a player.",
  "otherNightReminder": "The Lamplighter points at a player.",
  "reminders": ["Checked"],
  "remindersGlobal": [],
  "setup": false,
  "special": [],
  "jinxes": []
}
```

No character stores a hash of another id.

### How our current fields map

| Current field | Homebrew field |
| --- | --- |
| `id`, `name`, `ability`, `image` | `id`, `name`, `ability`, `image` (a file in the pack's `images/` folder, or a URL) |
| `team` | `team`, with the format's team ids |
| `night: { first, other }` | `firstNight`, `otherNight` (the order number; omitted or `0` means no action) |
| `instructions: { first, other }` | `firstNightReminder`, `otherNightReminder` |
| `reminders` | `reminders` (labels or `{ id, label }` pairs) |
| `globalReminders` | `remindersGlobal` |
| `setupModifier` | `setup` (`true` marks a character that changes setup counts) |
| `flags`, `reminderEffects`, `bagDisabled` | entries in `special` (one per flag or per reminder effect; a vote multiplier binds to the first reminder, a reveal rule to the first global reminder) |
| `hooks` | none: the pack attaches hooks, keyed by character id |
| — | `jinxes` (new; empty for Issues Arising) |

- Night order rules are unchanged: `firstNightReminder` and `otherNightReminder` are shown under the character in the night order for every role, only for nights with an action. A character with no action that night is left out of that night's list for every role. A Drifter appears in Night order only while a seat holds it.
- `special` keeps every behaviour the flags had: `setup` shows `!` in the bag builder and never adjusts reference counts; the `bagDisabled` entry keeps a character's token out of the bag; the grimoire, secret-vote and pointing entries add their night card, vote panel and seat menu items; reminder effects keep their vote multiplier, is-character, public visibility and reveal rules.
- Bag notes (`bag-disabled`, `bag-duplicate`, `evil-duplicate`, `good-duplicate`) display as non-enforced notes. Unknown `special` entries import as data-only with a warning.
- Omitting a hook produces a **data-only character** that appears in the bag builder, grimoire and night order and is run manually by the storyteller. That covers the vast majority of characters; hooks are only for characters that alter software behavior.

### Teams

| Team id | Display name | Alignment | Colour |
| --- | --- | --- | --- |
| `townsfolk` | Townsfolk | good | blue |
| `outsider` | Outsiders | good | light blue |
| `minion` | Minions | evil | red |
| `demon` | Demon | evil | red |
| `traveller` | Drifter | either | split blue and red |

Team ids are the format's. Display names stay ours. The two storyteller-only types, Regular and House Rule, stay V2: they are still recognised by hash on import and are never written out, appear in no script we ship and are never assigned to a player (never in the bag, on a seat or in the assignment list).

## Reminders

- `reminders` become available when the character is in play; `remindersGlobal` are available whenever the character is on the script (for example, an `"Is the Alcoholic"` tag for a disguised seat).
- A reminder may bind to software effects such as a **vote multiplier** (`+3`, `-1`), **is-character** (marks the reminder as naming the seat's true character; the grimoire reveal uses the true token), **public visibility**, or a **reveal rule** (`revealRule: "replace-character"` for a non-custom reminder makes the grimoire reveal turn the seat to its source character). Effects persist only while the storyteller leaves the reminder on the seat; the engine never places or removes reminders automatically.
- **Custom reminders:** free-text notes (capped around 16 characters, dashed outline, italic text, no icon) can be placed on any seat. They never bind to state and are preserved in the log for reveals and replays.

## The host's data folder

The host keeps, in its data folder:

- **Built-in scripts:** read-only. Issues Arising is one; a pack may ship others in its `scripts/` folder.
- **The character library:** every character the host can resolve an id against.
- **Each table's script:** the storyteller chooses the game's script in setup, before distribution, and its characters are frozen into the table. New game keeps the script. The table's pack stays Issues Arising for now.

## Import

For now the desktop launcher is the only way to add scripts and characters. There is no in-game upload, pasted JSON or URL import.

- **Input:** a script file or a plain array of character objects.
- **Resolution order, per entry (first match wins):**
  1. A full character object: used as given and saved to the library.
  2. An exact id match in the library.
  3. A library character whose name, lowercased with everything except letters and digits removed, equals the id normalised the same way. If several match, the most recently imported wins.
- **Rejection:** if any entry is unresolved, the whole import is rejected and lists the unresolved ids, and nothing is saved.
- **Conflicts:** a full character whose id already exists with different data is a conflict: replace the library character or keep both (the copy's id gets `-2`, `-3` and so on). Built-ins are never replaced.
- **Validation:** field lengths, teams and `special` entries are checked, and slightly malformed scripts load with warnings.
- **Export:** scripts export in the homebrew format with every character as a full object.

## Hook API and sandbox

- A hook module exports handlers keyed by hook point (`night:step`, `procedure`, `nominate`, `vote`, `event:audience`, `comms:policy`, `hint`). Handlers mutate state only through the provided context object so every change is logged as an event.
- Context provides read queries (players, seats, neighbours, tokens, reminders, phase, counters), procedure edits, vote modifiers, audience/channel grants, player prompts and non-binding storyteller hints. Hooks never kill, execute, change characters or declare winners.
- TypeScript definitions ship as an npm package for author autocomplete and type-checking.
- **QuickJS sandbox:** each game executes hooks inside an isolated QuickJS instance (`quickjs-emscripten`): synchronous only, no network/file/clock access, seeded logged randomness, memory cap (starting at 32 MB) and per-call CPU budget (starting at 50 ms). If a hook throws or times out, that step pauses with an error shown to the storyteller and play continues manually.

## Tooling

- `pack lint`: validates pack schemas and type-checks hook modules.
- `pack test`: runs scripted scenario files against the engine.

## Later work

- Downloading and caching character images referenced by URL (including 1-icon, 2-icon alignment-flip and 3-icon Drifter lists); failed downloads fall back to drawn tokens with a warning.
- In-game upload, pasted JSON and URL import.
- Switching script on New game.
