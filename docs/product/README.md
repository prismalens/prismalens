# What PrismaLens does

One page per area, each saying what a person can rely on. How an area is built is in [internals](../internals/01_architecture.md). The words used here are in the [glossary](glossary.md).

## Core and optional

**A feature is core or optional.** Core is what a thread needs to do its job. It is always present. An optional feature stands apart: with it off, everything core works unchanged.

**Core never depends on an optional feature.** An optional feature may use core.

**An optional feature is experimental until PrismaLens's owner says keep or drop.** While experimental it is off until the person turns it on. Kept, it is settled: it leaves the experiments list and keeps a setting to turn it off. Dropped, its code is deleted.

**A change to how a core feature behaves is tried on a preview build before it merges.** A fix merges when its checks pass.

**A setting is the person's choice about how a feature behaves.** Any feature may have settings. A setting is taken from the thread, else the project, else the app default.

The page for an optional feature says so in its first line.

## Core

- [Chat](chat.md)
- [The message queue](message-queue.md)
- [Agents and permissions](agents-and-permissions.md)
- [Projects and worktrees](projects-and-worktrees.md)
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
