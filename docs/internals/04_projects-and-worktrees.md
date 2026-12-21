# Projects and worktrees

A project is a folder the user added: usually a git repository, sometimes a plain folder or a git URL. A thread in a project works in a workspace, normally a fresh git worktree of the project. For a local repository, a person can instead let the thread work in their own checkout.

## Where it lives

- **Projects**: `packages/api/src/modules/repositories/`.
- **Workspaces**: `packages/api/src/modules/run-workspaces/` for settings and cleanup; `packages/api/src/core/harness/run-worktree.ts` for paths and branches; `packages/@prismalens/agent-host/src/workspace/` for git.
- **Sharing a checkout**: `packages/api/src/infrastructure/dispatch/checkout-lease.ts` and `folder-lock.ts`.
- **Shapes**: `packages/@prismalens/contracts/src/schemas/repository.ts`.

## How it works

**Worktrees, so the user's trust carries over.** A run works in a `git worktree` of the user's repository, so whatever trust the user gave that repository in their agent applies to the run too.

**Branch names are always valid.** Thread branches are `pl/<...>`, or the prefix the app or project sets; names pass through a slug.

**Borrowing the user's checkout.** When a thread works in the user's own checkout, PrismaLens itself only reads it, with writes refused in code. One live run holds a checkout at a time, through a lease. A thread never switches between the two.

**A project's settings sit over the app's.** Each value inherits alone, so an app change reaches every project that has not set its own; an empty value is a choice, not inheritance. Only the owner edits them, because setup and teardown run on the host.

**Repositories in a folder are found, not declared.** A bounded scan adds what it finds and never drops what it missed. Threads do not use the list yet.

**A project outlives its folder.** When the folder is gone, Locate keeps the project's id, threads and settings, and repairs its worktrees' links.

**Plain folders.** Without git, a run works in place. Turning the folder into a repository waits until no run or lease is near it.

**One project per folder on disk.** Paths are resolved to the disk's own name, through links, junctions, short names and case, so two spellings of one folder are one project.

**Import suggests repositories, not worktrees.** When a scan finds a linked worktree, it suggests the worktree's main checkout instead.

**URL projects share a mirror.** Each git URL gets one bare mirror under app data, and its threads branch from it.

**Multi-repo workspaces.** A workspace can hold several repositories, one checkout each.

**Removing a project hides it.** Removal hides the project with its threads and schedules; nothing on disk or on the code host is deleted, and adding the same folder again brings it all back. Running threads must stop first.

**Cleanup.** An hourly sweep removes finished runs' workspaces by the user's rule. A live run's workspace is never touched, and a run cut off by a restart is kept so it can resume.

## Names

The UI says "project"; the database, routes and files say "repository". Services, from the alert side, can still link several repositories.