# Several repositories in one thread

Core, experimental.

A project's folder can hold more than one git repository, and a thread can work in several of them at once. What a thread does with one repository is in [projects and worktrees](projects-and-worktrees.md).

**Repositories in a folder are found, not declared.** A bounded scan adds what it finds and never drops what it missed.

**A thread opens a project's repositories as one set.** The list is saved with the thread or schedule; a thread also keeps its commands, a schedule's run takes today's. Forks and children inherit it at its committed work; a Fix opens only its pull request's repository.

**All of them open, or the thread does not start.** What the person leaves out is named in the thread and to the agent.
