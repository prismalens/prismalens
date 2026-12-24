# Security Policy

## Supported versions

PrismaLens is pre-1.0. Security fixes land in the latest 0.5.x release; older
releases do not get fixes.

| Version | Supported |
| ------- | --------- |
| latest 0.5.x release | yes |
| anything older | no — please upgrade (`pl upgrade`) |

## Reporting a vulnerability

**Please do not report security issues through public GitHub issues.**

Use GitHub's private vulnerability reporting:

- Go to the repository's **Security** tab and choose
  **[Report a vulnerability](https://github.com/prismalens/prismalens/security/advisories/new)**.

If you cannot use that, email **sumitpatel.14may@gmail.com** with the details.

Please include:

- A description of the issue and its impact.
- Steps to reproduce or a proof of concept.
- The PrismaLens version (`pl --version`), how you installed it, and your OS.
- Any suggested remediation, if you have one.

Do **not** include real secrets, tokens, or private content in your report.

## What to expect

- Acknowledgement within a few days.
- An assessment of severity and a fix plan for confirmed issues.
- Credit in the release notes if you would like it.

## How PrismaLens works

`pl up` runs the API and the dashboard as one process on the user's machine, with a SQLite database
in the workspace (`~/.prismalens` by default). Every browser, this machine's included, gets in only
through a one-time pairing link; there is no account.

A thread on a project works in its own git worktree, or in the user's checkout
when they choose. PrismaLens starts the coding agent the user installed there,
over the Agent Client Protocol (ACP).
A run a schedule starts gets only an allowlisted environment; a
thread a person starts inherits the user's environment minus PrismaLens's own
secrets, or the allowlist when the strict environment setting is on. The run's permission level (Ask always,
Auto-accept edits, Auto or Full access) picks the agent's own mode and
decides which of its permission requests wait for the user; a scheduled run
runs at its schedule's level (Auto unless set) and, unless the schedule says to
wait, refuses what the agent asks and was not allowed always. The agent's own mode is
the limit: PrismaLens adds no sandbox, and the agent runs as the user who
started `pl up`.

The agent signs in to its own provider; PrismaLens never reads or stores that
login, and never calls a model itself. An API key or variable you enter under an
agent is stored encrypted, passed only to that agent and never shown again.

## Scope

Reports in these areas are especially valuable:

- **Pairing links and device cookies** — a one-time pairing link that works
  twice, outlives its expiry or can be guessed; a device cookie that can be
  stolen, replayed or forged; any path to the dashboard or API without a
  paired device.
- **Binding beyond loopback** — anything that becomes reachable, or weaker,
  when `pl up` binds another address with `--lan` or `--host`. Plain HTTP
  beyond loopback is refused unless `--lan` is passed.
- **Tailscale serve** — anything exposed, or trusted, wrongly when PrismaLens
  is published on a tailnet with `--tailscale-serve`.
- **Permission levels and asks** — a run that gets more than its level: a
  permission request answered without the user when the level says it waits,
  a scheduled run that lets through something it should refuse, or an
  approval that lands on a different request from the one shown. What the
  agent's own mode allows, and the agent's own sandbox, belong to the agent.
- **The agent's environment** — a schedule's run receiving an
  environment variable outside its allowlist, any run receiving PrismaLens's
  own secrets, or reading files outside its working folder through
  PrismaLens.
- **Workspace data at rest** — secrets, integration credentials or thread
  contents stored in the workspace in a form they should not be, and secrets
  that reach logs or the UI.
- **Path traversal** in any file read or write PrismaLens performs.
