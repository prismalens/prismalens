# Release journey

A new developer installs the newest stable release with the advertised command and orchestrates an agent. `scripts/release-journey/windows.mjs` does that on Windows, as a person would, and writes a report. The Phase gate runs it on the released version; it is a manual step because it needs a signed-in agent and an interactive desktop.

## Run it

On a Windows desktop session (not a service, not a locked screen), with Node.js, `git`, one coding agent signed in, and port 6473 free:

```bash
node scripts/release-journey/windows.mjs
```

- It installs `releases/latest`; `--version <x.y.z>` (a leading `v` is dropped) installs that release; the release checklist passes it.
- `--cli-only` skips the launcher steps and runs the app as `pl up`, for a release whose installer does not install the desktop app (0.5.6 and older).
- `--agent <name>` and `--model <name>` pick the agent tab and model (default `Claude Code`, `Haiku 5.5`); the agent must be signed in, and the thread page must name it, or the step fails. `pl doctor` does not check agents.
- `--out <dir>` keeps the report, the installer and uninstaller output, screenshots and the diff; `--keep` keeps the sandbox after a pass.
- Rehearsal only: `--installer <install.ps1>` and `--base-url <file:///...>` run a local installer against staged assets.

Everything lives under one temp directory: the installer, the app's user data, the workspace and the Start menu shortcut, so a real install is untouched. Your profile stays your own, so the agent's sign-in is the real one.

## What it does

1. Installs with `irm https://prismalens.io/install.ps1 | iex` and checks the receipt names the version it installs (`releases/latest`, or `--version`).
2. Runs `pl doctor`.
3. Opens the app from its Start menu shortcut and reads the window through UI Automation.
4. Adds a disposable git project by typing its folder in **Add project**.
5. Starts a thread with the chosen agent; it creates `PROOF.txt` with a known line.
6. Checks the diff in the thread, the file in the thread's worktree, and the original checkout (same `HEAD`, clean status, no `PROOF.txt`).
7. Closes the window (the app stays in the tray), ends the app, reopens it from the shortcut, and sends a follow-up that appends a line. The same worktree must hold both lines and no second worktree may exist.
8. Uninstalls with `-Uninstall`; the runtime, app, wrappers and shortcut go and the workspace stays.

## Tools

`agent-desktop` (UI Automation) and `agent-browser` (Chrome over CDP) are installed into the sandbox. UI Automation reads the Electron window's tree and clicks headless (Close, links), but typing, popups and the tray menu need physical input, which the script never uses. So the window is read and closed with `agent-desktop`, and the typing steps use `agent-browser` signed in to the same backend by `pl pair --operator`.

## Not covered

- **macOS and Linux.** The `install.sh` install, the launcher (Applications folder, desktop entry), the tray and Gatekeeper need a person on each, or a runner with a signed-in agent.
- The tray's **Quit**, and a Start menu search by name.
- A browser-downloaded installer under SmartScreen or Smart App Control.
- Agents other than the one chosen.
