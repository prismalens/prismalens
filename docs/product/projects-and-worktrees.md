# Projects and worktrees

A project is a folder the user added: usually a git repository, sometimes a plain folder or a git URL. A thread works in a fresh git worktree of it, or in the person's own checkout.

**A new worktree starts from the remote's default branch, fetched as it is made.** What the person has checked out may be old or half done, so it is not the start. When that can't be read, it starts from the remote's default as last fetched, then the folder's own default branch, then the folder's HEAD, and the thread records which and why. The person's files, index and branches never change.

**Worktrees, so the user's trust carries over.** Whatever trust the user gave a repository in their agent applies to its worktrees too.

**Changes compares with a base branch.** That is the branch the person picks, else the one the worktree was cut from, else the default. It starts at the last commit the thread shares with that branch, so moving onto a newer base never shows other people's work as the thread's. The pick stays with the thread.

**Each worktree has a named branch of its own.** The name is `pl/<...>` or the set prefix, through a slug, and is always valid. A branch the thread never committed to goes with its worktree.

**Borrowing the user's checkout.** PrismaLens itself only reads it, with writes refused in code. One live run holds a checkout at a time, through a lease. A thread never switches between the two.

**A project's settings sit over the app's.** They are where worktrees go, the branch prefix, the setup and teardown commands, the files copied into a new worktree, and how submodules are checked out. Each value inherits alone, so an app change reaches every project without its own; an empty value is a choice. Only the owner edits them, because setup and teardown run on the host.

**A value that can't be read falls back alone.** The project's other values stay as they are, a save never drops one the person didn't change, and the project's settings show which value can't be read. Where it is a setup or teardown command, no command runs in its place, and the thread says so.

**A thread doesn't run without a folder it asked for.** When the project's folder or one of its repositories can't be opened, the turn doesn't start. The thread says which folder and why, and offers Retry; the message waits in the queue. Where the other repositories did open, the person may continue without the missing one. A thread with no project is not affected.

**A project outlives its folder.** When the folder is gone, Locate keeps the project's id, threads and settings, and repairs its worktrees' links.

**Plain folders.** Without git, a run works in place. Starting git waits until no run or lease is near it.

**One project per folder on disk.** Paths resolve to the disk's own name, so two spellings of one folder are one project.

**Import suggests git repositories, not worktrees or plain folders.** A linked worktree suggests its main checkout instead. A folder without git is never suggested; the person can still add one by hand.

**URL projects share a mirror.** Each git URL gets one bare mirror under app data, and its threads branch from it.

**A worktree deleted outside PrismaLens is never rebuilt in silence.** Its uncommitted work is lost, so the person picks a new worktree or Stop. A drive that does not answer is not deleted.

**Removing a project hides it.** Its threads and schedules hide too, nothing on disk is deleted, and adding it again restores all. Running threads must stop first.

**A thread's worktree goes when the thread is settled or archived, if nothing would be lost.** Uncommitted edits, untracked files and commits that were never pushed keep it, and the thread says why. Of the files git ignores, installed packages and build output don't keep it; any other, such as a `.env` that differs from the project's own, does.

**A message to a thread whose worktree has gone makes it again.** It starts at the thread's last commit, and setup runs again.

**Removing a settled thread's worktree is a helper setting.** It is on to begin with and acts when the thread is settled. The person can set a number of days to wait after settling, or turn it off and remove worktrees by hand.

**A failed setup command doesn't stop the thread.** The thread starts, and the person and the agent are told which step failed.

**Cleanup never loses work.** Uncommitted edits and commits that exist nowhere else go only when the person chose that.
