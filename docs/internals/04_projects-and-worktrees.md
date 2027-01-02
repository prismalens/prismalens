# Projects and worktrees

What this does for a person is in [projects and worktrees](../product/projects-and-worktrees.md). This page is how it is built.

## Where it lives

- **Projects**: `apps/runtime/src/projects/repositories/`.
- **Workspaces**: `apps/runtime/src/projects/run-workspaces/` for settings and cleanup; `apps/runtime/src/agents/harness/run-worktree.ts` for paths and branches; `packages/agent-host/src/workspace/` for git.
- **Sharing a checkout**: `apps/runtime/src/threads/dispatch/checkout-lease.ts` and `folder-lock.ts`.
- **Shapes**: `packages/wire/src/schemas/repository.ts`.

## Names

The UI says "project"; the database, routes and files say "repository".

## A worktree's branch

A worktree's record names the branch made for it. Removal deletes that branch only while it is still at the commit it was made at, and git refuses one that is checked out somewhere else. A branch that was already there and taken up again isn't in the record, so it is never deleted.

A URL project's worktrees work the same way in the shared mirror. Its fetch writes what the remote has under `refs/remotes`, so a prune never touches a thread's branch.

## Removing a worktree

One function decides, and every remover goes through it. It asks before the teardown commands and again right before deleting, because both take time. Anything it can't read counts as something to lose.

The settle preview asks the same code, so what it says is what happens. Three choices in it are not obvious:

- **A commit is saved when a remote has it**, not when a local branch does. The commit the worktree was made at doesn't count when it is on the person's own branch, since the worktree didn't make it.
- **An ignored file is compared with the project's own copy, byte by byte.** Folders that installers and builds fill are known by name; a name that isn't known is compared, so a new tool's cache keeps a worktree rather than losing a file.
- **Another thread working in the folder keeps it**, even one that is settled, since its next message needs it.

The person's own Remove skips only the question of what would be lost.

## Making a worktree again

Removal stores the commit and the branch the worktree was at, and the thread's next message starts there. The commit the thread began at is kept beside it, since its changes are still read from that one. A message waits for a removal under way, so it never starts from an older place.

A folder that is missing while the thread still lists it was deleted by someone else. That one is never made again without asking.
