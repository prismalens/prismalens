# AGENTS.md

PrismaLens is a local app for talking to the coding agents a person already uses, in threads; a thread can also work in a project's git worktree or checkout. It is a pnpm + Turborepo monorepo: Express API, React UI on Vite, Prisma on SQLite, and the `prismalens` CLI that bundles them. Read [docs/README.md](docs/README.md) first: what PrismaLens is and how it is built. [CONTRIBUTING.md](CONTRIBUTING.md) is the process, [docs/scale.md](docs/scale.md) the scale every choice is judged against.

## What makes it PrismaLens

**Your agents, your way, any time.** A thread isn't locked to the agent it started with. Switch the agent, the model, the permission level or the effort mid-conversation and the work carries on.

**Bring what you have.** Your subscriptions, your sign-ins, the CLIs already on your machine. PrismaLens picks them up instead of asking you to set things up again.

**On your machine.** Your code, your threads and your data stay local. No PrismaLens server sits between you and your agent.

**Agents finish the job.** Where the agent has a tool for something, such as opening a pull request, it runs the same operation as your button, so a task can go from a question to a pull request without you stepping in.

**Obvious to use.** A first message gets an answer in seconds. Adding a project and getting to a first pull request takes minutes, not a setup guide.

## Not PrismaLens

- Nothing from monitoring or on-call work: no alerts, no services to watch, no outages to look into.
- No caps on turns, messages or time.
- No Plan or Steps tab.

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

- **`docs/product/` says what PrismaLens does, and `docs/internals/` how it is built.** Where code or a test disagrees with a page in either, the code or the test is wrong. Where the code does less than a page says, the code is unfinished. Read an area's pages before changing it.
- **A new setting is agreed before it is built.** Propose it in an issue; once agreed, it is named on its area's page and then built. Don't add one in passing. [What a setting is](docs/product/README.md#settings).
- **Migrations are append-only.** Installed databases exist, so never delete, edit, rename or squash a migration under `packages/@prismalens/database/prisma/sqlite/schema/`; a schema change is a new one (`pnpm db:migrate`). [docs/operations/migrations.md](docs/operations/migrations.md).
- **Registries, not lists.** Anything a user can see, run, set or bind is declared once, as an entry of a registry kind. The rules apply repo-wide. Run `pnpm registry where <thing>` before adding one; `ls [kind]` lists entries, `brief <surface>` a surface's rules. `pnpm agent:terms [agent]` answers which runs each agent's sign-ins may start, from its vendor's terms. Adding a kind, entry, guard or provider: [docs/operations/registry.md](docs/operations/registry.md).
- **Tests ship with code, at its seams, once its shape settles.** A bug fix starts with a test that fails on the bug, at the highest seam that shows it; that includes a behaviour defect a reviewer finds in an open PR, while a finding about style, copy, naming or visuals needs none. A feature may start as a spike; before its PR is ready it has tests at its public seam or a journey, not on internals. Coverage floors are a ratchet, not a target. Fix the implementation, not the test, except a test of behaviour that `docs/product/` or `docs/internals/` decides differently, or one that breaks and asserts something this list forbids; delete that test and name it in the PR. Every test:
  - covers something a person or a calling agent would notice if it broke, at the highest seam that shows it: a journey, an HTTP route, or a public method with a real database;
  - asserts what is seen, stored or returned, and the count and order of events. It finds things by role and a loose name, and never asserts elapsed time, pixel sizes, class names, whole-region snapshots, which internal function was called, or exact UI copy beyond the words a person acts on (Approve, Decline, Stop, Continue, the error rows);
  - asserts every claim in its name, and every value a step takes as a parameter;
  - asserts the exact value, code or message, with a fixture the broken code would fail on: no bare `toBeInstanceOf`, `toBeDefined` or `>= 1`, no `expect` inside an `if`, a loop or a mock;
  - fails, or is skipped by name with its cause, when it cannot set up its condition; an assertion gated to one platform needs a CI leg on that platform.

  No PR is required to add a spec: a cosmetic, scroll or threshold change shows a recording or screenshot in the PR instead. Write no mock of an API response that the real API with the fake agent can produce, and no test of a data shape older than the current baseline.

  How: [docs/operations/testing.md](docs/operations/testing.md).
- **Keep indentation as found.** Never convert tabs to spaces or back.

## Writing
- Comments, test names, commits and PR text explain current behaviour to a reader who was not in the conversation. Cite a public issue when the story is long; never a review round, a chat or a board card.
- A comment carries one non-obvious constraint in three lines or fewer.
- Name other products only where a doc identifies an integration, such as the supported agents.
- Docs say each rule once. `node scripts/docs-check.mjs` holds every Markdown file to paths and scripts that exist, and every tracked file to not pointing at private notes.

## UI changes
A change under `apps/web` follows [GUIDELINES.md](apps/web/design/GUIDELINES.md) and [CONTRIBUTING.md → UI changes](CONTRIBUTING.md#ui-changes).

## Docs
docs.prismalens.io holds the user docs; they live outside this repo. A PR that changes what a user does links the website PR or a docs issue. `README.md` is the front page, `apps/runtime/README.md` the npm page with one line per command, and other package READMEs link the website.

`docs/product/` states what PrismaLens does: the behaviour a person can rely on, one page per area, with an optional feature marked in its first line ([core and optional](docs/product/README.md#core-and-optional)). `docs/internals/` explains how it is built: the decisions and their reasons, constraints that span packages, and what the code alone doesn't show. `docs/operations/` is how to work on the project: migrations, previews, journeys, testing, the registry and releases. The first two list no fields or files, narrates control flow or summarises PRs. When a decision changes, rewrite or delete its text; never append a second account. A rule a check can hold becomes the check. [docs/README.md](docs/README.md) lists the pages.
