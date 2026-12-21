# The registry

Anything a user can see, run, set or bind is declared once, as an entry of a **kind**. All read through one kernel, `@prismalens/registry`. Drift fails `pnpm registry gen`, which `pnpm install` runs, so it also fails CI.

## Hosts

A host is a package with a `registry.config.json`. Its kinds live in its `kinds` folder, its entries in files with each kind's suffix. `registry.workspace.json` at the root lists every host. A host config that sets `workspace` makes the CLI read and check them all.

| Host | `collect` | Kinds | Read by |
|---|---|---|---|
| `packages/frontend` | `source` (default): literals read from source; a Vite glob loads the entries | action, area, behaviour, block, condition, lens, setting, surface | the app, vitest, CI |
| `packages/@prismalens/providers` | `module`: Node imports the files and writes a static barrel (not in git) | provider, entryPoint | the API, the engine, scripts, the UI |

Pick `module` for a kind the server reads, and keep its entry files free of build-only imports. Descriptors import nothing built, so `gen` runs before any build.

## The guard

`guard` in `registry.workspace.json` covers every pnpm workspace package, skipping files a host's ratchet counts. `pnpm registry ratchet` counts lint, suppressions, casts in `registry.ratchet.tsv`, minus test files' T rules, suppressions and casts. Counts never rise. Size budgets: ceilings block, baselines warn.

## Add an entry

Run `pnpm registry where "<thing>"` to see which kind it is, then `pnpm new <kind> <id>`. A provider is `pnpm new provider <family>.<member>`, for example `pnpm new provider code-host.gitea`. It writes the descriptor (its family's required entry points listed), its fixtures and the barrel entry.

Fill the descriptor in, then run `pnpm registry gen`. Its guards name anything the entry still lacks. A member may skip a family check only through `skips: [{ case, reason }]`; the kit prints the reason in the test name.

## Facts

Surface, area and block entries say what they show and why, so `pnpm registry inspect <id> [--state <s>] [--json]` answers a question about a screen in one call. Each field has a guard:

- `data`: what it reads, a contract procedure (`threads.feed`) or `src/<module>#<export>`; the symbol must exist.
- `words`: the status kinds, marks and conditions it shows, as their ids.
- `why`: one line and the issue that holds the story.
- `tests`: the test files that assert it.

`inspect` also names each gallery state's ARIA snapshot under `packages/frontend/e2e/aria/`. `packages/frontend/e2e/journeys/gallery-aria.spec.ts` writes them with a fixed clock, gates them in CI, and fails on a status word that `packages/frontend/src/registry/status-words.ts` does not list. `--update-snapshots` rewrites them.

Entries older than the fields are listed in `packages/frontend/registry.owed.tsv` by fingerprint. A row covers its entry only until the entry changes; then it owes all four. Rows only leave the file.

## Add a kind

`pnpm new kind <name>` scaffolds a frontend kind. A module kind is a `defineKind` file in the providers host's `src/kinds`. Every kind needs at least one guard, and the kernel adds four: unique, fresh, refs and populated. The `populated` guard means a kind lands together with its first entry.

## Add a guard

A guard is `guard(name, fix, check)` in its kind's file. `check` gets the manifest and the live entries, and returns one sentence per problem. Its `fix` says what to do; `c.live(kind)` gives the runtime values.

## Stored ids

A stored id is declared on its entry as `stored: [{ column, value, where? }]`. `where` separates members sharing a value, like `git-host-token` rows by host. `stored-ids.tsv` records every shipped claim and is append-only; `pnpm registry gen --write-ledger` appends rows. A package's `registry:gen` passes `--own-host`: it writes its own files and checks every host. Removing or reassigning a row needs the `registry-approved` label; rename through `aliases`; `ledger.retired` keeps a removed entry's rows reserved.

## Boundaries

`registry.workspace.json` `boundaries` forbid imports across packages. Examples: a screen importing the providers kit, agent-host importing the registry, or a descriptor importing built packages. `gen` names each crossing by file and specifier.

## Modules

A module adds members at runtime with `ProviderRegistry.contribute(moduleName, members)` from its `onModuleInit`. A duplicate id or unknown family throws, naming the module. A stored id that no installed module provides reads as unavailable, and its data is kept.
