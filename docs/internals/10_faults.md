# Faults

Things go wrong around a turn: a provider is overloaded, a sign-in has lapsed, the app restarts, a usage limit is reached. PrismaLens sorts every fault by what will make it go away, and that decides what it does. The same rule holds wherever something can fail, not only in a thread.

## Where it lives

- **How a turn ended**: `apps/runtime/src/agents/engine/run/provider-failure.ts` and `apps/runtime/src/agents/engine/run/usage-limit.ts`, with the shared values in `packages/wire/src/schemas/provider-failure.ts`.
- **After a restart**: `apps/runtime/src/threads/dispatch/restart-recovery.ts`.
- **What the person reads**: `apps/web/src/lib/failure-words.ts`.

## How it works

**Retry: it clears by itself in seconds.** An overloaded provider, a dropped connection, a short rate limit. PrismaLens sends the same request again, up to ten times and waiting longer after each, and the conversation shows that it is retrying and which attempt it is on.

**Tell: only the person can clear it.** A lapsed sign-in, a refused request, an empty balance, a network that stays down, an agent that won't start. PrismaLens shows one error row with the cause and what to do next, and does nothing by itself.

**Help: an event PrismaLens can see will clear it.** A restart finishing, the app updating, a usage limit resetting. PrismaLens waits for the event, then acts on the person's behalf.

**Help is never a surprise.** While it waits, the thread says what it is waiting for and what it will do then. What it does appears in the conversation as a message. Where it waits, the person can cancel it before it happens. It acts once for a cause: when the fault comes back on a turn that help already took up, it becomes Tell.

**Safe to repeat is a separate question.** Once an agent has started acting on a message, sending that message again can run a command twice. A retry or a resume after that point doesn't resend it: it tells the agent what happened and to check what was already done before repeating anything.

**A fault can change kind.** A retry that runs out becomes Help when an event is known to clear it, and Tell when none is.

**Age is not a kind.** How long ago a fault happened doesn't change what PrismaLens does about it.

**An error shows once.** It carries its cause and what to do next, and a thread never stays "working" after a failure.

## Constraints

- A fault PrismaLens recognises has one kind, the event that clears it where there is one, and one message. A new fault gets all three before code handles it.
