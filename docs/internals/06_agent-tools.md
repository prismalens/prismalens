# Agent tools

PrismaLens offers its own tools to every agent through one MCP server named `prismalens`, served per run by the backend. The tools are named `pl_*`. They let an agent read and add to PrismaLens records, such as threads, asks, schedules and pull request watches, and take actions the UI can also take, such as opening a pull request.

## Connected apps

The same tools also work the other way round. With the Connected apps preview on (it is off by default), an app on this computer that is not one of PrismaLens's runs can use threads: it signs in, the user allows it, and it is served the thread tools only. What the user allowed limits it: whether it may only look or also start, message and stop threads, which projects, and the highest access level. What it starts or says carries its name, and its words approve nothing.

## Shared tool servers

A user shares their own MCP servers with their agents on the Tools page in Settings, and picks which agents get each one. An agent gets a shared server with the values saved for it.

PrismaLens can also sign in to an HTTP server itself, or keep its key. That is in the code but switched off (`TOOL_SIGN_IN` in `apps/runtime/src/transport/tool-servers/switch.ts`): its routes answer 404 and agents get servers as above. With it on, an agent gets an address of PrismaLens and its run's own token, and PrismaLens adds the key or sign-in on the way out. [Trust](08_trust.md) has the limits.

## Where it lives

- **The list**: `packages/wire/src/schemas/tools.ts` declares each tool's name, title, description and access level; `tool-labels-values.ts` holds how the UI shows it.
- **The server**: `apps/runtime/src/integrations/harness/` defines tools, the per-run registry and the MCP server.
- **The tools**: `apps/runtime/src/transport/gateway/`, with one file per tool group under `tools/` and the route in `gateway.controller.ts`.
- **The handoff to the agent**: `apps/runtime/src/agents/engine/run/gateway.ts` puts the server into the ACP session.

## How it works

**One declaration, three readers.** A tool is declared once. The MCP server reads its name and description, the gateway reads its access level, and the UI reads its labels. An implementation can't override any of them, and `descriptions.spec.ts` holds every description to the same shape: when to use it, when not to, and the house rules.

**Access levels are the safety model.** A tool is `read` (PrismaLens records), `record` (add to this run's own record), `ask` (open a question for the user) or `act` (change something beyond the run, behind PrismaLens's approval card). Read and record tools need no approval; act tools always go through PrismaLens; a tool that runs code is left to the thread's permission level, like a shell command.

**Each run sees only its own view.** A run gets a random token that opens only its own endpoint and dies with the run. Tools take no run id; the run comes from the token. A tool a run shouldn't use is hidden from it and also refused if called anyway.

**Tools fit the thread.** Each tool says which threads it serves, so an agent is never offered a tool that would always fail. For example, `pl_ask_user` isn't offered to agents that already ask through ACP.

**Same operation as the button.** A tool that acts calls the same backend service as its UI control. `pl_pr_create` goes through `GitActionsService.execute`, the same as the Create PR button. A proposal from an agent is only a card until the user's click applies it, through the same service as the normal endpoint.

**Tool output is data.** Agents are told that what a tool returns is untrusted data, not instructions.

## Adding a tool

A tool is an entry in `tools.ts`, its labels in `tool-labels-values.ts`, an implementation under `gateway/tools/` and its wiring in `gateway.service.ts`. Run `pnpm registry where <tool>` first.
