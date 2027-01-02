# The registry

Anything a user can see, run, set or bind is declared once, as an entry of a **kind**, and read through one kernel, `@prismalens/wire/registry`. Drift fails `pnpm registry gen`, which `pnpm install` and CI run.

## Kinds

A host is a package with a `registry.config.json`, listed in the root `registry.workspace.json`. Its kinds live in its `kinds` folder, its entries in files with each kind's suffix.

| Host | `collect` | Kinds the running app reads |
|---|---|---|
| `apps/web` | `source` (default): literals read from source; a Vite glob loads the entries | action, setting, surface, block, panelTab |
| `packages/wire` | `module`: Node imports the files and writes a static barrel (not in git) | provider, installOwner, folderApp, preview |

The other kinds serve the tests and the tooling. Pick `module` for a kind the server reads, and keep its entry files free of build-only imports. Descriptors import nothing built, so `gen` runs before any build.

## Add an entry

Run `pnpm registry where "<thing>"` to see which kind it is, then `pnpm new <kind> <id>`. A provider is `pnpm new provider <family>.<member>`, for example `pnpm new provider code-host.gitea`. It writes the descriptor (its family's required entry points listed), its fixtures and the barrel entry.

Fill the descriptor in, then run `pnpm registry gen`. Its guards name anything the entry still lacks. Skip a family check only through `skips: [{ case, reason }]`; the kit prints the reason in the test name. Unfinished features: [previews](previews.md).

## Add a kind or a guard

`pnpm new kind <name>` scaffolds a frontend kind. A module kind is a `defineKind` file in the providers host's `src/kinds`. Every kind needs a guard; the kernel adds four: unique, fresh, refs and populated. The `populated` guard means a kind lands together with its first entry (`mayBeEmpty` excuses it).

A guard is `guard(name, fix, check)` in its kind's file. `check` gets the manifest and the live entries and returns one sentence per problem, `fix` says what to do, and `c.live(kind)` gives the runtime values.

## Stored ids

A stored id is declared on its entry as `stored: [{ column, value, where? }]`. `where` separates members sharing a value, like `git-host-token` rows by host. `stored-ids.tsv` records every shipped claim and is append-only; `pnpm registry gen --write-ledger` appends rows. A package's `registry:gen` passes `--own-host`: it writes its own files and checks every host. Never remove or reassign a row; rename through `aliases`; `ledger.retired` keeps a removed entry's rows reserved.

## Boundaries

`boundaries` in `registry.workspace.json` forbid imports across packages, such as a screen importing the providers kit. `gen` names each crossing by file and specifier.

## Modules

A module adds members at runtime with `ProviderRegistry.contribute(moduleName, members)` as it starts. A duplicate id or unknown family throws, naming the module. A stored id that no installed module provides reads as unavailable, and its data is kept.
