# PrismaLens docs

PrismaLens is a local app for working with the coding agents you already use: Claude Code, Codex, OpenCode and any agent that speaks ACP. You talk to them in threads. A thread is just a conversation; it can be about anything, and it needs no project or repository. When you do point it at a project, the agent works in its own worktree and can take the change through to a pull request.

## What makes it PrismaLens

**Your agents, your way, any time.** A thread isn't locked to the agent it started with. Switch the agent, the model, the permission level or the effort mid-conversation and the work carries on.

**Bring what you have.** Your subscriptions, your sign-ins, the CLIs already on your machine. PrismaLens picks them up instead of asking you to set things up again.

**On your machine.** Your code, your threads and your data stay local. No PrismaLens server sits between you and your agent.

**Agents finish the job.** Where the agent has a tool for something, such as opening a pull request, it runs the same operation as your button, so a task can go from a question to a pull request without you stepping in.

**Obvious to use.** A first message gets an answer in seconds. Adding a project and getting to a first pull request takes minutes, not a setup guide.

## Not PrismaLens

- Nothing from monitoring or on-call work: no alerts, no services to watch, no outages to look into.
- No caps on turns, messages or time.
- No Plan or Steps tab.

## Block contracts

A block is a slice of the product worked on at one time. Its contract outranks existing code, tests and the pages below. Read it first.

- [01 · Chat](blocks/01_chat.md)

## How it is built

Read in order.

- [00 · Glossary](internals/00_glossary.md)
- [01 · Architecture](internals/01_architecture.md)
- [02 · Agents](internals/02_agents.md)
- [03 · Threads](internals/03_threads.md)
- [04 · Projects and worktrees](internals/04_projects-and-worktrees.md)
- [05 · Git and code hosts](internals/05_git-and-code-hosts.md)
- [06 · Agent tools](internals/06_agent-tools.md)
- [07 · CLI and desktop](internals/07_cli-and-desktop.md)
- [08 · Trust](internals/08_trust.md)
- [09 · The thread's browser](internals/09_browser.md)

## Working on it

- [Scale and standards](scale.md): what every choice is judged against.
- [Registry](contributing/registry.md), [migrations](contributing/migrations.md), [testing](contributing/testing.md), [journeys](contributing/journeys.md) and [realism](contributing/realism.md).
- UI: [guidelines](../apps/web/design/GUIDELINES.md), [capabilities](../apps/web/design/CAPABILITIES.md) and [judging](../apps/web/design/JUDGE.md).
- Releases: [RELEASING.md](../RELEASING.md), [VERSIONING.md](../VERSIONING.md) and the release pages under `contributing/`.
