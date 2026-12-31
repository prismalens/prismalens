# Threads

**For chat, [docs/blocks/01_chat.md](../blocks/01_chat.md) is the authority; where this page differs, it wins.**

A thread is a conversation with one agent at a time. The user sends a message, the agent works through a turn, and the thread rests until the next message, a scheduled wake or a watched event. Every turn is recorded as a stream of canonical events, and the app derives the rest from it.

## Where it lives

- **Runs and dispatch**: `apps/runtime/src/threads/dispatch/`. The dispatcher, admission and follow-ups, the in-process event bus and restart recovery.
- **Threads**: `apps/runtime/src/threads/` for lifecycle, status and settling; `apps/runtime/src/threads/runs/` for the message, handoff and cancel routes and `follow-up-route.ts`.
- **Waiting and noticing**: `apps/runtime/src/automation/wakes/`, `apps/runtime/src/threads/attention/` and `apps/runtime/src/threads/tree/`.
- **The engine**: `apps/runtime/src/agents/engine/`. Runs one turn over ACP and classifies how it ended.
- **Events**: `CanonicalEventSchema` in `packages/wire/src/schemas/thread-run.ts`.

## How it works

**Runs live in the backend process.** The dispatcher starts them under a global cap, and an in-process event bus carries events and cancels. When a cancel finds no listener, the caller writes the run's end state.

**The engine is a library.** It drives one turn and reports to a live stream that may drop events and a durable store that must not. The backend owns concurrency, retries and what happens between turns. The engine also redacts echoed secrets and fences untrusted text.

**A reply is shown while it is written, and stored once.** The agent's text and thinking become one event only at a tool call, an ask or the turn's end, and an event is never sent or stored twice. So what is still being written travels beside the events as a text frame: the lane's whole text so far, released at Markdown block boundaries and scrubbed like an event, with an end that could begin a secret held back. A frame is never stored. The relay keeps only the latest per lane for a reader who joins late, and the page shows it as the event that will carry it until that event arrives. The ports for this text travel in the run's async context rather than through the run loop: the text is transient and belongs to one run, and the loop's interface stays about what is stored.

**Switching agent or model.** A message to a finished turn is a follow-up, and it can change the agent, model, effort or permission level. `follow-up-route.ts` picks how to continue: reopen the same agent's session, return to another agent's earlier session with what happened since, or hand off to a fresh one seeded with a summary. A handoff keeps the thread's permission level. A live turn takes messages but not a switch. The conversation notes a switch only when the agent, model or context changes.

**A group has no owner.** Any thread may join or leave, and none carries another's state. Who started a thread decides only what two agents may read and send.

**A sub-agent is not a thread.** It is a helper an agent starts inside its own session, and it can start helpers too, to any depth. The thread it runs in owns it: its state, questions and results show there, and that is where you answer. It takes no messages, because an agent lets us stop its sub-agent at most, never write to it. A thread an agent starts is different: it has its own session, takes messages and can outlive its starter's turn. Every sub-agent is stored with the one that started it, so none is lost when only part of a conversation is loaded.

**Status is one value.** A thread has one ranked status, computed from open asks, how the agent stopped and what the thread is waiting on. "Settled" is derived too: a thread is settled when the user settled it and nothing has happened since. Settling ends the thread's wakes and pull request watches; its schedules stay on, and the next message brings it back.

**Wakes resume threads.** A wake is a scheduled resume: after a usage limit resets, before a prompt cache expires where the agent's registry entry says so, or when a schedule fires. Settling ends all but schedules; Stop pauses them until Resume.

**Messages wait in one line.** A message sent to a working or paused thread is stored in that thread's line, whoever sent it, and goes in the order stored; Send now takes one ahead of the rest. A Stop or a failed run holds the line until a person presses Continue; what they send now goes past it. A Stop names the message it was pressed for, which a run taken up again keeps, so one that arrives as the next message starts stops nothing. A prompt that went out is never sent again by itself, except the one a usage limit cut.

**Every message says who sent it.** Only the sending code sets its typed origin. A header line tells the agent when the sender isn't the user; a lone or scheduled slash command runs bare; a batched one goes as headed text.

**Restarts.** A turn cut off by a backend restart resumes on its own only when it was recently active, its old agent process is gone and it isn't a crash loop.

**Attention.** Status changes become notices. A thread the user is watching in the foreground stays quiet, and threads an agent started notify only when they need the user.

## Constraints

- A follow-up needs the thread's workspace to still exist (for any thread backed by a project or scratch workspace).
- A thread never moves between the user's checkout and a worktree; that needs a new thread.
- Threads started by something other than a person get a stricter environment and no GitHub token ([trust](08_trust.md)).

## Names

A thread is stored as the `Thread` model.