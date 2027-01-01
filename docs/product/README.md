# What PrismaLens does

One page per area, each saying what a person can rely on. How an area is built is in [internals](../internals/01_architecture.md). The words used here are in the [glossary](glossary.md).

## Core and optional

**A feature is core or optional.** Core is what a thread needs to do its job. An optional feature stands apart: with it off, everything core works unchanged.

**Core never depends on an optional feature.** An optional feature may use core.

**A feature is experimental until PrismaLens's owner says it is settled.** That holds for core and optional features alike. While experimental it is off until the person turns it on, its behaviour may still change, and everything settled works without it.

**Settled, a core feature is always present and has no switch, and an optional feature keeps a setting to turn it off.** An experimental core feature can only become settled: it is needed, so the question is when it is good enough, not whether to keep it. An experimental optional feature is kept or dropped. Dropped, its code is deleted.

**A change to how a settled core feature behaves is tried on a preview build before it merges.** A fix merges when its checks pass.

A page says in its first line when its feature is optional or experimental.

## Settings

**A setting is one of five things.** The app's own look and alerts: theme, font, how much detail a conversation shows, shortcuts, notifications, updates. What a new thread starts at: its agent, model, effort, permission level, and worktree or checkout. Text only the person can supply: a path, a command, a name, an account. The switch of an optional or experimental feature. A helper.

**A helper setting does one of the app's own actions for the person.** It has a trigger, which is a length of time or an event; an action the person could do by hand, such as settling a thread or removing a worktree; and a switch, with a number where the trigger is a length of time. It never sends a message to an agent: that is a schedule. The thread shows what a helper did. A helper starts switched on only where a wrong guess costs nothing the person can't get back.

**Anything else starts as one stated behaviour with a good default.** That covers a count, a wait, or what happens after a step. Where one of these has become a setting, the page of its area names it.

**Two things that look like settings are not.** How a list or panel is arranged, such as its order, grouping or width, is remembered where the person changes it. Which models, modes and options an agent offers are the agent's own.

**A setting's value is the nearest one set.** The project's, else this computer's, else the one for all computers, else the built-in default. A level where nothing is set lets the next one through. The app's look belongs to the device showing it, and an agent's setup to that agent; neither has a project value.

**A thread has controls, not settings.** A new thread starts at the values above. Changing a control changes that thread and nothing else: a default changes only when the person sets one.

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
