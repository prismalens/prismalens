# AGENTS.md

PrismaLens is a local app for talking to the coding agents a person already uses, in threads; a thread can also work in a project's git worktree or checkout. It is a pnpm + Turborepo monorepo: Express API, React UI on Vite, Prisma on SQLite, and the `prismalens` CLI that bundles them. Read [docs/README.md](docs/README.md) first: what PrismaLens is and how it is built. [CONTRIBUTING.md](CONTRIBUTING.md) is the process, [docs/scale.md](docs/scale.md) the scale every choice is judged against.

## Commands

```bash
pnpm setup:worktree             # a fresh checkout or worktree: install, Prisma, registry, cached build
pnpm typecheck && pnpm test      # run both before calling a change done
pnpm format-and-lint             # Biome, then the frontend look gates
pnpm --filter @prismalens/frontend test:e2e   # Playwright; --workers=1 on a small machine
pnpm db:init && pnpm dev         # local API + UI
```

## Invariants
Easy to break and expensive to undo.

- **`docs/internals/` says what PrismaLens does.** Where code or a test disagrees with a page, the code or the test is wrong. Where the code does less than a page says, the code is unfinished. Read an area's page before changing it.
- **Migrations are append-only.** Installed databases exist, so never delete, edit, rename or squash a migration under `packages/@prismalens/database/prisma/sqlite/schema/`; a schema change is a new one (`pnpm db:migrate`). [docs/contributing/migrations.md](docs/contributing/migrations.md).
- **Registries, not lists.** Anything a user can see, run, set or bind is declared once, as an entry of a registry kind. The rules apply repo-wide. Run `pnpm registry where <thing>` before adding one; `ls [kind]` lists entries, `brief <surface>` a surface's rules. `pnpm agent:terms [agent]` answers which runs each agent's sign-ins may start, from its vendor's terms. Adding a kind, entry, guard or provider: [docs/contributing/registry.md](docs/contributing/registry.md).
- **Tests ship with code, at its seams, once its shape settles.** A bug fix starts with a test that fails on the bug, at the highest seam that shows it; that includes a behaviour defect a reviewer finds in an open PR, while a finding about style, copy, naming or visuals needs none. A feature may start as a spike; before its PR is ready it has tests at its public seam or a journey, not on internals. Coverage floors are a ratchet, not a target. Fix the implementation, not the test, except a test of behaviour that `docs/internals/` decides differently, or one that breaks and asserts something this list forbids; delete that test and name it in the PR. Every test:
  - covers something a person or a calling agent would notice if it broke, at the highest seam that shows it: a journey, an HTTP route, or a public method with a real database;
  - asserts what is seen, stored or returned, and the count and order of events. It finds things by role and a loose name, and never asserts elapsed time, pixel sizes, class names, whole-region snapshots, which internal function was called, or exact UI copy beyond the words a person acts on (Approve, Decline, Stop, Continue, the error rows);
  - asserts every claim in its name, and every value a step takes as a parameter;
  - asserts the exact value, code or message, with a fixture the broken code would fail on: no bare `toBeInstanceOf`, `toBeDefined` or `>= 1`, no `expect` inside an `if`, a loop or a mock;
  - fails, or is skipped by name with its cause, when it cannot set up its condition; an assertion gated to one platform needs a CI leg on that platform.

  No PR is required to add a spec: a cosmetic, scroll or threshold change shows a recording or screenshot in the PR instead. Write no mock of an API response that the real API with the fake agent can produce, and no test of a data shape older than the current baseline.

  How: [docs/contributing/testing.md](docs/contributing/testing.md).
- **Keep indentation as found.** Never convert tabs to spaces or back.

## Writing
- Comments, test names, commits and PR text explain current behaviour to a reader who was not in the conversation. Cite a public issue when the story is long; never a review round, a chat or a board card.
- A comment carries one non-obvious constraint in three lines or fewer.
- Name other products only where a doc identifies an integration, such as the supported agents.
- Docs say each rule once. `node scripts/docs-check.mjs` holds every Markdown file to paths and scripts that exist, and keeps the required docs present.

## UI changes
A change under `apps/web` follows [GUIDELINES.md](apps/web/design/GUIDELINES.md) and [CONTRIBUTING.md → UI changes](CONTRIBUTING.md#ui-changes).

## Docs
docs.prismalens.io holds the user docs; they live outside this repo. A PR that changes what a user does links the website PR or a docs issue. `README.md` is the front page, `apps/runtime/README.md` the npm page with one line per command, and other package READMEs link the website.

`docs/internals/` states what PrismaLens does and explains how it is built: the behaviour a person can rely on, the decisions and their reasons, constraints that span packages, and what the code alone doesn't show. It never lists fields or files, narrates control flow or summarises PRs. When a decision changes, rewrite or delete its text; never append a second account. A rule a check can hold becomes the check. The pages by area: agents 02, threads 03, projects 04, git 05, agent tools 06, CLI and desktop 07, trust 08, browser 09, faults 10.
