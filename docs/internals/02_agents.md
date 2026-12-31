# Agents

An agent is a coding CLI the user already has. PrismaLens starts it as a child process and talks to it over ACP on stdio. A launch row says how to start it; a provider descriptor says what it is to the rest of the app.

## Where it lives

- **Launch rows**: `packages/agent-host/src/registry/agents/`, one file per agent, plus permission levels in `registry/levels.ts` and isolation in `registry/isolation.ts`. `src/launch.ts` turns a row into a command, an environment and config files; `src/probe.ts` checks readiness.
- **Descriptors**: `packages/wire/src/providers/agent/<id>/`. Name, sign-in methods, install and update hints, the facts the readiness check found, and a `pin.json` with tested versions. A descriptor names its launch row by id and imports nothing built, so the browser can read it.
- **Adapters**: `packages/agent-adapters`. For an agent that doesn't speak ACP itself, PrismaLens ships a pinned adapter. The adapter runs the user's own installed CLI, never a bundled copy.

## How it works

**One vocabulary for permission.** Every agent gets the same four levels: Ask always, Auto-accept edits, Auto and Full access. Each launch row maps a level to the agent's own mode, with a fallback when the agent refuses it, or a config patch. An agent with no modes of its own has every permission request answered by PrismaLens; see [trust](08_trust.md) for what each level and the `Auto` reviewer allow.

**The environment is built in layers.** Who started the run decides the base environment—person-started threads inherit the user's environment minus PrismaLens's own secrets, while automated runs start from a safe floor plus the row's provider-key allowlist (never a wildcard); see [trust](08_trust.md). `launch.ts` then layers stored values, the row's settings and the caller's overrides.

**Sign-ins carry their terms.** Each sign-in method records what its vendor's terms allow, with the quoted clause and a link. Before a run starts, the app checks those terms against who started it: a person, a schedule or something automatic. `pnpm agent:terms check` fails when a quoted clause has changed at the source.

**Isolated instances sign in on their own.** An agent instance can get its own home folder, apart from the user's everyday setup. The row says which host variables never reach it and which versions isolation holds for; others are refused.

**Readiness means "answers ACP".** The check never calls the model, so a pass doesn't prove a sign-in.

**An agent that can't run says why.** An agent that isn't installed can't be chosen. One that turns out not to be signed in when a turn starts shows a sign-in prompt, and one that fails to start shows one error row with the cause; either way the message is kept ([faults](10_faults.md)). Every supported agent gives the same conversation, and one that can't do a part of it, such as reopening a session, says so.

**An account that stopped a run is skipped by default.** No check sees an empty balance; the run's end records it. The default agent and model avoid that account until a run succeeds or the user checks.

**Options belong to a model.** An agent lists options only for the selected model, so a check switches, reads and switches back (some reuse the last session's model). Changes unconfirm them.

**An agent copy PrismaLens installed changes only between runs.** Updates follow the vendor's newest release unless our compatibility manifest rates it broken. The old copy stays for a rollback. An agent and its adapter change together when needed.

**The user's setup stays out of checks.** Health checks and "Clean profile" turn off the user's and the repository's hooks, plugins and MCP servers; PrismaLens's own tool server stays on.

## Adding an agent

An agent is a launch row, a descriptor with a matching id, its `pin.json`, and the registry columns that store an agent id. [registry.md](../contributing/registry.md) has the rules. Mode names in the UI come from the last check.

## Names

The UI says "agent". Older code says `harness` (`HARNESS_REGISTRY`, `Run.harness`) for the same thing.