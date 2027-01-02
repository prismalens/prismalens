# PrismaLens docs

PrismaLens is a local app for working with the coding agents you already use: Claude Code, Codex, OpenCode and any agent that speaks ACP. You talk to them in threads. A thread is just a conversation; it can be about anything, and it needs no project or repository. When you do point it at a project, the agent works in its own worktree and can take the change through to a pull request.

What makes it PrismaLens, and what it is not, is at the top of [AGENTS.md](../AGENTS.md).

## What it does

[What PrismaLens does](product/README.md) lists one page per area and says which features are core and which optional. Together with the internals pages below, these are the authority on what PrismaLens does.

## How it is built

- [01 · Architecture](internals/01_architecture.md)
- [02 · Agents](internals/02_agents.md)
- [03 · Threads](internals/03_threads.md)
- [04 · Projects and worktrees](internals/04_projects-and-worktrees.md)
- [05 · Git and code hosts](internals/05_git-and-code-hosts.md)
- [06 · Agent tools](internals/06_agent-tools.md)
- [07 · CLI and desktop](internals/07_cli-and-desktop.md)
- [08 · Trust](internals/08_trust.md)
- [09 · The thread's browser](internals/09_browser.md)
- [10 · Faults](internals/10_faults.md)

## Working on it

- [Scale and standards](scale.md): what every choice is judged against.
- [Registry](operations/registry.md), [migrations](operations/migrations.md), [testing](operations/testing.md), [journeys](operations/journeys.md) and [realism](operations/realism.md).
- [Backend](operations/backend.md): stores and transactions.
- UI: [guidelines](../apps/web/design/GUIDELINES.md), [capabilities](../apps/web/design/CAPABILITIES.md) and [judging](../apps/web/design/JUDGE.md).
- Releases: [RELEASING.md](../RELEASING.md), [VERSIONING.md](../VERSIONING.md) and the release pages under `operations/`.
