# Changes and pull requests

Git actions and pull request work run in the backend. Commit, push, opening a pull request and marking it ready are backend operations; the UI calls all of them, and where an agent has a matching `pl_*` tool (currently `pl_pr_create`), it calls the same operation. Each code host sits behind one adapter shape, and credentials come from what the machine already has.

**One entry, two callers.** `GitActionsService.execute` takes the action and who asked. The UI calls it as the user; the agent calls it through its `pl_pr_create` tool. A user action waits while a turn runs, and threads that share a checkout are admitted one at a time.

**The agent may do what the person's buttons do.** Commit, push, open a pull request, mark it ready and merge: each passes or waits by the thread's [permission level](agents-and-permissions.md), and by nothing else.

**The agent writes the commit message.** That holds when the person presses Commit too: PrismaLens asks the thread's agent for the message.

**A linked pull request is followed for as long as it is open.** No count and no length of time ends it.

**Two choices here are settings.** Whether a pull request opens as a draft, for the app and for a project; and whether logos and avatars are fetched from the code host. Running failed checks again is a [helper setting](README.md#settings), off to begin with.

**GitHub, GitLab and Bitbucket work alike.** What this page says holds on all three.

**Credentials from the machine.** For each repository the backend tries, in order: a token pinned to it, saved tokens for the host, environment tokens, the host's CLI login (`gh`, `glab`, `twg`), git's own credential helper or SSH, then anonymous. The first that verifies and can read wins. A pinned token that has expired fails loudly; two saved tokens for one host with no pin is refused as ambiguous rather than guessed.

**A token goes only to its own host.** The API origin comes from configuration, never from a pasted URL, and a pasted link must point at a repository already set up. A token is attached only to HTTPS requests to its own host, and it is held in a private field so logs and serialisation never show it.

**Pushes go where they say.** A push is refused if git's `insteadOf` would rewrite the destination, and an action is refused if the remote changed since the user confirmed it.

**One read serves every thread.** A pull request is read once for every thread linked to it, with ETags and a short cache. A host that fails leaves the stored state as it was. Linking a pull request is always allowed; reaching the host needs the "Follow pull requests" setting.

**No echoes.** What PrismaLens wrote itself, such as the account's comments, panel replies and the thread's own pushes, never comes back to the thread as an event.
