#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Sumit Patel
#
# Ubuntu's user-namespace restriction, for real (#1279): with the kernel's
# apparmor_restrict_unprivileged_userns at 1 and no profile, install.sh skips the app and says
# why; the command it prints, run as printed, loads the profile; a rerun installs the app; and
# the menu entry's Exec opens it to its first screen, sandboxed, as this user. No test seams.
#
#   sh smoke-apparmor.sh <PrismaLens-Linux-X64-unsigned.zip> <out.png>    (under xvfb-run)
set -eu

fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
pass() { echo "ok - $*"; }

[ $# -eq 2 ] || fail "usage: smoke-apparmor.sh <app.zip> <out.png>"
zip=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
out=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
installer="$repo/scripts/install/install.sh"
version=$(sed -n 's/^[[:space:]]*"version": "\([^"]*\)".*/\1/p' "$here/../package.json" | head -1)
sysctl_file=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
profile=/etc/apparmor.d/prismalens

# The condition under test, or a failure: never a skip.
[ "$(uname -s)" = Linux ] || fail "this smoke needs Linux"
[ -n "${DISPLAY:-}" ] || fail "no DISPLAY; run it under xvfb-run"
[ -f "$sysctl_file" ] || fail "$sysctl_file is missing; this kernel has no Ubuntu userns restriction"
command -v apparmor_parser >/dev/null 2>&1 || fail "apparmor_parser is missing"
# The run changes a host-wide sysctl, so the value found here comes back however it ends.
sysctl_was=$(cat "$sysctl_file")
scratch=$(mktemp -d)
cleanup() {
	status=$?
	trap - EXIT INT TERM
	[ ! -e "$profile" ] || { sudo apparmor_parser -R "$profile" 2>/dev/null || true; sudo rm -f "$profile"; }
	rm -rf "$scratch"
	[ "$(cat "$sysctl_file")" = "$sysctl_was" ] || sudo sysctl -w "kernel.apparmor_restrict_unprivileged_userns=$sysctl_was" >/dev/null ||
		echo "SMOKE WARN: couldn't restore kernel.apparmor_restrict_unprivileged_userns=$sysctl_was" >&2
	exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
[ "$(cat "$sysctl_file")" = 1 ] || sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1 >/dev/null ||
	fail "couldn't set kernel.apparmor_restrict_unprivileged_userns=1"
[ "$(cat "$sysctl_file")" = 1 ] || fail "kernel.apparmor_restrict_unprivileged_userns is $(cat "$sysctl_file"), not 1"
if [ -e "$profile" ]; then
	sudo apparmor_parser -R "$profile" 2>/dev/null || true
	sudo rm -f "$profile"
fi
[ ! -e "$profile" ] || fail "$profile is still there"
# On 24.04 an unprofiled process may create the namespace but holds no capability in it
# (Ubuntu's unprivileged_userns profile: "deny capability"), so the probe mounts inside one.
# It must pass with the sysctl at 0, or its failure at 1 proves nothing.
userns_probe() { unshare --user --map-root-user --mount sh -c 'mount -t tmpfs none /mnt' 2>&1; }
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 >/dev/null || fail "couldn't set the sysctl to 0 for the control"
control=$(userns_probe) || fail "the userns probe fails even unrestricted, so it can't show the restriction: $control"
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1 >/dev/null || fail "couldn't set the sysctl back to 1"
[ "$(cat "$sysctl_file")" = 1 ] || fail "kernel.apparmor_restrict_unprivileged_userns is $(cat "$sysctl_file"), not 1"
if userns_probe >/dev/null; then fail "a mount inside an unprivileged user namespace succeeded, so the restriction isn't in force"; fi
pass "kernel.apparmor_restrict_unprivileged_userns=1, no $profile, and an unprofiled user namespace holds no capability"

# A release-shaped tree with a stand-in CLI; the installer's own smokes cover the CLI.
rel="$scratch/release/v$version"
top="prismalens-$version-linux-x64"
mkdir -p "$rel" "$scratch/cli/$top/bin" "$scratch/home"
for n in pl prismalens; do printf '#!/bin/sh\necho %s\n' "$version" >"$scratch/cli/$top/bin/$n"; chmod 755 "$scratch/cli/$top/bin/$n"; done
tar -czf "$rel/$top.tar.gz" -C "$scratch/cli" "$top"
cp "$zip" "$rel/PrismaLens-Linux-X64-unsigned.zip"
(cd "$rel" && sha256sum ./* | sed 's# \./# #' >SHA256SUMS)

home="$scratch/home"
data="$home/.local/share/prismalens"
entry="$home/.local/share/applications/prismalens.desktop"
# A caller's installer overrides could aim the journey at a real data root, bin dir or test
# seam, so every one install.sh or the app reads is pinned to the scratch directory or cleared.
scratch_env() {
	env -u PRISMALENS_ALLOW_DOWNGRADE -u PRISMALENS_APPARMOR_PROFILE -u PRISMALENS_USERNS_SYSCTL \
		-u PRISMALENS_VERSION -u PRISMALENS_NO_MODIFY_PATH -u PRISMALENS_DESKTOP -u PRISMALENS_DESKTOP_BACKEND \
		-u PRISMALENS_DESKTOP_DEV_URL -u PRISMALENS_RUN_MODE -u PRISMALENS_UPDATE_CHECK -u PRISMALENS_PROTOCOL \
		-u CI -u ZDOTDIR HOME="$home" XDG_DATA_HOME="$home/.local/share" XDG_CONFIG_HOME="$home/.config" \
		PRISMALENS_HOME="$data" PRISMALENS_INSTALL_BIN_DIR="$home/.local/bin" PRISMALENS_WORKSPACE_DIR="$scratch/workspace" \
		PRISMALENS_RELEASE_BASE_URL="file://$scratch/release" "$@"
}
install_app() {
	scratch_env PRISMALENS_DESKTOP=1 NO_COLOR=1 sh "$installer" --version "$version" --no-modify-path
}

reason="Ubuntu restricts the user namespaces the app's sandbox needs, and no AppArmor profile at $profile allows them yet"
first=$(install_app 2>&1) || { echo "$first"; fail "the install under the restriction exited non-zero"; }
echo "$first"
case "$first" in *"Desktop app skipped: $reason"*) ;; *) fail "the installer didn't skip the app with the AppArmor reason" ;; esac
[ ! -e "$data/desktop/app" ] || fail "the app was installed although its sandbox can't start"
[ ! -e "$entry" ] || fail "a menu entry was written for an app that can't open"
grep -qx "desktop_skip=$reason" "$data/receipt" && grep -qx "desktop_app=" "$data/receipt" || { cat "$data/receipt"; fail "the receipt doesn't record the skip"; }
cmd=$(printf '%s\n' "$first" | sed -n 's/^[[:space:]]*\(sudo install -m 644 .*\)$/\1/p')
[ "$(printf '%s\n' "$cmd" | grep -c .)" = 1 ] || fail "expected one printed sudo command, got: $cmd"
pass "skipped and said why, with one command: $cmd"

sh -c "$cmd" || fail "the printed command failed: $cmd"
[ -f "$profile" ] || fail "the printed command didn't write $profile"
pass "the printed command, run as printed, loaded $profile"

second=$(install_app 2>&1) || { echo "$second"; fail "the rerun exited non-zero"; }
echo "$second"
case "$second" in *"Desktop app installed"*) ;; *) fail "the rerun didn't install the app" ;; esac
[ -f "$entry" ] || fail "the rerun wrote no menu entry"
grep -qx "desktop_skip=" "$data/receipt" || { cat "$data/receipt"; fail "the rerun left the skip in the receipt"; }
pass "the rerun installed the app and its menu entry"

# The entry's Exec as a desktop runs it: no --no-sandbox, as this user.
exec_line=$(sed -n 's/^Exec=//p' "$entry")
case "$exec_line" in *--no-sandbox*) fail "the entry opens the app unsandboxed: $exec_line" ;; esac
rm -f "$out"
scratch_env PRISMALENS_DESKTOP_SMOKE="$out" PRISMALENS_DESKTOP_SMOKE_LAUNCHER=1 PRISMALENS_TELEMETRY=off \
	sh -c "exec $exec_line" >"$scratch/app.log" 2>&1 &
app=$!
i=0
while [ "$i" -lt 180 ]; do
	[ -f "$out" ] && [ "$(wc -c <"$out")" -gt 10000 ] && break
	kill -0 "$app" 2>/dev/null || break
	sleep 1
	i=$((i + 1))
done
[ -f "$out" ] && [ "$(wc -c <"$out")" -gt 10000 ] || { cat "$scratch/app.log"; kill "$app" 2>/dev/null || true; fail "the menu entry didn't open the app to its first screen"; }
if grep -q "FATAL.*sandbox" "$scratch/app.log"; then cat "$scratch/app.log"; fail "the app ran without its sandbox"; fi
wait "$app" 2>/dev/null || true
pass "the menu entry opened the app to its first screen, sandboxed, as $(id -un)"
