# AGENTS.md

ClockinghamPalace is an open-source, self-hostable table for storyteller-run social deduction games: a host app plus browser clients.

## Principles (never break these)
1. Open and run: hosting needs no money, API key, account or sign-up. Anything that would need one is optional and off by default.
2. The project costs nothing to run.
3. The storyteller is the engine. The software records table actions and never adjudicates rules, deaths, effects or wins.
4. Use only our own names everywhere in the repo: not the game's name, its abbreviation, the name of any existing app for it, or any edition, character, role or type name from published versions. This covers code, identifiers, comments, strings, tests, fixtures, docs, file names, branch names and commit messages. Use our words: Townsfolk, Outsiders, Minions, Demon, and the Issues Arising character names. CI's name scan enforces this.
5. No AI-generated art.
6. Test at the lowest level that would catch the bug:
   - Engine and host changes: tests first, run and seen failing, committed on their own, then code.
   - Interface changes: build first, then a real-click test of what a person does.
   - Engine or host unit tests cover rules, permissions, replay and what each viewer receives; browser tests only clicks, layout and the actual media path.
   - Browser tests drive the page with real clicks and typing (tests/helpers/table.ts once it exists), never by sending commands.
   - Don't repeat a test across sizes, seat counts or audio modes unless the code path differs.
   - No fixed waits: wait for a condition or use the fake clock.
   - No new screenshot unless the chunk names a key screen.
   - The browser suite stays under 5 minutes on CI. A chunk that adds more than 30 seconds of browser time removes as much, or says why it can't.
   - Every playtest bug gets a regression test at the lowest level that reproduces it.

## How work is done
- One chunk at a time. Chunks and their status are in docs/chunks.md. Read only the docs files the chunk lists.
- For each chunk: restate its check; write the tests; run them and confirm they fail for the expected reason; commit them ("test: <chunk> ..."); write the least code that passes; clean up; commit ("feat: <chunk> ..."). An interface change is built first and tested with real clicks; while working, run only the spec files for what you changed, and the full suite once before merging.
- Run `npm test` before saying anything passes. Never claim a result you did not run.
- Never create or update screenshot baselines without saying so. The engineer approves them.
- Interface work follows docs/ui/README.md. Its notes are the design reference; never copy markup from the design tool.
- If a chunk will not fit in one session, stop and propose a split.
- End every chunk with the one command the engineer runs to see it working, and what to look for.
