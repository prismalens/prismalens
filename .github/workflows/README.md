# Workflows

Each workflow's header says what it does and when it runs. This file adds what YAML cannot: what blocks a merge, what to keep true when editing, and what workflows need from repository settings.

## The merge gate

Ruleset `18441175` on `main` is the authority. Edit it with `gh api repos/prismalens/prismalens/rulesets/18441175`; no file declares it, so none goes stale. Requires:

| Required check | Published by |
| --- | --- |
| `CI gate` | `ci.yml`, job `ci-gate` |
| `Validate PR title (conventional commits)` | `pr-title.yml`, job `validate` |

It also sets `required_review_thread_resolution: true`: an unresolved review thread blocks merging with no workflow in the path. Nothing else blocks a merge.

- `CI gate` fails unless every job it `needs` succeeded, and accepts a skipped job only where `scripts/ci-plan.mjs` says `false` for that job's tier. When red, it labels each failed job `failed`, `timed out`, `never started` or `cancelled mid-run` (`scripts/ci-gate-report.mjs`), and says when `gh run rerun --failed` is enough.
- A red gate means the code is wrong, never that a free model was slow or refused (#884): no job spends a model call (#914).
- `strict_required_status_checks_policy` is `false`. With many PRs open, strict would make every merge invalidate the rest; the push run on `main` is the backstop for two green PRs that break `main` together.
- There is no merge queue in the ruleset (#1023): a PR can merge without a run on top of current `main`. `ci.yml` and `pr-title.yml` also run on `merge_group`, so a queue can be switched on without a workflow edit. A merge group plans like a push to `main`. `pr-title.yml` passes there with its title step skipped.
- A check that must block a merge joins `CI gate`'s `needs`. A separate workflow file is advisory, because the ruleset requires only the two contexts above. Prefer native GitHub rules to emulating ones.

## What a CI run runs

The `changes` job runs `scripts/ci-plan.mjs`, whose header lists the tiers and what turns each on. The tier outputs gate the jobs in `ci.yml`; `CI gate` waits on all of them.

- Turbo's graph (`turbo ls --affected`) decides a package's tiers, so a new package needs no list. A path outside every package that `OUTSIDE` in `scripts/ci-plan.mjs` does not name turns every tier on, and so does a failed turbo call. An edit to `ci.yml` or `proofs.yml` runs the edited jobs and their dependents (`WORKFLOW_JOBS`). PR unit tests cover affected packages unless an outside path needs `code`. A renamed file counts under both its names.
- Agent pins and qualification edits run qualification alongside code. `reused` releases await successful base CI instead of repeating tests and lint. Push to apply `full-ci`. Manual proofs run with `gh workflow run nightly.yml --ref <branch>`.
- A draft release PR plans `defer`: nothing runs and `CI gate` is red on purpose until the PR is marked ready, which starts the run.
- A draft PR plans `draft`. It runs lint, `build`, affected unit tests, `e2e-changed` and, when planned, the Linux ownership proof; the rest waits for the ready run. Its plan job, `Plan (draft)`, never counts as a ready pass.
- A PR check shows the job's `name:`; `needs:` uses the job id. Every check that runs the packed tarball starts with `Tarball:`.
- One build per run (#885): `build` saves turbo's cache under `turbo-<os>-<sha>`; `test`, `pack`, `e2e`, proofs restore it. `test-coverage` holds the api legs' floors. `proofs.yml` and `cli-smoke-cross-os.yml` reuse `Pack npm tarball`'s artifact.
- PRs prove install ownership on Linux; macOS and Windows run nightly until INSTALL1 lands.
- `ci-rerun-unstarted.yml` reruns a failed `CI`, `Standalone CLI build`, `Nightly` or `Cross-OS CLI smoke` run once, when its only red jobs never got a runner or failed on a network fault their log names.

## `e2e-browser.yml`

The suite runs as 8 shards plus two reset legs, each on its own runner with its own stacks, within a 15-minute limit. The reset legs split the `@reset-data` tests, and `reset-2` then runs those tagged `@quarantine`, which leave the `chromium` and `journeys` projects and run under `continue-on-error`. `behaviour` reads the shards' reports for `@behaviour:` coverage. `e2e-browser-mobile.yml` runs the `@responsive` journeys nightly and by hand, never on a PR. Dispatch inputs pick legs, specs and repeats.

## `nightly.yml`

- The schedule does nothing until the repository variable `NIGHTLY_ENABLED` is `true`. `agent-release-watch.yml`, then `cli-smoke-cross-os.yml`, follow it by `workflow_run`. Publishing the nightly prerelease needs `NIGHTLY_PUBLISH` (RELEASING.md, "Nightly").
- Its `report` job keeps one issue titled `Nightly CI failing`, found by that exact title: a red night opens or rewrites it, a recurrence reopens it, a green night closes it. A cancelled or skipped `proofs` run and a failed `Live:` job count as red. On dispatch `report` only prints what it would do unless its input is on.
- The `Live:` jobs check that the pinned OpenCode and its own free model still complete a thread, keyless (#1085). The intake passes on 2 valid reports of 3, then one run cut off by a restart must resume. They run every scheduled night and on dispatch with `live`; the agent version is its pin, not the latest release (#639, #712).
- Release gate: dispatch on `main`, not on a PR branch, with `ref` set to the release PR's base SHA, and link the run from the PR: `gh workflow run nightly.yml --ref main -f ref=<sha> -f live=true`.
- Each packed-intake attempt uploads its event stream as `intake-events-attempt-<n>`, kept 30 days.
- Agent qualification runs its 3 admissions one at a time, because each writes a probe file into the checkout. Its 3 behaviour matrices run at once on Linux only, where `/proc` lets the `cancel` row tell its own tool process from another run's (#885).

## `agent-release-watch.yml`

It probes each agent row at its channel's latest release and at its pin on Linux, Windows and macOS, and moves the pins. None is required or spends a model call.

- A red daily leg (or a dispatch with `file-issues`) opens or rewrites one issue per agent and OS titled `Agent probe failing: <agent> on <os>`.
- The `bump` job calls `agent-bump.yml` once per agent. A release past its soak (default 3 days) that passes Linux, macOS and Windows moves `pin-bump/<agent>`'s pull request; else it is held on the issue `Agent pin bumps held`. `models` refreshes the catalogue.
- Pins: each agent's `pin.json` (`scripts/agent-pins.mjs`), `@prismalens/agent-adapters`; locks: `docs/contributing/testing.md`.

## Review is advisory; unresolved threads block

`claude-code-review.yml` and `claude.yml` are managed caller stubs: the logic lives in `gh-workflows:.github/workflows/claude-code-review.yml` and `claude.yml`, so do not add logic here. `.github/claude-review.yml` sets the lane's admission to label: only a PR labelled `claude_review` gets the Claude review. CodeRabbit automatically reviews eligible non-draft PRs targeting the default branch once. The `coderabbit_skip`, `blocked` and `parked` labels exclude PRs from automatic review. Existing title and path filters apply. A maintainer can request a follow-up with `@coderabbitai review`. Any unresolved thread, from a reviewer or a human, blocks the merge.

A reviewer that posts nothing leaves a PR that merges unreviewed; the callee's `announce` job upserts one advisory comment per PR saying whether the reviewer published for that head; nothing gates on it.

- The stub's `permissions:` block is a ceiling; each callee job declares its own subset. `review` and `verify` run a model over diff text an attacker can influence and must never acquire a write: an injected prompt would then reach a job that can resolve review threads.
- Fork PRs get no secrets; the lane skips them.

## Gate-writers

No workflow in this repo holds `statuses: write` or `checks: write`; keep it that way. Required checks match by context name with no integration pin, so any workflow that can post a status named `CI gate` satisfies the gate. Adding either permission needs a decision recorded on #301.

## Editing a workflow

- Every external `uses:` is a full commit SHA with its version in a comment; `scripts/workflow-pins.test.mjs` enforces it.
- A job that could publish (a `publish` or release upload, an id-token, a reusable-workflow call) must match `scripts/workflow-publishers.json`; `scripts/workflow-publishers.mjs` fails on any change to that set.
- Set `timeout-minutes` on every job except one that calls a reusable workflow, which cannot (`scripts/workflow-pins.test.mjs`).
- `release.yml` and the two `publish-*.yml` keep their file names because npm's trusted-publisher setting names the workflow file.
- The caller stubs for `prismalens/gh-workflows` keep the names `gh-workflows:scripts/setup-repo.sh` checks for.

## Secrets and variables

| Name | Used by | Without it |
| --- | --- | --- |
| `RELEASE_PAT` | `release.yml`, `agent-release-watch.yml`, `dependabot-app-lock.yml` (Dependabot secret) | PRs they open start no CI; `release.yml` falls back to `GITHUB_TOKEN` (`docs/contributing/release-pipeline.md`); a stale app lock stays red |
| `PACKAGE_MANAGERS_TOKEN` | `release.yml` | the release run fails at the Homebrew and Scoop step |
| `CLAUDE_CODE_OAUTH_TOKEN` | `claude.yml`, `claude-code-review.yml`, `release-journey.yml` | none can run |
| `REVIEW_TELEMETRY_URL`, `REVIEW_TELEMETRY_TOKEN` | the review stubs, `pr-state.yml`, `review-findings-sweep.yml`, `telemetry-health.yml` | review telemetry is not reported |
| `RELEASE_ENABLED`, `NIGHTLY_ENABLED`, `NIGHTLY_PUBLISH` (variables) | `release.yml`, `nightly.yml` | the release, the nightly and its publication stay off |
| `NIGHTLY_PACKAGE_MANAGERS` (variable) | `nightly.yml` | no nightly tap or bucket push |
| `E2E_*` (`e2e-real`) | `real-demo.yml` | it cannot run |
