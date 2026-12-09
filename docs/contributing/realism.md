# Checks that fail where users meet bugs

The rules behind #1372. Each names the check that holds it.

## Warnings

A WARN or ERROR line nobody expected fails the check that printed it:

- `pnpm install` and `pnpm build` in `ci.yml`'s `build` job, and the ubuntu unit-test steps, through `scripts/warnings-gate.mjs`;
- the app's log during an E2E test, through the Playwright reporter `packages/frontend/e2e/server-warnings.ts`, which names the test.

Each check allows only what `scripts/warnings/<check>.json` names, every entry with its reason and an issue. Fix the cause before you add an entry; a test that drives a failure on purpose should assert its warning.

## Minimal PATH

`scripts/system-tools.json` lists each OS tool the app launches and the system directories a service manager gives it. `packages/api/src/infrastructure/system-tools.int.spec.ts` launches every one on only those directories, and the E2E stacks run the built app on them on Linux, Windows and, on `main`, macOS. A new spawned command fails `scripts/check-spawn-hidden.test.mjs` until it has an entry.

## Real time

A test that reads a real file's mtime, ctime or atime pins it first with `utimesSync`; `scripts/check-real-mtimes.mjs` in `pnpm format-and-lint` fails it otherwise.

## Reruns

A job that failed or was cancelled on an earlier attempt of its run and passes now fails `CI gate` (`node scripts/ci-gate-report.mjs reruns`). Only infrastructure evidence spares it: GitHub's annotation that no runner took the job, or a network fault in a checkout, setup, cache or artifact step. Fix the cause and push.
