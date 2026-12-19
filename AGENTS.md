# AGENTS.md

ClockinghamPalace is an open-source, self-hostable table for storyteller-run social deduction games: a host app plus browser clients.

## Principles (never break these)
1. Open and run: hosting needs no money, API key, account or sign-up. Anything that would need one is optional and off by default.
2. The project costs nothing to run.
3. The storyteller is the engine. The software records table actions and never adjudicates rules, deaths, effects or wins.
4. No official names anywhere in the repo: not the game's name, its abbreviation, the name of any existing app for it, or any official edition, character, role or type name. This covers code, identifiers, comments, strings, tests, fixtures, docs, file names, branch names and commit messages. Use our words: Innocent, Stranger, Henchman, Boss Monster, and the Issues Arising character names. CI's name scan enforces this.
5. No AI-generated art.
6. Test-driven: tests first, run and seen failing, committed on their own, then code.

## How work is done
- One chunk at a time. Chunks and their status are in docs/chunks.md. Read only the docs files the chunk lists.
- For each chunk: restate its check; write the tests; run them and confirm they fail for the expected reason; commit them ("test: <chunk> ..."); write the least code that passes; clean up; commit ("feat: <chunk> ...").
- Run `npm test` before saying anything passes. Never claim a result you did not run.
- Never create or update screenshot baselines without saying so. The engineer approves them.
- Interface work follows docs/ui/README.md and the screen pictures the chunk names. The notes and docs win where a picture disagrees; never copy markup from the design tool.
- If a chunk will not fit in one session, stop and propose a split.
- End every chunk with the one command the engineer runs to see it working, and what to look for.
- Official test data is downloaded at test time from the address in the OFFICIAL_ROLES_URL environment variable. Never write that address, or anything downloaded from it, into the repo.
