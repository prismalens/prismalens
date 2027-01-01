# Agent tools

What this does for a person is in [agent tools](../product/agent-tools.md), [outside apps](../product/outside-apps.md) and [shared tool servers](../product/shared-tool-servers.md). This page is how it is built.

## Where it lives

- **The list**: `packages/wire/src/schemas/tools.ts` declares each tool's name, title, description and access level; `tool-labels-values.ts` holds how the UI shows it.
- **The server**: `apps/runtime/src/integrations/harness/` defines tools, the per-run registry and the MCP server.
- **The tools**: `apps/runtime/src/transport/gateway/`, with one file per tool group under `tools/` and the route in `gateway.controller.ts`.
- **The handoff to the agent**: `apps/runtime/src/agents/engine/run/gateway.ts` puts the server into the ACP session.

## How it works

**One declaration, three readers.** A tool is declared once. The MCP server reads its name and description, the gateway reads its access level, and the UI reads its labels. An implementation can't override any of them, and `descriptions.spec.ts` holds every description to the same shape: when to use it, when not to, and the house rules.

## Adding a tool

A tool is an entry in `tools.ts`, its labels in `tool-labels-values.ts`, an implementation under `gateway/tools/` and its wiring in `gateway.service.ts`. Run `pnpm registry where <tool>` first.
