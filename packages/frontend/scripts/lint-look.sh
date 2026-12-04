#!/usr/bin/env bash
# The look rules Biome cannot see: stylesheets, which biome.json leaves out. Borders as
# structure and deleted tokens in CSS. The JSX rules are Biome plugins in biome-plugins/.
# Args: files (default: all of src). `lint` and the root `format-and-lint` run it.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2
if [ $# -gt 0 ]; then files=$(printf '%s\n' "$@" | grep -E '\.css$'); else files=$(git ls-files 'src/*.css'); fi
mapfile -t list < <(printf '%s\n' "$files" | sed '/^$/d')
fail=0

# A check prints its findings and exits 0; any other status means it could not run, and the
# gate fails closed (exit 2) rather than reading the empty output as a pass.
gate() {
	local label=$1 out status
	shift
	out=$("$@")
	status=$?
	if [ "$status" -ne 0 ]; then
		printf '%s check could not run (exit %s)\n' "$label" "$status" >&2
		exit 2
	fi
	if [ -n "$out" ]; then
		printf '%s\n%s\n\n' "$label" "$out"
		fail=1
	fi
}
# grep's 1 means no match; 2 and above is an error.
search() {
	[ ${#list[@]} -eq 0 ] && return 0
	grep -nHE "$1" "${list[@]}"
	local status=$?
	[ "$status" -le 1 ] || return "$status"
}
borders() {
	local hits
	hits=$(search '^\s*border(-(top|right|bottom|left))?\s*:') || return
	[ -z "$hits" ] || printf '%s\n' "$hits" | grep -vE ':\s*(0|none)\s*;' || true
}
deleted() { search 'raised-edge|hairline-strong'; }
# An inset ring is an edge, except as a --shadow-* declaration's value: parsed by declaration, not line.
rings() { [ ${#list[@]} -eq 0 ] || node scripts/inset-rings.mjs "${list[@]}"; }

gate "border as structure:" borders
gate "deleted token:" deleted
gate "inset ring outside an elevation token:" rings
exit $fail
