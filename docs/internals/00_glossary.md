# Glossary

The words PrismaLens uses for its own concepts, in the code, the UI and reviews.

**Thread**: a conversation with an agent. It has an agent, a model, a permission level and an effort, any of which can change mid-thread. A thread can stand alone or belong to a project.

**Turn**: one message from the user and everything the agent does in response.

**Sub-agent**: a helper an agent starts inside its own session. It belongs to that thread and isn't a thread itself; see [threads](03_threads.md).

**Project**: one or more folders on your computer, or a git URL, that threads work in. Each folder may or may not be a git repository.

**No project**: a thread that isn't tied to a project. It works in its own new, empty folder, which is kept as long as the thread is, so later messages find the same files.

**Worktree**: a separate git checkout of a project that one thread works in, so threads in the same project don't get in each other's way. A thread can also work in the project's own checkout.

**Workspace**: the directory a thread runs in—a project worktree, the user's own checkout, a multi-repo folder or a standalone thread's folder.

**Home**: the `PRISMALENS_HOME` folder (default `~/.prismalens`) holding one backend's database, secrets, logs and worktrees.

**Agent**: a coding agent the user already has, such as Claude Code, Codex or OpenCode. The model is what an agent runs on; switching one doesn't switch the other.

**Provider**: a descriptor in `@prismalens/providers` for an agent or a code host, stating what it is, how to reach it and what it can do.

**Instance**: an isolated profile for an agent with its own home folder, credentials and config, separate from the user's everyday setup.

**Permission level**: how much an agent may do before asking the user.

**Effort**: how hard the agent thinks before it answers, where the agent supports it.

**ACP**: the Agent Client Protocol, JSON-RPC over stdio, which PrismaLens uses to talk to every agent.

**Adapter**: a small program that lets an agent without native ACP support speak it.

**Code host**: where a project's pull requests live: GitHub, GitLab or Bitbucket.

**Link**: ties a thread to something outside it that can change, such as a pull request, a branch or an issue. The thread shows its current state. A link gives the agent no new permission.

**Watch**: a switch on a link. While it is on, a change also sends the thread a message, so the agent can act on it.

**`pl_*` tool**: an action the backend offers to agents, the same operation a button in the UI calls.

**Registry**: where each thing a user can see, run, set or bind is declared once. A **kind** is a category; an **entry** is one declared thing.

**Schedule**: a saved message with a time. It sends the message to an existing thread or a new one; everything after that belongs to the thread.

**Wake**: a scheduled resume of a thread, for example when a usage limit resets.