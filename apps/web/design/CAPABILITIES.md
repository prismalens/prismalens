# Capabilities: every action and its visible path

A UI change keeps every capability below reachable without a shortcut, at most two interactions from where a user would look for it. A PR that moves or removes one updates this table and says why (`CONTRIBUTING.md`, UI changes). Interactions are clicks or key presses from the surface named. Shortcuts belong to the registry, not this table: `pnpm registry ls action` lists every action with its keys,.

| Capability | Where | Interactions |
| :- | :- | :-: |
| Start a thread | Sidebar New icon or the mark, then the Home box | 1 |
| Start it on a project | Home, the project named in the question | 1 |
| Pick where a new thread works (new worktree, your checkout, an existing worktree) | Composer Workspace chip on a local git project; default in Settings, Runs | 1 |
| Repeat a message as a schedule | Composer Repeat… beside Send (host only) | 1 |
| Search threads, projects and pages | Sidebar Search icon | 1 |
| Add a project | Search, Add project; Home project menu, Add project | 2 |
| Add a project from a git host | Add project, the host switch | 1 |
| Projects and their code | Settings, Projects | 2 |
| Rename a project, its settings, repositories, removal | Its page under Settings, Projects; a thread row's menu, Project settings | 2 |
| Ignore or restore a repository, point it at where it moved, or set its own setup, teardown and files to copy | Project page, Repositories, the repository's row (owner only) | 1 to 2 |
| Start again, or without one repository, when a repository did not open | The strip above the message box | 1 |
| Continue a thread whose folder was deleted in a new worktree, or stop it | The strip above the message box | 1 |
| Point a project at a folder that moved | Project page, Locate (owner only) | 1 |
| See every thread | Sidebar Threads group; on the rail, the Threads sheet | 1 |
| Filter threads by who started them, status or project | Filter on the Threads heading | 1 |
| Rename, stop or settle a thread, and undo a settle | Sidebar row on hover, then its button | 2 |
| See what waits for approval | Sidebar Needs you; phone strip "N waiting" | 1 |
| Schedules | Settings, Schedules (New schedule there) | 2 |
| Settle quiet threads after some days; the editor files open in | Settings, General | 2 |
| Cold conversations and resume after a limit | Settings, Agents | 2 |
| Whether agents start threads | Settings, Agent-started threads | 2 |
| Pull request status and images from the git host | Settings, Git hosts and Pull requests | 2 |
| Settings | Sidebar foot Settings; phone menu | 1 |
| Try an unfinished feature | Settings, Previews, when a build lists one | 2 |
| See and install an update | Sidebar foot Update ready, then About | 1 to 2 |
| Update or roll back an agent PrismaLens installed | Settings, Agents, then the agent's Program section | 2 |
| Terminal, theme | Sidebar foot buttons | 1 |
| Hide or show the sidebar | Sidebar head button; page header Show | 1 |
| Open a thread | Select its row to open `/threads/$id` | 1 |
| Edit, move, withdraw or send now a waiting message | The list above the message box, the message's row | 1 |
| A thread's status | Thread page header Status | 1 |
| What a thread is about: a schedule's runs, a project and its scripts | Thread page header Panel, the kind tab (Runs or Project); `?panel=kind` | 1 to 2 |
| A thread's pull requests and checks | The details box's pull request row, or its chip in the header; `?panel=pull-requests` | 1 |
| The sub-agents and threads a thread started | The details box's Started row; `?panel=sub-agents` | 1 |
| A thread's branch, folder, machine and git actions | The details box beside the thread, or Details in its header | 0 to 1 |
| A thread's changed files and diff | Panel, Changes tab, or the status box's changes; `?panel=changes` | 1 to 2 |
| A page the agent opened | Show browser in the thread's header, or the panel's Browser tab; `?panel=browser` | 1 |
| Open a path, PR, thread or page the agent named | The link in the agent's message | 1 |
| Save a page an agent made as an HTML file | Save on the page's card, or in its larger view | 1 to 2 |
| Message a thread an agent started | Its row in the thread list, or in the Sub-agents tab, then its own box | 2 |
| Apply or dismiss an agent's proposal; revoke "Agents may start threads here" | The proposal card in the transcript; the Sub-agents tab (host only) | 1 to 2 |
| Start git in a plain folder | Project page, Start git here (host only) | 1 |
| Stop a running thread or resume an interrupted turn | Stop in the message box or Resume above it | 1 |
| A step's command, output and file | The folded tool line, then the step | 2 |
| Send a suggested command to the terminal | Its code block or step | 1 |
