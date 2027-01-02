# Threads

What this does for a person is in [chat](../product/chat.md), [the message queue](../product/message-queue.md), [the thread list](../product/thread-list.md), [sub-agents](../product/sub-agents.md) and [thread groups](../product/thread-groups.md). This page is how it is built.

## Where it lives

- **Runs and dispatch**: `apps/runtime/src/threads/dispatch/`. The dispatcher, admission and follow-ups, the in-process event bus and restart recovery.
- **Threads**: `apps/runtime/src/threads/` for lifecycle, status and settling; `apps/runtime/src/threads/runs/` for the message, handoff and cancel routes and `follow-up-route.ts`.
- **The queue**: `apps/runtime/src/threads/queue/`.
- **Waiting and noticing**: `apps/runtime/src/automation/wakes/`, `apps/runtime/src/threads/attention/` and `apps/runtime/src/threads/tree/`.
- **The engine**: `apps/runtime/src/agents/engine/`. Runs one turn over ACP and classifies how it ended.
- **Events**: `CanonicalEventSchema` in `packages/wire/src/schemas/thread-run.ts`.

## How it works

**Runs live in the backend process.** The dispatcher starts them, as many at once as there is work unless the user sets a cap, and an in-process event bus carries events and cancels. When a cancel finds no listener, the caller writes the run's end state.

**The engine is a library.** It drives one turn and reports to a live stream that may drop events and a durable store that must not. The backend owns concurrency, retries and what happens between turns. The engine also fences untrusted text.

**The queue is stored, and a run asks it for its next message.** A waiting message is a row, and each time it is handed to an agent is an attempt on that row, so a message handed over is never mistaken for one still waiting. Only one run of a thread takes from its queue: it stores its turn's end before it claims the next message, and a claim is one transaction, so a message that arrives as a run ends is sent once, by that run or by the next. An agent that can take a message while it works gets the next one inside its turn: the turn stays the earlier message's, so a Stop, a recovery and a usage limit's resume still mean that one. The attempt records when the agent was called with it, when the agent said it held it and when it read it. One held and unread when the turn ends goes back to the queue, after a restart too; one the agent was called with and never answered for may have been read, so it counts as given and is not sent again. Some agents name the moment they read a message. One that only answers that it holds it is taken to have read it at its next usage report, so a turn that ends between the two can send that message again. A hold is on the thread, not on its messages, and a message the person sends ends it, new or by Send now: the one transaction that stores what they did also lifts the hold, so what waits follows in order. That a message came after the last run ended is read from the stored times, so one that first finds its folder busy still goes once it is free. A message being edited stays in the queue and is passed by until the edit is saved or ended, so an agent never gets words the person is changing.

## Constraints

- A follow-up needs the thread's workspace to still exist (for any thread backed by a project or scratch workspace).
- A thread never moves between the user's checkout and a worktree; that needs a new thread.

## Names

A thread is stored as the `Thread` model.
