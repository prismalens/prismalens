# Testing

The rules every test is held to are in `AGENTS.md` → *Invariants*. This page is the how.

## When to write which test

Test behaviour once its shape settles. The app changes weekly, so a test pins what a user or caller sees, not how the code does it.

- A bug fix starts with a test that fails on the bug, at the highest seam that shows it (a journey, a route, a service's public method), then the fix.
- A feature may start as a spike. Before its PR is ready it has tests at its public seam, or a journey, for the behaviour it ships. A test that breaks on a behaviour-preserving refactor tests the wrong thing: write none first for internals the next change will move.
- A change cleans up the test files it touches: cut tests of DOM, framework or language basics, type-checker guarantees, implementation details, or another test's claim at the same seam; move a slow or timer-based test that guards real behaviour to a fake clock or an event wait; keep real-time race guards, coverage floors and any test that alone kills a mutant; list each cut in the PR body.
- Coverage shows a reviewer what is untested. Each package's floor in its `vitest.config.ts` is a ratchet: raise it, never lower it. On a PR, the *Unit tests* job lists the added lines no test runs, in its summary and as notices on the diff (`scripts/changed-line-coverage.mjs`); it never fails.

A frontend unit test that reaches the API fails (`packages/frontend/src/test-setup.ts`): mock the hook or give the component the data it reads. Every PR touching `packages/frontend` ships or extends a spec covering its changed surface.

## Time and timeouts

On CI, an api or frontend test that spends over 40% of its timeout fails (`VITEST_TIMEOUT_BUDGET`, read by `scripts/lib/timeout-budget-reporter.mjs`; each turbo test task passes the variable through).

`test-later` in `ci.yml` runs the api's tests again with the clock 40 days ahead (libfaketime). It runs every api test but `test/scenarios/agent-browser.int.spec.ts`, whose real browser has no coherent clock. So a test written against today's date fails on its PR: use fake timers or a measured timeout.

API code reads time and signals through `src/core/clock.ts` and `src/infrastructure/dispatch/process-signals.ts`; Biome forbids direct calls.

An api `*.spec.ts` is small: fake clock, no database, process or socket (Biome forbids `child_process`), 1 s a test. A `*.int.spec.ts` is medium: real SQLite, git and timers, a timeout 3x its slowest test, at least 5 s.

## Journeys and scenarios

The core loop's journeys are written once and run on every target: [journeys.md](journeys.md). Journeys (`packages/frontend/e2e/features/*.feature`) and the API lifecycle scenarios (`packages/api/test/scenarios/`) make every precondition through the product: an alert from the fake Alertmanager through the real webhook, a run by the fake ACP agent, an operator's click or API call. Nothing is seeded or written to the database by hand; the e2e stack's demo seed is only for screens that read. A walk finding is fixed together with the journey or scenario that would have caught it. How to write one, run the suite and read its reports: `packages/frontend/e2e/README.md`.

## Flaky e2e tests

A test that passes only on a retry is quarantined, not retried. Tag it `@quarantine` with its open `bug` issue's number on the same line as the tag, one issue per test:

```gherkin
  # Quarantined: #891 - the inbox's new-alert-row journey passes on its first attempt
  @quarantine #891
  Scenario: A new alert's row appears without a reload
```

It then runs in the non-blocking `chromium-quarantine` and `journeys-quarantine` projects, and the issue closes only when the tag comes off. On the default branch a failing one opens or updates the `Quarantined e2e tests failing` issue.

`pnpm quarantine:check` (`scripts/quarantine-check.mjs`) runs in `pnpm format-and-lint` and reads issue state through `gh`. It fails when a tag names no open issue on its own line, when more than 5 tags exist, or when a named issue is 14 or more days old. Past the limit, fix or delete a test.

## One CI job, alone

`e2e-browser.yml` takes dispatch inputs: legs, spec filters, a title regex and a repeat count. Each picked leg runs every filtered test:

```bash
gh workflow run e2e-browser.yml --ref <branch> -f linux='[1]' -f windows='[]' -f specs=e2e/thread-list -f repeat_each=10
```

`pnpm ci:local <job|file:job> [--shard N] [-- act args]` runs a Linux job and its needs under act 0.2.98 in the image `.actrc` pins by digest. On Windows, run it from a clone inside a WSL distro with Docker. Its defaults (host network, 2 Playwright workers, empty Docker credentials) are explained in `scripts/ci-local.mjs`. act ignores `concurrency`, `timeout-minutes` and OIDC; hosted CI stays the proof.

## The agent loop

A PR never waits on a live model, and nothing here spends money on one.

| Check | Model | Runs |
| --- | --- | --- |
| `test`, `packed-intake`, `packed-upgrade-smoke`, `gate-side-checks` | the scripted ACP agent, `scripts/fakes/fake-acp-agent.mjs` | on a PR that changes what they read (`ci.yml`, `proofs.yml`); side checks on three OSes nightly and on `main`, Linux only on a release PR |
| `harness-admission`: the admission (R1-R11) and the behaviour matrix, one leg per agent | the real pinned agent, its model calls served by aimock from `scripts/fakes/scenarios/` | `main`, nightly; non-draft PRs with the `agents` tier on: release, pin-bump, no-code, `full-ci` or `tool-search` (`proofs.yml`) |
| protocol probe and pin bump | none | nightly and daily (`agent-release-watch.yml`) |
| `harness-admission-live`, `packed-intake-live` | the real pinned OpenCode on its free model | on dispatch with `live`, and before a release (`nightly.yml`) |

Tier-1 legs (opencode, claude-code, codex) gate; tier-2 legs (gemini, deepagents) do not. A row's `tested` version equals the pin CI installs (its `pin.json`, checked by `harness-pins.test.ts`) and moves only in a merged bump PR.

A pinned agent installs from its lock in `scripts/agent-locks/<agent>/` (`npm ci`, or `uv pip sync` of a hashed `requirements.lock`), the same bytes on every runner (#1154); latest legs stay unlocked. After a pin moves, `node scripts/agent-locks.mjs regen` rewrites the locks; `check` (in `format-and-lint`) fails until it has run.

Run one agent's qualification with the agent on PATH at its pin:

```bash
pnpm --filter "@prismalens/contracts..." build
node scripts/admission-fake.mjs claude-code "$PWD" --repeat 3   # --only admission|matrix, --rows a,b, --journal
```

Each matrix row is one file in `scripts/fakes/scenarios/rows/`; its README says what a row holds and how to turn a user's failed run into one.
