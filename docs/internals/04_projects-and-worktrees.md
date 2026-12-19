# Projects and worktrees

A project is a folder the user added: usually a git repository, sometimes a plain folder or a git URL. A thread in a project works in a workspace, normally a fresh git worktree of the project. For a local repository, a person can instead let the thread work in their own checkout.

## Where it lives

- **Projects**: `packages/api/src/modules/repositories/`. Adding, importing and removing projects, project scripts, and what a new thread starts from.
- **Workspaces**: `packages/api/src/modules/run-workspaces/` for settings and cleanup; `packages/api/src/core/harness/run-worktree.ts` for where workspaces go and how branches are named; `packages/@prismalens/agent-host/src/workspace/` for the git mechanics.
- **Sharing a checkout**: `packages/api/src/infrastructure/dispatch/checkout-lease.ts` and `folder-lock.ts`.
- **Shapes**: `packages/@prismalens/contracts/src/schemas/repository.ts`.

## How it works

**Worktrees, so the user's trust carries over.** A run works in a `git worktree` of the user's repository, so whatever trust the user gave that repository in their agent applies to the run too. The only state PrismaLens keeps beside a workspace is a small sidecar file outside the checkout.

**Branch names are always valid.** Thread branches are `pl/<...>`, and project names pass through a slug so no name can make an invalid ref.

**Borrowing the user's checkout.** When a thread works in the user's own checkout, PrismaLens itself only reads it: a few read-only git commands, with writes refused in code before git sees them. One live run holds a checkout at a time, through a lease. Which way a project works is remembered per project, and a thread never switches between the two.

**Plain folders.** Without git, a run works in place. Turning the folder into a repository waits until no run or lease is near it.

**One project per folder on disk.** Paths are resolved to the disk's own name, through links, junctions, short names and case, so two spellings of one folder are one project. Those reads are time-boxed so a stalled drive can't hold up requests.

**Import suggests repositories, not worktrees.** When a scan finds a linked worktree, it suggests the worktree's main checkout instead.

**URL projects share a mirror.** Each git URL gets one bare mirror under app data, and its threads branch from it.

**Multi-repo workspaces.** A workspace can hold several repositories, one checkout each, and the agent gets both the workspace folder and the primary repository as working directories.

**Removing a project hides it.** Removal hides the project with its threads and schedules; nothing on disk or on the code host is deleted, and adding the same folder again brings it all back. Running threads must stop first: if one won't stop, nothing is removed.

**Cleanup.** An hourly sweep removes finished runs' workspaces by the user's rule. A live run's workspace is never touched, and a run cut off by a restart is kept so it can resume.

## Names

The UI says "project"; the database, routes and files say "repository". Services, from the alert side, can still link several repositories.