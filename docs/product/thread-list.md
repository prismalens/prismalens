# The thread list

**Status is one value.** A thread has one ranked status, computed from open asks, how the agent stopped and what the thread is waiting on. "Settled" is derived too: a thread is settled when the user settled it and nothing has happened since. Settling ends the thread's wakes and pull request watches; its schedules stay on, and the next message brings it back. Deleting a thread doesn't delete a schedule either: one that sends to the deleted thread stays, and its history shows an error each time it fires.

**Attention.** Status changes become notices. A thread the user is watching in the foreground stays quiet, and threads an agent started notify only when they need the user.
