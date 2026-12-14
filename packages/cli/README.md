# prismalens

PrismaLens is an open-source app that runs the coding agents you already use,
such as Claude Code, Codex, OpenCode and Cursor, on your machine, in
threads that each work in their own git worktree. This package is the `pl`
command: it starts the app, checks a machine, pairs devices, upgrades and
manages a background service.

PrismaLens is alpha. Read the
[release notes](https://github.com/prismalens/prismalens/releases) before
upgrading.

## Install

The npm launcher requires Node.js 24.14.0 or later for proxy support, even
if you connect directly. On first run it downloads a verified runtime
(about 100 MB). `pl doctor` checks that runtime's Node.js security patches
separately. Other ways to install, without Node.js, are on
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
| `clean` | Clear caches, old temporary files and excess backups. Print the bytes freed. |
| `reset` | Delete the workspace: database, secrets and logs. |
| `upgrade` | Upgrade PrismaLens the same way it was installed: npm, the installer, Homebrew or Scoop. |
| `service` | Run PrismaLens in the background for this user (`install`, `status`, `restart`, `uninstall`); Linux and macOS. |

## Documentation

https://docs.prismalens.io

## License

Apache-2.0. The package also bundles the agent adapters, including the Claude
Agent SDK under Anthropic's own terms; `NOTICE` lists them and their licenses.
