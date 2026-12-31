# Threads

A thread is a conversation with one agent at a time. The user sends a message, the agent works through a turn, and the thread rests until the next message, a scheduled wake or a watched event. Every turn is recorded as a stream of canonical events, and the app derives the rest from it.

## Where it lives

- **Runs and dispatch**: `apps/runtime/src/threads/dispatch/`. The dispatcher, admission and follow-ups, the in-process event bus and restart recovery.
- **Threads**: `apps/runtime/src/threads/` for lifecycle, status and settling; `apps/runtime/src/threads/runs/` for the message, handoff and cancel routes and `follow-up-route.ts`.
- **Waiting and noticing**: `apps/runtime/src/automation/wakes/`, `apps/runtime/src/threads/attention/` and `apps/runtime/src/threads/tree/`.
- **The engine**: `apps/runtime/src/agents/engine/`. Runs one turn over ACP and classifies how it ended.
- **Events**: `CanonicalEventSchema` in `packages/wire/src/schemas/thread-run.ts`.

## How it works

**Runs live in the backend process.** The dispatcher starts them, as many at once as there is work unless the user sets a cap, and an in-process event bus carries events and cancels. When a cancel finds no listener, the caller writes the run's end state.

**The engine is a library.** It drives one turn and reports to a live stream that may drop events and a durable store that must not. The backend owns concurrency, retries and what happens between turns. The engine also redacts echoed secrets and fences untrusted text.

**A reply is shown while it is written, and stored once.** The agent's text and thinking become one event only at a tool call, an ask or the turn's end, and an event is never sent or stored twice. So what is still being written travels beside the events as a text frame: the lane's whole text so far, released at Markdown block boundaries and scrubbed like an event; a trailing piece that could be the start of a secret is held back. A frame is never stored. The relay keeps only the latest per lane for a reader who joins late, and the page shows it in the place of the event that will carry it, until that event arrives. The ports for this text travel in the run's async context rather than through the run loop: the text is transient and belongs to one run, and the loop's interface stays about what is stored.

**A turn is watched as it happens.** Sending shows a "Thinking" row at once, until the first text or step. Tool steps appear in order as they happen, and a working thread shows one working mark. A finished turn folds to one line with the time worked and the files edited, and opens on a click. Stop ends the current turn and only that turn, and keeps the text written so far. The message box never changes size or takes the focus by itself.

**An ask waits for its answer.** A permission ask shows a card with Approve and Decline. It stays until it is answered, however long that takes, survives a reload, and shows even when the person has scrolled up. Only the card declines it: a message typed while it is open waits in the line.

**Nothing is lost or shown twice.** Closing or killing the app loses no message. Reopening, reloading or reconnecting shows the full history as it was shown live, with nothing dropped and nothing repeated.

**Switching agent or model.** A message to a finished turn is a follow-up, and it can change the agent, model, effort or permission level. `follow-up-route.ts` picks how to continue: reopen the same agent's session, return to another agent's earlier session with what happened since, or hand off to a fresh one seeded with a summary. A handoff keeps the thread's permission level. A live turn takes messages but not a switch. The conversation notes a switch only when the agent, model or context changes, as a line divider.

**A group has no owner.** Any thread may join or leave, and none carries another's state. Who started a thread decides only what two agents may read and send.

**A sub-agent is not a thread.** It is a helper an agent starts inside its own session, and it can start helpers too, to any depth. The thread it runs in owns it: its state, questions and results show there, and that is where you answer. It takes no messages, because an agent lets us stop its sub-agent at most, never write to it. A thread an agent starts is different: it has its own session, takes messages and can outlive its starter's turn. Every sub-agent is stored with the one that started it, so none is lost when only part of a conversation is loaded.

**Status is one value.** A thread has one ranked status, computed from open asks, how the agent stopped and what the thread is waiting on. "Settled" is derived too: a thread is settled when the user settled it and nothing has happened since. Settling ends the thread's wakes and pull request watches; its schedules stay on, and the next message brings it back. Deleting a thread doesn't delete a schedule either: one that sends to the deleted thread stays, and its history shows an error each time it fires.

**Wakes resume threads.** A wake is a scheduled resume: after a usage limit resets, before a prompt cache expires where the agent's registry entry says so, or when a schedule fires. Stop pauses them until Continue. A wake after a usage limit is help, in the sense of [faults](10_faults.md).

**Messages wait in one line.** A message sent to a working or stopped thread is stored in that thread's line, whoever sent it, and goes in the order stored; Send now takes one ahead of the rest. A Stop, or a failure only the person can clear, holds the line until a person presses Continue; what they send now goes past it. A Stop names the message it was pressed for, which a run taken up again keeps, so one that arrives as the next message starts stops nothing. The line has no length limit. A prompt that went out is never sent again by itself, except by a retry or a resume that the conversation shows ([faults](10_faults.md)).

**Every message says who sent it.** Only the sending code sets its typed origin. A header line tells the agent when the sender isn't the user; a lone or scheduled slash command runs bare; a batched one goes as headed text.

**Restarts.** A turn cut off by a restart resumes on its own once its old agent process is gone, however long ago it was cut. PrismaLens adds a message to the conversation that says what happened and tells the agent to check what was already done before repeating anything. If the agent was waiting on an ask, the ask comes back instead. Every cut thread resumes at once. When the same turn is cut a second time, or the agent can't reopen its session, the turn is marked "didn't finish" with Continue. No setting turns this off.

**No limits nobody asked for.** Nothing caps the number of turns, the messages waiting in a line, how long a turn runs or how long an ask waits. Bounds that keep the app alive stay.

**Attention.** Status changes become notices. A thread the user is watching in the foreground stays quiet, and threads an agent started notify only when they need the user.

## Constraints

- A follow-up needs the thread's workspace to still exist (for any thread backed by a project or scratch workspace).
- A thread never moves between the user's checkout and a worktree; that needs a new thread.
- Threads started by something other than a person get a stricter environment and no GitHub token ([trust](08_trust.md)).

## Names

A thread is stored as the `Thread` model.