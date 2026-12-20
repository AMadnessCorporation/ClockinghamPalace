# Content Packs and Import Compatibility

All game content lives in content packs: characters, optional hook modules, token art, scripts, room names and visual themes. Aside from the seed pack, the engine ships with no built-in game content.

## Seed pack: Issues Arising

V1 ships one seed pack, **Issues Arising**, containing 22 characters plus 5 Drifters. It ships with M1 so the table core can be developed and tested end to end.

- Ability mechanics match standard introductory play using our type names and character names; reminder labels match (e.g., `"Is the Alcoholic"`).
- Default tokens are drawn in code from the character's name and team color until community art is contributed (never AI-generated).
- Each character stores a one-way SHA-256 hash of the corresponding official character id — never the official id itself — so id-only imported scripts resolve cleanly without any official names in the repository.

### Issues Arising roster

- **Townsfolk (13):** Laundry Attendant, Bookkeeper, Detective, Cook, Peeping Tom, Clairvoyant, Gravedigger, Friar, Troubled Soul, Pure Maiden, Hero, Swordsman, Councilmember
- **Outsiders (4):** Majordomo, Alcoholic, Introvert, Martyr
- **Minions (4):** Toxin Mixer, Spook, Adulterer, Aristocrat
- **Demon (1):** Devil
- **Drifter (5):** Paper Pusher, Bandit, Cowboy, Escape Hatch, Poboy

## Character type names

Our software and seed pack use our own character type names everywhere in the UI (team breakdown, bag builder, character sheet, night order):

| Our name | Team | Internal id |
| --- | --- | --- |
| Townsfolk | good | `townsfolk` |
| Outsiders | good | `outsider` |
| Minions | evil | `minion` |
| Demon | evil | `demon` |
| Drifter | either | `drifter` |
| Regular | storyteller | `regular` (also accepts the community id for this type, matched by hash and never written in the repo) |
| House Rule | storyteller | `house-rule` (also accepts the community id for this type, matched by hash and never written in the repo) |

- **V2 types:** Regular and House Rule are V2. Neither is ever assigned to a player: they never go in the bag, on a seat or in the assignment list; the storyteller adds them to the table, and they show beside the board for everyone.
- **Import compatibility:** the importer hashes each incoming type key (case-insensitive) and looks it up against SHA-256 hashes of both our ids and official community type ids, so scripts written in either vocabulary load seamlessly without storing official names in the repo.
- **Export compatibility:** because hashes are one-way, the host keeps the original type keys from an imported script with the table and writes them back on export. Packs written in our own format export with our own ids.
- A pack's theme may customize display labels while internal ids stay fixed.

## Pack layout

```text
my-pack/
  pack.json          id, name, version, author, license, engine API range
  characters/*.json  one file per character
  hooks/*.ts         optional behavior modules, compiled at load
  scripts/*.json     character lists with night order
  images/            token art (WebP/AVIF/PNG)
  theme/             background, token frame, fonts, colors, sounds, room names
```

## Character definition

```json
{
  "id": "lamplighter",
  "name": "Lamplighter",
  "team": "townsfolk",
  "ability": "Each night, choose a player: you learn if they are evil.",
  "image": "images/lamplighter.webp",
  "night": { "first": 32, "other": 41 },
  "reminders": ["Checked"],
  "hooks": "hooks/lamplighter.ts"
}
```

Optional `"instructions": { "first": "...", "other": "..." }` gives the storyteller a first-night and other-nights note shown under the character in the night order; players never receive it. Instructions are present only for nights with an action, and a character with no action that night is left out of that night's list; players' list follows the same rule. A Drifter appears in Night order only while a seat holds it, and is left out for every role otherwise. Optional boolean flags: `setupModifier` marks a character that changes setup counts (the bag builder shows `!` and never adjusts the reference counts), and `bagDisabled` marks a character whose token never goes in the bag (for example one whose player is sent a character card at night). A character may also set `"flags": ["grimoire"]` so their night card offers `"<Character>: Show Grimoire"`; the copy snapshot still only goes to the card audience. A character may set `"flags": ["secret-vote"]` so the storyteller's vote panel offers a `Secret vote` toggle.

