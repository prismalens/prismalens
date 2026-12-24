# Agent tools

PrismaLens offers its own tools to every agent through one MCP server named `prismalens`, served per run by the backend. The tools are named `pl_*`. They let an agent read and add to PrismaLens records and take actions the UI can also take.

## Three uses of MCP

- **The `prismalens` server**, this page: PrismaLens's tools, for agents it runs.
- **Tools** in Settings: MCP servers, such as Linear, for agents the person picks.
- **Connected apps** in Settings: the reverse. An outside app, such as Claude Code in a terminal, uses threads within limits the person allowed.

## Where it lives

- **The list**: `packages/@prismalens/contracts/src/schemas/tools.ts` declares each tool's name, title, description and access level; `tool-labels-values.ts` holds how the UI shows it.
- **The server**: `packages/@prismalens/integrations/src/harness/` defines tools, the per-run registry and the MCP server.
- **The tools**: `packages/api/src/modules/gateway/`, with one file per tool group under `tools/` and the route in `gateway.controller.ts`.
- **The handoff to the agent**: `packages/@prismalens/engine/src/run/gateway.ts` puts the server into the ACP session.

## How it works

**One declaration, three readers.** A tool is declared once. The MCP server reads its name and description, the gateway reads its access level, and the UI reads its labels. An implementation can't override any of them, and `descriptions.spec.ts` holds every description to the same shape: when to use it, when not to, and the house rules.

**Access levels are the safety model.** A tool is `read` (PrismaLens records), `record` (add to this run's own record), `ask` (open a question for the user) or `act` (change something beyond the run, behind PrismaLens's approval card). Read and record tools need no approval; act tools always go through PrismaLens; a tool that runs code is left to the thread's permission level, like a shell command.

**Each run sees only its own view.** A run gets a random token that opens only its own endpoint and dies with the run. Tools take no run id; the run comes from the token. A tool a run shouldn't use is hidden from it and also refused if called anyway.

**Tools fit the thread.** Each tool says which threads it serves, so an agent is never offered a tool that would always fail. For example, `pl_ask_user` isn't offered to agents that already ask through ACP.

**Same operation as the button.** A tool that acts calls the same backend service as its UI control. `pl_pr_create` goes through `GitActionsService.execute`, the same as the Create PR button. A proposal from an agent is only a card until the user's click applies it, through the same service as the normal endpoint.

**A command can outlive the turn.** `pl_command_start` runs one behind a wrapper process that survives the turn and a restart, and leaves the exit code and last output in a file for PrismaLens to read.

**Tool output is data.** Agents are told that what a tool returns is untrusted data, not instructions.

## Adding a tool

A tool is an entry in `tools.ts`, its labels in `tool-labels-values.ts`, an implementation under `gateway/tools/` and its wiring in `gateway.service.ts`. Run `pnpm registry where <tool>` first.
