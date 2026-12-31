# Projects and worktrees

A project is a folder the user added: usually a git repository, sometimes a plain folder or a git URL. A thread works in a fresh git worktree of it, or in the person's own checkout.

## Where it lives

- **Projects**: `apps/runtime/src/projects/repositories/`.
- **Workspaces**: `apps/runtime/src/projects/run-workspaces/` for settings and cleanup; `apps/runtime/src/agents/harness/run-worktree.ts` for paths and branches; `packages/agent-host/src/workspace/` for git.
- **Sharing a checkout**: `apps/runtime/src/threads/dispatch/checkout-lease.ts` and `folder-lock.ts`.
- **Shapes**: `packages/wire/src/schemas/repository.ts`.

## How it works

**A new worktree starts from the remote's default branch, fetched as it is made.** What the person has checked out may be old or half done, so it is not the start. When that can't be read, it starts from the remote's default as last fetched, then the folder's own default branch, then the folder's HEAD, and the thread records which and why. The person's files, index and branches never change.

**Worktrees, so the user's trust carries over.** Whatever trust the user gave a repository in their agent applies to its worktrees too.

**Changes compares with a base branch.** That is the branch the person picks, else the one the worktree was cut from, else the default. It starts at the last commit the thread shares with that branch, so moving onto a newer base never shows other people's work as the thread's. The pick stays with the thread.

**Branch names are always valid.** They are `pl/<...>` or the set prefix, through a slug.

**Borrowing the user's checkout.** PrismaLens itself only reads it, with writes refused in code. One live run holds a checkout at a time, through a lease. A thread never switches between the two.

**A project's settings sit over the app's.** Each value inherits alone, so an app change reaches every project without its own; an empty value is a choice. Only the owner edits them, because setup and teardown run on the host.

**Repositories in a folder are found, not declared.** A bounded scan adds what it finds and never drops what it missed.

**A project outlives its folder.** When the folder is gone, Locate keeps the project's id, threads and settings, and repairs its worktrees' links.

**Plain folders.** Without git, a run works in place. Starting git waits until no run or lease is near it.

**One project per folder on disk.** Paths resolve to the disk's own name, so two spellings of one folder are one project.

**Import suggests repositories, not worktrees.** A linked worktree suggests its main checkout instead.

**URL projects share a mirror.** Each git URL gets one bare mirror under app data, and its threads branch from it.

**A thread opens a project's repositories as one set.** The list is saved with the thread or schedule; a thread also keeps its commands, a schedule's run takes today's. Forks and children inherit it at its committed work; a Fix opens only its pull request's repository.

**All of them open, or the thread does not start.** What the person leaves out is named in the thread and to the agent.

**A deleted worktree is never rebuilt in silence.** Its uncommitted work is lost, so the person picks a new worktree or Stop. A drive that does not answer is not deleted.

**Removing a project hides it.** Its threads and schedules hide too, nothing on disk is deleted, and adding it again restores all. Running threads must stop first.

**Cleanup never loses work.** Uncommitted edits and commits that exist nowhere else go only when the person chose that.

## Names

The UI says "project"; the database, routes and files say "repository".