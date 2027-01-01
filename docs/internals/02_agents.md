# Agents

An agent is a coding CLI the user already has. PrismaLens starts it as a child process and talks to it over ACP on stdio. A launch row says how to start it; a provider descriptor says what it is to the rest of the app.

What this does for a person is in [agents and permissions](../product/agents-and-permissions.md). This page is how it is built.

## Where it lives

- **Launch rows**: `packages/agent-host/src/registry/agents/`, one file per agent, plus permission levels in `registry/levels.ts` and isolation in `registry/isolation.ts`. `src/launch.ts` turns a row into a command, an environment and config files; `src/probe.ts` checks readiness.
- **Descriptors**: `packages/wire/src/providers/agent/<id>/`. Name, sign-in methods, install and update hints, the facts the readiness check found, and a `pin.json` with tested versions. A descriptor names its launch row by id and imports nothing built, so the browser can read it.
- **Adapters**: `packages/agent-adapters`. For an agent that doesn't speak ACP itself, PrismaLens ships a pinned adapter. The adapter runs the agent program selected for the thread: the user's own install, or PrismaLens's copy where the user chose it. It never carries one inside itself.

## How it works

**The environment is built in layers.** Every run starts from the user's environment minus PrismaLens's own secrets; see [trust](08_trust.md). `launch.ts` then layers stored values, the row's settings and the caller's overrides.

**Launch arguments reach the agent's program, also behind an adapter.** An agent that speaks ACP itself takes them on its command line. Behind an adapter, the row says how they pass: as flags in the session's metadata, where Settings refuses what can't be a flag, or through a small program the run writes, for an adapter that starts the agent by path alone.

**An instance keeps apart from the agent's own setup.** The credentials, folder, launch arguments and stored variables of the agent's own setup never reach it. The host's other variables do, and so does the agent's program until the instance names one. Removing an instance deletes only the folder PrismaLens made for it, never one the person picked.

**PrismaLens names itself when it connects.** The ACP `initialize` request carries the client's name and version, so an agent can tell which client it is talking to.

**What PrismaLens must know about an agent and can't read from it lives in the agent's row.** Whether it retries by itself, sends a typed fault kind, has its own reviewer, takes a message while it works, and which mode each permission level maps to are typed fields of the row, beside its tested versions. No doc lists them per agent.

**Options belong to a model.** An agent lists options only for the selected model, so a check switches, reads and switches back (some reuse the last session's model). Changes unconfirm them. Mode, model, thinking level and speed are found by the category the agent gives them. Any other option is hidden unless the agent's descriptor says to show it (`otherOptions`).

## Adding an agent

An agent is a launch row, a descriptor with a matching id, its `pin.json`, and the registry columns that store an agent id. [registry.md](../operations/registry.md) has the rules. Mode names in the UI come from the last check.

## Names

The UI says "agent". Older code says `harness` (`HARNESS_REGISTRY`, `Run.harness`) for the same thing.
