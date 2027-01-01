# Git and code hosts

What this does for a person is in [changes and pull requests](../product/changes-and-pull-requests.md). This page is how it is built.

## Where it lives

All under `apps/runtime/src/`:

- **Actions**: `threads/git-actions.service.ts` is the one entry point; `git-local.ts` does local git, and `git-host-write.ts` does pushes and host writes.
- **Code hosts**: `threads/code-hosts/`, with the `CodeHostAdapter` interface in `adapter.ts`, the list in `registry.ts`, and one file per host.
- **Pull requests**: `threads/pull-requests.service.ts` for linking, reading, checks and replies; `threads/pr-subscriptions/` for watching events.
- **Credentials**: `integrations/api/git-credential.service.ts` and `git-access.ts`, with `agents/harness/git-credential.ts` and `git-env.ts`.

Host facts such as the CLI, API base and auth scheme live in `packages/wire/src/config/code-hosts.ts`, fed by the code-host providers.

## How it works

**A host is an adapter.** Every host answers the same questions through `CodeHostAdapter`, whether it is reached by its API or by a command-line tool. Adding one is an adapter file, a registry line, its wording in the contract and a pass through `adapters.contract.spec.ts`. Words such as "merge request" come from the contract, not from UI copy.

## Constraints

- Credential resolution spawns git and CLIs, so it is cached briefly per repository and shared across reads.
- A folder project takes its URL from `origin`; with no remote it gets no credential.
