# Registry facts

Surface, area and block entries say what they show and why, so `pnpm registry inspect <id> [--state <s>] [--json]` answers a question about a screen in one call. Each field has a guard:

- `data`: what it reads, a contract procedure (`threads.feed`) or `src/<module>#<export>`; the procedure or export must exist.
- `words`: the status kinds, marks and conditions it shows, as their ids.
- `why`: one line and the issue that holds the story.
- `tests`: the test files that assert it.

A surface can also list its [parts](surface-parts.md).

`apps/web/e2e/journeys/gallery-states.spec.ts` gates in CI that every gallery state draws, and fails on a status word that `apps/web/src/registry/status-words.ts` does not list.
