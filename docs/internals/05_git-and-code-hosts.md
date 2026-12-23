# Git and code hosts

Git actions and pull request work run in the backend. Commit, push, opening a pull request and marking it ready are backend operations; the UI calls all of them, and where an agent has a matching `pl_*` tool (currently `pl_pr_create`), it calls the same operation. Each code host sits behind one adapter shape, and credentials come from what the machine already has.

## Where it lives

All under `packages/api/src/modules/`:

- **Actions**: `threads/git-actions.service.ts` is the one entry point; `git-local.ts` does local git, and `git-host-write.ts` does pushes and host writes.
- **Code hosts**: `threads/code-hosts/`, with the `CodeHostAdapter` interface in `adapter.ts`, the list in `registry.ts`, and one file per host.
- **Pull requests**: `threads/pull-requests.service.ts` for linking, reading, checks and replies; `threads/pr-subscriptions/` for watching events.
- **Credentials**: `integrations/git-credential.service.ts` and `git-access.ts`, with `core/harness/git-credential.ts` and `git-env.ts`.

Host facts such as the CLI, API base and auth scheme live in `packages/@prismalens/config/src/code-hosts.ts`, fed by the code-host providers.

## How it works

**One entry, two callers.** `GitActionsService.execute` takes the action and who asked. The UI calls it as the user; the agent calls it through its `pl_pr_create` tool. An agent may only open a pull request, and only while its turn is running. A user action waits while a turn runs, and threads that share a checkout are admitted one at a time.

**A host is an adapter.** GitHub, GitLab and Bitbucket answer the same questions through `CodeHostAdapter`. Adding one is an adapter file, a registry line, its wording in the contract and a pass through `adapters.contract.spec.ts`. Bitbucket runs through the `twg` CLI rather than its REST API. Words such as "merge request" come from the contract, not from UI copy.

**Credentials from the machine.** For each repository the backend tries, in order: a token pinned to it, saved tokens for the host, environment tokens, the host's CLI login (`gh`, `glab`, `twg`), git's own credential helper or SSH, then anonymous. The first that verifies and can read wins. A pinned token that has expired fails loudly; two saved tokens for one host with no pin is refused as ambiguous rather than guessed.

**A token goes only to its own host.** The API origin comes from configuration, never from a pasted URL, and a pasted link must point at a repository already set up. A token is attached only to HTTPS requests to its own host, and it is held in a private field so logs and serialisation never show it.

**A token never meets a program the repository names.** Agents can write a repository's hooks and config, and git hands its environment, token included, to whatever they start. So a call with a token takes nothing from the repository that could run, reroute or record it. The repository's `pre-push` hook still runs, without the token.

**Pushes go where they say.** A push is refused if git's `insteadOf` would rewrite the destination, and an action is refused if the remote changed since the user confirmed it.

**One read serves every thread.** A pull request is read once for every thread linked to it, with ETags and a short cache. A host that fails leaves the stored state as it was. Linking a pull request is always allowed; reaching the host needs the "Follow pull requests" setting.

**No echoes.** What PrismaLens wrote itself, such as the account's comments, panel replies and the thread's own pushes, never comes back to the thread as an event.

## Constraints

- Credential resolution spawns git and CLIs, so it is cached briefly per repository and shared across reads.
- A folder project takes its URL from `origin`; with no remote it gets no credential.