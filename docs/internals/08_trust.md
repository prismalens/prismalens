# Trust

PrismaLens runs the user's own agents on the user's own machine, with no sandbox of its own. What it guards is narrow: who can reach the backend, what an agent inherits when it starts, which agent requests wait for a person, what is stored encrypted, and what leaves the machine. [SECURITY.md](../../SECURITY.md) is the reporting policy; this page is how the code carries it.

## Where it lives

- **Access**: `apps/runtime/src/host/auth/` and `apps/runtime/src/host/access/`, with request checks in `apps/runtime/src/transport/middlewares/`.
- **Secrets at rest**: `apps/runtime/src/integrations/engine/token-vault.ts`, `apps/runtime/src/integrations/api/crypto/`, and the key in `apps/runtime/src/host/config/utils/encryption-key.ts`.
- **Tool server sign-ins**: `apps/runtime/src/transport/tool-servers/`.
- **Agent launch**: `apps/runtime/src/agents/engine/launch/policy.ts` and `packages/agent-host/src/launch.ts`.
- **Permissions**: `apps/runtime/src/agents/engine/run/permission.ts`, `auto-review.ts`, `redact.ts` and `fence.ts`.
- **Data out**: `apps/runtime/src/host/telemetry/` and `apps/runtime/src/threads/images/`.

## How it works

**No accounts; devices pair.** The host mints a one-time link and a device exchanges it for a token it keeps until revoked, and a key of its own. Reading takes the token; every route above `view` takes both. Only hashes of tokens are stored, and the link token travels in the URL fragment so it never reaches a server log. Home-wide settings and credentials belong to the host's own session.

**A paired computer is reached through this one.** This is a preview, off until the owner turns it on. The owner pastes a link made on the other computer, and this one becomes its device, with the token and key stored encrypted. The page only ever talks to its own server, which passes a request on when this device could make it here and the other computer lets this one make it there. Pairing, the owner's routes and a third computer are never passed on, and a redirect is refused.

**Every route is closed unless marked public.** `AuthGuard` denies by default; only pairing and health are open. A host-header allowlist stops DNS rebinding, and cross-site requests that change state are refused.

**Secrets are encrypted at rest.** The key comes from the environment, a named file, or a file created on first run with owner-only permissions. A named key file that can't be read is an error, never a quiet new key. Saved tokens show a fingerprint, never their value.

**A tool server's sign-in never reaches the agent.** This applies when PrismaLens signs in to shared tool servers, which is switched off. A sign-in belongs to the server exactly as the user approved it, and secrets are taken only on this computer or over HTTPS. An address inside the user's network that a server names later is asked about before anything is sent to it. A turn without a person's message can't call the tools of a server signed in to this way. Ended sign-ins are listed outside `H/data`, so restoring an older database brings none back.

**An agent's environment depends on who started it.** A person's thread inherits the user's environment minus PrismaLens's own secrets. Anything started without a person, such as a schedule, gets an allowlist only and no GitHub token, because that text can be written by an attacker. Untrusted text is fenced, and the agent is told to report instructions found in it, not follow them.

**A permission level is a promise about what runs without asking.** The agent decides what it asks permission for; PrismaLens never adds an ask of its own, and can't stop what an agent doesn't ask about. A level picks the agent's own mode where it has one (see [agents](02_agents.md)) and answers the asks that arrive. At Ask always, only reads run unasked. At Auto-accept edits, file changes inside the thread's folders do too. At Auto, a reviewer passes what is safe and the rest waits for the person. At Full access, everything passes. The level comes from the thread, else its project, else the app's default, which is Full access.

**Auto uses the agent's own reviewer where it has one.** Where it has none, or PrismaLens can't select it, the rules reviewer (`apps/runtime/src/agents/engine/run/auto-review.ts`) stands in: it passes edits inside the thread's folders, read-only commands and the project's test, build and lint scripts. The thread says which reviewer is in use. At Auto, the agent can open a pull request for a branch already pushed in a thread repository, through the tool or with an explicit head on the command line. A command that could also push or fork still asks.

**The agent's own settings apply underneath.** An allow or deny rule in the agent's own config files acts before PrismaLens hears of the action: what it allows runs at every level, and what it denies is refused at every level. PrismaLens neither writes those files nor copies their rules, and the thread says when they are in play. Levels don't cover code an agent loads from a repository and runs without asking, such as plugins, hooks and tool servers. An unwatched run refuses every request.

**PrismaLens keeps every "Always allow" itself.** It never passes "allow always" to an agent, so nothing is written into the agent's settings. A rule covers one exact action, in this project or in all projects, and holds whichever agent asks. An ask is settled by the first of these that applies: a rule for the thread, for the project, for all projects, then the level. Every rule, including one a schedule holds, is listed in one place and can be removed there.

**Agent writes are narrow.** The built-in tool opens pull requests through the backend. Injected tokens are redacted if an agent echoes them.

**An agent's page can't act.** An allowlist cleans it before the sandbox, which a middle-clicked link escapes. Saved copies keep both.

**Nothing leaves without consent.** Telemetry is off until the user turns it on, and only sends enums, buckets and booleans. Images from code hosts go through a proxy with an origin allowlist and no credentials. An agent's own sign-in is never read or stored by PrismaLens.

## Constraints

- A new secret-bearing environment variable must be added to `PRISMALENS_OWN_SECRETS`, or person-started threads inherit it.
- Device scopes live in `apps/runtime/src/host/auth`, shared by the CLI and the API; keep one implementation.