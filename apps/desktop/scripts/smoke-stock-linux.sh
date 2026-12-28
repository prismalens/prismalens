#!/usr/bin/env bash
set -euo pipefail

[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && $EUID != 0 && -n ${DISPLAY:-} ]]
installer=$1
capture=$2
: "${DESKTOP_DIR:?the desktop app's folder in the checked-out tree}"
previous=$(sysctl -n kernel.apparmor_restrict_unprivileged_userns)
trap 'sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns="$previous"' EXIT
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1
[[ $(sysctl -n kernel.apparmor_restrict_unprivileged_userns) == 1 ]]
sudo apparmor_status --enabled
if unshare --user --map-root-user --mount sh -c 'mount -t tmpfs none /mnt'; then
    echo "::error::An unprofiled process can still mount inside a user namespace"
    exit 1
fi

unset APPIMAGE_EXTRACT_AND_RUN APPIMAGE_EXTRACT_AND_RUN_GO ELECTRON_DISABLE_SANDBOX
scratch=$(mktemp -d)
export HOME="$scratch/deb"
mkdir -p "$HOME"
verdict() { echo "Ubuntu restricted user namespaces — $*" | tee -a "$GITHUB_STEP_SUMMARY"; }

if ! node "$DESKTOP_DIR/scripts/smoke-native.mjs" "$installer" "$capture"; then
    verdict "DEB: FAILED"
    exit 1
fi
verdict "DEB: PASS (installed, rendered, quit and uninstalled)"

expected=$(cat "$RUNNER_TEMP/desktop-linux.txt")
[[ -n $expected ]]
if ! grep -q '\.AppImage$' <<< "$expected"; then
    exit 0
fi
images=("$(dirname "$installer")"/*.AppImage)
if [[ ${#images[@]} != 1 || ! -f ${images[0]} ]]; then
    echo "::error::expected one AppImage for the tagged desktop contract" >&2
    exit 1
fi
image=${images[0]}
sha256sum "$image"
chmod +x "$image"
export HOME="$scratch/appimage"
mkdir -p "$HOME"
export PRISMALENS_HOME="$scratch/workspace" PRISMALENS_TELEMETRY=off
export PRISMALENS_DESKTOP_SMOKE="$scratch/appimage.png"
status=0
timeout -k 10s 180s "$image" >"$scratch/launch.log" 2>&1 || status=$?
cat "$scratch/launch.log"
if [[ $status == 0 && -s $PRISMALENS_DESKTOP_SMOKE ]] &&
    (( $(stat -c %s "$PRISMALENS_DESKTOP_SMOKE") > 10000 )) &&
    [[ ! -e $PRISMALENS_HOME/run/prismalens.lock ]]; then
    cp "$PRISMALENS_DESKTOP_SMOKE" "${capture%.png}-AppImage.png"
    verdict "AppImage: PASS (direct launch, rendered and quit)"
elif [[ $status == 0 || $status == 124 || $status == 137 || -e $PRISMALENS_DESKTOP_SMOKE ]]; then
    verdict "AppImage: FAILED (exit $status; expected a clean quit and a rendered window)"
    exit 1
elif grep -Eq 'dlopen\(\): error loading libfuse|Cannot mount AppImage|fuse: device not found' "$scratch/launch.log"; then
    verdict "AppImage: BLOCKED (FUSE unavailable; use the DEB)"
elif grep -Eq 'No usable sandbox|SUID sandbox helper binary|Failed to move to new namespace.*Operation not permitted' "$scratch/launch.log"; then
    verdict "AppImage: BLOCKED (Chromium sandbox unavailable; use the DEB)"
else
    verdict "AppImage: FAILED (exit $status; see launch log)"
    exit 1
fi
