# Projects and worktrees

What this does for a person is in [projects and worktrees](../product/projects-and-worktrees.md). This page is how it is built.

## Where it lives

- **Projects**: `apps/runtime/src/projects/repositories/`.
- **Workspaces**: `apps/runtime/src/projects/run-workspaces/` for settings and cleanup; `apps/runtime/src/agents/harness/run-worktree.ts` for paths and branches; `packages/agent-host/src/workspace/` for git.
- **Sharing a checkout**: `apps/runtime/src/threads/dispatch/checkout-lease.ts` and `folder-lock.ts`.
- **Shapes**: `packages/wire/src/schemas/repository.ts`.

## Names

The UI says "project"; the database, routes and files say "repository".
