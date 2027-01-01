# The thread list

**Status is one value.** A thread has one ranked status, computed from open asks, how the agent stopped and what the thread is waiting on.

**The list has fixed sections.** Pinned threads, then the rest, then Settled, folded. In the rest, threads that need the person come first, then the newest activity. A thread an agent or a schedule started is a row like any other. The list holds still while the person is in it, and offers to update.

**Settling says the work is done.** The thread moves to Settled, its wakes and pull request watches end, and its worktree goes by [the rule for worktrees](projects-and-worktrees.md). Its schedules stay on, and any activity brings it back: a message, an ask, a schedule firing. Settling asks nothing, whoever does it: the person, an agent or a helper. To stop the schedules too, archive the thread.

**Helpers settle threads too.** A thread quiet for a set number of days is settled, and so is one whose pull request merged. Each is a [helper setting](README.md#settings), and the thread says which one settled it. A helper never stops a schedule and never archives.

**Archiving puts a thread away until the person brings it back.** Nothing runs it: no message reaches it, and a schedule that sends to it pauses and says so. It shows only among the archived threads, where the person restores or deletes it.

**A thread can be deleted.** From the archived threads, after the person confirms. [The agent's own copy of the conversation is left alone](chat.md), and the worktree goes only if nothing would be lost. A schedule that sends to the deleted thread stays, and its history shows an error each time it fires.

**Any number of threads run at once.** Nothing holds a thread back because others are running.

**Attention.** Status changes become notices. A thread the user is watching in the foreground stays quiet, and threads an agent started notify only when they need the user.
