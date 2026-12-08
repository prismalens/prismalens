# Scale and standards

Every design choice, library pick and fix is judged against this file. A choice that breaks the scale below is wrong at any size today. A change here reopens decisions that rested on the old text.

## Scale headed for

The shapes PrismaLens must survive. "Target" marks what the code does not do yet.

- **Platforms**: Windows, macOS and Linux, as the CLI and the Electron desktop app. Desktop builds ship unsigned today; signed installers are the target (#697).
- **Channels**: every release goes to npm, the install scripts, Homebrew, Scoop and the desktop zips at once ([VERSIONING.md](../VERSIONING.md)). A nightly is opt-in and updates in place.
- **Installs**: several on one machine, from different channels, stable beside nightly; `PRISMALENS_HOME` moves an install's root.
- **People**: one per install, a local app on the user's own machine. Many agents per install, each a registry entry, and many integrations, some signed in with OAuth.
- **Data**: one long-lived SQLite database per install that survives every upgrade; migrations are append-only ([migrations.md](contributing/migrations.md)).

## Library bar

A library is adopted when it is widely used, maintained (released in the last year, or stable by design), typed, and runs in our stack (Node, Electron, NestJS, TanStack Start, Prisma on SQLite) without an extra server. It is a local app: no Redis, no hosted service.

## Handwritten code

Only for PrismaLens's own logic, or where no library fits; the PR says which.

## Compatibility

PrismaLens is alpha ([VERSIONING.md](../VERSIONING.md)): a 0.x release may change behaviour. The installed database is the one promise kept today, since every release migrates it forward. Target: upgrades are supported from 0.6.0 onward, and nothing before it gets a shim; compatibility with an older install is not a reason to keep handwritten code.
