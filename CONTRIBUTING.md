# Contributing to prismalens

prismalens is open source (Apache-2.0) and **not accepting outside code contributions yet**. Bug reports, feature requests and discussions are welcome through the issue templates; anything security-sensitive goes to [SECURITY.md](SECURITY.md), never a public issue. When outside code contributions open, they take a DCO `Signed-off-by` and the one-time [CLA](CLA.md); until then neither applies, and maintainers and their agents work as below.

## Setup

Node 24 (`.nvmrc`) and pnpm through `corepack enable`. The commands every change runs are in [AGENTS.md](AGENTS.md#commands). Beyond them:

- `pnpm setup:worktree` makes a fresh clone or worktree ready: install, Prisma client, registry, build. It is safe to rerun, and a worktree on the same commit restores the build from the shared turbo cache.
- `pnpm db:init && pnpm dev` runs the API and UI locally. In dev the browser pairs itself on its first request (`PRISMALENS_DEV_PAIR=off` to pair by hand). A fresh database starts empty: `db:init` only applies migrations.
- `pnpm dev:desktop` runs the Electron app against the dev server, with hot reload.
- A source checkout uses its own dev home, `~/.prismalens-dev/<checkout>-<hash>`; `PRISMALENS_HOME` moves it.
- Export `PRISMALENS_TELEMETRY=internal` in your shell profile, so your own testing is never counted as an install. `pnpm dev` and the test scripts that boot the app default to it.

## Making a change

1. Branch off `main`; every change lands through a pull request.
2. Ship tests with the change: [docs/operations/testing.md](docs/operations/testing.md).
3. `pnpm typecheck` is TypeScript 7 over every package plus the [Effect checker](docs/operations/testing.md#the-effect-checker) over the runtime and agent-host. Run `pnpm typecheck && pnpm test` and `pnpm format-and-lint`. CI runs them too, on Linux, plus the checks named in [.github/workflows/README.md](.github/workflows/README.md). A local failure that the base branch shows too is not yours: name it in the PR's proof and let CI rule.
4. Title the PR as a [Conventional Commit](https://www.conventionalcommits.org/); a required check enforces it. A single PR squash-merges, so its title becomes the commit on `main`. The body follows `.github/PULL_REQUEST_TEMPLATE.md`, including with `gh pr create --body`.
5. Never commit secrets or private content. Fixtures and log excerpts are synthetic.
6. A fix that touches turn snapshots or turn start passes the api suite three times before merge (`gh workflow run proofs.yml -f suite=api-repeat --ref <branch>`), and its PR says so.

A schema change is a new migration: [docs/operations/migrations.md](docs/operations/migrations.md).

### Closing issues

Write one keyword per issue, `closes #a, closes #b`; `closes #a, #b` links only #a. A keyword counts only when the PR merges into `main`, so check `gh pr view --json closingIssuesReferences` after opening, and again after a stacked PR retargets. A PR that finishes part of an issue writes `refs #n`. An umbrella issue is closed by hand once its Done when is met, never by a keyword.

### Landing a stack

A stack is PRs based on each other's branches. Land it with **Create a merge commit**, not a squash: the bottom PR's commits join `main`, the next PR retargets with the same head, and its green checks stand. A squash would make every PR above it need a merge-up push and a new CI run. Never run `git merge -s ours origin/main` on a stack PR: it drops every other change on `main`.

## UI changes

The look is held by checks first and review second; the rules are in [apps/web/design/GUIDELINES.md](apps/web/design/GUIDELINES.md).

- Imports go downward: `components/ui` imports nothing above it, `components/kit`, `shared` and `icons` import no feature folder, no component imports `routes`, and `lib` and `hooks` import no component.
- Only `components/ui` imports a behaviour library: [basic parts](apps/web/design/GUIDELINES.md#basic-parts).
- A folder listed in [view-folders.cjs](apps/web/view-folders.cjs) takes its data as input: no `lib/api`, oRPC, TanStack Query or store imports. `pnpm format-and-lint` checks these three rules from [import-rules.cjs](apps/web/import-rules.cjs).
- The React Compiler builds `apps/web`, unit tests and stories included. A file it breaks opts out with `"use no memo"` at the top, with the reason beside it. So does a component that reads action or cron-word state while drawing; `apps/web/src/compiler-optouts.test.ts` holds that.
- Always: `pnpm --filter @prismalens/frontend ui:check:static`.
- When a screen changes, show it: a recording or screenshots in the PR.
- A structural change (navigation, the composer, a whole screen) also gets the review in [JUDGE.md](apps/web/design/JUDGE.md).

The PR body lists the before and after shots, every user-facing string added or changed, and whether [CAPABILITIES.md](apps/web/design/CAPABILITIES.md) changed.

## Releases and docs

Releases, milestones and the phase-gate walk: [RELEASING.md](RELEASING.md); the pipeline behind them: [docs/operations/release-pipeline.md](docs/operations/release-pipeline.md). Product docs live on [docs.prismalens.io](https://docs.prismalens.io), built from `prismalens.io:docs/`; `AGENTS.md` → *Docs* says which changes need them.

Every Markdown file here may name only paths and scripts that exist, and no tracked file may point at private notes (`node scripts/docs-check.mjs`).

## License

[Apache License 2.0](LICENSE); see also [NOTICE](NOTICE). New source files open with the two-line SPDX header their neighbours carry; `scripts/spdx-headers.test.mjs` checks it under `packages/`.
