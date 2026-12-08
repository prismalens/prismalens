# Scale and standards

Every design choice, library pick and fix is judged against this file. A choice that breaks the scale below is wrong at any size today. A change here reopens decisions that rested on the old text.

## Scale headed for

The shapes PrismaLens must survive. "Target" marks what the code does not do yet.

- **Platforms**: Windows, macOS and Linux, as the CLI and the Electron desktop app. Desktop builds ship unsigned today; signed installers are the target (#697).
- **Channels**: stable releases and an opt-in nightly, as [VERSIONING.md](../VERSIONING.md#channels) and [RELEASING.md](../RELEASING.md#6-nightly) describe.
- **Installs**: several on one machine today share one workspace and its database. Target: stable and nightly installs isolated from each other.
- **People**: one per install, a local app on the user's own machine. Many agents per install, each a registry entry, and many integrations. Target: integrations signed in with OAuth; the shipped ones take API keys or URLs.
- **Data**: one long-lived SQLite database per workspace that outlives upgrades, under the rules in [migrations.md](contributing/migrations.md).

## Library bar

A library is adopted when it is widely used, maintained (released in the last year, or stable by design), typed, and runs in our stack (Node, Electron, NestJS, TanStack Start, Prisma on SQLite) without an extra server. It is a local app: no Redis, no hosted service.

## Handwritten code

Only for PrismaLens's own logic, or where no library fits; the PR says which.

## Compatibility

PrismaLens is alpha ([VERSIONING.md](../VERSIONING.md)): a 0.x release may change behaviour. Today a database created by 0.5.0 or later migrates forward on upgrade; an older one is refused (`pre-release-database`, [migrations.md](contributing/migrations.md)). Target: upgrades are supported from 0.6.0 onward, and nothing before it gets a shim; compatibility with an older install is not a reason to keep handwritten code.