Omitting `hooks` produces a **data-only character** that appears in the bag builder, grimoire and night order and is run manually by the storyteller. That covers the vast majority of characters; hooks are only for characters that alter software behavior.

## Reminders

- `reminders` become available when the character is in play; `globalReminders` are available whenever the character is on the script (e.g., an `"Is the Alcoholic"` tag for a disguised seat).
- A reminder may bind to software effects such as a **vote multiplier** (`+3`, `-1`), **is-character** (marks the reminder as naming the seat's true character; grimoire reveal uses the true token), **public visibility**, or a **reveal rule** (`revealRule: "replace-character"` for a non-custom reminder makes the grimoire reveal turn the seat to its source character). Effects persist only while the storyteller leaves the reminder on the seat; the engine never places or removes reminders automatically.
- **Custom reminders:** free-text notes (capped around 16 characters, dashed outline, italic text, no icon) can be placed on any seat. They never bind to state and are preserved in the log for reveals and replays. Personal boards support the same reminders without binding.

## Hook API and sandbox

- A hook module exports handlers keyed by hook point (`night:step`, `procedure`, `nominate`, `vote`, `event:audience`, `comms:policy`, `hint`). Handlers mutate state only through the provided context object so every change is logged as an event.
- Context provides read queries (players, seats, neighbours, tokens, reminders, phase, counters), procedure edits, vote modifiers, audience/channel grants, player prompts and non-binding storyteller hints. Hooks never kill, execute, change characters or declare winners.
- TypeScript definitions ship as an npm package for author autocomplete and type-checking.
- **QuickJS sandbox:** each game executes hooks inside an isolated QuickJS instance (`quickjs-emscripten`): synchronous only, no network/file/clock access, seeded logged randomness, memory cap (starting at 32 MB) and per-call CPU budget (starting at 50 ms). If a hook throws or times out, that step pauses with an error shown to the storyteller and play continues manually.

## Import compatibility (V1.1)

V1 ships with Issues Arising plus any pack copied into `PACKS_DIR`. In-app script/pack upload (file, pasted JSON or URL, scoped to the current table and carried across restarts and host transfers) arrives in V1.1. Uploaded packs are data-only in V1.1 (hooks skipped with a warning).

- **Script JSON format:** supports official script arrays (optional `_meta` entry with `name`, `author`, `logo`, `background`, `hideTitle`, `almanac`, house-rule notes, `firstNight` and `otherNight` arrays, followed by character ids or full character objects) as well as legacy community custom-character files.
- **Resolution order (first match wins):**
  1. Full character object in the script (used verbatim, including its name).
  2. Installed pack character with matching normalized id (ignoring case, spaces, hyphens and underscores).
  3. Installed pack character whose stand-in SHA-256 hash matches the normalized id.
  4. Placeholder token showing the raw id, with a storyteller warning.
- **Image caching:** the host downloads referenced token images once (supporting 1-icon, 2-icon alignment-flip, and 3-icon Drifter lists), stores them with the table, and serves them locally so client CSP stays strict and transfers keep them. Failed downloads fall back to drawn tokens with a warning.
- **Schema and special flags:** validates against standard script limits (5–201 entries, field lengths, teams, flags) while still loading slightly malformed scripts with warnings. Bag flags (`bag-disabled`, `bag-duplicate`, `evil-duplicate`, `good-duplicate`) display as non-enforced bag notes; supported flags map to built-in features (pointing, ghost-votes, distribute-roles, `open-eyes`, signal types, hidden votes, vote multipliers, replace-character, public reminders); unknown flags import as data-only with a warning.

## Tooling

- `pack lint`: validates pack schemas and type-checks hook modules.
- `pack test`: runs scripted scenario files against the engine.
- Packs declare a supported engine API range; the host rejects incompatible packs with a clear error.
