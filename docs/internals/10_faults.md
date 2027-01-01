# Faults

What this does for a person is in [faults](../product/faults.md). This page is how it is built.

## Where it lives

- **How a turn ended**: `apps/runtime/src/agents/engine/run/provider-failure.ts` and `apps/runtime/src/agents/engine/run/usage-limit.ts`, with the shared values in `packages/wire/src/schemas/provider-failure.ts`.
- **After a restart**: `apps/runtime/src/threads/dispatch/restart-recovery.ts`.
- **What the person reads**: `apps/web/src/lib/failure-words.ts`.

## Constraints

- A fault PrismaLens recognises has one kind, the event that clears it where there is one, and one message. A new fault gets all three before code handles it.
