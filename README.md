# PrismaLens

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.png">
  <img alt="Your coding agents, working side by side." src=".github/assets/banner-light.png" width="800">
</picture>

PrismaLens is an open-source app that runs the coding agents you already use,
such as Claude Code, Codex, OpenCode and Cursor, on your machine. Each task
is a thread: a new thread on a project works in its own git worktree, or in
your checkout when you choose, and it can follow its pull request. An alert
from Prometheus Alertmanager can start an investigation by your agent, whose
report ranks hypotheses with their evidence.

PrismaLens never calls a model: your agent does, with its own sign-in. There is
no account. Before you run it, read
[what PrismaLens reads and never does](https://docs.prismalens.io/trust/).

> [!WARNING]
> PrismaLens is **alpha**. Read the [release notes](https://github.com/prismalens/prismalens/releases)
> before you upgrade.

## Quick start

```bash
curl -fsSL https://prismalens.io/install.sh | sh   # macOS and Linux
# or, with Node.js 24.14.0 or later: npm install -g prismalens
pl up
```

The npm launcher needs that Node.js version for proxy support. On first run
it downloads the runtime (about 100 MB). `pl doctor` checks the bundled Node.js
for security fixes separately.

Then set up an agent in **Settings → Agents** and start a thread. Windows,
Homebrew, Scoop and the desktop app are on
[Install](https://docs.prismalens.io/install/); the rest is in the
[Quick start](https://docs.prismalens.io/quickstart/).

## Links

- [prismalens.io](https://prismalens.io) · [docs.prismalens.io](https://docs.prismalens.io)
- [CONTRIBUTING.md](CONTRIBUTING.md) · [VERSIONING.md](VERSIONING.md) ·
  [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [SECURITY.md](SECURITY.md)

## License

[Apache License 2.0](LICENSE). The npm package also bundles the agent adapters,
including the Claude Agent SDK under Anthropic's own terms; [NOTICE](NOTICE)
lists them and their licenses.
