**Close this issue LAST - the milestone is not done while it is open.**

Patch release {{VERSION}}: the per-release checklist. The walk is scoped to what CI cannot prove; what a patch release does is in [RELEASING.md](https://github.com/prismalens/prismalens/blob/main/RELEASING.md).

- [ ] **`CI gate` green on the release PR's base SHA.** It proves the install, an alert-to-investigation run and the browser suite.
- [ ] **Nightly green on the base SHA**, dispatched as [the workflows README](https://github.com/prismalens/prismalens/blob/main/.github/workflows/README.md) says. It proves the side checks on three OSes, `pl service`, agent admission and the macOS and Windows journeys.
- [ ] **Manual walk of the steps CI cannot prove**, for the ones the release diff touched; each unchanged one carries forward with git-diff evidence that its files are untouched since the walk that last passed it:
  - one real, signed-in agent run per agent and per OS;
  - `pl doctor`, and a private-repo clone through the real credential helper;
  - the desktop window, tray and notification;
  - Ctrl+C in a real terminal on Windows and macOS;
  - WSL2, Tailscale and the phone, when their files changed.
- [ ] **`cross-os-smoke` in registry mode** (`.github/workflows/cli-smoke-cross-os.yml`) on the released {{VERSION}} artifact: the published package installs and runs on three OSes. Link the run.
- [ ] **The release run's `Install from the real …` jobs green** (Homebrew tap, Scoop bucket).
- [ ] **The release journey on {{VERSION}}** ([release-journey.md](https://github.com/prismalens/prismalens/blob/main/docs/contributing/release-journey.md)): `gh workflow run release-journey.yml -f version={{VERSION}}` green on macOS and Linux, and `node scripts/release-journey/windows.mjs --version {{VERSION}}` on Windows. Link the run and paste the Windows report.
- [ ] **Docs sweep** for every identifier this release renamed or retired (env vars, config keys, flags, model ids, package names).
- [ ] **Walk findings** recorded in this issue, or in one linked `{{VERSION}} walk findings` issue.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

Posted by an agent under the operator's account.
