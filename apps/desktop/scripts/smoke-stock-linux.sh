#!/usr/bin/env bash
set -euo pipefail

[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && $EUID != 0 && -n ${DISPLAY:-} ]]
installer=$1
capture=$2
previous=$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)
trap 'sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns="$previous"' EXIT
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1
[[ $(sysctl -n kernel.apparmor_restrict_unprivileged_userns) == 1 ]]
sudo apparmor_status --enabled
if unshare --user --map-root-user --mount sh -c 'mount -t tmpfs none /mnt'; then
    echo "::error::An unprofiled process can still mount inside a user namespace"
    exit 1
fi

unset ELECTRON_DISABLE_SANDBOX
scratch=$(mktemp -d)
export HOME="$scratch/deb"
mkdir -p "$HOME"
verdict() { echo "Ubuntu restricted user namespaces — $*" | tee -a "$GITHUB_STEP_SUMMARY"; }

if ! node "$DESKTOP_DIR/scripts/smoke-native.mjs" "$installer" "$capture"; then
    verdict "DEB: FAILED"
    exit 1
fi
verdict "DEB: PASS (installed, rendered, quit and uninstalled)"

