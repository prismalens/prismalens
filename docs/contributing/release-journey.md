# Release journey

`scripts/release-journey/` installs a published release (0.5.8 or later) by the advertised path, works with an agent in the app's window, and writes a report.

## Run it

macOS and Linux run on GitHub runners, with the repository's `CLAUDE_CODE_OAUTH_TOKEN` as the agent's sign-in:

```bash
gh workflow run release-journey.yml -f version=<x.y.z>
```

Windows needs a desktop session (not a service, not a locked screen) with Node.js, `git`, a signed-in agent and ports 6473, 6474 and 9333 free:

```bash
node scripts/release-journey/windows.mjs --version <x.y.z>
```

By hand, `macos.mjs` takes `--install dmg` or `script`, and `linux.mjs` takes `--install deb` or `script` (under `xvfb-run` with no display). Both refuse a machine that already has PrismaLens. Windows installs into a throwaway folder, so a real install is untouched.

- Without `--version` it installs `releases/latest`. The workflow always names one.
- `--agent <name>` and `--model <name>` pick the picker's tab and model (default `Claude Code`, `Haiku 5.5`); the thread page must name the agent.
- `--out <dir>` keeps the report, installer output, screenshots and the connection record; `--keep` keeps the run's folder after a pass.
- Rehearsal only: `--installer <script>` and `--base-url <file:///...>` run a local installer against staged assets.

## What it does

1. Installs by the advertised path: `irm | iex` on Windows; the `.dmg` or `install.sh` on macOS; the `.deb` or `install.sh` on Linux. A download is checked against `SHA256SUMS`. Where Ubuntu's AppArmor makes `install.sh` skip the app, it runs the printed command and the installer again.
2. Runs `pl doctor`, where the path installs `pl`.
3. Opens the app from its launcher, adding only `--remote-debugging-port` so the window can be driven.
4. Seeds two repositories, a linked worktree and Codex session history, then imports on the first-run screen. One row per repository, only the checked one saved, and a second import shows it as already added.
5. Sets **Updates** to never check, then watches the import. The seeded remotes get no request, and the backend opens no off-machine connection, as far as each OS sees: connect and send calls under `strace` (Linux); sampled sockets with a remote end (macOS); sampled TCP only, no UDP (Windows).
6. Starts a thread; the agent creates `PROOF.txt` with a known line. The diff must show in the thread, the file be in the thread's worktree, and the checkout stay at the same `HEAD`, clean.
7. Closes the window (the app keeps running), ends the app, reopens it, and sends a follow-up that must append to the same worktree.
8. Reads About's installed version and owner. Switches **Stable** to **Nightly** and back, checking each choice after reload without changing the installed version.
9. Repeats the channel switch on an `npm install -g` copy.
10. Uninstalls; the app and launcher go and the workspace stays.

## Not covered

- **The macOS Gatekeeper prompt.** `curl` sets no quarantine, so no prompt appears; the `.dmg` run records what `spctl` says. A person downloads it in a browser and uses **Open Anyway**.
- Tray and menu bar items; a window's close button; finding the app in the OS's menu.
- SmartScreen on a browser-downloaded Windows installer.
- Windows in CI, Intel Macs, ARM Linux, Wayland.
- Agents other than the one chosen.
