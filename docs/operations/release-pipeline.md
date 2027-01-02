# Release pipeline

Release mechanics. The release manager's steps are in [RELEASING.md](../../RELEASING.md).

## What publishes

Three packages publish to npm: `prismalens` (the CLI), `@prismalens/agent-adapters` and `@prismalens/agent-host`. The other first-party libraries are `private: true` and bundled into the CLI tarball (#193). The last two publish by hand.

A GitHub release carries the Windows installer, the macOS dmg, the Linux deb, and the five CLI archives the npm launcher downloads.

## The flow

[release-please](https://github.com/googleapis/release-please) versions the CLI (`release-please-config.json`, `.github/workflows/release.yml`) from conventional-commit titles. The one prerelease is the nightly (RELEASING.md).

1. On push to `main`, release-please opens or updates a draft release PR with the version and changelog. `CI gate` is red on purpose while it is a draft. It runs only while the repository variable `RELEASE_ENABLED` is `true`.
2. Merging that PR runs the release draft-first, in one `release.yml` run, because GitHub refuses any upload to a published, immutable release (#717):
   1. release-please creates the tag and a draft release.
   2. `build-standalone-cli.yml` and `build-desktop-app.yml`, called with the tag, attach the archives, SBOM and installers to the draft.
   3. `sums` writes one `SHA256SUMS` over every asset and one build-provenance attestation over it.
   4. `launcher` packs the npm launcher once, pinned to the draft's digests (`scripts/pack-launcher.mjs --assets`).
   5. `upgrade-chain` and `release-side-checks` (Linux, macOS, Windows) run the draft's archive with that launcher. A red proof leaves the draft unpublished.
   6. `publish-release` makes the release public, which makes it immutable.
   7. `npm` publishes that same file (`pack-launcher.mjs --publish --tarball`), refusing unless the public release downloads anonymously and holds the digests it pins. It uses npm trusted publishing (OIDC) and `NPM_CONFIG_PROVENANCE=true`, so a publish without provenance fails.

Steps 6 and 7, and the nightly's `publish`, run in the `publish` environment.

A hand-run `gh workflow run release.yml -f tag=<tag>` refuses a release that is not a draft. A version older than the latest release goes to npm under the `previous` dist-tag and is not marked latest.

### When a job fails

| Job that failed | State | Finish it with |
| :--- | :--- | :--- |
| `release-please`, after the tag and draft | draft, no assets | `gh workflow run release.yml -f tag=<tag>` |
| Any job from `Resolve the draft release` through `Publish the release` | draft | **Re-run failed jobs**; an upload to a draft replaces what is there |
| `Publish to npm` | release published | **Re-run failed jobs**; npm is skipped when the version is already on it |

## Versions and tags

Every release is a patch: `versioning: always-bump-patch` in `release-please-config.json` holds the line. To force one version, set `"release-as": "<version>"` on the `"."` package entry and remove it once that version publishes. A `Release-As:` commit footer does not work here: squash commits end with attribution lines, and release-please reads footers only from the last paragraph.

Tags are `v<version>` from 0.5.0 on, `prismalens@<version>` before.

The release PR is created with the `RELEASE_PAT` repository secret: a PR opened with `GITHUB_TOKEN` never triggers CI.

## What each artifact carries

| Artifact | Standard | Gate |
| :--- | :--- | :--- |
| npm `prismalens` | `files` allowlist, npm provenance, copied first-party tree (#237) | `scripts/check-artifact.mjs`, publint, and a second pack that must match byte for byte, in `ci.yml` |
| npm `@prismalens/agent-adapters` | one esbuild file per adapter, licence texts of everything inlined | `bundle.test.mjs`, `check-artifact.mjs`, publint |
| CLI archives (5) | the npm global tree relocated and pruned; Node is the binary and its LICENSE | `check-artifact.mjs` on every target |
| Windows installer, macOS dmg, Linux deb | unsigned (#697), with update metadata | `apps/desktop/scripts/check-release-paths.mjs` and the install smoke in `build-desktop-app.yml` |
| Every release asset | one `SHA256SUMS` and one build-provenance attestation | the `sums` job |
| SBOM | CycloneDX from `npm sbom` over the linux-x64 app tree | `build-standalone-cli.yml` |

Artifact bytes, file counts and desktop unpacked size are printed with their change against `scripts/artifact-sizes.json` and never block a PR or a release.

### The Windows path limit

The limit is 260 - 40 = **220** characters for a 20-character username, on every Windows prefix an artifact lands under: the npm global prefix and `prismalens\runtime\<version>\`. The launcher's own folder name is longer than that, so its real margin is smaller. The deepest path is a migration folder name in the database package (#335), so a longer name fails the PR that adds it once the headroom is spent.

## Publishing the packages by hand

Both publish with npm provenance from a dispatch workflow: `publish-agent-adapters.yml` and `publish-agent-host.yml`. The adapters' pins move with the agent registry, not with a CLI release; the host publishes when a consumer needs a new version (#916).

`pnpm --filter @prismalens/agent-adapters pack:npm` writes the adapters tarball to the gitignored `dist-pack`. The build bundles each pinned adapter into one ESM file and records what it inlined in `dist/adapters/bundled.json`. `@anthropic-ai/claude-agent-sdk` is not inlined, because its licence is not permissive: it ships as the one `bundleDependency`, so installing the package never downloads an agent binary.

## Gate side checks and the upgrade chain

`pnpm gate:side-checks [--tarball <path>] [--only <checks>] [--no-skip]` runs side checks against a tarball, or packs the built CLI when none is given: telemetry and its off switches, the update notice, the workspace lock, reset racing a thread, the Host allowlist when pairing, and `pl upgrade` through a local registry; on Linux also the trial rollback under `pl service`.

- Each check runs in its own throwaway HOME, workspace and port, with an agent-free PATH and the fake ACP agent; PostHog and GitHub requests go to a local stub.
- CI passes `--no-skip`, so a SKIP fails.
- `rollback` is N/A off Linux, because the trial runs under systemd, and skipped on Linux without a systemd user manager or when a `prismalens.service` exists.
- `Gate side checks` in `proofs.yml` runs on three OSes nightly; a qualifying PR runs Linux only (#1292, #1412).

`pnpm gate:upgrade-chain <dir-with-tarball>` is the chain behind the release's `upgrade-chain`. It runs a local registry that proxies npm and carries the tarball, installs the oldest stable release from 0.6.0 on, and upgrades it release by release to the tarball with each release's own `pl upgrade`, booting after every hop and checking that a record written by the oldest release survives. The oldest also upgrades straight to the tarball. 0.6.0, with no predecessor, is cold-installed, then switches channels. A later candidate with none, or a 0.5.x draft, fails.

## Agent pin bumps

Each agent's pin is its `pin.json` under `packages/wire/src/providers/agent/<id>/`. Every night `agent-release-watch.yml` calls `agent-bump.yml` once per agent:

1. `scripts/agent-bump.mjs pick` takes the newest stable release past its soak (`minimumReleaseAgeDays`, default 3) for the CLI and its adapter.
2. The candidate job writes the pin, its lock, the adapter's SDK and lockfile entry, and keeps them as one hashed patch.
3. Linux, macOS and Windows legs apply that patch, install from the lock into a path with a space and run the zero-token probe; Linux also runs the admission and the behaviour matrix.
4. The publish gate opens or updates `pin-bump/<id>` only when every leg passed the same patch.

A held bump opens no PR and keeps the pin. Its comment on the `Agent pin bumps held` issue names the failing legs and the run. Read the leg's log, fix the launch path in the product (#1155), then dispatch `agent-release-watch.yml` with `agent=<id>`; `dry-run=true` reports the verdict without opening a PR.
