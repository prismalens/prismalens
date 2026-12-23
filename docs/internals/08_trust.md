# Trust

PrismaLens runs the user's own agents on the user's own machine, with no sandbox of its own. What it guards is narrow: who can reach the backend, what an agent inherits when it starts, which agent requests wait for a person, what is stored encrypted, and what leaves the machine. [SECURITY.md](../../SECURITY.md) is the reporting policy; this page is how the code carries it.

## Where it lives

- **Access**: `packages/@prismalens/auth/src/` and `packages/api/src/core/auth/`, with request checks in `packages/api/src/middlewares/`.
- **Secrets at rest**: `packages/@prismalens/integrations/src/engine/token-vault.ts`, `packages/api/src/modules/integrations/crypto/`, and the key in `packages/@prismalens/config/src/utils/encryption-key.ts`.
- **Agent launch**: `packages/@prismalens/engine/src/launch/policy.ts` and `packages/@prismalens/agent-host/src/launch.ts`.
- **Permissions**: `packages/@prismalens/engine/src/run/permission.ts`, `auto-review.ts`, `redact.ts` and `fence.ts`.
- **Data out**: `packages/api/src/core/telemetry/` and `packages/api/src/modules/images/`.

## How it works

**No accounts; devices pair.** The host mints a one-time link and a device exchanges it for a token it keeps until revoked. Only hashes are stored, and the link token travels in the URL fragment so it never reaches a server log. Home-wide settings and credentials belong to the host's own session.

**Every route is closed unless marked public.** `AuthGuard` denies by default; only pairing and health are open. A host-header allowlist stops DNS rebinding, and cross-site requests that change state are refused.

**Secrets are encrypted at rest.** The key comes from the environment, a named file, or a file created on first run with owner-only permissions. A named key file that can't be read is an error, never a quiet new key. Saved tokens show a fingerprint, never their value.

**An agent's environment depends on who started it.** A person's thread inherits the user's environment minus PrismaLens's own secrets. Anything started without a person, such as a schedule, gets an allowlist only and no GitHub token, because that text can be written by an attacker. Untrusted text is fenced, and the agent is told to report instructions found in it, not follow them.

**Permission levels answer the agent's asks.** Each level maps onto the agent's own modes (see [agents](02_agents.md)). At Ask always, every request waits for the person. OpenCode's MCP asks come from the thread's config, and a project's config can only deny. At Auto, the rules reviewer (`packages/@prismalens/engine/src/run/auto-review.ts`) passes edits inside the thread's folders, read-only commands and the project's test, build and lint scripts, and sends anything else to the person. An unwatched run refuses every request.

**Agent writes are narrow.** An agent opens pull requests only through the backend, and only mid-turn. Injected tokens are redacted if an agent echoes them. A path an agent wrote is checked as text before anything looks it up on disk, because a lookup already acts on it.

**An agent's page can't act.** An allowlist cleans it before the sandbox, which a middle-clicked link escapes. Saved copies keep both.

**Nothing leaves without consent.** Telemetry is off until the user turns it on, and only sends enums, buckets and booleans. Images from code hosts go through a proxy with an origin allowlist and no credentials. An agent's own sign-in is never read or stored by PrismaLens.

## Constraints

- A new secret-bearing environment variable must be added to `PRISMALENS_OWN_SECRETS`, or person-started threads inherit it.
- Two environment allowlists must agree: the engine's and `SAFE_ENV_ALLOWLIST` in `agent-host`.
- Device scopes live in `@prismalens/auth`, shared by the CLI and the API; keep one implementation.