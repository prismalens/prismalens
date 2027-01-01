# What PrismaLens does

One page per area, each saying what a person can rely on. How an area is built is in [internals](../internals/01_architecture.md). The words used here are in the [glossary](glossary.md).

## Core and optional

**A feature is core or optional.** Core is what a thread needs to do its job. An optional feature stands apart: with it off, everything core works unchanged.

**Core never depends on an optional feature.** An optional feature may use core.

**A feature is experimental until PrismaLens's owner says it is settled.** That holds for core and optional features alike. While experimental it is off until the person turns it on, its behaviour may still change, and everything settled works without it.

**Settled, a core feature is always present and has no switch, and an optional feature keeps a setting to turn it off.** An experimental core feature can only become settled: it is needed, so the question is when it is good enough, not whether to keep it. An experimental optional feature is kept or dropped. Dropped, its code is deleted.

**A change to how a settled core feature behaves is tried on a preview build before it merges.** A fix merges when its checks pass.

**A setting is the person's choice about how a feature behaves.** Any feature may have settings. A setting is taken from the thread, else the project, else the app default.

**Where two sensible people would want a behaviour to differ, it is a setting with a default, not a fixed rule.** When to clean up, what is selected to begin with and what happens after a step fails are settings. What protects the person's work or their trust is never one.

A page says in its first line when its feature is optional or experimental.

## Core

- [Chat](chat.md)
- [The message queue](message-queue.md)
- [Agents and permissions](agents-and-permissions.md)
- [Projects and worktrees](projects-and-worktrees.md)
- [Several repositories in one thread](several-repositories.md), experimental
- [Changes and pull requests](changes-and-pull-requests.md)
- [The thread list](thread-list.md)
- [Sub-agents](sub-agents.md)
- [Agent tools](agent-tools.md)
- [Faults](faults.md)

## Optional

- [Outside apps](outside-apps.md)
- [Shared tool servers](shared-tool-servers.md)
- [Thread groups](thread-groups.md)
- [Paired computers](paired-computers.md)
- [The thread's browser](browser.md)
