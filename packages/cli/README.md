# prismalens

PrismaLens is an open-source app that runs the coding agents you already use,
such as Claude Code, Codex, OpenCode and Gemini CLI, on your machine, in
threads that each work in their own git worktree. This package is the `pl`
command: it starts the app, checks a machine, pairs devices, upgrades and
manages a background service.

PrismaLens is alpha. Read the
[release notes](https://github.com/prismalens/prismalens/releases) before
upgrading.

## Install

Needs Node.js. Other ways, without Node, are on
[Install](https://docs.prismalens.io/install/).

```bash
npm install -g prismalens
```

## Quick start

```bash
pl up
```

`pl up` serves the app on http://127.0.0.1:6473 and opens a one-time link that
signs your browser in; there is no account. Set up an agent in
**Settings → Agents**, then start a thread. If it won't start, run `pl doctor`.

## Commands

`pl <command> --help` lists each command's options.

| Command | Description |
| --- | --- |
| `up` | Run PrismaLens as a single process: the API and the app on one port. |
| `doctor` | Check the machine `pl up` will run on. |
| `pair` | Print a one-time link that pairs another device. |
| `reset` | Delete the workspace: database, secrets and logs. |
| `upgrade` | Upgrade PrismaLens the same way it was installed: npm, the installer, Homebrew or Scoop. |
| `service` | Run PrismaLens in the background for this user (`install`, `status`, `restart`, `uninstall`); Linux and macOS. |

## Documentation

https://docs.prismalens.io

## License

Apache-2.0. The package also bundles the agent adapters, including the Claude
Agent SDK under Anthropic's own terms; `NOTICE` lists them and their licenses.
