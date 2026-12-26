# Registry facts

Surface, area and block entries say what they show and why, so `pnpm registry inspect <id> [--state <s>] [--json]` answers a question about a screen in one call. Each field has a guard:

- `data`: what it reads, a contract procedure (`threads.feed`) or `src/<module>#<export>`; the procedure or export must exist.
- `words`: the status kinds, marks and conditions it shows, as their ids.
- `why`: one line and the issue that holds the story.
- `tests`: the test files that assert it.

A surface can also list its [parts](surface-parts.md).

`inspect` also names each gallery state's ARIA snapshot under `packages/frontend/e2e/aria/`. `packages/frontend/e2e/journeys/gallery-aria.spec.ts` writes them with a fixed clock, gates them in CI, and fails on a status word that `packages/frontend/src/registry/status-words.ts` does not list. `--update-snapshots` rewrites them.

Entries older than the fields are listed in `packages/frontend/registry.owed.tsv` by fingerprint. A row covers its entry only until the entry changes; then it owes all four. Rows only leave the file: `pnpm registry label-check`, which the Registry label check workflow runs on every PR, fails a new row, a new owed field or a changed fingerprint.
