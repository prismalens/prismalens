# Threads

A thread is a conversation with one agent at a time. The user sends a message, the agent works through a turn, and the thread rests until the next message, a scheduled wake or a watched event. Every turn is recorded as a stream of canonical events, and the app derives the rest from it.

## Where it lives

- **Runs and dispatch**: `packages/api/src/infrastructure/dispatch/`. The dispatcher, admission and follow-ups, the in-process event bus and restart recovery.
- **Threads**: `packages/api/src/modules/threads/` for lifecycle, status and settling; `packages/api/src/modules/investigations/` for the message, handoff and cancel routes and `follow-up-route.ts`.
- **Waiting and noticing**: `packages/api/src/modules/wakes/`, `attention/` and `thread-tree/`.
- **The engine**: `packages/@prismalens/engine/`. Runs one turn over ACP and classifies how it ended.
- **Events**: `CanonicalEventSchema` in `packages/@prismalens/contracts/src/schemas/investigation.ts`.

## How it works

**Runs live in the backend process.** The dispatcher starts them under a global cap, and an in-process event bus carries events and cancels. When a cancel finds no listener, the caller writes the run's end state.

**The engine is a library.** It drives one turn and reports to a live stream that may drop events and a durable store that must not. The backend owns concurrency, retries and what happens between turns. The engine also redacts echoed secrets and fences untrusted text.

**Switching agent or model.** A message to a finished turn is a follow-up, and it can change the agent, model, effort or permission level. `follow-up-route.ts` picks how to continue: reopen the same agent's session, return to another agent's earlier session with what happened since, or hand off to a fresh one seeded with a summary. A handoff keeps the thread's permission level. A live turn takes messages but not a switch. The conversation notes a switch only when the agent, model or context changes.

**A group has no owner.** Any thread may join or leave, and none carries another's state. Who started a thread decides only what two agents may read and send. Sub-agents belong to their thread, which shows their state, questions and results.

**Status is one value.** A thread has one ranked status, computed from open asks, how the agent stopped and what the thread is waiting on. "Settled" is derived too: a thread is settled when the user settled it and nothing has happened since. Settling ends the thread's wakes, pull request watches and schedules.

**Wakes resume threads.** A wake is a scheduled resume: after a usage limit resets, before a prompt cache expires where the agent's registry entry says so, or when a schedule fires. A user's stop or settle ends the agent's wakes.

**Every message says who sent it.** Only the sending code sets its typed origin. A header line tells the agent when the sender isn't the user; a lone slash command goes bare so it runs, a batched one as headed text.

**Sent is not read.** A message has one state, and each says only what PrismaLens knows:

- **Waiting**: the agent doesn't have it. It can still be edited or taken back.
- **Handed over**: on its way to the agent, or there. No promise that the agent saw it.
- **Read**: a model request held it. Not that the agent agreed or obeyed. An agent that can't prove a read only shows that it has gone on since.
- **Unsure**: the turn ended without a sign. Sending it again could make the agent do the work twice.
- **Not sent**: it will never reach the agent, and the reason is given.
- **Taken back**: withdrawn before the agent had it.

The contracts package declares these, their moves and their words (`message-state-values.ts`). The queue doesn't use them yet: its `delivered` can mean stored or handed over, never read.

**Restarts.** A turn cut off by a backend restart resumes on its own only when it was recently active, its old agent process is gone and it isn't a crash loop.

**Attention.** Status changes become notices. A thread the user is watching in the foreground stays quiet, and threads an agent started notify only when they need the user.

## Constraints

- A follow-up needs the thread's workspace to still exist (for any thread backed by a project or scratch workspace).
- A thread never moves between the user's checkout and a worktree; that needs a new thread.
- Threads started by something other than a person get a stricter environment and no GitHub token ([trust](08_trust.md)).

## Names

A thread is stored as the `Investigation` model, and much code still says "investigation".