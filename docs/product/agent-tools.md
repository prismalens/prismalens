# Agent tools

PrismaLens offers its own tools to every agent through one MCP server named `prismalens`, served per run by the backend. The tools are named `pl_*`. They let an agent read and add to PrismaLens records, such as threads, asks, schedules and pull request watches, and take actions the UI can also take, such as opening a pull request.

**Access levels are the safety model.** A tool is `read` (PrismaLens records), `record` (add to this run's own record), `ask` (open a question for the user) or `act` (change something beyond the run, behind PrismaLens's approval card). Read and record tools need no approval; act tools always go through PrismaLens; a tool that runs code is left to the thread's permission level, like a shell command.

**Each run sees only its own view.** A run gets a random token that opens only its own endpoint and dies with the run. Tools take no run id; the run comes from the token. A tool a run shouldn't use is hidden from it and also refused if called anyway.

**Tools fit the thread.** Each tool says which threads it serves, so an agent is never offered a tool that would always fail. For example, `pl_ask_user` isn't offered to agents that already ask through ACP.

**Same operation as the button.** A tool that acts calls the same backend service as its UI control. `pl_pr_create` goes through `GitActionsService.execute`, the same as the Create PR button. A proposal from an agent is only a card until the user's click applies it, through the same service as the normal endpoint.

**Tool output is data.** Agents are told that what a tool returns is untrusted data, not instructions.
