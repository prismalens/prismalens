# CLI and desktop

`pl`, also installed as `prismalens`, is a small CLI over the backend. `pl up` starts the backend and the UI it serves as one process on one port, with SQLite and no other services. The desktop app is a launcher: it runs the same backend, adds a tray, notifications and updates, and opens a window on it.

## Where it lives

- **CLI**: `apps/runtime/bin/prismalens.ts` is the entry; commands are in `apps/runtime/src/cli/` (`up`, `doctor`, `pair`, `clean`, `reset`, `upgrade`, `service`).
- **npm launcher**: `scripts/launcher/launcher.mjs`, with no dependencies.
- **Desktop**: `apps/desktop/src/`.
- **Home, channels and updates**: `apps/runtime/src/host/config/utils/`.
- **Install owners**: the `installOwner` registry kind in `packages/wire/src/providers`.

## How it works

**A home and an install root.** The home (`PRISMALENS_HOME`, by default `~/.prismalens`) holds data, secrets, logs and worktrees. The install root (`PRISMALENS_INSTALL_DIR`) holds runtimes. They must not nest. A source checkout gets its own dev home, never an installed one. The launcher, install scripts and config package share one precedence, pinned in `scripts/install/home-roots.json`.

**A home is marked.** `home.json` is the first file written in a home. An unmarked folder that isn't empty is inspected read-only and refused before any command runs.

**One backend per home.** A lock records the running backend's process and port. A second launcher attaches to it instead of starting another, and the desktop app does the same.

**Two kinds of channel.** The install channel is how this copy arrived: npm, an installer, Homebrew, Scoop or the desktop app. The release channel is stable or nightly, stored in the home so `pl upgrade` can read it without the backend.

**npm carries a launcher, not the app.** The npm package downloads and verifies a standalone runtime and keeps a pointer to it. Nightlies are runtimes the pointer can switch to; they are never published to npm.

**Upgrade is a trial until the new version commits.** Before it starts any agent, schedule or cleanup, a new version finishes a pending restore, migrates and reads every table, then commits to the home. If it fails before that, the old database comes back; `pl upgrade` and the app's Install and restart also bring back the previous version where its channel can. After the commit nothing goes back by itself, because people and agents write to the new database: a version that then can't start stays, and says why and what to do. The next start finishes a restore cut short. Stable refuses a database a nightly migrated past it, so switching back waits for a newer stable.

**The Windows service** is a scheduled task running `pl service run`, which supervises `pl up`: Task Scheduler sees no exit code from a windowless console. Stopping disables the task and its trigger.

**`pl doctor`** runs the same diagnostics as the About page; only required checks fail it.

## Constraints

- The launcher copies the version-order rules because it has no dependencies; keep it in step with `apps/runtime/src/host/config/utils/version-order.ts`.
- The desktop app stops its backend over IPC rather than a signal, because on Windows a kill skips releasing the lock.

Release mechanics are in [RELEASING.md](../../RELEASING.md) and [VERSIONING.md](../../VERSIONING.md).
