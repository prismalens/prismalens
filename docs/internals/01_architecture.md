# Architecture

PrismaLens is one local backend with several ways in. The backend owns the work: agent processes, threads, worktrees, git, code-host calls and the database. The browser UI, the `pl` CLI and the desktop app are windows onto it, and an agent reaches it through `pl_*` tools.

## The parts

- **Backend** (`packages/api`, NestJS). Runs threads and everything around them. `pl up` starts it; the desktop app starts the same backend and opens a window on it.
- **UI** (`packages/frontend`, TanStack Start). Shows threads and projects and sends what the user does to the backend.
- **CLI and desktop** (`packages/cli`, `packages/desktop`). Thin launchers that start or attach to the local backend; desktop adds a window, tray, notifications and updates.
- **Engine** (`packages/@prismalens/engine`). Runs one turn over ACP, enforces permission review, redacts secrets and fences untrusted text.
- **Agent host** (`packages/@prismalens/agent-host`). Starts an agent over ACP with its permission level, environment and workspace. Agents without native ACP run through a pinned adapter from `packages/@prismalens/agent-adapters`.
- **Providers** (`packages/@prismalens/providers`). One description per agent and per code host: what it is, how to reach it, what it can do.
- **Contracts** (`packages/@prismalens/contracts`). The typed shapes the backend and its clients share.
- **Database** (`packages/@prismalens/database`). Prisma on SQLite, one database per home.

## How it fits together

**One operation, two callers.** Git and pull request actions are backend operations. The UI calls one from a button; where an agent has the matching `pl_*` tool, such as opening a pull request, it calls the same operation, so both get the same behaviour.

**Agents and code hosts are described, not coded in.** The backend works from what a provider says it can do. Adding an ACP agent, or another code host behind the same adapter shape, is a new description rather than new plumbing. Every host answers the same questions through `CodeHostAdapter`, whether it is reached by its API or by a command-line tool.

**One registry for everything a user touches.** Anything a user can see, run, set or bind is declared once, and the UI, the backend and the agent tools read the same entry. `pnpm registry where <thing>` finds one; [registry.md](../contributing/registry.md) explains them.

**Credentials from the machine.** The backend looks for sign-ins that already exist, such as CLI logins, git credential helpers and environment tokens, and asks the user only when none work.

**Local and long-lived.** One person per install, no hosted service. The database outlives upgrades, so every schema change is a new migration ([migrations.md](../contributing/migrations.md)). The scale PrismaLens is built for is in [scale.md](../scale.md).
**Nothing blocks the event loop.** One sync call stalls every request.
