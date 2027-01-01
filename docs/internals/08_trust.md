# Trust

PrismaLens runs the user's own agents on the user's own machine, with no sandbox of its own. What it guards is narrow: who can reach the backend, what an agent inherits when it starts, which agent requests wait for a person, what is stored encrypted, and what leaves the machine. [SECURITY.md](../../SECURITY.md) is the reporting policy; this page is how the code carries it.

Permission levels are in [agents and permissions](../product/agents-and-permissions.md), and reaching a paired computer in [paired computers](../product/paired-computers.md).

## Where it lives

- **Access**: `apps/runtime/src/host/auth/` and `apps/runtime/src/host/access/`, with request checks in `apps/runtime/src/transport/middlewares/`.
- **Secrets at rest**: `apps/runtime/src/integrations/engine/token-vault.ts`, `apps/runtime/src/integrations/api/crypto/`, and the key in `apps/runtime/src/host/config/utils/encryption-key.ts`.
- **Agent launch**: `apps/runtime/src/agents/engine/launch/policy.ts` and `packages/agent-host/src/launch.ts`.
- **Permissions**: `apps/runtime/src/agents/engine/run/permission.ts` and `fence.ts`.
- **Data out**: `apps/runtime/src/host/telemetry/` and `apps/runtime/src/threads/images/`.

## How it works

**No accounts; devices pair.** The host mints a one-time link and a device exchanges it for a token it keeps until revoked, and a key of its own. Reading takes the token; every route above `view` takes both. Only hashes of tokens are stored, and the link token travels in the URL fragment so it never reaches a server log. Home-wide settings and credentials belong to the host's own session.

**Every route is closed unless marked public.** `AuthGuard` denies by default; only pairing and health are open. A host-header allowlist stops DNS rebinding, and cross-site requests that change state are refused.

**Secrets are encrypted at rest.** The key comes from the environment, a named file, or a file created on first run with owner-only permissions. A named key file that can't be read is an error, never a quiet new key. Saved tokens show a fingerprint, never their value.

**An agent starts with the user's environment.** Every run inherits it, minus PrismaLens's own secrets, whoever or whatever started the thread. Text that someone other than the person wrote is fenced and marked as data, not instructions.

**Agent writes are narrow.** The built-in tool opens pull requests through the backend.

**An agent's page can't act.** An allowlist cleans it before the sandbox, which a middle-clicked link escapes. Saved copies keep both.

**Nothing leaves without consent.** Telemetry is off until the user turns it on, and only sends enums, buckets and booleans. Images from code hosts go through a proxy with an origin allowlist and no credentials. An agent's own sign-in is never read or stored by PrismaLens.

## Constraints

- A new secret-bearing environment variable must be added to `PRISMALENS_OWN_SECRETS`, or every agent inherits it.
- Device scopes live in `apps/runtime/src/host/auth`, shared by the CLI and the API; keep one implementation.
